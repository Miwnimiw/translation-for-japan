import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import path from "node:path";
import vm from "node:vm";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const ts = require("typescript");

function loadTsModule(relPath, contextExtras = {}) {
  const fullPath = path.resolve(relPath);
  const cache = new Map();

  function compileAndRun(absPath) {
    if (cache.has(absPath)) return cache.get(absPath).exports;
    const source = fs.readFileSync(absPath, "utf-8");
    const transpiled = ts.transpileModule(source, {
      compilerOptions: {
        module: ts.ModuleKind.CommonJS,
        target: ts.ScriptTarget.ES2020,
      },
    });
    const mod = { exports: {} };
    cache.set(absPath, mod);

    const localRequire = (specifier) => {
      if (specifier.startsWith(".")) {
        const base = path.resolve(path.dirname(absPath), specifier);
        const tsCandidate = base.endsWith(".ts") ? base : `${base}.ts`;
        if (fs.existsSync(tsCandidate)) {
          return compileAndRun(tsCandidate);
        }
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
      fetch,
      URL,
      AbortController,
      AbortSignal,
      DOMException,
      ...contextExtras,
    };
    vm.runInNewContext(transpiled.outputText, sandbox);
    return mod.exports;
  }

  return compileAndRun(fullPath);
}

function createMemoryStorage(initial = {}) {
  const map = new Map(Object.entries(initial));
  return {
    getItem(key) {
      return map.has(key) ? map.get(key) : null;
    },
    setItem(key, value) {
      map.set(String(key), String(value));
    },
    removeItem(key) {
      map.delete(key);
    },
    clear() {
      map.clear();
    },
    dump() {
      return Object.fromEntries(map.entries());
    },
  };
}

async function startStubServer(handler) {
  const server = http.createServer(handler);
  await new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", resolve);
  });
  const addr = server.address();
  assert.ok(addr && typeof addr === "object");
  const baseUrl = `http://127.0.0.1:${addr.port}`;
  const close = () =>
    new Promise((resolve) => {
      server.close(() => resolve());
    });
  return { baseUrl, port: addr.port, close };
}

async function getUnboundLoopbackUrl() {
  const server = http.createServer();
  await new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", resolve);
  });
  const addr = server.address();
  assert.ok(addr && typeof addr === "object");
  const port = addr.port;
  await new Promise((resolve) => server.close(() => resolve()));
  return `http://127.0.0.1:${port}`;
}

function readRequestJson(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    req.on("data", (chunk) => chunks.push(chunk));
    req.on("end", () => {
      try {
        resolve(JSON.parse(Buffer.concat(chunks).toString("utf-8")));
      } catch (err) {
        reject(err);
      }
    });
    req.on("error", reject);
  });
}

function toHostRealm(value) {
  return JSON.parse(JSON.stringify(value));
}

const localLlm = loadTsModule("lib/local-llm.ts");
const translationCache = loadTsModule("lib/translation-cache.ts");

// ─── 1. URL Allowlist & SSRF Protection ──────────────────────────────────────

test("validateLocalEndpointUrl accepts canonical 127.0.0.1 and localhost HTTP endpoints", () => {
  assert.equal(localLlm.validateLocalEndpointUrl("http://127.0.0.1:11434"), "http://127.0.0.1:11434");
  assert.equal(localLlm.validateLocalEndpointUrl("  http://127.0.0.1:11434/  "), "http://127.0.0.1:11434");
  assert.equal(localLlm.validateLocalEndpointUrl("http://localhost:1234"), "http://localhost:1234");
  assert.equal(localLlm.validateLocalEndpointUrl("HTTP://LOCALHOST:1234/"), "http://localhost:1234");
  assert.equal(localLlm.validateLocalEndpointUrl("http://127.0.0.1:80"), "http://127.0.0.1:80");
  assert.equal(localLlm.validateLocalEndpointUrl("http://127.0.0.1:65535"), "http://127.0.0.1:65535");
});

test("validateLocalEndpointUrl strictly rejects non-loopback, spoofing, bad schemes, ports, credentials, and query/hash", () => {
  const rejected = [
    "",
    "   ",
    "https://127.0.0.1:11434",
    "https://localhost:11434",
    "file:///etc/passwd",
    "ftp://127.0.0.1:21",
    "http://192.168.1.10:11434",
    "http://10.0.0.5:11434",
    "http://172.16.0.1:11434",
    "http://0.0.0.0:11434",
    "http://example.com:11434",
    "http://169.254.169.254:80",
    "http://[::1]:11434",
    "http://localhost.evil.com:11434",
    "http://127.0.0.1.evil.com:11434",
    "http://2130706433:11434",
    "http://127.1:11434",
    "http://user:pass@127.0.0.1:11434",
    "http://127.0.0.1@evil.com:11434",
    "http://127.0.0.1:11434?x=1",
    "http://127.0.0.1:11434?",
    "http://127.0.0.1:11434#frag",
    "http://127.0.0.1:11434/v1",
    "http://127.0.0.1:11434\\@evil.com",
    "http://127.0.0.1",
    "http://localhost",
    "http://127.0.0.1:0",
    "http://127.0.0.1:65536",
    "http://127.0.0.1:011434",
    "http://127.0.0.1:abc",
  ];

  for (const badUrl of rejected) {
    assert.throws(
      () => localLlm.validateLocalEndpointUrl(badUrl),
      (err) => {
        const classified = localLlm.classifyLocalLlmError(err);
        return classified.code === "LOCAL_AI_INVALID_URL" && classified.httpStatus === 400;
      },
      `Expected URL to be rejected: ${JSON.stringify(badUrl)}`
    );
  }
});

// ─── 2. JSON Extraction & Sanitization ───────────────────────────────────────

