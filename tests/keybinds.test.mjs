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
  const source = fs.readFileSync(fullPath, "utf-8");
  const transpiled = ts.transpileModule(source, {
    compilerOptions: {
      module: ts.ModuleKind.CommonJS,
      target: ts.ScriptTarget.ES2020,
      esModuleInterop: true,
    },
  });
  const mod = { exports: {} };
  const wrapper = vm.runInThisContext(
    `(function(exports, require, module, __filename, __dirname) {\n${transpiled.outputText}\n})`,
    { filename: fullPath }
  );
  wrapper(mod.exports, require, mod, fullPath, path.dirname(fullPath));
  return mod.exports;
}

test("keyboardEventToAccelerator uses physical e.code so Thai and Japanese keyboard layouts work reliably", () => {
  const mod = loadTsModule("lib/keybinds.ts");
  const { keyboardEventToAccelerator, formatAcceleratorForDisplay, matchesKeyboardEvent } = mod;

  // Thai layout: pressing physical Ctrl+Shift+E emits e.key="ฎ" or "ำ" with e.code="KeyE"
  const thaiCtrlShiftE = {
    code: "KeyE",
    key: "ฎ",
    ctrlKey: true,
    shiftKey: true,
    altKey: false,
    metaKey: false,
  };
  assert.equal(keyboardEventToAccelerator(thaiCtrlShiftE), "CommandOrControl+Shift+E");
  assert.equal(matchesKeyboardEvent(thaiCtrlShiftE, "CommandOrControl+Shift+E"), true);
  assert.equal(formatAcceleratorForDisplay("CommandOrControl+Shift+E"), "Ctrl + Shift + E");
  assert.equal(formatAcceleratorForDisplay("CommandOrControl+Shift+E", true), "Ctrl+Shift+E");

  // Japanese layout: physical Alt+1 emits e.code="Digit1"
  assert.equal(
    keyboardEventToAccelerator({ code: "Digit1", key: "ぬ", altKey: true }),
    "Alt+1"
  );

  // Function keys, arrows, space, comma
  assert.equal(keyboardEventToAccelerator({ code: "F8", key: "F8" }), "F8");
  assert.equal(keyboardEventToAccelerator({ code: "Space", key: " " }), "Space");
  assert.equal(keyboardEventToAccelerator({ code: "ArrowRight", key: "ArrowRight" }), "Right");
  assert.equal(
    keyboardEventToAccelerator({ code: "Comma", key: "ม", ctrlKey: true }),
    "CommandOrControl+,"
  );

  // Modifier-only and Escape return null
  assert.equal(keyboardEventToAccelerator({ code: "ControlLeft", key: "Control", ctrlKey: true }), null);
  assert.equal(keyboardEventToAccelerator({ code: "ShiftLeft", key: "Shift", shiftKey: true }), null);
  assert.equal(keyboardEventToAccelerator({ code: "Escape", key: "Escape" }), null);

  // Unbound display
  assert.equal(formatAcceleratorForDisplay(""), "ไม่ได้ตั้ง");
});

test("validateKeybind protects global OS shortcuts from bare printable keys and reserved system combos", () => {
  const mod = loadTsModule("lib/keybinds.ts");
  const { validateKeybind } = mod;

  // Global shortcuts: allow Ctrl/Alt combos, standalone F1-F12, and empty (unbind)
  assert.equal(validateKeybind("captureScreen", "CommandOrControl+Shift+E").ok, true);
  assert.equal(validateKeybind("captureScreen", "Alt+Q").ok, true);
  assert.equal(validateKeybind("captureScreen", "F8").ok, true);
  assert.equal(validateKeybind("captureScreen", "").ok, true);
  assert.equal(validateKeybind("toggleWindow", "F9").ok, true);

  // Global shortcuts: reject bare printable or Shift-only printable keys
  assert.equal(validateKeybind("captureScreen", "E").ok, false);
  assert.equal(validateKeybind("captureScreen", "Shift+E").ok, false);
  assert.equal(validateKeybind("captureScreen", "Space").ok, false);

  // Reserved OS combos blocked on all scopes
  assert.equal(validateKeybind("captureScreen", "Alt+F4").ok, false);
  assert.equal(validateKeybind("navTranslation", "Alt+F4").ok, false);

  // In-app / Flashcards shortcuts allow single keys like Space, K, Right
  assert.equal(validateKeybind("flashcardFlip", "Space").ok, true);
  assert.equal(validateKeybind("flashcardMarkKnown", "K").ok, true);
  assert.equal(validateKeybind("flashcardNext", "ArrowRight").normalized, "Right");
});

