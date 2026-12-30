// Pure, zero-dependency 0-Token OCR Text Cleaner & Settings Helper.
// Strips stray foreign-script OCR artifacts (e.g. "こんにちはจิ" -> "こんにちは"),
// game/manga UI border symbols (▼, |, □), invisible chars, and high-confidence
// Japanese Katakana visual confusions (コ一ヒー -> コーヒー, プ口グラム -> プログラム)
// while preserving genuine bilingual text and real Kanji words.

export type OcrDominantScript = "Japanese" | "English" | "Mixed";

export type OcrCleanupChangeKind =
  | "invisible_chars"
  | "ui_artifact"
  | "foreign_script"
  | "katakana_fix"
  | "cjk_spacing";

export interface OcrCleanupChange {
  kind: OcrCleanupChangeKind;
  label: string;
  samples?: string[];
}

export interface OcrCleanResult {
  rawText: string;
  cleanedText: string;
  changed: boolean;
  dominantScript: OcrDominantScript;
  changes: OcrCleanupChange[];
  /** Compact Thai summary for UI pills, or null if unchanged */
  summaryLabel: string | null;
}

const OCR_AUTO_CLEAN_STORAGE_KEY = "kotoba.ocrAutoClean.v1";
const OCR_AUTO_CLEAN_EVENT = "kotoba:ocr-auto-clean-changed";

const INVISIBLE_OR_CONTROL_RE = /[\u200B-\u200D\uFEFF\u00AD\uFFFD\x00-\x08\x0B\x0C\x0E-\x1F\x7F]/g;

// Character classes for dominant-script detection
const JP_CHAR_RE = /[\u3040-\u309F\u30A0-\u30FF\uFF65-\uFF9F\u3400-\u4DBF\u4E00-\u9FFF\u3005]/g;
const EN_CHAR_RE = /[A-Za-z]/g;
// Base Thai letters (consonants & standalone vowels) so combining marks don't inflate length
const THAI_BASE_CHAR_RE = /[\u0E01-\u0E30\u0E32-\u0E33\u0E40-\u0E46]/g;
const OTHER_SCRIPT_CHAR_RE = /[\uAC00-\uD7AF\u1100-\u11FF\u3130-\u318F\u0400-\u04FF\u0600-\u06FF]/g;

// UI & border noise patterns
const LEADING_BORDER_RE = /^[│┃┆┇┊┋─━┌┐└┘├┤┬┴┼|｜¦]+(?:\s+|$)/;
const TRAILING_BORDER_RE = /(?:\s+|^)[│┃┆┇┊┋─━┌┐└┘├┤┬┴┼|｜¦]+$/;
const LEADING_GLUED_PIPE_RE = /^[│┃|｜¦]+(?=[\u3040-\u30FF\u3400-\u9FFFA-Za-z0-9「『（(])/;
const TRAILING_GLUED_PIPE_RE = /(?<=[\u3040-\u30FF\u3400-\u9FFFA-Za-z0-9。！？!?」』）)])[│┃|｜¦]+$/;
const TRAILING_VN_ARROW_RE = /\s*[▼▽▶▷►▸◀◁◄◂◆◇■□▪▫●○▲△]+$/;
const LEADING_VN_BULLET_RE = /^[▶▷►▸▼▽■□▪▫◆◇]+\s*(?=[\u3040-\u30FF\u3400-\u9FFFA-Za-z「『])/;
const HAS_WORD_CONTENT_RE =
  /[\u3040-\u30FF\uFF65-\uFF9F\u3400-\u9FFF\u0E00-\u0E7FA-Za-z0-9０-９\uAC00-\uD7AF\u0400-\u04FF]/;

// Stray foreign script runs
const THAI_RUN_RE = /[\u0E00-\u0E7F]+/g;
const OTHER_FOREIGN_RUN_RE = /[\uAC00-\uD7AF\u1100-\u11FF\u3130-\u318F\u0400-\u04FF\u0600-\u06FF]+/g;
const SHORT_CJK_RUN_RE = /[\u3040-\u30FF\u3400-\u9FFF]{1,2}/g;

// Stray 1-char Latin border-glitch (`l`, `I`, `i`) isolated on Japanese line edges
const LEADING_LATIN_GLITCH_RE = /^[lIi]\s+(?=[\u3040-\u30FF\u3400-\u9FFF「『])/;
const TRAILING_LATIN_GLITCH_RE = /(?<=[\u3040-\u30FF\u3400-\u9FFF。！？!?」』])\s+[lIi]$/;
// Stray 1-3 lowercase-only Latin noise glued to Japanese text (e.g. "こんにちはgg", "ggこんにちは", "食べるa")
// Preserves uppercase/mixed acronyms (AI, HP, MP, Lv, OK, PC, TV) and numeric units (10kg, 5cm).
const LEADING_GLUED_LOWER_LATIN_RE = /^[a-z]{1,3}(?=[\u3040-\u30FF\u3400-\u9FFF])/;
const TRAILING_GLUED_LOWER_LATIN_RE =
  /(?<=[\u3040-\u30FF\u3400-\u9FFF。！？!?」』])[a-z]{1,3}(?=$|[\s。、！？!?）」』】])/;

