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
    URL,
  });
  return mod.exports;
}

function walkTree(node, visitor) {
  if (Array.isArray(node)) {
    for (const item of node) {
      walkTree(item, visitor);
    }
    return;
  }
  if (node && typeof node === "object") {
    visitor(node);
    for (const value of Object.values(node)) {
      walkTree(value, visitor);
    }
  }
}

test("USER_GUIDE_CONTENT has unique non-empty guide.* keys and expected 6 tabs", () => {
  const guideMod = loadTsModule("lib/user-guide-content.ts");
  const { GUIDE_TABS, USER_GUIDE_CONTENT } = guideMod;

  assert.equal(GUIDE_TABS.length, 6);
  assert.deepEqual(
    Array.from(GUIDE_TABS, (t) => t.label),
    ["เริ่มเร็ว", "API Key", "Zero-Token", "โควตา/Error", "ฟีเจอร์", "แก้ปัญหา/FAQ"]
  );

  const keys = [];
  const seenKeys = new Set();
  walkTree(USER_GUIDE_CONTENT, (obj) => {
    if (Object.prototype.hasOwnProperty.call(obj, "key")) {
      const k = obj.key;
      assert.equal(typeof k, "string", "Guide key must be a string");
      assert.ok(k.trim().length > 0, "Guide key must be non-empty");
      assert.ok(
        /^guide\.[a-z0-9-]+(\.[a-z0-9-]+)+$/.test(k),
        `Guide key must follow stable guide.* convention: ${k}`
      );
      assert.ok(!seenKeys.has(k), `Duplicate guide key found: ${k}`);
      seenKeys.add(k);
      keys.push(k);
    }
  });

  assert.ok(keys.length >= 40, `Expected comprehensive guide keys, got ${keys.length}`);
});

test("Every targetCategory in USER_GUIDE_CONTENT exists in SETTINGS_CATEGORY_MAP and leaves SETTINGS_CATEGORIES unchanged", () => {
  const guideMod = loadTsModule("lib/user-guide-content.ts");
  const categoriesMod = loadTsModule("lib/settings-categories.ts");

  assert.equal(categoriesMod.SETTINGS_CATEGORIES.length, 6);
  assert.deepEqual(
    Array.from(categoriesMod.SETTINGS_CATEGORIES, (c) => c.id),
    ["language", "personalization", "gemini", "local-cloud", "desktop", "data"]
  );

  const referencedTargets = [];
  walkTree(guideMod.USER_GUIDE_CONTENT, (obj) => {
    if (Object.prototype.hasOwnProperty.call(obj, "targetCategory") && obj.targetCategory !== undefined) {
      referencedTargets.push(obj.targetCategory);
      assert.ok(
        Object.prototype.hasOwnProperty.call(categoriesMod.SETTINGS_CATEGORY_MAP, obj.targetCategory),
        `Unknown targetCategory referenced in guide: ${obj.targetCategory}`
      );
    }
  });

  assert.ok(referencedTargets.length >= 10, "Guide should provide internal category jump links");
  for (const required of ["language", "gemini", "local-cloud", "desktop", "data"]) {
    assert.ok(
      referencedTargets.includes(required),
      `Expected at least one deep-link to category: ${required}`
    );
  }
});

test("All external URLs in USER_GUIDE_CONTENT use https:// and external-link helper enforces strict safety", () => {
  const guideMod = loadTsModule("lib/user-guide-content.ts");
  const { USER_GUIDE_CONTENT, isSafeGuideExternalUrl, openGuideExternalUrl } = guideMod;

  const foundUrls = [];
  walkTree(USER_GUIDE_CONTENT, (obj) => {
    if (Object.prototype.hasOwnProperty.call(obj, "url")) {
      foundUrls.push(obj.url);
      assert.equal(
        isSafeGuideExternalUrl(obj.url),
        true,
        `Guide external URL must strictly use https://: ${obj.url}`
      );
      assert.equal(obj.verifyExternal, true, `External link should carry verifyExternal: true (${obj.url})`);
    }
  });

  assert.ok(foundUrls.length >= 4, "Expected Google AI Studio, Rate Limits, Ollama, and LM Studio links");

  // Reject unsafe protocols, credentials, whitespace, and malformed URLs
  for (const unsafe of [
    "",
    "   ",
    "http://aistudio.google.com/apikey",
    "javascript:alert(1)",
    "data:text/html,<h1>x</h1>",
    "file:///C:/Windows/System32",
    "https://user:pass@example.com/",
    " https://ollama.com",
    "not-a-url",
  ]) {
    assert.equal(isSafeGuideExternalUrl(unsafe), false, `Expected unsafe URL rejected: ${unsafe}`);
  }

  // Electron openExternal delegation
  const opened = [];
  const fakeElectron = {
    isElectron: true,
    openExternal: async (u) => {
      opened.push(u);
    },
  };
  assert.equal(openGuideExternalUrl("https://ollama.com", fakeElectron), true);
  assert.deepEqual(opened, ["https://ollama.com"]);

  // Never calls openExternal for unsafe URLs
  assert.equal(openGuideExternalUrl("javascript:alert(1)", fakeElectron), false);
  assert.equal(openGuideExternalUrl("http://127.0.0.1:11434", fakeElectron), false);
  assert.deepEqual(opened, ["https://ollama.com"]);

  // Web environment (no electronAPI) returns false so standard <a target="_blank"> handles navigation
  assert.equal(openGuideExternalUrl("https://ollama.com", undefined), false);
  assert.equal(openGuideExternalUrl("https://ollama.com", {}), false);
});

