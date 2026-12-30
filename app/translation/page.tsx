"use client";

import { Loader2, RotateCcw } from "lucide-react";
import ResultCard from "@/components/ResultCard";
import SaveModal from "@/components/SaveModal";
import SentenceWordsPanel from "@/components/SentenceWordsPanel";
import GrammarMatchPanel from "@/components/GrammarMatchPanel";
import TranslationInputBox from "@/components/translation/TranslationInputBox";
import TranslationOutputCard from "@/components/translation/TranslationOutputCard";
import { useTranslationFlow } from "@/hooks/useTranslationFlow";
import { getCloudProviderDisplayName } from "@/lib/cloud-ai-settings";
import {
  LOCAL_AI_RETRY_GEMINI_LABEL,
  LOCAL_AI_RETRY_VOCAB_GEMINI_LABEL,
} from "@/lib/local-ai-ui";

export default function TranslationPage() {
  const flow = useTranslationFlow();

  return (
    <div className="max-w-3xl mx-auto px-5 sm:px-8 py-8 sm:py-10">
      <header className="mb-6">
        <h1 className="font-display text-2xl text-ink dark:text-ink-dark">Translation</h1>
        <p className="text-sm text-ink-soft dark:text-ink-dark/60 mt-1">
          แปลภาษาญี่ปุ่นและอังกฤษเป็นภาษาไทย พร้อมระบบวิเคราะห์คำศัพท์และไวยากรณ์
        </p>
      </header>

      <TranslationInputBox
        text={flow.text}
        onTextChange={flow.setText}
        language={flow.language}
        onSelectLanguage={flow.handleSelectLanguage}
        contextMode={flow.contextMode}
        onToggleContextMode={flow.handleToggleContextMode}
        sessionContextCount={flow.sessionContext.length}
        onClearSessionContext={flow.handleClearSessionContext}
        textareaRef={flow.textareaRef}
        onKeyDown={flow.handleTextareaKeyDown}
        loading={flow.loading}
        loadingLang={flow.loadingLang}
        hasTranslation={Boolean(flow.translation)}
        copiedInput={flow.copiedInput}
        onTranslateJapan={flow.handleTranslateJapan}
        onTranslateEnglish={flow.handleTranslateEnglish}
        onCopyInput={() => void flow.handleCopyInput()}
        onClear={flow.handleClear}
      />

      {/* Error Message */}
      {flow.error && (
        <div className="kotoba-reveal mt-4 text-sm text-vermilion bg-vermilion/10 border border-vermilion/20 rounded-lg p-4">
          <p className="font-medium">เกิดข้อผิดพลาด</p>
          <p className="mt-0.5">{flow.error}</p>
          {flow.retryGeminiParams && (
            <button
              type="button"
              disabled={flow.loading}
              onClick={() => {
                const params = flow.retryGeminiParams!;
                void flow.runTranslate(params.text, params.sourceLanguage, {
                  forceRefresh: true,
                  forceProvider: "gemini",
                  capturedParams: params,
                });
              }}
              className="kotoba-btn focus-ring mt-2.5 inline-flex items-center gap-1.5 text-xs font-medium text-ai-700 dark:text-ai-200 bg-paper dark:bg-paper-dark border border-ai-300 dark:border-ai-500 rounded px-3 py-1.5 hover:bg-ai-50 dark:hover:bg-ai-700/20 disabled:opacity-50"
            >
              <RotateCcw size={12} />
              {LOCAL_AI_RETRY_GEMINI_LABEL}
            </button>
          )}
          {flow.retryVocabWithGemini && !flow.retryGeminiParams && (
            <button
              type="button"
              disabled={flow.loadingVocab}
              onClick={() => void flow.runDeepVocabularyExplanation({ forceProvider: "gemini" })}
              className="kotoba-btn focus-ring mt-2.5 inline-flex items-center gap-1.5 text-xs font-medium text-ai-700 dark:text-ai-200 bg-paper dark:bg-paper-dark border border-ai-300 dark:border-ai-500 rounded px-3 py-1.5 hover:bg-ai-50 dark:hover:bg-ai-700/20 disabled:opacity-50"
            >
              <RotateCcw size={12} />
              {LOCAL_AI_RETRY_VOCAB_GEMINI_LABEL}
            </button>
          )}
        </div>
      )}

      {/* Loading Indicator */}
      {flow.loading && !flow.translation && (
        <div className="kotoba-reveal mt-6 rounded-lg border border-ai-200/70 dark:border-ai-700/60 bg-ai-50/40 dark:bg-ai-700/10 p-4 space-y-2.5">
          <div className="flex items-center gap-2 text-sm text-ink-soft dark:text-ink-dark/70">
            <Loader2 size={16} className="animate-spin text-ai-600 dark:text-ai-300" />
            {flow.loadingProvider === "local"
              ? "กำลังแปลข้อความด้วย AI ในเครื่อง..."
              : flow.loadingProvider === "cloud" && flow.loadingCloudPreset
                ? `กำลังแปลข้อความด้วย ${getCloudProviderDisplayName(flow.loadingCloudPreset)}...`
                : "กำลังแปลข้อความด้วย Gemini..."}
          </div>
          <div className="h-1 w-full rounded-full bg-ai-200/60 dark:bg-ai-700/40 overflow-hidden">
            <div className="kotoba-progress-indeterminate h-full w-1/2 rounded-full bg-ai-600 dark:bg-ai-300" />
          </div>
        </div>
      )}

      {/* Phase 1: Translation Output Display */}
      {flow.translation && (
        <>
          <TranslationOutputCard
            translation={flow.translation}
            translationSource={flow.translationSource}
            localAiModel={flow.localAiModel}
            cloudAiInfo={flow.cloudAiInfo}
            dictView={flow.dictView}
            loading={flow.loading}
            loadingVocab={flow.loadingVocab}
            hasVocabResult={Boolean(flow.vocabResult)}
            vocabSuccessTick={flow.vocabSuccessTick}
            copiedOutput={flow.copiedOutput}
            savedTextFeedback={flow.savedTextFeedback}
            savedCard={flow.savedCard}
            showDuplicateNotice={flow.pendingDupCard?.target === "translation"}
            onRetranslate={flow.handleRetranslate}
            onCopyOutput={() => void flow.handleCopyOutput()}
            onSaveText={flow.handleSaveText}
            onAddFlashcard={flow.handleAddFlashcardFromTranslation}
            onDeepAnalysis={() => void flow.runDeepVocabularyExplanation()}
            onConfirmAddDuplicateCard={flow.handleConfirmAddDuplicateCard}
            onDismissDuplicateCard={() => flow.setPendingDupCard(null)}
          />
          <SentenceWordsPanel
            text={flow.translation.originalText}
            sourceLanguage={flow.translation.sourceLanguage}
            isSingleWordDictionaryHit={flow.translationSource === "dictionary"}
          />
          <GrammarMatchPanel
            text={flow.translation.originalText}
            sourceLanguage={flow.translation.sourceLanguage}
          />
        </>
      )}

      {/* Deep Vocabulary & Grammar Result (When requested) */}
      {flow.vocabResult && (
        <div className="mt-6">
          <div className="mb-2 flex items-center justify-between">
            <h2 className="text-xs uppercase tracking-wide text-ink-soft dark:text-ink-dark/50">
              การวิเคราะห์คำศัพท์และไวยากรณ์ (Detailed Breakdown)
            </h2>
          </div>
          <ResultCard
            result={flow.vocabResult}
            onSaveVocabulary={flow.handleSaveVocabResult}
            onAddFlashcard={flow.handleAddFlashcardFromVocabResult}
            savedVocabulary={flow.savedVocab}
            savedFlashcard={flow.savedCard}
            flashcardDuplicateNotice={flow.pendingDupCard?.target === "vocab"}
            onAddFlashcardAnyway={flow.handleConfirmAddDuplicateCard}
            onDismissFlashcardDuplicate={() => flow.setPendingDupCard(null)}
          />
        </div>
      )}

      {flow.showSaveModal && flow.translation && (
        <SaveModal
          word={flow.translation.originalText}
          onSaveText={flow.handleSaveText}
          onAddFlashcard={flow.handleAddFlashcardFromTranslation}
          onReject={() => flow.setShowSaveModal(false)}
        />
      )}
    </div>
  );
}