// Japanese Katakana OCR visual confusion fixes
const HALFWIDTH_KATAKANA_RUN_RE = /[\uFF65-\uFF9F]+/g;
const CJK_CHAR_CLASS =
  "[\\u3000-\\u303F\\u3040-\\u309F\\u30A0-\\u30FF\\u3400-\\u4DBF\\u4E00-\\u9FFF\\uF900-\\uFAFF\\uFF01-\\uFF60\\uFFE0-\\uFFE6]";
const ADJACENT_CJK_SPACE_RE = new RegExp(`(${CJK_CHAR_CLASS})[ \\t]+(?=${CJK_CHAR_CLASS})`, "g");

const KATAKANA_PROLONGED_BETWEEN_RE = /([\u30A1-\u30FA\u30FC])[一\-―─](?=[\u30A1-\u30FA\u30FC])/g;
const KATAKANA_PROLONGED_END_RE =
  /([\u30A1-\u30FA]{2,})[一―─](?=$|[\s。、！？!?）」』】\u3040-\u309F])/g;

const KANJI_TO_KATAKANA_MAP: Record<string, string> = {
  口: "ロ",
  力: "カ",
  工: "エ",
  二: "ニ",
  夕: "タ",
  八: "ハ",
};
// Surrounded on both sides by Katakana (e.g. プ口グラム -> プログラム, モ二ター -> モニター)
const KANJI_IN_KATAKANA_BOTH_RE =
  /(?<=[\u30A1-\u30FA\u30FC])([口力工二夕八])(?=[\u30A1-\u30FA\u30FC])/g;
// Word-initial Katakana confusion (excludes 二/八 because 二ページ / 八キロ are real Japanese numbers!)
const KANJI_IN_KATAKANA_START_RE =
  /(?<![\u4E00-\u9FFF0-9０-９])([口力工夕])(?=[\u30A1-\u30FA\u30FC]{2,})/g;

function countMatches(text: string, re: RegExp): number {
  const matches = text.match(re);
  return matches ? matches.length : 0;
}

function countThaiBaseChars(run: string): number {
  return countMatches(run, THAI_BASE_CHAR_RE);
}

/**
 * Classifies the dominant script of an OCR snippet to gate foreign-script stripping safely.
 * Real bilingual text (e.g. Japanese + substantial Thai sentence) resolves to `"Mixed"`
 * so legitimate translations/subtitles are never destroyed.
 */
export function detectOcrDominantScript(text: string): OcrDominantScript {
  const jpCount = countMatches(text, JP_CHAR_RE);
  const enCount = countMatches(text, EN_CHAR_RE);
  const thBaseCount = countMatches(text, THAI_BASE_CHAR_RE);
  const otherCount = countMatches(text, OTHER_SCRIPT_CHAR_RE);
  const total = jpCount + enCount + thBaseCount + otherCount;

  if (total === 0) return "Mixed";

  if (jpCount >= 2 && jpCount / total >= 0.65) {
    return "Japanese";
  }
  if (enCount >= 4 && enCount / total >= 0.7) {
    return "English";
  }
  return "Mixed";
}

function pushSample(list: string[], value: string, max = 3): void {
  const trimmed = value.trim();
  if (!trimmed || list.includes(trimmed) || list.length >= max) return;
  list.push(trimmed);
}

function buildSummaryLabel(changes: readonly OcrCleanupChange[]): string | null {
  if (changes.length === 0) return null;
  const parts: string[] = [];
  for (const ch of changes) {
    if (ch.samples && ch.samples.length > 0) {
      parts.push(`${ch.label} (${ch.samples.map((s) => `"${s}"`).join(", ")})`);
    } else {
      parts.push(ch.label);
    }
    if (parts.length >= 2) break;
  }
  if (changes.length > 2) {
    parts.push(`+${changes.length - 2} รายการ`);
  }
  return parts.join(" · ");
}

/**
 * Runs deterministic 0-Token cleanup on raw OCR text.
 * Non-destructive: always returns `rawText` alongside `cleanedText` and human-readable reasons.
 */