test("extractJsonPayload handles plain JSON, markdown fences, <think> blocks, braces in strings, and trailing prose", () => {
  assert.deepEqual(toHostRealm(localLlm.extractJsonPayload('{"translatedText":"สวัสดี"}')), {
    translatedText: "สวัสดี",
  });

  const fenced = 'Here is the translation:\n```json\n{"translatedText":"ขอบคุณ","reading":"ありがとう"}\n```\nHope this helps!';
  assert.deepEqual(toHostRealm(localLlm.extractJsonPayload(fenced)), {
    translatedText: "ขอบคุณ",
    reading: "ありがとう",
  });

  const plainFence = '```\n{"translatedText":"อรุณสวัสดิ์"}\n```';
  assert.deepEqual(toHostRealm(localLlm.extractJsonPayload(plainFence)), {
    translatedText: "อรุณสวัสดิ์",
  });

  const withThink =
    '<think>Consider {draft: "ignore me"} carefully.</think>\n{"translatedText":"ตัวอย่าง {วงเล็บ} ในข้อความ"} Trailing note.';
  assert.deepEqual(toHostRealm(localLlm.extractJsonPayload(withThink)), {
    translatedText: "ตัวอย่าง {วงเล็บ} ในข้อความ",
  });

  const orphanCloseThink = 'reasoning before close tag</think>\n{"translatedText":"สำเร็จ"}';
  assert.deepEqual(toHostRealm(localLlm.extractJsonPayload(orphanCloseThink)), {
    translatedText: "สำเร็จ",
  });

  const strayPrefixBrace = 'Note {not json}: {"translatedText":"ผ่านแล้ว"}';
  assert.deepEqual(toHostRealm(localLlm.extractJsonPayload(strayPrefixBrace)), {
    translatedText: "ผ่านแล้ว",
  });
});

test("extractJsonPayload rejects empty, non-object, and malformed payloads with LOCAL_AI_INVALID_JSON", () => {
  const invalidPayloads = [
    "",
    "   ",
    "<think>only thoughts</think>",
    "plain text without json",
    '["array", "not", "object"]',
    '"just a string"',
    '{"unclosed": "value"',
    '{"broken": tru}',
  ];

  for (const payload of invalidPayloads) {
    assert.throws(
      () => localLlm.extractJsonPayload(payload),
      (err) => {
        const classified = localLlm.classifyLocalLlmError(err);
        return classified.code === "LOCAL_AI_INVALID_JSON" && classified.httpStatus === 502;
      },
      `Expected payload to fail JSON extraction: ${JSON.stringify(payload)}`
    );
  }
});

// ─── 3. Model Listing (/v1/models) ───────────────────────────────────────────

test("listLocalModels returns deduplicated sorted IDs and handles HTTP errors, redirects, and offline ports", async () => {
  const stub = await startStubServer((req, res) => {
    if (req.url === "/v1/models" && req.method === "GET") {
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(
        JSON.stringify({
          object: "list",
          data: [
            { id: "qwen2.5:7b" },
            { id: "gemma3:12b" },
            { id: "qwen2.5:7b" },
            { id: "  gemma3:4b  " },
            { id: "" },
          ],
        })
      );
      return;
    }
    res.writeHead(404);
    res.end();
  });

  try {
    const models = await localLlm.listLocalModels(`${stub.baseUrl}/`);
    assert.deepEqual(toHostRealm(models), ["gemma3:12b", "gemma3:4b", "qwen2.5:7b"]);
  } finally {
    await stub.close();
  }

  // HTTP 500 error must map cleanly to LOCAL_AI_OFFLINE without leaking internal server details
  const secretLeak = "INTERNAL_STACK_TRACE_SECRET_XYZ";
  const errStub = await startStubServer((_req, res) => {
    res.writeHead(500, { "Content-Type": "text/plain" });
    res.end(secretLeak);
  });
  try {
    await assert.rejects(
      () => localLlm.listLocalModels(errStub.baseUrl),
      (err) => {
        const classified = localLlm.classifyLocalLlmError(err);
        return (
          classified.code === "LOCAL_AI_OFFLINE" &&
          classified.httpStatus === 503 &&
          !classified.userMessage.includes(secretLeak)
        );
      }
    );
  } finally {
    await errStub.close();
  }

  // HTTP 302 redirect must be rejected (redirect: "error")
  const redirectStub = await startStubServer((_req, res) => {
    res.writeHead(302, { Location: "http://example.com/v1/models" });
    res.end();
  });
  try {
    await assert.rejects(
      () => localLlm.listLocalModels(redirectStub.baseUrl),
      (err) => localLlm.classifyLocalLlmError(err).code === "LOCAL_AI_OFFLINE"
    );
  } finally {
    await redirectStub.close();
  }

  // Unreachable loopback port -> LOCAL_AI_OFFLINE
  const offlineUrl = await getUnboundLoopbackUrl();
  await assert.rejects(
    () => localLlm.listLocalModels(offlineUrl, { timeoutMs: 1000 }),
    (err) => {
      const classified = localLlm.classifyLocalLlmError(err);
      return classified.code === "LOCAL_AI_OFFLINE" && classified.httpStatus === 503;
    }
  );
});

// ─── 4. Translation & Vocabulary via Local Stub Server ───────────────────────

