import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import vm from "node:vm";
import { createRequire } from "node:module";
import { buildStarterPackOutputs } from "../scripts/build-starter-dict.mjs";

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
      ...contextExtras,
    };
    vm.runInNewContext(transpiled.outputText, sandbox);
    return mod.exports;
  }

  return compileAndRun(fullPath);
}

const dictCore = loadTsModule("lib/dictionary-core.ts");
const jpDeinflect = loadTsModule("lib/jp-deinflect.ts");
const enLemmatize = loadTsModule("lib/en-lemmatize.ts");
const schemas = loadTsModule("lib/schemas.ts");

function makeEntry(overrides = {}) {
  const term = overrides.term ?? "食べる";
  const reading = overrides.reading === undefined ? "たべる" : overrides.reading;
  const packId = overrides.packId ?? "starter-v1";
  return {
    id: `${packId}:${term}:${reading ?? ""}`,
    packId,
    sourceLanguage: overrides.sourceLanguage ?? "Japanese",
    term,
    normalizedTerm: term,
    reading,
    normalizedReading: reading ?? "",
    partOfSpeech: overrides.partOfSpeech === undefined ? "คำกริยา (Ichidan)" : overrides.partOfSpeech,
    posTags: overrides.posTags,
    meanings: overrides.meanings ?? ["กิน", "รับประทาน"],
    englishGloss: overrides.englishGloss,
    jlptLevel: overrides.jlptLevel ?? "N5",
    frequencyRank: overrides.frequencyRank,
  };
}

test("isDictionaryEligibleInput enforces exact hard rules across 14+ accept/reject cases (Amendment A)", () => {
  // Accept cases
  assert.equal(dictCore.isDictionaryEligibleInput({ text: "食べる", sourceLanguage: "Japanese", context: [] }), true);
  assert.equal(dictCore.isDictionaryEligibleInput({ text: "食べなかった", sourceLanguage: "auto", context: [] }), true);
  assert.equal(dictCore.isDictionaryEligibleInput({ text: "たべる", sourceLanguage: "Japanese", context: [] }), true);
  assert.equal(dictCore.isDictionaryEligibleInput({ text: "図書館", sourceLanguage: "auto", context: [] }), true);
  assert.equal(dictCore.isDictionaryEligibleInput({ text: "run", sourceLanguage: "English", context: [] }), true);
  assert.equal(dictCore.isDictionaryEligibleInput({ text: "take care of", sourceLanguage: "English", context: [] }), true);
  assert.equal(dictCore.isDictionaryEligibleInput({ text: "don't", sourceLanguage: "auto", context: [] }), true);
  // Amendment A: unpunctuated <= 20 char JP strings (even containing ながら/ので) are NOT heuristic-rejected;
  // strict DB verification handles whether they match a real word.
  assert.equal(dictCore.isDictionaryEligibleInput({ text: "歩きながら話すことはない", sourceLanguage: "Japanese", context: [] }), true);

  // Reject cases
  assert.equal(dictCore.isDictionaryEligibleInput({ text: "今日はいい天気ですね。", sourceLanguage: "Japanese", context: [] }), false);
  assert.equal(dictCore.isDictionaryEligibleInput({ text: "I went to the store yesterday", sourceLanguage: "English", context: [] }), false);
  assert.equal(dictCore.isDictionaryEligibleInput({ text: "Hello world!", sourceLanguage: "English", context: [] }), false);
  assert.equal(
    dictCore.isDictionaryEligibleInput({
      text: "食べる",
      sourceLanguage: "Japanese",
      context: ["昨日レストランに行った"],
    }),
    false
  );
  assert.equal(dictCore.isDictionaryEligibleInput({ text: "食べる\n飲む", sourceLanguage: "Japanese", context: [] }), false);
  assert.equal(dictCore.isDictionaryEligibleInput({ text: "Reactを使う", sourceLanguage: "auto", context: [] }), false);
  assert.equal(dictCore.isDictionaryEligibleInput({ text: "12345", sourceLanguage: "auto", context: [] }), false);
  assert.equal(dictCore.isDictionaryEligibleInput({ text: "食べる 飲む", sourceLanguage: "Japanese", context: [] }), false);
  assert.equal(dictCore.isDictionaryEligibleInput({ text: "あ".repeat(21), sourceLanguage: "Japanese", context: [] }), false);
  assert.equal(dictCore.isDictionaryEligibleInput({ text: "食べる", sourceLanguage: "Japanese", task: "vocabulary", context: [] }), false);
  assert.equal(dictCore.isDictionaryEligibleInput({ text: "食べる", sourceLanguage: "English", context: [] }), false);
  assert.equal(dictCore.isDictionaryEligibleInput({ text: "apple", sourceLanguage: "Japanese", context: [] }), false);
});

test("deinflectJapanese returns unmodified surface first, never deinflects length-1, and handles ichidan/godan/irregular/adj", () => {
  // Length-1 guard (Amendment C)
  const singleChar = jpDeinflect.deinflectJapanese("食");
  assert.equal(singleChar.length, 1);
  assert.deepEqual(
    { ...singleChar[0], steps: [...singleChar[0].steps] },
    { term: "食", steps: [], requiredPos: "any", depth: 0 }
  );

  const expectCandidate = (surface, targetTerm, expectedPos) => {
    const cands = jpDeinflect.deinflectJapanese(surface);
    assert.equal(cands[0].term, surface);
    assert.equal(cands[0].depth, 0);
    assert.equal(cands[0].requiredPos, "any");
    assert.ok(cands.every((c) => c.depth <= 4), `Depth exceeded 4 for ${surface}`);
    const match = cands.find((c) => c.term === targetTerm && c.requiredPos === expectedPos);
    assert.ok(match, `Expected (${targetTerm}, ${expectedPos}) for "${surface}", got: ${JSON.stringify(cands)}`);
    assert.ok(match.steps.length > 0, `Expected non-empty Thai step labels for "${surface}"`);
    return match;
  };

  // Ichidan (including multi-step chaining)
  expectCandidate("食べなかった", "食べる", "v1");
  expectCandidate("食べています", "食べる", "v1");
  expectCandidate("食べさせられた", "食べる", "v1");
  expectCandidate("食べさせられなかった", "食べる", "v1");

  // Godan (specific v5* POS tags)
  expectCandidate("飲まない", "飲む", "v5m");
  expectCandidate("書いた", "書く", "v5k");
  expectCandidate("泳いでいる", "泳ぐ", "v5g");
  expectCandidate("話せる", "話す", "v5s");
  expectCandidate("話せなかった", "話す", "v5s");
  expectCandidate("待った", "待つ", "v5t");

  // Irregulars (する, 来る, 行く, いい)
  expectCandidate("しました", "する", "vs");
  expectCandidate("勉強しました", "勉強する", "vs");
  expectCandidate("来なかった", "来る", "vk");
  expectCandidate("こなかった", "くる", "vk");
  expectCandidate("行った", "行く", "v5k");
  expectCandidate("よくなかった", "いい", "adj-i");

  // i-adjective & na-adjective
  expectCandidate("高くなかった", "高い", "adj-i");
  expectCandidate("静かだった", "静か", "adj-na");
  expectCandidate("静かじゃない", "静か", "adj-na");

  // Determinism & deduplication
  const run1 = jpDeinflect.deinflectJapanese("食べさせられなかった");
  const run2 = jpDeinflect.deinflectJapanese("食べさせられなかった");
  assert.deepEqual(run1, run2);
  const uniqueKeys = new Set(run1.map((c) => `${c.term}\0${c.requiredPos}`));
  assert.equal(uniqueKeys.size, run1.length);
});

test("lemmatizeEnglish returns unmodified surface first, guards length-1, and handles regular, irregular, and phrasal forms", () => {
  const single = enLemmatize.lemmatizeEnglish("I");
  assert.equal(single.length, 1);
  assert.deepEqual(
    { ...single[0], steps: [...single[0].steps] },
    { term: "I", steps: [], requiredPos: "any", depth: 0 }
  );

  const expectLemma = (surface, targetTerm, expectedPos) => {
    const cands = enLemmatize.lemmatizeEnglish(surface);
    assert.equal(cands[0].term, surface);
    assert.equal(cands[0].depth, 0);
    const match = cands.find((c) => c.term === targetTerm && c.requiredPos === expectedPos);
    assert.ok(match, `Expected (${targetTerm}, ${expectedPos}) for "${surface}", got: ${JSON.stringify(cands)}`);
    return match;
  };

  expectLemma("studies", "study", "noun-or-verb");
  expectLemma("boxes", "box", "noun-or-verb");
  expectLemma("stopped", "stop", "verb");
  expectLemma("liked", "like", "verb");
  expectLemma("Running", "run", "verb");
  expectLemma("making", "make", "verb");
  expectLemma("dying", "die", "verb");
  expectLemma("happiest", "happy", "adj");
  expectLemma("bigger", "big", "adj");
  expectLemma("went", "go", "verb");
  expectLemma("bought", "buy", "verb");
  expectLemma("children", "child", "noun");
  expectLemma("better", "good", "adj");
  expectLemma("took care of", "take care of", "verb");
});

test("isDictionaryPosCompatible enforces Amendment C false-positive POS guard", () => {
  const ichidan = makeEntry({ partOfSpeech: "คำกริยา (Ichidan)", posTags: ["v1"] });
  const godanK = makeEntry({ term: "書く", reading: "かく", partOfSpeech: "คำกริยา (Godan)", posTags: ["v5k"] });
  const godanGeneric = makeEntry({ term: "待つ", reading: "まつ", partOfSpeech: "คำกริยา (Godan)" });
  const noun = makeEntry({ term: "橋", reading: "はし", partOfSpeech: "คำนาม", posTags: ["noun"] });
  const noPos = makeEntry({ partOfSpeech: null, posTags: undefined });

  // Depth-0 "any" accepts all
  assert.equal(dictCore.isDictionaryPosCompatible(noPos, "any"), true);
  assert.equal(dictCore.isDictionaryPosCompatible(noun, "any"), true);

  // Strict compatibility for deinflected rules
  assert.equal(dictCore.isDictionaryPosCompatible(ichidan, "v1"), true);
  assert.equal(dictCore.isDictionaryPosCompatible(ichidan, "v5r"), false);
  assert.equal(dictCore.isDictionaryPosCompatible(godanK, "v5k"), true);
  assert.equal(dictCore.isDictionaryPosCompatible(godanK, "v5"), true);
  assert.equal(dictCore.isDictionaryPosCompatible(godanK, "v5m"), false);
  assert.equal(dictCore.isDictionaryPosCompatible(godanK, "v1"), false);
  assert.equal(dictCore.isDictionaryPosCompatible(godanGeneric, "v5t"), true);
  assert.equal(dictCore.isDictionaryPosCompatible(noun, "v5k"), false);
  assert.equal(dictCore.isDictionaryPosCompatible(noPos, "v1"), false);
});

test("parseDictionaryPackFile validates schema, recomputes canonical normalized keys, tracks duplicates/skipped, and never throws", () => {
  const validPack = {
    format: "kotoba-dictionary-pack",
    version: 1,
    pack: {
      packId: "kotoba-starter-v1",
      name: "Kotoba Curated Starter Pack (Pending Review)",
      version: "1.0.0",
      sourceLanguage: "Japanese",
      license: "Original work of the Kotoba project",
      attribution: "Kotoba Project",
      reviewStatus: "pending",
    },
    entries: [
      {
        term: "  食べる  ",
        reading: "たべる",
        partOfSpeech: "คำกริยา (Ichidan)",
        posTags: ["v1"],
        meanings: ["กิน", "รับประทาน"],
        jlptLevel: "N5",
        frequencyRank: 10,
      },
      // Duplicate canonical id
      {
        term: "食べる",
        reading: "たべる",
        meanings: ["กิน (ซ้ำ)"],
      },
      // Corrupt item (no meanings or englishGloss)
      {
        term: "壊れた",
        meanings: [],
      },
    ],
  };

  const parsed = dictCore.parseDictionaryPackFile(validPack);
  assert.equal(parsed.ok, true);
  assert.equal(parsed.meta.reviewStatus, "pending");
  assert.equal(parsed.meta.license, "Original work of the Kotoba project");
  assert.equal(parsed.entries.length, 1);
  assert.equal(parsed.duplicateCount, 1);
  assert.equal(parsed.skippedCount, 1);
  assert.equal(parsed.entries[0].id, "kotoba-starter-v1:食べる:たべる");
  assert.equal(parsed.entries[0].normalizedTerm, "食べる");
  assert.equal(parsed.entries[0].normalizedReading, "たべる");

  // Rejection cases (must never throw)
  assert.equal(dictCore.parseDictionaryPackFile(null).ok, false);
  assert.equal(dictCore.parseDictionaryPackFile("{not-json").ok, false);
  assert.equal(dictCore.parseDictionaryPackFile({ format: "wrong", version: 1 }).ok, false);
  assert.equal(
    dictCore.parseDictionaryPackFile({
      ...validPack,
      pack: { ...validPack.pack, license: "" },
    }).ok,
    false
  );
  assert.equal(
    dictCore.parseDictionaryPackFile({
      ...validPack,
      entries: [],
    }).ok,
    false
  );
});

