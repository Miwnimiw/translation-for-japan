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
      ...contextExtras,
    };
    vm.runInNewContext(transpiled.outputText, sandbox);
    return mod.exports;
  }

  return compileAndRun(fullPath);
}

const st = loadTsModule("lib/screen-translator.ts");

test("dedupeScreenTranslatorStutter removes repeated lines, 2x/3x blocks, and hook stutter", () => {
  assert.equal(st.dedupeScreenTranslatorStutter("こんにちは\nこんにちは"), "こんにちは");
  assert.equal(st.dedupeScreenTranslatorStutter("ありがとうありがとう"), "ありがとう");
  assert.equal(st.dedupeScreenTranslatorStutter("おはようおはようおはよう"), "おはよう");
  assert.equal(st.dedupeScreenTranslatorStutter("ここんんににちちはは"), "こんにちは");
  // Preserves normal text untouched
  assert.equal(
    st.dedupeScreenTranslatorStutter("今日はいい天気ですね。"),
    "今日はいい天気ですね。"
  );
});

test("applyReplaceRules applies literal & regex glossary rules safely without throwing on bad regex", () => {
  const rules = [
    { id: "1", find: "ジョーカー", replace: "โจ๊กเกอร์", isRegex: false, enabled: true },
    { id: "2", find: "\\[.*?\\]", replace: "", isRegex: true, enabled: true },
    { id: "3", find: "無視", replace: "IGNORED", isRegex: false, enabled: false },
    { id: "4", find: "[invalid-regex", replace: "x", isRegex: true, enabled: true },
  ];

  assert.equal(
    st.applyReplaceRules("[Voice] ジョーカーは無視した", rules).trim(),
    "โจ๊กเกอร์は無視した"
  );
});

test("prepareScreenTranslatorText chains stutter dedupe, 0-token OCR auto-clean, glossary, and length guards", () => {
  const settings = {
    autoCleanOcr: true,
    dedupeStutter: true,
    customReplaceRules: [
      { id: "1", find: "ルフィ", replace: "ลูฟี่", isRegex: false, kind: "glossary", enabled: true },
      { id: "2", find: "\\[Voice\\]\\s*", replace: "", isRegex: true, kind: "filter", enabled: true },
    ],
  };

  const r1 = st.prepareScreenTranslatorText("| こんにちはจิ ▼ |", settings);
  assert.equal(r1.accepted, true);
  assert.equal(r1.cleanedText, "こんにちは");

  const r2 = st.prepareScreenTranslatorText("[Voice] ルフィは海賊王になるgg", settings);
  assert.equal(r2.accepted, true);
  assert.equal(r2.cleanedText, "ルフィは海賊王になる");
  assert.deepEqual(
    Array.from(r2.glossaryPairs, (g) => ({ find: g.find, replace: g.replace })),
    [{ find: "ルフィ", replace: "ลูฟี่" }]
  );

  const empty = st.prepareScreenTranslatorText("   ", settings);
  assert.equal(empty.accepted, false);
  assert.equal(empty.reason, "empty");

  const tooLong = st.prepareScreenTranslatorText("あ".repeat(601), settings);
  assert.equal(tooLong.accepted, false);
  assert.equal(tooLong.reason, "too_long");

  const symbolsOnly = st.prepareScreenTranslatorText("▼ ─── |", settings);
  assert.equal(symbolsOnly.accepted, false);
  assert.equal(symbolsOnly.reason, "no_readable_text");
});

