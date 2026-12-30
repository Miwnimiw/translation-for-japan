import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import vm from "node:vm";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const ts = require("typescript");

function loadTsModule(relPath, extraGlobals = {}) {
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

    const sandbox = {
      exports: mod.exports,
      require: localRequire,
      module: mod,
      __filename: absPath,
      __dirname: path.dirname(absPath),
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
      TextEncoder,
      TextDecoder,
      ...extraGlobals,
    };
    vm.runInNewContext(transpiled.outputText, sandbox, { filename: absPath });
    return mod.exports;
  }

  return compileAndRun(fullPath);
}

const jpDeinflect = loadTsModule("lib/jp-deinflect.ts");
const dictUi = loadTsModule("lib/dictionary-ui.ts");

function expectMatch(surface, targetTerm, expectedPos) {
  const cands = jpDeinflect.deinflectJapanese(surface);
  assert.equal(cands[0].term, surface);
  assert.equal(cands[0].depth, 0);
  assert.equal(cands[0].requiredPos, "any");
  assert.ok(
    cands.every((c) => c.depth <= jpDeinflect.JP_DEINFLECT_MAX_DEPTH),
    `Candidate exceeded max depth for "${surface}"`
  );
  const uniqueKeys = new Set(cands.map((c) => `${c.term}\0${c.requiredPos}`));
  assert.equal(uniqueKeys.size, cands.length, `Duplicate candidate emitted for "${surface}"`);

  const match = cands.find((c) => c.term === targetTerm && c.requiredPos === expectedPos);
  assert.ok(
    match,
    `Expected (${targetTerm}, ${expectedPos}) for "${surface}", got: ${JSON.stringify(cands.slice(0, 12))}`
  );
  assert.ok(match.steps.length > 0, `Expected Thai inflection labels for "${surface}"`);
  return match;
}

test("Imperative & prohibitive forms cover ichidan, all godan rows, suru, and kuru", () => {
  // Ichidan imperative
  expectMatch("食べろ", "食べる", "v1");
  expectMatch("見ろ", "見る", "v1");
  expectMatch("起きろ", "起きる", "v1");
  expectMatch("食べよ", "食べる", "v1");
  expectMatch("見よ", "見る", "v1");

  // Godan imperative across all 9 verb rows
  expectMatch("買え", "買う", "v5u");
  expectMatch("行け", "行く", "v5k");
  expectMatch("泳げ", "泳ぐ", "v5g");
  expectMatch("話せ", "話す", "v5s");
  expectMatch("待て", "待つ", "v5t");
  expectMatch("死ね", "死ぬ", "v5n");
  expectMatch("飛べ", "飛ぶ", "v5b");
  expectMatch("飲め", "飲む", "v5m");
  expectMatch("帰れ", "帰る", "v5r");

  // Irregular imperatives
  expectMatch("しろ", "する", "vs");
  expectMatch("勉強しろ", "勉強する", "vs");
  expectMatch("せよ", "する", "vs");
  expectMatch("注意せよ", "注意する", "vs");
  expectMatch("来い", "来る", "vk");
  expectMatch("こい", "くる", "vk");

  // Prohibitive requests (~ないで)
  expectMatch("食べないで", "食べる", "v1");
  expectMatch("行かないで", "行く", "v5k");
  expectMatch("しないで", "する", "vs");
  expectMatch("来ないで", "来る", "vk");
});

test("Noun + Copula forms resolve to noun POS without over-stripping な/に onto nouns", () => {
  expectMatch("学生だった", "学生", "noun");
  expectMatch("学生じゃない", "学生", "noun");
  expectMatch("学生ではない", "学生", "noun");
  expectMatch("学生じゃなかった", "学生", "noun");
  expectMatch("学生ではありませんでした", "学生", "noun");
  expectMatch("学生でした", "学生", "noun");
  expectMatch("学生です", "学生", "noun");
  expectMatch("学生だ", "学生", "noun");
  expectMatch("学生でしょう", "学生", "noun");
  expectMatch("学生だろう", "学生", "noun");
  expectMatch("学生である", "学生", "noun");
  expectMatch("先生だったら", "先生", "noun");
  expectMatch("学生じゃねえ", "学生", "noun");

  // na-adjectives still resolve cleanly as adj-na
  expectMatch("静かだった", "静か", "adj-na");
  expectMatch("静かじゃない", "静か", "adj-na");
  expectMatch("静かな", "静か", "adj-na");

  // Guard: な and に must NOT emit noun candidates (avoids stripping particles off nouns)
  const niCands = jpDeinflect.deinflectJapanese("学校に");
  assert.equal(
    niCands.some((c) => c.term === "学校" && c.requiredPos === "noun"),
    false
  );
  const naCands = jpDeinflect.deinflectJapanese("学生な");
  assert.equal(
    naCands.some((c) => c.term === "学生" && c.requiredPos === "noun"),
    false
  );
});

