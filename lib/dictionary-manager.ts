import {
  DICTIONARY_MAX_PACK_ENTRIES,
  DICTIONARY_MAX_PACK_IMPORT_BYTES,
  parseDictionaryPackFile,
  resolvePackPriority,
  type DictionaryPackParseResult,
} from "./dictionary-core";
import type {
  DictionaryPackLanguageScope,
  DictionaryPackMeta,
  DictionaryPackReviewStatus,
} from "./dictionary-types";
import { estimateUtf8Bytes } from "./translation-cache";

// Pure helper for Local Dictionary Manager UI (zero React, zero DOM, zero IndexedDB).

export const DICTIONARY_REPORT_MAX_ERRORS = 5;

export function formatDictionaryBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return "0 B";
  if (bytes < 1024) return `${Math.round(bytes)} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

/**
 * Formats a byte size as `X.XX` MB for the Settings info note.
 * Returns null if no positive size is available yet.
 */
export function formatDictionaryMegabytes(bytes: number): string | null {
  if (!Number.isFinite(bytes) || bytes <= 0) return null;
  const mb = bytes / (1024 * 1024);
  return Math.max(0.01, mb).toFixed(2);
}

export interface DictionaryPackViewModel {
  packId: string;
  name: string;
  version: string;
  sourceLanguage: DictionaryPackLanguageScope;
  entryCount: number;
  approxBytes: number;
  sizeLabel: string;
  license: string;
  attribution: string;
  note: string | null;
  isBuiltIn: boolean;
  enabled: boolean;
  priority: number;
  packReviewStatus: DictionaryPackReviewStatus | null;
  reviewedCount: number | null;
  aiUnreviewedCount: number | null;
  hasEntryReviewCounts: boolean;
  importedAt: number;
}

/**
 * Builds deterministic view-models for Dictionary Manager pack cards.
 * Sorted built-in first, then lowest priority, then packId alphabetically.
 */
export function buildDictionaryPackViewModels(
  packs: readonly DictionaryPackMeta[]
): DictionaryPackViewModel[] {
  if (!Array.isArray(packs)) return [];

  return packs
    .map((pack): DictionaryPackViewModel => {
      const reviewedCount =
        typeof pack.reviewedCount === "number" &&
        Number.isFinite(pack.reviewedCount) &&
        pack.reviewedCount >= 0
          ? Math.floor(pack.reviewedCount)
          : null;
      const aiUnreviewedCount =
        typeof pack.aiUnreviewedCount === "number" &&
        Number.isFinite(pack.aiUnreviewedCount) &&
        pack.aiUnreviewedCount >= 0
          ? Math.floor(pack.aiUnreviewedCount)
          : null;
      const hasEntryReviewCounts =
        (reviewedCount !== null && reviewedCount > 0) ||
        (aiUnreviewedCount !== null && aiUnreviewedCount > 0);

      return {
        packId: pack.packId,
        name: pack.name,
        version: pack.version,
        sourceLanguage: pack.sourceLanguage,
        entryCount: pack.entryCount,
        approxBytes: pack.approxBytes,
        sizeLabel: formatDictionaryBytes(pack.approxBytes),
        license: pack.license,
        attribution: pack.attribution,
        note: typeof pack.note === "string" && pack.note.trim().length > 0 ? pack.note.trim() : null,
        isBuiltIn: Boolean(pack.isBuiltIn),
        enabled: Boolean(pack.enabled),
        priority: resolvePackPriority(pack),
        packReviewStatus: pack.reviewStatus ?? null,
        reviewedCount: hasEntryReviewCounts ? (reviewedCount ?? 0) : null,
        aiUnreviewedCount: hasEntryReviewCounts ? (aiUnreviewedCount ?? 0) : null,
        hasEntryReviewCounts,
        importedAt: pack.importedAt,
      };
    })
    .sort((a, b) => {
      if (a.isBuiltIn !== b.isBuiltIn) return a.isBuiltIn ? -1 : 1;
      if (a.priority !== b.priority) return a.priority - b.priority;
      if (a.packId !== b.packId) return a.packId < b.packId ? -1 : 1;
      return 0;
    });
}

export type DictionaryImportPreflightFailureReason =
  | "invalid-extension"
  | "empty-file"
  | "file-too-large"
  | "too-many-entries"
  | "invalid-schema";

export type DictionaryImportPreflightResult =
  | {
      ok: true;
      requiresReplaceConfirm: boolean;
      existingPackId: string | null;
      parsed: Extract<DictionaryPackParseResult, { ok: true }> | null;
    }
  | {
      ok: false;
      reason: DictionaryImportPreflightFailureReason;
      error: string;
      rejectedCount: number;
    };

export interface DictionaryImportPreflightInput {
  fileName: string;
  fileSizeBytes: number;
  rawText?: string;
  existingPackIds: readonly string[];
}

/**
 * Pure import preflight guard:
 * - Enforces `.json` file extension.
 * - Enforces 25 MB file size cap.
 * - When `rawText` is provided: enforces 50,000-entry cap, validates schema via
 *   `parseDictionaryPackFile`, and detects `packId` collision so UI asks explicit replace/cancel.
 */
export function preflightDictionaryImport(
  input: DictionaryImportPreflightInput
): DictionaryImportPreflightResult {
  const fileName = typeof input.fileName === "string" ? input.fileName.trim() : "";
  if (!fileName.toLowerCase().endsWith(".json")) {
    return {
      ok: false,
      reason: "invalid-extension",
      error: "รองรับเฉพาะไฟล์ .json เท่านั้น",
      rejectedCount: 1,
    };
  }

  if (!Number.isFinite(input.fileSizeBytes) || input.fileSizeBytes <= 0) {
    return {
      ok: false,
      reason: "empty-file",
      error: "ไฟล์พจนานุกรมว่างเปล่า",
      rejectedCount: 1,
    };
  }

  if (input.fileSizeBytes > DICTIONARY_MAX_PACK_IMPORT_BYTES) {
    return {
      ok: false,
      reason: "file-too-large",
      error: "ไฟล์พจนานุกรมมีขนาดใหญ่เกิน 25 MB",
      rejectedCount: 1,
    };
  }

  if (input.rawText === undefined) {
    return {
      ok: true,
      requiresReplaceConfirm: false,
      existingPackId: null,
      parsed: null,
    };
  }

  const rawBytes = estimateUtf8Bytes(input.rawText);
  if (rawBytes <= 0) {
    return {
      ok: false,
      reason: "empty-file",
      error: "ไฟล์พจนานุกรมว่างเปล่า",
      rejectedCount: 1,
    };
  }
  if (rawBytes > DICTIONARY_MAX_PACK_IMPORT_BYTES) {
    return {
      ok: false,
      reason: "file-too-large",
      error: "ไฟล์พจนานุกรมมีขนาดใหญ่เกิน 25 MB",
      rejectedCount: 1,
    };
  }

  // Peek entry count before full validation so over-cap error reports an explicit reason.
  let rawEntryCount = 0;
  try {
    const obj = JSON.parse(input.rawText) as { entries?: unknown };
    if (Array.isArray(obj?.entries)) {
      rawEntryCount = obj.entries.length;
      if (rawEntryCount > DICTIONARY_MAX_PACK_ENTRIES) {
        return {
          ok: false,
          reason: "too-many-entries",
          error: `ชุดพจนานุกรมมีจำนวนคำเกินขีดจำกัด (${DICTIONARY_MAX_PACK_ENTRIES.toLocaleString()} คำ)`,
          rejectedCount: rawEntryCount,
        };
      }
    }
  } catch {
    return {
      ok: false,
      reason: "invalid-schema",
      error: "ไม่สามารถอ่าน JSON จากไฟล์พจนานุกรมได้",
      rejectedCount: 1,
    };
  }

  const parsed = parseDictionaryPackFile(input.rawText);
  if (!parsed.ok) {
    return {
      ok: false,
      reason: "invalid-schema",
      error: parsed.error,
      rejectedCount: rawEntryCount > 0 ? rawEntryCount : 1,
    };
  }

  const existingSet = new Set(input.existingPackIds);
  const collides = existingSet.has(parsed.meta.packId);

  return {
    ok: true,
    requiresReplaceConfirm: collides,
    existingPackId: collides ? parsed.meta.packId : null,
    parsed,
  };
}

export interface DictionaryImportReport {
  ok: boolean;
  packId: string | null;
  packName: string | null;
  accepted: number;
  skipped: number;
  duplicateInFile: number;
  rejected: number;
  errors: string[];
  totalErrorCount: number;
  summaryText: string;
}

export type DictionaryImportReportInput =
  | {
      ok: true;
      packId: string;
      packName: string;
      entryCount: number;
      skippedCount: number;
      duplicateCount: number;
      errors?: readonly string[];
    }
  | {
      ok: false;
      error: string;
      rejectedCount?: number;
      errors?: readonly string[];
    };

/**
 * Builds a structured Thai import report with accepted / skipped / duplicate-in-file / rejected
 * counts plus the first N error messages.
 */
export function buildDictionaryImportReport(
  input: DictionaryImportReportInput,
  maxErrors: number = DICTIONARY_REPORT_MAX_ERRORS
): DictionaryImportReport {
  const limit = Math.max(1, Math.floor(maxErrors));

  if (input.ok) {
    const rawErrors = Array.isArray(input.errors) ? input.errors.filter((e) => typeof e === "string" && e.trim()) : [];
    const parts: string[] = [
      `นำเข้า “${input.packName}” สำเร็จ: รับเข้า ${input.entryCount.toLocaleString()} คำ`,
    ];
    if (input.skippedCount > 0) {
      parts.push(`ข้ามไม่สมบูรณ์ ${input.skippedCount.toLocaleString()} รายการ`);
    }
    if (input.duplicateCount > 0) {
      parts.push(`ซ้ำในไฟล์ ${input.duplicateCount.toLocaleString()} รายการ`);
    }

    return {
      ok: true,
      packId: input.packId,
      packName: input.packName,
      accepted: input.entryCount,
      skipped: input.skippedCount,
      duplicateInFile: input.duplicateCount,
      rejected: 0,
      errors: rawErrors.slice(0, limit),
      totalErrorCount: rawErrors.length,
      summaryText: parts.join(" · "),
    };
  }

  const combinedErrors = [
    input.error,
    ...(Array.isArray(input.errors) ? input.errors : []),
  ].filter((e, idx, arr) => typeof e === "string" && e.trim().length > 0 && arr.indexOf(e) === idx);

  return {
    ok: false,
    packId: null,
    packName: null,
    accepted: 0,
    skipped: 0,
    duplicateInFile: 0,
    rejected: Math.max(1, Math.floor(input.rejectedCount ?? 1)),
    errors: combinedErrors.slice(0, limit),
    totalErrorCount: combinedErrors.length,
    summaryText: input.error,
  };
}
