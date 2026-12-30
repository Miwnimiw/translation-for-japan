import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import vm from "node:vm";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const ts = require("typescript");

function loadTsModule(relPath, moduleOverrides = {}, contextExtras = {}) {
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
      if (specifier.startsWith("@/")) {
        const base = path.resolve(specifier.slice(2));
        const tsCandidate = base.endsWith(".ts") ? base : `${base}.ts`;
        if (fs.existsSync(tsCandidate)) return compileAndRun(tsCandidate);
      }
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
      Promise,
      setTimeout,
      clearTimeout,
      process,
      ...contextExtras,
    };
    vm.runInNewContext(transpiled.outputText, sandbox);
    return mod.exports;
  }

  return compileAndRun(fullPath);
}

const cleaner = loadTsModule("lib/ocr-text-cleaner.ts");
const schemas = loadTsModule("lib/schemas.ts");
const parser = loadTsModule("lib/llm-response-parser.ts");

test("cleanOcrText strips stray foreign-script characters like こんにちはจิ while keeping original intact", () => {
  const r1 = cleaner.cleanOcrText("こんにちはจิ");
  assert.equal(r1.cleanedText, "こんにちは");
  assert.equal(r1.changed, true);
  assert.equal(r1.dominantScript, "Japanese");
  assert.equal(r1.rawText, "こんにちはจิ");
  assert.ok(r1.summaryLabel && r1.summaryLabel.includes("จิ"));

  const r2 = cleaner.cleanOcrText("はいจิ");
  assert.equal(r2.cleanedText, "はい");
  assert.equal(r2.changed, true);

  const r3 = cleaner.cleanOcrText("今日はいい天気ですねกข");
  assert.equal(r3.cleanedText, "今日はいい天気ですね");
  assert.equal(r3.changed, true);

  const r4 = cleaner.cleanOcrText("Press Start to continue จิ");
  assert.equal(r4.cleanedText, "Press Start to continue");
  assert.equal(r4.dominantScript, "English");
  assert.equal(r4.changed, true);

  // Automatic 0-token stripping of glued lowercase Latin noise (e.g. こんにちはgg)
  const r5 = cleaner.cleanOcrText("こんにちはgg");
  assert.equal(r5.cleanedText, "こんにちは");
  assert.equal(r5.changed, true);
  assert.ok(r5.summaryLabel && r5.summaryLabel.includes("gg"));

  assert.equal(cleaner.cleanOcrText("ggこんにちは").cleanedText, "こんにちは");
  assert.equal(cleaner.cleanOcrText("ありがとうxx").cleanedText, "ありがとう");
});

test("cleanOcrText removes game VN arrows, UI borders, invisible chars, and stray CJK spaces", () => {
  const r1 = cleaner.cleanOcrText("| ありがとう ▼ |");
  assert.equal(r1.cleanedText, "ありがとう");
  assert.equal(r1.changed, true);

  const r2 = cleaner.cleanOcrText("│\u200B今 日 は 東 京 駅 へ 行 き ま す 。▼\n───");
  assert.equal(r2.cleanedText, "今日は東京駅へ行きます。");
  assert.equal(r2.changed, true);

  const r3 = cleaner.cleanOcrText("▶ 冒険を始める □");
  assert.equal(r3.cleanedText, "冒険を始める");
  assert.equal(r3.changed, true);
});

