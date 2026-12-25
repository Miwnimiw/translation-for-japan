import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import vm from "node:vm";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";

const require = createRequire(import.meta.url);
const ts = require("typescript");

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT_DIR = path.resolve(__dirname, "..");

function loadTsModule(relPath, extraGlobals = {}) {
  const fullPath = path.resolve(ROOT_DIR, relPath);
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
      Math,
      JSON,
      Map,
      Set,
      Promise,
      Array,
      Object,
      Number,
      String,
      Boolean,
      Error,
      TypeError,
      RegExp,
      URL,
      AbortController,
      AbortSignal,
      fetch: globalThis.fetch,
      setTimeout,
      clearTimeout,
      process,
      Buffer,
      ...extraGlobals,
    };
    vm.runInNewContext(transpiled.outputText, sandbox);
    return mod.exports;
  }

  return compileAndRun(fullPath);
}

/**
 * Starts a real local HTTP stub server and returns a `fetchImpl` that validates the
 * outbound HTTPS URL first (inside cloud-llm.ts) and forwards the exact path, method,
 * headers, and body to the local stub server over TCP — zero real network, zero cost.
 */
async function withStubCloudServer(handler, runTest) {
  const recordedRequests = [];
  const server = http.createServer(async (req, res) => {
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    const bodyText = Buffer.concat(chunks).toString("utf-8");
    recordedRequests.push({
      method: req.method,
      url: req.url,
      headers: { ...req.headers },
      bodyText,
      bodyJson: bodyText ? (() => { try { return JSON.parse(bodyText); } catch { return null; } })() : null,
    });
    await handler(req, res, bodyText, recordedRequests);
  });

  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address();

  const fetchImpl = (targetUrl, init) => {
    const parsed = new URL(String(targetUrl));
    const localUrl = `http://127.0.0.1:${port}${parsed.pathname}${parsed.search}`;
    return globalThis.fetch(localUrl, init);
  };

  try {
    await runTest({ fetchImpl, recordedRequests, port });
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
}

// ─── 1. Strict HTTPS-Only SSRF Validation ────────────────────────────────────

test("validateCloudEndpointUrl accepts public HTTPS endpoints and blocks HTTP, loopback, private IP, metadata, IPv6, credentials, and tricks", () => {
  const cloudLlm = loadTsModule("lib/cloud-llm.ts");

  assert.equal(cloudLlm.validateCloudEndpointUrl("https://api.openai.com/v1"), "https://api.openai.com/v1");
  assert.equal(cloudLlm.validateCloudEndpointUrl("https://api.groq.com/openai/v1/"), "https://api.groq.com/openai/v1");
  assert.equal(
    cloudLlm.validateCloudEndpointUrl("  https://gateway.example.com:8443/v1///  "),
    "https://gateway.example.com:8443/v1"
  );

  const blockedUrls = [
    "",
    "http://api.openai.com/v1",
    "ftp://api.openai.com/v1",
    "javascript:alert(1)",
    "https://user:pass@api.openai.com/v1",
    "https://api.openai.com/v1?key=abc",
    "https://api.openai.com/v1#frag",
    "https://localhost/v1",
    "https://sub.localhost/v1",
    "https://127.0.0.1/v1",
    "https://127.0.0.1:8080/v1",
    "https://10.0.0.1/v1",
    "https://172.16.5.1/v1",
    "https://192.168.1.10/v1",
    "https://169.254.169.254/latest/meta-data",
    "https://100.64.0.1/v1",
    "https://0.0.0.0/v1",
    "https://224.0.0.1/v1",
    "https://[::1]/v1",
    "https://[fc00::1]/v1",
    "https://myprinter.local/v1",
    "https://metadata.google.internal/v1",
    "https://intranet/v1",
    "https://2130706433/v1",
    "https://0x7f.0.0.1/v1",
  ];

  for (const bad of blockedUrls) {
    assert.throws(
      () => cloudLlm.validateCloudEndpointUrl(bad),
      (err) => err?.code === "CLOUD_AI_INVALID_URL",
      `Expected CLOUD_AI_INVALID_URL for: ${bad}`
    );
  }

  // Built-in presets ALWAYS pin their official HTTPS URL even if a custom URL is passed
  assert.equal(
    cloudLlm.resolveCloudBaseUrl("openai", "https://evil.example.com/v1"),
    "https://api.openai.com/v1"
  );
  assert.equal(
    cloudLlm.resolveCloudBaseUrl("anthropic", "http://127.0.0.1:9999"),
    "https://api.anthropic.com/v1"
  );
  assert.equal(
    cloudLlm.resolveCloudBaseUrl("custom", "https://custom-ai.example.com/v1/"),
    "https://custom-ai.example.com/v1"
  );
});

// ─── 2. OpenAI-Compatible Mock Server (OpenRouter / Groq / OpenAI / Custom) ──

test("OpenAI-compatible Cloud AI: listCloudModels, testCloudConnection, translateCoreCloud, and translateVocabularyCloud over real stub HTTP server", async () => {
  const cloudLlm = loadTsModule("lib/cloud-llm.ts");
  const SECRET_KEY = "sk-or-v1-test-sentinel-key-98765";

  await withStubCloudServer(
    (req, res) => {
      if (req.method === "GET" && req.url === "/api/v1/models") {
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(
          JSON.stringify({
            data: [
              { id: "openai/gpt-4o-mini" },
              { id: "google/gemma-3-12b-it:free" },
              { id: "openai/gpt-4o-mini" },
            ],
          })
        );
        return;
      }

      if (req.method === "POST" && req.url === "/api/v1/chat/completions") {
        res.writeHead(200, { "Content-Type": "application/json" });
        const isVocab = req.headers["x-test-mode"] === "vocab";
        const body = isVocab
          ? {
              choices: [
                {
                  message: {
                    content:
                      '```json\n{"sourceLanguage":"Japanese","word":"食べる","reading":"たべる","partOfSpeech":"คำกริยา (Ichidan)","meaning":["กิน","รับประทาน"],"explanation":"คำกริยาพื้นฐานหมายถึงกิน","usageNote":null,"kanjiBreakdown":[{"kanji":"食","reading":"しょく","meaning":"อาหาร"}],"relatedWords":[],"examples":[{"original":"ご飯を食べる","reading":"ごはんをたべる","translation":"กินข้าว"}],"grammarPoints":null,"uncertain":false}\n```',
                  },
                },
              ],
            }
          : {
              choices: [
                {
                  message: {
                    content:
                      '<think>Internal reasoning here</think>\n{"originalText":"猫","reading":"ねこ","translatedText":"แมว","sourceLanguage":"Japanese","targetLanguage":"Thai"}',
                  },
                },
              ],
            };
        res.end(JSON.stringify(body));
        return;
      }

      res.writeHead(404, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ error: { message: "not found" } }));
    },
    async ({ fetchImpl, recordedRequests }) => {
      const env = { KOTOBA_CLOUD_KEY_OPENROUTER: SECRET_KEY };

      // 1. listCloudModels
      const models = await cloudLlm.listCloudModels(
        { preset: "openrouter" },
        { env, fetchImpl }
      );
      assert.deepEqual(models, ["google/gemma-3-12b-it:free", "openai/gpt-4o-mini"]);
      assert.equal(recordedRequests[0].headers.authorization, `Bearer ${SECRET_KEY}`);
      assert.equal(recordedRequests[0].headers["x-title"], "Kotoba Translator");

      // 2. testCloudConnection (0-token GET /models)
      const conn = await cloudLlm.testCloudConnection(
        { preset: "openrouter", model: "google/gemma-3-12b-it:free" },
        { env, fetchImpl }
      );
      assert.equal(conn.connected, true);
      assert.equal(conn.provider, "openrouter");
      assert.deepEqual(conn.availableModels, ["google/gemma-3-12b-it:free", "openai/gpt-4o-mini"]);

      // 3. translateCoreCloud (strips <think> block and validates Zod schema)
      const translated = await cloudLlm.translateCoreCloud(
        "猫",
        "Japanese",
        "Thai",
        { preset: "openrouter", model: "google/gemma-3-12b-it:free" },
        { env, fetchImpl, context: ["動物が好きです"] }
      );
      assert.equal(translated.originalText, "猫");
      assert.equal(translated.reading, "ねこ");
      assert.equal(translated.translatedText, "แมว");
      assert.equal(translated.sourceLanguage, "Japanese");
      assert.equal(translated.targetLanguage, "Thai");
      const lastReq = recordedRequests.at(-1);
      assert.equal(lastReq.bodyJson.model, "google/gemma-3-12b-it:free");
      assert.ok(lastReq.bodyJson.messages[1].content.includes("動物が好きです"));
    }
  );
});

