import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import vm from "node:vm";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const ts = require("typescript");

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

function loadGeminiModules() {
  const rlMod = loadTsModule("lib/gemini-rate-limiter.ts");
  const geminiMod = loadTsModule("lib/gemini.ts");
  return { rlMod, geminiMod };
}

test("Phase 1: estimateImageInputTokensFromDimensions uses 768x768 tiling and fixes wide subtitle strips", () => {
  const { rlMod } = loadGeminiModules();
  const { estimateImageInputTokensFromDimensions, GEMINI_IMAGE_TILE_TOKENS, GEMINI_IMAGE_TILE_EDGE_PX } = rlMod;

  assert.equal(GEMINI_IMAGE_TILE_EDGE_PX, 768);
  assert.equal(GEMINI_IMAGE_TILE_TOKENS, 258);

  // Small image (<= 384x384): 1 tile = 258 tokens
  assert.deepEqual(estimateImageInputTokensFromDimensions({ width: 384, height: 384 }), {
    tokens: 258,
    method: "dimensions_small",
  });

  // Wide subtitle strip (1200x120): 2x1 tiles = 516 tokens (previously inflated to 7,740!)
  assert.deepEqual(estimateImageInputTokensFromDimensions({ width: 1200, height: 120 }), {
    tokens: 516,
    method: "dimensions_tiled",
  });

  // Ultra-wide thin strip (1600x60): 3x1 tiles = 774 tokens (previously hit 64-tile cap = 16,512!)
  assert.deepEqual(estimateImageInputTokensFromDimensions({ width: 1600, height: 60 }), {
    tokens: 774,
    method: "dimensions_tiled",
  });

  // Full HD (1920x1080): 3x2 = 6 tiles = 1,548 tokens
  assert.deepEqual(estimateImageInputTokensFromDimensions({ width: 1920, height: 1080 }), {
    tokens: 1548,
    method: "dimensions_tiled",
  });

  // 4K (3840x2160): 5x3 = 15 tiles = 3,870 tokens
  assert.deepEqual(estimateImageInputTokensFromDimensions({ width: 3840, height: 2160 }), {
    tokens: 3870,
    method: "dimensions_tiled",
  });
});

test("Phase 2: client OCR upload/capture preprocessing clamps <= 1280px and preserves lossless PNG <= 120KB", () => {
  const mod = loadTsModule("lib/ocr-image-preprocess.ts");
  const {
    OCR_UPLOAD_MAX_LONGEST_EDGE_PX,
    OCR_UPLOAD_LOSSLESS_PNG_MAX_BYTES,
    computeOcrUploadTargetDimensions,
    pickEncodedOcrImage,
  } = mod;

  assert.equal(OCR_UPLOAD_MAX_LONGEST_EDGE_PX, 1280);
  assert.equal(OCR_UPLOAD_LOSSLESS_PNG_MAX_BYTES, 120 * 1024);

  // Never upscales small crops
  assert.deepEqual(computeOcrUploadTargetDimensions(380, 120), {
    width: 380,
    height: 120,
    resized: false,
  });

  // 4K screenshot clamps to 1280x720 (reduces from 15 tiles = 3870 tokens to 2 tiles = 516 tokens)
  assert.deepEqual(computeOcrUploadTargetDimensions(3840, 2160), {
    width: 1280,
    height: 720,
    resized: true,
  });

  // Tall scrolling manga page clamps height to 1280
  assert.deepEqual(computeOcrUploadTargetDimensions(1200, 6000), {
    width: 256,
    height: 1280,
    resized: true,
  });

  // Compact PNG (<= 120 KB) stays lossless PNG even if JPEG is smaller
  assert.equal(pickEncodedOcrImage(60 * 1024, 20 * 1024).mimeType, "image/png");
  // Large PNG (> 120 KB) picks smaller JPEG
  assert.equal(pickEncodedOcrImage(250 * 1024, 80 * 1024).mimeType, "image/jpeg");
  // Large PNG that is still smaller than JPEG stays PNG
  assert.equal(pickEncodedOcrImage(150 * 1024, 180 * 1024).mimeType, "image/png");
});

