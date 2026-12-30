import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import vm from "node:vm";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const ts = require("typescript");

function loadTsModule(relPath) {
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

const grammarCore = loadTsModule("lib/grammar-core.ts");
const packPath = path.resolve("public/dictionaries/kotoba-grammar-n5-n1-th-v1.json");

test("Bundled N5-N1 Grammar Pack JSON passes strict schema validation and covers all 5 JLPT levels + particles", () => {
  const raw = fs.readFileSync(packPath, "utf-8");
  const parsed = grammarCore.parseGrammarPackFile(raw);
  assert.equal(parsed.ok, true, parsed.ok ? "" : parsed.error);
  assert.equal(parsed.pack.packId, "kotoba-grammar-n5-n1-th-v1");
  assert.ok(parsed.entries.length >= 150, `Expected >= 150 entries, got ${parsed.entries.length}`);

  const levelCounts = { N5: 0, N4: 0, N3: 0, N2: 0, N1: 0 };
  let particleCount = 0;
  let grammarCount = 0;

  for (const entry of parsed.entries) {
    levelCounts[entry.level] += 1;
    if (entry.category === "particle") particleCount += 1;
    else grammarCount += 1;
    assert.ok(/[\u0E00-\u0E7F]/.test(entry.meaning), `Missing Thai meaning for ${entry.id}`);
    assert.ok(/[\u0E00-\u0E7F]/.test(entry.explanation), `Missing Thai explanation for ${entry.id}`);
    assert.ok(entry.examples.length >= 1, `Missing example for ${entry.id}`);
  }

  for (const lv of ["N5", "N4", "N3", "N2", "N1"]) {
    assert.ok(levelCounts[lv] >= 20, `Expected >= 20 entries for ${lv}, got ${levelCounts[lv]}`);
  }
  assert.ok(particleCount >= 20);
  assert.ok(grammarCount >= 120);

  // Validator rejects broken payloads cleanly
  assert.equal(grammarCore.parseGrammarPackFile("{bad json").ok, false);
  assert.equal(grammarCore.parseGrammarPackFile({ format: "wrong", version: 1 }).ok, false);
  assert.equal(
    grammarCore.parseGrammarPackFile({
      format: "kotoba-grammar-pack",
      version: 1,
      pack: { packId: "x", name: "x", version: "1.0.0" },
      entries: [],
    }).ok,
    false
  );
});

test("matchGrammarInText accurately detects N5-N1 patterns, respects span claiming, and avoids hiragana false positives", () => {
  const parsed = grammarCore.parseGrammarPackFile(fs.readFileSync(packPath, "utf-8"));
  assert.equal(parsed.ok, true);
  const { entries } = parsed;

  // N4 obligation
  const m1 = grammarCore.matchGrammarInText("明日早く起きなければなりません。", entries);
  assert.ok(m1.some((m) => m.entry.id === "n4-nakerebanaranai"));

  // N4 te-shimau + particles
  const m2 = grammarCore.matchGrammarInText("電車に傘を忘れてしまいました。", entries);
  assert.ok(m2.some((m) => m.entry.id === "n4-teshimau"));
  assert.ok(m2.some((m) => m.entry.id === "p-ni"));
  assert.ok(m2.some((m) => m.entry.id === "p-wo"));

  // N3 nimokakawarazu claims its span so inner に/も do NOT double-fire inside it
  const m3 = grammarCore.matchGrammarInText("大雨にもかかわらず、多くの人が集まった。", entries);
  assert.ok(m3.some((m) => m.entry.id === "n3-nimokakawarazu"));
  assert.equal(
    m3.some((m) => m.entry.id === "p-ni" || m.entry.id === "p-mo"),
    false,
    "Inner particles inside にもかかわらず must not fire redundantly"
  );

  // N2 & N1 detection
  const m4 = grammarCore.matchGrammarInText("人口の減少に伴い、学校の数も減っている。", entries);
  assert.ok(m4.some((m) => m.entry.id === "n2-nitomonatte"));
  assert.ok(m4.some((m) => m.entry.id === "n5-teiru"));

  const m5 = grammarCore.matchGrammarInText("悪天候のため、計画の変更を余儀なくされた。", entries);
  assert.ok(m5.some((m) => m.entry.id === "n1-woyoginakusareru"));

  // Pure hiragana words must NOT trigger false particle hits
  assert.deepEqual(grammarCore.matchGrammarInText("かわいい", entries), []);
  assert.deepEqual(grammarCore.matchGrammarInText("とても", entries), []);
  assert.deepEqual(grammarCore.matchGrammarInText("わからない", entries), []);
  assert.deepEqual(grammarCore.matchGrammarInText("よくわからない", entries), []);

  // Genuine から usage still matches after Kanji or >= 2 hiragana chars
  assert.ok(grammarCore.matchGrammarInText("九時から", entries).some((m) => m.entry.id === "p-kara"));
  assert.ok(grammarCore.matchGrammarInText("これから勉強する", entries).some((m) => m.entry.id === "p-kara"));

  // Standalone particle lookup works directly
  const waHit = grammarCore.matchGrammarInText("は", entries);
  assert.equal(waHit.length, 1);
  assert.equal(waHit[0].entry.id, "p-wa");

  const shikaHit = grammarCore.matchGrammarInText("しか", entries);
  assert.equal(shikaHit.length, 1);
  assert.equal(shikaHit[0].entry.id, "p-shika");

  // Non-Japanese input returns empty list
  assert.deepEqual(grammarCore.matchGrammarInText("Hello world", entries), []);
});

test("searchGrammarEntries filters by level, category, pattern, and Thai meaning, and UI wiring is intact", () => {
  const parsed = grammarCore.parseGrammarPackFile(fs.readFileSync(packPath, "utf-8"));
  assert.equal(parsed.ok, true);

  const n1Only = grammarCore.searchGrammarEntries(parsed.entries, "", { level: "N1" });
  assert.ok(n1Only.length >= 20 && n1Only.every((e) => e.level === "N1"));

  const particlesOnly = grammarCore.searchGrammarEntries(parsed.entries, "", {
    category: "particle",
  });
  assert.ok(particlesOnly.length >= 20 && particlesOnly.every((e) => e.category === "particle"));

  const byThai = grammarCore.searchGrammarEntries(parsed.entries, "ทั้งๆ ที่");
  assert.ok(byThai.some((e) => e.id === "n5-noni"));
  assert.ok(byThai.some((e) => e.id === "n3-nimokakawarazu"));

  const translationSrc = fs.readFileSync(path.resolve("app/translation/page.tsx"), "utf-8");
  const ocrSrc = fs.readFileSync(path.resolve("app/ocr/page.tsx"), "utf-8");
  const settingsSrc = fs.readFileSync(path.resolve("components/SettingsPanel.tsx"), "utf-8");

  assert.ok(translationSrc.includes("<GrammarMatchPanel"));
  assert.ok(ocrSrc.includes("<GrammarMatchPanel"));
  assert.ok(settingsSrc.includes("<GrammarReferenceModal"));
});