test("translateCoreLocal sends expected OpenAI-compatible payload, normalizes fields, and passes ModelTranslationOutputSchema", async () => {
  let capturedBody = null;
  const stub = await startStubServer(async (req, res) => {
    assert.equal(req.url, "/v1/chat/completions");
    assert.equal(req.method, "POST");
    capturedBody = await readRequestJson(req);
    res.writeHead(200, { "Content-Type": "application/json" });
    res.end(
      JSON.stringify({
        choices: [
          {
            message: {
              content:
                '<think>Analyze Japanese sentence.</think>\n```json\n{"reading":"わたしはかきごおりがだいすきです","translatedText":"ฉันชอบน้ำแข็งไสมาก","sourceLanguage":"Japanese"}\n```',
            },
          },
        ],
      })
    );
  });

  try {
    const result = await localLlm.translateCoreLocal(
      "私はかき氷が大好きです",
      "auto",
      "Thai",
      { baseUrl: stub.baseUrl, model: "gemma3:12b" },
      { context: ["夏はとても暑いです。"] }
    );

    assert.equal(capturedBody.model, "gemma3:12b");
    assert.equal(capturedBody.temperature, 0.2);
    assert.equal(capturedBody.stream, false);
    assert.ok(Array.isArray(capturedBody.messages) && capturedBody.messages.length === 2);
    assert.ok(capturedBody.messages[1].content.includes("夏はとても暑いです。"));

    assert.deepEqual(result, {
      originalText: "私はかき氷が大好きです",
      reading: "わたしはかきごおりがだいすきです",
      translatedText: "ฉันชอบน้ำแข็งไสมาก",
      sourceLanguage: "Japanese",
      targetLanguage: "Thai",
    });
  } finally {
    await stub.close();
  }
});

test("translateVocabularyLocal normalizes optional null/missing fields and validates against VocabularyResultSchema", async () => {
  const stub = await startStubServer(async (req, res) => {
    await readRequestJson(req);
    res.writeHead(200, { "Content-Type": "application/json" });
    res.end(
      JSON.stringify({
        choices: [
          {
            message: {
              content: JSON.stringify({
                sourceLanguage: "Japanese",
                word: "食べる",
                reading: "たべる",
                partOfSpeech: "คำกริยา (Ichidan)",
                meaning: "กิน",
                explanation: null,
                usageNote: "",
                kanjiBreakdown: [{ kanji: "食", reading: "た・ショク", meaning: "อาหาร / กิน" }],
                relatedWords: null,
                examples: [{ original: "ご飯を食べる", translation: "กินข้าว" }],
                grammarPoints: null,
                uncertain: false,
              }),
            },
          },
        ],
      })
    );
  });

  try {
    const vocab = await localLlm.translateVocabularyLocal("食べる", "Japanese", {
      baseUrl: stub.baseUrl,
      model: "qwen2.5:7b",
    });

    assert.equal(vocab.sourceLanguage, "Japanese");
    assert.equal(vocab.word, "食べる");
    assert.equal(vocab.reading, "たべる");
    assert.deepEqual(vocab.meaning, ["กิน"]);
    assert.equal(vocab.explanation, "");
    assert.equal(vocab.usageNote, null);
    assert.deepEqual(vocab.relatedWords, []);
    assert.deepEqual(vocab.examples, [{ original: "ご飯を食べる", reading: "", translation: "กินข้าว" }]);
    assert.equal(vocab.grammarPoints, null);
    assert.equal(vocab.kanjiBreakdown?.length, 1);
  } finally {
    await stub.close();
  }
});

