import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import vm from "node:vm";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const ts = require("typescript");

function loadTsModule(relPath, customRequire = null) {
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
      if (customRequire) {
        const overridden = customRequire(specifier);
        if (overridden !== undefined) return overridden;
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

function createNextServerMock() {
  return {
    NextResponse: {
      json(body, options = {}) {
        return {
          body,
          status: options?.status ?? 200,
          headers: options?.headers ?? {},
        };
      },
      next() {
        return { passedThrough: true, status: 200 };
      },
    },
  };
}

function createTranslateRouteHarness(overrides = {}) {
  const schemas = loadTsModule("lib/schemas.ts");
  const geminiReal = loadTsModule("lib/gemini.ts");
  const ipLimiter = loadTsModule("lib/ip-rate-limiter.ts");
  ipLimiter.resetIpRateLimiterStore();

  const validationFailures = [];
  const loggedErrors = [];

  const geminiMock = {
    classifyGeminiError: overrides.classifyGeminiError ?? geminiReal.classifyGeminiError,
    logGeminiError: (ctx) => {
      loggedErrors.push(ctx);
    },
    recordRequestValidationFailure: (task, status, reason) => {
      validationFailures.push({ task, status, reason });
    },
    translateCore:
      overrides.translateCore ??
      (async (text, sourceLanguage, targetLanguage) => ({
        originalText: text,
        reading: sourceLanguage === "English" ? null : "たべる",
        translatedText: "กิน",
        sourceLanguage: sourceLanguage === "English" ? "English" : "Japanese",
        targetLanguage: targetLanguage ?? "Thai",
      })),
    translateText:
      overrides.translateText ??
      (async (text) => ({
        sourceLanguage: "Japanese",
        word: text,
        reading: "たべる",
        partOfSpeech: "คำกริยา",
        meaning: ["กิน", "รับประทาน"],
        explanation: "คำกริยาพื้นฐาน",
        usageNote: null,
        kanjiBreakdown: [{ kanji: "食", reading: "た", meaning: "กิน" }],
        relatedWords: [],
        examples: [],
        uncertain: false,
      })),
  };

  const route = loadTsModule("app/api/translate/route.ts", (specifier) => {
    if (specifier === "next/server") return createNextServerMock();
    if (specifier === "@/lib/schemas") return schemas;
    if (specifier === "@/lib/gemini") return geminiMock;
    if (specifier === "@/lib/ip-rate-limiter") return ipLimiter;
    if (specifier === "@/lib/local-llm") {
      return {
        classifyLocalLlmError: () => ({ code: "LOCAL_AI_OFFLINE", httpStatus: 503, userMessage: "offline" }),
        translateCoreLocal: async () => { throw new Error("unexpected local call"); },
        translateVocabularyLocal: async () => { throw new Error("unexpected local vocab call"); },
      };
    }
    if (specifier === "@/lib/cloud-llm") {
      return {
        classifyCloudLlmError: () => ({ code: "CLOUD_AI_ERROR", httpStatus: 502, userMessage: "cloud err" }),
        translateCoreCloud: async () => { throw new Error("unexpected cloud call"); },
        translateVocabularyCloud: async () => { throw new Error("unexpected cloud vocab call"); },
      };
    }
    return require(specifier);
  });

  return {
    POST: route.POST,
    schemas,
    geminiReal,
    ipLimiter,
    validationFailures,
    loggedErrors,
  };
}

function makeRequest(bodyOrReject, { signal = new AbortController().signal, headers = {} } = {}) {
  const lowerHeaders = Object.fromEntries(
    Object.entries(headers).map(([k, v]) => [k.toLowerCase(), v])
  );
  return {
    signal,
    headers: {
      get: (name) => lowerHeaders[name.toLowerCase()] ?? null,
    },
    async json() {
      if (bodyOrReject instanceof Error) throw bodyOrReject;
      return bodyOrReject;
    },
  };
}

function withSecurityEnv(envOverrides, fn) {
  const keys = [
    "KOTOBA_WEB_ACCESS_TOKEN",
    "KOTOBA_IP_RATE_LIMIT_ENABLED",
    "KOTOBA_TRUST_PROXY",
    "KOTOBA_IP_RATE_LIMIT_WINDOW_MS",
    "KOTOBA_IP_RATE_LIMIT_TRANSLATE_MAX",
    "KOTOBA_IP_RATE_LIMIT_OCR_MAX",
    "KOTOBA_IP_RATE_LIMIT_STATUS_MAX",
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
      for (const k of keys) {
        if (saved[k] === undefined) delete process.env[k];
        else process.env[k] = saved[k];
      }
    }
  })();
}

