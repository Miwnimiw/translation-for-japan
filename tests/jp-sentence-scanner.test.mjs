import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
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
      structuredClone,
      queueMicrotask,
      ...contextExtras,
    };
    vm.runInNewContext(transpiled.outputText, sandbox);
    return mod.exports;
  }

  return compileAndRun(fullPath);
}

const scanner = loadTsModule("lib/jp-sentence-scanner.ts");

function makePack(overrides = {}) {
  return {
    packId: overrides.packId ?? "starter-v1",
    name: overrides.name ?? "Kotoba Starter",
    version: "1.0.0",
    sourceLanguage: "Japanese",
    entryCount: 100,
    approxBytes: 1024,
    license: "MIT",
    attribution: "test",
    enabled: true,
    importedAt: Date.now(),
    isBuiltIn: true,
    priority: overrides.priority ?? 100,
  };
}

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
    partOfSpeech:
      overrides.partOfSpeech === undefined ? "คำกริยา (Ichidan)" : overrides.partOfSpeech,
    posTags: overrides.posTags,
    meanings: overrides.meanings ?? ["กิน", "รับประทาน"],
    englishGloss: overrides.englishGloss,
    jlptLevel: overrides.jlptLevel ?? "N5",
    frequencyRank: overrides.frequencyRank,
  };
}

function buildTables(entries, packs = [makePack()]) {
  const rowsByTerm = new Map();
  const rowsByReading = new Map();
  const enabledPacks = new Map();
  for (const p of packs) {
    if (p.enabled) enabledPacks.set(p.packId, p);
  }
  for (const e of entries) {
    const tList = rowsByTerm.get(e.normalizedTerm) ?? [];
    tList.push(e);
    rowsByTerm.set(e.normalizedTerm, tList);
    if (e.normalizedReading) {
      const rList = rowsByReading.get(e.normalizedReading) ?? [];
      rList.push(e);
      rowsByReading.set(e.normalizedReading, rList);
    }
  }
  return { rowsByTerm, rowsByReading, enabledPacks };
}

test("shouldScanJapaneseSentence gates language, single-word dictionary hits, and length", () => {
  assert.equal(scanner.shouldScanJapaneseSentence("昨日寿司を食べた。", "Japanese"), true);
  assert.equal(scanner.shouldScanJapaneseSentence("食べちゃった", "Japanese"), true);
  assert.equal(scanner.shouldScanJapaneseSentence("はい。", "Japanese"), true);

  assert.equal(
    scanner.shouldScanJapaneseSentence("昨日寿司を食べた。", "Japanese", {
      isSingleWordDictionaryHit: true,
    }),
    false
  );
  assert.equal(scanner.shouldScanJapaneseSentence("Hello world!", "English"), false);
  assert.equal(scanner.shouldScanJapaneseSentence("Hello world!", "Japanese"), false);
  assert.equal(scanner.shouldScanJapaneseSentence("食", "Japanese"), false);
  assert.equal(scanner.shouldScanJapaneseSentence("   ", "Japanese"), false);
});

test("scanJapaneseSentenceWithTables uses greedy longest-match so compounds beat single kanji", () => {
  const tables = buildTables([
    makeEntry({ term: "図書館", reading: "としょかん", partOfSpeech: "คำนาม", posTags: ["n"], meanings: ["ห้องสมุด"] }),
    makeEntry({ term: "図", reading: "ず", partOfSpeech: "คำนาม", posTags: ["n"], meanings: ["ภาพวาด"] }),
    makeEntry({ term: "書", reading: "しょ", partOfSpeech: "คำนาม", posTags: ["n"], meanings: ["หนังสือ"] }),
    makeEntry({ term: "行く", reading: "いく", partOfSpeech: "คำกริยา", posTags: ["v5k"], meanings: ["ไป"] }),
  ]);

  const res = scanner.scanJapaneseSentenceWithTables("図書館へ行った。", tables);
  assert.deepEqual(
    Array.from(res.words, (w) => ({ surface: w.surface, term: w.matchedTerm })),
    [
      { surface: "図書館", term: "図書館" },
      { surface: "行った", term: "行く" },
    ]
  );
  assert.equal(res.words[0].start, 0);
  assert.equal(res.words[0].end, 3);
  assert.equal(res.words[1].start, 4);
  assert.equal(res.words[1].end, 7);
});