test("translateCoreLocal & translateVocabularyLocal classify invalid JSON, model-not-found, timeout, and abort predictably", async () => {
  const secretServerDetail = "SENSITIVE_SERVER_PATH_C:\\Users\\secret";
  let mode = "bad-json";
  let slowTimer = null;

  const stub = await startStubServer(async (req, res) => {
    await readRequestJson(req);
    if (mode === "bad-json") {
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ choices: [{ message: { content: "Sorry, I cannot output JSON." } }] }));
      return;
    }
    if (mode === "empty-translation") {
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(
        JSON.stringify({
          choices: [{ message: { content: '{"originalText":"猫","translatedText":"","sourceLanguage":"Japanese"}' } }],
        })
      );
      return;
    }
    if (mode === "missing-model-404") {
      res.writeHead(404, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ error: `model not found: ${secretServerDetail}` }));
      return;
    }
    if (mode === "missing-model-400") {
      res.writeHead(400, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ error: `The model 'nope' does not exist (${secretServerDetail})` }));
      return;
    }
    if (mode === "slow") {
      slowTimer = setTimeout(() => {
        if (!res.writableEnded) {
          res.writeHead(200, { "Content-Type": "application/json" });
          res.end(JSON.stringify({ choices: [{ message: { content: '{"translatedText":"ช้า"}' } }] }));
        }
      }, 1500);
      req.on("close", () => {
        if (slowTimer) {
          clearTimeout(slowTimer);
          slowTimer = null;
        }
      });
      return;
    }
  });

  try {
    // 1. Invalid JSON from model -> LOCAL_AI_INVALID_JSON (502)
    mode = "bad-json";
    await assert.rejects(
      () => localLlm.translateCoreLocal("猫", "Japanese", "Thai", { baseUrl: stub.baseUrl, model: "gemma3:4b" }),
      (err) => {
        const c = localLlm.classifyLocalLlmError(err);
        return c.code === "LOCAL_AI_INVALID_JSON" && c.httpStatus === 502;
      }
    );

    // 2. Empty required field -> Zod fails -> LOCAL_AI_INVALID_JSON (502)
    mode = "empty-translation";
    await assert.rejects(
      () => localLlm.translateCoreLocal("猫", "Japanese", "Thai", { baseUrl: stub.baseUrl, model: "gemma3:4b" }),
      (err) => localLlm.classifyLocalLlmError(err).code === "LOCAL_AI_INVALID_JSON"
    );

    // 3. HTTP 404 model not found -> LOCAL_AI_MODEL_NOT_FOUND (404), no server detail leaked
    mode = "missing-model-404";
    await assert.rejects(
      () => localLlm.translateVocabularyLocal("猫", "Japanese", { baseUrl: stub.baseUrl, model: "missing:latest" }),
      (err) => {
        const c = localLlm.classifyLocalLlmError(err);
        return (
          c.code === "LOCAL_AI_MODEL_NOT_FOUND" &&
          c.httpStatus === 404 &&
          !c.userMessage.includes(secretServerDetail)
        );
      }
    );

    // 4. HTTP 400 "model does not exist" -> LOCAL_AI_MODEL_NOT_FOUND (404)
    mode = "missing-model-400";
    await assert.rejects(
      () => localLlm.translateCoreLocal("猫", "Japanese", "Thai", { baseUrl: stub.baseUrl, model: "nope" }),
      (err) => {
        const c = localLlm.classifyLocalLlmError(err);
        return (
          c.code === "LOCAL_AI_MODEL_NOT_FOUND" &&
          c.httpStatus === 404 &&
          !c.userMessage.includes(secretServerDetail)
        );
      }
    );

    // 5. Blank model name -> LOCAL_AI_MODEL_NOT_FOUND before network call
    await assert.rejects(
      () => localLlm.translateCoreLocal("猫", "Japanese", "Thai", { baseUrl: stub.baseUrl, model: "   " }),
      (err) => localLlm.classifyLocalLlmError(err).code === "LOCAL_AI_MODEL_NOT_FOUND"
    );

    // 6. Timeout -> LOCAL_AI_TIMEOUT (504)
    mode = "slow";
    await assert.rejects(
      () =>
        localLlm.translateCoreLocal(
          "猫",
          "Japanese",
          "Thai",
          { baseUrl: stub.baseUrl, model: "gemma3:12b" },
          { timeoutMs: 80 }
        ),
      (err) => {
        const c = localLlm.classifyLocalLlmError(err);
        return c.code === "LOCAL_AI_TIMEOUT" && c.httpStatus === 504;
      }
    );

    // 7. Mid-flight AbortController cancellation -> LOCAL_AI_ABORTED (499)
    const ac = new AbortController();
    setTimeout(() => ac.abort(), 50);
    await assert.rejects(
      () =>
        localLlm.translateCoreLocal(
          "猫",
          "Japanese",
          "Thai",
          { baseUrl: stub.baseUrl, model: "gemma3:12b" },
          { signal: ac.signal, timeoutMs: 5000 }
        ),
      (err) => {
        const c = localLlm.classifyLocalLlmError(err);
        return c.code === "LOCAL_AI_ABORTED" && c.httpStatus === 499;
      }
    );

    // 8. Pre-aborted signal -> LOCAL_AI_ABORTED (499) immediately
    const preAborted = new AbortController();
    preAborted.abort();
    await assert.rejects(
      () =>
        localLlm.translateVocabularyLocal(
          "猫",
          "Japanese",
          { baseUrl: stub.baseUrl, model: "gemma3:12b" },
          { signal: preAborted.signal }
        ),
      (err) => localLlm.classifyLocalLlmError(err).code === "LOCAL_AI_ABORTED"
    );
  } finally {
    if (slowTimer) clearTimeout(slowTimer);
    await stub.close();
  }
});

// ─── 5. Settings Persistence, Recovery, Warning Gate & Cache-Key Isolation ───

test("local-ai-settings provides SSR-safe defaults, persists updates, and recovers safely from corrupt or throwing storage", () => {
  // SSR (no window)
  const ssrMod = loadTsModule("lib/local-ai-settings.ts");
  assert.deepEqual(toHostRealm(ssrMod.getLocalAiSettings()), {
    enabled: false,
    preset: "ollama",
    baseUrl: "http://127.0.0.1:11434",
    model: "",
    fallbackToGemini: false,
    warningAcknowledged: false,
  });
  assert.equal(ssrMod.saveLocalAiSettings({ enabled: true }).enabled, true);

  // Normal localStorage persistence & preset URL switching
  const mem = createMemoryStorage();
  const browserMod = loadTsModule("lib/local-ai-settings.ts", { window: { localStorage: mem } });

  const afterLmStudio = browserMod.saveLocalAiSettings({
    preset: "lmstudio",
    model: "  gemma3:12b  ",
    warningAcknowledged: true,
    enabled: true,
  });
  assert.deepEqual(toHostRealm(afterLmStudio), {
    enabled: true,
    preset: "lmstudio",
    baseUrl: "http://127.0.0.1:1234",
    model: "gemma3:12b",
    fallbackToGemini: false,
    warningAcknowledged: true,
  });
  assert.equal(mem.getItem("kotoba.localAi.enabled"), "true");
  assert.equal(mem.getItem("kotoba.localAi.preset"), "lmstudio");
  assert.equal(mem.getItem("kotoba.localAi.baseUrl"), "http://127.0.0.1:1234");
  assert.equal(mem.getItem("kotoba.localAi.model"), "gemma3:12b");
  assert.equal(mem.getItem("kotoba.localAi.fallbackToGemini"), "false");
  assert.equal(mem.getItem("kotoba.localAi.warningAcknowledged.v1"), "true");
  assert.deepEqual(toHostRealm(browserMod.getLocalAiSettings()), toHostRealm(afterLmStudio));

  // Custom loopback URL preserved
  const afterCustom = browserMod.saveLocalAiSettings({
    preset: "custom",
    baseUrl: "http://localhost:8080/",
  });
  assert.equal(afterCustom.baseUrl, "http://localhost:8080");

  // Corrupt / hostile localStorage values recover safely without throwing
  const corruptStorage = createMemoryStorage({
    "kotoba.localAi.enabled": "yes-corrupt",
    "kotoba.localAi.preset": "evil-cloud",
    "kotoba.localAi.baseUrl": "https://evil.example.com:443",
    "kotoba.localAi.model": "\u0000\u0007  ",
    "kotoba.localAi.fallbackToGemini": "1",
    "kotoba.localAi.warningAcknowledged.v1": "{broken",
  });
  const corruptMod = loadTsModule("lib/local-ai-settings.ts", {
    window: { localStorage: corruptStorage },
  });
  assert.deepEqual(toHostRealm(corruptMod.getLocalAiSettings()), {
    enabled: false,
    preset: "ollama",
    baseUrl: "http://127.0.0.1:11434",
    model: "",
    fallbackToGemini: false,
    warningAcknowledged: false,
  });

  // Throwing localStorage never throws to callers
  const throwingStorage = {
    getItem() {
      throw new Error("SecurityError");
    },
    setItem() {
      throw new Error("QuotaExceededError");
    },
  };
  const throwingMod = loadTsModule("lib/local-ai-settings.ts", {
    window: { localStorage: throwingStorage },
  });
  assert.equal(throwingMod.getLocalAiSettings().enabled, false);
  assert.doesNotThrow(() => throwingMod.saveLocalAiSettings({ enabled: true }));
});

