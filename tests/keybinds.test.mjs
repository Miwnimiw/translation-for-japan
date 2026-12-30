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

test("validateKeybind supports Minecraft-style free keys & gaming mouse buttons while keeping defaults and OS safety guards", () => {
  const mod = loadTsModule("lib/keybinds.ts");
  const {
    DEFAULT_KEYBINDS,
    validateKeybind,
    mouseEventToAccelerator,
    matchesMouseEvent,
    parseMouseAccelerator,
    formatAcceleratorForDisplay,
  } = mod;

  // Default capture shortcut remains Ctrl+Shift+E
  assert.equal(DEFAULT_KEYBINDS.captureScreen, "CommandOrControl+Shift+E");

  // Global shortcuts: allow Ctrl/Alt combos, standalone F1-F12, gaming mouse buttons, and empty (unbind)
  assert.equal(validateKeybind("captureScreen", "CommandOrControl+Shift+E").ok, true);
  assert.equal(validateKeybind("captureScreen", "Alt+Q").ok, true);
  assert.equal(validateKeybind("captureScreen", "F8").ok, true);
  assert.equal(validateKeybind("captureScreen", "").ok, true);
  assert.equal(validateKeybind("toggleWindow", "F9").ok, true);

  // Gaming mouse buttons (Mouse3 = Middle, Mouse4 = Side Back, Mouse5 = Side Forward)
  assert.equal(mouseEventToAccelerator({ button: 0 }), null, "Left click must not bind");
  assert.equal(mouseEventToAccelerator({ button: 2 }), null, "Right click must not bind");
  assert.equal(mouseEventToAccelerator({ button: 1 }), "Mouse3");
  assert.equal(mouseEventToAccelerator({ button: 3 }), "Mouse4");
  assert.equal(mouseEventToAccelerator({ button: 4 }), "Mouse5");
  assert.equal(mouseEventToAccelerator({ button: 3, ctrlKey: true }), "CommandOrControl+Mouse4");
  assert.equal(matchesMouseEvent({ button: 3 }, "Mouse4"), true);
  assert.equal(matchesMouseEvent({ button: 4 }, "Mouse4"), false);
  assert.deepEqual(parseMouseAccelerator("Alt+Mouse5"), {
    button: 5,
    ctrl: false,
    alt: true,
    shift: false,
  });
  assert.equal(formatAcceleratorForDisplay("Mouse4"), "Mouse 4 (ข้าง 1)");
  assert.equal(formatAcceleratorForDisplay("Mouse4", true), "Mouse4");

  const mouse4Valid = validateKeybind("captureScreen", "Mouse4");
  assert.equal(mouse4Valid.ok, true);
  assert.equal(mouse4Valid.warning, undefined);
  assert.equal(validateKeybind("captureScreen", "Mouse5").ok, true);
  assert.equal(validateKeybind("captureScreen", "Mouse3").ok, true);
  assert.equal(validateKeybind("captureScreen", "Ctrl+Mouse4").ok, true);
  assert.equal(validateKeybind("captureScreen", "Mouse1").ok, false);
  assert.equal(validateKeybind("captureScreen", "Mouse2").ok, false);

  // Minecraft-style freedom: bare single keys are allowed on global scope with a non-blocking tip warning
  const bareKey = validateKeybind("captureScreen", "E");
  assert.equal(bareKey.ok, true);
  assert.ok(bareKey.warning && bareKey.warning.length > 0);
  assert.equal(validateKeybind("captureScreen", "Shift+E").ok, true);
  assert.equal(validateKeybind("captureScreen", "Space").ok, true);

  // Reserved OS combos remain blocked on all scopes
  assert.equal(validateKeybind("captureScreen", "Alt+F4").ok, false);
  assert.equal(validateKeybind("navTranslation", "Alt+F4").ok, false);

  // In-app / Flashcards shortcuts allow single keys like Space, K, Right with no warning
  assert.equal(validateKeybind("flashcardFlip", "Space").ok, true);
  assert.equal(validateKeybind("flashcardFlip", "Space").warning, undefined);
  assert.equal(validateKeybind("flashcardMarkKnown", "K").ok, true);
  assert.equal(validateKeybind("flashcardNext", "ArrowRight").normalized, "Right");
});

test("electron/mouse-hook parses gaming mouse bindings and formats WH_MOUSE_LL rule tokens", () => {
  const hookMod = loadTsModule("electron/mouse-hook.ts");
  assert.equal(hookMod.isMouseShortcut("CommandOrControl+Shift+E"), false);
  assert.equal(hookMod.isMouseShortcut("Mouse4"), true);
  assert.equal(hookMod.isMouseShortcut("Alt+Mouse5"), true);

  const spec = hookMod.parseMouseShortcutSpec("CommandOrControl+Shift+Mouse4");
  assert.deepEqual(spec, { button: 4, ctrl: true, alt: false, shift: true });
  assert.equal(hookMod.formatBindingRuleToken("capture", spec), "capture:4:1:0:1");

  const plainM5 = hookMod.parseMouseShortcutSpec("Mouse5");
  assert.deepEqual(plainM5, { button: 5, ctrl: false, alt: false, shift: false });
  assert.equal(hookMod.formatBindingRuleToken("toggle", plainM5), "toggle:5:0:0:0");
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
  const keybindUiSrc = fs.readFileSync(path.resolve("components/settings/KeybindSettings.tsx"), "utf-8");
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
  assert.ok(mainSrc.includes("WindowsMouseHookManager"), "Main integrates WindowsMouseHookManager for gaming mouse OCR shortcuts");
  assert.ok(keybindUiSrc.includes("mouseEventToAccelerator"), "KeybindSettings captures gaming mouse buttons while recording");
  assert.ok(ocrSrc.includes("matchesKeyboardEvent(e, captureShortcut)"), "OCR page uses dynamic captureScreen keybind");
  assert.ok(ocrSrc.includes("matchesMouseEvent(e, captureShortcut)"), "OCR page supports dynamic mouse captureScreen keybind");
  assert.ok(flashSrc.includes("keybinds.flashcardFlip"), "Flashcards page uses dynamic keybinds");
});