test("Colloquial anime/game contractions (~てる, ~ちゃう/~じゃう, ~とく/~どく, ~なきゃ, ~ねえ, ~ん)", () => {
  // Contracted progressive (~てる / ~でる + tense/neg/polite chains)
  expectMatch("食べてる", "食べる", "v1");
  expectMatch("食べてた", "食べる", "v1");
  expectMatch("食べてない", "食べる", "v1");
  expectMatch("食べてなかった", "食べる", "v1");
  expectMatch("食べてます", "食べる", "v1");
  expectMatch("飲んでた", "飲む", "v5m");
  expectMatch("飲んでなかった", "飲む", "v5m");
  expectMatch("待ってた", "待つ", "v5t");
  expectMatch("行ってた", "行く", "v5k");
  expectMatch("来てた", "来る", "vk");
  expectMatch("してた", "する", "vs");

  // Contracted ~てしまう -> ~ちゃう / ~じゃう
  expectMatch("食べちゃう", "食べる", "v1");
  expectMatch("食べちゃった", "食べる", "v1");
  expectMatch("食べちゃわない", "食べる", "v1");
  expectMatch("食べちゃいました", "食べる", "v1");
  expectMatch("食べちゃえ", "食べる", "v1");
  expectMatch("買っちゃった", "買う", "v5u");
  expectMatch("行っちゃった", "行く", "v5k");
  expectMatch("しちゃった", "する", "vs");
  expectMatch("来ちゃった", "来る", "vk");
  expectMatch("飲んじゃった", "飲む", "v5m");
  expectMatch("飲んじゃう", "飲む", "v5m");
  expectMatch("泳いじゃった", "泳ぐ", "v5g");
  expectMatch("死んじゃった", "死ぬ", "v5n");
  // Deep 4-step chain: causative-passive + colloquial ちゃう + past
  expectMatch("食べさせられちゃった", "食べる", "v1");

  // Contracted ~ておく -> ~とく / ~どく
  expectMatch("買っとく", "買う", "v5u");
  expectMatch("買っといた", "買う", "v5u");
  expectMatch("買っといて", "買う", "v5u");
  expectMatch("買っときます", "買う", "v5u");
  expectMatch("食べとく", "食べる", "v1");
  expectMatch("食べといた", "食べる", "v1");
  expectMatch("読んどく", "読む", "v5m");
  expectMatch("読んどいた", "読む", "v5m");
  expectMatch("しとく", "する", "vs");
  expectMatch("行っとく", "行く", "v5k");

  // Colloquial obligation (~なきゃ / ~なくちゃ / ~なければ)
  expectMatch("食べなきゃ", "食べる", "v1");
  expectMatch("食べなくちゃ", "食べる", "v1");
  expectMatch("食べなければ", "食べる", "v1");
  expectMatch("行かなきゃ", "行く", "v5k");
  expectMatch("行かなくちゃ", "行く", "v5k");
  expectMatch("飲まなきゃ", "飲む", "v5m");
  expectMatch("買わなきゃ", "買う", "v5u");
  expectMatch("しなきゃ", "する", "vs");
  expectMatch("勉強しなきゃ", "勉強する", "vs");
  expectMatch("来なきゃ", "来る", "vk");
  expectMatch("こなきゃ", "くる", "vk");
  expectMatch("高くなきゃ", "高い", "adj-i");
  expectMatch("よくなきゃ", "いい", "adj-i");

  // Colloquial negative (~ねえ / ~ん)
  expectMatch("食べねえ", "食べる", "v1");
  expectMatch("行かねえ", "行く", "v5k");
  expectMatch("しねえ", "する", "vs");
  expectMatch("来ねえ", "来る", "vk");
  expectMatch("高くねえ", "高い", "adj-i");
  expectMatch("知らん", "知る", "v5r");
  expectMatch("行かん", "行く", "v5k");
});