test("shouldShowLocalAiHardwareWarning & Local AI cache-key helpers isolate model:'' vs model:'local:gemma3:12b'", () => {
  const settingsMod = loadTsModule("lib/local-ai-settings.ts");

  // First-time warning gating
  assert.equal(
    settingsMod.shouldShowLocalAiHardwareWarning({ enabled: false, warningAcknowledged: false }),
    true
  );
  assert.equal(
    settingsMod.shouldShowLocalAiHardwareWarning({ enabled: false, warningAcknowledged: false }, true),
    true
  );
  assert.equal(
    settingsMod.shouldShowLocalAiHardwareWarning({ enabled: false, warningAcknowledged: false }, false),
    false
  );
  assert.equal(
    settingsMod.shouldShowLocalAiHardwareWarning({ enabled: false, warningAcknowledged: true }),
    false
  );
  assert.equal(
    settingsMod.shouldShowLocalAiHardwareWarning({ enabled: true, warningAcknowledged: true }),
    false
  );
  assert.equal(
    settingsMod.shouldShowLocalAiHardwareWarning({ enabled: true, warningAcknowledged: false }),
    false
  );

  // Cache-key helpers
  assert.equal(settingsMod.buildLocalCacheModelKey("gemma3:12b"), "local:gemma3:12b");
  assert.equal(settingsMod.buildLocalCacheModelKey("  qwen2.5:7b  "), "local:qwen2.5:7b");
  assert.equal(settingsMod.buildLocalCacheModelKey(""), "");
  assert.equal(settingsMod.buildLocalCacheModelKey("   "), "");
  assert.equal(settingsMod.isLocalCacheModelKey("local:gemma3:12b"), true);
  assert.equal(settingsMod.isLocalCacheModelKey("local:"), false);
  assert.equal(settingsMod.isLocalCacheModelKey(""), false);
  assert.equal(settingsMod.isLocalCacheModelKey("gemini-3.8-flash"), false);

  // Real Cache v2 7-tuple key isolation
  const geminiKey = translationCache.buildTranslationCacheKey({
    text: "今日はいい天気ですね",
    sourceLanguage: "Japanese",
    targetLanguage: "Thai",
    task: "translation",
    context: [],
    model: "",
    promptVersion: translationCache.TRANSLATION_CACHE_PROMPT_VERSION,
  });
  const localKey = translationCache.buildTranslationCacheKey({
    text: "今日はいい天気ですね",
    sourceLanguage: "Japanese",
    targetLanguage: "Thai",
    task: "translation",
    context: [],
    model: settingsMod.buildLocalCacheModelKey("gemma3:12b"),
    promptVersion: translationCache.TRANSLATION_CACHE_PROMPT_VERSION,
  });
  assert.notEqual(geminiKey, localKey);
  assert.ok(localKey.includes("local:gemma3:12b"));
});

function loadRouteForContract(relPath, dependencies) {
  const source = fs.readFileSync(path.resolve(relPath), "utf8");
  const output = ts.transpileModule(source, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020 },
  }).outputText;
  const mod = { exports: {} };
  vm.runInNewContext(output, {
    module: mod,
    exports: mod.exports,
    require: (name) => {
      if (Object.prototype.hasOwnProperty.call(dependencies, name)) return dependencies[name];
      throw new Error("Unexpected route dependency: " + name);
    },
  });
  return mod.exports;
}

test("translation schema defaults to Gemini and requires a complete local configuration", () => {
  const { TranslationRequestSchema, TranslationSuccessResponseSchema } = loadTsModule("lib/schemas.ts");
  assert.equal(TranslationRequestSchema.parse({ text: "猫" }).provider, "gemini");
  assert.equal(TranslationRequestSchema.safeParse({ text: "猫", provider: "local" }).success, false);
  assert.equal(TranslationRequestSchema.safeParse({ text: "猫", provider: "local", localConfig: { baseUrl: "http://localhost:1234", model: " " } }).success, false);
  assert.equal(TranslationRequestSchema.parse({ text: "猫", provider: "local", localConfig: { baseUrl: "http://localhost:1234", model: " test " } }).localConfig.model, "test");
  const data = { originalText: "猫", translatedText: "แมว", sourceLanguage: "Japanese", targetLanguage: "Thai" };
  assert.equal(TranslationSuccessResponseSchema.safeParse({ success: true, data }).success, true);
  assert.equal(TranslationSuccessResponseSchema.safeParse({ success: true, data, provider: "local", modelUsed: "test" }).success, true);
});