// ---------------------------------------------------------------------------
// 1. POST /api/translate Zod Validation
// ---------------------------------------------------------------------------

test("POST /api/translate validates invalid JSON, empty text, length ceilings, context limit, and provider configs", async () => {
  await withSecurityEnv({}, async () => {
    const { POST, validationFailures } = createTranslateRouteHarness();

    // Invalid JSON
    const badJson = await POST(makeRequest(new SyntaxError("Unexpected token")));
    assert.equal(badJson.status, 400);
    assert.equal(badJson.body.success, false);
    assert.equal(badJson.body.error.code, "INVALID_JSON");

    // Empty / whitespace text
    const emptyText = await POST(makeRequest({ text: "   " }));
    assert.equal(emptyText.status, 400);
    assert.equal(emptyText.body.error.code, "VALIDATION_ERROR");

    // Over 4000 chars for translation
    const tooLong = await POST(makeRequest({ text: "あ".repeat(4001), task: "translation" }));
    assert.equal(tooLong.status, 400);
    assert.equal(tooLong.body.error.code, "VALIDATION_ERROR");

    // Over 1200 chars for vocabulary task
    const vocabTooLong = await POST(makeRequest({ text: "あ".repeat(1201), task: "vocabulary" }));
    assert.equal(vocabTooLong.status, 400);
    assert.equal(vocabTooLong.body.error.code, "VALIDATION_ERROR");

    // More than 3 context sentences
    const tooManyCtx = await POST(
      makeRequest({ text: "猫", context: ["1", "2", "3", "4"] })
    );
    assert.equal(tooManyCtx.status, 400);
    assert.equal(tooManyCtx.body.error.code, "VALIDATION_ERROR");

    // Missing cloudConfig for provider=cloud
    const missingCloud = await POST(makeRequest({ text: "猫", provider: "cloud" }));
    assert.equal(missingCloud.status, 400);
    assert.equal(missingCloud.body.error.code, "VALIDATION_ERROR");

    assert.equal(validationFailures.length, 6);
  });
});

// ---------------------------------------------------------------------------
// 2. POST /api/translate Gemini Success (Translation & Vocabulary)
// ---------------------------------------------------------------------------

test("POST /api/translate returns valid TranslationSuccessResponse for Gemini translation and vocabulary tasks", async () => {
  await withSecurityEnv({}, async () => {
    let capturedContext = null;
    const { POST, schemas } = createTranslateRouteHarness({
      translateCore: async (text, sourceLanguage, targetLanguage, opts) => {
        capturedContext = opts?.context ?? null;
        return {
          originalText: text,
          reading: "ねこ",
          translatedText: "แมว",
          sourceLanguage: "Japanese",
          targetLanguage,
        };
      },
    });

    const transRes = await POST(
      makeRequest({
        text: "猫",
        sourceLanguage: "Japanese",
        task: "translation",
        context: ["前の文"],
      })
    );
    assert.equal(transRes.status, 200);
    assert.equal(schemas.TranslationSuccessResponseSchema.safeParse(transRes.body).success, true);
    assert.equal(transRes.body.data.translatedText, "แมว");
    assert.equal(transRes.body.data.reading, "ねこ");
    assert.deepEqual(capturedContext, ["前の文"]);
    // Backward-compatible legacy result field preserved
    assert.deepEqual(transRes.body.result.meaning, ["แมว"]);

    const vocabRes = await POST(
      makeRequest({
        text: "食べる",
        sourceLanguage: "Japanese",
        task: "vocabulary",
      })
    );
    assert.equal(vocabRes.status, 200);
    assert.equal(schemas.TranslationSuccessResponseSchema.safeParse(vocabRes.body).success, true);
    assert.equal(vocabRes.body.data.translatedText, "กิน, รับประทาน");
    assert.equal(vocabRes.body.data.vocabularyDetails.word, "食べる");
    assert.equal(vocabRes.body.data.vocabularyDetails.kanjiBreakdown.length, 1);
  });
});