// ─── 3. Anthropic Claude Protocol Mock Server ────────────────────────────────

test("Anthropic Claude Cloud AI: sends x-api-key + anthropic-version headers and parses translation & vocabulary JSON", async () => {
  const cloudLlm = loadTsModule("lib/cloud-llm.ts");
  const CLAUDE_KEY = "sk-ant-test-sentinel-key-55555";
  let callIndex = 0;

  await withStubCloudServer(
    (req, res) => {
      callIndex += 1;
      if (req.method === "POST" && req.url === "/v1/messages") {
        res.writeHead(200, { "Content-Type": "application/json" });
        if (callIndex === 1) {
          // testCloudConnection ping
          res.end(JSON.stringify({ content: [{ type: "text", text: "OK" }] }));
          return;
        }
        if (callIndex === 2) {
          // translateCoreCloud
          res.end(
            JSON.stringify({
              content: [
                {
                  type: "text",
                  text: '{"originalText":"ありがとう","reading":"ありがとう","translatedText":"ขอบคุณ","sourceLanguage":"Japanese","targetLanguage":"Thai"}',
                },
              ],
            })
          );
          return;
        }
        // translateVocabularyCloud
        res.end(
          JSON.stringify({
            content: [
              {
                type: "text",
                text: JSON.stringify({
                  sourceLanguage: "Japanese",
                  word: "ありがとう",
                  reading: "ありがとう",
                  partOfSpeech: "คำอุทาน/ทักทาย",
                  meaning: ["ขอบคุณ"],
                  explanation: "คำขอบคุณแบบเป็นกันเองในภาษาญี่ปุ่น",
                  usageNote: "ใช้กับเพื่อนหรือคนสนิท",
                  kanjiBreakdown: null,
                  relatedWords: [],
                  examples: [
                    {
                      original: "手伝ってくれてありがとう",
                      reading: "てつだってくれてありがとう",
                      translation: "ขอบคุณที่ช่วยนะ",
                    },
                  ],
                  grammarPoints: null,
                  uncertain: false,
                }),
              },
            ],
          })
        );
        return;
      }
      res.writeHead(404);
      res.end();
    },
    async ({ fetchImpl, recordedRequests }) => {
      const env = { KOTOBA_CLOUD_KEY_ANTHROPIC: CLAUDE_KEY };

      // listCloudModels returns curated suggested models without hitting network
      const suggested = await cloudLlm.listCloudModels({ preset: "anthropic" }, { env, fetchImpl });
      assert.ok(suggested.includes("claude-3-5-haiku-latest"));
      assert.equal(recordedRequests.length, 0);

      // testCloudConnection hits POST /v1/messages with x-api-key + anthropic-version
      const conn = await cloudLlm.testCloudConnection(
        { preset: "anthropic", model: "claude-3-5-haiku-latest" },
        { env, fetchImpl }
      );
      assert.equal(conn.connected, true);
      assert.equal(recordedRequests[0].headers["x-api-key"], CLAUDE_KEY);
      assert.equal(recordedRequests[0].headers["anthropic-version"], "2023-06-01");
      assert.equal(recordedRequests[0].headers.authorization, undefined);

      // translateCoreCloud
      const tr = await cloudLlm.translateCoreCloud(
        "ありがとう",
        "Japanese",
        "Thai",
        { preset: "anthropic", model: "claude-3-5-haiku-latest" },
        { env, fetchImpl }
      );
      assert.equal(tr.translatedText, "ขอบคุณ");

      // translateVocabularyCloud
      const vocab = await cloudLlm.translateVocabularyCloud(
        "ありがとう",
        "Japanese",
        { preset: "anthropic", model: "claude-3-5-haiku-latest" },
        { env, fetchImpl }
      );
      assert.equal(vocab.word, "ありがとう");
      assert.deepEqual(vocab.meaning, ["ขอบคุณ"]);
      assert.equal(vocab.examples.length, 1);
    }
  );
});