test("scanJapaneseSentenceWithTables resolves conjugated verbs, colloquial contractions, and noun+copula", () => {
  const tables = buildTables([
    makeEntry({ term: "昨日", reading: "きのう", partOfSpeech: "คำนาม", posTags: ["n"], meanings: ["เมื่อวาน"] }),
    makeEntry({ term: "友達", reading: "ともだち", partOfSpeech: "คำนาม", posTags: ["n"], meanings: ["เพื่อน"] }),
    makeEntry({ term: "寿司", reading: "すし", partOfSpeech: "คำนาม", posTags: ["n"], meanings: ["ซูชิ"] }),
    makeEntry({ term: "食べる", reading: "たべる", partOfSpeech: "คำกริยา (Ichidan)", posTags: ["v1"], meanings: ["กิน"] }),
    makeEntry({ term: "学生", reading: "がくせい", partOfSpeech: "คำนาม", posTags: ["n"], meanings: ["นักเรียน"] }),
    makeEntry({ term: "頃", reading: "ころ", partOfSpeech: "คำนาม", posTags: ["n"], meanings: ["ช่วงเวลา"] }),
    makeEntry({ term: "思い出す", reading: "おもいだす", partOfSpeech: "คำกริยา", posTags: ["v5s"], meanings: ["นึกออก", "จำได้"] }),
    makeEntry({ term: "明日", reading: "あした", partOfSpeech: "คำนาม", posTags: ["n"], meanings: ["พรุ่งนี้"] }),
    makeEntry({ term: "学校", reading: "がっこう", partOfSpeech: "คำนาม", posTags: ["n"], meanings: ["โรงเรียน"] }),
    makeEntry({ term: "行く", reading: "いく", partOfSpeech: "คำกริยา", posTags: ["v5k"], meanings: ["ไป"] }),
  ]);

  // Sentence 1: colloquial 〜ちゃった
  const r1 = scanner.scanJapaneseSentenceWithTables("昨日友達と寿司を食べちゃった。", tables);
  assert.deepEqual(
    Array.from(r1.words, (w) => w.matchedTerm),
    ["昨日", "友達", "寿司", "食べる"]
  );
  const ate = r1.words.find((w) => w.matchedTerm === "食べる");
  assert.equal(ate.surface, "食べちゃった");
  assert.equal(ate.matchType, "deinflected");
  assert.ok(ate.deinflectionLabel && ate.deinflectionLabel.includes("·"), `Expected chained Thai label, got ${ate.deinflectionLabel}`);

  // Sentence 2: Noun + copula past + godan past
  const r2 = scanner.scanJapaneseSentenceWithTables("学生だった頃を思い出した。", tables);
  assert.deepEqual(
    Array.from(r2.words, (w) => ({ surface: w.surface, term: w.matchedTerm })),
    [
      { surface: "学生だった", term: "学生" },
      { surface: "頃", term: "頃" },
      { surface: "思い出した", term: "思い出す" },
    ]
  );

  // Sentence 3: なければならない polite chain
  const r3 = scanner.scanJapaneseSentenceWithTables("明日は学校に行かなければなりません。", tables);
  assert.deepEqual(
    Array.from(r3.words, (w) => w.matchedTerm),
    ["明日", "学校", "行く"]
  );
});

test("scanJapaneseSentenceWithTables filters single-char hiragana noise and pure-particle entries", () => {
  const tables = buildTables([
    makeEntry({ term: "手", reading: "て", partOfSpeech: "คำนาม", posTags: ["n"], meanings: ["มือ"] }),
    makeEntry({ term: "胃", reading: "い", partOfSpeech: "คำนาม", posTags: ["n"], meanings: ["กระเพาะ"] }),
    makeEntry({ term: "は", reading: "は", partOfSpeech: "คำช่วย", posTags: ["particle"], meanings: ["(ชี้หัวเรื่อง)"] }),
    makeEntry({ term: "から", reading: "から", partOfSpeech: "คำช่วย", posTags: ["particle"], meanings: ["จาก", "เพราะว่า"] }),
    makeEntry({ term: "猫", reading: "ねこ", partOfSpeech: "คำนาม", posTags: ["n"], meanings: ["แมว"] }),
  ]);

  const res = scanner.scanJapaneseSentenceWithTables("猫はていから", tables);
  assert.deepEqual(
    Array.from(res.words, (w) => w.matchedTerm),
    ["猫"]
  );
});

test("scanJapaneseSentenceWithTables deduplicates repeated lexemes, skips mixed ASCII, and marks >240 truncation", () => {
  const tables = buildTables([
    makeEntry({ term: "猫", reading: "ねこ", partOfSpeech: "คำนาม", posTags: ["n"], meanings: ["แมว"] }),
    makeEntry({ term: "犬", reading: "いぬ", partOfSpeech: "คำนาม", posTags: ["n"], meanings: ["สุนัข"] }),
  ]);

  const mixed = scanner.scanJapaneseSentenceWithTables("猫と123 English 犬と猫!", tables);
  assert.deepEqual(
    Array.from(mixed.words, (w) => w.matchedTerm),
    ["猫", "犬"]
  );
  assert.equal(mixed.truncated, false);

  const longInput = "猫".repeat(260);
  const longRes = scanner.scanJapaneseSentenceWithTables(longInput, tables);
  assert.equal(longRes.truncated, true);
  assert.equal(longRes.scannedLength, scanner.SENTENCE_SCAN_MAX_LENGTH);
  assert.equal(longRes.words.length, 1);
});

// ─── End-to-End IndexedDB Batch Scanner Test against Real Starter Pack ────────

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
  };
}

