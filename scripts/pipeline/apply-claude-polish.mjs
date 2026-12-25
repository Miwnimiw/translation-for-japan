/**
 * Kotoba JMdict Pipeline — Claude Review Export & Polish Patcher
 *
 * Commands:
 *   1. `export` (default):
 *      Creates `data-out/claude-review/to-claude/review-{v16-all,ext1,ext2,ext3,ext4}.json`
 *      (200 stratified entries per pack = 1,000 entries total) + `PROMPT-FOR-CLAUDE-REVIEW.txt`.
 *   2. `apply`:
 *      Reads all `.json` / `.txt` replies in `data-out/claude-review/from-claude/`,
 *      validates every edited entry with `validateSingleEntryV3()`, patches matching
 *      `(term, reading)` entries in `data-out/translated/*.json`, and re-validates
 *      each modified pack with `parseDictionaryPackFile()`.
 *
 * Usage:
 *   node scripts/pipeline/apply-claude-polish.mjs export
 *   node scripts/pipeline/apply-claude-polish.mjs apply
 */

import fs from "node:fs";
import path from "node:path";
import { DATA_OUT_DIR, loadRepoTsModule } from "./shared.mjs";
import { validateSingleEntryV3 } from "./pilot-v3.mjs";

const TRANSLATED_DIR = path.join(DATA_OUT_DIR, "translated");
const REVIEW_ROOT = path.join(DATA_OUT_DIR, "claude-review");
const TO_CLAUDE_DIR = path.join(REVIEW_ROOT, "to-claude");
const FROM_CLAUDE_DIR = path.join(REVIEW_ROOT, "from-claude");
const PROMPT_PATH = path.join(REVIEW_ROOT, "PROMPT-FOR-CLAUDE-REVIEW.txt");

const PACK_FILES = {
  "v16-all": "kotoba-jmdict-all-th-v16.json",
  ext1: "kotoba-jmdict-ext1-50k-th-v17.json",
  ext2: "kotoba-jmdict-ext2-50k-th-v17.json",
  ext3: "kotoba-jmdict-ext3-50k-th-v17.json",
  ext4: "kotoba-jmdict-ext4-50k-th-v17.json",
};

const CLAUDE_REVIEW_PROMPT = `คุณคือบรรณาธิการพจนานุกรมญี่ปุ่น-ไทยมืออาชีพสำหรับแอป Kotoba

ฉันจะแนบไฟล์ JSON รายการคำศัพท์ญี่ปุ่นที่แปลเป็นภาษาไทยไว้แล้ว (แต่ละข้อมี pack, term, reading, pos, meanings, englishGloss)
หน้าที่ของคุณคือ **ตรวจคุณภาพคำแปลไทยทุกข้อ** และ **เกลาเฉพาะคำที่แปลแข็ง แปลตรงตัวจากอังกฤษเกินไป สะกดผิด หรือไม่ตรงชนิดคำ (POS)** ให้เป็นภาษาไทยพจนานุกรมที่สั้น กระชับ เป็นธรรมชาติ และแม่นยำขึ้น

รูปแบบคำตอบ: ส่งคืนเป็น **JSON Array เฉพาะรายการที่มีการแก้ไขเท่านั้น** (คำไหนดีอยู่แล้วไม่ต้องส่งกลับมา):
[
  {
    "pack": "ext1",
    "term": "ตัวอย่าง",
    "reading": "れい",
    "meanings": ["ความหมายที่เกลาใหม่ 1", "ความหมายที่เกลาใหม่ 2"]
  }
]

กฎเหล็กที่ห้ามผิด (ระบบจะตรวจอัตโนมัติ):
1. คงค่า "pack", "term", "reading" ให้ตรงกับต้นฉบับทุกตัวอักษร
2. "meanings" ต้องมี 1–3 ความหมาย สั้นกระชับ (2–35 ตัวอักษร, ไม่เกิน 100 ตัวอักษร), เรียงความหมายที่ใช้บ่อยสุดขึ้นก่อน, ห้ามซ้ำกัน
3. อักขระที่อนุญาตมีเฉพาะ: ภาษาไทย (ก-ฮ สระ วรรณยุกต์ ไม้ยมก), ตัวเลขอารบิก (0-9), ช่องว่าง, และเครื่องหมาย ( ) , . / · … ! ? - เท่านั้น และต้องมีอักษรไทยอย่างน้อย 1 ตัว (ห้ามตัวเลขล้วน)
4. ห้ามมีเด็ดขาด: อักษรอังกฤษ (A-Z, a-z), ญี่ปุ่น, เกาหลี, รัสเซีย, เครื่องหมายคำพูด (" '), โคลอน (:), เซมิโคลอน (;), วงเล็บเหลี่ยม ([ ])
5. ห้ามใส่เลขนำหน้า ("1. ") และห้ามเชื่อมหลายความหมายในช่องเดียวด้วย "; " หรือ " / "
6. ให้ตรงชนิดคำ (POS): คำนาม (noun) แปลเป็นคำนาม/การ..., กริยา (v1/v5/vs/vk) แปลเป็นคำกริยาไม่ใช่ "การ...", คุณศัพท์ (adj-i/adj-na) แปลเป็นคำคุณศัพท์ที่เป็นธรรมชาติ

กรุณาตรวจไฟล์ที่แนบมาและส่งคืน JSON Array เฉพาะรายการที่ควรปรับปรุง:
`;

