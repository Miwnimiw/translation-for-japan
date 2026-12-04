"use client";

import { FlashcardEntry } from "@/lib/types";
import { useMotionPreferences } from "@/hooks/useMotionPreferences";

interface FlashcardViewProps {
  card: FlashcardEntry;
  flipped: boolean;
  showFurigana: boolean;
  onFlip: () => void;
}

export default function FlashcardView({ card, flipped, showFurigana, onFlip }: FlashcardViewProps) {
  const { shouldUse3DFlip, shouldAnimate } = useMotionPreferences();
  const isJP = card.language === "Japanese";

  const frontContent = (
    <div className="p-8 text-center w-full">
      {isJP && (
        <p
          className={`font-jp text-sm text-ink-soft dark:text-ink-dark/50 mb-2 transition-opacity ${
            showFurigana ? "opacity-100" : "opacity-0"
          }`}
        >
          {card.reading || "\u00A0"}
        </p>
      )}
      <p
        className={
          isJP
            ? "font-jp text-4xl sm:text-5xl text-ink dark:text-ink-dark"
            : "font-display text-4xl sm:text-5xl text-ink dark:text-ink-dark"
        }
      >
        {card.word}
      </p>
      {!isJP && card.reading && (
        <p className="text-sm text-ink-soft dark:text-ink-dark/50 mt-2">{card.reading}</p>
      )}
      <p className="text-xs text-ink-soft dark:text-ink-dark/40 mt-4">แตะเพื่อดูความหมาย</p>
    </div>
  );

  const backContent = (
    <div className="max-w-md p-8 text-center w-full overflow-y-auto max-h-full">
      <ul className="space-y-1">
        {card.meaning.map((m, i) => (
          <li key={i} className="text-xl text-ink dark:text-ink-dark">
            {m}
          </li>
        ))}
      </ul>
      {card.explanation && (
        <p className="text-sm text-ink-soft dark:text-ink-dark/60 mt-3 leading-relaxed">
          {card.explanation}
        </p>
      )}
      {card.examples.length > 0 && (
        <div className="mt-4 text-left border-t border-line dark:border-line-dark pt-3">
          <p
            className={
              isJP
                ? "font-jp text-sm text-ink dark:text-ink-dark"
                : "text-sm text-ink dark:text-ink-dark"
            }
          >
            {card.examples[0].original}
          </p>
          <p className="text-xs text-vermilion mt-0.5">{card.examples[0].translation}</p>
        </div>
      )}
    </div>
  );

  // When Master Toggle is OFF or Reduced Motion is ON: skip 3D rotation completely.
  if (!shouldUse3DFlip) {
    return (
      <button
        type="button"
        onClick={onFlip}
        className="focus-ring w-full aspect-[4/3] sm:aspect-[3/2] rounded-lg border border-line dark:border-line-dark bg-paper dark:bg-paper-dark shadow-sm text-left overflow-hidden"
        aria-label={flipped ? "แตะเพื่อดูด้านหน้า" : "แตะเพื่อดูความหมาย"}
        aria-pressed={flipped}
      >
        <div
          key={flipped ? "back" : "front"}
          className={`h-full w-full flex flex-col items-center justify-center ${
            shouldAnimate ? "kotoba-reveal" : ""
          }`}
        >
          {!flipped ? frontContent : backContent}
        </div>
      </button>
    );
  }

  // True 3D CSS perspective flip with backface-visibility keeping JP/TH text crisp.
  return (
    <button
      type="button"
      onClick={onFlip}
      className="kotoba-flashcard-scene focus-ring w-full aspect-[4/3] sm:aspect-[3/2] text-left cursor-pointer group"
      aria-label={flipped ? "แตะเพื่อดูด้านหน้า" : "แตะเพื่อดูความหมาย"}
      aria-pressed={flipped}
    >
      <div className="kotoba-flashcard-inner" data-flipped={flipped ? "true" : "false"}>
        <div
          aria-hidden={flipped}
          className="kotoba-flashcard-face rounded-lg border border-line dark:border-line-dark bg-paper dark:bg-paper-dark shadow-sm group-hover:border-ai-300/80 dark:group-hover:border-ai-500/70 group-hover:shadow-md transition-shadow"
        >
          {frontContent}
        </div>
        <div
          aria-hidden={!flipped}
          className="kotoba-flashcard-face kotoba-flashcard-back rounded-lg border border-line dark:border-line-dark bg-paper dark:bg-paper-dark shadow-sm group-hover:border-ai-300/80 dark:group-hover:border-ai-500/70 group-hover:shadow-md transition-shadow"
        >
          {backContent}
        </div>
      </div>
    </button>
  );
}
