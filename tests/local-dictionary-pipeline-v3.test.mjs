import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import vm from "node:vm";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";

import {
  BLENDED_PRIORITY_CAPS,
  collisionReason,
  compareBlendedScores,
  compareCollisionCandidates,
  computeBlendedRankScore,
  resolveSensePrimaryPosV16,
} from "../scripts/pipeline/prep-jmdict-v16.mjs";
import {
  QuotaExhaustedError,
  buildOpaqueBatchPayload,
  compareMeaningSets,
  normalizeMeaningForSet,
  processBatchV3,
  summarizeSetComparison,
  validateSingleEntryV3,
} from "../scripts/pipeline/pilot-v3.mjs";
import { REQUIRED_ENDING_BY_KOTOBA_POS } from "../scripts/pipeline/shared.mjs";
import {
  collectFailuresFromCache,
  getPacificDay,
  mergeRetriedResultsIntoCache,
  resolveThinkingOption,
} from "../scripts/pipeline/translate-core.mjs";

const require = createRequire(import.meta.url);
const ts = require("typescript");

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT_DIR = path.resolve(__dirname, "..");

function createMockIndexedDB(options = {}) {
  const databases = new Map();
  let getAllDelayHook = options.getAllDelayHook ?? null;

  function makeReq() {
    return {
      result: undefined,
      error: null,
      onsuccess: null,
      onerror: null,
      onupgradeneeded: null,
      onblocked: null,
    };
  }
  function fireSuccess(req, result) {
    req.result = result;
    queueMicrotask(() => {
      if (typeof req.onsuccess === "function") req.onsuccess({ target: req });
    });
  }

  class MockObjectStore {
    constructor(def) {
      this.def = def;
      this.indexNames = { contains: (n) => def.indexes.has(n) };
    }
    createIndex(name, keyPath, opts = {}) {
      this.def.indexes.set(name, { name, keyPath, unique: Boolean(opts.unique) });
      return this.index(name);
    }
    put(value) {
      const req = makeReq();
      const key = value?.[this.def.keyPath];
      this.def.records.set(key, structuredClone(value));
      fireSuccess(req, key);
      return req;
    }
    get(key) {
      const req = makeReq();
      const found = this.def.records.has(key) ? structuredClone(this.def.records.get(key)) : undefined;
      fireSuccess(req, found);
      return req;
    }
    getAll(query) {
      const req = makeReq();
      const all = Array.from(this.def.records.values()).map((r) => structuredClone(r));
      const out = query === undefined ? all : all.filter((r) => r?.[this.def.keyPath] === query);
      if (getAllDelayHook && this.def.name === "packs") {
        getAllDelayHook(() => fireSuccess(req, out));
      } else {
        fireSuccess(req, out);
      }
      return req;
    }
    delete(key) {
      const req = makeReq();
      this.def.records.delete(key);
      fireSuccess(req, undefined);
      return req;
    }
    index(name) {
      const idxDef = this.def.indexes.get(name);
      const records = this.def.records;
      return {
        getAll(query) {
          const req = makeReq();
          const out = [];
          for (const rec of records.values()) {
            const k = rec?.[idxDef.keyPath];
            if (query === undefined || k === query) out.push(structuredClone(rec));
          }
          fireSuccess(req, out);
          return req;
        },
        openCursor(query) {
          const req = makeReq();
          const entries = [];
          for (const [pk, rec] of records.entries()) {
            const k = rec?.[idxDef.keyPath];
            if (query === undefined || k === query) entries.push([pk, rec]);
          }
          let i = 0;
          const emitNext = () => {
            if (i >= entries.length) {
              fireSuccess(req, null);
              return;
            }
            const [pk, rec] = entries[i++];
            fireSuccess(req, {
              value: structuredClone(rec),
              delete() {
                records.delete(pk);
              },
              continue() {
                emitNext();
              },
            });
          };
          emitNext();
          return req;
        },
      };
    }
  }

  class MockTransaction {
    constructor(dbDef) {
      this.dbDef = dbDef;
      this.oncomplete = null;
      this.onerror = null;
      this.onabort = null;
      queueMicrotask(() => {
        queueMicrotask(() => {
          if (typeof this.oncomplete === "function") this.oncomplete({ target: this });
        });
      });
    }
    objectStore(name) {
      return new MockObjectStore(this.dbDef.stores.get(name));
    }
  }

  class MockDatabase {
    constructor(def) {
      this.def = def;
      this.version = def.version;
      this.onversionchange = null;
      this.objectStoreNames = { contains: (n) => def.stores.has(n) };
    }
    createObjectStore(name, opts) {
      const storeDef = { name, keyPath: opts.keyPath, records: new Map(), indexes: new Map() };
      this.def.stores.set(name, storeDef);
      return new MockObjectStore(storeDef);
    }
    transaction() {
      return new MockTransaction(this.def);
    }
    close() {}
  }

  return {
    setGetAllDelayHook(fn) {
      getAllDelayHook = fn;
    },
    open(name, version = 1) {
      const req = makeReq();
      queueMicrotask(() => {
        let def = databases.get(name);
        const needsUpgrade = !def || version > def.version;
        if (!def) {
          def = { name, version, stores: new Map() };
          databases.set(name, def);
        } else if (version > def.version) {
          def.version = version;
        }
        req.result = new MockDatabase(def);
        if (needsUpgrade && typeof req.onupgradeneeded === "function") {
          req.onupgradeneeded({ target: req });
        }
        if (typeof req.onsuccess === "function") {
          req.onsuccess({ target: req });
        }
      });
      return req;
    },
  };
}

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
      setTimeout,
      clearTimeout,
      queueMicrotask,
      process,
      Buffer,
      ...extraGlobals,
    };
    vm.runInNewContext(transpiled.outputText, sandbox);
    return mod.exports;
  }

  return compileAndRun(fullPath);
}