export function cleanOcrText(rawText: string): OcrCleanResult {
  const raw = typeof rawText === "string" ? rawText : "";
  const trimmedRaw = raw.replace(/\r\n?/g, "\n").trim();
  if (!trimmedRaw) {
    return {
      rawText: raw,
      cleanedText: "",
      changed: false,
      dominantScript: "Mixed",
      changes: [],
      summaryLabel: null,
    };
  }

  let current = trimmedRaw;
  const changes: OcrCleanupChange[] = [];

  // 1. Invisible & control characters
  const afterInvisible = current.replace(INVISIBLE_OR_CONTROL_RE, "");
  if (afterInvisible !== current) {
    current = afterInvisible;
    changes.push({
      kind: "invisible_chars",
      label: "ลบอักขระซ่อน",
    });
  }

  // 2. Dominant script classification (computed before foreign-script stripping)
  const dominantScript = detectOcrDominantScript(current);

  // 3. UI & border artifacts (game arrows, box-drawing borders, isolated symbol lines)
  const uiSamples: string[] = [];
  const rawLines = current.split("\n");
  const hasRealContentLine = rawLines.some((line) => HAS_WORD_CONTENT_RE.test(line));
  const cleanedUiLines: string[] = [];

  for (const line of rawLines) {
    let nextLine = line.trim();
    if (!nextLine) {
      cleanedUiLines.push("");
      continue;
    }

    const captureRemoved = (re: RegExp) => {
      const m = nextLine.match(re);
      if (m) {
        pushSample(uiSamples, m[0]);
        nextLine = nextLine.replace(re, "").trim();
      }
    };

    captureRemoved(LEADING_BORDER_RE);
    captureRemoved(TRAILING_BORDER_RE);
    captureRemoved(LEADING_GLUED_PIPE_RE);
    captureRemoved(TRAILING_GLUED_PIPE_RE);
    captureRemoved(TRAILING_VN_ARROW_RE);
    captureRemoved(LEADING_VN_BULLET_RE);

    if (hasRealContentLine && nextLine && !HAS_WORD_CONTENT_RE.test(nextLine)) {
      pushSample(uiSamples, nextLine);
      continue;
    }

    cleanedUiLines.push(nextLine);
  }

  const afterUi = cleanedUiLines
    .join("\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
  if (afterUi !== current) {
    current = afterUi;
    changes.push({
      kind: "ui_artifact",
      label: "ตัดสัญลักษณ์ขอบ/UI",
      samples: uiSamples.length > 0 ? uiSamples : undefined,
    });
  }

  // 4. Stray foreign-script contamination (e.g. "こんにちはจิ" -> "こんにちは")
  const foreignSamples: string[] = [];
  let afterForeign = current;

  if (dominantScript === "Japanese") {
    afterForeign = afterForeign.replace(THAI_RUN_RE, (match) => {
      const baseCount = countThaiBaseChars(match);
      if (baseCount <= 4) {
        pushSample(foreignSamples, match);
        return "";
      }
      return match;
    });
    afterForeign = afterForeign.replace(OTHER_FOREIGN_RUN_RE, (match) => {
      if (match.length <= 4) {
        pushSample(foreignSamples, match);
        return "";
      }
      return match;
    });
    afterForeign = afterForeign
      .split("\n")
      .map((line) => {
        let next = line.trim();
        const leadM = next.match(LEADING_LATIN_GLITCH_RE);
        if (leadM) {
          pushSample(foreignSamples, leadM[0]);
          next = next.replace(LEADING_LATIN_GLITCH_RE, "");
        }
        const trailM = next.match(TRAILING_LATIN_GLITCH_RE);
        if (trailM) {
          pushSample(foreignSamples, trailM[0]);
          next = next.replace(TRAILING_LATIN_GLITCH_RE, "");
        }
        const leadGlued = next.match(LEADING_GLUED_LOWER_LATIN_RE);
        if (leadGlued) {
          pushSample(foreignSamples, leadGlued[0]);
          next = next.replace(LEADING_GLUED_LOWER_LATIN_RE, "");
        }
        const trailGlued = next.match(TRAILING_GLUED_LOWER_LATIN_RE);
        if (trailGlued) {
          pushSample(foreignSamples, trailGlued[0]);
          next = next.replace(TRAILING_GLUED_LOWER_LATIN_RE, "");
        }
        return next;
      })
      .join("\n");
  } else if (dominantScript === "English") {
    afterForeign = afterForeign.replace(THAI_RUN_RE, (match) => {
      const baseCount = countThaiBaseChars(match);
      if (baseCount <= 3) {
        pushSample(foreignSamples, match);
        return "";
      }
      return match;
    });
    afterForeign = afterForeign.replace(OTHER_FOREIGN_RUN_RE, (match) => {
      if (match.length <= 3) {
        pushSample(foreignSamples, match);
        return "";
      }
      return match;
    });
    afterForeign = afterForeign.replace(SHORT_CJK_RUN_RE, (match, offset: number, full: string) => {
      const prev = offset > 0 ? full[offset - 1] : "";
      const next = offset + match.length < full.length ? full[offset + match.length] : "";
      const onBoundary = !prev || /\s/.test(prev) || !next || /\s/.test(next);
      if (onBoundary) {
        pushSample(foreignSamples, match);
        return "";
      }
      return match;
    });
  }

  afterForeign = afterForeign
    .split("\n")
    .map((line) => line.replace(/[ \t]{2,}/g, " ").trim())
    .join("\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();

  if (afterForeign !== current) {
    current = afterForeign;
    changes.push({
      kind: "foreign_script",
      label: "ตัดอักขระไม่เกี่ยวข้อง",
      samples: foreignSamples.length > 0 ? foreignSamples : undefined,
    });
  }

  // 5. High-confidence Japanese OCR visual confusion fixes
  let afterKatakana = current;
  // Half-width Katakana -> Full-width Katakana
  afterKatakana = afterKatakana.replace(HALFWIDTH_KATAKANA_RUN_RE, (run) => run.normalize("NFKC"));

  // Prolonged sound mark (一 / - / ― / ─ -> ー) strictly inside Katakana context
  afterKatakana = afterKatakana.replace(KATAKANA_PROLONGED_BETWEEN_RE, "$1ー");
  afterKatakana = afterKatakana.replace(KATAKANA_PROLONGED_END_RE, "$1ー");

  // Kanji-looks-like-Katakana strictly inside Katakana words
  afterKatakana = afterKatakana.replace(
    KANJI_IN_KATAKANA_BOTH_RE,
    (_, ch: string) => KANJI_TO_KATAKANA_MAP[ch] ?? ch
  );
  afterKatakana = afterKatakana.replace(
    KANJI_IN_KATAKANA_START_RE,
    (_, ch: string) => KANJI_TO_KATAKANA_MAP[ch] ?? ch
  );

  if (afterKatakana !== current) {
    current = afterKatakana;
    changes.push({
      kind: "katakana_fix",
      label: "แก้คาตาคานะเพี้ยน",
    });
  }

  // 6. Collapse stray horizontal spaces strictly between adjacent CJK characters
  if (dominantScript === "Japanese") {
    const afterSpacing = current
      .split("\n")
      .map((line) => line.replace(ADJACENT_CJK_SPACE_RE, "$1").trim())
      .join("\n")
      .trim();
    if (afterSpacing !== current) {
      current = afterSpacing;
      changes.push({
        kind: "cjk_spacing",
        label: "จัดช่องว่างภาษาญี่ปุ่น",
      });
    }
  }

  // Safety guard: never wipe out the entire OCR string if cleaning left nothing
  if (!current) {
    return {
      rawText: raw,
      cleanedText: trimmedRaw,
      changed: false,
      dominantScript,
      changes: [],
      summaryLabel: null,
    };
  }

  const changed = current !== trimmedRaw;
  return {
    rawText: raw,
    cleanedText: current,
    changed,
    dominantScript,
    changes: changed ? changes : [],
    summaryLabel: changed ? buildSummaryLabel(changes) : null,
  };
}

// -------------------------------------------------------------
// Client Settings Persistence (Default: ON)
// -------------------------------------------------------------

export function getOcrAutoCleanEnabled(): boolean {
  if (typeof window === "undefined") return true;
  try {
    const raw = window.localStorage.getItem(OCR_AUTO_CLEAN_STORAGE_KEY);
    if (raw === null) return true;
    return raw !== "false";
  } catch {
    return true;
  }
}

export function setOcrAutoCleanEnabled(enabled: boolean): void {
  if (typeof window === "undefined") return;
  try {
    window.localStorage.setItem(OCR_AUTO_CLEAN_STORAGE_KEY, enabled ? "true" : "false");
    window.dispatchEvent(new CustomEvent(OCR_AUTO_CLEAN_EVENT, { detail: enabled }));
  } catch {
    // ignore storage quota / private mode failures
  }
}

export function subscribeOcrAutoClean(listener: (enabled: boolean) => void): () => void {
  if (typeof window === "undefined") return () => {};
  const onCustom = (e: Event) => {
    const detail = (e as CustomEvent<boolean>).detail;
    listener(typeof detail === "boolean" ? detail : getOcrAutoCleanEnabled());
  };
  const onStorage = (e: StorageEvent) => {
    if (e.key === OCR_AUTO_CLEAN_STORAGE_KEY) {
      listener(getOcrAutoCleanEnabled());
    }
  };
  window.addEventListener(OCR_AUTO_CLEAN_EVENT, onCustom);
  window.addEventListener("storage", onStorage);
  return () => {
    window.removeEventListener(OCR_AUTO_CLEAN_EVENT, onCustom);
    window.removeEventListener("storage", onStorage);
  };
}
