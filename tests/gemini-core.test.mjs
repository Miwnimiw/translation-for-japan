import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import vm from "node:vm";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const ts = require("typescript");
const realGenAi = require("@google/genai");

function loadTsModule(relPath, moduleOverrides = {}) {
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
      if (specifier.startsWith(".")) {
        const base = path.resolve(path.dirname(absPath), specifier);
        const tsCandidate = base.endsWith(".ts") ? base : `${base}.ts`;
        if (fs.existsSync(tsCandidate)) return compileAndRun(tsCandidate);
      }
      return require(specifier);
    };

    const wrapper = vm.runInThisContext(
      `(function(exports, require, module, __filename, __dirname) {\n${transpiled.outputText}\n})`,
      { filename: absPath }
    );
    wrapper(mod.exports, localRequire, mod, absPath, path.dirname(absPath));
    return mod.exports;
  }

  return compileAndRun(fullPath);
}

function createDeferred() {
  let resolve;
  let reject;
  const promise = new Promise((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

function loadGeminiWithMock(generateContentImpl) {
  delete globalThis.__kotobaGeminiState;

  class MockGoogleGenAI {
    constructor(opts) {
      this.apiKey = opts?.apiKey;
      this.apiVersion = opts?.apiVersion;
      this.models = {
        generateContent: (args) => generateContentImpl(args, this),
      };
    }
  }

  const mockGenAiModule = {
    GoogleGenAI: MockGoogleGenAI,
    ThinkingLevel: realGenAi.ThinkingLevel,
    Type: realGenAi.Type,
  };

  const geminiMod = loadTsModule("lib/gemini.ts", {
    "@google/genai": mockGenAiModule,
  });

  return { geminiMod };
}

function withIsolatedGeminiEnv(envOverrides, fn) {
  const keys = [
    "GEMINI_API_KEY",
    "GEMINI_MODEL",
    "GEMINI_MAX_RPM",
    "GEMINI_MAX_TPM",
    "GEMINI_MAX_RPD",
    "GEMINI_MAX_RETRIES",
    "GEMINI_QUOTA_PARTITION_ID",
  ];
  const saved = Object.fromEntries(keys.map((k) => [k, process.env[k]]));

  return (async () => {
    try {
      for (const k of keys) delete process.env[k];
      for (const [k, v] of Object.entries(envOverrides)) {
        if (v !== undefined) process.env[k] = v;
      }
      return await fn();
    } finally {
      delete globalThis.__kotobaGeminiState;
      for (const k of keys) {
        if (saved[k] === undefined) delete process.env[k];
        else process.env[k] = saved[k];
      }
    }
  })();
}

// ---------------------------------------------------------------------------
// 1. classifyGeminiError matrix (400 / 401 / 403 / 404 / 429 / 503 / timeout / abort)
// ---------------------------------------------------------------------------

test("classifyGeminiError accurately classifies 400, 401, 403, 404, 429, 503, timeout, queue, and abort errors", () => {
  const { geminiMod } = loadGeminiWithMock(async () => ({ text: "{}" }));
  const {
    classifyGeminiError,
    GeminiAbortError,
    GeminiTimeoutError,
    GeminiQueueTimeoutError,
    GeminiQueueOverflowError,
    GeminiConfigError,
    GeminiTranslationError,
  } = geminiMod;

  // 400 invalid request (generic)
  const err400 = Object.assign(new Error("Invalid argument"), { status: 400 });
  const c400 = classifyGeminiError(err400);
  assert.equal(c400.category, "INVALID_REQUEST");
  assert.equal(c400.httpStatus, 400);
  assert.equal(c400.code, "INVALID_REQUEST");
  assert.equal(c400.retryable, false);

  // 400 with API_KEY_INVALID -> mapped to 401 INVALID_API_KEY
  const err400BadKey = Object.assign(
    new Error('{"error":{"code":400,"message":"API key not valid","status":"INVALID_ARGUMENT","details":[{"reason":"API_KEY_INVALID"}]}}'),
    { status: 400 }
  );
  const c400BadKey = classifyGeminiError(err400BadKey);
  assert.equal(c400BadKey.category, "AUTH_ERROR");
  assert.equal(c400BadKey.httpStatus, 401);
  assert.equal(c400BadKey.code, "INVALID_API_KEY");
  assert.equal(c400BadKey.retryable, false);

  // 401 unauthorized
  const c401 = classifyGeminiError(Object.assign(new Error("Unauthorized"), { status: 401 }));
  assert.equal(c401.category, "AUTH_ERROR");
  assert.equal(c401.httpStatus, 401);
  assert.equal(c401.code, "INVALID_API_KEY");

  // 403 permission denied
  const c403 = classifyGeminiError(Object.assign(new Error("Forbidden"), { status: 403 }));
  assert.equal(c403.category, "AUTH_ERROR");
  assert.equal(c403.httpStatus, 403);
  assert.equal(c403.code, "PERMISSION_DENIED");
  assert.equal(c403.retryable, false);

  // 404 model not found
  const c404 = classifyGeminiError(Object.assign(new Error("Model not found"), { status: 404 }));
  assert.equal(c404.category, "MODEL_NOT_FOUND");
  assert.equal(c404.httpStatus, 404);
  assert.equal(c404.code, "MODEL_NOT_FOUND");
  assert.equal(c404.retryable, false);

  // 429 transient rate limit with RetryInfo -> retryable + retryAfterSeconds
  const err429Transient = Object.assign(new Error("Resource exhausted"), {
    status: 429,
    errorDetails: [
      {
        "@type": "type.googleapis.com/google.rpc.RetryInfo",
        retryDelay: "12s",
      },
    ],
  });
  const c429Transient = classifyGeminiError(err429Transient);
  assert.equal(c429Transient.category, "RATE_LIMIT_TRANSIENT");
  assert.equal(c429Transient.httpStatus, 429);
  assert.equal(c429Transient.code, "RATE_LIMITED");
  assert.equal(c429Transient.retryable, true);
  assert.equal(c429Transient.retryAfterSeconds, 12);

  // 429 daily RPD quota failure -> non-retryable QUOTA_EXHAUSTED_DAILY
  const err429Rpd = Object.assign(new Error("Daily quota exceeded"), {
    status: 429,
    errorDetails: [
      {
        "@type": "type.googleapis.com/google.rpc.QuotaFailure",
        violations: [
          {
            quotaId: "GenerateRequestsPerDayPerProjectPerModel-FreeTier",
            quotaMetric: "generativelanguage.googleapis.com/generate_content_free_tier_requests",
          },
        ],
      },
    ],
  });
  const c429Rpd = classifyGeminiError(err429Rpd);
  assert.equal(c429Rpd.category, "QUOTA_EXHAUSTED_DAILY");
  assert.equal(c429Rpd.httpStatus, 429);
  assert.equal(c429Rpd.code, "QUOTA_EXHAUSTED");
  assert.equal(c429Rpd.retryable, false);

  // 429 bare without RetryInfo -> conservative fail-fast (retryable: false)
  const c429Bare = classifyGeminiError(Object.assign(new Error("429"), { status: 429 }));
  assert.equal(c429Bare.category, "QUOTA_EXHAUSTED_DAILY");
  assert.equal(c429Bare.retryable, false);

  // 503 service unavailable -> retryable
  const c503 = classifyGeminiError(Object.assign(new Error("Unavailable"), { status: 503 }));
  assert.equal(c503.category, "SERVICE_UNAVAILABLE");
  assert.equal(c503.httpStatus, 503);
  assert.equal(c503.retryable, true);

  // Timeout, queue timeout, queue overflow, abort, config, translation errors
  assert.equal(classifyGeminiError(new GeminiTimeoutError("timed out")).httpStatus, 504);
  assert.equal(classifyGeminiError(new GeminiTimeoutError("timed out")).code, "TIMEOUT");
  assert.equal(classifyGeminiError(new GeminiQueueTimeoutError("queue timed out")).httpStatus, 504);
  assert.equal(classifyGeminiError(new GeminiQueueTimeoutError("queue timed out")).code, "QUEUE_TIMEOUT");
  assert.equal(classifyGeminiError(new GeminiQueueOverflowError("queue full")).httpStatus, 503);
  assert.equal(classifyGeminiError(new GeminiQueueOverflowError("queue full")).code, "QUEUE_OVERLOADED");

  const cAbort = classifyGeminiError(new GeminiAbortError());
  assert.equal(cAbort.category, "ABORTED");
  assert.equal(cAbort.httpStatus, 499);
  assert.equal(cAbort.code, "REQUEST_ABORTED");
  assert.equal(cAbort.retryable, false);

  const cConfig = classifyGeminiError(new GeminiConfigError("GEMINI_API_KEY is not set"));
  assert.equal(cConfig.httpStatus, 500);
  assert.equal(cConfig.code, "CONFIG_ERROR");

  const cTrans = classifyGeminiError(new GeminiTranslationError("bad payload"));
  assert.equal(cTrans.httpStatus, 502);
  assert.equal(cTrans.code, "TRANSLATION_FAILED");
});

// ---------------------------------------------------------------------------
// 2. parseVocabModelJson validated strictly via VocabularyResultSchema
// ---------------------------------------------------------------------------

test("parseVocabModelJson accepts valid Japanese & English payloads and normalizes nullable grammar examples", () => {
  const { geminiMod } = loadGeminiWithMock(async () => ({ text: "{}" }));
  const { parseVocabModelJson } = geminiMod;

  const jpPayload = {
    sourceLanguage: "Japanese",
    word: "  食べる  ",
    reading: "たべる",
    partOfSpeech: "คำกริยา",
    meaning: [" กิน ", "รับประทาน", "  "],
    explanation: "คำกริยาพื้นฐานที่ใช้ทั่วไป",
    usageNote: null,
    uncertain: false,
    kanjiBreakdown: [{ kanji: "食", reading: "た / ショク", meaning: "กิน, อาหาร" }],
    relatedWords: [
      {
        word: "食べ物",
        reading: "たべもの",
        meaning: "อาหาร",
        kanjiBreakdown: [
          { kanji: "食", reading: "た", meaning: "กิน" },
          { kanji: "物", reading: "もの", meaning: "สิ่งของ" },
        ],
        examples: [
          {
            original: "おいしい食べ物",
            reading: "おいしいたべもの",
            translation: "อาหารอร่อย",
          },
        ],
      },
    ],
    examples: [
      {
        original: "朝ごはんを食べる。",
        reading: "あさごはんをたべる。",
        translation: "กินข้าวเช้า",
      },
    ],
    grammarPoints: [
      {
        structure: "V-る",
        meaning: "รูปพจนานุกรม",
        conditions: null,
        comparison: null,
        examples: null,
      },
    ],
  };

  const jp = parseVocabModelJson(JSON.stringify(jpPayload));
  assert.equal(jp.sourceLanguage, "Japanese");
  assert.equal(jp.word, "食べる");
  assert.equal(jp.reading, "たべる");
  assert.deepEqual(jp.meaning, ["กิน", "รับประทาน"]);
  assert.equal(jp.kanjiBreakdown?.length, 1);
  assert.equal(jp.relatedWords.length, 1);
  assert.equal(jp.examples.length, 1);
  assert.deepEqual(jp.grammarPoints?.[0].examples, []);
  assert.equal(jp.uncertain, false);

  const enPayload = {
    sourceLanguage: "English",
    word: "ephemeral",
    reading: "/ɪˈfɛm.ər.əl/",
    partOfSpeech: "adjective",
    meaning: ["ชั่วคราว", "ไม่จีรัง"],
    explanation: "ใช้อธิบายสิ่งที่คงอยู่เพียงช่วงสั้นๆ",
    usageNote: "เป็นทางการ",
    uncertain: null,
    kanjiBreakdown: null,
    relatedWords: [{ word: "fleeting", reading: "/ˈfliː.tɪŋ/", meaning: "ชั่วครู่" }],
    examples: [
      {
        original: "Fame is ephemeral.",
        reading: "Fame is ephemeral.",
        translation: "ชื่อเสียงเป็นสิ่งไม่จีรัง",
      },
    ],
    grammarPoints: null,
  };

  const en = parseVocabModelJson(JSON.stringify(enPayload));
  assert.equal(en.sourceLanguage, "English");
  assert.equal(en.reading, "/ɪˈfɛm.ər.əl/");
  assert.equal(en.kanjiBreakdown, undefined);
  assert.equal(en.grammarPoints, undefined);
  assert.equal(en.uncertain, false);
});

test("parseVocabModelJson rejects malformed JSON, empty fields, and broken nested VocabularyResultSchema items", () => {
  const { geminiMod } = loadGeminiWithMock(async () => ({ text: "{}" }));
  const { parseVocabModelJson, GeminiTranslationError } = geminiMod;

  assert.throws(() => parseVocabModelJson("{bad json"), GeminiTranslationError);
  assert.throws(() => parseVocabModelJson("null"), GeminiTranslationError);
  assert.throws(() => parseVocabModelJson("[]"), GeminiTranslationError);

  const base = {
    sourceLanguage: "Japanese",
    word: "食べる",
    meaning: ["กิน"],
    explanation: "อธิบาย",
    relatedWords: [],
    examples: [],
  };

  const invalidPayloads = [
    { ...base, word: "   " },
    { ...base, meaning: ["  ", ""] },
    { ...base, meaning: [123] },
    { ...base, sourceLanguage: "French" },
    { ...base, kanjiBreakdown: [{ kanji: "食" }] },
    { ...base, relatedWords: [{ word: "食べ物" }] },
    { ...base, relatedWords: [{ word: "食べ物", meaning: "อาหาร", kanjiBreakdown: [{ kanji: 123 }] }] },
    { ...base, examples: [{ original: "食べる", reading: "たべる" }] },
    { ...base, grammarPoints: [{ structure: "〜ている" }] },
    { ...base, grammarPoints: [{ structure: "〜ている", meaning: "กำลังทำ", examples: [{ original: "食べている" }] }] },
  ];

  for (const payload of invalidPayloads) {
    assert.throws(
      () => parseVocabModelJson(JSON.stringify(payload)),
      GeminiTranslationError
    );
  }
});

// ---------------------------------------------------------------------------
// 3. Concurrency queue (MAX_CONCURRENT_REQUESTS = 2) & in-flight dedup
// ---------------------------------------------------------------------------

test("Concurrency queue enforces max 2 parallel Gemini calls and drains waiting tasks in FIFO order", async () => {
  await withIsolatedGeminiEnv({ GEMINI_API_KEY: "test-key-queue", GEMINI_MAX_RETRIES: "0" }, async () => {
    let activeCalls = 0;
    let peakActiveCalls = 0;
    const dispatched = [];

    const { geminiMod } = loadGeminiWithMock(async (args) => {
      activeCalls += 1;
      peakActiveCalls = Math.max(peakActiveCalls, activeCalls);
      const gate = createDeferred();
      const contents = String(args.contents ?? "");
      const label = contents.includes("単語A")
        ? "A"
        : contents.includes("単語B")
          ? "B"
          : "C";
      dispatched.push({ label, gate });
      try {
        return await gate.promise;
      } finally {
        activeCalls -= 1;
      }
    });

    const p1 = geminiMod.translateCore("単語A", "Japanese");
    const p2 = geminiMod.translateCore("単語B", "Japanese");
    const p3 = geminiMod.translateCore("単語C", "Japanese");

    // Allow microtasks to schedule initial slots
    await new Promise((r) => setTimeout(r, 20));
    assert.equal(dispatched.length, 2, "Only 2 requests should enter upstream concurrency slots");
    assert.equal(peakActiveCalls, 2);
    assert.equal(geminiMod.getGeminiTelemetry().queuedRequests, 1);

    // Release 1st call -> 3rd queued call should immediately enter slot
    dispatched[0].gate.resolve({
      text: JSON.stringify({
        originalText: "単語A",
        reading: "たんごA",
        translatedText: "คำ A",
        sourceLanguage: "Japanese",
        targetLanguage: "Thai",
      }),
      usageMetadata: { promptTokenCount: 25, candidatesTokenCount: 10, totalTokenCount: 35 },
    });

    await new Promise((r) => setTimeout(r, 20));
    assert.equal(dispatched.length, 3, "Queued 3rd request should dispatch once a slot frees up");
    assert.equal(dispatched[2].label, "C");
    assert.equal(peakActiveCalls, 2);

    // Resolve remaining 2 calls
    dispatched[1].gate.resolve({
      text: JSON.stringify({
        originalText: "単語B",
        reading: "たんごB",
        translatedText: "คำ B",
        sourceLanguage: "Japanese",
        targetLanguage: "Thai",
      }),
    });
    dispatched[2].gate.resolve({
      text: JSON.stringify({
        originalText: "単語C",
        reading: "たんごC",
        translatedText: "คำ C",
        sourceLanguage: "Japanese",
        targetLanguage: "Thai",
      }),
    });

    const [r1, r2, r3] = await Promise.all([p1, p2, p3]);
    assert.equal(r1.translatedText, "คำ A");
    assert.equal(r2.translatedText, "คำ B");
    assert.equal(r3.translatedText, "คำ C");
    assert.equal(geminiMod.getGeminiTelemetry().activeConcurrency, 0);
    assert.equal(geminiMod.getGeminiTelemetry().queuedRequests, 0);
  });
});

test("In-flight deduplication shares one Gemini call across identical concurrent requests and survives single-caller abort", async () => {
  await withIsolatedGeminiEnv({ GEMINI_API_KEY: "test-key-dedup", GEMINI_MAX_RETRIES: "0" }, async () => {
    let upstreamCalls = 0;
    let upstreamAborted = false;
    const gate = createDeferred();

    const { geminiMod } = loadGeminiWithMock(async (args) => {
      upstreamCalls += 1;
      const sig = args?.config?.abortSignal;
      if (sig) {
        sig.addEventListener("abort", () => {
          upstreamAborted = true;
        });
      }
      return await gate.promise;
    });

    const callerA = new AbortController();
    const callerB = new AbortController();
    const callerC = new AbortController();

    const pA = geminiMod.translateCore("こんにちは", "Japanese", "Thai", { signal: callerA.signal });
    const pB = geminiMod.translateCore("こんにちは", "Japanese", "Thai", { signal: callerB.signal });
    const pC = geminiMod.translateCore("こんにちは", "Japanese", "Thai", { signal: callerC.signal });

    await new Promise((r) => setTimeout(r, 20));
    assert.equal(upstreamCalls, 1, "Identical concurrent requests must deduplicate to 1 Gemini call");

    // Abort only Caller A -> Caller A rejects, but shared upstream task keeps running for B & C!
    callerA.abort();
    await assert.rejects(pA, geminiMod.GeminiAbortError);
    assert.equal(upstreamAborted, false, "Shared upstream call must not abort while other callers wait");

    gate.resolve({
      text: JSON.stringify({
        originalText: "こんにちは",
        reading: "こんにちは",
        translatedText: "สวัสดี",
        sourceLanguage: "Japanese",
        targetLanguage: "Thai",
      }),
      usageMetadata: { promptTokenCount: 20, candidatesTokenCount: 8, totalTokenCount: 28 },
    });

    const [resB, resC] = await Promise.all([pB, pC]);
    assert.equal(resB.translatedText, "สวัสดี");
    assert.equal(resC.translatedText, "สวัสดี");

    const telemetryAfterDedup = geminiMod.getGeminiTelemetry();
    assert.equal(telemetryAfterDedup.inFlightDedupHits, 2);

    // Subsequent call after completion hits LRU cache with zero extra upstream calls
    const resCached = await geminiMod.translateCore("こんにちは", "Japanese", "Thai");
    assert.equal(resCached.translatedText, "สวัสดี");
    assert.equal(upstreamCalls, 1);
    assert.equal(geminiMod.getGeminiTelemetry().cacheHits, 1);
  });
});

// ---------------------------------------------------------------------------
// 4. checkGeminiStatus cache, forceRefresh, key/model invalidation & error handling
// ---------------------------------------------------------------------------

test("checkGeminiStatus caches success within TTL, honors forceRefresh, invalidates on key/model change, and handles errors", async () => {
  await withIsolatedGeminiEnv({}, async () => {
    let probeCalls = 0;
    let nextBehavior = "ok";

    const { geminiMod } = loadGeminiWithMock(async () => {
      probeCalls += 1;
      if (nextBehavior === "bad_key") {
        throw Object.assign(new Error("API key not valid (API_KEY_INVALID)"), { status: 400 });
      }
      if (nextBehavior === "not_found") {
        throw Object.assign(new Error("Model not found"), { status: 404 });
      }
      return {
        text: "pong",
        usageMetadata: { promptTokenCount: 2, candidatesTokenCount: 1, totalTokenCount: 3 },
      };
    });

    // Missing API key -> no upstream call
    const missing = await geminiMod.checkGeminiStatus();
    assert.equal(missing.connected, false);
    assert.equal(missing.reason, "missing_key");
    assert.equal(missing.cached, false);
    assert.equal(probeCalls, 0);

    // Valid API key -> 1st probe calls Gemini, 2nd probe hits status cache
    process.env.GEMINI_API_KEY = "key-alpha-111";
    const first = await geminiMod.checkGeminiStatus();
    assert.equal(first.connected, true);
    assert.equal(first.cached, false);
    assert.equal(probeCalls, 1);

    const second = await geminiMod.checkGeminiStatus();
    assert.equal(second.connected, true);
    assert.equal(second.cached, true);
    assert.equal(probeCalls, 1, "Cached status check must not call Gemini again");

    // forceRefresh bypasses cache
    const forced = await geminiMod.checkGeminiStatus({ forceRefresh: true });
    assert.equal(forced.connected, true);
    assert.equal(forced.cached, false);
    assert.equal(probeCalls, 2);

    // Rotating API key invalidates cache immediately
    process.env.GEMINI_API_KEY = "key-beta-222";
    const rotated = await geminiMod.checkGeminiStatus();
    assert.equal(rotated.connected, true);
    assert.equal(rotated.cached, false);
    assert.equal(probeCalls, 3);

    // Changing modelName invalidates cache immediately
    const otherModel = await geminiMod.checkGeminiStatus({ modelName: "gemini-2.5-flash" });
    assert.equal(otherModel.connected, true);
    assert.equal(otherModel.cached, false);
    assert.equal(otherModel.model, "gemini-2.5-flash");
    assert.equal(probeCalls, 4);

    // Upstream 400 API_KEY_INVALID invalidates cache and maps reason to "invalid_key"
    nextBehavior = "bad_key";
    const badKey = await geminiMod.checkGeminiStatus({ forceRefresh: true });
    assert.equal(badKey.connected, false);
    assert.equal(badKey.reason, "invalid_key");
    assert.equal(badKey.cached, false);
    assert.equal(geminiMod.getRuntimeState().statusCache, null);

    // Upstream 404 maps reason to "model_not_found"
    nextBehavior = "not_found";
    const notFound = await geminiMod.checkGeminiStatus();
    assert.equal(notFound.connected, false);
    assert.equal(notFound.reason, "model_not_found");
  });
});