test("Aspect auxiliaries (~てしまう, ~ておく, ~てみる, ~てくる/いく, ~始める/続ける/すぎる, ~やすい/にくい) & Godan -たら/-たり", () => {
  // ~てしまう / ~ておく / ~てみる
  expectMatch("食べてしまう", "食べる", "v1");
  expectMatch("食べてしまった", "食べる", "v1");
  expectMatch("飲んでしまいました", "飲む", "v5m");
  expectMatch("行ってしまった", "行く", "v5k");
  expectMatch("買っておく", "買う", "v5u");
  expectMatch("買っておいた", "買う", "v5u");
  expectMatch("読んでおきます", "読む", "v5m");
  expectMatch("しておいて", "する", "vs");
  expectMatch("食べてみる", "食べる", "v1");
  expectMatch("食べてみた", "食べる", "v1");
  expectMatch("飲んでみます", "飲む", "v5m");
  expectMatch("行ってみた", "行く", "v5k");

  // ~てくる / ~ていく
  expectMatch("食べてきた", "食べる", "v1");
  expectMatch("買っていく", "買う", "v5u");
  expectMatch("飛んでくる", "飛ぶ", "v5b");
  expectMatch("食べてく", "食べる", "v1");

  // ~始める / ~続ける / ~すぎる
  expectMatch("食べ始める", "食べる", "v1");
  expectMatch("食べ始めた", "食べる", "v1");
  expectMatch("食べ続けています", "食べる", "v1");
  expectMatch("読み始めた", "読む", "v5m");
  expectMatch("話し続けている", "話す", "v5s");
  expectMatch("勉強し始めた", "勉強する", "vs");
  expectMatch("食べすぎた", "食べる", "v1");
  expectMatch("飲み過ぎた", "飲む", "v5m");
  expectMatch("高すぎる", "高い", "adj-i");
  expectMatch("高すぎた", "高い", "adj-i");
  expectMatch("よすぎた", "いい", "adj-i");
  expectMatch("静かすぎる", "静か", "adj-na");

  // Derived i-adj (~たい / ~やすい / ~にくい) full chains
  expectMatch("食べたくなかった", "食べる", "v1");
  expectMatch("飲みたくなかった", "飲む", "v5m");
  expectMatch("行きたくなかった", "行く", "v5k");
  expectMatch("食べやすい", "食べる", "v1");
  expectMatch("食べやすかった", "食べる", "v1");
  expectMatch("読みにくい", "読む", "v5m");
  expectMatch("読みにくかった", "読む", "v5m");
  expectMatch("しやすい", "する", "vs");

  // Godan -たら / -たり & irregular conditionals
  expectMatch("書いたら", "書く", "v5k");
  expectMatch("飲んだら", "飲む", "v5m");
  expectMatch("待ったら", "待つ", "v5t");
  expectMatch("行ったら", "行く", "v5k");
  expectMatch("いったら", "いく", "v5k");
  expectMatch("来たら", "来る", "vk");
  expectMatch("高かったら", "高い", "adj-i");
  expectMatch("よかったら", "いい", "adj-i");
  expectMatch("書いたり", "書く", "v5k");
  expectMatch("飲んだり", "飲む", "v5m");
  expectMatch("行ったり", "行く", "v5k");
});

test("Display labels reverse multi-step chains stem-outward cleanly and preserve single-char guard", () => {
  // Single-character guard still strictly enforced
  for (const ch of ["食", "だ", "ろ", "け"]) {
    const cands = jpDeinflect.deinflectJapanese(ch);
    assert.equal(cands.length, 1);
    assert.equal(cands[0].depth, 0);
  }

  // Stem-outward Thai pill formatting on new colloquial & aspect chains
  const tabechatta = expectMatch("食べちゃった", "食べる", "v1");
  const tabechattaView = dictUi.buildDictionaryHitView({
    matchedTerm: "食べる",
    matchedReading: "たべる",
    partOfSpeech: "คำกริยา (v1)",
    deinflectionSteps: tabechatta.steps,
    packId: "starter",
    packName: "Starter",
    jlptLevel: "N5",
    isEnglishFallback: false,
    matchType: "deinflected",
    alternates: [],
  });
  assert.equal(
    tabechattaView.deinflectionPill,
    "ผันจาก 食べる (たべる) · ทำจนเสร็จ/เผลอทำ (ภาษาพูด) · รูปอดีต"
  );

  const tabehajimeta = expectMatch("食べ始めた", "食べる", "v1");
  const tabehajimetaView = dictUi.buildDictionaryHitView({
    matchedTerm: "食べる",
    matchedReading: "たべる",
    partOfSpeech: "คำกริยา (v1)",
    deinflectionSteps: tabehajimeta.steps,
    packId: "starter",
    packName: "Starter",
    jlptLevel: "N5",
    isEnglishFallback: false,
    matchType: "deinflected",
    alternates: [],
  });
  assert.equal(
    tabehajimetaView.deinflectionPill,
    "ผันจาก 食べる (たべる) · เริ่มทำ · รูปอดีต"
  );
});