// ---------------------------------------------------------------------------
// 3. POST /api/translate Gemini Error Mapping + Retry-After Header + Abort 499
// ---------------------------------------------------------------------------

test("POST /api/translate maps Gemini errors to proper HTTP statuses, emits Retry-After header on 429, and returns 499 on abort", async () => {
  await withSecurityEnv({}, async () => {
    let errorToThrow = null;
    const { POST, geminiReal, loggedErrors } = createTranslateRouteHarness({
      translateCore: async () => {
        throw errorToThrow;
      },
    });

    // 429 transient with RetryInfo -> status 429 + Retry-After header + retryAfterSeconds
    errorToThrow = Object.assign(new Error("Rate limit exceeded"), {
      status: 429,
      errorDetails: [
        { "@type": "type.googleapis.com/google.rpc.RetryInfo", retryDelay: "15s" },
      ],
    });
    const res429 = await POST(makeRequest({ text: "食べる" }));
    assert.equal(res429.status, 429);
    assert.equal(res429.body.success, false);
    assert.equal(res429.body.error.code, "RATE_LIMITED");
    assert.equal(res429.body.retryAfterSeconds, 15);
    assert.equal(res429.body.error.retryAfterSeconds, 15);
    assert.equal(res429.headers["Retry-After"], "15");

    // 401 invalid key -> status 401 without Retry-After header
    errorToThrow = Object.assign(new Error("API key not valid (API_KEY_INVALID)"), { status: 400 });
    const res401 = await POST(makeRequest({ text: "食べる" }));
    assert.equal(res401.status, 401);
    assert.equal(res401.body.error.code, "INVALID_API_KEY");
    assert.equal(res401.headers["Retry-After"], undefined);

    // 404 model not found -> status 404
    errorToThrow = Object.assign(new Error("Not found"), { status: 404 });
    const res404 = await POST(makeRequest({ text: "食べる" }));
    assert.equal(res404.status, 404);
    assert.equal(res404.body.error.code, "MODEL_NOT_FOUND");

    // Timeout -> status 504
    errorToThrow = new geminiReal.GeminiTimeoutError("Timed out");
    const res504 = await POST(makeRequest({ text: "食べる" }));
    assert.equal(res504.status, 504);
    assert.equal(res504.body.error.code, "TIMEOUT");

    const loggedBeforeAbort = loggedErrors.length;
    assert.equal(loggedBeforeAbort, 4);

    // Caller abort -> status 499 REQUEST_ABORTED without error log noise
    const ac = new AbortController();
    ac.abort();
    errorToThrow = new geminiReal.GeminiAbortError();
    const res499 = await POST(makeRequest({ text: "食べる" }, { signal: ac.signal }));
    assert.equal(res499.status, 499);
    assert.equal(res499.body.success, false);
    assert.equal(res499.body.error.code, "REQUEST_ABORTED");
    assert.equal(loggedErrors.length, loggedBeforeAbort, "Aborted requests must not log server errors");
  });
});

// ---------------------------------------------------------------------------
// 4. Optional Public Web Access Guard (middleware.ts) & Per-IP Rate Limiter
// ---------------------------------------------------------------------------