function makeBrowserEnv(mockIdb, storageMap = new Map(), fetchImpl) {
  const mockLocalStorage = {
    getItem: (k) => (storageMap.has(k) ? storageMap.get(k) : null),
    setItem: (k, v) => storageMap.set(k, String(v)),
    removeItem: (k) => storageMap.delete(k),
  };
  const mockWindow = {
    indexedDB: mockIdb,
    localStorage: mockLocalStorage,
    addEventListener() {},
    removeEventListener() {},
    setTimeout,
    clearTimeout,
  };
  return {
    window: mockWindow,
    localStorage: mockLocalStorage,
    document: { visibilityState: "visible", addEventListener() {} },
    fetch: fetchImpl ?? (async () => ({ ok: false, status: 404 })),
  };
}

// ─── 1. POS & Verb Classification Tests (Phase 1.6 rules) ────────────────────

test("Pipeline POS: inflecting verb tags beat exp, aux, suffix, and adnominal on same sense", () => {
  assert.equal(resolveSensePrimaryPosV16(["exp", "v5k-s"], false).kotobaPos, "v5k");
  assert.equal(resolveSensePrimaryPosV16(["exp", "vk"], false).kotobaPos, "vk");
  assert.equal(resolveSensePrimaryPosV16(["exp", "v1"], false).kotobaPos, "v1");
  assert.equal(resolveSensePrimaryPosV16(["exp", "vs-i"], true).kotobaPos, "vs");
  assert.equal(resolveSensePrimaryPosV16(["aux-v", "v5k"], false).kotobaPos, "v5k");
  assert.equal(resolveSensePrimaryPosV16(["suf", "v1"], false).kotobaPos, "v1");
  assert.equal(resolveSensePrimaryPosV16(["suf", "v5k"], false).kotobaPos, "v5k");
  assert.equal(resolveSensePrimaryPosV16(["suf", "v5r"], false).kotobaPos, "v5r");
  assert.equal(resolveSensePrimaryPosV16(["exp", "adj-f", "v5r"], false).kotobaPos, "v5r");
});

test("Pipeline POS: base nouns, adjectives, new v16 POS tags, and unmapped tags behave strictly", () => {
  // Base noun beats plain vs and keeps natural order before adj-na
  assert.equal(resolveSensePrimaryPosV16(["n", "vs", "vt"], false).kotobaPos, "noun");
  assert.equal(resolveSensePrimaryPosV16(["n", "adj-na"], false).kotobaPos, "noun");
  assert.equal(resolveSensePrimaryPosV16(["adj-na", "n"], false).kotobaPos, "adj-na");

  // New v16 non-inflecting tags
  assert.equal(resolveSensePrimaryPosV16(["prt"], false).kotobaPos, "particle");
  assert.equal(resolveSensePrimaryPosV16(["adj-pn"], false).kotobaPos, "adnominal");
  assert.equal(resolveSensePrimaryPosV16(["adj-f"], false).kotobaPos, "adnominal");
  assert.equal(resolveSensePrimaryPosV16(["pref"], false).kotobaPos, "prefix");
  assert.equal(resolveSensePrimaryPosV16(["suf"], false).kotobaPos, "suffix");
  assert.equal(resolveSensePrimaryPosV16(["aux"], false).kotobaPos, "aux");
  assert.equal(resolveSensePrimaryPosV16(["aux-v"], false).kotobaPos, "aux");
  assert.equal(resolveSensePrimaryPosV16(["aux-adj"], false).kotobaPos, "aux");
  assert.equal(resolveSensePrimaryPosV16(["cop"], false).kotobaPos, "aux");

  // Unmapped / archaic / modifier-only tags stay unmapped (never guessed)
  const vz = resolveSensePrimaryPosV16(["vz", "vt"], false);
  assert.equal(vz.kotobaPos, null);
  assert.deepEqual(vz.skippedTags, ["vz"]);

  const adjKu = resolveSensePrimaryPosV16(["adj-ku"], false);
  assert.equal(adjKu.kotobaPos, null);

  const vtOnly = resolveSensePrimaryPosV16(["vt", "vi"], false);
  assert.equal(vtOnly.kotobaPos, null);
  assert.equal(vtOnly.onlyModifiers, true);
});

