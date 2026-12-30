"use client";

import { Check, Copy, Languages, Loader2, Sparkles, Undo2, Wand2 } from "lucide-react";
import type { ElectronOcrJobMeta, OcrCleanupState } from "@/hooks/useOcrFlow";

interface OcrExtractedTextBoxProps {
  text: string;
  onTextChange: (value: string) => void;
  isElectron: boolean;
  lastElectronJobMeta: ElectronOcrJobMeta | null;
  cleanupState?: OcrCleanupState | null;
  isOcrLoading: boolean;
  isProofreading?: boolean;
  proofreadError?: string | null;
  proofreadNote?: string | null;
  translating: boolean;
  hasTranslationData: boolean;
  copied: boolean;
  onRereadWithGemini: () => void;
  onRestoreRawText?: () => void;
  onReapplyCleanup?: () => void;
  onAiProofread?: () => void;
  onTranslateJapan: () => void;
  onTranslateEnglish: () => void;
  onCopy: () => void;
  onClear: () => void;
}

export default function OcrExtractedTextBox({
  text,
  onTextChange,
  isElectron,
  lastElectronJobMeta,
  cleanupState = null,
  isOcrLoading,
  isProofreading = false,
  proofreadError = null,
  proofreadNote = null,
  translating,
  hasTranslationData,
  copied,
  onRereadWithGemini,
  onRestoreRawText,
  onReapplyCleanup,
  onAiProofread,
  onTranslateJapan,
  onTranslateEnglish,
  onCopy,
  onClear,
}: OcrExtractedTextBoxProps) {
  return (
    <div className="border border-line dark:border-line-dark rounded-xl bg-paper dark:bg-paper-dark overflow-hidden shadow-sm">
      <div className="px-4 py-2.5 border-b border-line dark:border-line-dark flex flex-wrap items-center justify-between gap-2 text-xs text-ink-soft dark:text-ink-dark/60">
        <div className="flex flex-wrap items-center gap-2">
          <span>ข้อความที่ได้จาก Text Extractor / OCR (สามารถพิมพ์หรือแก้ไขได้ที่นี่)</span>
          {isElectron && lastElectronJobMeta && (
            <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[11px] font-medium bg-ai-50 dark:bg-ai-700/30 text-ai-700 dark:text-ai-200 border border-ai-200 dark:border-ai-600">
              {lastElectronJobMeta.engine === "windows" ? "Windows OCR" : "Gemini"}
              {typeof lastElectronJobMeta.durationMs === "number"
                ? ` · ${(lastElectronJobMeta.durationMs / 1000).toFixed(2)}s`
                : ""}
            </span>
          )}
        </div>
        <div className="flex flex-wrap items-center gap-2">
          {onAiProofread && (
            <button
              type="button"
              disabled={isOcrLoading || isProofreading || !text.trim()}
              onClick={onAiProofread}
              title="ให้ AI ตรวจแก้คำที่ OCR อ่านเพี้ยนและตัดเศษข้อความไม่เกี่ยวข้อง (ส่งเฉพาะข้อความ)"
              className="kotoba-btn focus-ring inline-flex items-center gap-1 text-[11px] font-medium px-2 py-1 rounded-md border border-emerald-500/40 text-emerald-700 dark:text-emerald-300 hover:bg-emerald-500/10 disabled:opacity-40 disabled:cursor-not-allowed"
            >
              {isProofreading ? (
                <Loader2 size={12} className="animate-spin" />
              ) : (
                <Wand2 size={12} />
              )}
              {isProofreading ? "กำลังแก้คำผิด..." : "แก้คำผิดด้วย AI"}
            </button>
          )}
          {isElectron && lastElectronJobMeta && (
            <button
              type="button"
              disabled={isOcrLoading || isProofreading || !lastElectronJobMeta.hasRetainedCrop}
              onClick={onRereadWithGemini}
              className="kotoba-btn focus-ring inline-flex items-center gap-1 text-[11px] font-medium px-2 py-1 rounded-md border border-ai-300 dark:border-ai-500 text-ai-700 dark:text-ai-200 hover:bg-ai-50 dark:hover:bg-ai-700/20 disabled:opacity-40 disabled:cursor-not-allowed"
            >
              <Sparkles size={12} className="kotoba-icon-sparkle" />
              อ่านใหม่ด้วย AI (Gemini)
            </button>
          )}
          <span>{text.length} ตัวอักษร</span>
        </div>
      </div>

      {cleanupState && (
        <div className="px-4 py-2 border-b border-line dark:border-line-dark bg-emerald-500/5 flex flex-wrap items-center justify-between gap-2 text-xs">
          <div className="flex items-center gap-1.5 text-emerald-800 dark:text-emerald-200 min-w-0">
            <Sparkles size={13} className="shrink-0 text-emerald-600 dark:text-emerald-400" />
            <span className="truncate">
              {cleanupState.isRestored
                ? "คืนค่าข้อความต้นฉบับจาก OCR แล้ว"
                : cleanupState.source === "ai"
                  ? `แก้คำผิดด้วย ${cleanupState.providerLabel || "AI"} แล้ว: ${cleanupState.summaryLabel}`
                  : `ปรับข้อความอัตโนมัติ (0 Token): ${cleanupState.summaryLabel}`}
            </span>
          </div>
          {!cleanupState.isRestored && onRestoreRawText ? (
            <button
              type="button"
              disabled={isOcrLoading || isProofreading}
              onClick={onRestoreRawText}
              className="kotoba-btn focus-ring inline-flex items-center gap-1 text-[11px] font-medium px-2 py-0.5 rounded border border-emerald-500/30 text-emerald-700 dark:text-emerald-300 hover:bg-emerald-500/10 disabled:opacity-40 shrink-0"
            >
              <Undo2 size={11} />
              คืนค่าต้นฉบับ
            </button>
          ) : cleanupState.isRestored && onReapplyCleanup ? (
            <button
              type="button"
              disabled={isOcrLoading || isProofreading}
              onClick={onReapplyCleanup}
              className="kotoba-btn focus-ring inline-flex items-center gap-1 text-[11px] font-medium px-2 py-0.5 rounded border border-emerald-500/30 text-emerald-700 dark:text-emerald-300 hover:bg-emerald-500/10 disabled:opacity-40 shrink-0"
            >
              <Sparkles size={11} />
              ใช้ข้อความที่ปรับแล้ว
            </button>
          ) : null}
        </div>
      )}

      {proofreadError && (
        <div className="px-4 py-2 border-b border-vermilion/20 bg-vermilion/10 text-vermilion text-xs">
          ตรวจแก้คำผิดด้วย AI ไม่สำเร็จ: {proofreadError}
        </div>
      )}
      {proofreadNote && !proofreadError && (
        <div className="px-4 py-2 border-b border-emerald-500/20 bg-emerald-500/10 text-emerald-700 dark:text-emerald-300 text-xs">
          {proofreadNote}
        </div>
      )}

      <textarea
        value={text}
        onChange={(e) => onTextChange(e.target.value)}
        placeholder="ข้อความที่อ่านได้จากหน้าจอหรือรูปภาพจะปรากฏที่นี่... หรือพิมพ์/วางข้อความเพื่อนำไปแปลภาษา"
        rows={7}
        className="focus-ring w-full resize-y bg-transparent px-4 py-3 text-[15px] text-ink dark:text-ink-dark placeholder:text-ink-soft/50 dark:placeholder:text-ink-dark/30 leading-relaxed font-sans"
      />

      <div className="flex flex-wrap items-center gap-2 px-3 py-2.5 border-t border-line dark:border-line-dark bg-ai-50/30 dark:bg-ai-700/5">
        <button
          onClick={onTranslateJapan}
          disabled={translating || !text.trim()}
          className="kotoba-btn focus-ring inline-flex items-center gap-1.5 bg-ai-600 hover:bg-ai-700 text-white text-xs sm:text-sm font-medium rounded-lg px-3.5 py-2 disabled:opacity-50 cursor-pointer disabled:cursor-not-allowed"
        >
          {translating ? (
            <Loader2 size={14} className="animate-spin" />
          ) : (
            <Languages size={15} className="kotoba-icon-translate" />
          )}
          Translation for Japan
        </button>

        <button
          onClick={onTranslateEnglish}
          disabled={translating || !text.trim()}
          className="kotoba-btn focus-ring inline-flex items-center gap-1.5 text-xs sm:text-sm text-ai-700 dark:text-ai-200 border border-ai-300 dark:border-ai-500 rounded-lg px-3.5 py-2 hover:bg-ai-50 dark:hover:bg-ai-700/20 disabled:opacity-50 cursor-pointer disabled:cursor-not-allowed"
        >
          {translating ? (
            <Loader2 size={14} className="animate-spin" />
          ) : (
            <Languages size={15} className="kotoba-icon-translate" />
          )}
          Translation for English
        </button>

        <div className="flex-1" />

        <button
          onClick={onCopy}
          disabled={!text}
          className="kotoba-btn focus-ring inline-flex items-center gap-1.5 text-xs text-ink-soft dark:text-ink-dark/60 hover:text-ink dark:hover:text-ink-dark px-2.5 py-2 rounded-lg border border-line dark:border-line-dark disabled:opacity-40"
        >
          {copied ? (
            <Check size={14} className="text-emerald-500 kotoba-icon-success-pop" />
          ) : (
            <Copy size={14} className="kotoba-icon-copy" />
          )}
          {copied ? "Copied" : "Copy Text"}
        </button>

        <button
          onClick={onClear}
          disabled={!text && !hasTranslationData && !translating}
          className="kotoba-btn focus-ring text-xs text-ink-soft dark:text-ink-dark/60 hover:text-vermilion px-2.5 py-2 rounded-lg disabled:opacity-40"
        >
          Clear
        </button>
      </div>
    </div>
  );
}