test("middleware.ts is a no-op when KOTOBA_WEB_ACCESS_TOKEN is unset and strictly enforces header/Bearer/cookie tokens when enabled", async () => {
  const guardMod = loadTsModule("lib/web-access-guard.ts");
  const middlewareMod = loadTsModule("middleware.ts", (specifier) => {
    if (specifier === "next/server") return createNextServerMock();
    if (specifier === "@/lib/web-access-guard") return guardMod;
    return require(specifier);
  });

  const makeMiddlewareReq = (pathname, { method = "POST", headers = {}, cookieToken = null } = {}) => {
    const lower = Object.fromEntries(
      Object.entries(headers).map(([k, v]) => [k.toLowerCase(), v])
    );
    return {
      method,
      nextUrl: { pathname },
      headers: { get: (n) => lower[n.toLowerCase()] ?? null },
      cookies: {
        get: (n) => (n === guardMod.WEB_ACCESS_TOKEN_COOKIE && cookieToken ? { value: cookieToken } : undefined),
      },
    };
  };

  // Unset token (Desktop App / local dev default) -> passes through immediately
  await withSecurityEnv({}, async () => {
    const res = middlewareMod.middleware(makeMiddlewareReq("/api/translate"));
    assert.equal(res.passedThrough, true);
  });

  // Token enabled -> enforces auth on AI/API routes while keeping static icons & OPTIONS open
  await withSecurityEnv({ KOTOBA_WEB_ACCESS_TOKEN: "super-secret-token-123" }, async () => {
    // Missing token -> 401 UNAUTHORIZED
    const denied = middlewareMod.middleware(makeMiddlewareReq("/api/translate"));
    assert.equal(denied.status, 401);
    assert.equal(denied.body.error.code, "UNAUTHORIZED");
    assert.equal(denied.headers["Cache-Control"], "no-store");

    // Wrong token -> 401 UNAUTHORIZED
    const wrong = middlewareMod.middleware(
      makeMiddlewareReq("/api/ocr", { headers: { "x-kotoba-access-token": "wrong-token" } })
    );
    assert.equal(wrong.status, 401);

    // Valid x-kotoba-access-token header -> allowed
    const viaHeader = middlewareMod.middleware(
      makeMiddlewareReq("/api/translate", { headers: { "x-kotoba-access-token": "super-secret-token-123" } })
    );
    assert.equal(viaHeader.passedThrough, true);

    // Valid Authorization: Bearer header -> allowed
    const viaBearer = middlewareMod.middleware(
      makeMiddlewareReq("/api/status", { method: "GET", headers: { authorization: "Bearer super-secret-token-123" } })
    );
    assert.equal(viaBearer.passedThrough, true);

    // Valid cookie -> allowed
    const viaCookie = middlewareMod.middleware(
      makeMiddlewareReq("/api/translate", { cookieToken: "super-secret-token-123" })
    );
    assert.equal(viaCookie.passedThrough, true);

    // Static settings icon route stays public
    const iconRes = middlewareMod.middleware(makeMiddlewareReq("/api/settings-icon/ai", { method: "GET" }));
    assert.equal(iconRes.passedThrough, true);

    // OPTIONS preflight stays allowed
    const optRes = middlewareMod.middleware(makeMiddlewareReq("/api/translate", { method: "OPTIONS" }));
    assert.equal(optRes.passedThrough, true);
  });
});

test("Per-IP rate limiter is disabled by default on Desktop/local, enforces per-IP limits on /api/translate when enabled, and isolates IPs", async () => {
  // Default Desktop/local mode: disabled -> never blocks
  await withSecurityEnv({}, async () => {
    const { POST } = createTranslateRouteHarness();
    for (let i = 0; i < 5; i += 1) {
      const res = await POST(makeRequest({ text: "猫" }, { headers: { "x-forwarded-for": "203.0.113.10" } }));
      assert.equal(res.status, 200);
    }
  });

  // Public web mode (enabled via KOTOBA_IP_RATE_LIMIT_ENABLED=true, limit 2 req/window)
  await withSecurityEnv(
    {
      KOTOBA_IP_RATE_LIMIT_ENABLED: "true",
      KOTOBA_IP_RATE_LIMIT_WINDOW_MS: "60000",
      KOTOBA_IP_RATE_LIMIT_TRANSLATE_MAX: "2",
    },
    async () => {
      const { POST, ipLimiter } = createTranslateRouteHarness();
      let fakeNow = 1_700_000_000_000;
      ipLimiter.getIpRateLimiterStore().getNowMs = () => fakeNow;

      // IP A: 2 requests allowed, 3rd blocked with 429 + Retry-After + X-RateLimit headers
      const a1 = await POST(makeRequest({ text: "猫" }, { headers: { "x-forwarded-for": "198.51.100.1, 10.0.0.1" } }));
      const a2 = await POST(makeRequest({ text: "犬" }, { headers: { "x-forwarded-for": "198.51.100.1" } }));
      const a3 = await POST(makeRequest({ text: "鳥" }, { headers: { "x-forwarded-for": "198.51.100.1" } }));
      assert.equal(a1.status, 200);
      assert.equal(a2.status, 200);
      assert.equal(a3.status, 429);
      assert.equal(a3.body.error.code, "IP_RATE_LIMITED");
      assert.equal(a3.headers["Retry-After"], "60");
      assert.equal(a3.headers["X-RateLimit-Limit"], "2");
      assert.equal(a3.headers["X-RateLimit-Remaining"], "0");

      // IP B is completely independent and still succeeds
      const b1 = await POST(makeRequest({ text: "猫" }, { headers: { "x-real-ip": "198.51.100.2" } }));
      assert.equal(b1.status, 200);

      // Advancing past 60s window allows IP A again
      fakeNow += 60_001;
      const a4 = await POST(makeRequest({ text: "猫" }, { headers: { "x-forwarded-for": "198.51.100.1" } }));
      assert.equal(a4.status, 200);
    }
  );
});

