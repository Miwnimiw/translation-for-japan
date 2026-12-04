"use strict";
var __createBinding = (this && this.__createBinding) || (Object.create ? (function(o, m, k, k2) {
    if (k2 === undefined) k2 = k;
    var desc = Object.getOwnPropertyDescriptor(m, k);
    if (!desc || ("get" in desc ? !m.__esModule : desc.writable || desc.configurable)) {
      desc = { enumerable: true, get: function() { return m[k]; } };
    }
    Object.defineProperty(o, k2, desc);
}) : (function(o, m, k, k2) {
    if (k2 === undefined) k2 = k;
    o[k2] = m[k];
}));
var __setModuleDefault = (this && this.__setModuleDefault) || (Object.create ? (function(o, v) {
    Object.defineProperty(o, "default", { enumerable: true, value: v });
}) : function(o, v) {
    o["default"] = v;
});
var __importStar = (this && this.__importStar) || (function () {
    var ownKeys = function(o) {
        ownKeys = Object.getOwnPropertyNames || function (o) {
            var ar = [];
            for (var k in o) if (Object.prototype.hasOwnProperty.call(o, k)) ar[ar.length] = k;
            return ar;
        };
        return ownKeys(o);
    };
    return function (mod) {
        if (mod && mod.__esModule) return mod;
        var result = {};
        if (mod != null) for (var k = ownKeys(mod), i = 0; i < k.length; i++) if (k[i] !== "default") __createBinding(result, mod, k[i]);
        __setModuleDefault(result, mod);
        return result;
    };
})();
Object.defineProperty(exports, "__esModule", { value: true });
exports.OCR_TEMP_FILE_PREFIX = exports.MAX_STDIO_FRAME_BYTES = exports.VERTICAL_ASPECT_RATIO_THRESHOLD = void 0;
exports.encodeLengthPrefixedFrame = encodeLengthPrefixedFrame;
exports.createLengthPrefixedFrameDecoder = createLengthPrefixedFrameDecoder;
exports.isTallNarrowCrop = isTallNarrowCrop;
exports.buildWindowsOcrLanguageStatus = buildWindowsOcrLanguageStatus;
exports.pickWindowsOcrLanguage = pickWindowsOcrLanguage;
exports.decideOcrRoute = decideOcrRoute;
exports.postProcessWindowsOcrText = postProcessWindowsOcrText;
exports.sweepStaleOcrTempFiles = sweepStaleOcrTempFiles;
const fs = __importStar(require("fs"));
const path = __importStar(require("path"));
/**
 * Crops taller/narrower than height/width > 2.5 are likely vertical Japanese (縦書き),
 * where Gemini Vision outperforms Windows WinRT OCR on real manga/book layouts.
 */
exports.VERTICAL_ASPECT_RATIO_THRESHOLD = 2.5;
exports.MAX_STDIO_FRAME_BYTES = 16 * 1024 * 1024;
exports.OCR_TEMP_FILE_PREFIX = "kotoba-ocr-";
/**
 * Length-prefixed UTF-8 JSON framing (4-byte LE int32 byte length + UTF-8 JSON payload).
 */
function encodeLengthPrefixedFrame(payload) {
    const body = Buffer.from(JSON.stringify(payload), "utf-8");
    if (body.length > exports.MAX_STDIO_FRAME_BYTES) {
        throw new Error(`Frame payload exceeds limit (${body.length} bytes)`);
    }
    const header = Buffer.allocUnsafe(4);
    header.writeInt32LE(body.length, 0);
    return Buffer.concat([header, body]);
}
function createLengthPrefixedFrameDecoder(onMessage, onProtocolError, maxFrameBytes = exports.MAX_STDIO_FRAME_BYTES) {
    let buffer = Buffer.alloc(0);
    function reset() {
        buffer = Buffer.alloc(0);
    }
    function push(chunk) {
        if (!chunk || chunk.length === 0)
            return;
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
                const parsed = JSON.parse(jsonText);
                onMessage(parsed);
            }
            catch (err) {
                onProtocolError?.(err instanceof Error ? err : new Error("Failed to parse JSON frame"));
            }
        }
    }
    return { push, reset };
}
/**
 * Heuristic for tall/narrow crops (likely vertical Japanese text 縦書き).
 */
