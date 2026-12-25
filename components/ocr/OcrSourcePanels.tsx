"use client";

import type { RefObject } from "react";
import { Loader2, ScanText, Upload, X } from "lucide-react";
import { formatAcceleratorForDisplay } from "@/lib/keybinds";
import type { OcrMode } from "@/hooks/useOcrFlow";

interface OcrSourcePanelsProps {
  mode: OcrMode;
  isElectron: boolean;
  captureShortcut: string;
  fileInputRef: RefObject<HTMLInputElement>;
  imagePreview: string | null;
  isDragOver: boolean;
  isOcrLoading: boolean;
  onDragOverChange: (over: boolean) => void;
  onFileSelect: (file: File) => void;
  onClearImage: () => void;
  onExtractFromImage: () => void;
}

export default function OcrSourcePanels({
  mode,
  isElectron,
  captureShortcut,
  fileInputRef,
  imagePreview,
  isDragOver,
  isOcrLoading,
  onDragOverChange,
  onFileSelect,
  onClearImage,
  onExtractFromImage,
}: OcrSourcePanelsProps) {
  if (mode === "screen") {
    return (
      <div className="border border-line dark:border-line-dark rounded-xl p-5 mb-5 bg-paper dark:bg-paper-dark">
        <h3 className="text-sm font-medium text-ink dark:text-ink-dark mb-2 flex items-center gap-2">
          <ScanText size={16} className="text-ai-600 dark:text-ai-300" />
          วิธีใช้งาน Screen Region Capture
        </h3>
        {isElectron ? (
          <ol className="text-xs text-ink-soft dark:text-ink-dark/70 space-y-2 list-decimal list-inside leading-relaxed">
            <li>เปิดแอปหรือเว็บไซต์ที่มีข้อความที่ต้องการ</li>
            <li>
              {captureShortcut ? (
                <>
                  กดคีย์ลัด{" "}
                  <kbd className="px-1.5 py-0.5 rounded bg-ink/5 dark:bg-white/5 border border-line dark:border-line-dark font-mono">
                    {formatAcceleratorForDisplay(captureShortcut)}
                  </kbd>{" "}
                  จากที่ใดก็ได้ หรือคลิกปุ่ม <strong>&quot;Capture Screen Text&quot;</strong>
                </>
              ) : (
                <>
                  คลิกปุ่ม <strong>&quot;Capture Screen Text&quot;</strong> ด้านบน
                </>
              )}
            </li>
            <li>
              หน้าจอจะมืดลง ให้<strong>คลิกเมาส์ค้างแล้วลากครอบข้อความ</strong>ที่ต้องการ (ลากใหม่ได้จนกว่าจะพอดี)
            </li>
            <li>
              กดปุ่ม <strong>✓ จับข้อความ</strong> หรือกด{" "}
              <kbd className="px-1.5 py-0.5 rounded bg-ink/5 dark:bg-white/5 border border-line dark:border-line-dark font-mono">
                Enter
              </kbd>{" "}
              เพื่อเริ่มอ่านข้อความ
            </li>
            <li>ตรวจสอบและแก้ไขข้อความในหน้าต่างผลลัพธ์ แล้วกดยืนยันเพื่อนำไปแปลภาษา</li>
          </ol>
        ) : (
          <ol className="text-xs text-ink-soft dark:text-ink-dark/70 space-y-2 list-decimal list-inside leading-relaxed">
            <li>
              คลิกปุ่ม <strong>&quot;Capture Screen Text&quot;</strong> ด้านบน
              {captureShortcut && (
                <>
                  {" "}
                  หรือกดคีย์ลัด{" "}
                  <kbd className="px-1.5 py-0.5 rounded bg-ink/5 dark:bg-white/5 border border-line dark:border-line-dark font-mono">
                    {formatAcceleratorForDisplay(captureShortcut)}
                  </kbd>
                </>
              )}
            </li>
            <li>เลือกหน้าจอ, หน้าต่างโปรแกรม หรือแท็บที่ต้องการจับภาพ</li>
            <li>
              เมื่อหน้าจอขึ้นกรอบสีดำ ให้<strong>คลิกเมาส์ค้างแล้วลากครอบข้อความ</strong>ภาษาญี่ปุ่นหรืออังกฤษ
            </li>
            <li>
              กดปุ่ม <strong>Capture Text</strong> หรือกด{" "}
              <kbd className="px-1.5 py-0.5 rounded bg-ink/5 dark:bg-white/5 border border-line dark:border-line-dark font-mono">
                Enter
              </kbd>{" "}
              เพื่ออ่านข้อความด้วย Gemini OCR
            </li>
            <li>ตรวจสอบและแก้ไขข้อความในหน้าต่างผลลัพธ์ แล้วกดยืนยันเพื่อนำไปแปลภาษา</li>
          </ol>
        )}
      </div>
    );
  }

  if (mode === "upload") {
    return (
      <div className="border border-line dark:border-line-dark rounded-xl p-5 mb-5 bg-paper dark:bg-paper-dark">
        <input
          ref={fileInputRef}
          type="file"
          accept="image/jpeg,image/jpg,image/png,image/webp"
          className="hidden"
          onChange={(e) => {
            const f = e.target.files?.[0];
            if (f) onFileSelect(f);
            e.target.value = "";
          }}
        />
        {!imagePreview ? (
          <div
            onDragOver={(e) => {
              e.preventDefault();
              onDragOverChange(true);
            }}
            onDragLeave={() => onDragOverChange(false)}
            onDrop={(e) => {
              e.preventDefault();
              onDragOverChange(false);
              const f = e.dataTransfer.files?.[0];
              if (f) onFileSelect(f);
            }}
            onClick={() => fileInputRef.current?.click()}
            data-drag-over={isDragOver ? "true" : "false"}
            className={`kotoba-dropzone cursor-pointer w-full flex flex-col items-center justify-center gap-2.5 border-2 border-dashed rounded-xl py-10 transition-colors ${
              isDragOver
                ? "border-ai-500 bg-ai-50/50 dark:bg-ai-700/20 text-ai-600"
                : "border-line dark:border-line-dark text-ink-soft dark:text-ink-dark/60 hover:border-ai-300 hover:text-ai-600"
            }`}
          >
            <Upload size={24} className="kotoba-icon-upload" />
            <div className="text-center">
              <span className="text-sm font-medium">
                คลิกเพื่อเลือกรูปภาพ หรือลากไฟล์มาวางที่นี่
              </span>
              <p className="text-xs text-ink-soft/70 dark:text-ink-dark/40 mt-1">
                รองรับไฟล์ JPG, JPEG, PNG และ WEBP (ขนาดไม่เกิน 8MB)
              </p>
            </div>
          </div>
        ) : (
          <div>
            <div className="relative inline-block">
              {/* eslint-disable-next-line @next/next/no-img-element */}
              <img
                src={imagePreview}
                alt="ตัวอย่างรูปภาพที่อัปโหลด"
                className="max-h-72 rounded-lg border border-line dark:border-line-dark object-contain"
              />
              <button
                onClick={onClearImage}
                aria-label="ลบรูปภาพ"
                className="kotoba-btn focus-ring absolute -top-2 -right-2 bg-paper dark:bg-paper-dark border border-line dark:border-line-dark rounded-full p-1 text-ink-soft hover:text-vermilion shadow"
              >
                <X size={14} className="kotoba-icon-close" />
              </button>
            </div>
            <div className="mt-4 flex items-center gap-2">
              <button
                onClick={onExtractFromImage}
                disabled={isOcrLoading}
                className="kotoba-btn focus-ring inline-flex items-center gap-1.5 bg-ai-600 hover:bg-ai-700 disabled:opacity-60 text-white text-sm font-medium rounded-lg px-4 py-2 cursor-pointer"
              >
                {isOcrLoading ? (
                  <Loader2 size={15} className="animate-spin" />
                ) : (
                  <ScanText size={15} className="kotoba-icon-scan" />
                )}
                Extract Text from Image
              </button>
              <button
                onClick={() => fileInputRef.current?.click()}
                className="kotoba-btn focus-ring text-xs text-ink-soft dark:text-ink-dark/60 hover:text-ink dark:hover:text-ink-dark px-3 py-2 rounded-lg border border-line dark:border-line-dark"
              >
                เลือกภาพใหม่
              </button>
            </div>
          </div>
        )}
      </div>
    );
  }

  return null;
}