// ─── 2. Blended Frequency Ranking & Collision Policy Tests ───────────────────

test("Pipeline Ranking: separate spec1/ichi1/gai1 caps and deterministic ordering", () => {
  assert.deepEqual(BLENDED_PRIORITY_CAPS, { spec1: 2, ichi1: 4, gai1: 12 });

  const nf03 = computeBlendedRankScore(["news1", "nf03"], 1200000);
  const ichiNf25 = computeBlendedRankScore(["ichi1", "news2", "nf25"], 1358280);
  const specNoNf = computeBlendedRankScore(["spec1"], 1000420);
  const gaiNoNf = computeBlendedRankScore(["gai1"], 1089620);
  const newsOnlyNf20 = computeBlendedRankScore(["news1", "nf20"], 1500000);
  const tier2NoNf = computeBlendedRankScore(["news2"], 1500010);
  const unranked = computeBlendedRankScore([], 1500020);

  assert.equal(nf03.effectiveBand, 3);
  assert.equal(ichiNf25.effectiveBand, 4);
  assert.equal(specNoNf.effectiveBand, 2);
  assert.equal(gaiNoNf.effectiveBand, 12);
  assert.equal(newsOnlyNf20.effectiveBand, 20);
  assert.equal(tier2NoNf.effectiveBand, 99);
  assert.equal(unranked.effectiveBand, 100);

  const ordered = [unranked, tier2NoNf, newsOnlyNf20, gaiNoNf, specNoNf, ichiNf25, nf03].sort(
    compareBlendedScores
  );
  assert.deepEqual(
    ordered.map((x) => x.numericId),
    [1000420, 1200000, 1358280, 1089620, 1500000, 1500010, 1500020]
  );
});

test("Pipeline Collisions: explicit beats derived vs; primary kana headword beats secondary uk copy", () => {
  // 損する explicit (1610150) beats derived 損+する (1406660) even when derived has lower effectiveBand
  const explicitSon = {
    _isDerivedSuru: false,
    _isSecondaryUkKanaCopy: false,
    _rankScore: computeBlendedRankScore(["ichi1"], 1610150),
  };
  const derivedSon = {
    _isDerivedSuru: true,
    _isSecondaryUkKanaCopy: false,
    _rankScore: computeBlendedRankScore(["news1", "nf05"], 1406660),
  };
  assert.ok(compareCollisionCandidates(explicitSon, derivedSon) < 0);
  assert.equal(collisionReason(explicitSon, derivedSon), "explicit-entry-beats-derived-vs");

  // いる primary kana-only (1577980) beats secondary uk copy of 要る (1546640)
  const primaryIru = {
    _isDerivedSuru: false,
    _isSecondaryUkKanaCopy: false,
    _rankScore: computeBlendedRankScore(["ichi1"], 1577980),
  };
  const ukCopyIru = {
    _isDerivedSuru: false,
    _isSecondaryUkKanaCopy: true,
    _rankScore: computeBlendedRankScore(["ichi1"], 1546640),
  };
  assert.ok(compareCollisionCandidates(primaryIru, ukCopyIru) < 0);
  assert.equal(collisionReason(primaryIru, ukCopyIru), "primary-headword-beats-secondary-uk-kana-copy");
});

// ─── 3. V3 Filtering, Opaque IDs, Set Overlap & Mocked 429 Quota Tests ───────

