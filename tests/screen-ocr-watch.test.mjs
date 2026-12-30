import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import vm from "node:vm";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const ts = require("typescript");

function loadTsModule(relPath, moduleOverrides = {}) {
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
      Uint8Array,
      Uint8ClampedArray,
    };
    vm.runInNewContext(transpiled.outputText, sandbox);
    return mod.exports;
  }

  return compileAndRun(fullPath);
}

const watchEngine = loadTsModule("electron/ocr-watch-engine.ts");
const watchManagerMod = loadTsModule("electron/screen-ocr-watch.ts", {
  electron: { BrowserWindow: class {}, screen: {}, clipboard: {} },
});

function makeSyntheticBoxPixels(width, height, bgLuma, patches = []) {
  const buf = new Uint8Array(width * height * 4);
  for (let i = 0; i < width * height; i += 1) {
    buf[i * 4] = bgLuma;
    buf[i * 4 + 1] = bgLuma;
    buf[i * 4 + 2] = bgLuma;
    buf[i * 4 + 3] = 255;
  }
  for (const p of patches) {
    for (let y = p.y; y < Math.min(height, p.y + p.h); y += 1) {
      for (let x = p.x; x < Math.min(width, p.x + p.w); x += 1) {
        const off = (y * width + x) * 4;
        buf[off] = p.luma;
        buf[off + 1] = p.luma;
        buf[off + 2] = p.luma;
      }
    }
  }
  return buf;
}

test("evaluateFrameDiff ignores identical/noisy frames and catches single-glyph subtitle edits", () => {
  const basePixels = makeSyntheticBoxPixels(320, 80, 20, [
    { x: 16, y: 20, w: 60, h: 30, luma: 230 },
  ]);
  const tinyNoisePixels = makeSyntheticBoxPixels(320, 80, 21, [
    { x: 16, y: 20, w: 60, h: 30, luma: 231 },
  ]);
  const addedCharPixels = makeSyntheticBoxPixels(320, 80, 20, [
    { x: 16, y: 20, w: 60, h: 30, luma: 230 },
    { x: 250, y: 20, w: 20, h: 25, luma: 240 },
  ]);

  const sigBase = watchEngine.computeRegionFrameSignatureFromPixels(basePixels, "bgra", 320, 80);
  const sigNoise = watchEngine.computeRegionFrameSignatureFromPixels(tinyNoisePixels, "bgra", 320, 80);
  const sigAdded = watchEngine.computeRegionFrameSignatureFromPixels(addedCharPixels, "bgra", 320, 80);

  assert.equal(watchEngine.evaluateFrameDiff(sigBase, sigBase).changed, false);
  assert.equal(watchEngine.evaluateFrameDiff(sigBase, sigNoise).changed, false);

  const editDiff = watchEngine.evaluateFrameDiff(sigBase, sigAdded);
  assert.equal(editDiff.changed, true);
  assert.ok(editDiff.maxCellDiff >= 18);
});

test("combineRegionSignatures tracks changes across multi-region boxes (Name + Dialogue)", () => {
  const nameA = watchEngine.computeRegionFrameSignatureFromPixels(
    makeSyntheticBoxPixels(160, 40, 15, [{ x: 10, y: 8, w: 40, h: 20, luma: 230 }]),
    "bgra",
    160,
    40
  );
  const nameB = watchEngine.computeRegionFrameSignatureFromPixels(
    makeSyntheticBoxPixels(160, 40, 15, [{ x: 80, y: 8, w: 50, h: 20, luma: 230 }]),
    "bgra",
    160,
    40
  );
  const dialogue = watchEngine.computeRegionFrameSignatureFromPixels(
    makeSyntheticBoxPixels(320, 80, 20, [{ x: 20, y: 20, w: 120, h: 30, luma: 225 }]),
    "bgra",
    320,
    80
  );

  const comp1 = watchEngine.combineRegionSignatures([nameA, dialogue]);
  const comp2 = watchEngine.combineRegionSignatures([nameB, dialogue]);
  assert.ok(comp1 && comp2);
  assert.equal(watchEngine.evaluateFrameDiff(comp1, comp1).changed, false);
  assert.equal(watchEngine.evaluateFrameDiff(comp1, comp2).changed, true);
});