test("rankAndGroupDictionaryMatches & mapDictionaryHitToTranslationData: exact beats reading/deinflected, homophones cap at 3, [EN] labeled, Zod valid", () => {
  const hashBridge = makeEntry({ term: "橋", reading: "はし", meanings: ["สะพาน"], frequencyRank: 1 });
  const hashChopsticks = makeEntry({ term: "箸", reading: "はし", meanings: ["ตะเกียบ"], frequencyRank: 2 });
  const hashEdge = makeEntry({ term: "端", reading: "はし", meanings: ["ขอบ", "ปลาย"], frequencyRank: 3 });
  const hashExtra = makeEntry({ term: "階", reading: "はし", meanings: ["บันได"], frequencyRank: 4 });

  // 1. Homophone reading match ("はし") -> up to 3 distinct headwords clearly labeled
  const homophoneHit = dictCore.rankAndGroupDictionaryMatches([
    { entry: hashExtra, packName: "Starter", matchType: "reading", depth: 0, deinflectionSteps: [] },
    { entry: hashEdge, packName: "Starter", matchType: "reading", depth: 0, deinflectionSteps: [] },
    { entry: hashChopsticks, packName: "Starter", matchType: "reading", depth: 0, deinflectionSteps: [] },
    { entry: hashBridge, packName: "Starter", matchType: "reading", depth: 0, deinflectionSteps: [] },
  ]);

  assert.ok(homophoneHit);
  assert.equal(homophoneHit.entry.term, "橋");
  assert.equal(homophoneHit.alternates.length, 2);
  assert.equal(homophoneHit.meta.alternates.length, 2);

  const mappedHomophone = dictCore.mapDictionaryHitToTranslationData(homophoneHit, "はし");
  assert.equal(mappedHomophone.data.translatedText, "橋: สะพาน / 箸: ตะเกียบ / 端: ขอบ, ปลาย");
  assert.equal(mappedHomophone.data.reading, "はし");
  assert.equal(schemas.TranslationDataSchema.safeParse(mappedHomophone.data).success, true);

  // 2. Exact match always beats reading & deinflected matches (and is not diluted by them)
  const exactHit = dictCore.rankAndGroupDictionaryMatches([
    { entry: hashChopsticks, packName: "Starter", matchType: "reading", depth: 0, deinflectionSteps: [] },
    { entry: hashBridge, packName: "Starter", matchType: "exact", depth: 0, deinflectionSteps: [] },
  ]);
  assert.equal(exactHit.entry.term, "橋");
  assert.equal(exactHit.alternates.length, 0);
  const mappedExact = dictCore.mapDictionaryHitToTranslationData(exactHit, "橋");
  assert.equal(mappedExact.data.translatedText, "สะพาน");
  assert.equal(mappedExact.data.reading, "はし");
  assert.equal(schemas.TranslationDataSchema.safeParse(mappedExact.data).success, true);

  // 3. Deinflected hit sets data.reading = null (Decision #2) while preserving canonical term/reading in meta
  const taberu = makeEntry({ term: "食べる", reading: "たべる", meanings: ["กิน", "รับประทาน"] });
  const deinflectedHit = dictCore.rankAndGroupDictionaryMatches([
    { entry: taberu, packName: "Starter", matchType: "deinflected", depth: 1, deinflectionSteps: ["รูปปฏิเสธอดีต"] },
  ]);
  const mappedDeinflected = dictCore.mapDictionaryHitToTranslationData(deinflectedHit, "食べなかった");
  assert.equal(mappedDeinflected.data.originalText, "食べなかった");
  assert.equal(mappedDeinflected.data.reading, null);
  assert.equal(mappedDeinflected.data.translatedText, "กิน · รับประทาน");
  assert.equal(mappedDeinflected.meta.matchedTerm, "食べる");
  assert.equal(mappedDeinflected.meta.matchedReading, "たべる");
  assert.deepEqual([...mappedDeinflected.meta.deinflectionSteps], ["รูปปฏิเสธอดีต"]);
  assert.equal(schemas.TranslationDataSchema.safeParse(mappedDeinflected.data).success, true);

  // 4. English-only gloss fallback MUST be explicitly prefixed with [EN]
  const enOnly = makeEntry({
    term: "図書館",
    reading: "としょかん",
    meanings: [],
    englishGloss: ["library"],
  });
  const enFallbackHit = dictCore.rankAndGroupDictionaryMatches([
    { entry: enOnly, packName: "JMdict EN", matchType: "exact", depth: 0, deinflectionSteps: [] },
  ]);
  const mappedEnFallback = dictCore.mapDictionaryHitToTranslationData(enFallbackHit, "図書館");
  assert.equal(mappedEnFallback.data.translatedText, "[EN] library");
  assert.equal(mappedEnFallback.meta.isEnglishFallback, true);
  assert.equal(schemas.TranslationDataSchema.safeParse(mappedEnFallback.data).success, true);
});

// ─── Stage 2 Tests: IndexedDB Store, Seeding, Telemetry & Real Starter Pack ──

function makeMockLocalStorage(initial = {}) {
  const map = new Map(Object.entries(initial));
  return {
    getItem(k) {
      return map.has(k) ? map.get(k) : null;
    },
    setItem(k, v) {
      map.set(k, String(v));
    },
    removeItem(k) {
      map.delete(k);
    },
    clear() {
      map.clear();
    },
    _map: map,
  };
}

function makeMockEventTarget() {
  const listeners = new Map();
  return {
    addEventListener(type, fn) {
      if (!listeners.has(type)) listeners.set(type, []);
      listeners.get(type).push(fn);
    },
    dispatch(type) {
      for (const fn of listeners.get(type) ?? []) {
        fn();
      }
    },
  };
}

/**
 * In-memory IndexedDB mock supporting get, put, delete, clear, count, getAll,
 * index.getAll, and cursor.delete — plus instrumentation hooks for Stage 2 tests.
 */
function makeMockIndexedDb(options = {}) {
  const databases = new Map();
  let openCount = 0;
  let entryWriteTxCount = 0;
  let metaStatsWriteCount = 0;
  const writeLog = [];

  function createDatabase(name) {
    const stores = new Map();
    return {
      name,
      onversionchange: null,
      close() {},
      objectStoreNames: {
        contains(storeName) {
          return stores.has(storeName);
        },
      },
      createObjectStore(storeName, { keyPath }) {
        const storeData = {
          name: storeName,
          keyPath,
          records: new Map(),
          indexes: new Map(),
        };
        stores.set(storeName, storeData);
        return {
          createIndex(indexName, prop) {
            storeData.indexes.set(indexName, prop);
          },
        };
      },
      transaction(storeNames, mode = "readonly") {
        const names = Array.isArray(storeNames) ? storeNames : [storeNames];
        let failedTx = false;

        if (mode === "readwrite" && names.includes("entries")) {
          entryWriteTxCount += 1;
          writeLog.push(`entries:tx#${entryWriteTxCount}`);
          if (
            options.failOnEntryWriteTxNumber &&
            entryWriteTxCount === options.failOnEntryWriteTxNumber
          ) {
            failedTx = true;
          }
        }
        if (mode === "readwrite" && names.includes("packs")) {
          writeLog.push("packs:write");
        }

        const tx = {
          oncomplete: null,
          onerror: null,
          onabort: null,
          error: null,
          _pending: 0,
          _scheduled: false,
          _maybeFinish() {
            if (this._pending === 0 && !this._scheduled) {
              this._scheduled = true;
              queueMicrotask(() => {
                if (this._pending !== 0) {
                  this._scheduled = false;
                  return;
                }
                if (failedTx) {
                  this.error = new Error("Injected chunk write failure");
                  if (typeof this.onerror === "function") this.onerror();
                } else if (typeof this.oncomplete === "function") {
                  this.oncomplete();
                }
              });
            }
          },
          objectStore(storeName) {
            if (!names.includes(storeName)) {
              throw new Error(`Store ${storeName} not in transaction`);
            }
            const storeData = stores.get(storeName);

            const makeReq = (executor) => {
              const req = { result: undefined, onsuccess: null, onerror: null };
              tx._pending += 1;
              queueMicrotask(() => {
                try {
                  if (failedTx) {
                    throw new Error("Injected chunk write failure");
                  }
                  req.result = executor();
                  if (typeof req.onsuccess === "function") req.onsuccess();
                } catch (err) {
                  tx.error = err;
                  if (typeof req.onerror === "function") req.onerror();
                } finally {
                  tx._pending -= 1;
                  tx._maybeFinish();
                }
              });
              return req;
            };

            const runCursor = (getKeys) => {
              const req = { result: null, onsuccess: null, onerror: null };
              const keys = getKeys();
              let idx = 0;
              const step = () => {
                tx._pending += 1;
                queueMicrotask(() => {
                  try {
                    if (idx >= keys.length) {
                      req.result = null;
                      if (typeof req.onsuccess === "function") req.onsuccess();
                    } else {
                      const currentKey = keys[idx++];
                      const val = storeData.records.get(currentKey);
                      if (val === undefined) {
                        tx._pending -= 1;
                        step();
                        return;
                      }
                      req.result = {
                        key: currentKey,
                        value: structuredClone(val),
                        delete() {
                          storeData.records.delete(currentKey);
                        },
                        continue() {
                          step();
                        },
                      };
                      if (typeof req.onsuccess === "function") req.onsuccess();
                    }
                  } catch (err) {
                    tx.error = err;
                    if (typeof req.onerror === "function") req.onerror();
                  } finally {
                    tx._pending -= 1;
                    tx._maybeFinish();
                  }
                });
              };
              step();
              return req;
            };

            return {
              get(k) {
                return makeReq(() => {
                  const v = storeData.records.get(k);
                  return v === undefined ? undefined : structuredClone(v);
                });
              },
              getAll(filterKey) {
                return makeReq(() => {
                  if (filterKey !== undefined) {
                    const v = storeData.records.get(filterKey);
                    return v === undefined ? [] : [structuredClone(v)];
                  }
                  return Array.from(storeData.records.values()).map((v) => structuredClone(v));
                });
              },
              put(val) {
                return makeReq(() => {
                  const k = val[storeData.keyPath];
                  if (storeName === "meta" && k === "stats") {
                    metaStatsWriteCount += 1;
                  }
                  storeData.records.set(k, structuredClone(val));
                  return k;
                });
              },
              delete(k) {
                return makeReq(() => {
                  storeData.records.delete(k);
                });
              },
              clear() {
                return makeReq(() => {
                  storeData.records.clear();
                });
              },
              count() {
                return makeReq(() => storeData.records.size);
              },
              index(indexName) {
                const prop = storeData.indexes.get(indexName);
                return {
                  getAll(matchVal) {
                    return makeReq(() => {
                      const out = [];
                      for (const rec of storeData.records.values()) {
                        if (rec[prop] === matchVal) {
                          out.push(structuredClone(rec));
                        }
                      }
                      return out;
                    });
                  },
                  openCursor(rangeKey) {
                    return runCursor(() => {
                      const keys = [];
                      for (const [k, rec] of storeData.records.entries()) {
                        if (rangeKey === undefined || rangeKey === null || rec[prop] === rangeKey) {
                          keys.push(k);
                        }
                      }
                      return keys;
                    });
                  },
                };
              },
            };
          },
        };
        queueMicrotask(() => tx._maybeFinish());
        return tx;
      },
      _stores: stores,
    };
  }

  return {
    open(name) {
      openCount += 1;
      const req = { result: null, error: null, onupgradeneeded: null, onsuccess: null, onerror: null };
      queueMicrotask(() => {
        const isNew = !databases.has(name);
        const db = isNew ? createDatabase(name) : databases.get(name);
        if (isNew) databases.set(name, db);
        req.result = db;
        if (isNew && typeof req.onupgradeneeded === "function") {
          req.onupgradeneeded();
        }
        if (typeof req.onsuccess === "function") {
          req.onsuccess();
        }
      });
      return req;
    },
    _stats() {
      return { openCount, entryWriteTxCount, metaStatsWriteCount, writeLog: [...writeLog] };
    },
    _getEntryCount(dbName = "kotoba-dictionary-db") {
      const db = databases.get(dbName);
      return db?._stores.get("entries")?.records.size ?? 0;
    },
  };
}

function makePackFile(packId, entries, overrides = {}) {
  return {
    format: "kotoba-dictionary-pack",
    version: 1,
    pack: {
      packId,
      name: overrides.name ?? `Pack ${packId}`,
      version: overrides.version ?? "1.0.0",
      sourceLanguage: overrides.sourceLanguage ?? "Japanese",
      license: overrides.license ?? "Original work of the Kotoba project",
      attribution: overrides.attribution ?? "Kotoba Test",
      ...(overrides.reviewStatus ? { reviewStatus: overrides.reviewStatus } : {}),
    },
    entries,
  };
}

test("Stage 2.1: Chunked import (>250 entries) writes pack metadata last and rolls back partial writes on failure", async () => {
  // Success case: 320 entries => 2 chunks (250 + 70), then packs:write LAST
  const idbOk = makeMockIndexedDb();
  const dbOk = loadTsModule("lib/dictionary-db.ts", {
    window: { localStorage: makeMockLocalStorage(), indexedDB: idbOk },
  });

  const manyEntries = Array.from({ length: 320 }, (_, i) => ({
    term: `単語${i}`,
    reading: `たんご`,
    partOfSpeech: "คำนาม",
    posTags: ["noun"],
    meanings: [`คำศัพท์ที่ ${i}`],
  }));

  const res = await dbOk.importDictionaryPack(makePackFile("big-pack", manyEntries));
  assert.equal(res.ok, true);
  assert.equal(res.entryCount, 320);
  assert.equal(idbOk._getEntryCount(), 320);

  const log = idbOk._stats().writeLog;
  assert.equal(log.length, 3);
  assert.equal(log[0], "entries:tx#1");
  assert.equal(log[1], "entries:tx#2");
  assert.equal(log[2], "packs:write");

  // Failure rollback case: fail on 2nd chunk -> partial entries from chunk 1 deleted, zero packs visible
  const idbFail = makeMockIndexedDb({ failOnEntryWriteTxNumber: 2 });
  const dbFail = loadTsModule("lib/dictionary-db.ts", {
    window: { localStorage: makeMockLocalStorage(), indexedDB: idbFail },
  });

  const failRes = await dbFail.importDictionaryPack(makePackFile("broken-pack", manyEntries));
  assert.equal(failRes.ok, false);
  assert.equal(idbFail._getEntryCount(), 0);
  const visiblePacks = await dbFail.listDictionaryPacks();
  assert.equal(visiblePacks.length, 0);
});

test("Stage 2.2: Indexed lookup resolves by normalizedTerm and normalizedReading", async () => {
  const idb = makeMockIndexedDb();
  const dbMod = loadTsModule("lib/dictionary-db.ts", {
    window: { localStorage: makeMockLocalStorage(), indexedDB: idb },
  });

  await dbMod.importDictionaryPack(
    makePackFile("test-pack", [
      { term: "図書館", reading: "としょかん", partOfSpeech: "คำนาม", posTags: ["noun"], meanings: ["ห้องสมุด"] },
    ])
  );

  const byTerm = await dbMod.lookupLocalDictionaryAsync({ text: "図書館", sourceLanguage: "Japanese" });
  assert.ok(byTerm);
  assert.equal(byTerm.entry.term, "図書館");
  assert.equal(byTerm.meta.matchType, "exact");

  const byReading = await dbMod.lookupLocalDictionaryAsync({ text: "としょかん", sourceLanguage: "Japanese" });
  assert.ok(byReading);
  assert.equal(byReading.entry.term, "図書館");
  assert.equal(byReading.meta.matchType, "reading");
});