test("V3 Filter: validates clean Thai glosses and rejects script leaks, numbered prefixes, list separators, and bad counts", () => {
  const sampleEntry = {
    id: "1338180:出す:だす",
    term: "出す",
    reading: "だす",
    englishGloss: ["to take out", "to send", "summer"],
  };

  // Valid Thai glosses with allowed punctuation and digits
  const okRes = validateSingleEntryV3(
    { meanings: ["เอาออก", "ส่ง (จดหมาย)", "ยื่น 100 เปอร์เซ็นต์"] },
    sampleEntry
  );
  assert.equal(okRes.ok, true);
  assert.deepEqual(okRes.meanings, ["เอาออก", "ส่ง (จดหมาย)", "ยื่น 100 เปอร์เซ็นต์"]);

  // Reject numbered prefixes (C.1 — exact bug caught on Model A in Phase 1.5!)
  const numbered1 = validateSingleEntryV3(
    { meanings: ["1. เอาออก, ส่ง (จดหมาย)", "2. แสดง"] },
    sampleEntry
  );
  assert.equal(numbered1.ok, false);
  assert.ok(numbered1.reasons.includes("NUMBERED_PREFIX"));

  const numbered2 = validateSingleEntryV3({ meanings: ["1) เอาออก"] }, sampleEntry);
  assert.equal(numbered2.ok, false);
  assert.ok(numbered2.reasons.includes("NUMBERED_PREFIX"));

  // Reject sentence-like list separators "; " and " / " (C.1)
  const slashSep = validateSingleEntryV3({ meanings: ["เอาออก / ส่ง"] }, sampleEntry);
  assert.equal(slashSep.ok, false);
  assert.ok(slashSep.reasons.includes("LIST_SEPARATOR_IN_MEANING"));

  const semiSep = validateSingleEntryV3({ meanings: ["เอาออก; ส่ง"] }, sampleEntry);
  assert.equal(semiSep.ok, false);
  assert.ok(semiSep.reasons.includes("LIST_SEPARATOR_IN_MEANING"));

  // Reject script leaks across Latin, Cyrillic, Han, Kana, Hangul
  for (const [badText, expectedScript] of [
    ["ฤดูร้อน summer", "LATIN"],
    ["Оะ ตกใจ", "CYRILLIC"],
    ["กิน 食べる", "HAN"],
    ["ทดสอบ テスト", "KANA"],
    ["สวัสดี 안녕", "HANGUL"],
  ]) {
    const res = validateSingleEntryV3({ meanings: [badText] }, sampleEntry);
    assert.equal(res.ok, false, `Expected rejection for "${badText}"`);
    assert.equal(res.hasScriptLeak, true);
    assert.ok(res.reasons.some((r) => r.includes(expectedScript)));
  }

  // Reject duplicates, empty, >3 meanings, >100 chars, identical to English gloss
  assert.equal(validateSingleEntryV3({ meanings: [] }, sampleEntry).ok, false);
  assert.equal(validateSingleEntryV3({ meanings: ["ก", "ข", "ค", "ง"] }, sampleEntry).ok, false);
  assert.equal(validateSingleEntryV3({ meanings: ["เอาออก", "เอาออก"] }, sampleEntry).ok, false);
  assert.equal(validateSingleEntryV3({ meanings: ["summer"] }, sampleEntry).ok, false);
  assert.equal(validateSingleEntryV3({ meanings: ["ก".repeat(101)] }, sampleEntry).ok, false);
});

test("V3 Opaque Payload & Set Overlap: opaque IDs hide terms/JMdict IDs; SAME/PARTIAL/DIFFERENT preserves Thai marks", () => {
  const entries = [
    { id: "1358280:食べる:たべる", term: "食べる", reading: "たべる", posTag: "v1", partOfSpeech: "คำกริยา (Ichidan)", englishGloss: ["to eat"] },
    { id: "1259290:見る:みる", term: "見る", reading: "みる", posTag: "v1", partOfSpeech: "คำกริยา (Ichidan)", englishGloss: ["to see"] },
  ];
  const { opaqueToEntry, userText } = buildOpaqueBatchPayload(entries, false);
  assert.equal(opaqueToEntry.get("01").id, "1358280:食べる:たべる");
  assert.equal(opaqueToEntry.get("02").id, "1259290:見る:みる");
  assert.equal(userText.includes("1358280:食べる:たべる"), false);
  assert.equal(userText.includes('"id":"01"'), true);

  // Normalization preserves Thai vowels & tone marks while stripping punctuation
  assert.equal(normalizeMeaningForSet("  เอาออก (จดหมาย)! "), "เอาออก จดหมาย");
  assert.equal(normalizeMeaningForSet("ว่ายน้ำ"), "ว่ายน้ำ");

  assert.equal(compareMeaningSets(["กิน", "รับประทาน"], ["รับประทาน", "กิน"]), "SAME");
  assert.equal(compareMeaningSets(["กิน", "ทาน"], ["กิน", "รับประทาน"]), "PARTIAL");
  assert.equal(compareMeaningSets(["สวย"], ["งดงาม"]), "DIFFERENT");

  const summary = summarizeSetComparison(
    [
      { bucket: "control", a: ["กิน"], b: ["กิน"] },
      { bucket: "control", a: ["กิน", "ทาน"], b: ["กิน"] },
      { bucket: "top-500", a: ["สวย"], b: ["งดงาม"] },
    ],
    (r) => r.a,
    (r) => r.b
  );
  assert.deepEqual(summary.all, { SAME: 1, PARTIAL: 1, DIFFERENT: 1, total: 3, missing: 0 });
  assert.deepEqual(summary.control, { SAME: 1, PARTIAL: 1, DIFFERENT: 0, total: 2, missing: 0 });
});

