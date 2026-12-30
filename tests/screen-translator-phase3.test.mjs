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
      ...contextExtras,
    };
    vm.runInNewContext(transpiled.outputText, sandbox);
    return mod.exports;
  }

  return compileAndRun(fullPath);
}

const freeWeb = loadTsModule("lib/free-web-translator.ts");
const st = loadTsModule("lib/screen-translator.ts");
const activeWin = loadTsModule("electron/active-window.ts");

test("protectGlossaryTerms & restoreGlossaryTerms preserve longest matches first and restore case-insensitively", () => {
  const glossary = [
    { find: "ジョーカー", replace: "โจ๊กเกอร์" },
    { find: "ジョーカー様", replace: "ท่านโจ๊กเกอร์" },
    { find: "聖杯", replace: "จอกศักดิ์สิทธิ์" },
  ];

  const prot = freeWeb.protectGlossaryTerms("ジョーカー様が聖杯を見つけた", glossary);
  assert.ok(prot.text.includes("KGL0X"));
  assert.ok(prot.text.includes("KGL1X"));
  assert.equal(prot.tokens.length, 2);

  // Even if MT lowercases token (`kgl0x`), restore must put back exact Thai name
  const restored = freeWeb.restoreGlossaryTerms("kgl0x ได้พบ KGL1X แล้ว", prot.tokens);
  assert.equal(restored, "ท่านโจ๊กเกอร์ ได้พบ จอกศักดิ์สิทธิ์ แล้ว");

  const hint = freeWeb.buildGlossaryContextHint("ジョーカーが笑った", glossary);
  assert.ok(hint && hint.includes("ジョーカー=โจ๊กเกอร์") && !hint.includes("聖杯"));
});

test("translateFreeGoogle & translateFreeBing parse valid responses, restore glossary, and handle 401/429 cleanly", async () => {
  // 1. Google Free success with glossary protection
  const googleRes = await freeWeb.translateFreeGoogle("ジョーカーは強い", "Japanese", {
    glossary: [{ find: "ジョーカー", replace: "โจ๊กเกอร์" }],
    fetchImpl: async (url) => {
      assert.ok(String(url).includes("translate.googleapis.com"));
      assert.ok(String(url).includes("KGL0X"));
      return {
        ok: true,
        status: 200,
        json: async () => [[["KGL0X แข็งแกร่ง", "KGL0Xは強い"]], null, "ja"],
      };
    },
  });
  assert.equal(googleRes.translatedText, "โจ๊กเกอร์ แข็งแกร่ง");
  assert.equal(googleRes.detectedLanguage, "Japanese");
  assert.equal(googleRes.engine, "google-free");

  // 2. Google Free 429 error mapping
  await assert.rejects(
    () =>
      freeWeb.translateFreeGoogle("テスト", "Japanese", {
        fetchImpl: async () => ({ ok: false, status: 429 }),
      }),
    (err) => err.code === "FREE_TRANSLATE_RATE_LIMIT" && err.httpStatus === 429
  );

  // 3. Bing Free token fetch + 401 refresh retry + glossary restore
  freeWeb.resetBingTokenCacheForTests();
  let authCalls = 0;
  let translateCalls = 0;
  const bingRes = await freeWeb.translateFreeBing("Hello Hero", "English", {
    glossary: [{ find: "Hero", replace: "ผู้กล้า" }],
    fetchImpl: async (url) => {
      const u = String(url);
      if (u.includes("edge.microsoft.com/translate/auth")) {
        authCalls += 1;
        return {
          ok: true,
          status: 200,
          text: async () => `jwt_token_value_${authCalls}_12345678901234567890`,
        };
      }
      translateCalls += 1;
      if (translateCalls === 1) {
        return { ok: false, status: 401 };
      }
      return {
        ok: true,
        status: 200,
        json: async () => [
          {
            detectedLanguage: { language: "en" },
            translations: [{ text: "สวัสดี KGL0X", to: "th" }],
          },
        ],
      };
    },
  });
  assert.equal(authCalls, 2);
  assert.equal(translateCalls, 2);
  assert.equal(bingRes.translatedText, "สวัสดี ผู้กล้า");
  assert.equal(bingRes.detectedLanguage, "English");
  assert.equal(bingRes.engine, "bing-free");
});