function makeMockIndexedDb() {
  const databases = new Map();
  let readonlyEntryTxCount = 0;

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
        if (mode === "readonly" && names.includes("entries")) {
          readonlyEntryTxCount += 1;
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
                if (typeof this.oncomplete === "function") this.oncomplete();
              });
            }
          },
          objectStore(storeName) {
            const storeData = stores.get(storeName);
            const makeReq = (executor) => {
              const req = { result: undefined, onsuccess: null, onerror: null };
              tx._pending += 1;
              queueMicrotask(() => {
                try {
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
            return {
              get(k) {
                return makeReq(() => {
                  const v = storeData.records.get(k);
                  return v === undefined ? undefined : structuredClone(v);
                });
              },
              getAll() {
                return makeReq(() => Array.from(storeData.records.values()).map((v) => structuredClone(v)));
              },
              put(val) {
                return makeReq(() => {
                  const k = val[storeData.keyPath];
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
                        if (rec[prop] === matchVal) out.push(structuredClone(rec));
                      }
                      return out;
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
    };
  }

  return {
    indexedDB: {
      open(name) {
        const req = {
          result: null,
          error: null,
          onupgradeneeded: null,
          onsuccess: null,
          onerror: null,
          onblocked: null,
        };
        queueMicrotask(() => {
          let db = databases.get(name);
          const isNew = !db;
          if (!db) {
            db = createDatabase(name);
            databases.set(name, db);
          }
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
    },
    getReadonlyEntryTxCount: () => readonlyEntryTxCount,
    resetReadonlyEntryTxCount: () => {
      readonlyEntryTxCount = 0;
    },
  };
}

test("scanJapaneseSentenceAsync scans real starter pack in one readonly transaction without mutating telemetry", async () => {
  const starterJson = JSON.parse(
    fs.readFileSync(path.resolve("public/dictionaries/kotoba-starter-v1.json"), "utf-8")
  );
  const localStorage = makeMockLocalStorage();
  const mockIdb = makeMockIndexedDb();
  const win = {
    localStorage,
    indexedDB: mockIdb.indexedDB,
    addEventListener() {},
  };

  const dictDb = loadTsModule("lib/dictionary-db.ts", {
    window: win,
    indexedDB: mockIdb.indexedDB,
    fetch: async () => ({
      ok: true,
      json: async () => starterJson,
    }),
  });

  const importRes = await dictDb.importDictionaryPack(starterJson, { isBuiltIn: true });
  assert.equal(importRes.ok, true);

  mockIdb.resetReadonlyEntryTxCount();
  const scanRes = await dictDb.scanJapaneseSentenceAsync("昨日友達と学校に行って、寿司を食べなかった。");
  assert.ok(scanRes, "Expected scan result");
  assert.equal(mockIdb.getReadonlyEntryTxCount(), 1, "Must open exactly ONE readonly entries transaction");

  const terms = scanRes.words.map((w) => w.matchedTerm);
  assert.ok(terms.includes("学校"), `Expected 学校 in ${JSON.stringify(terms)}`);
  assert.ok(terms.includes("行く"), `Expected 行く in ${JSON.stringify(terms)}`);
  assert.ok(terms.includes("食べる"), `Expected 食べる in ${JSON.stringify(terms)}`);

  // Telemetry must remain untouched by sentence scanner
  const stats = await dictDb.getDictionaryStats();
  assert.equal(stats.totalHits, 0);

  // Disabled dictionary fast exit
  dictDb.setDictionaryEnabled(false);
  mockIdb.resetReadonlyEntryTxCount();
  const disabledRes = await dictDb.scanJapaneseSentenceAsync("学校に行った。");
  assert.equal(disabledRes, null);
  assert.equal(mockIdb.getReadonlyEntryTxCount(), 0);
});

test("UI wiring mounts SentenceWordsPanel on Translation and OCR pages with single-word guard and Flashcard duplicate handling", () => {
  const translationPage = fs.readFileSync(path.resolve("app/translation/page.tsx"), "utf-8");
  const ocrPage = fs.readFileSync(path.resolve("app/ocr/page.tsx"), "utf-8");
  const panelSource = fs.readFileSync(path.resolve("components/SentenceWordsPanel.tsx"), "utf-8");

  for (const [label, src] of [
    ["app/translation/page.tsx", translationPage],
    ["app/ocr/page.tsx", ocrPage],
  ]) {
    assert.ok(src.includes("SentenceWordsPanel"), `${label} must import and render SentenceWordsPanel`);
    assert.ok(
      src.includes('isSingleWordDictionaryHit={flow.translationSource === "dictionary"}'),
      `${label} must pass single-word dictionary guard to SentenceWordsPanel`
    );
    assert.ok(
      src.indexOf("<SentenceWordsPanel") < src.indexOf("<GrammarMatchPanel"),
      `${label} must place SentenceWordsPanel above GrammarMatchPanel`
    );
  }

  assert.ok(panelSource.includes("scanJapaneseSentenceAsync"));
  assert.ok(panelSource.includes("saveVocabulary"));
  assert.ok(panelSource.includes("addFlashcard"));
  assert.ok(panelSource.includes("allowDuplicate: true"));
});