test("V3 Pipeline Mocked Fetch: partial retry re-requests ONLY failing IDs; HTTP 429 stops cleanly with 0 retries", async () => {
  const originalFetch = globalThis.fetch;
  const batch = [
    { id: "1:猫:ねこ", term: "猫", reading: "ねこ", posTag: "noun", partOfSpeech: "คำนาม", englishGloss: ["cat"] },
    { id: "2:犬:いぬ", term: "犬", reading: "いぬ", posTag: "noun", partOfSpeech: "คำนาม", englishGloss: ["dog"] },
    { id: "3:夏:なつ", term: "夏", reading: "なつ", posTag: "noun", partOfSpeech: "คำนาม", englishGloss: ["summer"] },
  ];

  // Part 1: Partial retry keeps 2 valid entries and re-requests ONLY the 1 script-leak entry
  const callPayloads = [];
  let callNum = 0;
  globalThis.fetch = async (_url, init) => {
    callNum += 1;
    const body = JSON.parse(init.body);
    callPayloads.push(body.contents[0].parts[0].text);
    const respArray =
      callNum === 1
        ? [
            { id: "01", meanings: ["แมว"] },
            { id: "02", meanings: ["สุนัข"] },
            { id: "03", meanings: ["ฤดูร้อน summer"] }, // Script leak!
          ]
        : [{ id: "01", meanings: ["ฤดูร้อน", "หน้าร้อน"] }];
    return {
      ok: true,
      status: 200,
      headers: new Map([["x-gemini-service-tier", "standard"]]),
      async json() {
        return {
          candidates: [{ content: { parts: [{ text: JSON.stringify(respArray) }] } }],
          usageMetadata: { promptTokenCount: 100, candidatesTokenCount: 30, totalTokenCount: 130 },
        };
      },
    };
  };

  try {
    const res = await processBatchV3({
      apiKey: "mock-key-never-sent",
      model: "gemini-mock",
      thinkingConfig: { thinkingBudget: 0 },
      batch,
      batchIndex: 0,
      totalBatches: 1,
      tag: "test",
    });
    assert.equal(callNum, 2);
    assert.equal(res.retryCalls, 1);
    assert.equal(res.totalRejectedEntryEvents, 1);
    assert.equal(res.totalScriptLeakEvents, 1);
    assert.equal(Object.keys(res.failedById).length, 0);
    assert.deepEqual(res.acceptedById["3:夏:なつ"].meanings, ["ฤดูร้อน", "หน้าร้อน"]);
    // Retry payload contained ONLY 1 entry ("夏"), NOT "猫" or "犬"
    assert.equal(callPayloads[1].includes("夏"), true);
    assert.equal(callPayloads[1].includes("猫"), false);
    assert.equal(callPayloads[1].includes("犬"), false);

    // Part 2: HTTP 429 daily quota immediately throws QuotaExhaustedError after 1 call (0 wasted retries)
    let quotaCalls = 0;
    globalThis.fetch = async () => {
      quotaCalls += 1;
      return {
        ok: false,
        status: 429,
        headers: new Map([["x-gemini-service-tier", "standard"]]),
        async text() {
          return JSON.stringify({
            error: {
              code: 429,
              message:
                "Quota exceeded for metric: generativelanguage.googleapis.com/generate_content_free_tier_requests, limit: 20, model: gemini-3.8-flash, description: Generate content requests per day limit exceeded on Free Tier",
            },
          });
        },
      };
    };

    await assert.rejects(
      () =>
        processBatchV3({
          apiKey: "mock-key-never-sent",
          model: "gemini-3.8-flash",
          thinkingConfig: { thinkingBudget: 0 },
          batch,
          batchIndex: 0,
          totalBatches: 1,
          tag: "quota-test",
        }),
      (err) => err instanceof QuotaExhaustedError && err.status === 429
    );
    assert.equal(quotaCalls, 1, "Must NEVER retry on HTTP 429 quota exhaustion");
  } finally {
    globalThis.fetch = originalFetch;
  }
});

