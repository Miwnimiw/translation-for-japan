import * as fs from "fs";
import * as path from "path";

export type OcrEngineSetting = "auto" | "windows" | "gemini";
export type PreferredLanguageSetting = "Japanese" | "English";

/**
 * Crops taller/narrower than height/width > 2.5 are likely vertical Japanese (縦書き),
 * where Gemini Vision outperforms Windows WinRT OCR on real manga/book layouts.
 */
export const VERTICAL_ASPECT_RATIO_THRESHOLD = 2.5;
export const MAX_STDIO_FRAME_BYTES = 16 * 1024 * 1024;
export const OCR_TEMP_FILE_PREFIX = "kotoba-ocr-";

export interface WindowsOcrLanguageStatus {
  supported: boolean;
  checked: boolean;
  availableLanguages: string[];
  hasJapanese: boolean;
  hasEnglish: boolean;
  hasThai: boolean;
  tags: {
    ja: string | null;
    en: string | null;
    th: string | null;
  };
  error?: string;
}

export interface RouteDecisionInput {
  platform: string;
  ocrEngine: OcrEngineSetting;
  defaultLanguage: PreferredLanguageSetting;
  cropWidth: number;
  cropHeight: number;
  availableLanguages: string[] | null;
  workerAvailable: boolean;
}

export type OcrRouteDecision =
  | {
      action: "run-windows";
      langTag: string;
      allowGeminiFallback: boolean;
      reason: string;
    }
  | {
      action: "run-gemini";
      reason: string;
    }
  | {
      action: "error";
      reason: string;
      message: string;
    };

/**
 * Length-prefixed UTF-8 JSON framing (4-byte LE int32 byte length + UTF-8 JSON payload).
 */
export function encodeLengthPrefixedFrame(payload: unknown): Buffer {
  const body = Buffer.from(JSON.stringify(payload), "utf-8");
  if (body.length > MAX_STDIO_FRAME_BYTES) {
    throw new Error(`Frame payload exceeds limit (${body.length} bytes)`);
  }
  const header = Buffer.allocUnsafe(4);
  header.writeInt32LE(body.length, 0);
  return Buffer.concat([header, body]);
}

export interface LengthPrefixedFrameDecoder {
  push: (chunk: Buffer) => void;
  reset: () => void;
}

export function createLengthPrefixedFrameDecoder(
  onMessage: (message: unknown) => void,
  onProtocolError?: (err: Error) => void,
  maxFrameBytes = MAX_STDIO_FRAME_BYTES
): LengthPrefixedFrameDecoder {
  let buffer = Buffer.alloc(0);

  function reset(): void {
    buffer = Buffer.alloc(0);
  }

  function push(chunk: Buffer): void {
    if (!chunk || chunk.length === 0) return;
    buffer = buffer.length === 0 ? Buffer.from(chunk) : Buffer.concat([buffer, chunk]);

    while (buffer.length >= 4) {
      const length = buffer.readInt32LE(0);
      if (length <= 0 || length > maxFrameBytes) {
        reset();
        onProtocolError?.(new Error(`Invalid frame length: ${length}`));
        return;
      }
      if (buffer.length < 4 + length) {
        return;
      }

      const jsonText = buffer.subarray(4, 4 + length).toString("utf-8");
      buffer = buffer.subarray(4 + length);

      try {
        const parsed: unknown = JSON.parse(jsonText);
        onMessage(parsed);
      } catch (err) {
        onProtocolError?.(
          err instanceof Error ? err : new Error("Failed to parse JSON frame")
        );
      }
    }
  }

  return { push, reset };
}

/**
 * Heuristic for tall/narrow crops (likely vertical Japanese text 縦書き).
 */
export function isTallNarrowCrop(
  width: number,
  height: number,
  threshold = VERTICAL_ASPECT_RATIO_THRESHOLD
): boolean {
  if (!Number.isFinite(width) || !Number.isFinite(height) || width <= 0 || height <= 0) {
    return false;
  }
  return height / width > threshold;
}

function findLanguageByPrefix(tags: readonly string[], prefix: string): string | null {
  const lowerPrefix = prefix.toLowerCase();
  const exact = tags.find((t) => t.toLowerCase() === lowerPrefix);
  if (exact) return exact;
  return tags.find((t) => t.toLowerCase().startsWith(`${lowerPrefix}-`)) ?? null;
}

export function buildWindowsOcrLanguageStatus(
  availableLanguages: readonly string[],
  supported = true,
  checked = true,
  error?: string
): WindowsOcrLanguageStatus {
  const clean = Array.from(
    new Set(availableLanguages.filter((t): t is string => typeof t === "string" && t.trim().length > 0))
  );
  const ja = findLanguageByPrefix(clean, "ja");
  const en = findLanguageByPrefix(clean, "en");
  const th = findLanguageByPrefix(clean, "th");

  return {
    supported,
    checked,
    availableLanguages: clean,
    hasJapanese: Boolean(ja),
    hasEnglish: Boolean(en),
    hasThai: Boolean(th),
    tags: { ja, en, th },
    ...(error ? { error } : {}),
  };
}

/**
 * Selects the best installed WinRT recognizer language for Kotoba.
 * Verified by Part 1 spike:
 * - WinRT `ja` recognizes BOTH Japanese and mixed Latin lines, whereas `en-US` drops Japanese lines.
 * - WinRT `en-US` preserves cleaner word spacing on pure English text.
 */
export function pickWindowsOcrLanguage(
  availableLanguages: readonly string[],
  defaultLanguage: PreferredLanguageSetting
): string | null {
  const status = buildWindowsOcrLanguageStatus(availableLanguages);
  if (defaultLanguage === "English") {
    return status.tags.en ?? status.tags.ja ?? null;
  }
  return status.tags.ja ?? status.tags.en ?? null;
}