test("detectKeybindConflicts flags duplicate non-empty keybinds and ignores unbound actions", () => {
  const mod = loadTsModule("lib/keybinds.ts");
  const { DEFAULT_KEYBINDS, detectKeybindConflicts } = mod;

  // Defaults have zero conflicts
  assert.deepEqual(detectKeybindConflicts({ ...DEFAULT_KEYBINDS }), {});

  // Unbound ("") never conflicts even when multiple actions are unbound
  const manyUnbound = {
    ...DEFAULT_KEYBINDS,
    toggleWindow: "",
    navSaved: "",
    flashcardMarkKnown: "",
  };
  assert.deepEqual(detectKeybindConflicts(manyUnbound), {});

  // Duplicate between captureScreen and navOcr flags both
  const dup = {
    ...DEFAULT_KEYBINDS,
    captureScreen: "Alt+2",
  };
  const conflicts = detectKeybindConflicts(dup);
  assert.deepEqual(conflicts.captureScreen, ["navOcr"]);
  assert.deepEqual(conflicts.navOcr, ["captureScreen"]);
});

test("Electron IPC, KeybindSettings UI, SettingsPopover Escape guard, and app wiring are intact", () => {
  const mainSrc = fs.readFileSync(path.resolve("electron/main.ts"), "utf-8");
  const preloadSrc = fs.readFileSync(path.resolve("electron/preload.ts"), "utf-8");
  const popoverSrc = fs.readFileSync(path.resolve("components/SettingsPopover.tsx"), "utf-8");
  const panelSrc = fs.readFileSync(path.resolve("components/SettingsPanel.tsx"), "utf-8");
  const layoutSrc = fs.readFileSync(path.resolve("app/layout.tsx"), "utf-8");
  const ocrSrc = [
    fs.readFileSync(path.resolve("app/ocr/page.tsx"), "utf-8"),
    fs.readFileSync(path.resolve("hooks/useOcrFlow.ts"), "utf-8"),
  ].join("\n");
  const flashSrc = fs.readFileSync(path.resolve("app/flashcards/page.tsx"), "utf-8");

  assert.ok(mainSrc.includes('ipcMain.handle("set-shortcut-recording"'), "Main pauses global shortcuts while recording");
  assert.ok(mainSrc.includes('ipcMain.handle("update-global-keybind"'), "Main exposes update-global-keybind IPC");
  assert.ok(mainSrc.includes("updateTrayMenu()"), "Main refreshes Tray menu label on keybind change");
  assert.ok(preloadSrc.includes("setShortcutRecording:"), "Preload bridges setShortcutRecording");
  assert.ok(preloadSrc.includes("updateGlobalKeybind:"), "Preload bridges updateGlobalKeybind");
  assert.ok(popoverSrc.includes("isKeybindRecordingActive()"), "SettingsPopover ignores Escape while recording keybind");
  assert.ok(panelSrc.includes("<KeybindSettings"), "SettingsPanel mounts KeybindSettings");
  assert.ok(layoutSrc.includes("<GlobalKeybindHandler />"), "RootLayout mounts GlobalKeybindHandler");
  assert.ok(ocrSrc.includes("matchesKeyboardEvent(e, captureShortcut)"), "OCR page uses dynamic captureScreen keybind");
  assert.ok(flashSrc.includes("keybinds.flashcardFlip"), "Flashcards page uses dynamic keybinds");
});
