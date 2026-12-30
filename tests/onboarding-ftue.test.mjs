import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import vm from "node:vm";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const ts = require("typescript");

function loadTsModule(relPath, contextExtras = {}) {
  const fullPath = path.resolve(relPath);
  const source = fs.readFileSync(fullPath, "utf-8");
  const transpiled = ts.transpileModule(source, {
    compilerOptions: {
      module: ts.ModuleKind.CommonJS,
      target: ts.ScriptTarget.ES2020,
      esModuleInterop: true,
    },
  });
  const mod = { exports: {} };
  vm.runInNewContext(transpiled.outputText, {
    exports: mod.exports,
    module: mod,
    require,
    Date,
    ...contextExtras,
  });
  return mod.exports;
}

function makeMemoryStorage() {
  const map = new Map();
  return {
    getItem: (k) => (map.has(k) ? map.get(k) : null),
    setItem: (k, v) => map.set(k, String(v)),
    removeItem: (k) => map.delete(k),
  };
}

test("shouldAutoShowOnboarding enforces first-visit, dontShowAgain, completed, and session skip rules", () => {
  const mod = loadTsModule("lib/onboarding.ts");

  // Brand-new first-time user -> shows welcome popup
  assert.equal(
    mod.shouldAutoShowOnboarding({ dontShowAgain: false, completed: false }, false),
    true
  );

  // Skipped WITHOUT ticking "ไม่ขึ้นแสดงหน้านี้อีก" -> stays hidden this session only
  assert.equal(
    mod.shouldAutoShowOnboarding({ dontShowAgain: false, completed: false }, true),
    false
  );

  // Ticked "ไม่ขึ้นแสดงหน้านี้อีก" -> never auto-shows even on fresh sessions
  assert.equal(
    mod.shouldAutoShowOnboarding({ dontShowAgain: true, completed: false }, false),
    false
  );

  // Completed tutorial -> never auto-shows on fresh sessions
  assert.equal(
    mod.shouldAutoShowOnboarding({ dontShowAgain: false, completed: true }, false),
    false
  );
});

test("onboarding state persists across localStorage/sessionStorage and sanitizes corrupt values", () => {
  const localStorage = makeMemoryStorage();
  const sessionStorage = makeMemoryStorage();
  const dispatched = [];
  const fakeWindow = {
    localStorage,
    sessionStorage,
    dispatchEvent: (ev) => dispatched.push(ev),
  };
  class FakeCustomEvent {
    constructor(type, init) {
      this.type = type;
      this.detail = init?.detail;
    }
  }

  const mod = loadTsModule("lib/onboarding.ts", {
    window: fakeWindow,
    CustomEvent: FakeCustomEvent,
  });

  // Corrupt JSON falls back cleanly to defaults
  localStorage.setItem(mod.ONBOARDING_STORAGE_KEY, "{broken-json");
  const fallback = mod.getOnboardingState();
  assert.equal(fallback.dontShowAgain, false);
  assert.equal(fallback.completed, false);
  assert.equal(fallback.selectedGoal, "study");

  // Save goal + dontShowAgain
  const saved = mod.saveOnboardingState({ selectedGoal: "game", dontShowAgain: true });
  assert.equal(saved.selectedGoal, "game");
  assert.equal(saved.dontShowAgain, true);
  assert.equal(mod.getOnboardingState().dontShowAgain, true);
  assert.equal(mod.shouldAutoShowOnboarding(mod.getOnboardingState(), false), false);

  // Session-only dismiss
  mod.resetOnboardingState();
  assert.equal(mod.isOnboardingDismissedForSession(), false);
  mod.dismissOnboardingForSession();
  assert.equal(mod.isOnboardingDismissedForSession(), true);

  // Replay trigger event
  mod.dispatchOpenOnboarding("tutorial");
  assert.equal(dispatched.length, 1);
  assert.equal(dispatched[0].type, mod.ONBOARDING_OPEN_EVENT);
  assert.equal(dispatched[0].detail.mode, "tutorial");
});

test("FTUE wiring keeps Overlay isolated and exposes replay buttons in Home and User Guide", () => {
  const appShell = fs.readFileSync(path.resolve("components/AppShell.tsx"), "utf-8");
  const overlayGuardIdx = appShell.indexOf('pathname === "/overlay"');
  const onboardingIdx = appShell.indexOf("<OnboardingModal />");
  assert.ok(overlayGuardIdx > 0 && onboardingIdx > overlayGuardIdx, "OnboardingModal must mount ONLY after frameless overlay route guard");

  const modalSrc = fs.readFileSync(path.resolve("components/OnboardingModal.tsx"), "utf-8");
  assert.ok(modalSrc.includes("ไม่ขึ้นแสดงหน้านี้อีก"));
  assert.ok(modalSrc.includes("เริ่ม Tutorial แนะนำการใช้งาน"));
  assert.ok(modalSrc.includes("shouldAutoShowOnboarding"));
  assert.ok(modalSrc.includes("dismissOnboardingForSession"));

  const homeSrc = fs.readFileSync(path.resolve("app/page.tsx"), "utf-8");
  assert.ok(homeSrc.includes("dispatchOpenOnboarding"));

  const guideViewSrc = fs.readFileSync(path.resolve("components/UserGuideView.tsx"), "utf-8");
  assert.ok(guideViewSrc.includes("dispatchOpenOnboarding"));
});