test("sanitizeScreenTranslatorSettings clamps bounds and restores defaults on invalid input", () => {
  const cleaned = st.sanitizeScreenTranslatorSettings({
    overlayOpacity: 999,
    fontSize: 4,
    originalFontSize: 100,
    sourceLanguage: "French",
    maxHistory: 5,
  });

  assert.equal(cleaned.overlayOpacity, 0.98);
  assert.equal(cleaned.fontSize, 14);
  assert.equal(cleaned.originalFontSize, 26);
  assert.equal(cleaned.sourceLanguage, "Japanese");
  assert.equal(cleaned.maxHistory, 10);

  const transparent = st.sanitizeScreenTranslatorSettings({
    overlayOpacity: 0,
    autoHideToolbar: false,
  });
  assert.equal(transparent.overlayOpacity, 0);
  assert.equal(transparent.autoHideToolbar, false);

  const negOpacity = st.sanitizeScreenTranslatorSettings({ overlayOpacity: -0.5 });
  assert.equal(negOpacity.overlayOpacity, 0);
  assert.equal(negOpacity.autoHideToolbar, true);
});

test("electron screen-overlay pure geometry helpers clamp default bounds and detect off-screen displays", () => {
  // Load compiled electron/screen-overlay.ts via ts transpiler with mocked electron module
  const overlayMod = loadTsModule("electron/screen-overlay.ts", {
    electron: { BrowserWindow: class {}, clipboard: {}, screen: {} },
  });

  const def = overlayMod.computeDefaultOverlayBounds({ x: 0, y: 0, width: 1920, height: 1080 });
  assert.equal(def.width, 760);
  assert.equal(def.height, 190);
  assert.equal(def.x, Math.round((1920 - 760) / 2));
  assert.equal(def.y, 1080 - 190 - 48);

  const displays = [{ workArea: { x: 0, y: 0, width: 1920, height: 1080 } }];
  assert.equal(overlayMod.isBoundsVisibleOnAnyDisplay(def, displays), true);
  // Disconnected second monitor bounds should be rejected
  assert.equal(
    overlayMod.isBoundsVisibleOnAnyDisplay(
      { x: 2400, y: 400, width: 760, height: 190 },
      displays
    ),
    false
  );
});

test("Sidebar, AppShell, OverlaySurface, and Electron IPC wiring are properly connected", () => {
  const sidebarSrc = fs.readFileSync(path.resolve("components/Sidebar.tsx"), "utf-8");
  const appShellSrc = fs.readFileSync(path.resolve("components/AppShell.tsx"), "utf-8");
  const overlaySurfaceSrc = fs.readFileSync(
    path.resolve("components/screen-translator/OverlaySurface.tsx"),
    "utf-8"
  );
  const electronMainSrc = fs.readFileSync(path.resolve("electron/main.ts"), "utf-8");
  const electronPreloadSrc = fs.readFileSync(path.resolve("electron/preload.ts"), "utf-8");

  // Sidebar must place ScreenTranslator directly after Flashcards
  const fcIdx = sidebarSrc.indexOf('"/flashcards"');
  const stIdx = sidebarSrc.indexOf('"/screen-translator"');
  assert.ok(fcIdx > 0 && stIdx > fcIdx, "ScreenTranslator link must appear after Flashcards in Sidebar");

  // AppShell must isolate /overlay without Sidebar and mount ScreenTranslatorRuntime on main pages
  assert.ok(appShellSrc.includes('pathname === "/overlay"'));
  assert.ok(appShellSrc.includes("<ScreenTranslatorRuntime />"));

  // OverlaySurface must connect 0-Token Yomitan sentence scanner + Flashcard saving
  assert.ok(overlaySurfaceSrc.includes("scanJapaneseSentenceAsync"));
  assert.ok(overlaySurfaceSrc.includes("saveVocabulary"));
  assert.ok(overlaySurfaceSrc.includes("addFlashcard"));

  // Electron IPC channels wired
  for (const channel of [
    "screen-overlay-open",
    "screen-overlay-close",
    "screen-overlay-toggle",
    "screen-overlay-set-click-through",
    "screen-overlay-set-clipboard-watch",
  ]) {
    assert.ok(electronMainSrc.includes(channel), `electron/main.ts missing ${channel}`);
    assert.ok(electronPreloadSrc.includes(channel), `electron/preload.ts missing ${channel}`);
  }
});