test("executeDualEngineTranslation emits primary progressively, tolerates secondary error, and falls back if primary fails", async () => {
  // Case 1: Both succeed, primary callback fires
  let primarySeen = null;
  const both = await st.executeDualEngineTranslation({
    primaryFn: async () => ({
      translatedText: "แปลเร็ว",
      providerLabel: "Google Free",
      latencyMs: 120,
      fromCache: false,
    }),
    secondaryFn: async () => ({
      translatedText: "แปลละเอียด",
      providerLabel: "Gemini AI",
      latencyMs: 540,
      fromCache: false,
    }),
    onPrimaryReady: (p) => {
      primarySeen = p.translatedText;
    },
  });
  assert.equal(primarySeen, "แปลเร็ว");
  assert.equal(both.primary.translatedText, "แปลเร็ว");
  assert.equal(both.secondary.translatedText, "แปลละเอียด");
  assert.equal(both.secondary.error, null);

  // Case 2: Secondary errors -> primary still succeeds cleanly
  const secErr = await st.executeDualEngineTranslation({
    primaryFn: async () => ({
      translatedText: "แปลหลัก",
      providerLabel: "Google Free",
      latencyMs: 100,
      fromCache: false,
    }),
    secondaryFn: async () => {
      throw new Error("Rate limit");
    },
    secondaryFallbackLabel: "Gemini AI",
  });
  assert.equal(secErr.primary.translatedText, "แปลหลัก");
  assert.equal(secErr.secondary.error, "Rate limit");

  // Case 3: Primary errors while secondary succeeds -> gracefully promotes secondary
  const promoted = await st.executeDualEngineTranslation({
    primaryFn: async () => {
      throw new Error("Primary down");
    },
    secondaryFn: async () => ({
      translatedText: "แปลสำรองช่วยไว้",
      providerLabel: "Bing Free",
      latencyMs: 210,
      fromCache: false,
    }),
  });
  assert.equal(promoted.primary.translatedText, "แปลสำรองช่วยไว้");
  assert.equal(promoted.secondary, null);
});

test("Per-Game .exe profile matching and Active Window ignore list work accurately", () => {
  assert.equal(activeWin.normalizeProcessName("P5R"), "p5r.exe");
  assert.equal(activeWin.normalizeProcessName("C:\\Games\\Persona5\\P5R.EXE"), "p5r.exe");
  assert.equal(activeWin.isIgnoredActiveProcess("Kotoba.exe"), true);
  assert.equal(activeWin.isIgnoredActiveProcess("explorer.exe"), true);
  assert.equal(activeWin.isIgnoredActiveProcess("Electron"), true);
  assert.equal(activeWin.isIgnoredActiveProcess("P5R.exe"), false);
  assert.equal(activeWin.isIgnoredActiveProcess("GenshinImpact"), false);

  const profiles = [
    {
      id: "p1",
      name: "Persona 5 Royal",
      processName: "p5r.exe",
      sourceLanguage: "Japanese",
      ocrMode: "windows",
      primaryEngine: "google-free",
      secondaryEngine: "ai",
      regions: [],
      customReplaceRules: [],
      updatedAt: 1,
    },
  ];

  const matched = st.findMatchingGameProfile(profiles, "C:\\Steam\\P5R.EXE");
  assert.ok(matched && matched.id === "p1");
  assert.equal(st.findMatchingGameProfile(profiles, "UnknownGame.exe"), null);
});

test("POST /api/screen-translator/free-translate validates payload and calls translateFreeWeb", async () => {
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

  const routeMod = loadTsModule("app/api/screen-translator/free-translate/route.ts", {
    "next/server": { NextRequest: class {}, NextResponse: MockNextResponse },
    "@/lib/free-web-translator": {
      FreeWebTranslateError: freeWeb.FreeWebTranslateError,
      translateFreeWeb: async (engine, text) => ({
        translatedText: `TH:${text}`,
        detectedLanguage: "Japanese",
        engine,
      }),
    },
    "@/lib/ip-rate-limiter": {
      checkIpRateLimit: () => ({ allowed: true }),
      buildIpRateLimitHeaders: () => ({}),
    },
  });

  const makeReq = (body) => ({
    signal: new AbortController().signal,
    json: async () => body,
  });

  const bad = await routeMod.POST(makeReq({ text: "   " }));
  assert.equal(bad.status, 400);

  const ok = await routeMod.POST(
    makeReq({ text: "こんにちは", engine: "google-free", sourceLanguage: "Japanese" })
  );
  assert.equal(ok.status, 200);
  assert.equal(ok.body.success, true);
  assert.equal(ok.body.translatedText, "TH:こんにちは");
});

test("Phase 3 UI, Runtime, and Electron IPC wiring are intact", () => {
  const mainSrc = fs.readFileSync(path.resolve("electron/main.ts"), "utf-8");
  const preloadSrc = fs.readFileSync(path.resolve("electron/preload.ts"), "utf-8");
  const runtimeSrc = fs.readFileSync(
    path.resolve("components/ScreenTranslatorRuntime.tsx"),
    "utf-8"
  );
  const overlaySrc = fs.readFileSync(
    path.resolve("components/screen-translator/OverlaySurface.tsx"),
    "utf-8"
  );
  const dashSrc = fs.readFileSync(
    path.resolve("app/screen-translator/page.tsx"),
    "utf-8"
  );

  for (const ch of [
    "screen-ocr-watch-set-regions",
    "screen-active-window-set-enabled",
    "screen-active-window-get-last",
    "screen-active-window-changed",
  ]) {
    assert.ok(mainSrc.includes(ch), `electron/main.ts missing ${ch}`);
    assert.ok(preloadSrc.includes(ch), `electron/preload.ts missing ${ch}`);
  }

  assert.ok(runtimeSrc.includes("onActiveGameWindowChanged"));
  assert.ok(runtimeSrc.includes("setScreenOcrRegions"));
  assert.ok(runtimeSrc.includes("updateScreenTranslatorHistoryEntry"));
  assert.ok(overlaySrc.includes("entry.secondary"));
  assert.ok(dashSrc.includes("primaryEngine"));
  assert.ok(dashSrc.includes("secondaryEngine"));
  assert.ok(dashSrc.includes("handleSaveCurrentAsGameProfile"));
});
