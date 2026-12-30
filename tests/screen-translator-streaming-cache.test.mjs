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
      AbortController,
      Buffer,
      Uint8Array,
      process,
      ...contextExtras,
    };
    vm.runInNewContext(transpiled.outputText, sandbox);
    return mod.exports;
  }

  return compileAndRun(fullPath);
}

const streamMod = loadTsModule("lib/screen-translator-stream.ts");
const stCacheMod = loadTsModule("lib/screen-translator-cache.ts");

test("createThinkTagFilter strips <think> blocks across fragmented streaming chunks", () => {
  const filter = streamMod.createThinkTagFilter();
  const chunks = [
    "<thi",
    "nk>Let me translate this carefully.</thi",
    "nk>สวัสดี",
    "ครับ",
    " <think>double check</think>",
    "ทุกคน",
  ];
  let out = "";
  for (const c of chunks) {
    out += filter.push(c);
  }
  out += filter.flush();
  assert.equal(out, "สวัสดีครับ ทุกคน");
});

test("createSseEventParser reassembles fragmented SSE data frames cleanly", () => {
  const frames = [];
  const parser = streamMod.createSseEventParser((d) => frames.push(d));
  parser.push('data: {"type":"delta","te');
  parser.push('xt":"อรุณ"}\n\ndata: {"type":"delta","text":"สวัสดิ์"}\n\n');
  parser.flush();
  assert.equal(frames.length, 2);
  assert.equal(JSON.parse(frames[0]).text, "อรุณ");
  assert.equal(JSON.parse(frames[1]).text, "สวัสดิ์");
});

test("ScreenTranslator dedicated cache is strictly isolated from main cache and persists translations & vocab", async () => {
  assert.equal(stCacheMod.ST_CACHE_DB_NAME, "kotoba-screen-translator-cache-v1");

  const key = stCacheMod.buildScreenTranslatorCacheKey({
    text: "魔王城へ向かう。",
    sourceLanguage: "Japanese",
    engineKey: "gemini",
  });

  await stCacheMod.clearScreenTranslatorTranslationCacheAsync();
  await stCacheMod.clearScreenTranslatorVocabAsync();

  await stCacheMod.setScreenTranslatorCachedTranslationAsync({
    key,
    originalText: "魔王城へ向かう。",
    translatedText: "มุ่งหน้าไปยังปราสาทจอมมาร",
    reading: null,
    sourceLanguage: "Japanese",
    providerLabel: "Gemini AI (Stream)",
  });

  const cached = await stCacheMod.getScreenTranslatorCachedTranslationAsync(key);
  assert.ok(cached);
  assert.equal(cached.translatedText, "มุ่งหน้าไปยังปราสาทจอมมาร");

  const saved = await stCacheMod.saveScreenTranslatorVocabAsync({
    term: "魔王城",
    reading: "まおうじょう",
    meaning: "ปราสาทจอมมาร",
    sourceLanguage: "Japanese",
    contextSentence: "魔王城へ向かう。",
    contextTranslation: "มุ่งหน้าไปยังปราสาทจอมมาร",
  });
  assert.ok(saved);
  assert.equal(saved.meaning, "ปราสาทจอมมาร");

  const lookedUp = await stCacheMod.lookupScreenTranslatorVocabAsync("魔王城");
  assert.ok(lookedUp && lookedUp.reading === "まおうじょう");

  const stats = await stCacheMod.getScreenTranslatorCacheStatsAsync();
  assert.equal(stats.translationCount, 1);
  assert.equal(stats.vocabCount, 1);

  await stCacheMod.deleteScreenTranslatorVocabAsync("魔王城");
  assert.equal(await stCacheMod.lookupScreenTranslatorVocabAsync("魔王城"), null);
});

test("extractUnknownWordsFromScan detects uncovered Kanji/Katakana game terms and respects saved/dismissed sets", () => {
  // Sentence: "魔王城でエクスカリバーを拾った。" where "拾った" (indices 12..15) is covered by dictionary
  const sentence = "魔王城でエクスカリバーを拾った。";
  const covered = [{ start: 12, end: 15 }];

  const firstPass = Array.from(
    stCacheMod.extractUnknownWordsFromScan({
      text: sentence,
      sourceLanguage: "Japanese",
      coveredTokens: covered,
      savedVocabKeys: new Set(),
      dismissedKeys: new Set(),
    })
  );
  assert.deepEqual(firstPass, ["魔王城", "エクスカリバー"]);

  // Once 魔王城 is saved in ScreenTranslator vocab cache and エクスカリバー is dismissed -> returns []
  const secondPass = Array.from(
    stCacheMod.extractUnknownWordsFromScan({
      text: sentence,
      sourceLanguage: "Japanese",
      coveredTokens: covered,
      savedVocabKeys: new Set(["魔王城"]),
      dismissedKeys: new Set(["エクスカリバー"]),
    })
  );
  assert.deepEqual(secondPass, []);
});