test("Stage 2.3: Deinflected lookup returns only DB-verified, POS-compatible entries and rejects unverified stems", async () => {
  const idb = makeMockIndexedDb();
  const dbMod = loadTsModule("lib/dictionary-db.ts", {
    window: { localStorage: makeMockLocalStorage(), indexedDB: idb },
  });

  await dbMod.importDictionaryPack(
    makePackFile("pos-pack", [
      { term: "切る", reading: "きる", partOfSpeech: "คำกริยา (Godan -る)", posTags: ["v5r"], meanings: ["ตัด"] },
      { term: "着る", reading: "きる", partOfSpeech: "คำกริยา (Ichidan)", posTags: ["v1"], meanings: ["สวมใส่"] },
      { term: "飲む", reading: "のむ", partOfSpeech: "คำนาม", posTags: ["noun"], meanings: ["(POS ผิดสำหรับทดสอบ)"] },
    ])
  );

  // 切った -> godan v5r -> matches 切る only
  const kitta = await dbMod.lookupLocalDictionaryAsync({ text: "切った", sourceLanguage: "Japanese" });
  assert.ok(kitta);
  assert.equal(kitta.entry.term, "切る");
  assert.equal(kitta.meta.matchType, "deinflected");

  // 着た -> ichidan v1 -> matches 着る only
  const kita = await dbMod.lookupLocalDictionaryAsync({ text: "着た", sourceLanguage: "Japanese" });
  assert.ok(kita);
  assert.equal(kita.entry.term, "着る");

  // 飲まない -> requires v5m, but DB entry is tagged noun => rejected (MISS)
  const posMismatch = await dbMod.lookupLocalDictionaryAsync({ text: "飲まない", sourceLanguage: "Japanese" });
  assert.equal(posMismatch, null);

  // Unverified stem not in DB => MISS
  const missingStem = await dbMod.lookupLocalDictionaryAsync({ text: "食べなかった", sourceLanguage: "Japanese" });
  assert.equal(missingStem, null);
});

test("Stage 2.4: Pack toggle OFF/ON and delete via by_packId isolate packs cleanly", async () => {
  const idb = makeMockIndexedDb();
  const dbMod = loadTsModule("lib/dictionary-db.ts", {
    window: { localStorage: makeMockLocalStorage(), indexedDB: idb },
  });

  await dbMod.importDictionaryPack(
    makePackFile("pack-a", [{ term: "猫", reading: "ねこ", posTags: ["noun"], meanings: ["แมว"] }])
  );
  await dbMod.importDictionaryPack(
    makePackFile("pack-b", [{ term: "犬", reading: "いぬ", posTags: ["noun"], meanings: ["สุนัข"] }])
  );

  assert.ok(await dbMod.lookupLocalDictionaryAsync({ text: "猫", sourceLanguage: "Japanese" }));

  // Toggle OFF pack-a -> 猫 misses, 犬 still hits
  await dbMod.setDictionaryPackEnabled("pack-a", false);
  assert.equal(await dbMod.lookupLocalDictionaryAsync({ text: "猫", sourceLanguage: "Japanese" }), null);
  assert.ok(await dbMod.lookupLocalDictionaryAsync({ text: "犬", sourceLanguage: "Japanese" }));

  // Toggle ON pack-a -> 猫 hits again
  await dbMod.setDictionaryPackEnabled("pack-a", true);
  assert.ok(await dbMod.lookupLocalDictionaryAsync({ text: "猫", sourceLanguage: "Japanese" }));

  // Delete pack-a -> removes only pack-a entries via by_packId, pack-b intact
  await dbMod.deleteDictionaryPack("pack-a");
  assert.equal(await dbMod.lookupLocalDictionaryAsync({ text: "猫", sourceLanguage: "Japanese" }), null);
  assert.ok(await dbMod.lookupLocalDictionaryAsync({ text: "犬", sourceLanguage: "Japanese" }));
  assert.equal(idb._getEntryCount(), 1);
});

test("Stage 2.5: kotoba.localDictionary.enabled = 'false' returns null WITHOUT opening IndexedDB", async () => {
  const idb = makeMockIndexedDb();
  const ls = makeMockLocalStorage({ "kotoba.localDictionary.enabled": "false" });
  const dbMod = loadTsModule("lib/dictionary-db.ts", {
    window: { localStorage: ls, indexedDB: idb },
  });

  const hit = await dbMod.lookupLocalDictionaryAsync({ text: "食べる", sourceLanguage: "Japanese" });
  assert.equal(hit, null);
  assert.equal(idb._stats().openCount, 0);
});

test("Stage 2.6: Telemetry (Amendment F) — lookup does NOT count; 20 rapid recordDictionaryHit calls coalesce to 1 write; pagehide flushes immediately", async () => {
  const idb = makeMockIndexedDb();
  const winEvents = makeMockEventTarget();
  const docEvents = makeMockEventTarget();

  const dbMod = loadTsModule("lib/dictionary-db.ts", {
    window: {
      localStorage: makeMockLocalStorage(),
      indexedDB: idb,
      addEventListener: winEvents.addEventListener,
    },
    document: {
      visibilityState: "visible",
      addEventListener: docEvents.addEventListener,
    },
  });

  await dbMod.importDictionaryPack(
    makePackFile("tel-pack", [{ term: "水", reading: "みず", posTags: ["noun"], meanings: ["น้ำ"] }])
  );

  // Lookup 5 times -> ZERO hits recorded automatically
  for (let i = 0; i < 5; i++) {
    assert.ok(await dbMod.lookupLocalDictionaryAsync({ text: "水", sourceLanguage: "Japanese" }));
  }
  const statsBefore = await dbMod.getDictionaryStats();
  assert.equal(statsBefore.totalHits, 0);
  assert.equal(idb._stats().metaStatsWriteCount, 0);

  // 20 rapid recordDictionaryHit calls with short debounce -> exactly 1 meta write
  for (let i = 0; i < 20; i++) {
    dbMod.recordDictionaryHit(30);
  }
  await new Promise((r) => setTimeout(r, 70));
  assert.equal(idb._stats().metaStatsWriteCount, 1);
  const statsAfterDebounce = await dbMod.getDictionaryStats();
  assert.equal(statsAfterDebounce.totalHits, 20);

  // Record 3 more hits with long debounce, then fire `pagehide` -> flushes immediately
  dbMod.recordDictionaryHit(60_000);
  dbMod.recordDictionaryHit(60_000);
  dbMod.recordDictionaryHit(60_000);
  winEvents.dispatch("pagehide");
  await new Promise((r) => setTimeout(r, 25));

  assert.equal(idb._stats().metaStatsWriteCount, 2);
  const statsAfterPagehide = await dbMod.getDictionaryStats();
  assert.equal(statsAfterPagehide.totalHits, 23);
});

test("Stage 2.7: Seeding seeds once, failed fetch stays retryable, deleted starter is NOT silently re-seeded, restoreStarterPack works", async () => {
  const idb = makeMockIndexedDb();
  let fetchCount = 0;
  let fetchMode = "fail";

  const starterJson = JSON.stringify(
    makePackFile(
      "kotoba-starter-v1",
      [{ term: "食べる", reading: "たべる", posTags: ["v1"], meanings: ["กิน"] }],
      { name: "Kotoba Curated Starter Pack (Pending Review)", reviewStatus: "pending" }
    )
  );

  const mockFetch = async () => {
    fetchCount += 1;
    if (fetchMode === "fail") {
      return { ok: false, status: 500, text: async () => "" };
    }
    if (fetchMode === "corrupt") {
      return { ok: true, status: 200, text: async () => "{not-valid-json" };
    }
    return { ok: true, status: 200, text: async () => starterJson };
  };

  const dbMod = loadTsModule("lib/dictionary-db.ts", {
    window: { localStorage: makeMockLocalStorage(), indexedDB: idb },
    fetch: mockFetch,
  });

  // 1. Failed HTTP fetch leaves seed unset -> retryable
  assert.equal(await dbMod.ensureStarterSeeded(), false);
  assert.equal(fetchCount, 1);

  // 2. Corrupt JSON payload leaves seed unset -> retryable
  fetchMode = "corrupt";
  assert.equal(await dbMod.ensureStarterSeeded(), false);
  assert.equal(fetchCount, 2);

  // 3. Valid fetch succeeds & marks seeded
  fetchMode = "ok";
  assert.equal(await dbMod.ensureStarterSeeded(), true);
  assert.equal(fetchCount, 3);
  assert.ok(await dbMod.lookupLocalDictionaryAsync({ text: "食べる", sourceLanguage: "Japanese" }));

  // 4. Subsequent call does NOT re-fetch
  assert.equal(await dbMod.ensureStarterSeeded(), true);
  assert.equal(fetchCount, 3);

  // 5. User deletes starter pack -> ensureStarterSeeded does NOT silently re-seed
  await dbMod.deleteDictionaryPack("kotoba-starter-v1");
  assert.equal(await dbMod.lookupLocalDictionaryAsync({ text: "食べる", sourceLanguage: "Japanese" }), null);

  // Reload fresh module instance pointing at the same IndexedDB (simulating next app launch)
  const dbModRestart = loadTsModule("lib/dictionary-db.ts", {
    window: { localStorage: makeMockLocalStorage(), indexedDB: idb },
    fetch: mockFetch,
  });
  assert.equal(await dbModRestart.ensureStarterSeeded(), true);
  assert.equal(fetchCount, 3); // did NOT re-fetch deleted starter!
  assert.equal(await dbModRestart.lookupLocalDictionaryAsync({ text: "食べる", sourceLanguage: "Japanese" }), null);

  // 6. Explicit restoreStarterPack restores it cleanly
  const restored = await dbModRestart.restoreStarterPack();
  assert.equal(restored.ok, true);
  assert.equal(fetchCount, 4);
  assert.ok(await dbModRestart.lookupLocalDictionaryAsync({ text: "食べる", sourceLanguage: "Japanese" }));
});

test("Stage 2.8: No-IndexedDB fallback resolves safely across all APIs without throwing", async () => {
  const dbMod = loadTsModule("lib/dictionary-db.ts", {
    window: { localStorage: makeMockLocalStorage() }, // no indexedDB
  });

  assert.equal(await dbMod.lookupLocalDictionaryAsync({ text: "食べる", sourceLanguage: "Japanese" }), null);
  assert.deepEqual([...(await dbMod.listDictionaryPacks())], []);
  const imp = await dbMod.importDictionaryPack(
    makePackFile("p", [{ term: "水", reading: "みず", posTags: ["noun"], meanings: ["น้ำ"] }])
  );
  assert.equal(imp.ok, false);
  assert.equal(await dbMod.setDictionaryPackEnabled("p", false), false);
  assert.equal(await dbMod.deleteDictionaryPack("p"), false);
  assert.equal(await dbMod.ensureStarterSeeded(), false);
  const rest = await dbMod.restoreStarterPack();
  assert.equal(rest.ok, false);
  const stats = await dbMod.getDictionaryStats();
  assert.equal(stats.available, false);
  assert.equal(stats.totalEntries, 0);
  dbMod.recordDictionaryHit(10);
  assert.equal(await dbMod.flushDictionaryHitTelemetry(), false);
});

test("Stage 2.9: Real shipped public/dictionaries/kotoba-starter-v1.json parses with 0 errors and passes all live lookups", async () => {
  const packPath = path.resolve("public/dictionaries/kotoba-starter-v1.json");
  const rawJson = fs.readFileSync(packPath, "utf-8");

  // Validate with Stage 1 parser: zero skipped, zero duplicates
  const parsed = dictCore.parseDictionaryPackFile(rawJson);
  assert.equal(parsed.ok, true);
  assert.equal(parsed.skippedCount, 0);
  assert.equal(parsed.duplicateCount, 0);
  assert.ok(parsed.entries.length >= 300, `Expected >= 300 entries, got ${parsed.entries.length}`);
  assert.ok(Buffer.byteLength(rawJson, "utf8") <= 150 * 1024, "Starter pack must be <= 150 KB");

  const idb = makeMockIndexedDb();
  const dbMod = loadTsModule("lib/dictionary-db.ts", {
    window: { localStorage: makeMockLocalStorage(), indexedDB: idb },
  });

  const imported = await dbMod.importDictionaryPack(rawJson, { isBuiltIn: true });
  assert.equal(imported.ok, true);
  assert.equal(imported.entryCount, parsed.entries.length);

  // 1. 食べなかった -> 食べる (past negative, reading: null)
  const tabenakatta = await dbMod.lookupLocalDictionaryAsync({ text: "食べなかった", sourceLanguage: "Japanese" });
  assert.ok(tabenakatta);
  assert.equal(tabenakatta.entry.term, "食べる");
  assert.equal(tabenakatta.meta.matchType, "deinflected");
  assert.ok(tabenakatta.meta.deinflectionSteps.includes("รูปปฏิเสธอดีต"));
  const mappedTabenakatta = dictCore.mapDictionaryHitToTranslationData(tabenakatta, "食べなかった");
  assert.equal(mappedTabenakatta.data.reading, null);
  assert.equal(schemas.TranslationDataSchema.safeParse(mappedTabenakatta.data).success, true);

  // 2. 行った -> 行く
  const itta = await dbMod.lookupLocalDictionaryAsync({ text: "行った", sourceLanguage: "Japanese" });
  assert.ok(itta);
  assert.equal(itta.entry.term, "行く");

  // 3. 帰った -> 帰る (godan v5r trap)
  const kaetta = await dbMod.lookupLocalDictionaryAsync({ text: "帰った", sourceLanguage: "Japanese" });
  assert.ok(kaetta);
  assert.equal(kaetta.entry.term, "帰る");

  // 4. 勉強した -> 勉強する (suru verb)
  const benkyoushita = await dbMod.lookupLocalDictionaryAsync({ text: "勉強した", sourceLanguage: "Japanese" });
  assert.ok(benkyoushita);
  assert.equal(benkyoushita.entry.term, "勉強する");

  // 5. はし -> 3 distinct headwords (橋 / 箸 / 端)
  const hashi = await dbMod.lookupLocalDictionaryAsync({ text: "はし", sourceLanguage: "Japanese" });
  assert.ok(hashi);
  const hashiTerms = [hashi.entry.term, ...hashi.alternates.map((a) => a.term)].sort();
  assert.deepEqual(hashiTerms, ["橋", "端", "箸"].sort());
  const mappedHashi = dictCore.mapDictionaryHitToTranslationData(hashi, "はし");
  assert.equal(mappedHashi.data.translatedText.split(" / ").length, 3);
  assert.equal(schemas.TranslationDataSchema.safeParse(mappedHashi.data).success, true);

  // 6. 食べる -> exact match with reading "たべる"
  const taberu = await dbMod.lookupLocalDictionaryAsync({ text: "食べる", sourceLanguage: "Japanese" });
  assert.ok(taberu);
  assert.equal(taberu.meta.matchType, "exact");
  const mappedTaberu = dictCore.mapDictionaryHitToTranslationData(taberu, "食べる");
  assert.equal(mappedTaberu.data.reading, "たべる");
  assert.equal(schemas.TranslationDataSchema.safeParse(mappedTaberu.data).success, true);
});

