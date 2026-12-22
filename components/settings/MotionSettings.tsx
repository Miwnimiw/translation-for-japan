"use client";

import { useMotionPreferences } from "@/hooks/useMotionPreferences";

export default function MotionSettings() {
  const { preferences, osPrefersReducedMotion, setAnimationsEnabled } = useMotionPreferences();

  return (
    <div className="border border-line dark:border-line-dark rounded-lg p-4 flex items-center justify-between gap-3">
      <div>
        <p className="text-sm font-medium text-ink dark:text-ink-dark">Enable Animations</p>
        <p className="text-[11px] text-ink-soft dark:text-ink-dark/50 mt-0.5">
          {preferences.animationsEnabled
            ? osPrefersReducedMotion
              ? "เปิดใช้งานแอนิเมชันใน Kotoba แล้ว (แม้ Windows ปิด Animation effects)"
              : "เปิดใช้งานแอนิเมชันและ micro-interactions ทั่วทั้งโปรแกรม"
            : "ปิดแอนิเมชันทั้งหมดแล้ว — แสดงผลทันทีโดยไม่มีการเคลื่อนไหว"}
        </p>
      </div>
      <button
        type="button"
        role="switch"
        aria-checked={preferences.animationsEnabled}
        aria-label="Enable Animations"
        onClick={() => setAnimationsEnabled(!preferences.animationsEnabled)}
        className={`kotoba-switch focus-ring relative inline-flex h-5 w-9 shrink-0 items-center rounded-full border ${
          preferences.animationsEnabled
            ? "bg-ai-600 border-ai-600"
            : "bg-slate-300 border-slate-400/80 dark:bg-slate-600/80 dark:border-slate-500"
        }`}
      >
        <span
          className={`kotoba-switch-thumb inline-block h-3.5 w-3.5 rounded-full bg-white shadow-sm ring-1 ring-black/10 ${
            preferences.animationsEnabled ? "translate-x-[17px]" : "translate-x-[2px]"
          }`}
        />
      </button>
    </div>
  );
}