/**
 * Pure OCR engine routing decision function (testable without Electron or WinRT).
 */
export function decideOcrRoute(input: RouteDecisionInput): OcrRouteDecision {
  if (input.platform !== "win32") {
    return { action: "run-gemini", reason: "non_windows_platform" };
  }

  if (input.ocrEngine === "gemini") {
    return { action: "run-gemini", reason: "user_selected_gemini" };
  }

  if (input.ocrEngine === "auto") {
    if (isTallNarrowCrop(input.cropWidth, input.cropHeight)) {
      return { action: "run-gemini", reason: "tall_narrow_vertical_crop" };
    }
    if (!input.workerAvailable) {
      return { action: "run-gemini", reason: "worker_unavailable" };
    }
    if (input.availableLanguages !== null) {
      const status = buildWindowsOcrLanguageStatus(input.availableLanguages);
      if (input.defaultLanguage === "Japanese" && !status.tags.ja) {
        return { action: "run-gemini", reason: "missing_ja_language_pack" };
      }
      const chosen = pickWindowsOcrLanguage(input.availableLanguages, input.defaultLanguage);
      if (!chosen) {
        return { action: "run-gemini", reason: "no_supported_language_pack" };
      }
      return {
        action: "run-windows",
        langTag: chosen,
        allowGeminiFallback: true,
        reason: "auto_windows_primary",
      };
    }
    // Worker languages not yet probed: attempt Windows worker and allow fallback.
    return {
      action: "run-windows",
      langTag: input.defaultLanguage === "English" ? "en-US" : "ja",
      allowGeminiFallback: true,
      reason: "auto_windows_lazy_probe",
    };
  }

  // Strict local-only mode: ocrEngine === "windows"
  if (!input.workerAvailable) {
    return {
      action: "error",
      reason: "worker_unavailable",
      message:
        "Windows OCR ไม่พร้อมใช้งานในขณะนี้ กรุณาเปลี่ยน OCR Engine ใน Settings เป็น Auto หรือ Gemini AI",
    };
  }

  if (input.availableLanguages !== null) {
    const status = buildWindowsOcrLanguageStatus(input.availableLanguages);
    if (input.defaultLanguage === "Japanese" && !status.tags.ja) {
      return {
        action: "error",
        reason: "missing_ja_language_pack",
        message:
          "ยังไม่ได้ติดตั้งชุดภาษาญี่ปุ่นสำหรับ Windows OCR — เปิด Windows Settings > Time & language > Language & region > Add Japanese หรือสลับ OCR Engine เป็น Auto / Gemini AI",
      };
    }
    const chosen = pickWindowsOcrLanguage(input.availableLanguages, input.defaultLanguage);
    if (!chosen) {
      return {
        action: "error",
        reason: "no_supported_language_pack",
        message:
          "ไม่พบชุดภาษา Windows OCR ที่รองรับ (ja / en-US) กรุณาติดตั้งใน Windows Settings หรือสลับเป็น Gemini AI",
      };
    }
    return {
      action: "run-windows",
      langTag: chosen,
      allowGeminiFallback: false,
      reason: "windows_only",
    };
  }

  return {
    action: "run-windows",
    langTag: input.defaultLanguage === "English" ? "en-US" : "ja",
    allowGeminiFallback: false,
    reason: "windows_only_lazy_probe",
  };
}

/**
 * Verified in Part 1 spike: Windows WinRT `ja` OCR inserts spaces between every adjacent
 * CJK character (e.g. "今 日 は 東 京 駅 へ 行 き ま す 。").
 * Collapses horizontal spaces strictly between CJK characters/punctuation while preserving
 * line breaks and spaces between Latin words.
 */
const CJK_CHAR_CLASS =
  "[\\u3000-\\u303F\\u3040-\\u309F\\u30A0-\\u30FF\\u3400-\\u4DBF\\u4E00-\\u9FFF\\uF900-\\uFAFF\\uFF01-\\uFF60\\uFFE0-\\uFFE6]";
const ADJACENT_CJK_SPACE_RE = new RegExp(`(${CJK_CHAR_CLASS})[ \\t]+(?=${CJK_CHAR_CLASS})`, "g");

export function postProcessWindowsOcrText(rawText: string, langTag?: string): string {
  if (!rawText) return "";
  const normalizedLines = rawText.replace(/\r\n?/g, "\n").split("\n");
  const isJapanese = Boolean(langTag && langTag.toLowerCase().startsWith("ja"));

  const processed = normalizedLines.map((line) => {
    const trimmed = line.trim();
    if (!trimmed) return "";
    if (!isJapanese) return trimmed;
    return trimmed.replace(ADJACENT_CJK_SPACE_RE, "$1");
  });

  return processed.join("\n").trim();
}

/**
 * Sweeps stale temporary OCR crop files from a dedicated directory on startup.
 */
export function sweepStaleOcrTempFiles(dirPath: string): number {
  if (!dirPath || !fs.existsSync(dirPath)) return 0;
  let removed = 0;
  try {
    for (const entry of fs.readdirSync(dirPath, { withFileTypes: true })) {
      if (!entry.isFile()) continue;
      if (!entry.name.startsWith(OCR_TEMP_FILE_PREFIX)) continue;
      try {
        fs.rmSync(path.join(dirPath, entry.name), { force: true });
        removed += 1;
      } catch {
        // ignore locked files
      }
    }
  } catch {
    // ignore unreadable dir
  }
  return removed;
}
