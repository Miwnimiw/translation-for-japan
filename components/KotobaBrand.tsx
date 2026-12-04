"use client";

import { useEffect, useRef, type CSSProperties } from "react";
import { useMotionPreferences } from "@/hooks/useMotionPreferences";

const BRAND_KANJI = "言葉";
const BRAND_NAME = "Kotoba";
const BRAND_SUBTITLE = "JP / EN → Thai learning companion";
const BRAND_INTRO_SETTLE_MS = 1_100;

// Module-level guard so route navigation never replays the initialization entrance.
let brandIntroPlayed = false;

export default function KotobaBrand() {
  const { shouldAnimate } = useMotionPreferences();
  const brandRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    const el = brandRef.current;
    if (!el) return;

    if (!shouldAnimate || brandIntroPlayed) {
      el.classList.remove("kotoba-brand-intro");
      brandIntroPlayed = true;
      return;
    }

    const settleTimer = setTimeout(() => {
      brandIntroPlayed = true;
      el.classList.remove("kotoba-brand-intro");
    }, BRAND_INTRO_SETTLE_MS);

    return () => {
      clearTimeout(settleTimer);
    };
  }, [shouldAnimate]);

  const kanjiChars = Array.from(BRAND_KANJI);

  return (
    <div
      ref={brandRef}
      className={`kotoba-brand cursor-default inline-flex flex-col select-none${
        brandIntroPlayed ? "" : " kotoba-brand-intro"
      }`}
    >
      <div className="flex items-baseline gap-2">
        <span
          className="text-rotate-in font-display text-2xl text-ai-700 dark:text-ai-300"
          aria-label={BRAND_KANJI}
        >
          {kanjiChars.map((char, index) => (
            <span
              key={`kotoba-jp-${index}-${char}`}
              aria-hidden="true"
              className="kotoba-brand-char inline-block"
              style={{ "--brand-char-index": index } as CSSProperties}
            >
              {char === " " ? "\u00A0" : char}
            </span>
          ))}
        </span>
        <span className="kotoba-brand-name font-sans text-sm text-ink-soft dark:text-ink-dark/60 tracking-wide">
          {BRAND_NAME}
        </span>
      </div>
      <p className="kotoba-brand-subtitle mt-1 text-xs text-ink-soft dark:text-ink-dark/50">
        {BRAND_SUBTITLE}
      </p>
    </div>
  );
}
