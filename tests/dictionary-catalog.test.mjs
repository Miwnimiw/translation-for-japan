import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import zlib from "node:zlib";
import vm from "node:vm";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";

const require = createRequire(import.meta.url);
const ts = require("typescript");

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT_DIR = path.resolve(__dirname, "..");

function loadTsModule(relPath) {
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

    const fn = vm.runInThisContext(
      `(function(exports, require, module, __filename, __dirname){\n${transpiled.outputText}\n})`
    );
    fn(mod.exports, localRequire, mod, absPath, path.dirname(absPath));
    return mod.exports;
  }

  return compileAndRun(fullPath);
}

test("DOWNLOADABLE_DICTIONARY_PACKS maps 1-to-1 to valid .json.gz packs and blocks traversal slugs", () => {
  const catalog = loadTsModule("lib/dictionary-catalog.ts");
  const dictCore = loadTsModule("lib/dictionary-core.ts");

  assert.equal(catalog.DOWNLOADABLE_DICTIONARY_PACKS.length, 5);
  assert.equal(catalog.TOTAL_DOWNLOADABLE_PACK_ENTRIES, 227_829);

  // Security: traversal & unknown slugs must return null
  for (const bad of ["", "../v16-all", "v16-all.json.gz", "..\\ext1", "unknown", null, undefined]) {
    assert.equal(catalog.getDownloadablePackBySlug(bad), null);
  }

  const packsDir = path.join(ROOT_DIR, "public", "dictionaries", "packs");
  for (const item of catalog.DOWNLOADABLE_DICTIONARY_PACKS) {
    assert.equal(catalog.getDownloadablePackBySlug(item.slug)?.packId, item.packId);
    const gzPath = path.join(packsDir, item.gzFileName);
    assert.ok(fs.existsSync(gzPath), `Missing gzipped pack: ${gzPath}`);

    const gzBuf = fs.readFileSync(gzPath);
    const rawJson = zlib.gunzipSync(gzBuf).toString("utf8");
    const parsed = JSON.parse(rawJson);
    assert.equal(parsed.pack?.packId, item.packId);
    assert.equal(parsed.entries?.length, item.entryCount);

    // Quick schema check on v16-all (full parse verified by build-dictionary-catalog.mjs for all 5)
    if (item.slug === "v16-all") {
      const checked = dictCore.parseDictionaryPackFile(parsed);
      assert.equal(checked.ok, true);
      assert.equal(checked.entries.length, 27_829);
      assert.equal(checked.skippedCount, 0);
      assert.equal(checked.duplicateCount, 0);
    }
  }
});

test("SettingsPanel and DictionaryManagerModal wire Download Pack button and auto-install flow", () => {
  const panelSrc = fs.readFileSync(path.join(ROOT_DIR, "components", "SettingsPanel.tsx"), "utf8");
  const modalSrc = fs.readFileSync(
    path.join(ROOT_DIR, "components", "DictionaryManagerModal.tsx"),
    "utf8"
  );
  const routeSrc = fs.readFileSync(
    path.join(ROOT_DIR, "app", "api", "dictionary-packs", "[id]", "route.ts"),
    "utf8"
  );

  assert.ok(panelSrc.includes("ดาวน์โหลด Pack"), "SettingsPanel has Download Pack button");
  assert.ok(
    panelSrc.includes('setDictManagerInitialTab("catalog")'),
    "SettingsPanel opens DictionaryManagerModal on catalog tab"
  );
  assert.ok(
    modalSrc.includes("DOWNLOADABLE_DICTIONARY_PACKS") &&
      modalSrc.includes("handleDownloadCatalogPack") &&
      modalSrc.includes("handleDownloadAllMissingPacks"),
    "DictionaryManagerModal renders catalog and auto-install actions"
  );
  assert.ok(
    routeSrc.includes("getDownloadablePackBySlug") && routeSrc.includes("gunzipSync"),
    "API route validates slug via allowlist and decompresses .json.gz safely"
  );
});
