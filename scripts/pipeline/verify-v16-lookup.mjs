/**
 * Kotoba JMdict Pipeline — Phase 1.6 (Section B.4):
 * Real Lookup & Deinflection Safety Verification Script (NO edits to lib/ or tests/).
 *
 * Loads the real `lib/dictionary-core.ts`, `lib/dictionary-db.ts`, `lib/jp-deinflect.ts`,
 * and `lib/en-lemmatize.ts` via `loadRepoTsModule` with an in-memory mock IndexedDB,
 * imports real v16 entries for single-character particles (が, は, を, に, の) and
 * adnominals (この, その), and proves:
 *   1. All single-character particles (が, は, を, に, の) are found by `lookupLocalDictionaryAsync`.
 *   2. Adnominals (この, その) are found by `lookupLocalDictionaryAsync`.
 *   3. A particle is NEVER produced by a deinflection rule (both via real `lookupLocalDictionaryAsync`
 *      on inflected-looking probes AND exhaustively via `isDictionaryPosCompatible` across all
 *      inflecting `requiredPos` values).
 */

import fs from "node:fs";
import path from "node:path";
import assert from "node:assert/strict";
import vm from "node:vm";
import { createRequire } from "node:module";
import { DATA_OUT_DIR, PACK_ATTRIBUTION, PACK_LICENSE, ROOT_DIR } from "./shared.mjs";

const require = createRequire(import.meta.url);
const ts = require("typescript");

