"use client";

import {
  Loader2,
  Copy,
  Check,
  BookmarkPlus,
  Layers,
  Sparkles,
  ArrowRight,
  RotateCcw,
  X,
} from "lucide-react";
import type { TranslationData } from "@/lib/schemas";
import type { NonGeminiCloudProviderId } from "@/lib/cloud-ai-settings";
import {
  LOCAL_AI_ESCALATE_GEMINI_LABEL,
  buildCloudAiBadgeText,
  buildLocalAiBadgeText,
  type TranslationDisplaySource,
} from "@/lib/local-ai-ui";
import type { DictionaryHitView } from "@/lib/dictionary-ui";
import type { SavedTextFeedback } from "@/hooks/useTranslationFlow";

interface TranslationOutputCardProps {
  translation: TranslationData;
  translationSource: TranslationDisplaySource | null;
  localAiModel: string | null;
  cloudAiInfo: { preset: NonGeminiCloudProviderId; model: string } | null;
  dictView: DictionaryHitView | null;
  loading: boolean;
  loadingVocab: boolean;
  hasVocabResult: boolean;
  vocabSuccessTick: number;
  copiedOutput: boolean;
  savedTextFeedback: SavedTextFeedback;
  savedCard: boolean;
  showDuplicateNotice: boolean;
  onRetranslate: () => void;
  onCopyOutput: () => void;
  onSaveText: () => void;
  onAddFlashcard: () => void;
  onDeepAnalysis: () => void;
  onConfirmAddDuplicateCard: () => void;
  onDismissDuplicateCard: () => void;
}

