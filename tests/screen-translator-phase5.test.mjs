import test from "node:test";
import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import http from "node:http";
import net from "node:net";
import path from "node:path";
import vm from "node:vm";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const ts = require("typescript");

function loadTsModule(relPath, moduleOverrides = {}, contextExtras = {}) {
  const fullPath = path.resolve(relPath);
  const cache = new Map();

  function compileAndRun(absPath) {
    if (cache.has(absPath)) return cache.get(absPath).exports;
    const source = fs.readFileSync(absPath, "utf-8");
    const transpiled = ts.transpileModule(source, {
      compilerOptions: {
        module: ts.ModuleKind.CommonJS,
        target: ts.ScriptTarget.ES2020,
        esModuleInterop: true,
      },
    });
    const mod = { exports: {} };
    cache.set(absPath, mod);

    const localRequire = (specifier) => {
      if (Object.prototype.hasOwnProperty.call(moduleOverrides, specifier)) {
        return moduleOverrides[specifier];
      }
      if (specifier.startsWith("@/")) {
        const base = path.resolve(specifier.slice(2));
        const tsCandidate = base.endsWith(".ts") ? base : `${base}.ts`;
        if (fs.existsSync(tsCandidate)) return compileAndRun(tsCandidate);
      }
      if (specifier.startsWith(".")) {
        const base = path.resolve(path.dirname(absPath), specifier);
        const tsCandidate = base.endsWith(".ts") ? base : `${base}.ts`;
        if (fs.existsSync(tsCandidate)) return compileAndRun(tsCandidate);
      }
      return require(specifier);
    };

    const sandbox = {
      exports: mod.exports,
      require: localRequire,
      module: mod,
      console,
      Date,
      Promise,
      setTimeout,
      clearTimeout,
      AbortController,
      Buffer,
      Uint8Array,
      process,
      ...contextExtras,
    };
    vm.runInNewContext(transpiled.outputText, sandbox);
    return mod.exports;
  }

  return compileAndRun(fullPath);
}

const hookCore = loadTsModule("lib/hook-bridge-core.ts");
const hookBridge = loadTsModule("electron/hook-bridge.ts");
const screenMod = loadTsModule("lib/screen-translator.ts", {
  "./translation-cache-db": {
    getCachedTranslationAsync: async () => null,
    setCachedTranslationAsync: async () => {},
  },
  "./dictionary-db": {
    lookupLocalDictionaryAsync: async () => null,
    getDictionaryEnabled: () => false,
  },
});

test("Strict loopback validators accept local ws/ports and reject external or unsafe inputs", () => {
  assert.equal(hookCore.validateHookPort(9009), 9009);
  assert.equal(hookCore.validateHookWsUrl("ws://127.0.0.1:6677"), "ws://127.0.0.1:6677");
  assert.equal(
    hookCore.validateHookWsUrl("ws://LOCALHOST:9001/hook"),
    "ws://localhost:9001/hook"
  );
  assert.equal(hookBridge.validateHookServerPort(9009), 9009);
  assert.equal(hookBridge.validateHookServerPort(0), 0);
  assert.equal(
    hookBridge.validateHookClientWsUrl("ws://127.0.0.1:2333").canonical,
    "ws://127.0.0.1:2333"
  );

  for (const badPort of [80, 443, 1023, 65536, -1, NaN]) {
    assert.throws(() => hookCore.validateHookPort(badPort));
    assert.throws(() => hookBridge.validateHookServerPort(badPort));
  }

  for (const badUrl of [
    "wss://127.0.0.1:6677",
    "http://127.0.0.1:6677",
    "ws://192.168.1.50:6677",
    "ws://evil.example.com:6677",
    "ws://user:pass@127.0.0.1:6677",
    "ws://127.0.0.1:6677?token=abc",
    "ws://127.0.0.1:6677/../secret",
    "ws://127.0.0.1:99999",
  ]) {
    assert.throws(() => hookCore.validateHookWsUrl(badUrl));
    assert.throws(() => hookBridge.validateHookClientWsUrl(badUrl));
  }
});