function createMockIndexedDB() {
  const databases = new Map();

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
  function extractKey(record, keyPath) {
    return record?.[keyPath];
  }

  class MockObjectStore {
    constructor(def) {
      this.def = def;
      this.indexNames = { contains: (n) => def.indexes.has(n) };
    }
    createIndex(name, keyPath, options = {}) {
      this.def.indexes.set(name, { name, keyPath, unique: Boolean(options.unique) });
      return this.index(name);
    }
    put(value) {
      const req = makeReq();
      const key = extractKey(value, this.def.keyPath);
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
      const out = query === undefined ? all : all.filter((r) => extractKey(r, this.def.keyPath) === query);
      fireSuccess(req, out);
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
            const k = extractKey(rec, idxDef.keyPath);
            if (query === undefined || k === query) out.push(structuredClone(rec));
          }
          fireSuccess(req, out);
          return req;
        },
        openCursor(query) {
          const req = makeReq();
          const entries = [];
          for (const [pk, rec] of records.entries()) {
            const k = extractKey(rec, idxDef.keyPath);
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
        const db = new MockDatabase(def);
        req.result = db;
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

function loadDictModulesInBrowserSandbox() {
  const storageMap = new Map();
  const mockLocalStorage = {
    getItem: (k) => (storageMap.has(k) ? storageMap.get(k) : null),
    setItem: (k, v) => storageMap.set(k, String(v)),
    removeItem: (k) => storageMap.delete(k),
  };
  const mockIdb = createMockIndexedDB();
  const mockWindow = {
    indexedDB: mockIdb,
    localStorage: mockLocalStorage,
    addEventListener() {},
    removeEventListener() {},
    setTimeout,
    clearTimeout,
  };

  const cache = new Map();
  function compileAndRun(absPath) {
    if (cache.has(absPath)) return cache.get(absPath).exports;
    const source = fs.readFileSync(absPath, "utf-8");
    const transpiled = ts.transpileModule(source, {
      compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020 },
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
      setTimeout,
      clearTimeout,
      queueMicrotask,
      Promise,
      window: mockWindow,
      localStorage: mockLocalStorage,
      document: { visibilityState: "visible", addEventListener() {} },
      fetch: async () => ({ ok: false, status: 404 }),
    };
    vm.runInNewContext(transpiled.outputText, sandbox);
    return mod.exports;
  }

  return {
    dictCore: compileAndRun(path.resolve(ROOT_DIR, "lib/dictionary-core.ts")),
    dictDb: compileAndRun(path.resolve(ROOT_DIR, "lib/dictionary-db.ts")),
    jpDeinflect: compileAndRun(path.resolve(ROOT_DIR, "lib/jp-deinflect.ts")),
  };
}

async function main() {
  // Collect real v16 entries from the newly built pools
  const pools = [
    JSON.parse(fs.readFileSync(path.join(DATA_OUT_DIR, "pool-core-1-v16.json"), "utf-8")).entries,
    JSON.parse(fs.readFileSync(path.join(DATA_OUT_DIR, "pool-core-2-v16.json"), "utf-8")).entries,
    JSON.parse(fs.readFileSync(path.join(DATA_OUT_DIR, "pool-core-3-v16.json"), "utf-8")).entries,
  ].flat();

  const targetParticles = ["が", "は", "を", "に", "の"];
  const targetAdnominals = ["この", "その"];

  const selectedEntries = [];
  const missingFromPools = [];
  for (const t of [...targetParticles, ...targetAdnominals]) {
    const found = pools.filter((e) => e.term === t && e.reading === t);
    if (found.length === 0) {
      missingFromPools.push(t);
    } else {
      selectedEntries.push(...found);
    }
  }

  assert.equal(
    missingFromPools.length,
    0,
    `Expected all probe particles/adnominals in v16 pools, missing: ${missingFromPools.join(", ")}`
  );

  const { dictCore, dictDb } = loadDictModulesInBrowserSandbox();

  // Import test pack containing the real v16 entries
  const packFile = {
    format: "kotoba-dictionary-pack",
    version: 1,
    pack: {
      packId: "kotoba-v16-lookup-test",
      name: "Kotoba v16 Lookup Test Pack",
      version: "1.0.0",
      sourceLanguage: "Japanese",
      license: PACK_LICENSE,
      attribution: PACK_ATTRIBUTION,
      priority: 100,
    },
    entries: selectedEntries.map((e) => ({
      term: e.term,
      reading: e.reading,
      partOfSpeech: e.partOfSpeech,
      posTags: e.posTags,
      englishGloss: e.englishGloss,
      frequencyRank: e.frequencyRank,
      reviewStatus: e.reviewStatus,
    })),
  };

  const importRes = await dictDb.importDictionaryPack(packFile, { replaceExisting: true });
  assert.equal(importRes.ok, true, `Import failed: ${importRes.error}`);

  // 1. Verify single-character particles (が, は, を, に, の) are found via exact lookup
  const particleLookupResults = [];
  for (const p of targetParticles) {
    const hit = await dictDb.lookupLocalDictionaryAsync({
      text: p,
      sourceLanguage: "Japanese",
      task: "translation",
      context: [],
    });
    assert.ok(hit, `Expected hit for particle "${p}"`);
    assert.equal(hit.meta.matchedTerm, p);
    assert.equal(hit.meta.matchType, "exact");
    assert.equal(hit.entry.posTags?.[0], "particle");
    particleLookupResults.push({
      input: p,
      matchedTerm: hit.meta.matchedTerm,
      posTag: hit.entry.posTags?.[0],
      matchType: hit.meta.matchType,
      englishGloss0: hit.entry.englishGloss?.[0],
    });
  }

  // 2. Verify adnominals (この, その) are found via exact lookup
  const adnominalLookupResults = [];
  for (const a of targetAdnominals) {
    const hit = await dictDb.lookupLocalDictionaryAsync({
      text: a,
      sourceLanguage: "Japanese",
      task: "translation",
      context: [],
    });
    assert.ok(hit, `Expected hit for adnominal "${a}"`);
    assert.equal(hit.meta.matchedTerm, a);
    assert.equal(hit.meta.matchType, "exact");
    assert.equal(hit.entry.posTags?.[0], "adnominal");
    adnominalLookupResults.push({
      input: a,
      matchedTerm: hit.meta.matchedTerm,
      posTag: hit.entry.posTags?.[0],
      matchType: hit.meta.matchType,
      englishGloss0: hit.entry.englishGloss?.[0],
    });
  }

  // 3. Verify a particle is NEVER produced by ANY deinflection rule
  const allInflectingRequiredPos = [
    "v1", "v5", "v5u", "v5k", "v5g", "v5s", "v5t", "v5n", "v5b", "v5m", "v5r",
    "vk", "vs", "adj-i", "adj-na", "verb", "noun", "noun-or-verb", "adj", "adv",
  ];
  for (const reqPos of allInflectingRequiredPos) {
    const compat = dictCore.isDictionaryPosCompatible(
      { partOfSpeech: "คำช่วย", posTags: ["particle"] },
      reqPos
    );
    assert.equal(
      compat,
      false,
      `Particle must NEVER be POS-compatible with deinflection requiredPos="${reqPos}"`
    );
  }

  // Also test realistic inflected-looking inputs whose stem could strip down to a particle (e.g. がった, はない, をした, にない, のだった, がない, はだった, でした)
  const deinflectProbes = [
    "がった", "がない", "がだった", "はった", "はない", "はだった",
    "をした", "をない", "をだった", "にった", "にない", "にだった",
    "のった", "のない", "のだった", "はじゃない", "のじゃない",
  ];
  for (const probe of deinflectProbes) {
    const hit = await dictDb.lookupLocalDictionaryAsync({
      text: probe,
      sourceLanguage: "Japanese",
      task: "translation",
      context: [],
    });
    assert.equal(
      hit,
      null,
      `Deinflection probe "${probe}" unexpectedly hit particle entry: ${hit?.meta?.matchedTerm}`
    );
  }

  console.log("[verify-v16-lookup] ALL ASSERTIONS PASSED!");
  console.log("  Particles found:", JSON.stringify(particleLookupResults));
  console.log("  Adnominals found:", JSON.stringify(adnominalLookupResults));
  console.log(
    `  Particle deinflection guard: 0/20 inflecting requiredPos compatible, 0/${deinflectProbes.length} inflected probes hit a particle.`
  );
}

main().catch((err) => {
  console.error("[verify-v16-lookup] FAILED:", err);
  process.exit(1);
});