test("createOcrWatchStateMachine debounces typewriter animations, slows down on idle, and resets on blank cutscenes", () => {
  const sm = watchEngine.createOcrWatchStateMachine();
  const makeSig = (charCount) =>
    watchEngine.computeRegionFrameSignatureFromPixels(
      makeSyntheticBoxPixels(320, 80, 18, [
        { x: 12, y: 20, w: Math.min(280, charCount * 24), h: 28, luma: 235 },
      ]),
      "bgra",
      320,
      80,
      charCount === 0
    );

  // Typewriter typing: frame changes at t=0, 100, 200 -> must stay settling (NO premature OCR!)
  assert.equal(sm.observeFrame(makeSig(1), 0, { stabilityMs: 180 }).action, "noop");
  assert.equal(sm.getPhase(), "settling");
  assert.equal(sm.observeFrame(makeSig(2), 100, { stabilityMs: 180 }).action, "noop");
  assert.equal(sm.observeFrame(makeSig(4), 200, { stabilityMs: 180 }).action, "noop");
  // Still settling at t=300 (only 100ms elapsed since last change at t=200)
  assert.equal(sm.observeFrame(makeSig(4), 300, { stabilityMs: 180 }).action, "noop");
  // Stable for 180ms at t=380 -> triggers OCR ONCE!
  const finalSig = makeSig(4);
  const trig = sm.observeFrame(finalSig, 380, { stabilityMs: 180 });
  assert.equal(trig.action, "trigger-ocr");
  assert.equal(trig.reason, "changed_and_stable");

  // Commit OCR -> subsequent identical frames are noop
  sm.markOcrCommitted(finalSig, 420);
  assert.equal(sm.observeFrame(finalSig, 700, { stabilityMs: 180 }).action, "noop");

  // Adaptive polling relaxes after 5s idle
  assert.equal(sm.getNextPollDelayMs(300, 1000), 300);
  assert.ok(sm.getNextPollDelayMs(300, 6000) > 300);

  // Blank cutscene resets committed signature so reappearing same dialogue triggers again
  assert.equal(sm.observeFrame(makeSig(0), 6500, { stabilityMs: 0 }).action, "noop");
  const afterCutscene = sm.observeFrame(finalSig, 6800, { stabilityMs: 0 });
  assert.equal(afterCutscene.action, "trigger-ocr");
  sm.markOcrCommitted(finalSig, 6850);

  // Force trigger scans immediately even on identical frame
  sm.requestForceTrigger();
  const forced = sm.observeFrame(finalSig, 7000, { stabilityMs: 180 });
  assert.equal(forced.action, "trigger-ocr");
  assert.equal(forced.reason, "forced");
});