// ─── 4. Error Classification & Zero Secret Leakage ───────────────────────────

test("Cloud AI error classification handles 401, 429, 404, 500, invalid JSON, timeout, abort, missing key and NEVER leaks API keys", async () => {
  const cloudLlm = loadTsModule("lib/cloud-llm.ts");
  const SECRET = "sk-secret-do-not-leak-99999";

  // Missing key
  await assert.rejects(
    () =>
      cloudLlm.translateCoreCloud(
        "犬",
        "Japanese",
        "Thai",
        { preset: "openai", model: "gpt-4o-mini" },
        { env: {} }
      ),
    (err) => err?.code === "CLOUD_AI_MISSING_KEY" && err.httpStatus === 401
  );

  // HTTP status codes & malformed JSON over real stub server
  let mode = "401";
  await withStubCloudServer(
    (_req, res) => {
      if (mode === "401") {
        res.writeHead(401, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ error: { message: `Invalid API key: ${SECRET}` } }));
      } else if (mode === "429") {
        res.writeHead(429, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ error: { message: "Rate limit exceeded" } }));
      } else if (mode === "404") {
        res.writeHead(404, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ error: { message: "The model does not exist" } }));
      } else if (mode === "500") {
        res.writeHead(500, { "Content-Type": "text/plain" });
        res.end(`upstream crash with ${SECRET}`);
      } else if (mode === "badjson") {
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ choices: [{ message: { content: "Sorry, not JSON at all" } }] }));
      } else if (mode === "slow") {
        setTimeout(() => {
          res.writeHead(200, { "Content-Type": "application/json" });
          res.end("{}");
        }, 300);
      }
    },
    async ({ fetchImpl }) => {
      const env = { KOTOBA_CLOUD_KEY_OPENAI: SECRET };
      const cases = [
        ["401", "CLOUD_AI_INVALID_KEY", 401],
        ["429", "CLOUD_AI_QUOTA_EXCEEDED", 429],
        ["404", "CLOUD_AI_MODEL_NOT_FOUND", 404],
        ["500", "CLOUD_AI_UPSTREAM_ERROR", 502],
        ["badjson", "CLOUD_AI_INVALID_JSON", 502],
      ];

      for (const [m, expectedCode, expectedStatus] of cases) {
        mode = m;
        await assert.rejects(
          () =>
            cloudLlm.translateCoreCloud(
              "犬",
              "Japanese",
              "Thai",
              { preset: "openai", model: "gpt-4o-mini" },
              { env, fetchImpl }
            ),
          (err) => {
            assert.equal(err?.code, expectedCode, `mode=${m}`);
            assert.equal(err?.httpStatus, expectedStatus, `mode=${m}`);
            assert.equal(String(err.message).includes(SECRET), false, "Secret must NEVER leak");
            assert.equal(String(err.userMessage).includes(SECRET), false, "Secret must NEVER leak");
            return true;
          }
        );
      }

      // Timeout
      mode = "slow";
      await assert.rejects(
        () =>
          cloudLlm.translateCoreCloud(
            "犬",
            "Japanese",
            "Thai",
            { preset: "openai", model: "gpt-4o-mini" },
            { env, fetchImpl, timeoutMs: 40 }
          ),
        (err) => err?.code === "CLOUD_AI_TIMEOUT" && err.httpStatus === 504
      );

      // Caller abort
      const ac = new AbortController();
      ac.abort();
      await assert.rejects(
        () =>
          cloudLlm.translateCoreCloud(
            "犬",
            "Japanese",
            "Thai",
            { preset: "openai", model: "gpt-4o-mini" },
            { env, fetchImpl, signal: ac.signal }
          ),
        (err) => err?.code === "CLOUD_AI_ABORTED" && err.httpStatus === 499
      );
    }
  );
});

