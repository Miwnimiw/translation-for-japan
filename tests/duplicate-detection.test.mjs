import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import vm from "node:vm";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const ts = require("typescript");

const imageHash = require("../electron/dist/image-hash.js");
const ocrCacheMod = require("../electron/dist/ocr-cache.js");
const ocrJobMod = require("../electron/dist/ocr-job.js");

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
      ...contextExtras,
    };
    vm.runInNewContext(transpiled.outputText, sandbox);
    return mod.exports;
  }

  return compileAndRun(fullPath);
}

function makeMockWindow(options = {}) {
  const map = new Map();
  let failOnceOnSet = Boolean(options.failOnceOnSet);
  let setCalls = 0;

  return {
    _store: map,
    _getSetCalls: () => setCalls,
    _armFailOnceOnSet: () => {
      failOnceOnSet = true;
    },
    localStorage: {
      getItem: (k) => (map.has(k) ? map.get(k) : null),
      setItem: (k, v) => {
        setCalls += 1;
        if (failOnceOnSet) {
          failOnceOnSet = false;
          const err = new Error("QuotaExceededError");
          err.name = "QuotaExceededError";
          throw err;
        }
        map.set(k, String(v));
      },
      removeItem: (k) => map.delete(k),
      clear: () => map.clear(),
    },
  };
}

function makeGridPixels(lumaAt, format = "rgba") {
  const buf = new Uint8Array(9 * 8 * 4);
  for (let y = 0; y < 8; y++) {
    for (let x = 0; x < 9; x++) {
      const idx = (y * 9 + x) * 4;
      const v = Math.max(0, Math.min(255, Math.round(lumaAt(x, y))));
      if (format === "bgra") {
        buf[idx] = v;
        buf[idx + 1] = v;
        buf[idx + 2] = v;
        buf[idx + 3] = 255;
      } else {
        buf[idx] = v;
        buf[idx + 1] = v;
        buf[idx + 2] = v;
        buf[idx + 3] = 255;
      }
    }
  }
  return buf;
}

// ─── Existing Phase 2 Electron Tests (preserved) ────────────────────────────

test("computeDHashFromPixels: identical BGRA & RGBA patterns match and blank images are flagged", () => {
  const textPattern = (x, y) => ((x + y * 2) % 3 === 0 ? 20 : 240);
  const rgba = imageHash.computeDHashFromPixels(makeGridPixels(textPattern, "rgba"), "rgba");
  const bgra = imageHash.computeDHashFromPixels(makeGridPixels(textPattern, "bgra"), "bgra");

  assert.equal(rgba.dHash, bgra.dHash);
  assert.equal(rgba.dHash.length, 16);
  assert.equal(rgba.isLikelyBlank, false);
  assert.ok(rgba.luminanceVariance > 1000);

  const solid = imageHash.computeDHashFromPixels(makeGridPixels(() => 245, "bgra"), "bgra");
  assert.equal(solid.isLikelyBlank, true);
  assert.equal(solid.luminanceVariance, 0);
});

test("hammingDistanceHex64 & areDimensionsCompatible guard perceptual matches", () => {
  assert.equal(imageHash.hammingDistanceHex64("0000000000000000", "0000000000000000"), 0);
  assert.equal(imageHash.hammingDistanceHex64("0000000000000000", "0000000000000007"), 3);
  assert.equal(imageHash.hammingDistanceHex64("invalid", "0000000000000000"), 64);

  assert.equal(imageHash.areDimensionsCompatible(600, 120, 612, 122), true);
  assert.equal(imageHash.areDimensionsCompatible(600, 120, 320, 120), false);
  assert.equal(imageHash.areDimensionsCompatible(120, 600, 600, 120), false);
});

