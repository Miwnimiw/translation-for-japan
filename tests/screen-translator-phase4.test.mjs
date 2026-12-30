import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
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

const tts = loadTsModule("lib/tts-engine.ts");
const anki = loadTsModule("lib/anki-connect.ts");
const watchMod = loadTsModule("electron/screen-ocr-watch.ts", {
  electron: { BrowserWindow: class {}, screen: {}, clipboard: {} },
});

test("Strict loopback URL guards allow localhost/127.0.0.1 and reject external/unsafe URLs", () => {
  assert.equal(tts.validateTtsLoopbackUrl("http://127.0.0.1:50021/"), "http://127.0.0.1:50021");
  assert.equal(anki.validateAnkiLoopbackUrl("http://localhost:8765"), "http://localhost:8765");
  assert.equal(
    watchMod.validateLocalOcrLoopbackUrl("http://127.0.0.1:8000/ocr"),
    "http://127.0.0.1:8000/ocr"
  );

  for (const bad of [
    "https://127.0.0.1:50021",
    "http://192.168.1.5:50021",
    "http://evil.com:50021",
    "http://user:pass@127.0.0.1:50021",
    "http://127.0.0.1:50021?x=1",
    "http://127.0.0.1:99999",
  ]) {
    assert.throws(() => tts.validateTtsLoopbackUrl(bad));
    assert.throws(() => anki.validateAnkiLoopbackUrl(bad));
    assert.throws(() => watchMod.validateLocalOcrLoopbackUrl(bad));
  }
  assert.throws(() => watchMod.validateLocalOcrLoopbackUrl("http://127.0.0.1:8000/../etc"));
});

test("VOICEVOX listVoicevoxSpeakers and 2-step synthesizeVoicevoxWav apply speedScale and return WAV bytes", async () => {
  const speakers = await tts.listVoicevoxSpeakers("http://127.0.0.1:50021", {
    fetchImpl: async (url) => {
      assert.equal(String(url), "http://127.0.0.1:50021/speakers");
      return {
        ok: true,
        status: 200,
        json: async () => [
          { name: "ずんだもん", styles: [{ id: 3, name: "ノーマル" }, { id: 1, name: "あまあま" }] },
        ],
      };
    },
  });
  assert.equal(speakers.length, 2);
  assert.equal(speakers[0].id, 3);
  assert.equal(speakers[0].label, "ずんだもん (ノーマル)");

  let capturedSpeedScale = null;
  const wav = await tts.synthesizeVoicevoxWav({
    baseUrl: "http://127.0.0.1:50021",
    text: "こんにちは",
    speakerId: 3,
    rate: 1.25,
    fetchImpl: async (url, init) => {
      const u = String(url);
      if (u.includes("/audio_query")) {
        return {
          ok: true,
          status: 200,
          json: async () => ({ accent_phrases: [], speedScale: 1.0 }),
        };
      }
      if (u.includes("/synthesis")) {
        const body = JSON.parse(String(init.body));
        capturedSpeedScale = body.speedScale;
        return {
          ok: true,
          status: 200,
          arrayBuffer: async () => new Uint8Array([82, 73, 70, 70]).buffer, // "RIFF"
        };
      }
      throw new Error("Unexpected URL " + u);
    },
  });
  assert.equal(capturedSpeedScale, 1.25);
  assert.deepEqual(Array.from(wav), [82, 73, 70, 70]);
});

test("buildAnkiNoteFields merges shared slots, escapes HTML, and attaches image + sound tags", () => {
  const fields = anki.buildAnkiNoteFields(
    {
      word: "食べる",
      reading: "たべる",
      meaning: "กิน <v1>",
      sentence: "寿司を食べた。",
      sentenceTranslation: "กินซูชิแล้ว",
    },
    {
      word: "Front",
      reading: "Reading",
      meaning: "Back",
      sentence: "Back",
      sentenceTranslation: "Back",
      picture: "Picture",
      audio: "Audio",
    },
    {
      pictureFilename: "kotoba_game_1.png",
      audioFilename: "kotoba_tts_1.wav",
    }
  );

  assert.equal(fields.Front, "食べる");
  assert.equal(fields.Reading, "たべる");
  assert.equal(fields.Back, "กิน &lt;v1&gt;<br>寿司を食べた。<br>กินซูชิแล้ว");
  assert.equal(fields.Picture, '<img src="kotoba_game_1.png">');
  assert.equal(fields.Audio, "[sound:kotoba_tts_1.wav]");
});

