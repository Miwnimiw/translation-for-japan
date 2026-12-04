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
      ...contextExtras,
    };
    vm.runInNewContext(transpiled.outputText, sandbox);
    return mod.exports;
  }

  return compileAndRun(fullPath);
}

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

/**
 * Lightweight in-memory IndexedDB mock implementing the subset used by
 * `lib/translation-cache-db.ts` (object stores, indexes, get/put/delete/clear/count/openCursor).
 */
function makeMockIndexedDb() {
  const databases = new Map();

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
      transaction(storeNames) {
        const names = Array.isArray(storeNames) ? storeNames : [storeNames];
        const tx = {
          oncomplete: null,
          onerror: null,
          onabort: null,
          error: null,
          _pending: 0,
          _scheduledComplete: false,
          _maybeComplete() {
            if (this._pending === 0 && !this._scheduledComplete) {
              this._scheduledComplete = true;
              queueMicrotask(() => {
                if (this._pending === 0 && typeof this.oncomplete === "function") {
                  this.oncomplete();
                } else {
                  this._scheduledComplete = false;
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
                  req.result = executor();
                  if (typeof req.onsuccess === "function") req.onsuccess();
                } catch (err) {
                  tx.error = err;
                  if (typeof req.onerror === "function") req.onerror();
                  if (typeof tx.onerror === "function") tx.onerror();
                } finally {
                  tx._pending -= 1;
                  tx._maybeComplete();
                }
              });
              return req;
            };

            const runCursor = (getSortedKeys) => {
              const req = { result: null, onsuccess: null, onerror: null };
              const keys = getSortedKeys();
              let idx = 0;

              const step = () => {
                tx._pending += 1;
                queueMicrotask(() => {
                  try {
                    if (idx >= keys.length) {
                      req.result = null;
                      if (typeof req.onsuccess === "function") req.onsuccess();
                    } else {
                      const currentKey = keys[idx];
                      const currentVal = storeData.records.get(currentKey);
                      idx += 1;
                      if (currentVal === undefined) {
                        tx._pending -= 1;
                        step();
                        return;
                      }
                      req.result = {
                        key: currentKey,
                        value: structuredClone(currentVal),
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
                    tx._maybeComplete();
                  }
                });
              };

              step();
              return req;
            };

            return {
              get(k) {
                return makeReq(() => {
                  const val = storeData.records.get(k);
                  return val === undefined ? undefined : structuredClone(val);
                });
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
              openCursor(_range = null, direction = "next") {
                return runCursor(() => {
                  const keys = Array.from(storeData.records.keys());
                  return direction === "prev" ? keys.reverse() : keys;
                });
              },
              index(indexName) {
                const prop = storeData.indexes.get(indexName);
                return {
                  openCursor(_range = null, direction = "next") {
                    return runCursor(() => {
                      const entries = Array.from(storeData.records.entries());
                      entries.sort(([, a], [, b]) => {
                        const av = a[prop];
                        const bv = b[prop];
                        if (av === bv) return 0;
                        return av < bv ? -1 : 1;
                      });
                      if (direction === "prev") entries.reverse();
                      return entries.map(([k]) => k);
                    });
                  },
                };
              },
            };
          },
        };
        queueMicrotask(() => tx._maybeComplete());
        return tx;
      },
    };
  }

  return {
    open(name) {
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
  };
}

const cacheCore = loadTsModule("lib/translation-cache.ts");
const lookupMod = loadTsModule("lib/translation-lookup.ts");

function makeSampleEntry(overrides = {}) {
  const text = overrides.text ?? "食べる";
  const sourceLanguage = overrides.sourceLanguage ?? "Japanese";
  const targetLanguage = overrides.targetLanguage ?? "Thai";
  const task = overrides.task ?? "translation";
  const context = overrides.context ?? [];
  const model = overrides.model ?? "";
  const promptVersion = overrides.promptVersion ?? "v1";

  const key = cacheCore.buildTranslationCacheKey({
    text,
    sourceLanguage,
    targetLanguage,
    task,
    context,
    model,
    promptVersion,
  });

  return {
    key,
    text,
    translation: overrides.translation ?? {
      originalText: text,
      reading: "たべる",
      translatedText: "กิน",
      sourceLanguage: sourceLanguage === "English" ? "English" : "Japanese",
      targetLanguage: "Thai",
    },
    sourceLanguage,
    targetLanguage,
    task,
    context,
    model,
    promptVersion,
    createdAt: overrides.createdAt ?? 1_700_000_000_000,
    lastUsedAt: overrides.lastUsedAt ?? 1_700_000_000_000,
    ...(overrides.hitCount !== undefined ? { hitCount: overrides.hitCount } : {}),
  };
}

test("TTL expiration boundary: ttlDays=0 never expires; exact boundary expires", () => {
  const createdAt = 1_700_000_000_000;
  const DAY = 86_400_000;

  assert.equal(cacheCore.isTranslationCacheEntryExpired({ createdAt }, 0, createdAt + 365 * DAY), false);
  assert.equal(cacheCore.isTranslationCacheEntryExpired({ createdAt }, 30, createdAt + 30 * DAY - 1), false);
  assert.equal(cacheCore.isTranslationCacheEntryExpired({ createdAt }, 30, createdAt + 30 * DAY), true);
  assert.equal(cacheCore.isTranslationCacheEntryExpired({ createdAt: Number.NaN }, 30, createdAt), true);
});

test("normalizeTranslationCacheConfig validates allowed presets and safely defaults invalid inputs", () => {
  assert.deepEqual(
    { ...cacheCore.normalizeTranslationCacheConfig(null) },
    { maxEntries: 5000, ttlDays: 0 }
  );
  assert.deepEqual(
    { ...cacheCore.normalizeTranslationCacheConfig({ maxEntries: 10000, ttlDays: 90 }) },
    { maxEntries: 10000, ttlDays: 90 }
  );
  assert.deepEqual(
    { ...cacheCore.normalizeTranslationCacheConfig({ maxEntries: 999999, ttlDays: -5 }) },
    { maxEntries: 5000, ttlDays: 0 }
  );
});

test("estimateUtf8Bytes accurately measures ASCII, Thai, Japanese, and emoji", () => {
  assert.equal(cacheCore.estimateUtf8Bytes("abc"), Buffer.byteLength("abc", "utf8"));
  assert.equal(cacheCore.estimateUtf8Bytes("กินข้าว"), Buffer.byteLength("กินข้าว", "utf8"));
  assert.equal(cacheCore.estimateUtf8Bytes("日本語テスト"), Buffer.byteLength("日本語テスト", "utf8"));
  assert.equal(cacheCore.estimateUtf8Bytes("🍣🚀"), Buffer.byteLength("🍣🚀", "utf8"));
});

test("Export / Import roundtrip recomputes canonical keys, skips corrupt items, and rejects invalid formats", () => {
  const e1 = makeSampleEntry({ text: "食べる", createdAt: 1000, lastUsedAt: 1000, hitCount: 3 });
  const e2 = makeSampleEntry({
    text: "hello",
    sourceLanguage: "English",
    translation: {
      originalText: "hello",
      reading: null,
      translatedText: "สวัสดี",
      sourceLanguage: "English",
      targetLanguage: "Thai",
    },
    createdAt: 2000,
    lastUsedAt: 2000,
  });

  const exported = cacheCore.buildTranslationCacheExportPayload([e1, e2], 5000);
  assert.equal(exported.format, "kotoba-translation-cache");
  assert.equal(exported.version, 1);
  assert.equal(exported.entryCount, 2);

  // Poison key on e1 + inject a corrupt entry + inject a newer duplicate of e1
  const poisoned = {
    ...exported,
    entries: [
      { ...e1, key: "POISONED_KEY" },
      { ...e1, createdAt: 3000, hitCount: 5, translation: { ...e1.translation, translatedText: "รับประทาน" } },
      { bad: true },
      e2,
    ],
  };

  const parsed = cacheCore.parseTranslationCacheImportPayload(poisoned);
  assert.equal(parsed.ok, true);
  assert.equal(parsed.skippedCount, 1);
  assert.equal(parsed.entries.length, 2);

  const restoredE1 = parsed.entries.find((e) => e.text === "食べる");
  assert.equal(restoredE1.key, e1.key); // canonical key restored
  assert.equal(restoredE1.translation.translatedText, "รับประทาน"); // newer createdAt won
  assert.equal(restoredE1.hitCount, 5);

  const badFormat = cacheCore.parseTranslationCacheImportPayload({ format: "wrong", version: 1, entries: [] });
  assert.equal(badFormat.ok, false);
  const badVersion = cacheCore.parseTranslationCacheImportPayload({
    format: "kotoba-translation-cache",
    version: 99,
    entries: [],
  });
  assert.equal(badVersion.ok, false);
});

test("mergeTranslationCacheEntries prefers newer createdAt, is idempotent on hitCount, and enforces LRU maxEntries", () => {
  const oldA = makeSampleEntry({ text: "A", createdAt: 100, lastUsedAt: 100, hitCount: 4 });
  const oldB = makeSampleEntry({ text: "B", createdAt: 200, lastUsedAt: 500, hitCount: 2 });

  const newerA = makeSampleEntry({
    text: "A",
    createdAt: 300,
    lastUsedAt: 300,
    hitCount: 1,
    translation: { ...oldA.translation, translatedText: "เอ-ใหม่" },
  });
  const olderB = makeSampleEntry({
    text: "B",
    createdAt: 150,
    lastUsedAt: 150,
    hitCount: 6,
    translation: { ...oldB.translation, translatedText: "บี-เก่า" },
  });
  const newC = makeSampleEntry({ text: "C", createdAt: 400, lastUsedAt: 600, hitCount: 0 });

  const merged = cacheCore.mergeTranslationCacheEntries([oldA, oldB], [newerA, olderB, newC], 2);
  assert.equal(merged.added, 1);
  assert.equal(merged.updated, 1);
  assert.equal(merged.keptExisting, 1);
  // Capacity = 2: A (lastUsedAt 300) evicted; B (500) and C (600) remain
  assert.equal(merged.entries.length, 2);
  const keptB = merged.entries.find((e) => e.text === "B");
  assert.equal(keptB.translation.translatedText, "กิน"); // olderB did not overwrite
  assert.equal(keptB.hitCount, 6); // Math.max(2, 6)
});

test("filterAndPaginateCacheEntries searches text/translation/reading, filters language/task, and sorts MRU first", () => {
  const e1 = makeSampleEntry({ text: "食べる", lastUsedAt: 100, task: "translation" });
  const e2 = makeSampleEntry({ text: "飲む", lastUsedAt: 300, task: "vocabulary", translation: { ...e1.translation, originalText: "飲む", reading: "のむ", translatedText: "ดื่ม" } });
  const e3 = makeSampleEntry({ text: "apple", sourceLanguage: "English", lastUsedAt: 200, translation: { originalText: "apple", reading: null, translatedText: "แอปเปิล", sourceLanguage: "English", targetLanguage: "Thai" } });

  const allPage = cacheCore.filterAndPaginateCacheEntries([e1, e2, e3], { page: 1, pageSize: 2 });
  assert.equal(allPage.totalMatched, 3);
  assert.equal(allPage.totalPages, 2);
  assert.deepEqual(
    allPage.items.map((e) => e.text),
    ["飲む", "apple"]
  );

  const searchReading = cacheCore.filterAndPaginateCacheEntries([e1, e2, e3], { search: "のむ" });
  assert.equal(searchReading.totalMatched, 1);
  assert.equal(searchReading.items[0].text, "飲む");

  const vocabOnly = cacheCore.filterAndPaginateCacheEntries([e1, e2, e3], { task: "vocabulary" });
  assert.equal(vocabOnly.totalMatched, 1);
  assert.equal(vocabOnly.items[0].text, "飲む");
});

test("resolveLocalTranslationLookupAsync preserves Saved->Japanese->English->auto order and safe-defaults on store errors", async () => {
  const probeOrder = [];
  const hitAuto = makeSampleEntry({ text: "テスト", sourceLanguage: "auto" });

  const res = await lookupMod.resolveLocalTranslationLookupAsync({
    params: {
      text: "テスト",
      sourceLanguage: "auto",
      targetLanguage: "Thai",
      task: "translation",
      context: [],
      model: "",
      promptVersion: "v1",
    },
    savedTexts: [],
    getCachedAsync: async (p) => {
      probeOrder.push(p.sourceLanguage);
      if (p.sourceLanguage === "Japanese") throw new Error("transient IDB error");
      if (p.sourceLanguage === "auto") return hitAuto;
      return null;
    },
  });

  assert.deepEqual(probeOrder, ["Japanese", "English", "auto"]);
  assert.equal(res?.source, "cache");
  assert.equal(res?.data.translatedText, "กิน");

  const allFail = await lookupMod.resolveLocalTranslationLookupAsync({
    params: { text: "テスト", sourceLanguage: "Japanese" },
    savedTexts: [],
    getCachedAsync: async () => {
      throw new Error("boom");
    },
  });
  assert.equal(allFail, null);
});

test("IndexedDB cache DB: migrates legacy v1 localStorage, tracks hits, enforces LRU, exports/imports, and clears", async () => {
  const legacyEntry = makeSampleEntry({ text: "猫", createdAt: 1000, lastUsedAt: 1000 });
  const localStorage = makeMockLocalStorage({
    "kotoba.translationCache.v1": JSON.stringify([legacyEntry]),
  });
  const indexedDB = makeMockIndexedDb();

  const dbMod = loadTsModule("lib/translation-cache-db.ts", {
    window: { localStorage, indexedDB },
  });

  // 1. Lookup triggers migration from localStorage -> IndexedDB and removes legacy key
  const migratedHit = await dbMod.getCachedTranslationAsync({
    text: "猫",
    sourceLanguage: "Japanese",
    targetLanguage: "Thai",
    task: "translation",
    context: [],
    model: "",
    promptVersion: "v1",
  });
  assert.ok(migratedHit);
  assert.equal(migratedHit.text, "猫");
  assert.equal(migratedHit.hitCount, 1);
  assert.equal(localStorage.getItem("kotoba.translationCache.v1"), null);

  // Wait a microtask for background hitCount/stats persistence
  await new Promise((r) => setTimeout(r, 20));
  const stats1 = await dbMod.getTranslationCacheStatsAsync();
  assert.equal(stats1.storageBackend, "indexeddb");
  assert.equal(stats1.entryCount, 1);
  assert.equal(stats1.totalHits, 1);
  assert.ok(stats1.approxBytes > 0);

  // 2. Write new entry + list + delete single entry
  await dbMod.setCachedTranslationAsync(
    { text: "犬", sourceLanguage: "Japanese" },
    {
      originalText: "犬",
      reading: "いぬ",
      translatedText: "สุนัข",
      sourceLanguage: "Japanese",
      targetLanguage: "Thai",
    }
  );
  const page = await dbMod.listCachedTranslationsAsync({ search: "สุนัข" });
  assert.equal(page.totalMatched, 1);
  assert.equal(page.items[0].text, "犬");

  // 3. Export -> Clear -> Import roundtrip
  const exported = await dbMod.exportTranslationCacheJsonAsync();
  assert.equal(exported.entryCount, 2);

  await dbMod.clearTranslationCacheAsync();
  const afterClear = await dbMod.getTranslationCacheStatsAsync();
  assert.equal(afterClear.entryCount, 0);
  assert.equal(afterClear.totalHits, 1); // cumulative API saves preserved on normal cache clear

  const imported = await dbMod.importTranslationCacheJsonAsync(exported.json);
  assert.equal(imported.ok, true);
  assert.equal(imported.added, 2);
  assert.equal(imported.totalEntries, 2);

  // 4. Delete single key
  const dogKey = cacheCore.buildTranslationCacheKey({ text: "犬", sourceLanguage: "Japanese" });
  const deleted = await dbMod.deleteCachedTranslationByKeyAsync(dogKey);
  assert.equal(deleted, true);
  const statsAfterDel = await dbMod.getTranslationCacheStatsAsync();
  assert.equal(statsAfterDel.entryCount, 1);

  // 5. Clear with resetStats wipes stats too
  await dbMod.clearTranslationCacheAsync({ resetStats: true });
  const statsAfterReset = await dbMod.getTranslationCacheStatsAsync();
  assert.equal(statsAfterReset.entryCount, 0);
  assert.equal(statsAfterReset.totalHits, 0);
});

test("IndexedDB cache DB gracefully falls back to localStorage when indexedDB is unavailable", async () => {
  const localStorage = makeMockLocalStorage();
  const dbMod = loadTsModule("lib/translation-cache-db.ts", {
    window: { localStorage }, // no indexedDB
  });

  await dbMod.setCachedTranslationAsync(
    { text: "水", sourceLanguage: "Japanese" },
    {
      originalText: "水",
      reading: "みず",
      translatedText: "น้ำ",
      sourceLanguage: "Japanese",
      targetLanguage: "Thai",
    }
  );

  const hit = await dbMod.getCachedTranslationAsync({ text: "水", sourceLanguage: "Japanese" });
  assert.ok(hit);
  assert.equal(hit.translation.translatedText, "น้ำ");

  const stats = await dbMod.getTranslationCacheStatsAsync();
  assert.equal(stats.storageBackend, "localstorage");
  assert.equal(stats.entryCount, 1);
  assert.equal(stats.totalHits, 1);
});