// ─── 4. App Runtime Gemini Quota 429 Classification & Offline Independence ───

test("App Quota Handling: classifyGeminiError classifies verbatim gemini-3.8-flash 20-RPD 429 as non-retryable QUOTA_EXHAUSTED_DAILY", () => {
  const geminiMod = loadTsModule("lib/gemini.ts");
  const real429Err = Object.assign(
    new Error(
      "You exceeded your current quota, please check your plan and billing details.\n* Quota exceeded for metric: generativelanguage.googleapis.com/generate_content_free_tier_requests, limit: 20, model: gemini-3.8-flash, description: Generate content requests per day limit exceeded on Free Tier"
    ),
    { status: 429 }
  );

  const classified = geminiMod.classifyGeminiError(real429Err);
  assert.equal(classified.category, "QUOTA_EXHAUSTED_DAILY");
  assert.equal(classified.retryable, false);
  assert.equal(classified.httpStatus, 429);
  assert.equal(classified.code, "QUOTA_EXHAUSTED");
  assert.ok(/[\u0E00-\u0E7F]/.test(classified.userMessage), "Expected Thai user-facing quota message");
});

// ─── 5. Katakana, Single-Char Particles, Race Guard & Restart Persistence ────

test("Dictionary DB & Lookup: katakana, single-char particles, adnominals, particle deinflection guard, race guard, and restart persistence", async () => {
  const mockIdb = createMockIndexedDB();
  const storageMap = new Map();

  const samplePack = {
    format: "kotoba-dictionary-pack",
    version: 1,
    pack: {
      packId: "kotoba-v16-integration-fixture",
      name: "Kotoba v16 Integration Fixture",
      version: "1.0.0",
      sourceLanguage: "Japanese",
      license: "CC BY-SA 4.0",
      attribution: "Test fixture",
      priority: 100,
    },
    entries: [
      { term: "テレビ", reading: "テレビ", partOfSpeech: "คำนาม", posTags: ["noun"], meanings: ["โทรทัศน์", "ทีวี"] },
      { term: "コーヒー", reading: "コーヒー", partOfSpeech: "คำนาม", posTags: ["noun"], meanings: ["กาแฟ"] },
      { term: "が", reading: "が", partOfSpeech: "คำช่วย", posTags: ["particle"], meanings: ["คำช่วยชี้ประธาน"] },
      { term: "は", reading: "は", partOfSpeech: "คำช่วย", posTags: ["particle"], meanings: ["คำช่วยชี้หัวเรื่อง"] },
      { term: "を", reading: "を", partOfSpeech: "คำช่วย", posTags: ["particle"], meanings: ["คำช่วยชี้กรรมตรง"] },
      { term: "に", reading: "に", partOfSpeech: "คำช่วย", posTags: ["particle"], meanings: ["ที่", "ไปยัง"] },
      { term: "の", reading: "の", partOfSpeech: "คำช่วย", posTags: ["particle"], meanings: ["ของ"] },
      { term: "この", reading: "この", partOfSpeech: "คำขยายนาม", posTags: ["adnominal"], meanings: ["นี้"] },
      { term: "その", reading: "その", partOfSpeech: "คำขยายนาม", posTags: ["adnominal"], meanings: ["นั้น"] },
      { term: "兼ねる", reading: "かねる", partOfSpeech: "คำกริยา (Ichidan)", posTags: ["v1"], meanings: ["ทำควบคู่กัน", "ไม่สามารถทำได้"] },
    ],
  };

  const env1 = makeBrowserEnv(mockIdb, storageMap);
  const dictDb1 = loadTsModule("lib/dictionary-db.ts", env1);
  const lookupMod = loadTsModule("lib/translation-lookup.ts", env1);

  const imported = await dictDb1.importDictionaryPack(samplePack, { replaceExisting: true });
  assert.equal(imported.ok, true);
  assert.equal(imported.entryCount, 10);

  // Katakana lookup resolves locally with 0 Gemini calls
  const tvHit = await lookupMod.resolveLocalTranslationLookupAsync({
    params: { text: "テレビ", sourceLanguage: "auto", targetLanguage: "Thai", task: "translation", context: [], model: "", promptVersion: "v1" },
    savedTexts: [],
    getCachedAsync: async () => null,
    lookupDictionaryAsync: dictDb1.lookupLocalDictionaryAsync,
  });
  assert.equal(tvHit?.source, "dictionary");
  assert.equal(tvHit?.data.translatedText, "โทรทัศน์ · ทีวี");

  // All 5 single-char particles & 2 adnominals hit via exact lookup
  for (const p of ["が", "は", "を", "に", "の"]) {
    const h = await dictDb1.lookupLocalDictionaryAsync({ text: p, sourceLanguage: "Japanese", task: "translation", context: [] });
    assert.equal(h?.meta.matchedTerm, p);
    assert.equal(h?.meta.matchType, "exact");
    assert.equal(h?.entry.posTags?.[0], "particle");
  }
  for (const a of ["この", "その"]) {
    const h = await dictDb1.lookupLocalDictionaryAsync({ text: a, sourceLanguage: "Japanese", task: "translation", context: [] });
    assert.equal(h?.meta.matchedTerm, a);
    assert.equal(h?.entry.posTags?.[0], "adnominal");
  }

  // Particle must NEVER be produced by a deinflection rule
  for (const bad of ["がった", "はない", "をした", "にない", "のだった", "はじゃない"]) {
    const h = await dictDb1.lookupLocalDictionaryAsync({ text: bad, sourceLanguage: "Japanese", task: "translation", context: [] });
    assert.equal(h, null, `Inflected probe "${bad}" must NOT match a particle`);
  }

  // Newly fixed verb 兼ねる (["suf","v1"] -> v1) deinflects cleanly!
  const kanetaHit = await dictDb1.lookupLocalDictionaryAsync({ text: "兼ねた", sourceLanguage: "Japanese", task: "translation", context: [] });
  assert.equal(kanetaHit?.meta.matchedTerm, "兼ねる");
  assert.equal(kanetaHit?.meta.matchType, "deinflected");

  // Concurrency race guard: stale in-flight readAllPackMetas must NOT poison cache after setDictionaryPackEnabled(false)
  let releaseStaleRead = null;
  mockIdb.setGetAllDelayHook((fire) => {
    releaseStaleRead = fire;
  });
  // Force a fresh uncached read by reloading module over same IDB
  const dictDbRace = loadTsModule("lib/dictionary-db.ts", makeBrowserEnv(mockIdb, storageMap));
  const slowLookupPromise = dictDbRace.lookupLocalDictionaryAsync({
    text: "テレビ",
    sourceLanguage: "Japanese",
    task: "translation",
    context: [],
  });
  await new Promise((r) => setTimeout(r, 10));
  assert.ok(typeof releaseStaleRead === "function", "Expected in-flight packs read hook");
  mockIdb.setGetAllDelayHook(null);
  // Disable pack while slowLookupPromise's readAllPackMetas is still pending
  await dictDbRace.setDictionaryPackEnabled("kotoba-v16-integration-fixture", false);
  // Now resolve the older stale read (which saw enabled: true)
  releaseStaleRead();
  await slowLookupPromise;
  // Next lookup MUST see enabled: false (NOT poisoned by the stale read!)
  const afterDisableHit = await dictDbRace.lookupLocalDictionaryAsync({
    text: "テレビ",
    sourceLanguage: "Japanese",
    task: "translation",
    context: [],
  });
  assert.equal(afterDisableHit, null, "Stale concurrent readAllPackMetas must NOT overwrite invalidated pack cache");

  // Re-enable, record telemetry, flush, then simulate full app restart (new VM instance over same IDB + storage)
  await dictDbRace.setDictionaryPackEnabled("kotoba-v16-integration-fixture", true);
  dictDbRace.recordDictionaryHit(0);
  await dictDbRace.flushDictionaryHitTelemetry();

  const dictDbRestarted = loadTsModule("lib/dictionary-db.ts", makeBrowserEnv(mockIdb, storageMap));
  const statsAfterRestart = await dictDbRestarted.getDictionaryStats();
  assert.equal(statsAfterRestart.available, true);
  assert.equal(statsAfterRestart.packCount, 1);
  assert.equal(statsAfterRestart.totalEntries, 10);
  assert.equal(statsAfterRestart.totalHits, 1);

  const hitAfterRestart = await dictDbRestarted.lookupLocalDictionaryAsync({
    text: "コーヒー",
    sourceLanguage: "Japanese",
    task: "translation",
    context: [],
  });
  assert.equal(hitAfterRestart?.meta.matchedTerm, "コーヒー");
});