test("translate route dispatches local requests without calling Gemini and preserves legacy default", async () => {
  const schemas = loadTsModule("lib/schemas.ts");
  const local = loadTsModule("lib/local-llm.ts");
  const calls = [];
  let failLocalWith = null;
  const data = { originalText: "猫", reading: "ねこ", translatedText: "แมว", sourceLanguage: "Japanese", targetLanguage: "Thai" };
  const vocab = {
    word: "猫",
    reading: "ねこ",
    sourceLanguage: "Japanese",
    meaning: ["แมว"],
    explanation: "",
    relatedWords: [],
    examples: [],
  };
  const route = loadRouteForContract("app/api/translate/route.ts", {
    "next/server": { NextResponse: { json: (body, options) => ({ body, status: options?.status ?? 200 }) } },
    "@/lib/schemas": schemas,
    "@/lib/ip-rate-limiter": loadTsModule("lib/ip-rate-limiter.ts"),
    "@/lib/gemini": {
      recordRequestValidationFailure() {},
      translateCore: async () => { calls.push("gemini"); return data; },
      translateText: async () => { calls.push("gemini-vocab"); return vocab; },
    },
    "@/lib/cloud-llm": {
      classifyCloudLlmError: () => ({ code: "CLOUD_AI_UPSTREAM_ERROR", httpStatus: 502, userMessage: "err" }),
      translateCoreCloud: async () => { calls.push("cloud"); return data; },
      translateVocabularyCloud: async () => { calls.push("cloud-vocab"); return vocab; },
    },
    "@/lib/local-llm": {
      classifyLocalLlmError: local.classifyLocalLlmError,
      translateCoreLocal: async () => {
        calls.push("local");
        if (failLocalWith) throw failLocalWith;
        return data;
      },
      translateVocabularyLocal: async () => { calls.push("local-vocab"); return vocab; },
    },
  });
  const request = (body, signal = new AbortController().signal) => ({ json: async () => body, signal });
  const config = { baseUrl: "http://localhost:1234", model: "test" };
  const translated = await route.POST(request({ text: "猫", provider: "local", localConfig: config }));
  assert.equal(schemas.TranslationSuccessResponseSchema.safeParse(translated.body).success, true);
  assert.equal(translated.body.provider, "local");
  assert.equal(translated.body.modelUsed, "test");
  assert.equal(translated.body.data.translatedText, "แมว");
  const analyzed = await route.POST(request({ text: "猫", task: "vocabulary", provider: "local", localConfig: config }));
  assert.equal(schemas.TranslationSuccessResponseSchema.safeParse(analyzed.body).success, true);
  assert.equal(analyzed.body.data.vocabularyDetails.word, "猫");
  const invalid = await route.POST(request({ text: "猫", provider: "local" }));
  assert.equal(invalid.status, 400);

  // Local AI errors return structured Thai error and NEVER fall back to Gemini
  failLocalWith = new local.LocalLlmError("LOCAL_AI_OFFLINE");
  const offlineRes = await route.POST(request({ text: "猫", provider: "local", localConfig: config }));
  assert.equal(offlineRes.status, 503);
  assert.equal(offlineRes.body.success, false);
  assert.equal(offlineRes.body.error.code, "LOCAL_AI_OFFLINE");
  assert.ok(offlineRes.body.error.message.includes("Local AI"));

  const abortedController = new AbortController();
  abortedController.abort();
  const abortedRes = await route.POST(
    request({ text: "猫", provider: "local", localConfig: config }, abortedController.signal)
  );
  assert.equal(abortedRes.status, 499);
  assert.equal(abortedRes.body.error.code, "LOCAL_AI_ABORTED");
  failLocalWith = null;

  await route.POST(request({ text: "猫", language: "Japanese" }));
  assert.deepEqual(calls, ["local", "local-vocab", "local", "local", "gemini"]);
});

test("local AI status validates loopback before probing and returns structured errors", async () => {
  const local = loadTsModule("lib/local-llm.ts");
  let probes = 0;
  const route = loadRouteForContract("app/api/local-llm/status/route.ts", {
    "next/server": { NextResponse: { json: (body, options) => ({ body, status: options?.status ?? 200 }) } },
    "@/lib/local-llm": {
      ...local,
      listLocalModels: async (_url, options) => {
        probes++;
        assert.equal(options.timeoutMs, 4000);
        return ["test"];
      },
    },
  });
  const request = (body) => ({ json: async () => body, signal: new AbortController().signal });
  const invalid = await route.POST(request({ baseUrl: "http://example.com:1234" }));
  assert.equal(invalid.status, 400);
  assert.equal(invalid.body.error.code, "LOCAL_AI_INVALID_URL");
  assert.equal(probes, 0);
  const valid = await route.POST(request({ baseUrl: "http://localhost:1234/" }));
  assert.equal(valid.body.ok, true);
  assert.equal(valid.body.baseUrl, "http://localhost:1234");
  assert.equal(probes, 1);
});

// ─── 6. Stage C Frontend Routing, Cache Asymmetry & Badge Helpers ────────────