test("buildScreenTranslatorVocabTokens injects saved ScreenTranslator words into Overlay hover tokens safely", () => {
  const sentence = "魔王城で拾った";
  const dictTokens = [
    {
      surface: "拾った",
      start: 4,
      end: 7,
      matchedTerm: "拾う",
      matchedReading: "ひろう",
      partOfSpeech: "กริยา",
      meanings: ["เก็บได้"],
      jlptLevel: "N4",
      matchType: "deinflected",
      deinflectionSteps: ["รูปอดีต"],
      deinflectionLabel: "รูปอดีต",
      alternates: [],
      packName: "JMdict",
    },
  ];
  const savedVocab = [
    {
      key: "魔王城",
      term: "魔王城",
      reading: "まおうじょう",
      meaning: "ปราสาทจอมมาร",
      sourceLanguage: "Japanese",
      contextSentence: sentence,
      contextTranslation: "เก็บได้ที่ปราสาทจอมมาร",
      profileName: null,
      savedAt: Date.now(),
    },
  ];

  const merged = Array.from(
    stCacheMod.buildScreenTranslatorVocabTokens(sentence, savedVocab, dictTokens)
  );
  assert.equal(merged.length, 2);
  assert.equal(merged[0].matchedTerm, "魔王城");
  assert.equal(merged[0].packName, "แคช ScreenTranslator");
  assert.equal(merged[1].matchedTerm, "拾う");
});

test("Wiring checks: Streaming route, Overlay Reload + Save Text, isolated ST cache, and History vocab prompt", () => {
  const stLib = fs.readFileSync(path.resolve("lib/screen-translator.ts"), "utf-8");
  assert.ok(stLib.includes("screen-translator-cache"));
  assert.ok(!stLib.includes("./translation-cache-db"), "ScreenTranslator must NOT write to main Kotoba translation-cache-db");
  assert.ok(stLib.includes("/api/screen-translator/stream-translate"));
  assert.ok(stLib.includes("streamAiTranslation"));

  const overlaySurface = fs.readFileSync(
    path.resolve("components/screen-translator/OverlaySurface.tsx"),
    "utf-8"
  );
  assert.ok(overlaySurface.includes("onReloadEntry"));
  assert.ok(overlaySurface.includes("saveSavedText"));
  assert.ok(overlaySurface.includes("handleSaveTokenToSavedText"));
  assert.ok(overlaySurface.includes("onPinOcrRegion"));
  assert.ok(overlaySurface.includes("onDeleteHistoryEntry"));
  assert.ok(overlaySurface.includes("onClearAllHistory"));
  assert.ok(overlaySurface.includes("streamingPreview"));
  assert.ok(overlaySurface.includes("buildScreenTranslatorVocabTokens"));

  const overlayPage = fs.readFileSync(path.resolve("app/overlay/page.tsx"), "utf-8");
  assert.ok(overlayPage.includes("request-reload"));
  assert.ok(overlayPage.includes("stream-update"));
  assert.ok(overlayPage.includes("replaceScreenOcrRegion"));
  assert.ok(overlayPage.includes("deleteScreenTranslatorHistoryEntry"));
  assert.ok(overlayPage.includes("clearScreenTranslatorHistory"));

  const mainSrc = fs.readFileSync(path.resolve("electron/main.ts"), "utf-8");
  const preloadSrc = fs.readFileSync(path.resolve("electron/preload.ts"), "utf-8");
  assert.ok(mainSrc.includes("screen-ocr-watch-replace-region"));
  assert.ok(preloadSrc.includes("replaceScreenOcrRegion"));

  const runtime = fs.readFileSync(
    path.resolve("components/ScreenTranslatorRuntime.tsx"),
    "utf-8"
  );
  assert.ok(runtime.includes("request-reload"));
  assert.ok(runtime.includes("bypassCache"));
  assert.ok(runtime.includes("onStreamPreview"));

  const historyPanel = fs.readFileSync(
    path.resolve("components/screen-translator/HistoryVocabPanel.tsx"),
    "utf-8"
  );
  assert.ok(historyPanel.includes("extractUnknownWordsFromScan"));
  assert.ok(historyPanel.includes("saveScreenTranslatorVocabAsync"));
  assert.ok(historyPanel.includes("kotoba-screen-translator-cache-v1"));
});