function isTallNarrowCrop(width, height, threshold = exports.VERTICAL_ASPECT_RATIO_THRESHOLD) {
    if (!Number.isFinite(width) || !Number.isFinite(height) || width <= 0 || height <= 0) {
        return false;
    }
    return height / width > threshold;
}
function findLanguageByPrefix(tags, prefix) {
    const lowerPrefix = prefix.toLowerCase();
    const exact = tags.find((t) => t.toLowerCase() === lowerPrefix);
    if (exact)
        return exact;
    return tags.find((t) => t.toLowerCase().startsWith(`${lowerPrefix}-`)) ?? null;
}
function buildWindowsOcrLanguageStatus(availableLanguages, supported = true, checked = true, error) {
    const clean = Array.from(new Set(availableLanguages.filter((t) => typeof t === "string" && t.trim().length > 0)));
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
function pickWindowsOcrLanguage(availableLanguages, defaultLanguage) {
    const status = buildWindowsOcrLanguageStatus(availableLanguages);
    if (defaultLanguage === "English") {
        return status.tags.en ?? status.tags.ja ?? null;
    }
    return status.tags.ja ?? status.tags.en ?? null;
}
/**
 * Pure OCR engine routing decision function (testable without Electron or WinRT).
 */
function decideOcrRoute(input) {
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
            message: "Windows OCR ไม่พร้อมใช้งานในขณะนี้ กรุณาเปลี่ยน OCR Engine ใน Settings เป็น Auto หรือ Gemini AI",
        };
    }
    if (input.availableLanguages !== null) {
        const status = buildWindowsOcrLanguageStatus(input.availableLanguages);
        if (input.defaultLanguage === "Japanese" && !status.tags.ja) {
            return {
                action: "error",
                reason: "missing_ja_language_pack",
                message: "ยังไม่ได้ติดตั้งชุดภาษาญี่ปุ่นสำหรับ Windows OCR — เปิด Windows Settings > Time & language > Language & region > Add Japanese หรือสลับ OCR Engine เป็น Auto / Gemini AI",
            };
        }
        const chosen = pickWindowsOcrLanguage(input.availableLanguages, input.defaultLanguage);
        if (!chosen) {
            return {
                action: "error",
                reason: "no_supported_language_pack",
                message: "ไม่พบชุดภาษา Windows OCR ที่รองรับ (ja / en-US) กรุณาติดตั้งใน Windows Settings หรือสลับเป็น Gemini AI",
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
const CJK_CHAR_CLASS = "[\\u3000-\\u303F\\u3040-\\u309F\\u30A0-\\u30FF\\u3400-\\u4DBF\\u4E00-\\u9FFF\\uF900-\\uFAFF\\uFF01-\\uFF60\\uFFE0-\\uFFE6]";
const ADJACENT_CJK_SPACE_RE = new RegExp(`(${CJK_CHAR_CLASS})[ \\t]+(?=${CJK_CHAR_CLASS})`, "g");
function postProcessWindowsOcrText(rawText, langTag) {
    if (!rawText)
        return "";
    const normalizedLines = rawText.replace(/\r\n?/g, "\n").split("\n");
    const isJapanese = Boolean(langTag && langTag.toLowerCase().startsWith("ja"));
    const processed = normalizedLines.map((line) => {
        const trimmed = line.trim();
        if (!trimmed)
            return "";
        if (!isJapanese)
            return trimmed;
        return trimmed.replace(ADJACENT_CJK_SPACE_RE, "$1");
    });
    return processed.join("\n").trim();
}
/**
 * Sweeps stale temporary OCR crop files from a dedicated directory on startup.
 */
function sweepStaleOcrTempFiles(dirPath) {
    if (!dirPath || !fs.existsSync(dirPath))
        return 0;
    let removed = 0;
    try {
        for (const entry of fs.readdirSync(dirPath, { withFileTypes: true })) {
            if (!entry.isFile())
                continue;
            if (!entry.name.startsWith(exports.OCR_TEMP_FILE_PREFIX))
                continue;
            try {
                fs.rmSync(path.join(dirPath, entry.name), { force: true });
                removed += 1;
            }
            catch {
                // ignore locked files
            }
        }
    }
    catch {
        // ignore unreadable dir
    }
    return removed;
}
//# sourceMappingURL=win-ocr-protocol.js.map