test("parseHookMessage handles plain text and Textractor/LunaHook/Agent JSON variants", () => {
  const plain = hookCore.parseHookMessage("  おはよう！ ");
  assert.equal(plain.threadId, "default");
  assert.equal(plain.threadName, "Default Hook");
  assert.equal(plain.text, "おはよう！");

  const textractor = hookCore.parseHookMessage(
    JSON.stringify({ handle: 42, hookName: "TextOutA", sentence: "「行くぞ！」", process: "vn.exe" })
  );
  assert.equal(textractor.threadId, "42");
  assert.equal(textractor.threadName, "TextOutA");
  assert.equal(textractor.text, "「行くぞ！」");
  assert.equal(textractor.processName, "vn.exe");

  const custom = hookCore.parseHookMessage(
    JSON.stringify({ threadId: "main", threadName: "Dialogue", text: "【アリス】「こんにちは」" })
  );
  assert.equal(custom.threadId, "main");
  assert.equal(custom.threadName, "Dialogue");
  assert.equal(custom.text, "【アリス】「こんにちは」");

  assert.equal(hookCore.parseHookMessage("   "), null);
  assert.equal(hookCore.parseHookMessage(JSON.stringify({ text: "   " })), null);
});

test("extractSpeakerAndDialogue splits VN formats and preserves normal sentences/URLs", () => {
  assert.deepEqual(
    { ...hookCore.extractSpeakerAndDialogue("【アリス】「おはよう！」") },
    { speaker: "アリス", dialogue: "「おはよう！」" }
  );
  assert.deepEqual(
    { ...hookCore.extractSpeakerAndDialogue("［レン］待ってよ！") },
    { speaker: "レン", dialogue: "待ってよ！" }
  );
  assert.deepEqual(
    { ...hookCore.extractSpeakerAndDialogue("[Alice] Ready to go?") },
    { speaker: "Alice", dialogue: "Ready to go?" }
  );
  assert.deepEqual(
    { ...hookCore.extractSpeakerAndDialogue("アリス「今日もいい天気だね。」") },
    { speaker: "アリス", dialogue: "「今日もいい天気だね。」" }
  );
  assert.deepEqual(
    { ...hookCore.extractSpeakerAndDialogue("Alice: Good morning!") },
    { speaker: "Alice", dialogue: "Good morning!" }
  );
  assert.deepEqual(
    { ...hookCore.extractSpeakerAndDialogue("アリス\n「本当に？」") },
    { speaker: "アリス", dialogue: "「本当に？」" }
  );

  // Regular dialogue/narration & URLs/timestamps must NOT be misclassified
  assert.equal(hookCore.extractSpeakerAndDialogue("今日はいい天気ですね。").speaker, null);
  assert.equal(hookCore.extractSpeakerAndDialogue("http://example.com").speaker, null);
  assert.equal(hookCore.extractSpeakerAndDialogue("12:30 集合").speaker, null);
});

test("extractScreenTranslatorSpeaker integrates Glossary display names and runs filter rules first", () => {
  const withGlossary = screenMod.extractScreenTranslatorSpeaker("【アリス】「おはよう！」", {
    extractSpeakerName: true,
    dedupeStutter: true,
    customReplaceRules: [
      { id: "g1", find: "アリス", replace: "อลิซ", kind: "glossary", enabled: true },
    ],
  });
  assert.equal(withGlossary.speaker, "อลิซ (アリス)");
  assert.equal(withGlossary.rawSpeaker, "アリス");
  assert.equal(withGlossary.dialogue, "「おはよう！」");

  // Filter rule stripping "[Voice]" must run BEFORE speaker extraction so "Voice" is not a speaker
  const filteredTag = screenMod.extractScreenTranslatorSpeaker("[Voice] ルフィは海賊王になる", {
    extractSpeakerName: true,
    dedupeStutter: true,
    customReplaceRules: [
      { id: "f1", find: "[Voice]", replace: "", kind: "filter", enabled: true },
    ],
  });
  assert.equal(filteredTag.speaker, null);

  // Respect extractSpeakerName toggle
  const disabled = screenMod.extractScreenTranslatorSpeaker("【アリス】「おはよう！」", {
    extractSpeakerName: false,
    dedupeStutter: true,
    customReplaceRules: [],
  });
  assert.equal(disabled.speaker, null);
  assert.equal(disabled.dialogue, "【アリス】「おはよう！」");
});

test("mergeHookBurstText handles prefix extension, overlap, dedupe, and chunk append", () => {
  assert.equal(hookCore.mergeHookBurstText("お", "おは"), "おは");
  assert.equal(hookCore.mergeHookBurstText("おは", "おはよう！"), "おはよう！");
  assert.equal(hookCore.mergeHookBurstText("おはよう！", "おはよう！"), "おはよう！");
  assert.equal(hookCore.mergeHookBurstText("こんに", "んにちは"), "こんにちは");
  // Single-character boundary must NOT falsely drop characters (e.g. おめでとう + うれしい)
  assert.equal(hookCore.mergeHookBurstText("おめでとう", "うれしい"), "おめでとううれしい");
  assert.equal(hookCore.mergeHookBurstText("ありがとう", "ございます"), "ありがとうございます");
});