test("Phase 3: Desktop default ocrEngine is 'auto' and Electron upload IPC is wired", () => {
  const mainSrc = fs.readFileSync(path.resolve("electron/main.ts"), "utf-8");
  const preloadSrc = fs.readFileSync(path.resolve("electron/preload.ts"), "utf-8");
  const ocrPageSrc = [
    fs.readFileSync(path.resolve("app/ocr/page.tsx"), "utf-8"),
    fs.readFileSync(path.resolve("hooks/useOcrFlow.ts"), "utf-8"),
  ].join("\n");
  const panelSrc = fs.readFileSync(path.resolve("components/SettingsPanel.tsx"), "utf-8");

  assert.ok(mainSrc.includes('ocrEngine: "auto"'), "DEFAULT_SETTINGS.ocrEngine must default to 'auto'");
  assert.ok(
    mainSrc.includes('raw === "auto" || raw === "windows" || raw === "gemini" ? raw : "auto"'),
    "normalizeOcrEngine must fall back to 'auto'"
  );
  assert.ok(panelSrc.includes('useState<DesktopOcrEngine>("auto")'), "SettingsPanel initializes ocrEngine to 'auto'");
  assert.ok(mainSrc.includes('ipcMain.handle("run-ocr-on-image-buffer"'), "Electron exposes upload OCR IPC");
  assert.ok(preloadSrc.includes("runOcrOnImageBuffer:"), "Preload bridges runOcrOnImageBuffer");
  assert.ok(ocrPageSrc.includes("runOcrOnImageBuffer"), "OCR page routes Electron uploads via Desktop OCR pipeline");
  assert.ok(ocrPageSrc.includes("preprocessCanvasForOcr"), "OCR page preprocesses browser captures");
  assert.ok(ocrPageSrc.includes("preprocessImageFileForOcr"), "OCR page preprocesses web image uploads");
});