test("cleanOcrText fixes Katakana OCR confusions without breaking real Kanji words or numbers", () => {
  assert.equal(cleaner.cleanOcrText("コ一ヒーを飲む").cleanedText, "コーヒーを飲む");
  assert.equal(cleaner.cleanOcrText("ゲ-ムとメニュ一").cleanedText, "ゲームとメニュー");
  assert.equal(cleaner.cleanOcrText("プ口グラムと力メラとモ二ター").cleanedText, "プログラムとカメラとモニター");
  assert.equal(cleaner.cleanOcrText("工ネルギーとス夕ート").cleanedText, "エネルギーとスタート");
  assert.equal(cleaner.cleanOcrText("ｺﾝﾆﾁﾊ ｹﾞｰﾑ").cleanedText, "コンニチハゲーム");

  // Safety guards: real Kanji & Japanese numbers MUST NEVER be mangled
  const safeCases = [
    "一人で公園に行く",
    "一日中勉強した",
    "入口と工場と能力",
    "二人で夕方に会う",
    "二ページと八キロ",
    "HP 100 / Lv.5 でAIを使う",
    "重さは10kgと5cmです",
  ];
  for (const text of safeCases) {
    const res = cleaner.cleanOcrText(text);
    assert.equal(res.cleanedText, text, `Must preserve "${text}", got "${res.cleanedText}"`);
    assert.equal(res.changed, false);
  }
});

test("cleanOcrText preserves genuine bilingual Japanese+Thai text and never empties symbol-only input", () => {
  const bilingual = "こんにちは สวัสดีตอนเช้าครับทุกคน";
  const r1 = cleaner.cleanOcrText(bilingual);
  assert.equal(r1.dominantScript, "Mixed");
  assert.equal(r1.cleanedText, bilingual);
  assert.equal(r1.changed, false);

  // Symbol-only input must never be wiped to empty string
  const onlyArrow = cleaner.cleanOcrText("▼");
  assert.equal(onlyArrow.cleanedText, "▼");
  assert.equal(onlyArrow.changed, false);
});

test("OcrCleanRequestSchema and parseOcrProofreadModelJson validate payloads strictly", () => {
  assert.equal(
    schemas.OcrCleanRequestSchema.safeParse({ text: "こんにちはจิ", provider: "gemini" }).success,
    true
  );
  assert.equal(schemas.OcrCleanRequestSchema.safeParse({ text: "   " }).success, false);
  assert.equal(
    schemas.OcrCleanRequestSchema.safeParse({ text: "a".repeat(2001) }).success,
    false
  );
  assert.equal(
    schemas.OcrCleanRequestSchema.safeParse({ text: "食へました", provider: "local" }).success,
    false
  );
  assert.equal(
    schemas.OcrCleanRequestSchema.safeParse({
      text: "食へました",
      provider: "local",
      localConfig: { baseUrl: "http://127.0.0.1:11434", model: "qwen2.5:7b" },
    }).success,
    true
  );

  const parsed = parser.parseOcrProofreadModelJson(
    { cleanedText: "食べました", changesSummary: "แก้ 食へ → 食べ" },
    "食へました"
  );
  assert.equal(parsed.ok, true);
  assert.equal(parsed.data.cleanedText, "食べました");
  assert.equal(parsed.data.changesSummary, "แก้ 食へ → 食べ");
});