// ─── 6. Shipped Starter Pack Data Integrity Regression Test ──────────────────

test("Shipped Starter Pack Integrity: 572 valid entries, 0 malformed readings/endings, passes strict validator", () => {
  const dictCore = loadTsModule("lib/dictionary-core.ts");
  const starterPath = path.join(ROOT_DIR, "public", "dictionaries", "kotoba-starter-v1.json");
  const raw = fs.readFileSync(starterPath, "utf-8");
  const parsed = dictCore.parseDictionaryPackFile(raw);

  assert.equal(parsed.ok, true);
  assert.equal(parsed.entries.length, 572);
  assert.equal(parsed.skippedCount, 0);
  assert.equal(parsed.duplicateCount, 0);
  assert.equal(parsed.errors.length, 0);

  for (const e of parsed.entries) {
    assert.ok(e.reading && /^[\u3040-\u309F\u30A0-\u30FF\u30FC]+$/.test(e.reading), `Invalid reading on ${e.term}`);
    assert.ok(Array.isArray(e.meanings) && e.meanings.length >= 1, `Empty meanings on ${e.term}`);
    const reqEndings = REQUIRED_ENDING_BY_KOTOBA_POS[e.posTags?.[0]];
    if (reqEndings) {
      assert.ok(
        reqEndings.some((end) => e.term.endsWith(end)) && reqEndings.some((end) => e.reading.endsWith(end)),
        `POS ending mismatch on ${e.term} (${e.reading}) [${e.posTags?.[0]}]`
      );
    }
  }
});