function extractJsonArray(rawText) {
  const trimmed = String(rawText ?? "").trim();
  if (!trimmed) throw new Error("Empty file");
  const fenceMatch = trimmed.match(/```(?:json)?\s*([\s\S]*?)```/i);
  const candidate = fenceMatch ? fenceMatch[1].trim() : trimmed;
  try {
    const parsed = JSON.parse(candidate);
    if (Array.isArray(parsed)) return parsed;
  } catch {
    // fall through
  }
  const start = candidate.indexOf("[");
  const end = candidate.lastIndexOf("]");
  if (start === -1 || end === -1 || end <= start) throw new Error("Could not locate JSON array");
  const parsed = JSON.parse(candidate.slice(start, end + 1));
  if (!Array.isArray(parsed)) throw new Error("Not a JSON array");
  return parsed;
}

function runExport(sampleSize = 200) {
  fs.mkdirSync(TO_CLAUDE_DIR, { recursive: true });
  fs.mkdirSync(FROM_CLAUDE_DIR, { recursive: true });
  fs.writeFileSync(PROMPT_PATH, CLAUDE_REVIEW_PROMPT, "utf8");

  for (const [packKey, fileName] of Object.entries(PACK_FILES)) {
    const fullPath = path.join(TRANSLATED_DIR, fileName);
    if (!fs.existsSync(fullPath)) continue;
    const pack = JSON.parse(fs.readFileSync(fullPath, "utf8"));
    const entries = pack.entries ?? [];
    const step = Math.max(1, Math.floor(entries.length / sampleSize));
    const sample = [];
    for (let i = 0; i < entries.length && sample.length < sampleSize; i += step) {
      const e = entries[i];
      sample.push({
        pack: packKey,
        term: e.term,
        reading: e.reading,
        pos: e.posTags?.[0] ?? "",
        meanings: e.meanings,
        englishGloss: e.englishGloss,
      });
    }
    const outPath = path.join(TO_CLAUDE_DIR, `review-${packKey}.json`);
    fs.writeFileSync(outPath, JSON.stringify(sample, null, 2) + "\n", "utf8");
    console.log(`[claude-review] exported ${sample.length} entries -> ${outPath}`);
  }
  console.log(`[claude-review] prompt saved -> ${PROMPT_PATH}`);
  console.log(`[claude-review] drop Claude's JSON replies into -> ${FROM_CLAUDE_DIR}`);
}

function runApply() {
  if (!fs.existsSync(FROM_CLAUDE_DIR)) {
    throw new Error(`Missing folder: ${FROM_CLAUDE_DIR}`);
  }
  const files = fs
    .readdirSync(FROM_CLAUDE_DIR)
    .filter((f) => /\.(json|txt)$/i.test(f))
    .sort();
  if (files.length === 0) {
    console.log(`[claude-review] no reply files found in ${FROM_CLAUDE_DIR}`);
    return;
  }

  const dictCore = loadRepoTsModule("lib/dictionary-core.ts");
  const cacheCore = loadRepoTsModule("lib/translation-cache.ts");

  // Group patches by packKey
  const patchesByPack = new Map();
  let totalRead = 0;
  for (const f of files) {
    const rows = extractJsonArray(fs.readFileSync(path.join(FROM_CLAUDE_DIR, f), "utf8"));
    for (const row of rows) {
      if (!row || typeof row !== "object") continue;
      const pk = String(row.pack ?? "").trim();
      if (!PACK_FILES[pk]) continue;
      if (!patchesByPack.has(pk)) patchesByPack.set(pk, []);
      patchesByPack.get(pk).push(row);
      totalRead += 1;
    }
  }

  let totalApplied = 0;
  let totalRejected = 0;

  for (const [packKey, patches] of patchesByPack.entries()) {
    const packPath = path.join(TRANSLATED_DIR, PACK_FILES[packKey]);
    if (!fs.existsSync(packPath)) continue;
    const packObj = JSON.parse(fs.readFileSync(packPath, "utf8"));
    const indexByKey = new Map();
    packObj.entries.forEach((e, idx) => {
      const k = `${cacheCore.normalizeLookupText(e.term)}\0${cacheCore.normalizeLookupText(e.reading)}`;
      indexByKey.set(k, idx);
    });

    let applied = 0;
    for (const patch of patches) {
      const k = `${cacheCore.normalizeLookupText(String(patch.term ?? ""))}\0${cacheCore.normalizeLookupText(String(patch.reading ?? ""))}`;
      const idx = indexByKey.get(k);
      if (idx === undefined) {
        totalRejected += 1;
        continue;
      }
      const entry = packObj.entries[idx];
      const check = validateSingleEntryV3({ meanings: patch.meanings }, entry);
      if (!check.ok) {
        console.warn(`[claude-review] REJECT ${packKey} ${entry.term}: ${check.reasons.join(", ")}`);
        totalRejected += 1;
        continue;
      }
      entry.meanings = check.meanings;
      entry.reviewStatus = "reviewed";
      applied += 1;
      totalApplied += 1;
    }

    if (applied > 0) {
      const checked = dictCore.parseDictionaryPackFile(packObj);
      if (!checked?.ok || checked.skippedCount > 0 || checked.duplicateCount > 0) {
        throw new Error(`Patched pack ${packKey} failed schema check: ${JSON.stringify(checked?.errors ?? checked)}`);
      }
      fs.writeFileSync(packPath, JSON.stringify(packObj) + "\n", "utf8");
      console.log(`[claude-review] patched ${applied} entries in ${packPath}`);
    }
  }

  console.log(`[claude-review] DONE! read=${totalRead}, applied=${totalApplied}, rejected=${totalRejected}`);
}

const cmd = process.argv[2] ?? "export";
if (cmd === "export") {
  runExport(200);
} else if (cmd === "apply") {
  runApply();
} else {
  console.error("Usage: node scripts/pipeline/apply-claude-polish.mjs <export|apply>");
  process.exitCode = 1;
}