test("resolveLocalAiRouting enforces strict Zero-Token defaults, asymmetric Cache v2 probe order, and explicit Gemini escalation", () => {
  const localUi = loadTsModule("lib/local-ai-ui.ts");

  const baseSettings = {
    enabled: false,
    preset: "ollama",
    baseUrl: "http://127.0.0.1:11434",
    model: "gemma3:12b",
    fallbackToGemini: false,
    warningAcknowledged: true,
  };

  // 1. Local AI OFF -> Gemini only, never probes local cache
  assert.deepEqual(toHostRealm(localUi.resolveLocalAiRouting(baseSettings)), {
    provider: "gemini",
    cacheProbeModels: [""],
    cacheWriteModel: "",
    fallbackToGemini: false,
    missingModelError: null,
  });

  // 2. Local AI ON + model set + fallback OFF -> probes Gemini cache first, then local cache; writes local:<model>
  assert.deepEqual(
    toHostRealm(localUi.resolveLocalAiRouting({ ...baseSettings, enabled: true })),
    {
      provider: "local",
      localConfig: { baseUrl: "http://127.0.0.1:11434", model: "gemma3:12b" },
      cacheProbeModels: ["", "local:gemma3:12b"],
      cacheWriteModel: "local:gemma3:12b",
      fallbackToGemini: false,
      missingModelError: null,
    }
  );

  // 3. Local AI ON + fallback ON -> enables automatic Gemini fallback
  const withFallback = localUi.resolveLocalAiRouting({
    ...baseSettings,
    enabled: true,
    fallbackToGemini: true,
  });
  assert.equal(withFallback.provider, "local");
  assert.equal(withFallback.fallbackToGemini, true);

  // 4. Local AI ON + missing model + fallback OFF -> blocks silent Gemini spend with Thai error
  const missingStrict = localUi.resolveLocalAiRouting({
    ...baseSettings,
    enabled: true,
    model: "   ",
    fallbackToGemini: false,
  });
  assert.equal(missingStrict.provider, "local");
  assert.equal(missingStrict.fallbackToGemini, false);
  assert.ok(typeof missingStrict.missingModelError === "string" && missingStrict.missingModelError.includes("Settings"));

  // 5. Local AI ON + missing model + fallback ON -> transparently routes to Gemini
  const missingFallback = localUi.resolveLocalAiRouting({
    ...baseSettings,
    enabled: true,
    model: "",
    fallbackToGemini: true,
  });
  assert.equal(missingFallback.provider, "gemini");
  assert.equal(missingFallback.missingModelError, null);

  // 6. Explicit Gemini escalation always bypasses Local AI even when ON
  assert.deepEqual(
    toHostRealm(
      localUi.resolveLocalAiRouting(
        { ...baseSettings, enabled: true, fallbackToGemini: true },
        { forceProvider: "gemini" }
      )
    ),
    {
      provider: "gemini",
      cacheProbeModels: [""],
      cacheWriteModel: "",
      fallbackToGemini: false,
      missingModelError: null,
    }
  );
});

test("Stage C UI helpers format badges, extract cache model tags, build payloads, and wire both /translation and /ocr", () => {
  const localUi = loadTsModule("lib/local-ai-ui.ts");

  assert.equal(localUi.buildLocalAiBadgeText("gemma3:12b"), "จาก AI ในเครื่อง (0 Token) · gemma3:12b");
  assert.equal(localUi.buildLocalAiBadgeText(""), "จาก AI ในเครื่อง (0 Token)");
  assert.equal(
    localUi.buildLocalAiBadgeText("qwen2.5:7b", { fromCache: true }),
    "จากแคช AI ในเครื่อง (0 Token) · qwen2.5:7b"
  );
  assert.equal(localUi.extractModelFromCacheKey("local:gemma3:12b"), "gemma3:12b");
  assert.equal(localUi.extractModelFromCacheKey(""), null);
  assert.equal(localUi.extractModelFromCacheKey("gemini-3.8-flash"), null);

  const localBody = toHostRealm(
    localUi.buildTranslateRequestPayload({
      text: "今日は雨です",
      sourceLanguage: "Japanese",
      targetLanguage: "Thai",
      task: "translation",
      context: ["昨日は晴れでした"],
      provider: "local",
      localConfig: { baseUrl: "http://127.0.0.1:11434", model: "gemma3:12b" },
    })
  );
  assert.deepEqual(localBody, {
    text: "今日は雨です",
    sourceLanguage: "Japanese",
    targetLanguage: "Thai",
    task: "translation",
    context: ["昨日は晴れでした"],
    provider: "local",
    localConfig: { baseUrl: "http://127.0.0.1:11434", model: "gemma3:12b" },
  });

  const geminiBody = toHostRealm(
    localUi.buildTranslateRequestPayload({
      text: "今日は雨です",
      sourceLanguage: "Japanese",
      task: "translation",
      context: [],
      provider: "gemini",
    })
  );
  assert.deepEqual(geminiBody, {
    text: "今日は雨です",
    sourceLanguage: "Japanese",
    targetLanguage: "Thai",
    task: "translation",
  });

  // Guard: both pages/hooks consume resolveLocalAiRouting and support explicit Gemini escalation
  const translationSrc = [
    fs.readFileSync(path.resolve("app/translation/page.tsx"), "utf-8"),
    fs.readFileSync(path.resolve("hooks/useTranslationFlow.ts"), "utf-8"),
  ].join("\n");
  const ocrSrc = [
    fs.readFileSync(path.resolve("app/ocr/page.tsx"), "utf-8"),
    fs.readFileSync(path.resolve("hooks/useOcrFlow.ts"), "utf-8"),
  ].join("\n");
  for (const [label, src] of [
    ["app/translation/page.tsx", translationSrc],
    ["app/ocr/page.tsx", ocrSrc],
  ]) {
    assert.ok(src.includes("resolveLocalAiRouting("), `${label} must call resolveLocalAiRouting`);
    assert.ok(src.includes('forceProvider: "gemini"'), `${label} must support explicit Gemini escalation`);
    assert.ok(src.includes("buildTranslateRequestPayload("), `${label} must use buildTranslateRequestPayload`);
  }
});

// ─── 7. Stage D Hardware IPC, Modal Gating & Settings Integration ────────────