export default function TranslationOutputCard({
  translation,
  translationSource,
  localAiModel,
  cloudAiInfo,
  dictView,
  loading,
  loadingVocab,
  hasVocabResult,
  vocabSuccessTick,
  copiedOutput,
  savedTextFeedback,
  savedCard,
  showDuplicateNotice,
  onRetranslate,
  onCopyOutput,
  onSaveText,
  onAddFlashcard,
  onDeepAnalysis,
  onConfirmAddDuplicateCard,
  onDismissDuplicateCard,
}: TranslationOutputCardProps) {
  return (
    <div className="kotoba-reveal mt-6 border border-line dark:border-line-dark rounded-lg bg-paper dark:bg-paper-dark overflow-hidden">
      {/* Header Bar */}
      <div className="flex flex-wrap items-center justify-between gap-2 px-5 py-3 border-b border-line dark:border-line-dark bg-ai-50/50 dark:bg-ai-700/10">
        <div className="flex flex-wrap items-center gap-2">
          <span className="text-xs uppercase tracking-wide font-medium text-ai-700 dark:text-ai-300">
            {translation.sourceLanguage}
          </span>
          <ArrowRight size={13} className="text-ink-soft dark:text-ink-dark/40" />
          <span className="text-xs uppercase tracking-wide font-medium text-ai-700 dark:text-ai-300">
            {translation.targetLanguage}
          </span>
          {translationSource && (
            <span
              className={
                translationSource === "dictionary"
                  ? "inline-flex items-center rounded-full bg-indigo-500/10 text-indigo-700 dark:text-indigo-300 border border-indigo-500/30 px-2 py-0.5 text-[11px] font-medium"
                  : translationSource === "local-ai" ||
                      (translationSource === "cache" && localAiModel !== null)
                    ? "inline-flex items-center rounded-full bg-teal-500/10 text-teal-700 dark:text-teal-300 border border-teal-500/30 px-2 py-0.5 text-[11px] font-medium"
                    : translationSource === "cloud-ai" ||
                        (translationSource === "cache" && cloudAiInfo !== null)
                      ? "inline-flex items-center rounded-full bg-sky-500/10 text-sky-700 dark:text-sky-300 border border-sky-500/30 px-2 py-0.5 text-[11px] font-medium"
                      : "inline-flex items-center rounded-full bg-emerald-500/10 text-emerald-700 dark:text-emerald-300 border border-emerald-500/20 px-2 py-0.5 text-[11px] font-medium"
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
          )}
          {dictView?.deinflectionPill && (
            <span className="inline-flex items-center rounded-full bg-indigo-500/5 text-indigo-700/90 dark:text-indigo-200/90 border border-indigo-500/20 px-2 py-0.5 text-[11px]">
              {dictView.deinflectionPill}
            </span>
          )}
        </div>
        <div className="flex items-center gap-1.5">
          {translationSource && (
            <button
              type="button"
              onClick={onRetranslate}
              disabled={loading}
              className="kotoba-btn focus-ring inline-flex items-center gap-1 text-xs font-medium text-ai-700 dark:text-ai-200 border border-ai-300 dark:border-ai-500 rounded px-2.5 py-1 hover:bg-ai-50 dark:hover:bg-ai-700/20 disabled:opacity-50"
            >
              {loading ? (
                <Loader2 size={12} className="animate-spin" />
              ) : (
                <RotateCcw size={12} />
              )}
              {translationSource === "dictionary"
                ? (dictView?.escalateLabel ?? "แปลละเอียดด้วย AI")
                : translationSource === "local-ai" ||
                    (translationSource === "cache" && localAiModel !== null)
                  ? LOCAL_AI_ESCALATE_GEMINI_LABEL
                  : "แปลใหม่"}
            </button>
          )}
          <button
            onClick={onCopyOutput}
            className="kotoba-btn focus-ring inline-flex items-center gap-1.5 text-xs text-ink-soft dark:text-ink-dark/60 hover:text-ai-600 dark:hover:text-ai-300 rounded px-2.5 py-1"
          >
            {copiedOutput ? (
              <Check size={13} className="text-emerald-500 kotoba-icon-success-pop" />
            ) : (
              <Copy size={13} className="kotoba-icon-copy" />
            )}
            {copiedOutput ? "Copied" : "Copy Translation"}
          </button>
        </div>
      </div>

      {/* Translation Body */}
      <div className="p-5 sm:p-6 space-y-4">
        <div>
          <p className="text-xs text-ink-soft dark:text-ink-dark/50 mb-1">คำแปลภาษาไทย:</p>
          <p className="text-xl sm:text-2xl text-ink dark:text-ink-dark font-medium leading-relaxed">
            {translation.translatedText}
          </p>
          {dictView?.coverageHint && (
            <p className="mt-1.5 text-xs text-ink-soft dark:text-ink-dark/60">
              {dictView.coverageHint}
            </p>
          )}
        </div>

        <div className="pt-3 border-t border-line dark:border-line-dark">
          <p className="text-xs text-ink-soft dark:text-ink-dark/50 mb-1">ข้อความต้นฉบับ:</p>
          <div className="flex flex-wrap items-baseline gap-x-2.5">
            <span
              className={
                translation.sourceLanguage === "Japanese"
                  ? "font-jp text-lg sm:text-xl font-medium text-ink dark:text-ink-dark"
                  : "text-lg sm:text-xl font-medium text-ink dark:text-ink-dark"
              }
            >
              {translation.originalText}
            </span>
            {translation.sourceLanguage === "Japanese" &&
              translation.reading &&
              translation.reading !== translation.originalText && (
                <span className="font-jp text-sm sm:text-base text-ink-soft dark:text-ink-dark/60">
                  {translation.reading}
                </span>
              )}
          </div>
        </div>

        {/* Quick Action Buttons */}
        <div className="pt-2 flex flex-wrap items-center gap-2">
          <button
            onClick={onSaveText}
            className={`kotoba-btn focus-ring inline-flex items-center gap-1.5 text-xs font-medium rounded border border-ai-300 dark:border-ai-500 text-ai-700 dark:text-ai-100 px-3.5 py-2 hover:bg-ai-50 dark:hover:bg-ai-700/20 ${
              savedTextFeedback ? "kotoba-feedback-pop bg-ai-50 dark:bg-ai-700/20" : ""
            }`}
          >
            <BookmarkPlus
              size={14}
              className={savedTextFeedback ? "kotoba-icon-success-pop" : "kotoba-icon-bookmark"}
            />
            {savedTextFeedback === "created"
              ? "บันทึกข้อความแล้ว ✓"
              : savedTextFeedback === "updated-filled"
                ? "มีข้อความนี้อยู่แล้ว (อัปเดตข้อมูลที่ขาดให้แล้ว)"
                : savedTextFeedback === "updated-unchanged"
                  ? "มีข้อความนี้อยู่ในคลังแล้ว"
                  : "บันทึกข้อความ (Save Text)"}
          </button>

          <button
            onClick={onAddFlashcard}
            className={`kotoba-btn focus-ring inline-flex items-center gap-1.5 text-xs font-medium rounded border border-vermilion/40 text-vermilion px-3.5 py-2 hover:bg-vermilion/10 ${
              savedCard ? "kotoba-feedback-pop bg-vermilion/10" : ""
            }`}
          >
            <Layers
              size={14}
              className={savedCard ? "kotoba-icon-success-pop" : "kotoba-icon-layers"}
            />
            {savedCard ? "เพิ่มลง Flashcards แล้ว ✓" : "สร้าง Flashcard"}
          </button>

          <button
            onClick={onDeepAnalysis}
            disabled={loadingVocab || hasVocabResult}
            className="kotoba-btn focus-ring inline-flex items-center gap-1.5 text-xs font-medium rounded bg-ai-600 text-white px-3.5 py-2 hover:bg-ai-700 disabled:opacity-50"
          >
            {loadingVocab ? (
              <Loader2 size={14} className="animate-spin" />
            ) : hasVocabResult ? (
              <Sparkles
                key={`vocab-done-${vocabSuccessTick}`}
                size={14}
                className={vocabSuccessTick > 0 ? "kotoba-sparkle-success" : undefined}
              />
            ) : (
              <Sparkles size={14} className="kotoba-icon-sparkle" />
            )}
            {hasVocabResult
              ? "วิเคราะห์คำศัพท์เรียบร้อย"
              : "วิเคราะห์คำศัพท์และไวยากรณ์เชิงลึก"}
          </button>
        </div>

        {showDuplicateNotice && (
          <div className="kotoba-reveal flex flex-wrap items-center justify-between gap-2 text-xs rounded-md border border-amber-500/30 bg-amber-500/10 px-3 py-2 text-amber-800 dark:text-amber-200">
            <span>มีการ์ดคำนี้อยู่แล้ว</span>
            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={onConfirmAddDuplicateCard}
                className="kotoba-btn focus-ring text-xs font-medium rounded border border-amber-600/40 px-2.5 py-1 hover:bg-amber-500/15"
              >
                เพิ่มอยู่ดี
              </button>
              <button
                type="button"
                onClick={onDismissDuplicateCard}
                aria-label="ปิดการแจ้งเตือน"
                className="kotoba-btn focus-ring p-1 rounded hover:bg-amber-500/15"
              >
                <X size={13} />
              </button>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
