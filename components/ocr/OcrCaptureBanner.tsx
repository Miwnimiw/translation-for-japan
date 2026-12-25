"use client";

import { Camera, FileText, Loader2, Monitor, Upload } from "lucide-react";
import { formatAcceleratorForDisplay } from "@/lib/keybinds";
import type { OcrMode } from "@/hooks/useOcrFlow";

interface OcrCaptureBannerProps {
  mode: OcrMode;
  onModeChange: (mode: OcrMode) => void;
  isElectron: boolean;
  captureShortcut: string;
  isCapturingScreen: boolean;
  isOcrLoading: boolean;
  onStartCapture: () => void;
}

export default function OcrCaptureBanner({
  mode,
  onModeChange,
  isElectron,
  captureShortcut,
  isCapturingScreen,
  isOcrLoading,
  onStartCapture,
}: OcrCaptureBannerProps) {
  return (
    <>
      {/* Prominent Screen Capture Action Banner */}
      <div className="mb-6 p-5 rounded-xl border-2 border-ai-300 dark:border-ai-500 bg-gradient-to-r from-ai-50 via-paper to-sky-50 dark:from-ai-700/20 dark:via-paper-dark dark:to-sky-950/20 shadow-sm flex flex-col sm:flex-row items-start sm:items-center justify-between gap-4">
        <div>
          <div className="flex items-center gap-2">
            <span className="inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-full text-xs font-semibold bg-ai-600 text-white">
              <Camera size={12} /> PowerToys Style
            </span>
            <span className="text-xs text-ink-soft dark:text-ink-dark/60">
              ลากครอบข้อความจากพื้นที่ใดก็ได้บนหน้าจอ
            </span>
          </div>
          <h2 className="text-lg font-display font-medium text-ink dark:text-ink-dark mt-1">
            Capture Screen Text
          </h2>
          <p className="text-xs text-ink-soft dark:text-ink-dark/50 mt-0.5">
            {captureShortcut ? (
              isElectron ? (
                `กดปุ่มนี้หรือกด ${formatAcceleratorForDisplay(captureShortcut, true)} จากแอปใดก็ได้ เพื่อเปิด Overlay จับข้อความ (เปลี่ยนคีย์ลัดได้ใน Settings)`
              ) : (
                <>
                  กดปุ่มนี้หรือกดคีย์ลัด{" "}
                  <kbd className="px-1.5 py-0.5 rounded bg-paper dark:bg-paper-dark border border-line dark:border-line-dark font-mono text-[11px] text-ink dark:text-ink-dark">
                    {formatAcceleratorForDisplay(captureShortcut)}
                  </kbd>{" "}
                  เพื่อเริ่มจับภาพพื้นที่หน้าจอ
                </>
              )
            ) : (
              "กดปุ่มนี้เพื่อเริ่มจับภาพข้อความ (คีย์ลัดถูกปิดไว้ — ตั้งค่าได้ใน Settings → Desktop App)"
            )}
          </p>
        </div>

        <button
          onClick={onStartCapture}
          disabled={isCapturingScreen || isOcrLoading}
          className="kotoba-btn focus-ring whitespace-nowrap inline-flex items-center gap-2 bg-ai-600 hover:bg-ai-700 disabled:opacity-50 text-white text-sm font-medium rounded-lg px-5 py-3 shadow cursor-pointer disabled:cursor-not-allowed"
        >
          {isCapturingScreen ? (
            <Loader2 size={16} className="animate-spin" />
          ) : (
            <Camera size={16} className="kotoba-icon-camera" />
          )}
          <span>Capture Screen Text</span>
          {captureShortcut && (
            <span className="hidden sm:inline-block text-[11px] opacity-75 bg-white/20 px-1.5 py-0.5 rounded ml-0.5 font-mono">
              {formatAcceleratorForDisplay(captureShortcut, true)}
            </span>
          )}
        </button>
      </div>

      {/* Mode Navigation Tabs */}
      <div className="flex gap-2 mb-5">
        <button
          onClick={() => onModeChange("screen")}
          className={`kotoba-btn focus-ring inline-flex items-center gap-1.5 text-xs sm:text-sm font-medium rounded-full px-4 py-1.5 border ${
            mode === "screen"
              ? "bg-ai-600 border-ai-600 text-white"
              : "border-line dark:border-line-dark text-ink-soft dark:text-ink-dark/60 hover:border-ai-300"
          }`}
        >
          <Monitor size={14} className="kotoba-icon-lift" /> Screen Region Capture
        </button>
        <button
          onClick={() => onModeChange("upload")}
          className={`kotoba-btn focus-ring inline-flex items-center gap-1.5 text-xs sm:text-sm font-medium rounded-full px-4 py-1.5 border ${
            mode === "upload"
              ? "bg-ai-600 border-ai-600 text-white"
              : "border-line dark:border-line-dark text-ink-soft dark:text-ink-dark/60 hover:border-ai-300"
          }`}
        >
          <Upload size={14} className="kotoba-icon-upload" /> Upload Image (JPG/PNG)
        </button>
        <button
          onClick={() => onModeChange("extractor")}
          className={`kotoba-btn focus-ring inline-flex items-center gap-1.5 text-xs sm:text-sm font-medium rounded-full px-4 py-1.5 border ${
            mode === "extractor"
              ? "bg-ai-600 border-ai-600 text-white"
              : "border-line dark:border-line-dark text-ink-soft dark:text-ink-dark/60 hover:border-ai-300"
          }`}
        >
          <FileText size={14} className="kotoba-icon-lift" /> Manual Text Extractor
        </button>
      </div>
    </>
  );
}