test("Stage 2.10: buildStarterPackOutputs produces byte-identical JSON and review Markdown across repeated runs", () => {
  const sourcePath = path.resolve("scripts/data/starter-curated.json");
  const curated = JSON.parse(fs.readFileSync(sourcePath, "utf-8"));

  const run1 = buildStarterPackOutputs(curated);
  const run2 = buildStarterPackOutputs(curated);

  assert.equal(run1.packJson, run2.packJson);
  assert.equal(run1.reviewMarkdown, run2.reviewMarkdown);
  assert.equal(run1.entryCount, run2.entryCount);

  // Also confirm committed/generated files match builder output byte-for-byte
  const diskPack = fs.readFileSync(path.resolve("public/dictionaries/kotoba-starter-v1.json"), "utf-8");
  const diskReview = fs.readFileSync(path.resolve("docs/dictionary-starter-review.md"), "utf-8");
  assert.equal(diskPack, run1.packJson);
  assert.equal(diskReview, run1.reviewMarkdown);
});

// ─── Stage 3 Tests: Lookup Pipeline Integration, UI Copy & Cache v2 Isolation ─

const lookupMod = loadTsModule("lib/translation-lookup.ts");
const dictUiMod = loadTsModule("lib/dictionary-ui.ts");

test("Stage 3.1: Lookup priority Saved > Cache v2 > Dictionary > null; dictionary NOT invoked when Saved or Cache hits", async () => {
  let dictCalls = 0;
  const mockDictHit = {
    entry: makeEntry({ term: "食べる", reading: "たべる", meanings: ["กิน (พจนานุกรม)"] }),
    alternates: [],
    meta: {
      matchedTerm: "食べる",
      matchedReading: "たべる",
      partOfSpeech: "คำกริยา (Ichidan)",
      deinflectionSteps: [],
      packId: "starter-v1",
      packName: "Starter",
      jlptLevel: "N5",
      isEnglishFallback: false,
      matchType: "exact",
      alternates: [],
    },
  };
  const lookupDictionaryAsync = async () => {
    dictCalls += 1;
    return mockDictHit;
  };

  // 1. Saved hits -> dictionary NOT invoked
  const savedHit = await lookupMod.resolveLocalTranslationLookupAsync({
    params: { text: "食べる", sourceLanguage: "Japanese", task: "translation", context: [] },
    savedTexts: [
      {
        id: "s1",
        originalText: "食べる",
        reading: "たべる",
        translatedSummary: "กิน (จากคลัง)",
        sourceLanguage: "Japanese",
        result: { sourceLanguage: "Japanese", word: "食べる", reading: "たべる", meaning: ["กิน (จากคลัง)"], explanation: "", examples: [], relatedWords: [] },
        createdAt: "2026-01-01T00:00:00Z",
      },
    ],
    getCachedAsync: async () => null,
    lookupDictionaryAsync,
  });
  assert.equal(savedHit?.source, "saved");
  assert.equal(dictCalls, 0);

  // 2. Cache v2 hits -> dictionary NOT invoked
  const cacheHit = await lookupMod.resolveLocalTranslationLookupAsync({
    params: { text: "食べる", sourceLanguage: "Japanese", task: "translation", context: [] },
    savedTexts: [],
    getCachedAsync: async () => ({
      key: "k",
      text: "食べる",
      translation: {
        originalText: "食べる",
        reading: "たべる",
        translatedText: "กิน (จากแคช AI)",
        sourceLanguage: "Japanese",
        targetLanguage: "Thai",
      },
      sourceLanguage: "Japanese",
      targetLanguage: "Thai",
      task: "translation",
      context: [],
      model: "",
      promptVersion: "v1",
      createdAt: 1,
      lastUsedAt: 1,
    }),
    lookupDictionaryAsync,
  });
  assert.equal(cacheHit?.source, "cache");
  assert.equal(dictCalls, 0);

  // 3. Saved & Cache miss -> dictionary invoked and wins
  const dictRes = await lookupMod.resolveLocalTranslationLookupAsync({
    params: { text: "食べる", sourceLanguage: "Japanese", task: "translation", context: [] },
    savedTexts: [],
    getCachedAsync: async () => null,
    lookupDictionaryAsync,
  });
  assert.equal(dictRes?.source, "dictionary");
  assert.equal(dictCalls, 1);

  // 4. All miss -> null
  const miss = await lookupMod.resolveLocalTranslationLookupAsync({
    params: { text: "食べる", sourceLanguage: "Japanese", task: "translation", context: [] },
    savedTexts: [],
    getCachedAsync: async () => null,
    lookupDictionaryAsync: async () => null,
  });
  assert.equal(miss, null);
});

test("Stage 3.2: Non-empty context, task='vocabulary', and ineligible inputs NEVER invoke dictionary callback", async () => {
  let dictCalls = 0;
  const spyDict = async () => {
    dictCalls += 1;
    return null;
  };

  const cases = [
    { text: "食べる", sourceLanguage: "Japanese", task: "translation", context: ["前の文"] },
    { text: "食べる", sourceLanguage: "Japanese", task: "vocabulary", context: [] },
    { text: "今日はいい天気ですね。", sourceLanguage: "Japanese", task: "translation", context: [] },
    { text: "食べる\n飲む", sourceLanguage: "Japanese", task: "translation", context: [] },
    { text: "Reactを使う", sourceLanguage: "auto", task: "translation", context: [] },
  ];

  for (const params of cases) {
    const res = await lookupMod.resolveLocalTranslationLookupAsync({
      params,
      savedTexts: [],
      getCachedAsync: async () => null,
      lookupDictionaryAsync: spyDict,
    });
    assert.equal(res, null);
  }
  assert.equal(dictCalls, 0);
});

test("Stage 3.3: Throwing, garbage, or null dictionary callbacks resolve safely to null without harming Saved/Cache", async () => {
  const throwingRes = await lookupMod.resolveLocalTranslationLookupAsync({
    params: { text: "食べる", sourceLanguage: "Japanese" },
    savedTexts: [],
    getCachedAsync: async () => null,
    lookupDictionaryAsync: async () => {
      throw new Error("Simulated IDB crash");
    },
  });
  assert.equal(throwingRes, null);

  const garbageRes = await lookupMod.resolveLocalTranslationLookupAsync({
    params: { text: "食べる", sourceLanguage: "Japanese" },
    savedTexts: [],
    getCachedAsync: async () => null,
    lookupDictionaryAsync: async () => ({ broken: true }),
  });
  assert.equal(garbageRes, null);

  // Saved hit still succeeds even with throwing dictionary callback
  const savedStillWorks = await lookupMod.resolveLocalTranslationLookupAsync({
    params: { text: "食べる", sourceLanguage: "Japanese" },
    savedTexts: [
      {
        id: "s1",
        originalText: "食べる",
        reading: "たべる",
        translatedSummary: "กิน",
        sourceLanguage: "Japanese",
        result: { sourceLanguage: "Japanese", word: "食べる", reading: "たべる", meaning: ["กิน"], explanation: "", examples: [], relatedWords: [] },
        createdAt: "2026-01-01T00:00:00Z",
      },
    ],
    getCachedAsync: async () => null,
    lookupDictionaryAsync: async () => {
      throw new Error("Should not even run");
    },
  });
  assert.equal(savedStillWorks?.source, "saved");
});

test("Stage 3.4: Omitting lookupDictionaryAsync preserves exact pre-Stage-3 regression behavior", async () => {
  const miss = await lookupMod.resolveLocalTranslationLookupAsync({
    params: { text: "食べる", sourceLanguage: "Japanese" },
    savedTexts: [],
    getCachedAsync: async () => null,
  });
  assert.equal(miss, null);
});

test("Stage 3.5: Dictionary hit passes TranslationDataSchema, sets reading=null on deinflected hits, keeps reading on exact hits", async () => {
  const taberu = makeEntry({ term: "食べる", reading: "たべる", meanings: ["กิน", "รับประทาน"] });

  const exactRes = await lookupMod.resolveLocalTranslationLookupAsync({
    params: { text: "食べる", sourceLanguage: "Japanese" },
    savedTexts: [],
    getCachedAsync: async () => null,
    lookupDictionaryAsync: async () => ({
      entry: taberu,
      alternates: [],
      meta: {
        matchedTerm: "食べる",
        matchedReading: "たべる",
        partOfSpeech: "คำกริยา (Ichidan)",
        deinflectionSteps: [],
        packId: "kotoba-starter-v1",
        packName: "Starter",
        jlptLevel: "N5",
        isEnglishFallback: false,
        matchType: "exact",
        alternates: [],
      },
    }),
  });
  assert.equal(exactRes?.source, "dictionary");
  assert.equal(exactRes?.data.reading, "たべる");
  assert.equal(exactRes?.dictionaryMeta?.matchedTerm, "食べる");
  assert.equal(schemas.TranslationDataSchema.safeParse(exactRes?.data).success, true);

  const deinflectedRes = await lookupMod.resolveLocalTranslationLookupAsync({
    params: { text: "食べなかった", sourceLanguage: "Japanese" },
    savedTexts: [],
    getCachedAsync: async () => null,
    lookupDictionaryAsync: async () => ({
      entry: taberu,
      alternates: [],
      meta: {
        matchedTerm: "食べる",
        matchedReading: "たべる",
        partOfSpeech: "คำกริยา (Ichidan)",
        deinflectionSteps: ["รูปปฏิเสธอดีต"],
        packId: "kotoba-starter-v1",
        packName: "Starter",
        jlptLevel: "N5",
        isEnglishFallback: false,
        matchType: "deinflected",
        alternates: [],
      },
    }),
  });
  assert.equal(deinflectedRes?.source, "dictionary");
  assert.equal(deinflectedRes?.data.reading, null);
  assert.equal(deinflectedRes?.dictionaryMeta?.matchedTerm, "食べる");
  assert.equal(deinflectedRes?.dictionaryMeta?.matchedReading, "たべる");
  assert.equal(schemas.TranslationDataSchema.safeParse(deinflectedRes?.data).success, true);
});

test("Stage 3.6: buildDictionaryHitView formats exact Thai copy for badge, deinflection pill, coverage hint, and escalate label", () => {
  const baseMeta = {
    matchedTerm: "食べる",
    matchedReading: "たべる",
    partOfSpeech: "คำกริยา (Ichidan)",
    deinflectionSteps: [],
    packId: "kotoba-starter-v1",
    packName: "Starter",
    jlptLevel: "N5",
    isEnglishFallback: false,
    matchType: "exact",
    alternates: [],
  };

  // Exact single headword -> NO deinflection pill, NO coverage hint
  const exactView = dictUiMod.buildDictionaryHitView(baseMeta);
  assert.equal(exactView.badgeText, "จากพจนานุกรมในเครื่อง (0 Token)");
  assert.equal(exactView.deinflectionPill, null);
  assert.equal(exactView.coverageHint, null);
  assert.equal(exactView.escalateLabel, "แปลละเอียดด้วย AI");

  // Deinflected WITH reading -> includes parentheses; multi-step chain displays stem-outward (Fix 4)
  const deinfWithReading = dictUiMod.buildDictionaryHitView({
    ...baseMeta,
    matchType: "deinflected",
    deinflectionSteps: ["รูปอดีต", "รูปถูกให้กระทำ"],
  });
  assert.equal(deinfWithReading.deinflectionPill, "ผันจาก 食べる (たべる) · รูปถูกให้กระทำ · รูปอดีต");
  assert.equal(deinfWithReading.coverageHint, null);

  // Deinflected WITHOUT reading -> omits parentheses
  const deinfNoReading = dictUiMod.buildDictionaryHitView({
    ...baseMeta,
    matchedTerm: "go",
    matchedReading: null,
    matchType: "deinflected",
    deinflectionSteps: ["รูปอดีต"],
  });
  assert.equal(deinfNoReading.deinflectionPill, "ผันจาก go · รูปอดีต");

  // Reading match -> shows coverage hint
  const readingView = dictUiMod.buildDictionaryHitView({
    ...baseMeta,
    matchType: "reading",
  });
  assert.equal(
    readingView.coverageHint,
    "ค้นจากเสียงอ่าน อาจมีคำอื่นที่ออกเสียงเหมือนกัน หากไม่ตรง กด “แปลละเอียดด้วย AI”"
  );

  // Multiple headwords (even if non-reading) -> shows coverage hint
  const multiView = dictUiMod.buildDictionaryHitView({
    ...baseMeta,
    matchType: "deinflected",
    deinflectionSteps: ["รูปอดีต"],
    alternates: [
      {
        matchedTerm: "よい",
        matchedReading: "よい",
        partOfSpeech: "คำคุณศัพท์ -i",
        meanings: ["ดี"],
        isEnglishFallback: false,
        jlptLevel: "N5",
      },
    ],
  });
  assert.equal(
    multiView.coverageHint,
    "ค้นจากเสียงอ่าน อาจมีคำอื่นที่ออกเสียงเหมือนกัน หากไม่ตรง กด “แปลละเอียดด้วย AI”"
  );
});

test("Stage 3.7: Real shipped pack + Cache v2 integration — Cache v2 beats Dictionary for 食べる and Dictionary hit NEVER writes to Cache v2", async () => {
  const rawPack = fs.readFileSync(path.resolve("public/dictionaries/kotoba-starter-v1.json"), "utf-8");
  const sharedLocalStorage = makeMockLocalStorage();
  const sharedIdb = makeMockIndexedDb();

  const dictDbMod = loadTsModule("lib/dictionary-db.ts", {
    window: { localStorage: sharedLocalStorage, indexedDB: sharedIdb },
  });
  const cacheDbMod = loadTsModule("lib/translation-cache-db.ts", {
    window: { localStorage: sharedLocalStorage, indexedDB: sharedIdb },
  });

  const imp = await dictDbMod.importDictionaryPack(rawPack, { isBuiltIn: true });
  assert.equal(imp.ok, true);

  // Seed Cache v2 with a rich AI translation for 食べる
  await cacheDbMod.setCachedTranslationAsync(
    { text: "食べる", sourceLanguage: "Japanese", targetLanguage: "Thai", task: "translation", context: [], model: "", promptVersion: "v1" },
    {
      originalText: "食べる",
      reading: "たべる",
      translatedText: "รับประทานอาหาร (AI)",
      sourceLanguage: "Japanese",
      targetLanguage: "Thai",
    }
  );

  // 1. Cache v2 beats Local Dictionary for 食べる
  const hit1 = await lookupMod.resolveLocalTranslationLookupAsync({
    params: { text: "食べる", sourceLanguage: "Japanese", targetLanguage: "Thai", task: "translation", context: [], model: "", promptVersion: "v1" },
    savedTexts: [],
    getCachedAsync: cacheDbMod.getCachedTranslationAsync,
    lookupDictionaryAsync: dictDbMod.lookupLocalDictionaryAsync,
  });
  assert.equal(hit1?.source, "cache");
  assert.equal(hit1?.data.translatedText, "รับประทานอาหาร (AI)");

  // 2. Unseen word 図書館 hits Local Dictionary and NEVER writes into Cache v2
  const hit2 = await lookupMod.resolveLocalTranslationLookupAsync({
    params: { text: "図書館", sourceLanguage: "Japanese", targetLanguage: "Thai", task: "translation", context: [], model: "", promptVersion: "v1" },
    savedTexts: [],
    getCachedAsync: cacheDbMod.getCachedTranslationAsync,
    lookupDictionaryAsync: dictDbMod.lookupLocalDictionaryAsync,
  });
  assert.equal(hit2?.source, "dictionary");
  assert.equal(hit2?.data.translatedText, "ห้องสมุด");

  const cachedLibrary = await cacheDbMod.getCachedTranslationAsync({
    text: "図書館",
    sourceLanguage: "Japanese",
    targetLanguage: "Thai",
    task: "translation",
    context: [],
    model: "",
    promptVersion: "v1",
  });
  assert.equal(cachedLibrary, null);
});

