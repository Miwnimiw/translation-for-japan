"use client";

import { Loader2, RotateCcw, X } from "lucide-react";
import ScreenRegionSelector from "@/components/ScreenRegionSelector";
import OcrResultModal from "@/components/OcrResultModal";
import SentenceWordsPanel from "@/components/SentenceWordsPanel";
import GrammarMatchPanel from "@/components/GrammarMatchPanel";
import OcrCaptureBanner from "@/components/ocr/OcrCaptureBanner";
import OcrSourcePanels from "@/components/ocr/OcrSourcePanels";
import OcrExtractedTextBox from "@/components/ocr/OcrExtractedTextBox";
import OcrTranslationResultCard from "@/components/ocr/OcrTranslationResultCard";
import { useOcrFlow } from "@/hooks/useOcrFlow";
import { LOCAL_AI_RETRY_GEMINI_LABEL } from "@/lib/local-ai-ui";

export default function OcrPage() {
  const flow = useOcrFlow();

  return (
    <div className="max-w-3xl mx-auto px-5 sm:px-8 py-8 sm:py-10">
      <header className="mb-6">
        <h1 className="font-display text-2xl text-ink dark:text-ink-dark">Text Extractor / OCR</h1>
        <p className="text-sm text-ink-soft dark:text-ink-dark/60 mt-1">
          จับข้อความจากพื้นที่บนหน้าจอ (Screen Region Capture) หรืออัปโหลดรูปภาพ ก่อนส่งไปแปลภาษา
        </p>
      </header>

      <OcrCaptureBanner
        mode={flow.mode}
        onModeChange={flow.setMode}
        isElectron={flow.isElectron}
        captureShortcut={flow.captureShortcut}
        isCapturingScreen={flow.isCapturingScreen}
        isOcrLoading={flow.isOcrLoading}
        onStartCapture={() => void flow.startScreenCapture()}
      />

      <OcrSourcePanels
        mode={flow.mode}
        isElectron={flow.isElectron}
        captureShortcut={flow.captureShortcut}
        fileInputRef={flow.fileInputRef}
        imagePreview={flow.imagePreview}
        isDragOver={flow.isDragOver}
        isOcrLoading={flow.isOcrLoading}
        onDragOverChange={flow.setIsDragOver}
        onFileSelect={flow.handleFileSelect}
        onClearImage={flow.clearUploadedImage}
        onExtractFromImage={() => void flow.handleExtractFromUploadedImage()}
      />

      {/* Loading Animation during OCR */}
      {flow.isOcrLoading && (
        <div className="kotoba-reveal mb-5 p-4 rounded-xl border border-ai-200 dark:border-ai-700 bg-ai-50/80 dark:bg-ai-700/20 space-y-2.5 text-ai-700 dark:text-ai-200 text-sm">
          <div className="flex items-center justify-between gap-3">
            <div className="flex items-center gap-3">
              <Loader2 size={18} className="animate-spin text-ai-600 dark:text-ai-300" />
              <span>กำลังอ่านข้อความจากพื้นที่ที่เลือก...</span>
            </div>
            <button
              type="button"
              onClick={() => flow.cancelActiveOcrRequest(true)}
              className="kotoba-btn focus-ring text-xs font-medium px-2.5 py-1 rounded border border-ai-300 dark:border-ai-600 hover:bg-ai-100 dark:hover:bg-ai-700/40"
            >
              ยกเลิก
            </button>
          </div>
          <div className="h-1 w-full rounded-full bg-ai-200/70 dark:bg-ai-700/50 overflow-hidden">
            <div className="kotoba-progress-indeterminate h-full w-1/2 rounded-full bg-ai-600 dark:bg-ai-300" />
          </div>
        </div>
      )}

      {/* Error Banner */}
      {flow.ocrError && (
        <div className="kotoba-reveal mb-5 p-4 rounded-xl border border-vermilion/30 bg-vermilion/10 text-vermilion text-sm flex items-start justify-between gap-3">
          <div>
            <p className="font-medium">เกิดข้อผิดพลาดในการอ่านข้อความ</p>
            <p className="text-xs mt-0.5">{flow.ocrError}</p>
          </div>
          <button
            onClick={() => flow.setOcrError(null)}
            className="kotoba-btn focus-ring p-1 rounded hover:opacity-80"
          >
            <X size={15} className="kotoba-icon-close" />
          </button>
        </div>
      )}

      <OcrExtractedTextBox
        text={flow.text}
        onTextChange={flow.setText}
        isElectron={flow.isElectron}
        lastElectronJobMeta={flow.lastElectronJobMeta}
        cleanupState={flow.ocrCleanup}
        isOcrLoading={flow.isOcrLoading}
        isProofreading={flow.isProofreading}
        proofreadError={flow.aiProofreadError}
        proofreadNote={flow.aiProofreadNote}
        translating={flow.translating}
        hasTranslationData={Boolean(flow.translationData)}
        copied={flow.copied}
        onRereadWithGemini={flow.handleRereadWithGemini}
        onRestoreRawText={flow.handleRestoreRawOcrText}
        onReapplyCleanup={flow.handleReapplyOcrCleanup}
        onAiProofread={() => void flow.handleAiProofreadOcrText()}
        onTranslateJapan={() => void flow.runDirectTranslate("Japanese")}
        onTranslateEnglish={() => void flow.runDirectTranslate("English")}
        onCopy={() => void flow.handleCopy()}
        onClear={flow.handleClearText}
      />

      {/* Translation Error Banner */}
      {flow.translateError && (
        <div className="kotoba-reveal mt-4 p-4 rounded-xl border border-vermilion/30 bg-vermilion/10 text-vermilion text-sm">
          <p>{flow.translateError}</p>
          {flow.retryGeminiParams && (
            <button
              type="button"
              disabled={flow.translating}
              onClick={() => {
                const params = flow.retryGeminiParams!;
                void flow.runDirectTranslate(params.sourceLanguage, {
                  forceRefresh: true,
                  forceProvider: "gemini",
                  capturedParams: params,
                });
              }}
              className="kotoba-btn focus-ring mt-2.5 inline-flex items-center gap-1.5 text-xs font-medium text-ai-700 dark:text-ai-200 bg-paper dark:bg-paper-dark border border-ai-300 dark:border-ai-500 rounded-lg px-3 py-1.5 hover:bg-ai-50 dark:hover:bg-ai-700/20 disabled:opacity-50"
            >
              <RotateCcw size={12} />
              {LOCAL_AI_RETRY_GEMINI_LABEL}
            </button>
          )}
        </div>
      )}

      {/* Translation Result Card (if user translates here) */}
      {flow.translationData && (
        <>
          <OcrTranslationResultCard
            translationData={flow.translationData}
            translationSource={flow.translationSource}
            localAiModel={flow.localAiModel}
            cloudAiInfo={flow.cloudAiInfo}
            dictView={flow.dictView}
            translating={flow.translating}
            copiedTranslation={flow.copiedTranslation}
            savedTextFeedback={flow.savedTextFeedback}
            savedCard={flow.savedCard}
            showDuplicateNotice={Boolean(flow.pendingDupCard)}
            onRetranslate={flow.handleRetranslateDirect}
            onCopyTranslation={(val) => void flow.handleCopyTranslation(val)}
            onSaveText={flow.handleSaveText}
            onAddFlashcard={flow.handleAddFlashcard}
            onConfirmAddDuplicateCard={flow.handleConfirmAddDuplicateCard}
            onDismissDuplicateCard={() => flow.setPendingDupCard(null)}
          />
          <SentenceWordsPanel
            text={flow.translationData.originalText}
            sourceLanguage={flow.translationData.sourceLanguage}
            isSingleWordDictionaryHit={flow.translationSource === "dictionary"}
          />
          <GrammarMatchPanel
            text={flow.translationData.originalText}
            sourceLanguage={flow.translationData.sourceLanguage}
          />
        </>
      )}

      {/* Screen Region Selection Overlay */}
      {flow.screenCanvas && (
        <ScreenRegionSelector
          sourceCanvas={flow.screenCanvas}
          onConfirm={(canvas) => void flow.handleRegionSelected(canvas)}
          onCancel={flow.clearScreenCanvas}
        />
      )}

      {/* OCR Result Modal Popup */}
      {flow.modalText !== null && (
        <OcrResultModal
          initialText={flow.modalText}
          engineMeta={flow.isElectron ? flow.lastElectronJobMeta : null}
          cleanupState={flow.ocrCleanup}
          isRereading={flow.isElectron && flow.isOcrLoading}
          rereadError={flow.isElectron ? flow.ocrError : null}
          isProofreading={flow.isProofreading}
          proofreadError={flow.aiProofreadError}
          proofreadNote={flow.aiProofreadNote}
          onRereadWithGemini={flow.isElectron ? flow.handleRereadWithGemini : undefined}
          onRestoreRawText={flow.handleRestoreRawOcrText}
          onReapplyCleanup={flow.handleReapplyOcrCleanup}
          onAiProofread={(val) => void flow.handleAiProofreadOcrText(val)}
          onConfirm={flow.handleModalConfirm}
          onCaptureAgain={flow.handleModalCaptureAgain}
          onCancel={flow.handleModalCancel}
        />
      )}
    </div>
  );
}