test("Per-IP rate limiter also protects /api/ocr and /api/status with independent scope quotas and Retry-After headers", async () => {
  await withSecurityEnv(
    {
      KOTOBA_WEB_ACCESS_TOKEN: "auto-enables-ip-limit",
      KOTOBA_IP_RATE_LIMIT_OCR_MAX: "1",
      KOTOBA_IP_RATE_LIMIT_STATUS_MAX: "1",
    },
    async () => {
      const ipLimiter = loadTsModule("lib/ip-rate-limiter.ts");
      ipLimiter.resetIpRateLimiterStore();

      const ocrRoute = loadTsModule("app/api/ocr/route.ts", (specifier) => {
        if (specifier === "next/server") return createNextServerMock();
        if (specifier === "@/lib/ip-rate-limiter") return ipLimiter;
        if (specifier === "@/lib/gemini") {
          return {
            classifyGeminiError: () => ({ category: "UNKNOWN", code: "ERR", httpStatus: 500, userMessage: "err" }),
            extractTextFromImage: async () => "こんにちは",
            logGeminiError() {},
            recordRequestValidationFailure() {},
          };
        }
        return require(specifier);
      });

      const statusRoute = loadTsModule("app/api/status/route.ts", (specifier) => {
        if (specifier === "next/server") return createNextServerMock();
        if (specifier === "@/lib/ip-rate-limiter") return ipLimiter;
        if (specifier === "@/lib/gemini") {
          return {
            GEMINI_MODEL: "gemini-flash-lite-latest",
            GeminiAbortError: class GeminiAbortError extends Error {},
            checkGeminiStatus: async () => ({ connected: true, model: "gemini-flash-lite-latest", cached: false }),
            getGeminiTelemetry: () => ({}),
            isGeminiAbortError: () => false,
          };
        }
        return require(specifier);
      });

      const ipHeaders = { get: (n) => (n.toLowerCase() === "cf-connecting-ip" ? "203.0.113.55" : null) };

      // /api/status allows 1 request, blocks 2nd with 429 + Retry-After
      const s1 = await statusRoute.GET({ headers: ipHeaders, nextUrl: { searchParams: new URLSearchParams() }, signal: new AbortController().signal });
      const s2 = await statusRoute.GET({ headers: ipHeaders, nextUrl: { searchParams: new URLSearchParams() }, signal: new AbortController().signal });
      assert.equal(s1.status, 200);
      assert.equal(s1.body.connected, true);
      assert.equal(s2.status, 429);
      assert.equal(s2.body.connected, false);
      assert.equal(s2.body.reason, "rate_limited");
      assert.equal(s2.body.error.code, "IP_RATE_LIMITED");
      assert.ok(Number(s2.headers["Retry-After"]) >= 1);

      // /api/ocr has its own independent bucket for the same IP: 1st reaches handler, 2nd blocked with 429
      const o1 = await ocrRoute.POST({
        headers: ipHeaders,
        signal: new AbortController().signal,
        async formData() {
          throw new Error("invalid form");
        },
      });
      const o2 = await ocrRoute.POST({
        headers: ipHeaders,
        signal: new AbortController().signal,
        async formData() {
          throw new Error("should not be reached");
        },
      });
      assert.equal(o1.status, 400);
      assert.equal(o2.status, 429);
      assert.equal(o2.body.error.code, "IP_RATE_LIMITED");
      assert.ok(Number(o2.headers["Retry-After"]) >= 1);
    }
  );
});