// ─── 5. Settings Persistence, Request Schema, Routing & Cache v2 Isolation ───

test("Cloud AI settings persistence, Zod request schema, routing, and Cache v2 isolation", () => {
  const storageMap = new Map();
  const mockWindow = {
    localStorage: {
      getItem: (k) => (storageMap.has(k) ? storageMap.get(k) : null),
      setItem: (k, v) => storageMap.set(k, String(v)),
      removeItem: (k) => storageMap.delete(k),
    },
  };

  const cloudSettingsMod = loadTsModule("lib/cloud-ai-settings.ts", { window: mockWindow });
  const localSettingsMod = loadTsModule("lib/local-ai-settings.ts", { window: mockWindow });
  const routingMod = loadTsModule("lib/local-ai-ui.ts", { window: mockWindow });
  const schemasMod = loadTsModule("lib/schemas.ts");

  // Default settings
  const initial = cloudSettingsMod.getCloudAiSettings();
  assert.equal(initial.activeProvider, "gemini");
  assert.equal(initial.models.groq, "llama-3.3-70b-versatile");

  // Save & reload non-secret settings
  const saved = cloudSettingsMod.saveCloudAiSettings({
    activeProvider: "groq",
    models: { groq: "qwen/qwen3-32b" },
    customBaseUrl: "https://my-gateway.example.com/v1",
  });
  assert.equal(saved.activeProvider, "groq");
  assert.equal(saved.models.groq, "qwen/qwen3-32b");
  assert.equal(cloudSettingsMod.getCloudAiSettings().activeProvider, "groq");

  // Cache v2 isolation keys
  const cacheKey = cloudSettingsMod.buildCloudCacheModelKey("groq", "qwen/qwen3-32b");
  assert.equal(cacheKey, "cloud:groq:qwen/qwen3-32b");
  assert.deepEqual(JSON.parse(JSON.stringify(cloudSettingsMod.parseCloudCacheModelKey(cacheKey))), {
    provider: "groq",
    model: "qwen/qwen3-32b",
  });
  assert.equal(localSettingsMod.isLocalCacheModelKey(cacheKey), false);

  // Zod request schema accepts provider:"cloud" with cloudConfig and rejects without it
  const validReq = schemasMod.TranslationRequestSchema.safeParse({
    text: "猫",
    provider: "cloud",
    cloudConfig: { preset: "groq", model: "qwen/qwen3-32b" },
  });
  assert.equal(validReq.success, true);
  assert.equal(validReq.data.provider, "cloud");
  assert.equal(validReq.data.cloudConfig.preset, "groq");

  const missingCfg = schemasMod.TranslationRequestSchema.safeParse({
    text: "猫",
    provider: "cloud",
  });
  assert.equal(missingCfg.success, false);

  // Routing: Local OFF + Cloud Groq ON -> routes to "cloud" with isolated cache key
  const localOff = { ...localSettingsMod.DEFAULT_LOCAL_AI_SETTINGS, enabled: false };
  const cloudRoute = routingMod.resolveLocalAiRouting(localOff, { cloudSettings: saved });
  assert.equal(cloudRoute.provider, "cloud");
  assert.deepEqual(JSON.parse(JSON.stringify(cloudRoute.cloudConfig)), {
    preset: "groq",
    model: "qwen/qwen3-32b",
  });
  assert.deepEqual(JSON.parse(JSON.stringify(cloudRoute.cacheProbeModels)), [
    "cloud:groq:qwen/qwen3-32b",
  ]);
  assert.equal(cloudRoute.cacheWriteModel, "cloud:groq:qwen/qwen3-32b");

  // Routing: Local ON + fallbackToGemini ON + Cloud Groq active -> falls back to Groq cloud!
  const localOnFallback = {
    ...localSettingsMod.DEFAULT_LOCAL_AI_SETTINGS,
    enabled: true,
    model: "gemma3:4b",
    fallbackToGemini: true,
  };
  const localRoute = routingMod.resolveLocalAiRouting(localOnFallback, { cloudSettings: saved });
  assert.equal(localRoute.provider, "local");
  assert.equal(localRoute.fallbackProvider, "cloud");
  assert.deepEqual(JSON.parse(JSON.stringify(localRoute.fallbackCloudConfig)), {
    preset: "groq",
    model: "qwen/qwen3-32b",
  });
  assert.deepEqual(JSON.parse(JSON.stringify(localRoute.cacheProbeModels)), [
    "cloud:groq:qwen/qwen3-32b",
    "",
    "local:gemma3:4b",
  ]);

  // Routing: Custom Cloud without Base URL -> friendly missingModelError
  const customIncomplete = { ...saved, activeProvider: "custom", customBaseUrl: "" };
  const incompleteRoute = routingMod.resolveLocalAiRouting(localOff, {
    cloudSettings: customIncomplete,
  });
  assert.equal(incompleteRoute.provider, "cloud");
  assert.ok(incompleteRoute.missingModelError);

  // Payload & badge helpers
  const payload = routingMod.buildTranslateRequestPayload({
    text: "猫",
    sourceLanguage: "Japanese",
    task: "translation",
    provider: "cloud",
    cloudConfig: { preset: "groq", model: "qwen/qwen3-32b" },
  });
  assert.equal(payload.provider, "cloud");
  assert.deepEqual(JSON.parse(JSON.stringify(payload.cloudConfig)), {
    preset: "groq",
    model: "qwen/qwen3-32b",
  });
  assert.equal(
    routingMod.buildCloudAiBadgeText("groq", "qwen/qwen3-32b"),
    "จาก Groq · qwen/qwen3-32b"
  );
  assert.equal(
    routingMod.buildCloudAiBadgeText("groq", "qwen/qwen3-32b", { fromCache: true }),
    "จากแคช Groq (0 Token) · qwen/qwen3-32b"
  );
});

