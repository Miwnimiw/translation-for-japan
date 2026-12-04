"use client";

import { useEffect, useRef, useState } from "react";
import { Image as ImageIcon, Palette, RotateCcw, AlertTriangle } from "lucide-react";
import { usePersonalization } from "@/hooks/usePersonalization";
import BackgroundSettings from "./BackgroundSettings";
import ColorSettings from "./ColorSettings";

type PersonalizationTab = "background" | "colors";

export default function PersonalizationPanel() {
  const { resetPersonalization } = usePersonalization();
  const [activeTab, setActiveTab] = useState<PersonalizationTab>("background");
  const [confirmReset, setConfirmReset] = useState(false);
  const [resetDone, setResetDone] = useState(false);
  const [resetting, setResetting] = useState(false);
  const resetTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const mountedRef = useRef(true);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      if (resetTimerRef.current) {
        clearTimeout(resetTimerRef.current);
        resetTimerRef.current = null;
      }
    };
  }, []);

  async function handleConfirmReset() {
    setResetting(true);
    await resetPersonalization();
    if (!mountedRef.current) return;
    setResetting(false);
    setConfirmReset(false);
    setResetDone(true);
    if (resetTimerRef.current) clearTimeout(resetTimerRef.current);
    resetTimerRef.current = setTimeout(() => {
      if (mountedRef.current) setResetDone(false);
      resetTimerRef.current = null;
    }, 2500);
  }

  return (
    <div className="border border-line dark:border-line-dark rounded-lg overflow-hidden">
      {/* Category Tabs: Background | Colors */}
      <div
        role="tablist"
        aria-label="Personalization categories"
        className="grid grid-cols-2 border-b border-line dark:border-line-dark bg-ink/[0.02] dark:bg-white/[0.02]"
      >
        <button
          type="button"
          role="tab"
          aria-selected={activeTab === "background"}
          onClick={() => setActiveTab("background")}
          className={`kotoba-btn focus-ring inline-flex items-center justify-center gap-1.5 text-xs font-medium py-2.5 border-b-2 ${
            activeTab === "background"
              ? "border-ai-600 text-ai-700 dark:text-ai-100 bg-ai-50/60 dark:bg-ai-700/20"
              : "border-transparent text-ink-soft dark:text-ink-dark/60 hover:text-ink dark:hover:text-ink-dark"
          }`}
        >
          <ImageIcon size={14} className="kotoba-icon-lift" /> Background
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={activeTab === "colors"}
          onClick={() => setActiveTab("colors")}
          className={`kotoba-btn focus-ring inline-flex items-center justify-center gap-1.5 text-xs font-medium py-2.5 border-b-2 ${
            activeTab === "colors"
              ? "border-ai-600 text-ai-700 dark:text-ai-100 bg-ai-50/60 dark:bg-ai-700/20"
              : "border-transparent text-ink-soft dark:text-ink-dark/60 hover:text-ink dark:hover:text-ink-dark"
          }`}
        >
          <Palette size={14} className="kotoba-icon-lift" /> Colors
        </button>
      </div>

      {/* Active Category Body */}
      <div className="p-4">
        {activeTab === "background" ? <BackgroundSettings /> : <ColorSettings />}
      </div>

      {/* Reset Personalization Footer (with confirmation; never touches user data or API key) */}
      <div className="px-4 py-3 border-t border-line dark:border-line-dark bg-ink/[0.015] dark:bg-white/[0.015]">
        {!confirmReset ? (
          <div className="flex items-center justify-between gap-2">
            <span className="text-[11px] text-ink-soft dark:text-ink-dark/50">
              {resetDone
                ? "รีเซ็ตการตั้งค่าธีมและพื้นหลังเรียบร้อยแล้ว"
                : "รีเซ็ตเฉพาะพื้นหลัง สี และความโปร่งแสง (ไม่ลบคำศัพท์หรือ API Key)"}
            </span>
            <button
              type="button"
              onClick={() => {
                setResetDone(false);
                setConfirmReset(true);
              }}
              className="kotoba-btn focus-ring shrink-0 inline-flex items-center gap-1 text-xs text-ink-soft dark:text-ink-dark/70 hover:text-vermilion border border-line dark:border-line-dark hover:border-vermilion/40 rounded px-2.5 py-1"
            >
              <RotateCcw size={12} className="kotoba-icon-reset" /> Reset Personalization
            </button>
          </div>
        ) : (
          <div className="kotoba-reveal flex items-center gap-2 rounded bg-vermilion/10 px-3 py-2">
            <AlertTriangle size={14} className="text-vermilion shrink-0" />
            <span className="text-xs text-ink dark:text-ink-dark flex-1">
              ยืนยันรีเซ็ตพื้นหลังและสีทั้งหมด? (คำศัพท์, Flashcards และ API Key จะยังอยู่ครบ)
            </span>
            <button
              type="button"
              disabled={resetting}
              onClick={() => void handleConfirmReset()}
              className="kotoba-btn focus-ring text-xs font-medium bg-vermilion text-white rounded px-2.5 py-1 hover:opacity-90 disabled:opacity-50"
            >
              Confirm
            </button>
            <button
              type="button"
              disabled={resetting}
              onClick={() => setConfirmReset(false)}
              className="kotoba-btn focus-ring text-xs text-ink-soft dark:text-ink-dark/60 rounded px-2 py-1"
            >
              Cancel
            </button>
          </div>
        )}
      </div>
    </div>
  );
}
