"use client";

import { Check, Copy, Loader2, RotateCcw, X } from "lucide-react";
import type { TranslationData } from "@/lib/schemas";
import type { NonGeminiCloudProviderId } from "@/lib/cloud-ai-settings";
import {
  LOCAL_AI_ESCALATE_GEMINI_LABEL,
  buildCloudAiBadgeText,
  buildLocalAiBadgeText,
  type TranslationDisplaySource,
} from "@/lib/local-ai-ui";
import type { DictionaryHitView } from "@/lib/dictionary-ui";
import type { OcrSavedTextFeedback } from "@/hooks/useOcrFlow";

interface OcrTranslationResultCardProps {
  translationData: TranslationData;
  translationSource: TranslationDisplaySource | null;
  localAiModel: string | null;
  cloudAiInfo: { preset: NonGeminiCloudProviderId; model: string } | null;
  dictView: DictionaryHitView | null;
  translating: boolean;
  copiedTranslation: boolean;
  savedTextFeedback: OcrSavedTextFeedback;
  savedCard: boolean;
  showDuplicateNotice: boolean;
  onRetranslate: () => void;
  onCopyTranslation: (translatedText: string) => void;
  onSaveText: () => void;
  onAddFlashcard: () => void;
  onConfirmAddDuplicateCard: () => void;
  onDismissDuplicateCard: () => void;
}