test("RFC 6455 WebSocket frame encoder/decoder handles masked/unmasked UTF-8 and chunked streams", () => {
  const frames = [];
  const decoder = hookBridge.createWsFrameDecoder((f) => frames.push(f));
  const msg1 = "【アリス】「こんにちは！」";
  const msg2 = "あ".repeat(120); // > 125 UTF-8 bytes -> 16-bit extended length
  const combined = Buffer.concat([
    hookBridge.encodeWsFrame(0x01, Buffer.from(msg1, "utf-8"), true),
    hookBridge.encodeWsFrame(0x01, Buffer.from(msg2, "utf-8"), false),
  ]);

  // Feed in tiny 3-byte slices to verify partial buffer reassembly
  for (let i = 0; i < combined.length; i += 3) {
    decoder.push(combined.subarray(i, Math.min(combined.length, i + 3)));
  }

  assert.equal(frames.length, 2);
  assert.equal(frames[0].opcode, 0x01);
  assert.equal(frames[0].payload.toString("utf-8"), msg1);
  assert.equal(frames[1].payload.toString("utf-8"), msg2);
});

function httpPostJson(port, bodyObj) {
  return new Promise((resolve, reject) => {
    const body = JSON.stringify(bodyObj);
    const req = http.request(
      {
        hostname: "127.0.0.1",
        port,
        path: "/hook",
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "Content-Length": Buffer.byteLength(body),
          Connection: "close",
        },
      },
      (res) => {
        let data = "";
        res.on("data", (c) => {
          data += c;
        });
        res.on("end", () => resolve({ status: res.statusCode, body: data }));
      }
    );
    req.on("error", reject);
    req.write(body);
    req.end();
  });
}

function sendRawWsText(port, text) {
  return new Promise((resolve, reject) => {
    const wsKey = crypto.randomBytes(16).toString("base64");
    const sock = net.createConnection({ host: "127.0.0.1", port }, () => {
      sock.write(
        [
          "GET / HTTP/1.1",
          `Host: 127.0.0.1:${port}`,
          "Upgrade: websocket",
          "Connection: Upgrade",
          `Sec-WebSocket-Key: ${wsKey}`,
          "Sec-WebSocket-Version: 13",
          "\r\n",
        ].join("\r\n")
      );
    });
    let upgraded = false;
    sock.on("data", (chunk) => {
      if (!upgraded && chunk.toString("utf-8").includes("101 Switching Protocols")) {
        upgraded = true;
        sock.write(hookBridge.encodeWsFrame(0x01, Buffer.from(text, "utf-8"), true));
        setTimeout(() => {
          sock.end();
          resolve();
        }, 40);
      }
    });
    sock.on("error", reject);
  });
}

test("Loopback HookBridgeManager delivers HTTP /hook + WS frames, merges bursts, and enforces Thread Lock", async () => {
  const received = [];
  const manager = hookBridge.createHookBridgeManager({
    initialConfig: { serverPort: 0, debounceMs: 45 },
    onHookText: (evt) => received.push(evt),
  });

  try {
    const started = await manager.startServer(0);
    assert.equal(started.serverRunning, true);
    assert.ok(started.serverPort > 0);

    // 1. Burst prefix updates via HTTP POST /hook should merge into 1 emission
    const r1 = await httpPostJson(started.serverPort, {
      threadId: "t_dlg",
      threadName: "Main Dialogue",
      text: "【アリス】「お",
    });
    assert.equal(r1.status, 200);
    await httpPostJson(started.serverPort, {
      threadId: "t_dlg",
      threadName: "Main Dialogue",
      text: "【アリス】「おはよう！」",
    });
    await new Promise((r) => setTimeout(r, 95));
    assert.equal(received.length, 1);
    assert.equal(received[0].threadId, "t_dlg");
    assert.equal(received[0].text, "【アリス】「おはよう！」");
    assert.equal(received[0].source, "http-hook");

    // 2. Lock onto t_dlg only -> t_noise updates registry but must NOT emit
    manager.setSelectedThreads(["t_dlg"]);
    await httpPostJson(started.serverPort, {
      threadId: "t_noise",
      threadName: "FPS Counter",
      text: "60 FPS",
    });
    await new Promise((r) => setTimeout(r, 90));
    assert.equal(received.length, 1);
    assert.ok(manager.getState().threads.some((t) => t.id === "t_noise"));

    // 3. Real RFC 6455 WebSocket client frame to locked thread emits cleanly
    await sendRawWsText(
      started.serverPort,
      JSON.stringify({
        threadId: "t_dlg",
        threadName: "Main Dialogue",
        text: "【アリス】「次はダンジョンだよ！」",
      })
    );
    await new Promise((r) => setTimeout(r, 95));
    assert.equal(received.length, 2);
    assert.equal(received[1].source, "ws-server");
    assert.equal(received[1].text, "【アリス】「次はダンジョンだよ！」");
  } finally {
    await manager.stopServer();
    manager.dispose();
  }
});