test("createPersistentOcrCache: exact SHA-256 match, perceptual disabled, dimension guard, persistence, LRU, and TTL", () => {
  assert.equal(imageHash.PERCEPTUAL_MATCHING_ENABLED, false);
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "kotoba-ocrcache-test-"));
  const cacheFile = path.join(tmpDir, "ocr-cache.json");
  let clock = 1_700_000_000_000;

  try {
    const cache1 = ocrCacheMod.createPersistentOcrCache({
      filePath: cacheFile,
      maxEntries: 2,
      ttlMs: 60_000,
      now: () => clock,
    });

    const baseKey = {
      engine: "gemini",
      language: "Japanese",
      route: "normal",
      modelVersion: "gemini-ocr-v3",
    };

    assert.equal(
      cache1.store({
        sha256: "sha_exact_1",
        width: 600,
        height: 120,
        text: "こんにちは世界",
        ...baseKey,
      }),
      true
    );

    const exactHit = cache1.lookup({
      sha256: "sha_exact_1",
      width: 600,
      height: 120,
      ...baseKey,
    });
    assert.ok(exactHit);
    assert.equal(exactHit.matchType, "exact");
    assert.equal(exactHit.hammingDistance, 0);
    assert.equal(exactHit.entry.text, "こんにちは世界");

    // Different bytes MUST miss (perceptual matching disabled)
    const diffBytes = cache1.lookup({
      sha256: "sha_different_bytes",
      width: 600,
      height: 120,
      ...baseKey,
    });
    assert.equal(diffBytes, null);

    // Incompatible dimensions MUST miss even if sha256 somehow matched
    const wrongAspect = cache1.lookup({
      sha256: "sha_exact_1",
      width: 300,
      height: 120,
      ...baseKey,
    });
    assert.equal(wrongAspect, null);

    // LRU cap enforcement (maxEntries = 2)
    cache1.store({ sha256: "sha_exact_2", width: 600, height: 120, text: "二つ目", ...baseKey });
    cache1.store({ sha256: "sha_exact_3", width: 600, height: 120, text: "三つ目", ...baseKey });
    assert.equal(cache1.size(), 2);
    assert.equal(cache1.lookup({ sha256: "sha_exact_1", width: 600, height: 120, ...baseKey }), null);

    // Reload from disk preserves entries
    const cache2 = ocrCacheMod.createPersistentOcrCache({
      filePath: cacheFile,
      maxEntries: 2,
      ttlMs: 60_000,
      now: () => clock,
    });
    assert.equal(cache2.size(), 2);
    const reloadedHit = cache2.lookup({
      sha256: "sha_exact_3",
      width: 600,
      height: 120,
      ...baseKey,
    });
    assert.equal(reloadedHit?.entry.text, "三つ目");

    // TTL expiration enforced on read
    clock += 61_000;
    const expired = cache2.lookup({
      sha256: "sha_exact_3",
      width: 600,
      height: 120,
      ...baseKey,
    });
    assert.equal(expired, null);
    assert.equal(cache2.size(), 0);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test("OcrJobManager.rereadWithGemini always passes bypassCache: true", async () => {
  const seenOptions = [];
  const snapshots = [];
  const mgr = ocrJobMod.createOcrJobManager({
    dispatch: async (_crop, _signal, options) => {
      seenOptions.push(options || {});
      return {
        text: options?.bypassCache ? "きょう" : "きよう",
        httpStatus: 200,
        engine: options?.bypassCache ? "gemini" : "windows",
        fromCache: !options?.bypassCache,
        cacheMatchType: !options?.bypassCache ? "perceptual" : undefined,
      };
    },
    onUpdate: (snap) => snapshots.push(snap),
  });

  mgr.startJob(
    {
      buffer: Buffer.from("fake"),
      mimeType: "image/png",
      filename: "crop.png",
      width: 300,
      height: 80,
      capturedAt: Date.now(),
      sha256: "abc",
      dHash: "1234567890abcdef",
    },
    "windows"
  );
  await new Promise((r) => setTimeout(r, 20));
  assert.equal(seenOptions[0].bypassCache, undefined);
  assert.equal(snapshots.at(-1)?.fromCache, true);

  mgr.rereadWithGemini();
  await new Promise((r) => setTimeout(r, 20));
  assert.equal(seenOptions[1].forceEngine, "gemini");
  assert.equal(seenOptions[1].bypassCache, true);
  assert.equal(snapshots.at(-1)?.result, "きょう");
  assert.equal(snapshots.at(-1)?.fromCache, undefined);
});

// ─── Step 1: Pure Helper Tests (no localStorage / no window) ────────────────

const pureCache = loadTsModule("lib/translation-cache.ts");

test("normalizeLookupText characterization: NFKC + whitespace collapse, Latin case preserved, kana pairs distinct", () => {
  // NFKC full-width -> half-width + whitespace collapse + trim
  assert.equal(pureCache.normalizeLookupText("  ＡＢＣ　　１２３ \r\n\t テスト  "), "ABC 123\nテスト");

  // Latin case MUST be preserved so US/us, May/may, Will/will never collide
  assert.notEqual(pureCache.normalizeLookupText("US"), pureCache.normalizeLookupText("us"));
  assert.notEqual(pureCache.normalizeLookupText("May"), pureCache.normalizeLookupText("may"));
  assert.notEqual(pureCache.normalizeLookupText("Will"), pureCache.normalizeLookupText("will"));

  // Japanese small vs full-size kana MUST remain distinct
  assert.notEqual(pureCache.normalizeLookupText("きよう"), pureCache.normalizeLookupText("きょう"));
  assert.notEqual(pureCache.normalizeLookupText("つ"), pureCache.normalizeLookupText("っ"));
  assert.notEqual(pureCache.normalizeLookupText("ひよう"), pureCache.normalizeLookupText("ひょう"));
});

test("buildTranslationCacheKey: separates modes/languages/context and merges whitespace/width variants", () => {
  const k1 = pureCache.buildTranslationCacheKey({
    text: "  ＡＢＣ　テスト  ",
    sourceLanguage: "Japanese",
    targetLanguage: "Thai",
    task: "translation",
    context: [],
  });
  const k2 = pureCache.buildTranslationCacheKey({
    text: "ABC テスト",
    sourceLanguage: "Japanese",
    targetLanguage: "Thai",
    task: "translation",
    context: [],
  });
  assert.equal(k1, k2);

  // Different sourceLanguage -> different key
  const kEnglish = pureCache.buildTranslationCacheKey({
    text: "ABC テスト",
    sourceLanguage: "English",
    targetLanguage: "Thai",
    task: "translation",
  });
  assert.notEqual(k1, kEnglish);

  // Different task -> different key
  const kVocab = pureCache.buildTranslationCacheKey({
    text: "ABC テスト",
    sourceLanguage: "Japanese",
    targetLanguage: "Thai",
    task: "vocabulary",
  });
  assert.notEqual(k1, kVocab);

  // Different context -> different key
  const kWithContext = pureCache.buildTranslationCacheKey({
    text: "ABC テスト",
    sourceLanguage: "Japanese",
    targetLanguage: "Thai",
    task: "translation",
    context: ["前の文"],
  });
  assert.notEqual(k1, kWithContext);

  // Different model or promptVersion -> different key
  const kOtherModel = pureCache.buildTranslationCacheKey({
    text: "ABC テスト",
    sourceLanguage: "Japanese",
    model: "gemini-2.5-flash",
  });
  assert.notEqual(k1, kOtherModel);

  const kOtherPrompt = pureCache.buildTranslationCacheKey({
    text: "ABC テスト",
    sourceLanguage: "Japanese",
    promptVersion: "v2",
  });
  assert.notEqual(k1, kOtherPrompt);

  // Non-colliding JSON tuple prevents separator injection
  const kSepA = pureCache.buildTranslationCacheKey({
    text: 'a","Japanese',
    sourceLanguage: "English",
  });
  const kSepB = pureCache.buildTranslationCacheKey({
    text: 'a","English',
    sourceLanguage: "Japanese",
  });
  assert.notEqual(kSepA, kSepB);
});

test("lruInsert & lruTouch: 500-entry cap evicts oldest, touch keeps entry alive, overwrite keeps count", () => {
  const makeEntry = (i, ts = i) => ({
    key: `k-${i}`,
    text: `text-${i}`,
    translation: {
      originalText: `text-${i}`,
      reading: null,
      translatedText: `th-${i}`,
      sourceLanguage: "Japanese",
      targetLanguage: "Thai",
    },
    sourceLanguage: "Japanese",
    targetLanguage: "Thai",
    task: "translation",
    context: [],
    model: "",
    promptVersion: pureCache.TRANSLATION_CACHE_PROMPT_VERSION,
    createdAt: ts,
    lastUsedAt: ts,
  });

  let entries = [];
  for (let i = 0; i < 500; i++) {
    entries = pureCache.lruInsert(entries, makeEntry(i), 500);
  }
  assert.equal(entries.length, 500);
  assert.equal(entries[0].key, "k-0");
  assert.equal(entries[499].key, "k-499");

  // Touch oldest (k-0) so it moves to MRU end and stays alive on next insert
  const touched = pureCache.lruTouch(entries, "k-0", 9999);
  assert.equal(touched.hit?.key, "k-0");
  assert.equal(touched.hit?.lastUsedAt, 9999);
  assert.equal(touched.entries.at(-1)?.key, "k-0");
  assert.equal(touched.entries[0].key, "k-1");

  // Inserting #500 evicts k-1 (now oldest), NOT k-0
  entries = pureCache.lruInsert(touched.entries, makeEntry(500, 10000), 500);
  assert.equal(entries.length, 500);
  assert.equal(entries.some((e) => e.key === "k-1"), false);
  assert.equal(entries.some((e) => e.key === "k-0"), true);
  assert.equal(entries.at(-1)?.key, "k-500");

  // Overwriting existing key updates value and moves to MRU without increasing length
  const updated500 = makeEntry(500, 20000);
  updated500.translation.translatedText = "th-500-updated";
  entries = pureCache.lruInsert(entries, updated500, 500);
  assert.equal(entries.length, 500);
  assert.equal(entries.at(-1)?.translation.translatedText, "th-500-updated");
});

// ─── Step 1: localStorage-Bound Translation Cache Tests ─────────────────────

test("Translation cache localStorage robustness: corrupt JSON, old-shape drop, >2000 char guard, overwrite, quota shrink", () => {
  const mockWin = makeMockWindow();
  const storage = loadTsModule("lib/storage.ts", { window: mockWin });
  const readStoredCache = () => {
    const raw = mockWin.localStorage.getItem("kotoba.translationCache.v1");
    return raw ? JSON.parse(raw) : [];
  };

  // Legacy wrappers & obsolete findLocalTranslation must be removed
  assert.equal(storage.getCachedTranslations, undefined);
  assert.equal(storage.saveCachedTranslation, undefined);
  assert.equal(storage.findLocalTranslation, undefined);

  // 1. Corrupt JSON -> no throw, cache miss
  mockWin.localStorage.setItem("kotoba.translationCache.v1", "{bad-json!!");
  assert.equal(
    storage.getCachedTranslation({ text: "こんにちは", sourceLanguage: "Japanese" }),
    null
  );

  // 2. Old-shape / invalid entries silently dropped without throwing
  mockWin.localStorage.setItem(
    "kotoba.translationCache.v1",
    JSON.stringify([
      {
        // Legacy shape from pre-Step 1
        normalizedText: "こんにちは",
        originalText: "こんにちは",
        translatedText: "สวัสดี",
        sourceLanguage: "Japanese",
        targetLanguage: "Thai",
        updatedAt: Date.now(),
      },
      { garbage: true },
      null,
    ])
  );
  assert.equal(
    storage.getCachedTranslation({ text: "こんにちは", sourceLanguage: "Japanese" }),
    null
  );

  // 3. Text over 2000 chars is NOT cached (silent no-op)
  const overLimitText = "あ".repeat(2001);
  const skipped = storage.setCachedTranslation(
    { text: overLimitText, sourceLanguage: "Japanese" },
    {
      originalText: overLimitText,
      reading: null,
      translatedText: "ยาวเกิน",
      sourceLanguage: "Japanese",
      targetLanguage: "Thai",
    }
  );
  assert.equal(skipped, null);
  assert.equal(
    storage.getCachedTranslation({ text: overLimitText, sourceLanguage: "Japanese" }),
    null
  );

  // 4. Normal set + overwrite + structured vocabulary payload preservation
  //    (also verifies old-shape/garbage entries from step 2 were dropped on write)
  const params = { text: "食べる", sourceLanguage: "Japanese", task: "vocabulary" };
  storage.setCachedTranslation(params, {
    originalText: "食べる",
    reading: "たべる",
    translatedText: "กิน",
    sourceLanguage: "Japanese",
    targetLanguage: "Thai",
    vocabularyDetails: {
      sourceLanguage: "Japanese",
      word: "食べる",
      reading: "たべる",
      meaning: ["กิน"],
      explanation: "คำกริยากลุ่ม 2",
      examples: [],
      relatedWords: [],
    },
  });
  storage.setCachedTranslation(params, {
    originalText: "食べる",
    reading: "たべる",
    translatedText: "กิน (อัปเดต)",
    sourceLanguage: "Japanese",
    targetLanguage: "Thai",
    vocabularyDetails: {
      sourceLanguage: "Japanese",
      word: "食べる",
      reading: "たべる",
      meaning: ["กิน", "รับประทาน"],
      explanation: "คำกริยากลุ่ม 2 ฉบับปรับปรุง",
      examples: [],
      relatedWords: [],
    },
  });
  assert.equal(readStoredCache().length, 1);
  const vocabHit = storage.getCachedTranslation(params);
  assert.equal(vocabHit?.translation.translatedText, "กิน (อัปเดต)");
  assert.equal(vocabHit?.translation.vocabularyDetails?.explanation, "คำกริยากลุ่ม 2 ฉบับปรับปรุง");

  // 5. Canonical setCachedTranslation + resolveLocalTranslationLookup round-trip (including "auto")
  storage.setCachedTranslation(
    {
      text: "こんにちは　世界",
      sourceLanguage: "Japanese",
      targetLanguage: "Thai",
      task: "translation",
      context: [],
    },
    {
      originalText: "こんにちは　世界",
      reading: "こんにちは せかい",
      translatedText: "สวัสดีโลก",
      sourceLanguage: "Japanese",
      targetLanguage: "Thai",
    }
  );
  assert.equal(
    storage.getCachedTranslation({
      text: "  こんにちは 世界  ",
      sourceLanguage: "Japanese",
      targetLanguage: "Thai",
      task: "translation",
      context: [],
    })?.translation.translatedText,
    "สวัสดีโลก"
  );
  assert.equal(
    pureLookup.resolveLocalTranslationLookup({
      params: {
        text: "こんにちは 世界",
        sourceLanguage: "auto",
        targetLanguage: "Thai",
        task: "translation",
        context: [],
      },
      savedTexts: [],
      getCached: (p) => storage.getCachedTranslation(p),
    })?.data.translatedText,
    "สวัสดีโลก"
  );

  // 6. QuotaExceededError on setItem -> shrinks cache and retries once without throwing
  storage.setCachedTranslation(
    { text: "หนึ่ง", sourceLanguage: "Japanese" },
    {
      originalText: "หนึ่ง",
      reading: null,
      translatedText: "1",
      sourceLanguage: "Japanese",
      targetLanguage: "Thai",
    }
  );
  mockWin._armFailOnceOnSet();
  assert.doesNotThrow(() => {
    storage.setCachedTranslation(
      { text: "สอง", sourceLanguage: "Japanese" },
      {
        originalText: "สอง",
        reading: null,
        translatedText: "2",
        sourceLanguage: "Japanese",
        targetLanguage: "Thai",
      }
    );
  });
  // After shrink-and-retry, the newest entry survived and total count shrank from 4 to 2
  const afterShrink = readStoredCache();
  assert.ok(afterShrink.length >= 1 && afterShrink.length < 4);
  assert.equal(
    storage.getCachedTranslation({ text: "สอง", sourceLanguage: "Japanese" })?.translation
      .translatedText,
    "2"
  );

  // 7. clearTranslationCache empties store cleanly
  storage.clearTranslationCache();
  assert.equal(mockWin.localStorage.getItem("kotoba.translationCache.v1"), null);
  assert.equal(
    storage.getCachedTranslation({ text: "สอง", sourceLanguage: "Japanese" }),
    null
  );
});

// ─── Step 1: Saved Text & Flashcard Deduplication Tests ─────────────────────

test("saveSavedText: fill-empty-only merge, preserves existing translation/deep analysis/originalText, sets updatedAt", () => {
  const mockWin = makeMockWindow();
  const storage = loadTsModule("lib/storage.ts", { window: mockWin });

  // 1. Create initial Saved Text with empty reading & no deep analysis
  const created = storage.saveSavedText({
    id: "t1",
    originalText: "ありがとう",
    reading: null,
    translatedSummary: "ขอบคุณ (ฉบับผู้ใช้แก้)",
    result: {
      sourceLanguage: "Japanese",
      word: "ありがとう",
      reading: null,
      meaning: ["ขอบคุณ (ฉบับผู้ใช้แก้)"],
      explanation: "",
      examples: [],
      relatedWords: [],
    },
    sourceLanguage: "Japanese",
    createdAt: "2026-12-04T01:00:00.000Z",
  });
  assert.equal(created.status, "created");
  assert.equal(storage.getSavedTexts().length, 1);

  // 2. Duplicate save with different whitespace, different translation, and newly generated deep analysis
  const updated = storage.saveSavedText({
    id: "t2",
    originalText: "  ありがとう ",
    reading: "ありがとう",
    translatedSummary: "ขอบคุณมาก (พยายามเขียนทับ)",
    result: {
      sourceLanguage: "Japanese",
      word: "ありがとう",
      reading: "ありがとう",
      meaning: ["ขอบคุณมาก"],
      explanation: "คำขอบคุณทั่วไปในภาษาญี่ปุ่น",
      examples: [],
      relatedWords: [],
    },
    sourceLanguage: "Japanese",
    createdAt: "2026-12-04T02:00:00.000Z",
  });
  assert.equal(updated.status, "updated");
  assert.equal(storage.getSavedTexts().length, 1);
  const stored = storage.getSavedTexts()[0];
  assert.equal(stored.id, "t1");
  // Preserves existing originalText and user-edited translatedSummary!
  assert.equal(stored.originalText, "ありがとう");
  assert.equal(stored.translatedSummary, "ขอบคุณ (ฉบับผู้ใช้แก้)");
  // Fills previously empty reading and empty deep analysis!
  assert.equal(stored.reading, "ありがとう");
  assert.equal(stored.result.explanation, "คำขอบคุณทั่วไปในภาษาญี่ปุ่น");
  assert.ok(typeof stored.updatedAt === "string" && stored.updatedAt.length > 0);

  // 3. Another duplicate save MUST NOT overwrite existing complete deep analysis
  const third = storage.saveSavedText({
    id: "t3",
    originalText: "ありがとう",
    reading: "アリガトウ",
    translatedSummary: "อื่นๆ",
    result: {
      sourceLanguage: "Japanese",
      word: "ありがとう",
      reading: "アリガトウ",
      meaning: ["อื่นๆ"],
      explanation: "คำอธิบายใหม่ที่ห้ามทับ",
      examples: [],
      relatedWords: [],
    },
    sourceLanguage: "Japanese",
    createdAt: "2026-12-04T03:00:00.000Z",
  });
  assert.equal(third.status, "updated");
  assert.equal(storage.getSavedTexts()[0].reading, "ありがとう");
  assert.equal(storage.getSavedTexts()[0].result.explanation, "คำขอบคุณทั่วไปในภาษาญี่ปุ่น");
});

test("addFlashcard: dedupe without mutation, allowDuplicate override, homograph readings, empty-reading rule", () => {
  const mockWin = makeMockWindow();
  const storage = loadTsModule("lib/storage.ts", { window: mockWin });

  // 1. Add 今日 (きょう)
  const kyo = storage.addFlashcard({
    id: "c-kyo",
    vocabularyId: "v1",
    word: "今日",
    reading: "きょう",
    meaning: ["วันนี้"],
    explanation: "ภาษาพูดทั่วไป",
    examples: [],
    language: "Japanese",
    createdAt: "2026-12-04T01:00:00.000Z",
    reviewStatus: "known",
  });
  assert.equal(kyo.duplicate, false);
  assert.equal(storage.getFlashcards().length, 1);

  // 2. Duplicate 今日 (きょう) -> { duplicate: true, entry: existing }, ZERO mutation!
  const dupKyo = storage.addFlashcard({
    id: "c-kyo-dup",
    vocabularyId: "v2",
    word: "  今日 ",
    reading: "きょう",
    meaning: ["ห้ามทับ"],
    explanation: "ห้ามทับ",
    examples: [],
    language: "Japanese",
    createdAt: "2026-12-04T02:00:00.000Z",
    reviewStatus: "new",
  });
  assert.equal(dupKyo.duplicate, true);
  assert.equal(dupKyo.entry.id, "c-kyo");
  assert.equal(storage.getFlashcards().length, 1);
  assert.equal(storage.getFlashcards()[0].meaning[0], "วันนี้");
  assert.equal(storage.getFlashcards()[0].explanation, "ภาษาพูดทั่วไป");
  assert.equal(storage.getFlashcards()[0].reviewStatus, "known");

  // 3. Homograph with BOTH readings present and different: 今日 (こんにち) -> NOT duplicate!
  const konnichi = storage.addFlashcard({
    id: "c-konnichi",
    vocabularyId: "v3",
    word: "今日",
    reading: "こんにち",
    meaning: ["ทุกวันนี้, ปัจจุบัน"],
    explanation: "ภาษาทางการ",
    examples: [],
    language: "Japanese",
    createdAt: "2026-12-04T03:00:00.000Z",
    reviewStatus: "new",
  });
  assert.equal(konnichi.duplicate, false);
  assert.equal(storage.getFlashcards().length, 2);

  // 4. Empty/null reading on incoming card -> treated as duplicate!
  const emptyReadingIncoming = storage.addFlashcard({
    id: "c-empty-in",
    vocabularyId: null,
    word: "今日",
    reading: null,
    meaning: ["วันนี้"],
    explanation: "",
    examples: [],
    language: "Japanese",
    createdAt: "2026-12-04T04:00:00.000Z",
    reviewStatus: "new",
  });
  assert.equal(emptyReadingIncoming.duplicate, true);
  assert.equal(storage.getFlashcards().length, 2);

  // 5. Empty reading on existing card + non-empty reading on incoming -> treated as duplicate!
  const noReadingExisting = storage.addFlashcard({
    id: "c-taberu-noread",
    vocabularyId: null,
    word: "食べる",
    reading: null,
    meaning: ["กิน"],
    explanation: "",
    examples: [],
    language: "Japanese",
    createdAt: "2026-12-04T04:10:00.000Z",
    reviewStatus: "new",
  });
  assert.equal(noReadingExisting.duplicate, false);

  const taberuWithReading = storage.addFlashcard({
    id: "c-taberu-read",
    vocabularyId: null,
    word: "食べる",
    reading: "たべる",
    meaning: ["กิน"],
    explanation: "",
    examples: [],
    language: "Japanese",
    createdAt: "2026-12-04T04:20:00.000Z",
    reviewStatus: "new",
  });
  assert.equal(taberuWithReading.duplicate, true);
  assert.equal(taberuWithReading.entry.id, "c-taberu-noread");

  // 6. allowDuplicate: true -> creates card even when duplicate!
  const forced = storage.addFlashcard(
    {
      id: "c-kyo-forced",
      vocabularyId: null,
      word: "今日",
      reading: "きょう",
      meaning: ["วันนี้ (การ์ดเพิ่มเอง)"],
      explanation: "",
      examples: [],
      language: "Japanese",
      createdAt: "2026-12-04T05:00:00.000Z",
      reviewStatus: "new",
    },
    { allowDuplicate: true }
  );
  assert.equal(forced.duplicate, false);
  assert.equal(forced.entry.id, "c-kyo-forced");
  assert.equal(storage.getFlashcards().length, 4);
});

// ─── Step 2: Pure Local Translation Lookup Tests (no localStorage / no window) ─

const pureLookup = loadTsModule("lib/translation-lookup.ts");

function makeSavedTextEntry(overrides = {}) {
  return {
    id: "saved-1",
    originalText: "こんにちは",
    reading: "こんにちは",
    translatedSummary: "สวัสดี (จากคลัง)",
    result: {
      sourceLanguage: "Japanese",
      word: "こんにちは",
      reading: "こんにちは",
      meaning: ["สวัสดี (จากคลัง)"],
      explanation: "",
      examples: [],
      relatedWords: [],
    },
    sourceLanguage: "Japanese",
    createdAt: "2026-12-04T01:00:00.000Z",
    ...overrides,
  };
}

function makeCacheEntry(params, translatedText) {
  const key = pureCache.buildTranslationCacheKey(params);
  return {
    key,
    text: params.text,
    translation: {
      originalText: params.text,
      reading: null,
      translatedText,
      sourceLanguage: params.sourceLanguage === "English" ? "English" : "Japanese",
      targetLanguage: params.targetLanguage ?? "Thai",
    },
    sourceLanguage: params.sourceLanguage,
    targetLanguage: params.targetLanguage ?? "Thai",
    task: params.task ?? "translation",
    context: params.context ?? [],
    model: params.model ?? "",
    promptVersion: params.promptVersion ?? pureCache.TRANSLATION_CACHE_PROMPT_VERSION,
    createdAt: 1000,
    lastUsedAt: 1000,
  };
}

test("resolveLocalTranslationLookup: saved hit, cache hit, saved priority over cache, miss returns null", () => {
  const savedEntry = makeSavedTextEntry();
  const cachedMap = new Map();
  const cacheParams = {
    text: "こんにちは",
    sourceLanguage: "Japanese",
    targetLanguage: "Thai",
    task: "translation",
    context: [],
  };
  cachedMap.set(
    pureCache.buildTranslationCacheKey(cacheParams),
    makeCacheEntry(cacheParams, "สวัสดี (จากแคช)")
  );

  const getCached = (p) => cachedMap.get(pureCache.buildTranslationCacheKey(p)) ?? null;

  // 1. Saved hit when only Saved Text exists
  const savedOnly = pureLookup.resolveLocalTranslationLookup({
    params: { text: "  こんにちは  ", sourceLanguage: "Japanese", task: "translation", context: [] },
    savedTexts: [savedEntry],
    getCached: () => null,
  });
  assert.equal(savedOnly?.source, "saved");
  assert.equal(savedOnly?.data.translatedText, "สวัสดี (จากคลัง)");

  // 2. Saved takes priority over cache when both exist and context is empty
  const priorityHit = pureLookup.resolveLocalTranslationLookup({
    params: cacheParams,
    savedTexts: [savedEntry],
    getCached,
  });
  assert.equal(priorityHit?.source, "saved");
  assert.equal(priorityHit?.data.translatedText, "สวัสดี (จากคลัง)");

  // 3. Cache hit when Saved Text does not match
  const cacheHit = pureLookup.resolveLocalTranslationLookup({
    params: cacheParams,
    savedTexts: [],
    getCached,
  });
  assert.equal(cacheHit?.source, "cache");
  assert.equal(cacheHit?.data.translatedText, "สวัสดี (จากแคช)");

  // 4. Miss returns null
  const miss = pureLookup.resolveLocalTranslationLookup({
    params: { text: "さようなら", sourceLanguage: "Japanese", task: "translation", context: [] },
    savedTexts: [savedEntry],
    getCached,
  });
  assert.equal(miss, null);
});

test("resolveLocalTranslationLookup: context present skips Saved Text and queries cache with context", () => {
  const savedEntry = makeSavedTextEntry({
    originalText: "大丈夫",
    translatedSummary: "ไม่เป็นไร (จากคลัง)",
  });
  const ctxParams = {
    text: "大丈夫",
    sourceLanguage: "Japanese",
    targetLanguage: "Thai",
    task: "translation",
    context: ["ケガはありませんか"],
  };
  const cachedCtxEntry = makeCacheEntry(ctxParams, "ไม่เป็นไรครับ ไม่ได้บาดเจ็บ (จากแคชพร้อมบริบท)");
  const cacheKey = pureCache.buildTranslationCacheKey(ctxParams);

  const hitWithCtx = pureLookup.resolveLocalTranslationLookup({
    params: ctxParams,
    savedTexts: [savedEntry],
    getCached: (p) => (pureCache.buildTranslationCacheKey(p) === cacheKey ? cachedCtxEntry : null),
  });
  assert.equal(hitWithCtx?.source, "cache");
  assert.equal(hitWithCtx?.data.translatedText, "ไม่เป็นไรครับ ไม่ได้บาดเจ็บ (จากแคชพร้อมบริบท)");

  // If context is present and cache misses, it must NOT fall back to Saved Text
  const missWithCtx = pureLookup.resolveLocalTranslationLookup({
    params: {
      ...ctxParams,
      context: ["別の文脈"],
    },
    savedTexts: [savedEntry],
    getCached: (p) => (pureCache.buildTranslationCacheKey(p) === cacheKey ? cachedCtxEntry : null),
  });
  assert.equal(missWithCtx, null);
});

test("resolveCacheWriteParams: resolves 'auto' to response.sourceLanguage, keeps explicit language, never mutates input", () => {
  const autoJpInput = Object.freeze({
    text: "こんにちは",
    sourceLanguage: "auto",
    targetLanguage: "Thai",
    task: "translation",
    context: ["前の文"],
    model: "",
    promptVersion: pureCache.TRANSLATION_CACHE_PROMPT_VERSION,
  });
  const resolvedJp = pureLookup.resolveCacheWriteParams(autoJpInput, {
    sourceLanguage: "Japanese",
  });
  assert.equal(resolvedJp.sourceLanguage, "Japanese");
  assert.equal(autoJpInput.sourceLanguage, "auto");
  assert.notEqual(resolvedJp, autoJpInput);
  assert.deepEqual(resolvedJp.context, ["前の文"]);

  const autoEnInput = Object.freeze({
    text: "Hello",
    sourceLanguage: "auto",
    targetLanguage: "Thai",
    task: "vocabulary",
    context: [],
  });
  const resolvedEn = pureLookup.resolveCacheWriteParams(autoEnInput, {
    sourceLanguage: "English",
  });
  assert.equal(resolvedEn.sourceLanguage, "English");
  assert.equal(autoEnInput.sourceLanguage, "auto");

  // Explicit language must remain unchanged even if response reports another language
  const explicitJpInput = Object.freeze({
    text: "Hello",
    sourceLanguage: "Japanese",
    targetLanguage: "Thai",
    task: "translation",
    context: [],
  });
  const keptJp = pureLookup.resolveCacheWriteParams(explicitJpInput, {
    sourceLanguage: "English",
  });
  assert.equal(keptJp.sourceLanguage, "Japanese");
  assert.notEqual(keptJp, explicitJpInput);
});

test("resolveLocalTranslationLookup: sourceLanguage 'auto' probes Japanese -> English -> auto in exact order", () => {
  const probedLanguages = [];
  const englishParams = {
    text: "Good morning",
    sourceLanguage: "English",
    targetLanguage: "Thai",
    task: "translation",
    context: [],
  };
  const englishEntry = makeCacheEntry(englishParams, "อรุณสวัสดิ์");
  const englishKey = pureCache.buildTranslationCacheKey(englishParams);

  const hit = pureLookup.resolveLocalTranslationLookup({
    params: {
      text: "Good morning",
      sourceLanguage: "auto",
      targetLanguage: "Thai",
      task: "translation",
      context: [],
    },
    savedTexts: [],
    getCached: (p) => {
      probedLanguages.push(p.sourceLanguage);
      return pureCache.buildTranslationCacheKey(p) === englishKey ? englishEntry : null;
    },
  });

  assert.deepEqual(probedLanguages, ["Japanese", "English"]);
  assert.equal(hit?.source, "cache");
  assert.equal(hit?.data.translatedText, "อรุณสวัสดิ์");

  // Full miss probes all three in exact order: Japanese -> English -> auto
  const missProbes = [];
  const miss = pureLookup.resolveLocalTranslationLookup({
    params: {
      text: "Unknown phrase",
      sourceLanguage: "auto",
      targetLanguage: "Thai",
      task: "translation",
      context: [],
    },
    savedTexts: [],
    getCached: (p) => {
      missProbes.push(p.sourceLanguage);
      return null;
    },
  });
  assert.equal(miss, null);
  assert.deepEqual(missProbes, ["Japanese", "English", "auto"]);
});

test("resolveLocalTranslationLookup: resolved-language entry beats legacy 'auto' entry", () => {
  const jpParams = {
    text: "こんにちは",
    sourceLanguage: "Japanese",
    targetLanguage: "Thai",
    task: "translation",
    context: [],
  };
  const legacyAutoParams = {
    ...jpParams,
    sourceLanguage: "auto",
  };
  const cacheMap = new Map([
    [pureCache.buildTranslationCacheKey(legacyAutoParams), makeCacheEntry(legacyAutoParams, "สวัสดี (แคชเก่า auto)")],
    [pureCache.buildTranslationCacheKey(jpParams), makeCacheEntry(jpParams, "สวัสดี (แคชใหม่ Japanese)")],
  ]);

  const resolvedWins = pureLookup.resolveLocalTranslationLookup({
    params: legacyAutoParams,
    savedTexts: [],
    getCached: (p) => cacheMap.get(pureCache.buildTranslationCacheKey(p)) ?? null,
  });
  assert.equal(resolvedWins?.source, "cache");
  assert.equal(resolvedWins?.data.translatedText, "สวัสดี (แคชใหม่ Japanese)");
});

test("resolveLocalTranslationLookup: legacy 'auto' entry still found as last resort", () => {
  const legacyAutoParams = {
    text: "こんにちは",
    sourceLanguage: "auto",
    targetLanguage: "Thai",
    task: "translation",
    context: [],
  };
  const legacyKey = pureCache.buildTranslationCacheKey(legacyAutoParams);
  const legacyEntry = makeCacheEntry(legacyAutoParams, "สวัสดี (แคชเก่า auto)");

  const legacyFallback = pureLookup.resolveLocalTranslationLookup({
    params: legacyAutoParams,
    savedTexts: [],
    getCached: (p) => (pureCache.buildTranslationCacheKey(p) === legacyKey ? legacyEntry : null),
  });
  assert.equal(legacyFallback?.source, "cache");
  assert.equal(legacyFallback?.data.translatedText, "สวัสดี (แคชเก่า auto)");
});

test("resolveLocalTranslationLookup: kana pairs (きよう/きょう, つ/っ, ひよう/ひょう) stay distinct", () => {
  const pairs = [
    ["きよう", "きょう"],
    ["つ", "っ"],
    ["ひよう", "ひょう"],
  ];

  for (const [stored, queried] of pairs) {
    const savedEntry = makeSavedTextEntry({
      originalText: stored,
      translatedSummary: `meaning-${stored}`,
    });
    const cacheParams = {
      text: stored,
      sourceLanguage: "Japanese",
      targetLanguage: "Thai",
      task: "translation",
      context: [],
    };
    const cacheKey = pureCache.buildTranslationCacheKey(cacheParams);
    const cacheEntry = makeCacheEntry(cacheParams, `cached-${stored}`);

    const queryResult = pureLookup.resolveLocalTranslationLookup({
      params: {
        text: queried,
        sourceLanguage: "Japanese",
        targetLanguage: "Thai",
        task: "translation",
        context: [],
      },
      savedTexts: [savedEntry],
      getCached: (p) =>
        pureCache.buildTranslationCacheKey(p) === cacheKey ? cacheEntry : null,
    });

    assert.equal(queryResult, null, `Expected ${queried} NOT to match ${stored}`);
  }
});

// ─── Stage 3: Hardened OCR Cache, Blank Guard & Channel Parity Tests ────────

const browserImageHash = loadTsModule("lib/image-hash.ts");
const stage2Vectors = JSON.parse(
  fs.readFileSync(path.resolve("docs/audit/dd-phase2-vectors.json"), "utf-8")
);

function makeRgbaOrBgraImage(width, height, format, colorAt) {
  const buf = new Uint8Array(width * height * 4);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const [r, g, b, a = 255] = colorAt(x, y);
      const idx = (y * width + x) * 4;
      if (format === "bgra") {
        buf[idx] = b;
        buf[idx + 1] = g;
        buf[idx + 2] = r;
        buf[idx + 3] = a;
      } else {
        buf[idx] = r;
        buf[idx + 1] = g;
        buf[idx + 2] = b;
        buf[idx + 3] = a;
      }
    }
  }
  return buf;
}