test("Stage 3.8 / 5.3a: getLocalSourceLookupPolicy pure decision helper + /translation and /ocr wiring guard", () => {
  // Pure helper behavior
  assert.deepEqual(
    { ...lookupMod.getLocalSourceLookupPolicy({ forceRefresh: false, context: [] }) },
    { skipAllLocalSources: false, skipContextFreeSources: false }
  );
  assert.deepEqual(
    { ...lookupMod.getLocalSourceLookupPolicy({ forceRefresh: false, context: ["   ", ""] }) },
    { skipAllLocalSources: false, skipContextFreeSources: false }
  );
  assert.deepEqual(
    { ...lookupMod.getLocalSourceLookupPolicy({ forceRefresh: false, context: ["前の文"] }) },
    { skipAllLocalSources: false, skipContextFreeSources: true }
  );
  assert.deepEqual(
    { ...lookupMod.getLocalSourceLookupPolicy({ forceRefresh: true, context: [] }) },
    { skipAllLocalSources: true, skipContextFreeSources: true }
  );
  assert.deepEqual(
    { ...lookupMod.getLocalSourceLookupPolicy({ forceRefresh: true, context: ["前の文"] }) },
    { skipAllLocalSources: true, skipContextFreeSources: true }
  );

  // Small guard confirming both /translation and /ocr call the shared pure helper
  const translationSrc = [
    fs.readFileSync(path.resolve("app/translation/page.tsx"), "utf-8"),
    fs.readFileSync(path.resolve("hooks/useTranslationFlow.ts"), "utf-8"),
  ].join("\n");
  const ocrSrc = [
    fs.readFileSync(path.resolve("app/ocr/page.tsx"), "utf-8"),
    fs.readFileSync(path.resolve("hooks/useOcrFlow.ts"), "utf-8"),
  ].join("\n");
  assert.ok(translationSrc.includes("getLocalSourceLookupPolicy("));
  assert.ok(ocrSrc.includes("getLocalSourceLookupPolicy("));
});

// ─── Stage 3.5 Tests: Targeted Spot-Check Fixes & Saved Text Upgrade ─────────

test("Stage 3.5.1 (Fix 1): よかった/よくない/よくなかった/よくて resolve to single headword いい with no hint; exact/reading よい still works", async () => {
  const rawPack = fs.readFileSync(path.resolve("public/dictionaries/kotoba-starter-v1.json"), "utf-8");
  const idb = makeMockIndexedDb();
  const dbMod = loadTsModule("lib/dictionary-db.ts", {
    window: { localStorage: makeMockLocalStorage(), indexedDB: idb },
  });
  assert.equal((await dbMod.importDictionaryPack(rawPack, { isBuiltIn: true })).ok, true);

  for (const surface of ["よかった", "よくない", "よくなかった", "よくて"]) {
    const hit = await dbMod.lookupLocalDictionaryAsync({ text: surface, sourceLanguage: "Japanese" });
    assert.ok(hit, `Expected hit for ${surface}`);
    assert.equal(hit.entry.term, "いい", `Expected primary いい for ${surface}`);
    assert.equal(hit.meta.matchType, "deinflected");
    assert.equal(hit.alternates.length, 0, `Expected no alternates for ${surface}`);
    assert.equal(hit.meta.alternates.length, 0);
    const view = dictUiMod.buildDictionaryHitView(hit.meta);
    assert.equal(view.coverageHint, null, `Expected no coverageHint for ${surface}`);
    const mapped = dictCore.mapDictionaryHitToTranslationData(hit, surface);
    assert.equal(mapped.data.translatedText.includes("よい"), false);
    assert.equal(schemas.TranslationDataSchema.safeParse(mapped.data).success, true);
  }

  // Exact lookup of よい MUST still return よい
  const exactYoi = await dbMod.lookupLocalDictionaryAsync({ text: "よい", sourceLanguage: "Japanese" });
  assert.ok(exactYoi);
  assert.equal(exactYoi.entry.term, "よい");
  assert.equal(exactYoi.meta.matchType, "exact");
  assert.equal(exactYoi.alternates.length, 0);
  assert.equal(dictUiMod.buildDictionaryHitView(exactYoi.meta).coverageHint, null);

  // Reading lookup of よい (synthetic pack where only 良い with reading よい exists) still works
  const readingIdb = makeMockIndexedDb();
  const readingDb = loadTsModule("lib/dictionary-db.ts", {
    window: { localStorage: makeMockLocalStorage(), indexedDB: readingIdb },
  });
  await readingDb.importDictionaryPack(
    makePackFile("yoi-read-pack", [
      { term: "良い", reading: "よい", posTags: ["adj-i"], meanings: ["ดี (คันจิ)"] },
    ])
  );
  const readingYoi = await readingDb.lookupLocalDictionaryAsync({ text: "よい", sourceLanguage: "Japanese" });
  assert.ok(readingYoi);
  assert.equal(readingYoi.entry.term, "良い");
  assert.equal(readingYoi.meta.matchType, "reading");
});

test("Stage 3.5.2 (Fix 2): Kana-only exact match surfaces reading alternates (いる -> いる + 要る) while keeping non-kana and unchanged cases intact", async () => {
  const rawPack = fs.readFileSync(path.resolve("public/dictionaries/kotoba-starter-v1.json"), "utf-8");
  const idb = makeMockIndexedDb();
  const dbMod = loadTsModule("lib/dictionary-db.ts", {
    window: { localStorage: makeMockLocalStorage(), indexedDB: idb },
  });
  assert.equal((await dbMod.importDictionaryPack(rawPack, { isBuiltIn: true })).ok, true);

  // いる -> exact primary いる + reading alternate 要る, no duplicate, coverage hint shown
  const iru = await dbMod.lookupLocalDictionaryAsync({ text: "いる", sourceLanguage: "Japanese" });
  assert.ok(iru);
  assert.equal(iru.entry.term, "いる");
  assert.equal(iru.meta.matchType, "exact");
  assert.deepEqual(
    [...iru.alternates.map((a) => a.term)],
    ["要る"]
  );
  assert.equal(
    dictUiMod.buildDictionaryHitView(iru.meta).coverageHint,
    dictUiMod.DICTIONARY_COVERAGE_HINT
  );
  const mappedIru = dictCore.mapDictionaryHitToTranslationData(iru, "いる");
  assert.match(mappedIru.data.translatedText, /^いる: .+ \/ 要る: .+$/);

  // Unchanged homophone groups: はし, あめ, かみ, かき
  const expectedCounts = [
    ["はし", 3],
    ["あめ", 2],
    ["かみ", 3],
    ["かき", 2],
  ];
  for (const [surface, count] of expectedCounts) {
    const hit = await dbMod.lookupLocalDictionaryAsync({ text: surface, sourceLanguage: "Japanese" });
    assert.ok(hit);
    assert.equal(hit.meta.matchType, "reading");
    assert.equal(1 + hit.alternates.length, count, `Expected ${count} headwords for ${surface}`);
  }

  // Unchanged single-headword kana entries: ない, いい, ある -> no alternates, no hint
  for (const surface of ["ない", "いい", "ある"]) {
    const hit = await dbMod.lookupLocalDictionaryAsync({ text: surface, sourceLanguage: "Japanese" });
    assert.ok(hit);
    assert.equal(hit.entry.term, surface);
    assert.equal(hit.meta.matchType, "exact");
    assert.equal(hit.alternates.length, 0);
    assert.equal(dictUiMod.buildDictionaryHitView(hit.meta).coverageHint, null);
  }

  // Kanji exact match MUST NOT include reading alternates
  const kanjiIru = await dbMod.lookupLocalDictionaryAsync({ text: "要る", sourceLanguage: "Japanese" });
  assert.ok(kanjiIru);
  assert.equal(kanjiIru.entry.term, "要る");
  assert.equal(kanjiIru.meta.matchType, "exact");
  assert.equal(kanjiIru.alternates.length, 0);
  assert.equal(dictUiMod.buildDictionaryHitView(kanjiIru.meta).coverageHint, null);

  // Cap at 3 headwords total (1 exact + 2 reading alternates) and never duplicate primary
  const capHit = dictCore.rankAndGroupDictionaryMatches(
    [
      { entry: makeEntry({ term: "いる", reading: "いる", meanings: ["อยู่"] }), packName: "P", matchType: "exact", depth: 0, deinflectionSteps: [] },
      { entry: makeEntry({ term: "いる", reading: "いる", meanings: ["อยู่"] }), packName: "P", matchType: "reading", depth: 0, deinflectionSteps: [] },
      { entry: makeEntry({ term: "要る", reading: "いる", meanings: ["ต้องการ"], frequencyRank: 1 }), packName: "P", matchType: "reading", depth: 0, deinflectionSteps: [] },
      { entry: makeEntry({ term: "居る", reading: "いる", meanings: ["อาศัยอยู่"], frequencyRank: 2 }), packName: "P", matchType: "reading", depth: 0, deinflectionSteps: [] },
      { entry: makeEntry({ term: "射る", reading: "いる", meanings: ["ยิงธนู"], frequencyRank: 3 }), packName: "P", matchType: "reading", depth: 0, deinflectionSteps: [] },
    ],
    3,
    { surfaceIsKanaOnly: true }
  );
  assert.ok(capHit);
  assert.equal(capHit.entry.term, "いる");
  assert.deepEqual(
    [...capHit.alternates.map((a) => a.term)],
    ["要る", "居る"]
  );
});

test("Stage 3.5.3 (Fix 3): Deinflection pill lists all matched headwords (same steps & differing steps) and keeps single-headword unchanged", async () => {
  const rawPack = fs.readFileSync(path.resolve("public/dictionaries/kotoba-starter-v1.json"), "utf-8");
  const idb = makeMockIndexedDb();
  const dbMod = loadTsModule("lib/dictionary-db.ts", {
    window: { localStorage: makeMockLocalStorage(), indexedDB: idb },
  });
  assert.equal((await dbMod.importDictionaryPack(rawPack, { isBuiltIn: true })).ok, true);

  // Live きた -> 来る / 着る sharing the same step ("รูปอดีต")
  const kita = await dbMod.lookupLocalDictionaryAsync({ text: "きた", sourceLanguage: "Japanese" });
  assert.ok(kita);
  const kitaView = dictUiMod.buildDictionaryHitView(kita.meta);
  assert.equal(kitaView.deinflectionPill, "ผันจาก 来る / 着る · รูปอดีต");
  assert.equal(kitaView.coverageHint, dictUiMod.DICTIONARY_COVERAGE_HINT);

  // Differing steps across alternates -> format per headword with display-reversed steps
  const diffView = dictUiMod.buildDictionaryHitView({
    matchedTerm: "来る",
    matchedReading: "くる",
    partOfSpeech: "คำกริยา (กลุ่ม 3)",
    deinflectionSteps: ["รูปอดีต"],
    packId: "p",
    packName: "P",
    jlptLevel: "N5",
    isEnglishFallback: false,
    matchType: "deinflected",
    alternates: [
      {
        matchedTerm: "着る",
        matchedReading: "きる",
        partOfSpeech: "คำกริยา (Ichidan)",
        meanings: ["สวมใส่"],
        isEnglishFallback: false,
        jlptLevel: "N5",
        deinflectionSteps: ["รูปอดีต", "รูปให้กระทำ"],
      },
    ],
  });
  assert.equal(diffView.deinflectionPill, "ผันจาก 来る · รูปอดีต / 着る · รูปให้กระทำ · รูปอดีต");

  // Single-headword format remains unchanged
  const singleView = dictUiMod.buildDictionaryHitView({
    matchedTerm: "食べる",
    matchedReading: "たべる",
    partOfSpeech: "คำกริยา (Ichidan)",
    deinflectionSteps: ["รูปปฏิเสธอดีต"],
    packId: "p",
    packName: "P",
    jlptLevel: "N5",
    isEnglishFallback: false,
    matchType: "deinflected",
    alternates: [],
  });
  assert.equal(singleView.deinflectionPill, "ผันจาก 食べる (たべる) · รูปปฏิเสธอดีต");
});

test("Stage 3.5.4 (Fix 4): buildDictionaryHitView reverses multi-step chains stem-outward for display without changing jp-deinflect data order", async () => {
  const rawPack = fs.readFileSync(path.resolve("public/dictionaries/kotoba-starter-v1.json"), "utf-8");
  const idb = makeMockIndexedDb();
  const dbMod = loadTsModule("lib/dictionary-db.ts", {
    window: { localStorage: makeMockLocalStorage(), indexedDB: idb },
  });
  assert.equal((await dbMod.importDictionaryPack(rawPack, { isBuiltIn: true })).ok, true);

  // 見られた: data order stays outside-in, display pill reads stem-outward
  const mirareta = await dbMod.lookupLocalDictionaryAsync({ text: "見られた", sourceLanguage: "Japanese" });
  assert.ok(mirareta);
  assert.deepEqual([...mirareta.meta.deinflectionSteps], ["รูปอดีต", "รูปสามารถ/ถูกกระทำ"]);
  const miraretaView = dictUiMod.buildDictionaryHitView(mirareta.meta);
  assert.equal(miraretaView.deinflectionPill, "ผันจาก 見る (みる) · รูปสามารถ/ถูกกระทำ · รูปอดีต");
  // Must not mutate meta.deinflectionSteps in place
  assert.deepEqual([...mirareta.meta.deinflectionSteps], ["รูปอดีต", "รูปสามารถ/ถูกกระทำ"]);

  // 読ませた: data order stays outside-in, display pill reads stem-outward
  const yomaseta = await dbMod.lookupLocalDictionaryAsync({ text: "読ませた", sourceLanguage: "Japanese" });
  assert.ok(yomaseta);
  assert.deepEqual([...yomaseta.meta.deinflectionSteps], ["รูปอดีต", "รูปให้กระทำ"]);
  const yomasetaView = dictUiMod.buildDictionaryHitView(yomaseta.meta);
  assert.equal(yomasetaView.deinflectionPill, "ผันจาก 読む (よむ) · รูปให้กระทำ · รูปอดีต");
});

