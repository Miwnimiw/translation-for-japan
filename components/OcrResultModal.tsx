"use client";

import { useEffect, useState } from "react";
import {
  Check,
  Copy,
  ArrowRight,
  RotateCcw,
  X,
  FileText,
  Sparkles,
  Loader2,
  Wand2,
  Undo2,
} from "lucide-react";
import type { OcrCleanupState } from "@/hooks/useOcrFlow";

export interface OcrModalEngineMeta {
  jobId?: string;
  engine: "windows" | "gemini";
  durationMs?: number;
  hasRetainedCrop: boolean;
  fromCache?: boolean;
  cacheMatchType?: "exact" | "perceptual";
}

interface OcrResultModalProps {
  initialText: string;
  engineMeta?: OcrModalEngineMeta | null;
  cleanupState?: OcrCleanupState | null;
  isRereading?: boolean;
  rereadError?: string | null;
  isProofreading?: boolean;
  proofreadError?: string | null;
  proofreadNote?: string | null;
  onRereadWithGemini?: () => void;
  onRestoreRawText?: () => void;
  onReapplyCleanup?: () => void;
  onAiProofread?: (currentText: string) => void;
  onConfirm: (finalText: string) => void;
  onCaptureAgain: () => void;
  onCancel: () => void;
}

export default function OcrResultModal({
  initialText,
  engineMeta = null,
  cleanupState = null,
  isRereading = false,
  rereadError = null,
  isProofreading = false,
  proofreadError = null,
  proofreadNote = null,
  onRereadWithGemini,
  onRestoreRawText,
  onReapplyCleanup,
  onAiProofread,
  onConfirm,
  onCaptureAgain,
  onCancel,
}: OcrResultModalProps) {
  const [text, setText] = useState(initialText);
  const [copied, setCopied] = useState(false);

  // Sync textarea when a 1-click AI re-read completes while the modal stays open.
  useEffect(() => {
    setText(initialText);
  }, [initialText, engineMeta?.jobId]);

  async function handleCopy() {
    if (!text) return;
    try {
      await navigator.clipboard.writeText(text);
      setCopied(true);
      setTimeout(() => setCopied(false), 1500);
    } catch {
      // ignore
    }
  }

  function handleConfirmClick() {
    onConfirm(text.trim());
  }

  const canReread = Boolean(onRereadWithGemini && engineMeta?.hasRetainedCrop);

  return (
    <div
      className="kotoba-modal-backdrop fixed inset-0 z-50 flex items-center justify-center bg-black/60 backdrop-blur-sm p-4"
      role="dialog"
      aria-modal="true"
      aria-labelledby="ocr-modal-title"
    >
      <div className="kotoba-modal-panel w-full max-w-lg bg-paper dark:bg-paper-dark border border-line dark:border-line-dark rounded-xl shadow-2xl p-6 flex flex-col gap-4">
        {/* Header */}
        <div className="flex items-start justify-between gap-3">
          <div className="flex items-center gap-2.5">
            <div className="p-2 rounded-lg bg-ai-50 dark:bg-ai-700/20 text-ai-600 dark:text-ai-300">
              <FileText size={20} />
            </div>
            <div>
              <div className="flex flex-wrap items-center gap-2">
                <h2
                  id="ocr-modal-title"
                  className="font-display text-xl text-ink dark:text-ink-dark"
                >
                  Text Extraction Complete
                </h2>
                {engineMeta && (
                  <span
                    className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[11px] font-medium border ${
                      engineMeta.engine === "gemini"
                        ? "bg-emerald-500/10 text-emerald-700 dark:text-emerald-300 border-emerald-500/30"
                        : "bg-ai-50 dark:bg-ai-700/30 text-ai-700 dark:text-ai-200 border-ai-200 dark:border-ai-600"
                    }`}
                  >
                    {engineMeta.engine === "windows" ? "Windows OCR" : "Gemini AI"}
                    {typeof engineMeta.durationMs === "number"
                      ? ` · ${(engineMeta.durationMs / 1000).toFixed(2)}s`
                      : ""}
                  </span>
                )}
                {engineMeta?.fromCache && !isRereading && (
                  <span
                    title="ตรวจพบภาพซ้ำจากแคชในเครื่อง — ไม่เสีย Gemini Token"
                    className="inline-flex items-center px-2 py-0.5 rounded-full text-[11px] font-medium border bg-amber-500/10 text-amber-700 dark:text-amber-300 border-amber-500/30"
                  >
                    จากแคช (0 Token)
                  </span>
                )}
              </div>
              <p className="text-xs text-ink-soft dark:text-ink-dark/60 mt-0.5">
                ตรวจสอบและแก้ไขข้อความที่อ่านได้ ก่อนส่งไปยังระบบแปลภาษา
              </p>
            </div>
          </div>
          <button
            onClick={onCancel}
            aria-label="ปิดหน้าต่าง"
            className="kotoba-btn focus-ring p-1 text-ink-soft hover:text-ink dark:text-ink-dark/60 dark:hover:text-ink-dark rounded-lg"
          >
            <X size={18} className="kotoba-icon-close" />
          </button>
        </div>

        {/* Inline AI Re-read or Proofread Error (preserves existing OCR text) */}
        {rereadError && (
          <div className="px-3 py-2 rounded-lg border border-vermilion/30 bg-vermilion/10 text-vermilion text-xs">
            อ่านใหม่ด้วย AI ไม่สำเร็จ: {rereadError}
          </div>
        )}
        {proofreadError && (
          <div className="px-3 py-2 rounded-lg border border-vermilion/30 bg-vermilion/10 text-vermilion text-xs">
            ตรวจแก้คำผิดด้วย AI ไม่สำเร็จ: {proofreadError}
          </div>
        )}
        {proofreadNote && !proofreadError && (
          <div className="px-3 py-2 rounded-lg border border-emerald-500/30 bg-emerald-500/10 text-emerald-700 dark:text-emerald-300 text-xs">
            {proofreadNote}
          </div>
        )}

        {/* Auto-Clean / AI Proofread Summary Banner with 1-click Undo */}
        {cleanupState && (
          <div className="flex flex-wrap items-center justify-between gap-2 px-3 py-2 rounded-lg border border-emerald-500/25 bg-emerald-500/5 text-xs">
            <div className="flex items-center gap-1.5 text-emerald-800 dark:text-emerald-200 min-w-0">
              <Sparkles size={13} className="shrink-0 text-emerald-600 dark:text-emerald-400" />
              <span className="truncate">
                {cleanupState.isRestored
                  ? "คืนค่าข้อความต้นฉบับแล้ว"
                  : cleanupState.source === "ai"
                    ? `แก้คำผิดด้วย ${cleanupState.providerLabel || "AI"} แล้ว: ${cleanupState.summaryLabel}`
                    : `ปรับข้อความอัตโนมัติ (0 Token): ${cleanupState.summaryLabel}`}
              </span>
            </div>
            {!cleanupState.isRestored && onRestoreRawText ? (
              <button
                type="button"
                disabled={isRereading || isProofreading}
                onClick={onRestoreRawText}
                className="kotoba-btn focus-ring inline-flex items-center gap-1 text-[11px] font-medium px-2 py-0.5 rounded border border-emerald-500/30 text-emerald-700 dark:text-emerald-300 hover:bg-emerald-500/10 disabled:opacity-45 shrink-0"
              >
                <Undo2 size={11} />
                คืนค่าต้นฉบับ
              </button>
            ) : cleanupState.isRestored && onReapplyCleanup ? (
              <button
                type="button"
                disabled={isRereading || isProofreading}
                onClick={onReapplyCleanup}
                className="kotoba-btn focus-ring inline-flex items-center gap-1 text-[11px] font-medium px-2 py-0.5 rounded border border-emerald-500/30 text-emerald-700 dark:text-emerald-300 hover:bg-emerald-500/10 disabled:opacity-45 shrink-0"
              >
                <Sparkles size={11} />
                ใช้ข้อความที่ปรับแล้ว
              </button>
            ) : null}
          </div>
        )}

        {/* Editable Textarea */}
        <div className="flex flex-col gap-1.5">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <label className="text-xs font-medium text-ink-soft dark:text-ink-dark/70">
              ข้อความที่ตรวจจับได้ (สามารถพิมพ์แก้ไขได้):
            </label>
            <div className="flex flex-wrap items-center gap-1.5">
              {onAiProofread && (
                <button
                  type="button"
                  disabled={isRereading || isProofreading || !text.trim()}
                  onClick={() => onAiProofread(text)}
                  title="ให้ AI ตรวจแก้คำที่ OCR อ่านเพี้ยนและตัดเศษข้อความไม่เกี่ยวข้อง (ส่งเฉพาะข้อความ ประหยัด Token)"
                  className="kotoba-btn focus-ring inline-flex items-center gap-1 text-[11px] font-medium px-2.5 py-1 rounded-md border border-emerald-500/40 bg-emerald-500/5 text-emerald-700 dark:text-emerald-300 hover:bg-emerald-500/15 disabled:opacity-45 disabled:cursor-not-allowed cursor-pointer"
                >
                  {isProofreading ? (
                    <Loader2 size={12} className="animate-spin" />
                  ) : (
                    <Wand2 size={12} />
                  )}
                  <span>{isProofreading ? "กำลังแก้คำผิด..." : "แก้คำผิดด้วย AI"}</span>
                </button>
              )}
              {onRereadWithGemini && engineMeta && (
                <button
                  type="button"
                  disabled={isRereading || isProofreading || !canReread}
                  onClick={onRereadWithGemini}
                  title="ใช้ Gemini Vision อ่านภาพเดิมซ้ำเพื่อความแม่นยำสูงสุด (ไม่ต้องแคปใหม่)"
                  className="kotoba-btn focus-ring inline-flex items-center gap-1 text-[11px] font-medium px-2.5 py-1 rounded-md border border-ai-300 dark:border-ai-500 bg-ai-50/70 dark:bg-ai-700/20 text-ai-700 dark:text-ai-200 hover:bg-ai-100 dark:hover:bg-ai-700/40 disabled:opacity-45 disabled:cursor-not-allowed cursor-pointer"
                >
                  {isRereading ? (
                    <Loader2 size={12} className="animate-spin" />
                  ) : (
                    <Sparkles size={12} className="kotoba-icon-sparkle" />
                  )}
                  <span>{isRereading ? "กำลังอ่านใหม่ด้วย AI..." : "อ่านใหม่ด้วย AI (Gemini)"}</span>
                </button>
              )}
            </div>
          </div>
          <textarea
            value={text}
            onChange={(e) => setText(e.target.value)}
            disabled={isRereading || isProofreading}
            rows={6}
            placeholder="ข้อความที่ตรวจจับได้จะปรากฏที่นี่..."
            className="focus-ring w-full resize-y rounded-lg border border-line dark:border-line-dark bg-transparent px-3.5 py-3 text-sm text-ink dark:text-ink-dark placeholder:text-ink-soft/40 dark:placeholder:text-ink-dark/30 leading-relaxed font-sans disabled:opacity-60"
          />
        </div>

        {/* Action Controls */}
        <div className="flex flex-wrap items-center justify-between gap-2 pt-2 border-t border-line dark:border-line-dark">
          <div className="flex items-center gap-2">
            <button
              onClick={handleCopy}
              disabled={!text.trim() || isRereading}
              className="kotoba-btn focus-ring inline-flex items-center gap-1.5 text-xs text-ink-soft dark:text-ink-dark/60 hover:text-ink dark:hover:text-ink-dark border border-line dark:border-line-dark rounded-lg px-3 py-2 disabled:opacity-40"
            >
              {copied ? (
                <Check size={14} className="text-emerald-500 kotoba-icon-success-pop" />
              ) : (
                <Copy size={14} className="kotoba-icon-copy" />
              )}
              {copied ? "Copied" : "Copy"}
            </button>
            <button
              onClick={onCaptureAgain}
              disabled={isRereading}
              className="kotoba-btn focus-ring inline-flex items-center gap-1.5 text-xs text-ai-700 dark:text-ai-300 hover:bg-ai-50 dark:hover:bg-ai-700/20 border border-ai-300 dark:border-ai-500 rounded-lg px-3 py-2 disabled:opacity-40"
            >
              <RotateCcw size={13} className="kotoba-icon-reset" />
              Capture Again
            </button>
          </div>

          <div className="flex items-center gap-2">
            <button
              onClick={onCancel}
              className="kotoba-btn focus-ring text-xs text-ink-soft dark:text-ink-dark/60 hover:text-ink dark:hover:text-ink-dark px-3 py-2 rounded-lg"
            >
              Cancel
            </button>
            <button
              onClick={handleConfirmClick}
              disabled={!text.trim() || isRereading}
              className="kotoba-btn focus-ring inline-flex items-center gap-1.5 bg-ai-600 hover:bg-ai-700 disabled:opacity-50 text-white text-xs font-medium rounded-lg px-4 py-2 shadow-sm"
            >
              <span>Confirm & Translate</span>
              <ArrowRight size={13} className="kotoba-arrow-nudge" />
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}