test("USER_GUIDE_CONTENT preserves exact verified UI labels, exact error messages, and avoids raw tags or unimplemented promises", () => {
  const guideMod = loadTsModule("lib/user-guide-content.ts");
  const serialized = JSON.stringify(guideMod.USER_GUIDE_CONTENT);

  const requiredLabels = [
    "ภาษาเริ่มต้น",
    "Gemini API Configuration",
    "ตั้งค่า Gemini API Key สำหรับโปรแกรมนี้",
    "วาง API Key จาก Google AI Studio",
    "ใส่คีย์ใหม่เพื่อแทนที่คีย์เดิม",
    "Save",
    "Remove",
    "Recheck",
    "บันทึก API Key แล้ว",
    "ลบ API Key ที่บันทึกไว้แล้ว",
    "เชื่อมต่อ Gemini API สำเร็จ",
    "ไม่สามารถเชื่อมต่อ Gemini API ได้",
    "Local Cloud & Zero-Token Mode",
    "เปิดใช้งานพจนานุกรมในเครื่อง",
    "จัดการชุดพจนานุกรม",
    "นำเข้า Pack (.json)",
    "กู้คืนชุดเริ่มต้น",
    "AI ยังไม่ตรวจ",
    "จากพจนานุกรมในเครื่อง (0 Token)",
    "แปลละเอียดด้วย AI",
    "เปิดใช้งาน Local AI Mode (Zero-Token)",
    "ทดสอบการเชื่อมต่อ & โหลดรายชื่อโมเดล",
    "โมเดลที่ใช้แปล (Model)",
    "สลับไปใช้ Gemini API อัตโนมัติเมื่อ Local AI ไม่ตอบสนอง",
    "แปลละเอียดด้วย Gemini AI",
    "ลองแปลด้วย Gemini AI แทน",
    "Desktop App",
    "Windows OCR",
    "Auto (Hybrid)",
    "Gemini AI",
    "Data",
    "Clear All Data",
  ];

  for (const label of requiredLabels) {
    assert.ok(serialized.includes(label), `Missing verified UI label in guide content: ${label}`);
  }

  // Must not leak raw editorial markers or promise unimplemented features
  const forbiddenSnippets = [
    "[VERIFY]",
    "[SCREENSHOT:",
    "Audio Captions",
    "Lecture Mode",
    "27,829",
  ];
  for (const forbidden of forbiddenSnippets) {
    assert.ok(
      !serialized.includes(forbidden),
      `Forbidden raw marker or unimplemented feature claim found: ${forbidden}`
    );
  }

  // Cross-check every exact error message against the live source files
  const geminiSrc = fs.readFileSync(path.resolve("lib/gemini.ts"), "utf-8");
  const localLlmSrc = fs.readFileSync(path.resolve("lib/local-llm.ts"), "utf-8");
  const translationPageSrc = fs.readFileSync(path.resolve("app/translation/page.tsx"), "utf-8");

  const errors = guideMod.USER_GUIDE_CONTENT.quotaErrors.errors;
  const geminiErrors = errors.filter((e) => e.group === "gemini");
  const localAiErrors = errors.filter((e) => e.group === "local-ai");
  const clientErrors = errors.filter((e) => e.group === "client");

  assert.equal(geminiErrors.length, 18, "Expected all 18 verified Gemini error messages");
  assert.ok(localAiErrors.length >= 3, "Expected Local AI error messages");
  assert.equal(clientErrors.length, 1, "Expected client offline fallback message");

  for (const entry of geminiErrors) {
    assert.ok(
      geminiSrc.includes(entry.exactMessage),
      `Gemini guide error message does not match lib/gemini.ts verbatim: ${entry.exactMessage}`
    );
  }
  for (const entry of localAiErrors) {
    assert.ok(
      localLlmSrc.includes(entry.exactMessage),
      `Local AI guide error message does not match lib/local-llm.ts verbatim: ${entry.exactMessage}`
    );
  }
  for (const entry of clientErrors) {
    assert.ok(
      translationPageSrc.includes(entry.exactMessage),
      `Client guide error message does not match app/translation/page.tsx verbatim: ${entry.exactMessage}`
    );
  }
});