test("Outbound WebSocket Client mode connects to local Textractor/Agent stub server and receives UTF-8 dialogue", async () => {
  const WS_GUID = "258EAFA5-E914-47DA-95CA-C5AB0DC85B11";
  const received = [];
  const stubSockets = new Set();
  const stubServer = http.createServer();
  stubServer.on("upgrade", (req, socket) => {
    stubSockets.add(socket);
    socket.on("close", () => stubSockets.delete(socket));
    const key = String(req.headers["sec-websocket-key"] || "");
    const accept = crypto.createHash("sha1").update(key + WS_GUID).digest("base64");
    socket.write(
      [
        "HTTP/1.1 101 Switching Protocols",
        "Upgrade: websocket",
        "Connection: Upgrade",
        `Sec-WebSocket-Accept: ${accept}`,
        "\r\n",
      ].join("\r\n")
    );
    const payload = Buffer.from(
      JSON.stringify({ handle: "0x10A", hookName: "Textractor", sentence: "【レン】「準備はいい？」" }),
      "utf-8"
    );
    socket.write(hookBridge.encodeWsFrame(0x01, payload, false));
  });

  await new Promise((resolve) => stubServer.listen(0, "127.0.0.1", resolve));
  const stubPort = stubServer.address().port;

  const clientMgr = hookBridge.createHookBridgeManager({
    initialConfig: { debounceMs: 25 },
    onHookText: (evt) => received.push(evt),
  });

  try {
    clientMgr.connectClient(`ws://127.0.0.1:${stubPort}`);
    await new Promise((r) => setTimeout(r, 150));
    assert.equal(clientMgr.getState().clientStatus, "connected");
    assert.equal(received.length, 1);
    assert.equal(received[0].source, "ws-client");
    assert.equal(received[0].threadId, "0x10A");
    assert.equal(received[0].text, "【レン】「準備はいい？」");
  } finally {
    clientMgr.disconnectClient();
    clientMgr.dispose();
    for (const s of stubSockets) {
      s.destroy();
    }
    await new Promise((resolve) => {
      stubServer.close(() => resolve());
      stubServer.closeAllConnections?.();
    });
  }
});

test("Static wiring checks verify Electron IPC, Runtime, Speaker Badge, and HookBridgePanel", () => {
  const mainTs = fs.readFileSync(path.resolve("electron/main.ts"), "utf-8");
  assert.ok(mainTs.includes('ipcMain.handle("screen-hook-start-server"'));
  assert.ok(mainTs.includes('ipcMain.handle("screen-hook-connect-client"'));
  assert.ok(mainTs.includes('ipcMain.handle("screen-hook-select-threads"'));
  assert.ok(mainTs.includes("hookBridgeManager.dispose()"));

  const preloadTs = fs.readFileSync(path.resolve("electron/preload.ts"), "utf-8");
  assert.ok(preloadTs.includes("startScreenHookServer"));
  assert.ok(preloadTs.includes("connectScreenHookClient"));
  assert.ok(preloadTs.includes("onScreenHookText"));

  const runtimeTsx = fs.readFileSync(
    path.resolve("components/ScreenTranslatorRuntime.tsx"),
    "utf-8"
  );
  assert.ok(runtimeTsx.includes("onScreenHookText"));
  assert.ok(runtimeTsx.includes("extractScreenTranslatorSpeaker"));

  const overlayTsx = fs.readFileSync(
    path.resolve("components/screen-translator/OverlaySurface.tsx"),
    "utf-8"
  );
  assert.ok(overlayTsx.includes("entry.speaker"));

  const pageTsx = fs.readFileSync(path.resolve("app/screen-translator/page.tsx"), "utf-8");
  assert.ok(pageTsx.includes("HookBridgePanel"));
  assert.ok(pageTsx.includes("extractScreenTranslatorSpeaker"));
});