test("Phase 4: @google/genai migration resolves thinkingBudget: 0, guards legacy models, and parses ApiError JSON", () => {
  const pkg = JSON.parse(fs.readFileSync(path.resolve("package.json"), "utf-8"));
  assert.ok(pkg.dependencies["@google/genai"], "@google/genai must be installed in dependencies");
  assert.equal(pkg.dependencies["@google/generative-ai"], undefined, "Legacy @google/generative-ai must be removed");

  const { geminiMod } = loadGeminiModules();
  const {
    resolveOcrThinkingConfig,
    isUnsupportedThinkingConfigError,
    extractGeneratedTextOrThrow,
    classifyGeminiError,
    extractGeminiRetryDelay,
  } = geminiMod;

  // Gemini 3+ and -latest aliases use thinkingLevel: MINIMAL; Gemini 2.5 uses thinkingBudget: 0
  assert.deepEqual(resolveOcrThinkingConfig("gemini-flash-lite-latest", {}), {
    thinkingLevel: "MINIMAL",
  });
  assert.deepEqual(resolveOcrThinkingConfig("gemini-3.8-flash", {}), {
    thinkingLevel: "MINIMAL",
  });
  assert.deepEqual(resolveOcrThinkingConfig("gemini-2.5-flash", {}), { thinkingBudget: 0 });

  // Legacy 1.5 / 2.0 non-thinking models omit thinkingConfig
  assert.equal(resolveOcrThinkingConfig("gemini-2.0-flash-lite", {}), undefined);
  assert.equal(resolveOcrThinkingConfig("gemini-1.5-flash", {}), undefined);

  // Explicit env overrides
  assert.equal(resolveOcrThinkingConfig("gemini-2.5-flash", { GEMINI_OCR_THINKING_BUDGET: "none" }), undefined);
  assert.equal(resolveOcrThinkingConfig("gemini-flash-lite-latest", { GEMINI_OCR_THINKING_LEVEL: "none" }), undefined);
  assert.deepEqual(resolveOcrThinkingConfig("gemini-2.5-flash", { GEMINI_OCR_THINKING_BUDGET: "128" }), {
    thinkingBudget: 128,
  });

  // Unsupported thinkingConfig HTTP 400 detector (both explicit and generic INVALID_ARGUMENT, never API_KEY_INVALID)
  const badThinkingErr = Object.assign(
    new Error('{"error":{"code":400,"message":"Invalid JSON payload received. Unknown name \\"thinkingConfig\\" at generation_config"}}'),
    { status: 400 }
  );
  const generic400Err = Object.assign(
    new Error('{"error":{"code":400,"message":"Request contains an invalid argument.","status":"INVALID_ARGUMENT"}}'),
    { status: 400 }
  );
  const badKey400Err = Object.assign(
    new Error('{"error":{"code":400,"message":"API key not valid. Please pass a valid API key.","status":"INVALID_ARGUMENT"}}'),
    { status: 400 }
  );
  assert.equal(isUnsupportedThinkingConfigError(badThinkingErr), true);
  assert.equal(isUnsupportedThinkingConfigError(generic400Err), true);
  assert.equal(isUnsupportedThinkingConfigError(badKey400Err), false);

  // @google/genai ApiError JSON parsing for QuotaFailure + RetryInfo
  const genai429Err = Object.assign(
    new Error(
      JSON.stringify({
        error: {
          code: 429,
          message: "Quota exceeded for metric: generate_content_free_tier_requests",
          status: "RESOURCE_EXHAUSTED",
          details: [
            {
              "@type": "type.googleapis.com/google.rpc.QuotaFailure",
              violations: [
                {
                  quotaId: "GenerateRequestsPerDayPerProjectPerModel-FreeTier",
                  quotaMetric: "generativelanguage.googleapis.com/generate_content_free_tier_requests",
                  quotaValue: "20",
                },
              ],
            },
            {
              "@type": "type.googleapis.com/google.rpc.RetryInfo",
              retryDelay: "12s",
            },
          ],
        },
      })
    ),
    { status: 429 }
  );
  assert.equal(extractGeminiRetryDelay(genai429Err), 12000);
  const classified429 = classifyGeminiError(genai429Err);
  assert.equal(classified429.category, "QUOTA_EXHAUSTED_DAILY");
  assert.equal(classified429.retryable, false);
  assert.equal(classified429.httpStatus, 429);

  // @google/genai blocked response throws structured CONTENT_BLOCKED error
  assert.throws(
    () =>
      extractGeneratedTextOrThrow({
        text: undefined,
        candidates: [{ finishReason: "SAFETY" }],
      }),
    (err) => classifyGeminiError(err).category === "CONTENT_BLOCKED"
  );
  assert.equal(extractGeneratedTextOrThrow({ text: "こんにちは" }), "こんにちは");

  // Regression guard: @google/genai MUST default to v1beta so gemini-flash-lite-latest never 404s on /v1/
  assert.equal(geminiMod.GEMINI_API_VERSION, "v1beta");
  const geminiClientSrc = fs.readFileSync(path.resolve("lib/gemini/client.ts"), "utf-8");
  assert.ok(
    geminiClientSrc.includes("new GoogleGenAI({ apiKey: key, apiVersion: GEMINI_API_VERSION })"),
    "getClient must pass apiVersion: GEMINI_API_VERSION (v1beta) to GoogleGenAI"
  );
});

test("Phase 5: Web IndexedDB OCR cache key builder and TTL expiration work deterministically", () => {
  const cacheMod = loadTsModule("lib/ocr-cache-db.ts");
  const { buildWebOcrCacheKey, isWebOcrCacheRecordExpired, WEB_OCR_CACHE_TTL_MS } = cacheMod;

  const k1 = buildWebOcrCacheKey("abc123", 1280, 720);
  const k2 = buildWebOcrCacheKey("abc123", 1280, 720);
  const k3 = buildWebOcrCacheKey("abc123", 640, 360);
  assert.equal(k1, k2);
  assert.notEqual(k1, k3);

  const now = 1_700_000_000_000;
  assert.equal(isWebOcrCacheRecordExpired({ createdAt: now - 1000 }, now), false);
  assert.equal(isWebOcrCacheRecordExpired({ createdAt: now - WEB_OCR_CACHE_TTL_MS }, now), false);
  assert.equal(isWebOcrCacheRecordExpired({ createdAt: now - WEB_OCR_CACHE_TTL_MS - 1 }, now), true);
  assert.equal(isWebOcrCacheRecordExpired({ createdAt: 0 }, now), true);
});