test("Stage 3 regression: Stage 2 closest different-sentence pairs (d64=0) NEVER false-match in hardened OCR cache", () => {
  assert.ok(stage2Vectors.closestDifferentPairs.length >= 5);
  const cache = ocrCacheMod.createPersistentOcrCache({ maxEntries: 50 });
  const keyMeta = {
    engine: "gemini",
    language: "Japanese",
    route: "normal",
    modelVersion: "gemini-ocr-v3",
  };

  for (const pair of stage2Vectors.closestDifferentPairs) {
    assert.equal(pair.d64, 0, "Fixture pair should be a proven 64-bit dHash collision");
    cache.store({
      sha256: pair.a.sha256,
      width: pair.a.width,
      height: pair.a.height,
      text: pair.aText,
      ...keyMeta,
    });
    // Exact SHA-256 of sentence A hits cleanly
    const selfHit = cache.lookup({
      sha256: pair.a.sha256,
      width: pair.a.width,
      height: pair.a.height,
      ...keyMeta,
    });
    assert.equal(selfHit?.entry.text, pair.aText);
    assert.equal(selfHit?.matchType, "exact");

    // Sentence B (identical 64-bit dHash!) MUST NOT false-match sentence A
    const falseHit = cache.lookup({
      sha256: pair.b.sha256,
      width: pair.b.width,
      height: pair.b.height,
      ...keyMeta,
    });
    assert.equal(falseHit, null, `False match between "${pair.aText}" and "${pair.bText}"`);
  }
});