test("Stage 3.5.5 (Step 5): Saved Text upgrade path — savedFrom='dictionary' allows one-time AI upgrade and clears flag; unflagged entries stay fill-empty-only", () => {
  const storageMod = loadTsModule("lib/storage.ts", {
    window: { localStorage: makeMockLocalStorage() },
  });

  // 1. Save from dictionary hit -> persists savedFrom: "dictionary"
  const dictCreate = storageMod.saveSavedText({
    id: "st-dict-1",
    originalText: "食べなかった",
    reading: null,
    translatedSummary: "กิน · รับประทาน",
    sourceLanguage: "Japanese",
    result: {
      sourceLanguage: "Japanese",
      word: "食べなかった",
      reading: null,
      meaning: ["กิน · รับประทาน"],
      explanation: "",
      examples: [],
      relatedWords: [],
    },
    createdAt: "2026-01-01T00:00:00Z",
    savedFrom: "dictionary",
  });
  assert.equal(dictCreate.status, "created");
  assert.equal(dictCreate.entry.savedFrom, "dictionary");

  // 2. Re-saving another dictionary result does NOT overwrite or clear flag
  const dictAgain = storageMod.saveSavedText({
    id: "st-dict-2",
    originalText: "食べなかった",
    reading: null,
    translatedSummary: "ความหมายพจนานุกรมอื่น",
    sourceLanguage: "Japanese",
    result: {
      sourceLanguage: "Japanese",
      word: "食べなかった",
      reading: null,
      meaning: ["ความหมายพจนานุกรมอื่น"],
      explanation: "",
      examples: [],
      relatedWords: [],
    },
    createdAt: "2026-01-01T00:01:00Z",
    savedFrom: "dictionary",
  });
  assert.equal(dictAgain.status, "updated");
  assert.equal(dictAgain.entry.translatedSummary, "กิน · รับประทาน");
  assert.equal(dictAgain.entry.savedFrom, "dictionary");

  // 3. Saving a non-dictionary (AI) result upgrades translatedSummary, fills null reading, and clears savedFrom
  const aiUpgrade = storageMod.saveSavedText({
    id: "st-ai-1",
    originalText: "食べなかった",
    reading: "たべなかった",
    translatedSummary: "ไม่ได้กิน (AI)",
    sourceLanguage: "Japanese",
    result: {
      sourceLanguage: "Japanese",
      word: "食べなかった",
      reading: "たべなかった",
      meaning: ["ไม่ได้กิน (AI)"],
      explanation: "",
      examples: [],
      relatedWords: [],
    },
    createdAt: "2026-01-01T00:02:00Z",
  });
  assert.equal(aiUpgrade.status, "updated");
  assert.equal(aiUpgrade.entry.translatedSummary, "ไม่ได้กิน (AI)");
  assert.equal(aiUpgrade.entry.reading, "たべなかった");
  assert.deepEqual([...aiUpgrade.entry.result.meaning], ["ไม่ได้กิน (AI)"]);
  assert.equal(aiUpgrade.entry.savedFrom, undefined);

  // 4. Subsequent non-dictionary save after flag cleared preserves fill-empty-only protection
  const afterUpgrade = storageMod.saveSavedText({
    id: "st-ai-2",
    originalText: "食べなかった",
    reading: "たべなかった-override",
    translatedSummary: "คำแปลอื่นที่ห้ามทับ",
    sourceLanguage: "Japanese",
    result: {
      sourceLanguage: "Japanese",
      word: "食べなかった",
      reading: "たべなかった-override",
      meaning: ["คำแปลอื่นที่ห้ามทับ"],
      explanation: "",
      examples: [],
      relatedWords: [],
    },
    createdAt: "2026-01-01T00:03:00Z",
  });
  assert.equal(afterUpgrade.entry.translatedSummary, "ไม่ได้กิน (AI)");
  assert.equal(afterUpgrade.entry.reading, "たべなかった");

  // 5. Unflagged existing entry (normal/legacy) keeps strict fill-empty-only protection
  storageMod.saveSavedText({
    id: "st-normal-1",
    originalText: "図書館",
    reading: "としょかん",
    translatedSummary: "ห้องสมุด (ผู้ใช้แก้เอง)",
    sourceLanguage: "Japanese",
    result: {
      sourceLanguage: "Japanese",
      word: "図書館",
      reading: "としょかん",
      meaning: ["ห้องสมุด (ผู้ใช้แก้เอง)"],
      explanation: "",
      examples: [],
      relatedWords: [],
    },
    createdAt: "2026-01-01T00:00:00Z",
  });
  const normalUpdate = storageMod.saveSavedText({
    id: "st-normal-2",
    originalText: "図書館",
    reading: "override",
    translatedSummary: "ห้ามทับของเดิม",
    sourceLanguage: "Japanese",
    result: {
      sourceLanguage: "Japanese",
      word: "図書館",
      reading: "override",
      meaning: ["ห้ามทับของเดิม"],
      explanation: "",
      examples: [],
      relatedWords: [],
    },
    createdAt: "2026-01-01T00:01:00Z",
  });
  assert.equal(normalUpdate.entry.translatedSummary, "ห้องสมุด (ผู้ใช้แก้เอง)");
  assert.equal(normalUpdate.entry.reading, "としょかん");

  // 6. Verify both /translation and /ocr stamp savedFrom: "dictionary" on dictionary saves
  const translationSrc = [
    fs.readFileSync(path.resolve("app/translation/page.tsx"), "utf-8"),
    fs.readFileSync(path.resolve("hooks/useTranslationFlow.ts"), "utf-8"),
  ].join("\n");
  const ocrSrc = [
    fs.readFileSync(path.resolve("app/ocr/page.tsx"), "utf-8"),
    fs.readFileSync(path.resolve("hooks/useOcrFlow.ts"), "utf-8"),
  ].join("\n");
  assert.match(translationSrc, /translationSource === "dictionary" \? \{ savedFrom: "dictionary"/);
  assert.match(ocrSrc, /translationSource === "dictionary" \? \{ savedFrom: "dictionary"/);
});

// ─── Stage 4 Tests: SavedText Edit Audit, Schema v4, Cross-Pack Dedupe & Manager ─

const dictManager = loadTsModule("lib/dictionary-manager.ts");

test("Stage 4.1 (Step 0.5): Manual edit of a dictionary-saved SavedText clears savedFrom and blocks later AI overwrite; unedited still upgrades", () => {
  const storageMod = loadTsModule("lib/storage.ts", {
    window: { localStorage: makeMockLocalStorage() },
  });

  // (a) Create dictionary-saved entry, manually edit translatedSummary -> savedFrom cleared -> later AI save cannot overwrite
  const created1 = storageMod.saveSavedText({
    id: "st-edit-1",
    originalText: "食べる",
    reading: "たべる",
    translatedSummary: "กิน · รับประทาน",
    sourceLanguage: "Japanese",
    result: {
      sourceLanguage: "Japanese",
      word: "食べる",
      reading: "たべる",
      meaning: ["กิน · รับประทาน"],
      explanation: "",
      examples: [],
      relatedWords: [],
    },
    createdAt: "2026-01-01T00:00:00Z",
    savedFrom: "dictionary",
  });
  assert.equal(created1.entry.savedFrom, "dictionary");

  storageMod.updateSavedText("st-edit-1", { translatedSummary: "กิน (ผู้ใช้แก้เอง)" });
  const afterManualEdit = storageMod.getSavedTexts().find((e) => e.id === "st-edit-1");
  assert.equal(afterManualEdit.translatedSummary, "กิน (ผู้ใช้แก้เอง)");
  assert.equal(afterManualEdit.savedFrom, undefined);

  const laterAi1 = storageMod.saveSavedText({
    id: "st-ai-override-1",
    originalText: "食べる",
    reading: "たべる",
    translatedSummary: "รับประทาน (AI ห้ามทับ)",
    sourceLanguage: "Japanese",
    result: {
      sourceLanguage: "Japanese",
      word: "食べる",
      reading: "たべる",
      meaning: ["รับประทาน (AI ห้ามทับ)"],
      explanation: "",
      examples: [],
      relatedWords: [],
    },
    createdAt: "2026-01-01T00:05:00Z",
  });
  assert.equal(laterAi1.entry.translatedSummary, "กิน (ผู้ใช้แก้เอง)");

  // Manual edit via /saved originalText edit path also clears savedFrom
  storageMod.saveSavedText({
    id: "st-edit-2",
    originalText: "飲む",
    reading: "のむ",
    translatedSummary: "ดื่ม",
    sourceLanguage: "Japanese",
    result: {
      sourceLanguage: "Japanese",
      word: "飲む",
      reading: "のむ",
      meaning: ["ดื่ม"],
      explanation: "",
      examples: [],
      relatedWords: [],
    },
    createdAt: "2026-01-01T00:00:00Z",
    savedFrom: "dictionary",
  });
  storageMod.updateSavedText("st-edit-2", { originalText: "飲む", savedFrom: undefined });
  const afterOrigEdit = storageMod.getSavedTexts().find((e) => e.id === "st-edit-2");
  assert.equal(afterOrigEdit.savedFrom, undefined);
  const laterAi2 = storageMod.saveSavedText({
    id: "st-ai-override-2",
    originalText: "飲む",
    reading: "のむ",
    translatedSummary: "ดื่มน้ำ (AI ห้ามทับ)",
    sourceLanguage: "Japanese",
    result: {
      sourceLanguage: "Japanese",
      word: "飲む",
      reading: "のむ",
      meaning: ["ดื่มน้ำ (AI ห้ามทับ)"],
      explanation: "",
      examples: [],
      relatedWords: [],
    },
    createdAt: "2026-01-01T00:05:00Z",
  });
  assert.equal(laterAi2.entry.translatedSummary, "ดื่ม");

  // (b) Unedited dictionary-saved entry STILL upgrades on later AI save
  storageMod.saveSavedText({
    id: "st-unedited",
    originalText: "走る",
    reading: null,
    translatedSummary: "วิ่ง",
    sourceLanguage: "Japanese",
    result: {
      sourceLanguage: "Japanese",
      word: "走る",
      reading: null,
      meaning: ["วิ่ง"],
      explanation: "",
      examples: [],
      relatedWords: [],
    },
    createdAt: "2026-01-01T00:00:00Z",
    savedFrom: "dictionary",
  });
  const upgraded = storageMod.saveSavedText({
    id: "st-unedited-ai",
    originalText: "走る",
    reading: "はしる",
    translatedSummary: "วิ่ง (คำแปลละเอียดจาก AI)",
    sourceLanguage: "Japanese",
    result: {
      sourceLanguage: "Japanese",
      word: "走る",
      reading: "はしる",
      meaning: ["วิ่ง (คำแปลละเอียดจาก AI)"],
      explanation: "",
      examples: [],
      relatedWords: [],
    },
    createdAt: "2026-01-01T00:05:00Z",
  });
  assert.equal(upgraded.entry.translatedSummary, "วิ่ง (คำแปลละเอียดจาก AI)");
  assert.equal(upgraded.entry.reading, "はしる");
  assert.equal(upgraded.entry.savedFrom, undefined);

  // Verify app/saved/page.tsx saveEdit clears savedFrom
  const savedPageSrc = fs.readFileSync(path.resolve("app/saved/page.tsx"), "utf-8");
  assert.match(savedPageSrc, /updateSavedText\(id,\s*\{\s*originalText:\s*editDraft,\s*savedFrom:\s*undefined\s*\}\)/);
});

test("Stage 4.2 (Step 1): Schema additions — per-entry reviewStatus, pack priority & note validated; old v1 records remain compatible", async () => {
  const packWithReview = {
    format: "kotoba-dictionary-pack",
    version: 1,
    pack: {
      packId: "jmdict-core-test",
      name: "JMdict Core Test",
      version: "1.0.0",
      sourceLanguage: "Japanese",
      license: "CC BY-SA 4.0",
      attribution: "EDRDG JMdict",
      priority: 50,
      note: "JLPT levels are approximate and unofficial",
    },
    entries: [
      { term: "水", reading: "みず", posTags: ["noun"], meanings: ["น้ำ"], reviewStatus: "reviewed" },
      { term: "火", reading: "ひ", posTags: ["noun"], meanings: ["ไฟ"], reviewStatus: "ai-unreviewed" },
      { term: "木", reading: "き", posTags: ["noun"], meanings: ["ต้นไม้"] },
      // Invalid entry reviewStatus -> rejected/skipped
      { term: "土", reading: "つち", posTags: ["noun"], meanings: ["ดิน"], reviewStatus: "pending" },
      { term: "金", reading: "きん", posTags: ["noun"], meanings: ["ทอง"], reviewStatus: "unknown" },
    ],
  };

  const parsed = dictCore.parseDictionaryPackFile(packWithReview);
  assert.equal(parsed.ok, true);
  assert.equal(parsed.entries.length, 3);
  assert.equal(parsed.skippedCount, 2);
  assert.equal(parsed.errors.length, 2);
  assert.equal(parsed.entries[0].reviewStatus, "reviewed");
  assert.equal(parsed.entries[1].reviewStatus, "ai-unreviewed");
  assert.equal(parsed.entries[2].reviewStatus, undefined); // absent stays undefined
  assert.equal(parsed.meta.priority, 50);
  assert.equal(parsed.meta.note, "JLPT levels are approximate and unofficial");
  assert.equal(parsed.meta.reviewedCount, 1);
  assert.equal(parsed.meta.aiUnreviewedCount, 1);

  // Invalid pack priority / note rejected cleanly without throwing
  assert.equal(
    dictCore.parseDictionaryPackFile({
      ...packWithReview,
      pack: { ...packWithReview.pack, priority: "high" },
    }).ok,
    false
  );
  assert.equal(
    dictCore.parseDictionaryPackFile({
      ...packWithReview,
      pack: { ...packWithReview.pack, note: 12345 },
    }).ok,
    false
  );

  // Backward compatibility: pre-Stage-4 v1 pack record lacking priority/note/review counts still works
  const idb = makeMockIndexedDb();
  const dbMod = loadTsModule("lib/dictionary-db.ts", {
    window: { localStorage: makeMockLocalStorage(), indexedDB: idb },
  });
  const imp = await dbMod.importDictionaryPack(
    makePackFile("legacy-v1-pack", [{ term: "山", reading: "やま", posTags: ["noun"], meanings: ["ภูเขา"] }])
  );
  assert.equal(imp.ok, true);
  assert.equal(imp.meta.priority, 100); // default imported priority

  // Simulate old v1 record in IndexedDB without `priority` / `note` / review-count fields
  await new Promise((resolve, reject) => {
    const req = idb.open("kotoba-dictionary-db", 1);
    req.onsuccess = () => {
      const tx = req.result.transaction("packs", "readwrite");
      const store = tx.objectStore("packs");
      const getReq = store.get("legacy-v1-pack");
      getReq.onsuccess = () => {
        const legacyRec = { ...getReq.result };
        delete legacyRec.priority;
        store.put(legacyRec);
      };
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    };
    req.onerror = () => reject(req.error);
  });

  // Reload a fresh module instance against the same IndexedDB (simulating app upgrade)
  const dbModReloaded = loadTsModule("lib/dictionary-db.ts", {
    window: { localStorage: makeMockLocalStorage(), indexedDB: idb },
  });
  const listed = await dbModReloaded.listDictionaryPacks();
  const vms = dictManager.buildDictionaryPackViewModels(listed);
  assert.equal(vms[0].priority, 100);
  assert.equal(vms[0].note, null);
  assert.equal(vms[0].hasEntryReviewCounts, false);
  const hit = await dbModReloaded.lookupLocalDictionaryAsync({ text: "山", sourceLanguage: "Japanese" });
  assert.equal(hit?.entry.term, "山");
});

test("Stage 4.3 (Step 2): Cross-pack duplicate handling — lowest priority wins, alphabetical packId tie-break, no gloss merge, disabled ignored, homophone cap after dedupe", async () => {
  const idb = makeMockIndexedDb();
  const dbMod = loadTsModule("lib/dictionary-db.ts", {
    window: { localStorage: makeMockLocalStorage(), indexedDB: idb },
  });

  // Built-in starter (default priority 0) has 橋 (はし)
  await dbMod.importDictionaryPack(
    makePackFile("kotoba-starter-v1", [
      { term: "橋", reading: "はし", posTags: ["noun"], meanings: ["สะพาน (Starter)"] },
    ]),
    { isBuiltIn: true }
  );

  // Imported pack (default priority 100) ALSO has 橋 (はし) with better frequencyRank + 箸 + 端
  await dbMod.importDictionaryPack(
    makePackFile("jmdict-core-n5", [
      { term: "橋", reading: "はし", posTags: ["noun"], meanings: ["สะพาน (JMdict)"], frequencyRank: 1 },
      { term: "箸", reading: "はし", posTags: ["noun"], meanings: ["ตะเกียบ (JMdict)"], frequencyRank: 2 },
      { term: "端", reading: "はし", posTags: ["noun"], meanings: ["ขอบ (JMdict)"], frequencyRank: 3 },
    ])
  );

  // 1. Lowest priority (0 < 100) wins for 橋; glosses NOT merged; all 3 distinct homophones survive cap
  const hashi = await dbMod.lookupLocalDictionaryAsync({ text: "はし", sourceLanguage: "Japanese" });
  assert.ok(hashi);
  const allEntries = [hashi.entry, ...hashi.alternates];
  assert.equal(allEntries.length, 3);
  const bridge = allEntries.find((e) => e.term === "橋");
  assert.ok(bridge);
  assert.equal(bridge.packId, "kotoba-starter-v1");
  assert.deepEqual([...bridge.meanings], ["สะพาน (Starter)"]); // NOT merged with JMdict

  // 2. Disabling starter pack immediately switches 橋 to jmdict-core-n5 (disabled packs never participate)
  await dbMod.setDictionaryPackEnabled("kotoba-starter-v1", false);
  const hashiAfterDisable = await dbMod.lookupLocalDictionaryAsync({ text: "はし", sourceLanguage: "Japanese" });
  const bridgeAfterDisable = [hashiAfterDisable.entry, ...hashiAfterDisable.alternates].find(
    (e) => e.term === "橋"
  );
  assert.equal(bridgeAfterDisable.packId, "jmdict-core-n5");
  assert.deepEqual([...bridgeAfterDisable.meanings], ["สะพาน (JMdict)"]);

  // 3. Equal-priority tie-break: alphabetical packId ("pack-alpha" beats "pack-zeta" regardless of import order)
  await dbMod.importDictionaryPack(
    makePackFile(
      "pack-zeta",
      [{ term: "星", reading: "ほし", posTags: ["noun"], meanings: ["ดาว (Zeta)"] }],
      { priority: 50 }
    )
  );
  await dbMod.importDictionaryPack(
    makePackFile(
      "pack-alpha",
      [{ term: "星", reading: "ほし", posTags: ["noun"], meanings: ["ดาว (Alpha)"] }],
      { priority: 50 }
    )
  );
  const star = await dbMod.lookupLocalDictionaryAsync({ text: "星", sourceLanguage: "Japanese" });
  assert.ok(star);
  assert.equal(star.entry.packId, "pack-alpha");
  assert.deepEqual([...star.entry.meanings], ["ดาว (Alpha)"]);
  assert.equal(star.alternates.length, 0);
});

test("Stage 4.4 (Step 3): dictionary-manager preflight, import report builder, and pack view-models", () => {
  const validPackObj = makePackFile(
    "pack-new",
    [
      { term: "海", reading: "うみ", posTags: ["noun"], meanings: ["ทะเล"], reviewStatus: "reviewed" },
      { term: "空", reading: "そら", posTags: ["noun"], meanings: ["ท้องฟ้า"], reviewStatus: "ai-unreviewed" },
    ],
    { note: "JLPT levels are approximate and unofficial", priority: 20 }
  );
  const validText = JSON.stringify(validPackObj);

  // 1. Preflight: wrong extension
  const badExt = dictManager.preflightDictionaryImport({
    fileName: "dict.txt",
    fileSizeBytes: 100,
    existingPackIds: [],
  });
  assert.equal(badExt.ok, false);
  assert.equal(badExt.reason, "invalid-extension");

  // 2. Preflight: oversize (> 25 MB)
  const tooBig = dictManager.preflightDictionaryImport({
    fileName: "huge.json",
    fileSizeBytes: 26 * 1024 * 1024,
    existingPackIds: [],
  });
  assert.equal(tooBig.ok, false);
  assert.equal(tooBig.reason, "file-too-large");

  // 3. Preflight: over entry cap (> 50,000 entries)
  const overCapJson = JSON.stringify({
    ...validPackObj,
    entries: new Array(50_001).fill({ term: "あ", meanings: ["ก"] }),
  });
  const overCap = dictManager.preflightDictionaryImport({
    fileName: "overcap.json",
    fileSizeBytes: Buffer.byteLength(overCapJson, "utf8"),
    rawText: overCapJson,
    existingPackIds: [],
  });
  assert.equal(overCap.ok, false);
  assert.equal(overCap.reason, "too-many-entries");
  assert.equal(overCap.rejectedCount, 50_001);

  // 4. Preflight: packId collision requires explicit replace/cancel
  const collision = dictManager.preflightDictionaryImport({
    fileName: "pack-new.json",
    fileSizeBytes: Buffer.byteLength(validText, "utf8"),
    rawText: validText,
    existingPackIds: ["kotoba-starter-v1", "pack-new"],
  });
  assert.equal(collision.ok, true);
  assert.equal(collision.requiresReplaceConfirm, true);
  assert.equal(collision.existingPackId, "pack-new");

  // 5. Preflight: clean new pack
  const clean = dictManager.preflightDictionaryImport({
    fileName: "pack-new.json",
    fileSizeBytes: Buffer.byteLength(validText, "utf8"),
    rawText: validText,
    existingPackIds: ["kotoba-starter-v1"],
  });
  assert.equal(clean.ok, true);
  assert.equal(clean.requiresReplaceConfirm, false);

  // 6. Import report builder: counts + first N Thai error messages
  const reportOk = dictManager.buildDictionaryImportReport(
    {
      ok: true,
      packId: "pack-new",
      packName: "Test Pack",
      entryCount: 100,
      skippedCount: 7,
      duplicateCount: 2,
      errors: ["e1", "e2", "e3", "e4", "e5", "e6"],
    },
    3
  );
  assert.equal(reportOk.ok, true);
  assert.equal(reportOk.accepted, 100);
  assert.equal(reportOk.skipped, 7);
  assert.equal(reportOk.duplicateInFile, 2);
  assert.equal(reportOk.rejected, 0);
  assert.deepEqual([...reportOk.errors], ["e1", "e2", "e3"]);
  assert.equal(reportOk.totalErrorCount, 6);

  const reportFail = dictManager.buildDictionaryImportReport({
    ok: false,
    error: "ไฟล์พจนานุกรมมีขนาดใหญ่เกิน 25 MB",
    rejectedCount: 1,
  });
  assert.equal(reportFail.ok, false);
  assert.equal(reportFail.accepted, 0);
  assert.equal(reportFail.rejected, 1);
  assert.deepEqual([...reportFail.errors], ["ไฟล์พจนานุกรมมีขนาดใหญ่เกิน 25 MB"]);

  // 7. Pack view-models sorting + review counts + size label
  const vms = dictManager.buildDictionaryPackViewModels([
    {
      packId: "z-imported",
      name: "Z Pack",
      version: "1.0.0",
      sourceLanguage: "Japanese",
      entryCount: 200,
      approxBytes: 1024 * 50,
      license: "CC BY-SA 4.0",
      attribution: "JMdict",
      note: "JLPT levels are approximate",
      priority: 100,
      reviewedCount: 50,
      aiUnreviewedCount: 150,
      enabled: true,
      importedAt: 1,
      isBuiltIn: false,
    },
    {
      packId: "kotoba-starter-v1",
      name: "Starter",
      version: "1.0.0",
      sourceLanguage: "Japanese",
      entryCount: 572,
      approxBytes: 100_147,
      license: "Original work of the Kotoba project",
      attribution: "Kotoba Project",
      reviewStatus: "pending",
      enabled: true,
      importedAt: 1,
      isBuiltIn: true,
    },
  ]);
  assert.equal(vms[0].packId, "kotoba-starter-v1");
  assert.equal(vms[0].priority, 0);
  assert.equal(vms[0].hasEntryReviewCounts, false);
  assert.equal(vms[1].packId, "z-imported");
  assert.equal(vms[1].reviewedCount, 50);
  assert.equal(vms[1].aiUnreviewedCount, 150);
  assert.equal(vms[1].note, "JLPT levels are approximate");
  assert.equal(vms[1].sizeLabel, "50.0 KB");
  assert.equal(dictManager.formatDictionaryMegabytes(100_147), "0.10");
});

test("Stage 4.5 (Step 0 & Step 5): Real rebuilt starter pack (572 entries) parses with 0 errors, patches verified, 辛い readings present, and よかった/よくなかった stay single-headword", async () => {
  const packPath = path.resolve("public/dictionaries/kotoba-starter-v1.json");
  const rawJson = fs.readFileSync(packPath, "utf-8");

  const parsed = dictCore.parseDictionaryPackFile(rawJson);
  assert.equal(parsed.ok, true);
  assert.equal(parsed.entries.length, 572);
  assert.equal(parsed.skippedCount, 0);
  assert.equal(parsed.duplicateCount, 0);

  // Confirm both readings of 辛い exist in the rebuilt pack
  const tsuraiEntries = parsed.entries.filter((e) => e.term === "辛い");
  assert.deepEqual(
    [...tsuraiEntries.map((e) => e.reading)].sort(),
    ["からい", "つらい"]
  );

  const idb = makeMockIndexedDb();
  const dbMod = loadTsModule("lib/dictionary-db.ts", {
    window: { localStorage: makeMockLocalStorage(), indexedDB: idb },
  });
  const imp = await dbMod.importDictionaryPack(rawJson, { isBuiltIn: true });
  assert.equal(imp.ok, true);
  assert.equal(imp.meta.priority, 0);

  // Verify patched glosses live
  const zehi = await dbMod.lookupLocalDictionaryAsync({ text: "ぜひ", sourceLanguage: "Japanese" });
  assert.deepEqual([...zehi.entry.meanings], ["ยังไงก็ (อยาก/ขอให้)...", "ได้โปรด"]);
  const heru = await dbMod.lookupLocalDictionaryAsync({ text: "減る", sourceLanguage: "Japanese" });
  assert.deepEqual([...heru.entry.meanings], ["ลดลง", "น้อยลง"]);
  const komu = await dbMod.lookupLocalDictionaryAsync({ text: "混む", sourceLanguage: "Japanese" });
  assert.deepEqual([...komu.entry.meanings], ["แออัด", "คนเยอะ"]);

  // Verify both reading lookups of 辛い return their distinct entries
  const karaiHit = await dbMod.lookupLocalDictionaryAsync({ text: "からい", sourceLanguage: "Japanese" });
  assert.equal(karaiHit?.entry.term, "辛い");
  assert.equal(karaiHit?.entry.reading, "からい");
  assert.deepEqual([...karaiHit.entry.meanings], ["เผ็ด"]);

  const tsuraiHit = await dbMod.lookupLocalDictionaryAsync({ text: "つらい", sourceLanguage: "Japanese" });
  assert.equal(tsuraiHit?.entry.term, "辛い");
  assert.equal(tsuraiHit?.entry.reading, "つらい");
  assert.deepEqual([...tsuraiHit.entry.meanings], ["ลำบากใจ", "ทุกข์ทรมาน"]);

  // Verify よかった and よくなかった return ONE headword (いい) with no hint
  for (const s of ["よかった", "よくなかった"]) {
    const h = await dbMod.lookupLocalDictionaryAsync({ text: s, sourceLanguage: "Japanese" });
    assert.equal(h?.entry.term, "いい");
    assert.equal(h?.alternates.length, 0);
    assert.equal(dictUiMod.buildDictionaryHitView(h.meta).coverageHint, null);
  }
});

// ─── Stage 5 Tests: Heteronym Fix, Pill Polish & Test Hardening ───────────────

test("Stage 5.1 (Heteronym): 辛い surfaces both readings in final translatedText with reading=null and coverage hint; からい/つらい and homophones unchanged", async () => {
  const rawPack = fs.readFileSync(path.resolve("public/dictionaries/kotoba-starter-v1.json"), "utf-8");
  const idb = makeMockIndexedDb();
  const dbMod = loadTsModule("lib/dictionary-db.ts", {
    window: { localStorage: makeMockLocalStorage(), indexedDB: idb },
  });
  assert.equal((await dbMod.importDictionaryPack(rawPack, { isBuiltIn: true })).ok, true);

  // 1. Kanji input 辛い MUST show both readings inline, reading: null, and coverage hint
  const tsuraiKanji = await dbMod.lookupLocalDictionaryAsync({ text: "辛い", sourceLanguage: "Japanese" });
  assert.ok(tsuraiKanji);
  const mappedTsurai = dictCore.mapDictionaryHitToTranslationData(tsuraiKanji, "辛い");
  assert.equal(
    mappedTsurai.data.translatedText,
    "辛い (からい): เผ็ด / 辛い (つらい): ลำบากใจ, ทุกข์ทรมาน"
  );
  assert.equal(mappedTsurai.data.reading, null);
  assert.equal(tsuraiKanji.meta.matchType, "exact");
  assert.equal(tsuraiKanji.alternates.length, 1);
  assert.equal(schemas.TranslationDataSchema.safeParse(mappedTsurai.data).success, true);
  assert.equal(
    dictUiMod.buildDictionaryHitView(mappedTsurai.meta).coverageHint,
    dictUiMod.DICTIONARY_COVERAGE_HINT
  );

  // 2. Kana inputs からい and つらい still resolve to their single entry
  const karai = await dbMod.lookupLocalDictionaryAsync({ text: "からい", sourceLanguage: "Japanese" });
  assert.ok(karai);
  assert.equal(karai.alternates.length, 0);
  const mappedKarai = dictCore.mapDictionaryHitToTranslationData(karai, "からい");
  assert.equal(mappedKarai.data.translatedText, "เผ็ด");
  assert.equal(mappedKarai.data.reading, "からい");

  const tsuraiKana = await dbMod.lookupLocalDictionaryAsync({ text: "つらい", sourceLanguage: "Japanese" });
  assert.ok(tsuraiKana);
  assert.equal(tsuraiKana.alternates.length, 0);
  const mappedTsuraiKana = dictCore.mapDictionaryHitToTranslationData(tsuraiKana, "つらい");
  assert.equal(mappedTsuraiKana.data.translatedText, "ลำบากใจ · ทุกข์ทรมาน");
  assert.equal(mappedTsuraiKana.data.reading, "つらい");

  // 3. Re-check unchanged cases: いる/要る, はし, かみ, あつい, よかった
  const iru = await dbMod.lookupLocalDictionaryAsync({ text: "いる", sourceLanguage: "Japanese" });
  assert.deepEqual([iru.entry.term, ...iru.alternates.map((a) => a.term)], ["いる", "要る"]);

  const hashi = await dbMod.lookupLocalDictionaryAsync({ text: "はし", sourceLanguage: "Japanese" });
  assert.equal(1 + hashi.alternates.length, 3);
  assert.equal(dictCore.mapDictionaryHitToTranslationData(hashi, "はし").data.reading, "はし");

  const kami = await dbMod.lookupLocalDictionaryAsync({ text: "かみ", sourceLanguage: "Japanese" });
  assert.equal(1 + kami.alternates.length, 3);

  const atsui = await dbMod.lookupLocalDictionaryAsync({ text: "あつい", sourceLanguage: "Japanese" });
  assert.equal(1 + atsui.alternates.length, 3);
  assert.deepEqual(
    [atsui.entry.term, ...atsui.alternates.map((a) => a.term)].sort(),
    ["厚い", "暑い", "熱い"].sort()
  );

  const yokatta = await dbMod.lookupLocalDictionaryAsync({ text: "よかった", sourceLanguage: "Japanese" });
  assert.equal(yokatta.entry.term, "いい");
  assert.equal(yokatta.alternates.length, 0);
  assert.equal(dictUiMod.buildDictionaryHitView(yokatta.meta).coverageHint, null);

  // 4. Cap of 3 still holds when a single kanji has 4 distinct readings
  const fourReadings = dictCore.rankAndGroupDictionaryMatches([
    { entry: makeEntry({ term: "生", reading: "なま", meanings: ["ดิบ"], frequencyRank: 1 }), packName: "P", matchType: "exact", depth: 0, deinflectionSteps: [] },
    { entry: makeEntry({ term: "生", reading: "せい", meanings: ["ชีวิต"], frequencyRank: 2 }), packName: "P", matchType: "exact", depth: 0, deinflectionSteps: [] },
    { entry: makeEntry({ term: "生", reading: "しょう", meanings: ["ตลอดชีวิต"], frequencyRank: 3 }), packName: "P", matchType: "exact", depth: 0, deinflectionSteps: [] },
    { entry: makeEntry({ term: "生", reading: "き", meanings: ["บริสุทธิ์"], frequencyRank: 4 }), packName: "P", matchType: "exact", depth: 0, deinflectionSteps: [] },
  ]);
  assert.equal(1 + fourReadings.alternates.length, 3);
});

test("Stage 5.2 (Pill polish): buildDictionaryHitView omits redundant reading when matchedReading equals matchedTerm", async () => {
  const rawPack = fs.readFileSync(path.resolve("public/dictionaries/kotoba-starter-v1.json"), "utf-8");
  const idb = makeMockIndexedDb();
  const dbMod = loadTsModule("lib/dictionary-db.ts", {
    window: { localStorage: makeMockLocalStorage(), indexedDB: idb },
  });
  assert.equal((await dbMod.importDictionaryPack(rawPack, { isBuiltIn: true })).ok, true);

  // きれいだった -> matchedTerm === matchedReading === "きれい" -> omit parentheses
  const kireidatta = await dbMod.lookupLocalDictionaryAsync({ text: "きれいだった", sourceLanguage: "Japanese" });
  assert.ok(kireidatta);
  assert.equal(
    dictUiMod.buildDictionaryHitView(kireidatta.meta).deinflectionPill,
    "ผันจาก きれい · รูปอดีต"
  );

  // ありません -> matchedTerm === matchedReading === "ある" -> omit parentheses
  const arimasen = await dbMod.lookupLocalDictionaryAsync({ text: "ありません", sourceLanguage: "Japanese" });
  assert.ok(arimasen);
  assert.equal(
    dictUiMod.buildDictionaryHitView(arimasen.meta).deinflectionPill,
    "ผันจาก ある · รูปปฏิเสธสุภาพ"
  );

  // Kanji headword with distinct reading keeps parentheses
  const tabenakatta = await dbMod.lookupLocalDictionaryAsync({ text: "食べなかった", sourceLanguage: "Japanese" });
  assert.ok(tabenakatta);
  assert.equal(
    dictUiMod.buildDictionaryHitView(tabenakatta.meta).deinflectionPill,
    "ผันจาก 食べる (たべる) · รูปปฏิเสธอดีต"
  );
});

test("Stage 5.3 (3b): updateSavedText preserves savedFrom on deep-analysis attach with unchanged reading, and clears only on real user edits", () => {
  const storageMod = loadTsModule("lib/storage.ts", {
    window: { localStorage: makeMockLocalStorage() },
  });

  // 1. Dictionary-saved entry with reading "たべる"
  storageMod.saveSavedText({
    id: "st-da-1",
    originalText: "食べる",
    reading: "たべる",
    translatedSummary: "กิน · รับประทาน",
    sourceLanguage: "Japanese",
    result: {
      sourceLanguage: "Japanese",
      word: "食べる",
      reading: "たべる",
      meaning: ["กิน · รับประทาน"],
      explanation: "",
      examples: [],
      relatedWords: [],
    },
    createdAt: "2026-01-01T00:00:00Z",
    savedFrom: "dictionary",
  });

  // Attach deep analysis with UNCHANGED reading -> savedFrom MUST stay "dictionary"
  storageMod.updateSavedText("st-da-1", {
    result: {
      sourceLanguage: "Japanese",
      word: "食べる",
      reading: "たべる",
      meaning: ["กิน", "รับประทาน"],
      explanation: "คำกริยากลุ่ม 2 (Ichidan)",
      examples: [],
      relatedWords: [],
    },
    reading: "たべる",
  });
  const afterDeepAttach = storageMod.getSavedTexts().find((e) => e.id === "st-da-1");
  assert.equal(afterDeepAttach.savedFrom, "dictionary");

  // Later AI save still upgrades translatedSummary because user never edited it
  const aiUpgraded = storageMod.saveSavedText({
    id: "st-da-ai",
    originalText: "食べる",
    reading: "たべる",
    translatedSummary: "รับประทานอาหาร (AI)",
    sourceLanguage: "Japanese",
    result: {
      sourceLanguage: "Japanese",
      word: "食べる",
      reading: "たべる",
      meaning: ["รับประทานอาหาร (AI)"],
      explanation: "",
      examples: [],
      relatedWords: [],
    },
    createdAt: "2026-01-01T00:02:00Z",
  });
  assert.equal(aiUpgraded.entry.translatedSummary, "รับประทานอาหาร (AI)");
  assert.equal(aiUpgraded.entry.savedFrom, undefined);
  // Deep analysis attached earlier is also preserved
  assert.equal(aiUpgraded.entry.result.explanation, "คำกริยากลุ่ม 2 (Ichidan)");

  // 2. Real user edit of reading / originalText / translatedSummary DOES clear savedFrom
  for (const [id, word, patch] of [
    ["st-u-1", "歩く", { reading: "あるく (แก้)" }],
    ["st-u-2", "泳ぐ", { translatedSummary: "ว่ายน้ำ (แก้เอง)" }],
    ["st-u-3", "書く", { originalText: "書く！" }],
  ]) {
    storageMod.saveSavedText({
      id,
      originalText: word,
      reading: "r0",
      translatedSummary: "s0",
      sourceLanguage: "Japanese",
      result: {
        sourceLanguage: "Japanese",
        word,
        reading: "r0",
        meaning: ["s0"],
        explanation: "",
        examples: [],
        relatedWords: [],
      },
      createdAt: "2026-01-01T00:00:00Z",
      savedFrom: "dictionary",
    });
    storageMod.updateSavedText(id, patch);
    const updated = storageMod.getSavedTexts().find((e) => e.id === id);
    assert.equal(updated.savedFrom, undefined, `Expected savedFrom cleared for ${id}`);
  }
});

test("Stage 5.4 (3c): importDictionaryPack rejects >25 MB files and >50,000-entry packs BEFORE opening IndexedDB or writing anything", async () => {
  const idb = makeMockIndexedDb();
  const dbMod = loadTsModule("lib/dictionary-db.ts", {
    window: { localStorage: makeMockLocalStorage(), indexedDB: idb },
  });

  // 1. Oversize string (> 25 MB)
  const oversizeStr = "{" + " ".repeat(25 * 1024 * 1024 + 64) + "}";
  const resSize = await dbMod.importDictionaryPack(oversizeStr);
  assert.equal(resSize.ok, false);
  assert.match(resSize.error, /25 MB/);
  assert.equal(idb._stats().openCount, 0);
  assert.equal(idb._stats().entryWriteTxCount, 0);
  assert.equal(idb._getEntryCount(), 0);

  // 2. Over entry cap (50,001 entries) passed as object (also below 25 MB)
  const overEntryPack = makePackFile(
    "over-50k",
    new Array(50_001).fill({ term: "あ", reading: "あ", meanings: ["ก"] })
  );
  const resCap = await dbMod.importDictionaryPack(overEntryPack);
  assert.equal(resCap.ok, false);
  assert.match(resCap.error, /50,000/);
  assert.equal(idb._stats().openCount, 0);
  assert.equal(idb._stats().entryWriteTxCount, 0);
  assert.equal(idb._getEntryCount(), 0);
});

test("Stage 5.5 (3d): Synthetic 20,000-entry pack parses and chunk-imports cleanly on mock DB with wall-clock timing", async (t) => {
  const TOTAL = 20_000;
  const entries = new Array(TOTAL);
  for (let i = 0; i < TOTAL; i++) {
    // Use unique kana-based terms/readings so every entry has a distinct canonical ID and is JP-eligible.
    const digits = String(i).padStart(5, "0");
    const kanaDigits = digits
      .split("")
      .map((d) => "あいうえおかきくけこ"[Number(d)])
      .join("");
    entries[i] = {
      term: `語${kanaDigits}`,
      reading: `ご${kanaDigits}`,
      posTags: ["noun"],
      meanings: [`ความหมายที่ ${i}`],
      reviewStatus: i % 2 === 0 ? "reviewed" : "ai-unreviewed",
    };
  }

  const packFile = makePackFile("synthetic-20k", entries, {
    name: "Synthetic 20k Benchmark Pack",
    note: "Generated in memory for Stage 5 scale test",
    priority: 100,
  });
  const packJson = JSON.stringify(packFile);
  const byteSize = Buffer.byteLength(packJson, "utf8");

  const tParse0 = performance.now();
  const parsed = dictCore.parseDictionaryPackFile(packJson);
  const parseMs = performance.now() - tParse0;

  assert.equal(parsed.ok, true);
  assert.equal(parsed.entries.length, TOTAL);
  assert.equal(parsed.skippedCount, 0);
  assert.equal(parsed.duplicateCount, 0);
  assert.equal(parsed.meta.reviewedCount, 10_000);
  assert.equal(parsed.meta.aiUnreviewedCount, 10_000);

  const idb = makeMockIndexedDb();
  const dbMod = loadTsModule("lib/dictionary-db.ts", {
    window: { localStorage: makeMockLocalStorage(), indexedDB: idb },
  });

  const progressCalls = [];
  const tImport0 = performance.now();
  const imported = await dbMod.importDictionaryPack(packJson, {
    onProgress: (written, total) => progressCalls.push([written, total]),
  });
  const importMs = performance.now() - tImport0;

  assert.equal(imported.ok, true);
  assert.equal(imported.entryCount, TOTAL);
  assert.equal(imported.skippedCount, 0);
  assert.equal(imported.duplicateCount, 0);
  assert.equal(progressCalls[0][0], 0);
  assert.equal(progressCalls.at(-1)[0], TOTAL);
  assert.equal(progressCalls.at(-1)[1], TOTAL);
  assert.equal(progressCalls.length, Math.ceil(TOTAL / 250) + 1);

  // Verify indexed lookup accuracy at start, middle, and end of the 20,000 entries
  for (const idx of [0, 10_000, 19_999]) {
    const target = entries[idx];
    const hit = await dbMod.lookupLocalDictionaryAsync({
      text: target.term,
      sourceLanguage: "Japanese",
    });
    assert.ok(hit, `Expected hit for synthetic entry #${idx}`);
    assert.equal(hit.entry.term, target.term);
    assert.deepEqual([...hit.entry.meanings], target.meanings);
  }

  t.diagnostic(
    `[Stage 5.5 20k synthetic pack] size=${(byteSize / (1024 * 1024)).toFixed(2)} MB, parse=${parseMs.toFixed(1)}ms, chunkedImport(mockIDB)=${importMs.toFixed(1)}ms (mock DB timing, not real IndexedDB)`
  );
});
