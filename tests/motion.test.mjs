import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import vm from "node:vm";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const ts = require("typescript");

function loadMotionModule() {
  const filePath = path.resolve("lib/motion.ts");
  const source = fs.readFileSync(filePath, "utf-8");
  const transpiled = ts.transpileModule(source, {
    compilerOptions: {
      module: ts.ModuleKind.CommonJS,
      target: ts.ScriptTarget.ES2020,
    },
  });
  const mod = { exports: {} };
  const fn = new vm.Script(`(function(exports, require, module) { ${transpiled.outputText} })`);
  fn.runInThisContext()(mod.exports, require, mod);
  return mod.exports;
}

const motion = loadMotionModule();

test("motion defaults and speed/intensity token resolution", () => {
  assert.deepEqual(motion.DEFAULT_MOTION_PREFERENCES, {
    version: 1,
    animationsEnabled: true,
    speed: "normal",
    intensity: "balanced",
    reduceMotion: null,
  });

  const fast = motion.resolveMotionState(
    { ...motion.DEFAULT_MOTION_PREFERENCES, speed: "fast", intensity: "subtle" },
    false
  );
  assert.equal(fast.durations.baseMs, 120);
  assert.equal(fast.cssVars["--motion-duration-base"], "120ms");
  assert.equal(fast.cssVars["--motion-page-offset"], "6px");
  assert.equal(fast.shouldAnimate, true);
  assert.equal(fast.shouldUse3DFlip, true);
  assert.equal(fast.shouldCrossfadeWallpaper, true);

  const normal = motion.resolveMotionState(motion.DEFAULT_MOTION_PREFERENCES, false);
  assert.equal(normal.durations.baseMs, 200);
  assert.equal(normal.cssVars["--motion-duration-base"], "200ms");
  assert.equal(normal.cssVars["--motion-page-offset"], "12px");

  const slow = motion.resolveMotionState(
    { ...motion.DEFAULT_MOTION_PREFERENCES, speed: "slow", intensity: "expressive" },
    false
  );
  assert.equal(slow.durations.baseMs, 320);
  assert.equal(slow.cssVars["--motion-duration-base"], "320ms");
  assert.equal(slow.cssVars["--motion-page-offset"], "18px");
  assert.equal(slow.cssVars["--motion-modal-scale"], "0.93");
});

test("master toggle OFF disables all non-essential animations regardless of speed/intensity", () => {
  const off = motion.resolveMotionState(
    {
      version: 1,
      animationsEnabled: false,
      speed: "slow",
      intensity: "expressive",
      reduceMotion: false,
    },
    false
  );

  assert.equal(off.shouldAnimate, false);
  assert.equal(off.shouldUseTransformMotion, false);
  assert.equal(off.shouldUse3DFlip, false);
  assert.equal(off.shouldCrossfadeWallpaper, false);
  assert.equal(off.durations.baseMs, 0);
  assert.equal(off.durations.enterMs, 0);
  assert.equal(off.durations.exitMs, 0);
  assert.equal(off.durations.flipMs, 0);
  assert.equal(off.durations.wallpaperMs, 0);
  assert.equal(off.cssVars["--motion-page-offset"], "0px");
  assert.equal(off.cssVars["--motion-modal-scale"], "1");
  assert.equal(off.cssVars["--motion-card-lift"], "0px");
  assert.equal(off.cssVars["--motion-press-scale"], "1");
});

test("single master switch keeps animations active even when OS reduced-motion is true", () => {
  // Default (animationsEnabled: true, reduceMotion: null) plays full motion even on Windows with VisualFXSetting=3
  const enabledWithOsReduced = motion.resolveMotionState(motion.DEFAULT_MOTION_PREFERENCES, true);
  assert.equal(enabledWithOsReduced.osPrefersReducedMotion, true);
  assert.equal(enabledWithOsReduced.effectiveReducedMotion, false);
  assert.equal(enabledWithOsReduced.shouldAnimate, true);
  assert.equal(enabledWithOsReduced.shouldUseTransformMotion, true);
  assert.equal(enabledWithOsReduced.shouldUse3DFlip, true);
  assert.equal(enabledWithOsReduced.shouldCrossfadeWallpaper, true);
  assert.equal(enabledWithOsReduced.cssVars["--motion-page-offset"], "12px");
  assert.equal(enabledWithOsReduced.cssVars["--motion-modal-scale"], "0.955");

  // Turning animationsEnabled OFF stops all non-essential motion immediately
  const disabled = motion.resolveMotionState(
    { ...motion.DEFAULT_MOTION_PREFERENCES, animationsEnabled: false },
    false
  );
  assert.equal(disabled.effectiveReducedMotion, true);
  assert.equal(disabled.shouldAnimate, false);
  assert.equal(disabled.shouldUseTransformMotion, false);
  assert.equal(disabled.shouldUse3DFlip, false);
  assert.equal(disabled.shouldCrossfadeWallpaper, false);
  assert.equal(disabled.cssVars["--motion-page-offset"], "0px");

  // Explicit legacy reduceMotion: true still enforces reduced motion if present
  const forceOn = motion.resolveMotionState(
    { ...motion.DEFAULT_MOTION_PREFERENCES, reduceMotion: true },
    false
  );
  assert.equal(forceOn.effectiveReducedMotion, true);
  assert.equal(forceOn.shouldUse3DFlip, false);
  assert.equal(forceOn.shouldCrossfadeWallpaper, false);
});

test("validateMotionPreferences sanitizes corrupt payloads safely", () => {
  assert.deepEqual(motion.validateMotionPreferences(null), motion.DEFAULT_MOTION_PREFERENCES);
  assert.deepEqual(motion.validateMotionPreferences("bad"), motion.DEFAULT_MOTION_PREFERENCES);
  assert.deepEqual(
    motion.validateMotionPreferences({
      animationsEnabled: "yes",
      speed: "ludicrous",
      intensity: 99,
      reduceMotion: "auto",
    }),
    motion.DEFAULT_MOTION_PREFERENCES
  );
});

test("localStorage persistence round-trip and DOM CSS token application", () => {
  const store = new Map();
  const prevWindow = globalThis.window;
  const prevDocument = globalThis.document;

  const setProps = new Map();
  const dataset = {};
  globalThis.window = {
    localStorage: {
      getItem: (k) => (store.has(k) ? store.get(k) : null),
      setItem: (k, v) => store.set(k, String(v)),
    },
  };
  globalThis.document = {
    documentElement: {
      dataset,
      style: {
        setProperty: (k, v) => setProps.set(k, v),
      },
    },
  };

  try {
    const saved = {
      version: 1,
      animationsEnabled: false,
      speed: "fast",
      intensity: "subtle",
      reduceMotion: true,
    };
    motion.saveMotionPreferences(saved);
    const loaded = motion.loadMotionPreferences();
    assert.deepEqual(loaded, saved);

    const resolved = motion.resolveMotionState(loaded, false);
    motion.applyMotionStateToDocument(resolved);
    assert.equal(dataset.motion, "off");
    assert.equal(dataset.motionSpeed, "fast");
    assert.equal(dataset.motionIntensity, "subtle");
    assert.equal(dataset.reducedMotion, "on");
    assert.equal(setProps.get("--motion-duration-base"), "0ms");
    assert.equal(setProps.get("--motion-duration-flip"), "0ms");
  } finally {
    if (prevWindow === undefined) delete globalThis.window;
    else globalThis.window = prevWindow;
    if (prevDocument === undefined) delete globalThis.document;
    else globalThis.document = prevDocument;
  }
});
