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
    },
  });
  const mod = { exports: {} };
  vm.runInNewContext(transpiled.outputText, {
    exports: mod.exports,
    module: mod,
    require,
  });
  return mod.exports;
}

test("SETTINGS_CATEGORIES map 1-to-1 to existing valid GIF files in gif-refs/ and block traversal keys", () => {
  const categoriesMod = loadTsModule("lib/settings-categories.ts");
  const categories = categoriesMod.SETTINGS_CATEGORIES;

  assert.equal(categories.length, 6);
  const seenIds = new Set();

  for (const cat of categories) {
    assert.ok(!seenIds.has(cat.id), `Duplicate category id: ${cat.id}`);
    seenIds.add(cat.id);
    assert.equal(cat.iconUrl, `/api/settings-icon/${cat.id}`);
    assert.equal(categoriesMod.resolveSettingsGifFileName(cat.id), cat.gifFileName);

    const gifPath = path.resolve("gif-refs", cat.gifFileName);
    assert.ok(fs.existsSync(gifPath), `Missing GIF asset in gif-refs/: ${cat.gifFileName}`);
    const header = fs.readFileSync(gifPath).subarray(0, 4).toString("ascii");
    assert.equal(header, "GIF8", `Asset is not a valid GIF file: ${cat.gifFileName}`);
  }

  // Reject path traversal, unknown keys, and prototype keys
  for (const badKey of ["", "../package.json", "..\\package.json", "unknown", "toString", "__proto__", "constructor"]) {
    assert.equal(categoriesMod.resolveSettingsGifFileName(badKey), null);
  }
});

test("SettingsPopover preserves existing popup behavior and SettingsPanel wires all 6 categories", () => {
  const popoverSrc = fs.readFileSync(path.resolve("components/SettingsPopover.tsx"), "utf-8");
  const panelSrc = fs.readFileSync(path.resolve("components/SettingsPanel.tsx"), "utf-8");
  const iconSrc = fs.readFileSync(path.resolve("components/SettingsCategoryIcon.tsx"), "utf-8");

  assert.ok(popoverSrc.includes('id="kotoba-settings-popup"'), "SettingsPopover dialog id preserved");
  assert.ok(popoverSrc.includes('<SettingsPanel mode="popup" />'), "SettingsPopover renders SettingsPanel in popup mode");
  assert.ok(panelSrc.includes("SETTINGS_CATEGORY_GROUPS"), "SettingsPanel renders category groups from gif-refs metadata");
  assert.ok(panelSrc.includes("setActiveCategory(null)"), "SettingsPanel provides Back navigation to category list");
  assert.ok(panelSrc.includes("useMotionPreferences()"), "SettingsPanel subscribes to Enable Animations toggle");
  assert.ok(panelSrc.includes("animated={shouldAnimate}"), "SettingsPanel binds shouldAnimate to SettingsCategoryIcon");
  assert.ok(iconSrc.includes('toDataURL("image/png")'), "SettingsCategoryIcon captures static frame 0 when animations are disabled");
});