test("Stage 3 regression: worst same-sentence perturbation vectors match exact SHA-256 and safely miss on altered bytes", () => {
  assert.ok(stage2Vectors.worstSameSentenceCases.length >= 5);
  const cache = ocrCacheMod.createPersistentOcrCache({ maxEntries: 50 });
  const keyMeta = {
    engine: "gemini",
    language: "Japanese",
    route: "normal",
    modelVersion: "gemini-ocr-v3",
  };

  for (const item of stage2Vectors.worstSameSentenceCases) {
    cache.store({
      sha256: item.base.sha256,
      width: item.base.width,
      height: item.base.height,
      text: item.text,
      ...keyMeta,
    });
    const exactHit = cache.lookup({
      sha256: item.base.sha256,
      width: item.base.width,
      height: item.base.height,
      ...keyMeta,
    });
    assert.equal(exactHit?.entry.text, item.text);
    assert.equal(exactHit?.matchType, "exact");

    // Perceptual disabled -> different bytes safely miss (never return wrong text)
    if (item.perturbed.sha256 !== item.base.sha256) {
      const perturbedHit = cache.lookup({
        sha256: item.perturbed.sha256,
        width: item.perturbed.width,
        height: item.perturbed.height,
        ...keyMeta,
      });
      assert.equal(perturbedHit, null);
    }
  }
});