// ─── 6. Translate Route Contract for Cloud Provider ──────────────────────────

test("POST /api/translate routes provider=cloud strictly to Cloud AI without calling Gemini or Local AI", async () => {
  const schemas = loadTsModule("lib/schemas.ts");
  const cloudLlm = loadTsModule("lib/cloud-llm.ts");
  const routeSrc = fs.readFileSync(path.resolve(ROOT_DIR, "app/api/translate/route.ts"), "utf8");
  const compiled = ts.transpileModule(routeSrc, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020 },
  }).outputText;

  const calls = [];
  const sampleData = {
    originalText: "猫",
    reading: "ねこ",
    translatedText: "แมว",
    sourceLanguage: "Japanese",
    targetLanguage: "Thai",
  };
  const deps = {
    "next/server": {
      NextResponse: { json: (body, opts) => ({ body, status: opts?.status ?? 200 }) },
    },
    "@/lib/schemas": schemas,
    "@/lib/ip-rate-limiter": loadTsModule("lib/ip-rate-limiter.ts"),
    "@/lib/gemini": {
      recordRequestValidationFailure() {},
      classifyGeminiError: () => ({ category: "UNKNOWN", code: "ERR", httpStatus: 500, userMessage: "err" }),
      logGeminiError() {},
      translateCore: async () => { calls.push("gemini"); return sampleData; },
      translateText: async () => { calls.push("gemini-vocab"); return {}; },
    },
    "@/lib/local-llm": {
      classifyLocalLlmError: () => ({ code: "LOCAL_AI_OFFLINE", httpStatus: 503, userMessage: "err" }),
      translateCoreLocal: async () => { calls.push("local"); return sampleData; },
      translateVocabularyLocal: async () => { calls.push("local-vocab"); return {}; },
    },
    "@/lib/cloud-llm": {
      classifyCloudLlmError: cloudLlm.classifyCloudLlmError,
      translateCoreCloud: async (_t, _s, _tgt, cfg) => {
        calls.push(`cloud:${cfg.preset}:${cfg.model}`);
        return sampleData;
      },
      translateVocabularyCloud: async () => { calls.push("cloud-vocab"); return {}; },
    },
  };

  const mod = { exports: {} };
  vm.runInNewContext(compiled, {
    module: mod,
    exports: mod.exports,
    require: (name) => {
      if (Object.prototype.hasOwnProperty.call(deps, name)) return deps[name];
      throw new Error("Unexpected dependency: " + name);
    },
  });

  const ac = new AbortController();
  const res = await mod.exports.POST({
    signal: ac.signal,
    async json() {
      return {
        text: "猫",
        sourceLanguage: "Japanese",
        provider: "cloud",
        cloudConfig: { preset: "groq", model: "llama-3.3-70b-versatile" },
      };
    },
  });

  assert.equal(res.status, 200);
  assert.equal(res.body.success, true);
  assert.equal(res.body.provider, "cloud");
  assert.equal(res.body.cloudPreset, "groq");
  assert.equal(res.body.modelUsed, "llama-3.3-70b-versatile");
  assert.deepEqual(calls, ["cloud:groq:llama-3.3-70b-versatile"]);
});