test("Phase 2 pinned region bounds, content protection, AppShell isolation, and IPC wiring are intact", () => {
  const b0 = watchManagerMod.computeDefaultPinnedRegionBounds(
    { x: 0, y: 0, width: 1920, height: 1080 },
    0
  );
  const b1 = watchManagerMod.computeDefaultPinnedRegionBounds(
    { x: 0, y: 0, width: 1920, height: 1080 },
    1
  );
  assert.ok(b0.width >= 300 && b0.height === 150);
  assert.ok(b1.y < b0.y, "Second pinned region should stack above primary dialogue box");

  const mainSrc = fs.readFileSync(path.resolve("electron/main.ts"), "utf-8");
  const preloadSrc = fs.readFileSync(path.resolve("electron/preload.ts"), "utf-8");
  const watchSrc = fs.readFileSync(path.resolve("electron/screen-ocr-watch.ts"), "utf-8");
  const overlayWinSrc = fs.readFileSync(path.resolve("electron/screen-overlay.ts"), "utf-8");
  const appShellSrc = fs.readFileSync(path.resolve("components/AppShell.tsx"), "utf-8");
  const runtimeSrc = fs.readFileSync(
    path.resolve("components/ScreenTranslatorRuntime.tsx"),
    "utf-8"
  );
  const dashboardSrc = fs.readFileSync(
    path.resolve("app/screen-translator/page.tsx"),
    "utf-8"
  );

  assert.ok(watchSrc.includes("setContentProtection(true)"));
  assert.ok(overlayWinSrc.includes("setContentProtection(true)"));
  assert.ok(appShellSrc.includes('pathname === "/pin-region"'));
  assert.ok(runtimeSrc.includes("onScreenOcrWatchText"));
  assert.ok(dashboardSrc.includes("addScreenOcrRegion"));
  assert.ok(dashboardSrc.includes("handleToggleOcrWatch"));

  for (const channel of [
    "screen-ocr-watch-get-state",
    "screen-ocr-watch-start",
    "screen-ocr-watch-stop",
    "screen-ocr-watch-toggle",
    "screen-ocr-watch-scan-now",
    "screen-ocr-watch-add-region",
    "screen-ocr-watch-select-region",
    "screen-ocr-watch-remove-region",
    "screen-ocr-watch-set-frames-visible",
    "screen-ocr-watch-update-config",
  ]) {
    assert.ok(mainSrc.includes(channel), `electron/main.ts missing ${channel}`);
    assert.ok(preloadSrc.includes(channel), `electron/preload.ts missing ${channel}`);
  }
});

test("replaceRegionAtBounds clamps exact user-drawn bounds, shows frame, and auto-starts watch", () => {
  const createdWindows = [];
  class FakeBrowserWindow {
    constructor(opts) {
      this.bounds = { x: opts.x, y: opts.y, width: opts.width, height: opts.height };
      this.webContents = { on() {} };
      createdWindows.push(this);
    }
    isDestroyed() { return false; }
    setContentProtection() {}
    setAlwaysOnTop() {}
    setVisibleOnAllWorkspaces() {}
    on() {}
    once() {}
    loadURL() { return Promise.resolve(); }
    showInactive() {}
    destroy() {}
    getBounds() { return this.bounds; }
  }

  const fakeMod = loadTsModule("electron/screen-ocr-watch.ts", {
    electron: {
      BrowserWindow: FakeBrowserWindow,
      screen: {
        getAllDisplays: () => [{ workArea: { x: 0, y: 0, width: 1920, height: 1080 } }],
        getPrimaryDisplay: () => ({ workArea: { x: 0, y: 0, width: 1920, height: 1080 } }),
        dipToScreenRect: (_win, r) => r,
      },
      clipboard: {},
    },
  });

  const tmpDir = fs.mkdtempSync(path.join(process.cwd(), ".tmp-ocr-watch-test-"));
  const stateUpdates = [];
  try {
    const manager = fakeMod.createScreenOcrWatchManager({
      userDataDir: tmpDir,
      preloadPath: path.resolve("electron/preload.ts"),
      nextUrl: "http://127.0.0.1:3399",
      isAppUrl: () => true,
      roiCapture: {
        isSupported: () => true,
        probeRegions: () => Promise.resolve([]),
        captureRegionPng: () => Promise.resolve(Buffer.alloc(0)),
      },
      recognizePng: () => Promise.resolve({ text: "", engine: "windows" }),
      onStateChanged: (st) => stateUpdates.push(st),
      onOcrText: () => {},
    });

    manager.addRegion("เก่า 1");
    manager.addRegion("เก่า 2");
    assert.equal(manager.getState().regions.length, 2);

    const next = manager.replaceRegionAtBounds(
      { x: 120.4, y: 240.6, width: 20, height: 10 },
      { label: "ลากเอง", autoStart: true, scanImmediately: false }
    );
    assert.equal(next.regions.length, 1);
    assert.equal(next.regions[0].label, "ลากเอง");
    assert.deepEqual({ ...next.regions[0].bounds }, { x: 120, y: 241, width: 40, height: 24 });
    assert.equal(next.framesVisible, true);
    assert.equal(next.running, true);
    assert.ok(stateUpdates.length > 0);
    manager.dispose();
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});