test("Stage 3 blank guard: detectBlankFromPixels accepts thin/low-contrast/single-glyph text and rejects solids/gradients/1px borders", () => {
  // must-ACCEPT 1: Thin 12px dark stroke on white (600x90)
  const thinText = makeRgbaOrBgraImage(200, 60, "bgra", (x, y) => {
    const isStroke = x >= 20 && x <= 40 && (y === 25 || y === 35 || x === 30) && y >= 22 && y <= 38;
    return isStroke ? [30, 30, 30] : [255, 255, 255];
  });
  assert.equal(imageHash.detectBlankFromPixels(thinText, "bgra", 200, 60).isLikelyBlank, false);

  // must-ACCEPT 2: Light-gray (#C8C8C8) text strokes on white (200x60)
  const lightGrayText = makeRgbaOrBgraImage(200, 60, "rgba", (x, y) => {
    const isStroke = x >= 30 && x <= 70 && y >= 24 && y <= 36 && (x % 4 === 0 || y === 30);
    return isStroke ? [200, 200, 200] : [255, 255, 255];
  });
  assert.equal(imageHash.detectBlankFromPixels(lightGrayText, "rgba", 200, 60).isLikelyBlank, false);

  // must-ACCEPT 3: Dark-mode low-contrast text (#606474 on #20222A)
  const darkLowContrast = makeRgbaOrBgraImage(200, 60, "bgra", (x, y) => {
    const isStroke = x >= 40 && x <= 80 && y >= 24 && y <= 36 && (x % 5 === 0 || y === 28);
    return isStroke ? [96, 100, 116] : [32, 34, 42];
  });
  assert.equal(imageHash.detectBlankFromPixels(darkLowContrast, "bgra", 200, 60).isLikelyBlank, false);

  // must-ACCEPT 4: Safe default for tiny (<4px) crop -> never falsely reject
  const tiny = makeRgbaOrBgraImage(3, 3, "rgba", () => [255, 255, 255]);
  assert.equal(imageHash.detectBlankFromPixels(tiny, "rgba", 3, 3).isLikelyBlank, false);

  // must-REJECT 1: Pure white
  const white = makeRgbaOrBgraImage(200, 60, "bgra", () => [255, 255, 255]);
  assert.equal(imageHash.detectBlankFromPixels(white, "bgra", 200, 60).isLikelyBlank, true);

  // must-REJECT 2: Pure black
  const black = makeRgbaOrBgraImage(200, 60, "rgba", () => [0, 0, 0]);
  assert.equal(imageHash.detectBlankFromPixels(black, "rgba", 200, 60).isLikelyBlank, true);

  // must-REJECT 3: Soft horizontal gradient (step <= 1 per pixel)
  const grad = makeRgbaOrBgraImage(250, 60, "bgra", (x) => {
    const v = 180 + Math.floor((x * 60) / 250);
    return [v, v, v];
  });
  assert.equal(imageHash.detectBlankFromPixels(grad, "bgra", 250, 60).isLikelyBlank, true);

  // must-REJECT 4: 1px outer border only on solid white box
  const borderOnly = makeRgbaOrBgraImage(200, 60, "bgra", (x, y) => {
    const isBorder = x === 0 || y === 0 || x === 199 || y === 59;
    return isBorder ? [120, 120, 120] : [255, 255, 255];
  });
  assert.equal(imageHash.detectBlankFromPixels(borderOnly, "bgra", 200, 60).isLikelyBlank, true);
});