// ─── 7. Phase 2 Runner Hardening Tests (Zero Network) ────────────────────────

test("Phase 2 Runner: resolveThinkingOption omits thinkingConfig on unsupported models and enforces budget=0 on gemini-3.8-flash", () => {
  const flash38 = resolveThinkingOption("gemini-3.8-flash", undefined);
  assert.equal(flash38.thinkingBudget, 0);
  assert.deepEqual(flash38.thinkingConfig, { thinkingBudget: 0 });
  assert.equal(flash38.thinkingSlug, "budget0");

  const lite = resolveThinkingOption("gemini-flash-lite-latest", undefined);
  assert.equal(lite.thinkingBudget, null);
  assert.equal(lite.thinkingConfig, undefined);
  assert.equal(lite.thinkingSlug, "no-thinking");

  // Even if someone passes --thinking-budget=0 for an unsupported model, omit thinkingConfig safely
  const liteExplicitZero = resolveThinkingOption("gemini-flash-lite-latest", "0");
  assert.equal(liteExplicitZero.thinkingConfig, undefined);
});

test("Phase 2 Runner: collectFailuresFromCache & mergeRetriedResultsIntoCache heal failures across batches without discarding cache", () => {
  const k1 = "gemini-3.8-flash::pilot-v3::budget0::core-1::0::a..b";
  const k2 = "gemini-3.8-flash::pilot-v3::budget0::core-1::1::c..d";
  const cache = {
    [k1]: {
      acceptedById: { "1:猫:ねこ": { id: "1:猫:ねこ", meanings: ["แมว"] } },
      failedById: { "2:犬:いぬ": { id: "2:犬:いぬ", term: "犬", reading: "いぬ", reasons: ["SCRIPT_LEAK(LATIN)"] } },
    },
    [k2]: {
      acceptedById: { "3:鳥:とり": { id: "3:鳥:とり", meanings: ["นก"] } },
      failedById: { "4:魚:さかな": { id: "4:魚:さかな", term: "魚", reading: "さかな", reasons: ["NUMBERED_PREFIX"] } },
    },
  };

  const allFailures = collectFailuresFromCache(cache, [k1, k2]);
  assert.equal(allFailures.length, 2);
  assert.deepEqual(
    allFailures.map((f) => [f.id, f.cacheKey]),
    [
      ["2:犬:いぬ", k1],
      ["4:魚:さかな", k2],
    ]
  );

  const healed = mergeRetriedResultsIntoCache(cache, allFailures, {
    acceptedById: {
      "2:犬:いぬ": { id: "2:犬:いぬ", meanings: ["สุนัข"] },
    },
    failedById: {
      "4:魚:さかな": { id: "4:魚:さかな", term: "魚", reading: "さかな", reasons: ["NUMBERED_PREFIX"] },
    },
  });
  assert.equal(healed, 1);
  // Batch 1 & 2 existing accepted entries stay untouched; 2:犬 healed; 4:魚 still tracked in k2
  assert.deepEqual(cache[k1].acceptedById["1:猫:ねこ"].meanings, ["แมว"]);
  assert.deepEqual(cache[k1].acceptedById["2:犬:いぬ"].meanings, ["สุนัข"]);
  assert.equal(Object.keys(cache[k1].failedById).length, 0);
  assert.equal(collectFailuresFromCache(cache, [k1, k2]).length, 1);

  // Pacific day formatter sanity check (America/Los_Angeles lags ICT by 15 hours in winter)
  assert.equal(getPacificDay(new Date("2026-12-16T03:16:00Z")), "2026-12-15");
  assert.equal(getPacificDay(new Date("2026-12-16T08:01:00Z")), "2026-12-16");
});