test("POST /api/ocr/clean routes to Gemini, Local AI, and Cloud AI cleanly and validates errors", async () => {
  const calls = [];
  class MockNextResponse {
    constructor(body, init = {}) {
      this.body = body;
      this.status = init.status ?? 200;
      this.headers = init.headers ?? {};
    }
    static json(body, init) {
      return new MockNextResponse(body, init);
    }
  }

  const routeMod = loadTsModule("app/api/ocr/clean/route.ts", {
    "next/server": { NextRequest: class {}, NextResponse: MockNextResponse },
    "@/lib/gemini": {
      proofreadOcrText: async (text) => {
        calls.push({ provider: "gemini", text });
        return { cleanedText: "食べました", changesSummary: "แก้ 食へ → 食べ" };
      },
      classifyGeminiError: () => ({
        category: "UNKNOWN",
        code: "UNKNOWN",
        httpStatus: 500,
        userMessage: "error",
      }),
      logGeminiError: () => {},
      recordRequestValidationFailure: () => {},
    },
    "@/lib/local-llm": {
      proofreadOcrTextLocal: async (text, cfg) => {
        calls.push({ provider: "local", text, model: cfg.model });
        return { cleanedText: "今日はいい天気ですね", changesSummary: "แก้ 犬気 → 天気" };
      },
      classifyLocalLlmError: () => ({ code: "LOCAL_AI_OFFLINE", httpStatus: 503, userMessage: "offline" }),
    },
    "@/lib/cloud-llm": {
      proofreadOcrTextCloud: async (text, cfg) => {
        calls.push({ provider: "cloud", text, preset: cfg.preset });
        return { cleanedText: "こんにちは", changesSummary: "ตัด จิ ออก" };
      },
      classifyCloudLlmError: () => ({ code: "CLOUD_AI_ERROR", httpStatus: 500, userMessage: "err" }),
    },
    "@/lib/ip-rate-limiter": {
      checkIpRateLimit: () => ({ allowed: true }),
      buildIpRateLimitHeaders: () => ({}),
    },
  });

  const makeReq = (bodyObj) => ({
    signal: new AbortController().signal,
    json: async () => bodyObj,
  });

  // Invalid empty text -> 400
  const badRes = await routeMod.POST(makeReq({ text: "   " }));
  assert.equal(badRes.status, 400);
  assert.equal(badRes.body.success, false);

  // Gemini route
  const gemRes = await routeMod.POST(makeReq({ text: "食へました", provider: "gemini" }));
  assert.equal(gemRes.status, 200);
  assert.equal(gemRes.body.success, true);
  assert.equal(gemRes.body.cleanedText, "食べました");
  assert.equal(gemRes.body.changed, true);

  // Local AI route
  const localRes = await routeMod.POST(
    makeReq({
      text: "今日はいい犬気ですね",
      provider: "local",
      localConfig: { baseUrl: "http://127.0.0.1:11434", model: "qwen2.5:7b" },
    })
  );
  assert.equal(localRes.status, 200);
  assert.equal(localRes.body.provider, "local");
  assert.equal(localRes.body.cleanedText, "今日はいい天気ですね");

  // Cloud AI route — pre-pass must strip "จิ" BEFORE AI sees it (so AI never transliterates to "ジ")
  const cloudRes = await routeMod.POST(
    makeReq({
      text: "はいจิ",
      provider: "cloud",
      cloudConfig: { preset: "openai", model: "gpt-4o-mini" },
    })
  );
  assert.equal(cloudRes.status, 200);
  assert.equal(cloudRes.body.provider, "cloud");
  assert.equal(calls[2].text, "はい", "Pre-pass must strip จิ before passing text to AI");

  assert.equal(calls.length, 3);
});

test("UI wiring connects Auto-Clean, 1-click Restore, AI Proofread button, and Settings toggle", () => {
  const hookSrc = fs.readFileSync(path.resolve("hooks/useOcrFlow.ts"), "utf-8");
  const modalSrc = fs.readFileSync(path.resolve("components/OcrResultModal.tsx"), "utf-8");
  const boxSrc = fs.readFileSync(path.resolve("components/ocr/OcrExtractedTextBox.tsx"), "utf-8");
  const settingsSrc = fs.readFileSync(path.resolve("components/SettingsPanel.tsx"), "utf-8");

  assert.ok(hookSrc.includes("cleanOcrText"));
  assert.ok(hookSrc.includes("/api/ocr/clean"));
  assert.ok(hookSrc.includes("handleRestoreRawOcrText"));
  assert.ok(hookSrc.includes("handleAiProofreadOcrText"));

  assert.ok(modalSrc.includes("คืนค่าต้นฉบับ"));
  assert.ok(modalSrc.includes("แก้คำผิดด้วย AI"));
  assert.ok(boxSrc.includes("คืนค่าต้นฉบับ"));
  assert.ok(boxSrc.includes("แก้คำผิดด้วย AI"));
  assert.ok(settingsSrc.includes("setOcrAutoCleanEnabled"));
});