test("Stage 3 cache key isolation: engine, route, language, and modelVersion never collide on identical sha256", () => {
  const cache = ocrCacheMod.createPersistentOcrCache({ maxEntries: 20 });
  const shared = { sha256: "same_sha256_deadbeef", width: 600, height: 120 };

  cache.store({ ...shared, engine: "windows", language: "ja", route: "normal", modelVersion: "winrt-v1", text: "win-ja-normal" });
  cache.store({ ...shared, engine: "gemini", language: "Japanese", route: "normal", modelVersion: "gemini-ocr-v3", text: "gem-jp-normal" });
  cache.store({ ...shared, engine: "gemini", language: "English", route: "normal", modelVersion: "gemini-ocr-v3", text: "gem-en-normal" });
  cache.store({ ...shared, engine: "gemini", language: "Japanese", route: "vertical", modelVersion: "gemini-ocr-v3", text: "gem-jp-vertical" });
  cache.store({ ...shared, engine: "gemini", language: "Japanese", route: "normal", modelVersion: "gemini-ocr-v4", text: "gem-jp-v4" });

  assert.equal(cache.size(), 5);
  assert.equal(cache.lookup({ ...shared, engine: "windows", language: "ja", route: "normal", modelVersion: "winrt-v1" })?.entry.text, "win-ja-normal");
  assert.equal(cache.lookup({ ...shared, engine: "gemini", language: "Japanese", route: "normal", modelVersion: "gemini-ocr-v3" })?.entry.text, "gem-jp-normal");
  assert.equal(cache.lookup({ ...shared, engine: "gemini", language: "English", route: "normal", modelVersion: "gemini-ocr-v3" })?.entry.text, "gem-en-normal");
  assert.equal(cache.lookup({ ...shared, engine: "gemini", language: "Japanese", route: "vertical", modelVersion: "gemini-ocr-v3" })?.entry.text, "gem-jp-vertical");
  assert.equal(cache.lookup({ ...shared, engine: "gemini", language: "Japanese", route: "normal", modelVersion: "gemini-ocr-v4" })?.entry.text, "gem-jp-v4");
  assert.equal(cache.lookup({ ...shared, engine: "windows", language: "en-US", route: "normal", modelVersion: "winrt-v1" }), null);
});