export default function OcrTranslationResultCard({
  translationData,
  translationSource,
  localAiModel,
  cloudAiInfo,
  dictView,
  translating,
  copiedTranslation,
  savedTextFeedback,
  savedCard,
  showDuplicateNotice,
  onRetranslate,
  onCopyTranslation,
  onSaveText,
  onAddFlashcard,
  onConfirmAddDuplicateCard,
  onDismissDuplicateCard,
}: OcrTranslationResultCardProps) {
  return (
    <div className="kotoba-reveal mt-6 border border-line dark:border-line-dark rounded-xl bg-paper dark:bg-paper-dark overflow-hidden shadow-sm">
      <div className="flex flex-wrap items-center justify-between gap-2 px-5 py-3 border-b border-line dark:border-line-dark bg-ai-50/50 dark:bg-ai-700/10">
        <div className="flex flex-wrap items-center gap-2">
          <span className="text-xs uppercase tracking-wide font-medium text-ai-700 dark:text-ai-300">
            {translationData.sourceLanguage} → {translationData.targetLanguage}
          </span>
          {translationSource && (
            <>
              <span
                className={
                  translationSource === "dictionary"
                    ? "inline-flex items-center px-2 py-0.5 rounded-full text-[11px] font-medium border bg-indigo-500/10 text-indigo-700 dark:text-indigo-300 border-indigo-500/30"
                    : translationSource === "local-ai" ||
                        (translationSource === "cache" && localAiModel !== null)
                      ? "inline-flex items-center px-2 py-0.5 rounded-full text-[11px] font-medium border bg-teal-500/10 text-teal-700 dark:text-teal-300 border-teal-500/30"
                      : translationSource === "cloud-ai" ||
                          (translationSource === "cache" && cloudAiInfo !== null)
                        ? "inline-flex items-center px-2 py-0.5 rounded-full text-[11px] font-medium border bg-sky-500/10 text-sky-700 dark:text-sky-300 border-sky-500/30"
                        : "inline-flex items-center px-2 py-0.5 rounded-full text-[11px] font-medium border bg-amber-500/10 text-amber-700 dark:text-amber-300 border-amber-500/30"
                }
              >
                {translationSource === "dictionary"
                  ? (dictView?.badgeText ?? "จากพจนานุกรมในเครื่อง (0 Token)")
                  : translationSource === "local-ai"
                    ? buildLocalAiBadgeText(localAiModel)
                    : translationSource === "cloud-ai" && cloudAiInfo
                      ? buildCloudAiBadgeText(cloudAiInfo.preset, cloudAiInfo.model)
                      : translationSource === "saved"
                        ? "จากคลังที่บันทึกไว้"
                        : localAiModel !== null
                          ? buildLocalAiBadgeText(localAiModel, { fromCache: true })
                          : cloudAiInfo !== null
                            ? buildCloudAiBadgeText(cloudAiInfo.preset, cloudAiInfo.model, {
                                fromCache: true,
                              })
                            : "จากแคช (0 Token)"}
              </span>
              {dictView?.deinflectionPill && (
                <span className="inline-flex items-center px-2 py-0.5 rounded-full text-[11px] border bg-indigo-500/5 text-indigo-700/90 dark:text-indigo-200/90 border-indigo-500/20">
                  {dictView.deinflectionPill}
                </span>
              )}
              <button
                type="button"
                disabled={translating}
                onClick={onRetranslate}
                className="kotoba-btn focus-ring inline-flex items-center gap-1 text-[11px] font-medium text-ai-700 dark:text-ai-200 border border-ai-300 dark:border-ai-500 rounded-full px-2.5 py-0.5 hover:bg-ai-50 dark:hover:bg-ai-700/20 disabled:opacity-50 disabled:cursor-not-allowed"
              >
                {translating ? (
                  <Loader2 size={11} className="animate-spin" />
                ) : (
                  <RotateCcw size={11} className="kotoba-icon-reset" />
                )}
                {translationSource === "dictionary"
                  ? (dictView?.escalateLabel ?? "แปลละเอียดด้วย AI")
                  : translationSource === "local-ai" ||
                      (translationSource === "cache" && localAiModel !== null)
                    ? LOCAL_AI_ESCALATE_GEMINI_LABEL
                    : "แปลใหม่"}
              </button>
            </>
          )}
        </div>
        <button
          onClick={() => onCopyTranslation(translationData.translatedText)}
          className="kotoba-btn focus-ring inline-flex items-center gap-1.5 text-xs text-ink-soft hover:text-ai-600 dark:text-ink-dark/60 dark:hover:text-ai-300 rounded px-2 py-1"
        >
          {copiedTranslation ? (
            <Check size={13} className="text-emerald-500 kotoba-icon-success-pop" />
          ) : (
            <Copy size={13} className="kotoba-icon-copy" />
          )}
          {copiedTranslation ? "Copied" : "Copy Translation"}
        </button>
      </div>

      <div className="p-5 sm:p-6 space-y-4">
        <div>
          <p className="text-xs text-ink-soft dark:text-ink-dark/50 mb-1">คำแปลภาษาไทย:</p>
          <p className="text-xl sm:text-2xl text-ink dark:text-ink-dark font-medium leading-relaxed">
            {translationData.translatedText}
          </p>
          {dictView?.coverageHint && (
            <p className="mt-1.5 text-xs text-ink-soft dark:text-ink-dark/60">
              {dictView.coverageHint}
            </p>
          )}
        </div>

        <div className="pt-3 border-t border-line dark:border-line-dark flex flex-wrap gap-2">
          <button
            onClick={onSaveText}
            className={`kotoba-btn focus-ring inline-flex items-center gap-1.5 text-xs font-medium rounded-lg border border-ai-300 dark:border-ai-500 text-ai-700 dark:text-ai-100 px-3.5 py-2 hover:bg-ai-50 dark:hover:bg-ai-700/20 ${
              savedTextFeedback ? "kotoba-feedback-pop bg-ai-50 dark:bg-ai-700/20" : ""
            }`}
          >
            {savedTextFeedback === "created"
              ? "บันทึกแล้ว ✓"
              : savedTextFeedback === "updated-filled"
                ? "มีข้อความนี้อยู่แล้ว (อัปเดตข้อมูลที่ขาดให้แล้ว)"
                : savedTextFeedback === "updated-unchanged"
                  ? "มีข้อความนี้อยู่ในคลังแล้ว"
                  : "บันทึกข้อความ (Save Text)"}
          </button>
          <button
            onClick={onAddFlashcard}
            className={`kotoba-btn focus-ring inline-flex items-center gap-1.5 text-xs font-medium rounded-lg border border-vermilion/40 text-vermilion px-3.5 py-2 hover:bg-vermilion/10 ${
              savedCard ? "kotoba-feedback-pop bg-vermilion/10" : ""
            }`}
          >
            {savedCard ? "เพิ่มลง Flashcards แล้ว ✓" : "สร้าง Flashcard"}
          </button>
        </div>

        {showDuplicateNotice && (
          <div className="kotoba-reveal flex flex-wrap items-center justify-between gap-2 rounded-lg border border-amber-500/30 bg-amber-500/10 px-3 py-2 text-xs">
            <span className="text-ink dark:text-ink-dark">มีการ์ดคำนี้อยู่แล้ว</span>
            <div className="flex items-center gap-1.5">
              <button
                type="button"
                onClick={onConfirmAddDuplicateCard}
                className="kotoba-btn focus-ring rounded border border-vermilion/40 bg-paper dark:bg-paper-dark px-2.5 py-1 text-xs font-medium text-vermilion hover:bg-vermilion/10"
              >
                เพิ่มอยู่ดี
              </button>
              <button
                type="button"
                onClick={onDismissDuplicateCard}
                aria-label="ปิดข้อความแจ้งเตือน"
                className="kotoba-btn focus-ring rounded p-1 text-ink-soft hover:text-ink dark:text-ink-dark/60 dark:hover:text-ink-dark"
              >
                <X size={13} className="kotoba-icon-close" />
              </button>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