// ─── 7. Electron Profile Detection for cloud-ai-keys.bin ─────────────────────

test("Electron user-data.ts recognizes cloud-ai-keys.bin as existing profile data", () => {
  const userDataMod = loadTsModule("electron/user-data.ts");
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "kotoba-cloud-key-test-"));
  try {
    assert.equal(userDataMod.hasExistingProfileData(tmpDir), false);
    fs.writeFileSync(path.join(tmpDir, "cloud-ai-keys.bin"), Buffer.from("encrypted-bytes"));
    assert.equal(userDataMod.hasExistingProfileData(tmpDir), true);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

// ─── 8. Single-Page Provider Selector + Auto-Scroll Wiring ───────────────────

test("CloudAiProviderSettings keeps inline provider selector grid and auto-scrolls to config section on selection", () => {
  const cloudUiSrc = fs.readFileSync(
    path.resolve(ROOT_DIR, "components/settings/CloudAiProviderSettings.tsx"),
    "utf-8"
  );
  const panelSrc = fs.readFileSync(
    path.resolve(ROOT_DIR, "components/SettingsPanel.tsx"),
    "utf-8"
  );

  assert.ok(
    cloudUiSrc.includes("grid grid-cols-2 sm:grid-cols-3"),
    "CloudAiProviderSettings renders the original multi-column provider selector grid"
  );
  assert.ok(
    cloudUiSrc.includes("configSectionRef") &&
      cloudUiSrc.includes("setScrollTrigger") &&
      cloudUiSrc.includes("scrollTo(") &&
      cloudUiSrc.includes("scrollIntoView("),
    "Selecting a provider auto-scrolls to the configuration section in both popover and page modes"
  );
  assert.ok(
    cloudUiSrc.includes('activeProvider === "gemini"') &&
      cloudUiSrc.includes("geminiConfigSlot"),
    "Gemini config card renders inside the auto-scrolled configuration section when Gemini is active"
  );
  assert.ok(
    !panelSrc.includes("selectedCloudProviderPage"),
    "SettingsPanel does not split cloud providers into a separate sub-page"
  );
});