test("Stage 3 rereadWithGemini overwrite: replaces rejected reading on success and keeps old entry on failure", () => {
  const cache = ocrCacheMod.createPersistentOcrCache({ maxEntries: 20 });
  const crop = { sha256: "sha_reread_1", width: 500, height: 100 };

  // Initial Windows OCR misread stored
  cache.store({
    ...crop,
    engine: "windows",
    language: "ja",
    route: "normal",
    modelVersion: "winrt-v1",
    text: "きよう (誤読)",
  });
  assert.equal(cache.size(), 1);

  // Failed reread MUST NOT modify or delete existing cache entry
  const rejectedEmpty = cache.store(
    {
      ...crop,
      engine: "gemini",
      language: "Japanese",
      route: "normal",
      modelVersion: "gemini-ocr-v3",
      text: "   ",
    },
    { overwriteSameCrop: true }
  );
  assert.equal(rejectedEmpty, false);
  assert.equal(
    cache.lookup({ ...crop, engine: "windows", language: "ja", route: "normal", modelVersion: "winrt-v1" })?.entry.text,
    "きよう (誤読)"
  );

  // Successful reread with overwriteSameCrop: true replaces rejected entry
  assert.equal(
    cache.store(
      {
        ...crop,
        engine: "gemini",
        language: "Japanese",
        route: "normal",
        modelVersion: "gemini-ocr-v3",
        text: "きょう (正解)",
      },
      { overwriteSameCrop: true }
    ),
    true
  );
  assert.equal(cache.size(), 1);
  assert.equal(
    cache.lookup({ ...crop, engine: "windows", language: "ja", route: "normal", modelVersion: "winrt-v1" }),
    null
  );
  assert.equal(
    cache.lookup({ ...crop, engine: "gemini", language: "Japanese", route: "normal", modelVersion: "gemini-ocr-v3" })?.entry.text,
    "きょう (正解)"
  );
});