test("Stage D: readSystemHardwareInfoSafe & formatSystemHardwareSummary handle Electron, browser, and malformed IPC safely", async () => {
  const localUi = loadTsModule("lib/local-ai-ui.ts");

  // Electron IPC returning valid coarse metrics
  const electronInfo = await localUi.readSystemHardwareInfoSafe({
    getSystemHardwareInfo: async () => ({ totalRamGb: 32, cpuCores: 16, platform: "win32" }),
  });
  assert.deepEqual(toHostRealm(electronInfo), {
    totalRamGb: 32,
    cpuCores: 16,
    platform: "win32",
  });
  assert.equal(
    localUi.formatSystemHardwareSummary(electronInfo),
    "เครื่องนี้ตรวจพบ: RAM 32 GB · CPU 16 คอร์"
  );

  // Browser environment (no electronAPI or missing method) -> null, never throws
  assert.equal(await localUi.readSystemHardwareInfoSafe(undefined), null);
  assert.equal(await localUi.readSystemHardwareInfoSafe(null), null);
  assert.equal(await localUi.readSystemHardwareInfoSafe({}), null);
  assert.equal(localUi.formatSystemHardwareSummary(null), null);

  // Rejecting IPC or malformed values -> safe null fallback
  assert.equal(
    await localUi.readSystemHardwareInfoSafe({
      getSystemHardwareInfo: async () => {
        throw new Error("IPC unavailable");
      },
    }),
    null
  );
  assert.equal(
    await localUi.readSystemHardwareInfoSafe({
      getSystemHardwareInfo: async () => ({ totalRamGb: 0, cpuCores: 8, platform: "win32" }),
    }),
    null
  );
  assert.equal(
    await localUi.readSystemHardwareInfoSafe({
      getSystemHardwareInfo: async () => ({ totalRamGb: Number.NaN, cpuCores: -2, platform: "" }),
    }),
    null
  );

  // Verify the 3 advisory tiers are present with required Minimum / Recommended / Best specs
  const tiers = toHostRealm(localUi.LOCAL_AI_HARDWARE_TIERS);
  assert.equal(tiers.length, 3);
  assert.deepEqual(
    tiers.map((t) => [t.id, t.ram, t.storage]),
    [
      ["minimum", "16 GB", "10 GB SSD"],
      ["recommended", "32 GB", "25 GB NVMe"],
      ["best", "64 GB", "50 GB+ NVMe"],
    ]
  );
});

test("Stage D: first-time modal confirmation gating, preset persistence, and Electron/Settings wiring guards", () => {
  const mem = createMemoryStorage();
  const settingsMod = loadTsModule("lib/local-ai-settings.ts", {
    window: { localStorage: mem },
  });

  // 1. Fresh state: enabling triggers first-time modal; canceling keeps enabled=false
  const initial = settingsMod.getLocalAiSettings();
  assert.equal(initial.enabled, false);
  assert.equal(initial.fallbackToGemini, false);
  assert.equal(initial.warningAcknowledged, false);
  assert.equal(settingsMod.shouldShowLocalAiHardwareWarning(initial, true), true);

  // 2. Confirming modal acknowledges warning and enables Local AI
  const afterConfirm = settingsMod.saveLocalAiSettings({
    warningAcknowledged: true,
    enabled: true,
  });
  assert.equal(afterConfirm.enabled, true);
  assert.equal(afterConfirm.warningAcknowledged, true);

  // 3. Disabling and re-enabling does NOT re-trigger the first-time modal
  const afterDisable = settingsMod.saveLocalAiSettings({ enabled: false });
  assert.equal(afterDisable.enabled, false);
  assert.equal(settingsMod.shouldShowLocalAiHardwareWarning(afterDisable, true), false);

  // 4. Presets switch URL cleanly; invalid custom URL never persists non-loopback host
  const lm = settingsMod.saveLocalAiSettings({ preset: "lmstudio" });
  assert.equal(lm.baseUrl, "http://127.0.0.1:1234");
  const badCustom = settingsMod.saveLocalAiSettings({
    preset: "custom",
    baseUrl: "https://remote.example.com:443",
  });
  assert.equal(badCustom.baseUrl, "http://127.0.0.1:11434");

  // 5. Fallback toggle persists explicitly and remains false by default
  assert.equal(settingsMod.getLocalAiSettings().fallbackToGemini, false);
  assert.equal(settingsMod.saveLocalAiSettings({ fallbackToGemini: true }).fallbackToGemini, true);
  assert.equal(settingsMod.saveLocalAiSettings({ fallbackToGemini: false }).fallbackToGemini, false);

  // 6. Wiring guards for Electron IPC, Hardware Modal, and SettingsPanel
  const mainSrc = fs.readFileSync(path.resolve("electron/main.ts"), "utf-8");
  const preloadSrc = fs.readFileSync(path.resolve("electron/preload.ts"), "utf-8");
  const dtsSrc = fs.readFileSync(path.resolve("types/electron.d.ts"), "utf-8");
  const modalSrc = fs.readFileSync(path.resolve("components/LocalAiHardwareModal.tsx"), "utf-8");
  const settingsSrc = fs.readFileSync(path.resolve("components/SettingsPanel.tsx"), "utf-8");

  assert.ok(mainSrc.includes('ipcMain.handle("get-system-hardware-info"'), "electron/main.ts must register get-system-hardware-info");
  assert.ok(mainSrc.includes("if (!fromApp(event)) return null;"), "get-system-hardware-info must gate on fromApp(event)");
  assert.ok(preloadSrc.includes('ipcRenderer.invoke("get-system-hardware-info")'), "electron/preload.ts must expose getSystemHardwareInfo");
  assert.ok(dtsSrc.includes("getSystemHardwareInfo?:"), "types/electron.d.ts must declare optional getSystemHardwareInfo");
  assert.ok(modalSrc.includes('role="dialog"') && modalSrc.includes('aria-modal="true"'), "LocalAiHardwareModal must be accessible dialog");
  assert.ok(modalSrc.includes("createPortal("), "LocalAiHardwareModal must use createPortal");
  assert.ok(settingsSrc.includes("/api/local-llm/status"), "SettingsPanel must probe /api/local-llm/status");
  assert.ok(settingsSrc.includes("shouldShowLocalAiHardwareWarning("), "SettingsPanel must gate first enable via shouldShowLocalAiHardwareWarning");
  assert.ok(settingsSrc.includes("<LocalAiHardwareModal"), "SettingsPanel must render LocalAiHardwareModal");
});
