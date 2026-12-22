"use client";

import { useEffect, useRef } from "react";
import { createPortal } from "react-dom";
import { Cpu, HardDrive, Info, Monitor, ShieldCheck, X } from "lucide-react";
import {
  LOCAL_AI_HARDWARE_TIERS,
  formatSystemHardwareSummary,
  type SystemHardwareInfo,
} from "@/lib/local-ai-ui";

interface LocalAiHardwareModalProps {
  open: boolean;
  mode: "confirm" | "info";
  hardwareInfo: SystemHardwareInfo | null;
  onClose: () => void;
  onConfirmEnable?: () => void;
}

export default function LocalAiHardwareModal({
  open,
  mode,
  hardwareInfo,
  onClose,
  onConfirmEnable,
}: LocalAiHardwareModalProps) {
  const primaryButtonRef = useRef<HTMLButtonElement | null>(null);
  const closeButtonRef = useRef<HTMLButtonElement | null>(null);
  const previousFocusRef = useRef<HTMLElement | null>(null);

  useEffect(() => {
    if (!open || typeof window === "undefined") return;

    previousFocusRef.current =
      document.activeElement instanceof HTMLElement ? document.activeElement : null;

    const focusTimer = window.setTimeout(() => {
      if (mode === "confirm" && primaryButtonRef.current) {
        primaryButtonRef.current.focus();
      } else {
        closeButtonRef.current?.focus();
      }
    }, 0);

    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        onClose();
      }
    };
    window.addEventListener("keydown", handleKeyDown);

    return () => {
      window.clearTimeout(focusTimer);
      window.removeEventListener("keydown", handleKeyDown);
      if (previousFocusRef.current && previousFocusRef.current.isConnected) {
        previousFocusRef.current.focus();
      }
      previousFocusRef.current = null;
    };
  }, [open, mode, onClose]);

  if (!open || typeof document === "undefined") return null;

  const detectedSummary = formatSystemHardwareSummary(hardwareInfo);

  return createPortal(
    <div
      className="kotoba-modal-backdrop fixed inset-0 z-[70] flex items-end sm:items-center justify-center bg-ink/40 dark:bg-black/60 px-3 pb-3 sm:p-4"
      role="dialog"
      aria-modal="true"
      aria-labelledby="local-ai-hardware-modal-title"
      aria-describedby="local-ai-hardware-modal-desc"
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div className="kotoba-modal-panel w-full max-w-2xl bg-paper dark:bg-paper-dark border border-line dark:border-line-dark rounded-xl shadow-2xl flex flex-col max-h-[85vh]">
        {/* Header */}
        <div className="flex items-start justify-between gap-3 px-5 py-4 border-b border-line dark:border-line-dark">
          <div className="min-w-0">
            <p className="text-[11px] uppercase tracking-wide text-ink-soft dark:text-ink-dark/50 flex items-center gap-1.5">
              <Cpu size={12} /> Local AI Zero-Token Mode · Hardware Advisory
            </p>
            <h3
              id="local-ai-hardware-modal-title"
              className="mt-0.5 font-display text-lg text-ink dark:text-ink-dark"
            >
              สเปกคอมพิวเตอร์ที่แนะนำสำหรับ Local AI (Ollama / LM Studio)
            </h3>
          </div>
          <button
            ref={closeButtonRef}
            type="button"
            onClick={onClose}
            aria-label="ปิดหน้าต่างแนะนำสเปกคอมพิวเตอร์"
            className="kotoba-btn focus-ring p-1.5 rounded text-ink-soft dark:text-ink-dark/60 hover:text-ink dark:hover:text-ink-dark shrink-0"
          >
            <X size={16} />
          </button>
        </div>

        {/* Scrollable Content */}
        <div className="overflow-y-auto px-5 py-4 space-y-4">
          <p
            id="local-ai-hardware-modal-desc"
            className="text-xs sm:text-sm text-ink-soft dark:text-ink-dark/75 leading-relaxed"
          >
            โหมด <strong className="text-ink dark:text-ink-dark">Local AI Zero-Token</strong>{" "}
            จะประมวลผลการแปลประโยคบนคอมพิวเตอร์ของคุณเองผ่านโปรแกรมภายนอก (Ollama หรือ LM Studio บน{" "}
            <code className="font-mono text-[11px]">127.0.0.1</code>) โดยไม่ส่งข้อความไปยัง Gemini API
            สเปกด้านล่างเผื่อทรัพยากรสำหรับการใช้งานร่วมกับโปรแกรมอื่นพร้อมกัน เช่น Google Chrome หลายแท็บ
            เกม และเครื่องมือพัฒนาซอฟต์แวร์
          </p>

          {/* Optional read-only Electron host hardware summary */}
          {detectedSummary && (
            <div className="inline-flex items-center gap-2 rounded-lg border border-ai-300/70 dark:border-ai-600/60 bg-ai-50/70 dark:bg-ai-700/20 px-3 py-1.5 text-xs font-medium text-ai-800 dark:text-ai-200">
              <Monitor size={14} className="shrink-0" />
              <span>{detectedSummary}</span>
            </div>
          )}

          {/* 3 Advisory Tiers */}
          <div className="space-y-2.5">
            {LOCAL_AI_HARDWARE_TIERS.map((tier) => {
              const isRecommended = tier.id === "recommended";
              return (
                <div
                  key={tier.id}
                  className={`rounded-lg border p-3.5 ${
                    isRecommended
                      ? "border-ai-400 dark:border-ai-500 bg-ai-50/50 dark:bg-ai-700/15"
                      : "border-line dark:border-line-dark bg-surface/60 dark:bg-surface-dark/50"
                  }`}
                >
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <p className="text-sm font-medium text-ink dark:text-ink-dark">
                      {tier.title}
                    </p>
                    <span
                      className={`text-[11px] px-2 py-0.5 rounded-full border font-medium ${
                        isRecommended
                          ? "bg-ai-600 text-white border-ai-600"
                          : "border-line dark:border-line-dark text-ink-soft dark:text-ink-dark/70"
                      }`}
                    >
                      {tier.badge}
                    </span>
                  </div>

                  <div className="mt-2.5 grid grid-cols-2 sm:grid-cols-4 gap-2 text-xs">
                    <div className="rounded bg-paper dark:bg-paper-dark/80 border border-line/70 dark:border-line-dark px-2.5 py-1.5">
                      <p className="text-[10px] uppercase text-ink-soft dark:text-ink-dark/50">CPU</p>
                      <p className="font-medium text-ink dark:text-ink-dark mt-0.5">{tier.cpu}</p>
                    </div>
                    <div className="rounded bg-paper dark:bg-paper-dark/80 border border-line/70 dark:border-line-dark px-2.5 py-1.5">
                      <p className="text-[10px] uppercase text-ink-soft dark:text-ink-dark/50">RAM</p>
                      <p className="font-medium text-ink dark:text-ink-dark mt-0.5">{tier.ram}</p>
                    </div>
                    <div className="rounded bg-paper dark:bg-paper-dark/80 border border-line/70 dark:border-line-dark px-2.5 py-1.5">
                      <p className="text-[10px] uppercase text-ink-soft dark:text-ink-dark/50">
                        GPU VRAM
                      </p>
                      <p className="font-medium text-ink dark:text-ink-dark mt-0.5">
                        {tier.gpuVram}
                      </p>
                    </div>
                    <div className="rounded bg-paper dark:bg-paper-dark/80 border border-line/70 dark:border-line-dark px-2.5 py-1.5">
                      <p className="text-[10px] uppercase text-ink-soft dark:text-ink-dark/50 flex items-center gap-1">
                        <HardDrive size={10} /> Storage
                      </p>
                      <p className="font-medium text-ink dark:text-ink-dark mt-0.5">
                        {tier.storage}
                      </p>
                    </div>
                  </div>

                  <p className="mt-2 text-[11px] text-ink dark:text-ink-dark/85">
                    <span className="font-medium">โมเดลที่แนะนำ:</span> {tier.models}
                  </p>
                  <p className="mt-0.5 text-[11px] text-ink-soft dark:text-ink-dark/60">
                    {tier.workloadNote}
                  </p>
                </div>
              );
            })}
          </div>

          {/* Workload & Quantization Caveat */}
          <div className="rounded-lg border border-line dark:border-line-dark bg-surface/60 dark:bg-surface-dark/50 px-3.5 py-2.5 text-xs text-ink-soft dark:text-ink-dark/70 flex items-start gap-2">
            <Info size={14} className="shrink-0 mt-0.5 text-ai-600 dark:text-ai-300" />
            <p className="leading-relaxed">
              การใช้ทรัพยากรจริงขึ้นอยู่กับระดับการบีบอัดโมเดล (Quantization เช่น Q4/Q5/Q8),
              ความยาวบริบท (Context Length) และภาระของโปรแกรมอื่นที่เปิดทำงานพร้อมกัน
              สามารถเปิด/ปิดโหมดนี้ได้ตลอดเวลาในหน้าตั้งค่า
            </p>
          </div>

          {/* No-GPU Reassurance for Cache v2 & Local Dictionary */}
          <div className="rounded-lg border border-emerald-500/30 bg-emerald-500/10 px-3.5 py-2.5 text-xs text-ink dark:text-ink-dark flex items-start gap-2">
            <ShieldCheck size={14} className="shrink-0 mt-0.5 text-emerald-600 dark:text-emerald-400" />
            <p className="leading-relaxed">
              <strong>หมายเหตุ:</strong> ระบบ{" "}
              <strong>พจนานุกรมในเครื่อง (Local Dictionary)</strong> และ{" "}
              <strong>แคชคำแปลในเครื่อง (Cache v2)</strong> ไม่ต้องใช้การ์ดจอ (GPU)
              และทำงานได้ลื่นไหลบนคอมพิวเตอร์หรือโน้ตบุ๊กทุกรุ่นแม้ปิดโหมด Local AI
            </p>
          </div>
        </div>

        {/* Footer Actions */}
        <div className="flex flex-wrap items-center justify-end gap-2 px-5 py-3.5 border-t border-line dark:border-line-dark bg-surface/40 dark:bg-surface-dark/40 rounded-b-xl">
          {mode === "confirm" ? (
            <>
              <button
                type="button"
                onClick={onClose}
                className="kotoba-btn focus-ring text-xs font-medium text-ink-soft dark:text-ink-dark/70 border border-line dark:border-line-dark rounded px-3.5 py-2 hover:bg-surface dark:hover:bg-surface-dark"
              >
                ยกเลิก (ใช้ Gemini ต่อไป)
              </button>
              <button
                ref={primaryButtonRef}
                type="button"
                onClick={() => {
                  onConfirmEnable?.();
                }}
                className="kotoba-btn focus-ring text-xs font-medium bg-ai-600 hover:bg-ai-700 text-white rounded px-4 py-2"
              >
                เข้าใจแล้ว — เปิดใช้งาน Local AI Mode
              </button>
            </>
          ) : (
            <button
              ref={primaryButtonRef}
              type="button"
              onClick={onClose}
              className="kotoba-btn focus-ring text-xs font-medium bg-ai-600 hover:bg-ai-700 text-white rounded px-4 py-2"
            >
              ปิด
            </button>
          )}
        </div>
      </div>
    </div>,
    document.body
  );
}