test("Stage 3 persistence safety: atomic write, no leftover tmp, corrupt JSON & v1 drop, max text length, no image bytes stored", () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "kotoba-ocrcache-persist-"));
  const cacheFile = path.join(tmpDir, "ocr-cache.json");

  try {
    // 1. Corrupt JSON -> silent empty cache without throwing
    fs.writeFileSync(cacheFile, "{broken-json", "utf-8");
    const cCorrupt = ocrCacheMod.createPersistentOcrCache({ filePath: cacheFile });
    assert.equal(cCorrupt.size(), 0);

    // 2. Legacy v1 schema -> silently dropped (no migration)
    fs.writeFileSync(
      cacheFile,
      JSON.stringify({
        version: 1,
        entries: [{ sha256: "old", dHash: "0000000000000000", width: 100, height: 50, text: "old", engine: "gemini", createdAt: Date.now(), lastHitAt: Date.now() }],
      }),
      "utf-8"
    );
    const cLegacy = ocrCacheMod.createPersistentOcrCache({ filePath: cacheFile });
    assert.equal(cLegacy.size(), 0);

    // 3. Rejects empty text and text exceeding max length (4000)
    const overMax = "あ".repeat(ocrCacheMod.OCR_CACHE_MAX_TEXT_LENGTH + 1);
    assert.equal(
      cLegacy.store({ sha256: "s1", width: 100, height: 50, text: "", engine: "gemini", language: "Japanese", route: "normal", modelVersion: "gemini-ocr-v3" }),
      false
    );
    assert.equal(
      cLegacy.store({ sha256: "s2", width: 100, height: 50, text: overMax, engine: "gemini", language: "Japanese", route: "normal", modelVersion: "gemini-ocr-v3" }),
      false
    );
    assert.equal(cLegacy.size(), 0);

    // 4. Valid store writes atomically with no leftover .tmp files and zero image bytes
    assert.equal(
      cLegacy.store({
        sha256: "s3",
        width: 200,
        height: 80,
        text: "保存テスト",
        engine: "gemini",
        language: "Japanese",
        route: "normal",
        modelVersion: "gemini-ocr-v3",
      }),
      true
    );
    const filesInDir = fs.readdirSync(tmpDir);
    assert.deepEqual(filesInDir, ["ocr-cache.json"]);
    const persistedRaw = fs.readFileSync(cacheFile, "utf-8");
    const parsed = JSON.parse(persistedRaw);
    assert.equal(parsed.version, 2);
    assert.equal(parsed.entries.length, 1);
    assert.equal("buffer" in parsed.entries[0], false);
    assert.equal("base64" in parsed.entries[0], false);
    assert.equal("pixels" in parsed.entries[0], false);

    // 5. clear() removes file from disk
    assert.equal(cLegacy.clear(), true);
    assert.equal(cLegacy.size(), 0);
    assert.equal(fs.existsSync(cacheFile), false);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test("Stage 3 channel order & parity: asymmetric Red vs Blue proves BGRA/RGBA luminance correctness and electron <-> lib parity", () => {
  // Asymmetric Red (R=255,G=0,B=0 -> Y=76.245) on left half vs Blue (R=0,G=0,B=255 -> Y=29.07) on right half.
  // Swapping R and B reverses the left>right comparison, proving channel order is genuinely respected.
  const redBlueColor = (x) => (x < 4 ? [255, 0, 0] : [0, 0, 255]);
  const gridRgba = makeRgbaOrBgraImage(9, 8, "rgba", redBlueColor);
  const gridBgra = makeRgbaOrBgraImage(9, 8, "bgra", redBlueColor);

  const elRgba = imageHash.computeDHashFromPixels(gridRgba, "rgba");
  const elBgra = imageHash.computeDHashFromPixels(gridBgra, "bgra");
  const brRgba = browserImageHash.computeDHashFromPixels(gridRgba, "rgba");
  const brBgra = browserImageHash.computeDHashFromPixels(gridBgra, "bgra");

  assert.equal(elRgba.dHash, elBgra.dHash);
  assert.equal(elRgba.dHash, brRgba.dHash);
  assert.equal(elBgra.dHash, brBgra.dHash);
  assert.ok(Math.abs(elRgba.luminanceVariance - elBgra.luminanceVariance) < 1e-9);
  assert.ok(Math.abs(elRgba.luminanceVariance - brRgba.luminanceVariance) < 1e-9);

  // Passing BGRA bytes mislabeled as RGBA MUST produce a different hash!
  const wrongFormat = imageHash.computeDHashFromPixels(gridBgra, "rgba");
  assert.notEqual(wrongFormat.dHash, elBgra.dHash);

  // Parity on detectBlankFromPixels with asymmetric red strokes on blue background (ΔY ≈ 47)
  const blankColor = (x, y) => (x >= 10 && x <= 30 && y >= 10 && y <= 20 && x % 2 === 0 ? [255, 0, 0] : [0, 0, 255]);
  const imgRgba = makeRgbaOrBgraImage(60, 30, "rgba", blankColor);
  const imgBgra = makeRgbaOrBgraImage(60, 30, "bgra", blankColor);

  const elBlankRgba = imageHash.detectBlankFromPixels(imgRgba, "rgba", 60, 30);
  const elBlankBgra = imageHash.detectBlankFromPixels(imgBgra, "bgra", 60, 30);
  const brBlankRgba = browserImageHash.detectBlankFromPixels(imgRgba, "rgba", 60, 30);
  const brBlankBgra = browserImageHash.detectBlankFromPixels(imgBgra, "bgra", 60, 30);

  assert.deepEqual({ ...elBlankRgba }, { ...elBlankBgra });
  assert.deepEqual({ ...elBlankRgba }, { ...brBlankRgba });
  assert.deepEqual({ ...elBlankBgra }, { ...brBlankBgra });
  assert.equal(elBlankBgra.isLikelyBlank, false);
  // Blue background median luminance should be round(0.114 * 255) = 29 (NOT 76!)
  assert.equal(elBlankBgra.medianLuminance, 29);
  // Misinterpreting BGRA blue background as RGBA would falsely report Red luminance (76)!
  const mislabeledBlank = imageHash.detectBlankFromPixels(imgBgra, "rgba", 60, 30);
  assert.equal(mislabeledBlank.medianLuminance, 76);
});

test("Stage 4 clearOcrCache isolation: deletes only ocr-cache.json and leaves sibling userData files intact", () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "kotoba-ocrcache-clear-"));
  const cacheFile = path.join(tmpDir, "ocr-cache.json");
  const siblingSettings = path.join(tmpDir, "settings.json");

  try {
    fs.writeFileSync(siblingSettings, JSON.stringify({ defaultLanguage: "Japanese" }), "utf-8");
    const cache = ocrCacheMod.createPersistentOcrCache({ filePath: cacheFile });
    cache.store({
      sha256: "sha_clear_test",
      width: 300,
      height: 80,
      text: "テスト",
      engine: "gemini",
      language: "Japanese",
      route: "normal",
      modelVersion: "gemini-ocr-v3",
    });
    assert.equal(fs.existsSync(cacheFile), true);
    assert.equal(cache.clear(), true);
    assert.equal(cache.size(), 0);
    assert.equal(fs.existsSync(cacheFile), false);
    assert.equal(fs.existsSync(siblingSettings), true);
    assert.equal(JSON.parse(fs.readFileSync(siblingSettings, "utf-8")).defaultLanguage, "Japanese");
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test("Stage 6 E2E OcrJobManager + PersistentOcrCache: cache hit, failed reread preserves old entry, successful reread overwrites", async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "kotoba-ocr-e2e-"));
  const cacheFile = path.join(tmpDir, "ocr-cache.json");
  let mode = "initial";
  const snapshots = [];

  try {
    const diskCache = ocrCacheMod.createPersistentOcrCache({ filePath: cacheFile });
    const mgr = ocrJobMod.createOcrJobManager({
      dispatch: async (crop, _signal, options) => {
        if (!options?.bypassCache) {
          const hit = diskCache.lookup({
            sha256: crop.sha256,
            width: crop.width,
            height: crop.height,
            engine: "windows",
            language: "ja",
            route: "normal",
            modelVersion: "winrt-v1",
          });
          if (hit) {
            return {
              text: hit.entry.text,
              httpStatus: 200,
              engine: hit.entry.engine,
              fromCache: true,
              cacheMatchType: hit.matchType,
            };
          }
        }

        if (mode === "fail-reread") {
          throw new Error("Simulated offline Gemini error");
        }

        if (options?.forceEngine === "gemini") {
          const freshText = "きょうは学校に行きます。";
          diskCache.store(
            {
              sha256: crop.sha256,
              width: crop.width,
              height: crop.height,
              text: freshText,
              engine: "gemini",
              language: "Japanese",
              route: "normal",
              modelVersion: "gemini-ocr-v3",
            },
            { overwriteSameCrop: true }
          );
          return { text: freshText, httpStatus: 200, engine: "gemini" };
        }

        const winText = "きようは学校に行きます。";
        diskCache.store({
          sha256: crop.sha256,
          width: crop.width,
          height: crop.height,
          text: winText,
          engine: "windows",
          language: "ja",
          route: "normal",
          modelVersion: "winrt-v1",
        });
        return { text: winText, httpStatus: 200, engine: "windows" };
      },
      onUpdate: (snap) => snapshots.push(snap),
    });

    const crop = {
      buffer: Buffer.from("same-crop-bytes"),
      mimeType: "image/png",
      filename: "crop.png",
      width: 600,
      height: 120,
      capturedAt: Date.now(),
      sha256: "sha_e2e_reread",
    };

    // 1. First capture misses cache and stores Windows result
    mgr.startJob(crop, "windows");
    await new Promise((r) => setTimeout(r, 25));
    assert.equal(snapshots.at(-1)?.status, "done");
    assert.equal(snapshots.at(-1)?.fromCache, undefined);
    assert.equal(snapshots.at(-1)?.result, "きようは学校に行きます。");

    // 2. Second identical capture hits exact cache (0 token)
    mgr.startJob(crop, "windows");
    await new Promise((r) => setTimeout(r, 25));
    assert.equal(snapshots.at(-1)?.status, "done");
    assert.equal(snapshots.at(-1)?.fromCache, true);
    assert.equal(snapshots.at(-1)?.cacheMatchType, "exact");

    // 3. Failed rereadWithGemini MUST keep old disk entry intact
    mode = "fail-reread";
    mgr.rereadWithGemini();
    await new Promise((r) => setTimeout(r, 25));
    assert.equal(snapshots.at(-1)?.status, "error");
    assert.equal(
      diskCache.lookup({
        sha256: crop.sha256,
        width: crop.width,
        height: crop.height,
        engine: "windows",
        language: "ja",
        route: "normal",
        modelVersion: "winrt-v1",
      })?.entry.text,
      "きようは学校に行きます。"
    );

    // 4. Successful rereadWithGemini bypasses cache, returns fresh result (no cache badge), and overwrites disk entry
    mode = "ok-reread";
    mgr.rereadWithGemini();
    await new Promise((r) => setTimeout(r, 25));
    assert.equal(snapshots.at(-1)?.status, "done");
    assert.equal(snapshots.at(-1)?.fromCache, undefined);
    assert.equal(snapshots.at(-1)?.result, "きょうは学校に行きます。");

    const reloaded = ocrCacheMod.createPersistentOcrCache({ filePath: cacheFile });
    assert.equal(reloaded.size(), 1);
    assert.equal(
      reloaded.lookup({
        sha256: crop.sha256,
        width: crop.width,
        height: crop.height,
        engine: "gemini",
        language: "Japanese",
        route: "normal",
        modelVersion: "gemini-ocr-v3",
      })?.entry.text,
      "きょうは学校に行きます。"
    );
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test("Stage 6 PersistentOcrCache LRU 200 cap & rapid atomic writes: evicts oldest 50 of 250 with zero tmp files", () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "kotoba-ocr-lru200-"));
  const cacheFile = path.join(tmpDir, "ocr-cache.json");
  let clock = 1_700_000_000_000;

  try {
    const cache = ocrCacheMod.createPersistentOcrCache({
      filePath: cacheFile,
      maxEntries: 200,
      now: () => ++clock,
    });
    for (let i = 0; i < 250; i++) {
      cache.store({
        sha256: `sha_lru_${i}`,
        width: 400,
        height: 100,
        text: `文${i}`,
        engine: "gemini",
        language: "Japanese",
        route: "normal",
        modelVersion: "gemini-ocr-v3",
      });
    }
    assert.equal(cache.size(), 200);
    assert.equal(
      cache.lookup({
        sha256: "sha_lru_0",
        width: 400,
        height: 100,
        engine: "gemini",
        language: "Japanese",
        route: "normal",
        modelVersion: "gemini-ocr-v3",
      }),
      null
    );
    assert.equal(
      cache.lookup({
        sha256: "sha_lru_249",
        width: 400,
        height: 100,
        engine: "gemini",
        language: "Japanese",
        route: "normal",
        modelVersion: "gemini-ocr-v3",
      })?.entry.text,
      "文249"
    );
    assert.deepEqual(fs.readdirSync(tmpDir), ["ocr-cache.json"]);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});