test("POST /api/anki stores media files before addNote and returns clean duplicate/offline errors", async () => {
  const ankiCalls = [];
  class MockNextResponse {
    constructor(body, init = {}) {
      this.body = body;
      this.status = init.status ?? 200;
    }
    static json(body, init) {
      return new MockNextResponse(body, init);
    }
  }

  const routeMod = loadTsModule("app/api/anki/route.ts", {
    "next/server": { NextRequest: class {}, NextResponse: MockNextResponse },
    "@/lib/anki-connect": {
      AnkiConnectError: anki.AnkiConnectError,
      buildAnkiNoteFields: anki.buildAnkiNoteFields,
      invokeAnkiConnect: async (_url, action, params) => {
        ankiCalls.push({ action, params });
        if (action === "version") return 6;
        if (action === "deckNames") return ["Japanese", "Default"];
        if (action === "modelNames") return ["KotobaCard"];
        if (action === "modelFieldNames") return ["Front", "Back", "Picture", "Audio"];
        if (action === "storeMediaFile") return params.filename;
        if (action === "addNote") return 1700001;
        return null;
      },
    },
  });

  const makeReq = (body) => ({
    signal: new AbortController().signal,
    json: async () => body,
  });

  const metaRes = await routeMod.POST(makeReq({ action: "meta" }));
  assert.equal(metaRes.status, 200);
  assert.equal(metaRes.body.version, 6);
  assert.deepEqual(Array.from(metaRes.body.deckNames), ["Japanese", "Default"]);

  const addRes = await routeMod.POST(
    makeReq({
      action: "addNote",
      deckName: "Japanese",
      modelName: "KotobaCard",
      fields: {
        word: "Front",
        reading: "",
        meaning: "Back",
        sentence: "Back",
        sentenceTranslation: "Back",
        picture: "Picture",
        audio: "Audio",
      },
      card: {
        word: "食べる",
        meaning: "กิน",
        sentence: "寿司を食べた。",
        screenshotBase64: "iVBORw0KGgo=",
        screenshotFilename: "shot.png",
        audioBase64: "UklGRg==",
        audioFilename: "voice.wav",
      },
    })
  );
  assert.equal(addRes.status, 200);
  assert.equal(addRes.body.noteId, 1700001);
  assert.equal(addRes.body.attachedPicture, true);
  assert.equal(addRes.body.attachedAudio, true);
  assert.ok(ankiCalls.some((c) => c.action === "storeMediaFile" && c.params.filename === "shot.png"));
  assert.ok(ankiCalls.some((c) => c.action === "storeMediaFile" && c.params.filename === "voice.wav"));
});

test("Phase 4 UI, Runtime, and Electron IPC wiring are intact", () => {
  const mainSrc = fs.readFileSync(path.resolve("electron/main.ts"), "utf-8");
  const preloadSrc = fs.readFileSync(path.resolve("electron/preload.ts"), "utf-8");
  const roiSrc = fs.readFileSync(path.resolve("electron/roi-capture.ts"), "utf-8");
  const runtimeSrc = fs.readFileSync(
    path.resolve("components/ScreenTranslatorRuntime.tsx"),
    "utf-8"
  );
  const overlaySrc = fs.readFileSync(
    path.resolve("components/screen-translator/OverlaySurface.tsx"),
    "utf-8"
  );
  const dashSrc = fs.readFileSync(
    path.resolve("app/screen-translator/page.tsx"),
    "utf-8"
  );

  assert.ok(mainSrc.includes("screen-ocr-watch-get-latest-snapshot"));
  assert.ok(mainSrc.includes("validateLocalOcrLoopbackUrl"));
  assert.ok(preloadSrc.includes("getLatestScreenOcrSnapshot"));
  assert.ok(roiSrc.includes("enhanceContrast"));
  assert.ok(runtimeSrc.includes("autoSpeak"));
  assert.ok(overlaySrc.includes("exportCardToAnkiWithMedia"));
  assert.ok(dashSrc.includes("<AnkiTtsPanels />"));
  assert.ok(dashSrc.includes("enhanceContrast"));
  assert.ok(dashSrc.includes("local-ocr"));
});
