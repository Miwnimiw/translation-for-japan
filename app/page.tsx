"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import { Languages, Layers, ArrowRight, MonitorPlay, Sparkles } from "lucide-react";
import { VocabularyEntry, FlashcardEntry } from "@/lib/types";
import { getVocabulary, getFlashcards } from "@/lib/storage";
import { dispatchOpenOnboarding } from "@/lib/onboarding";

export default function DashboardPage() {
  const [vocab, setVocab] = useState<VocabularyEntry[]>([]);
  const [cards, setCards] = useState<FlashcardEntry[]>([]);

  useEffect(() => {
    setVocab(getVocabulary());
    setCards(getFlashcards());
  }, []);

  const knownCount = cards.filter((c) => c.reviewStatus === "known").length;

  return (
    <div className="max-w-3xl mx-auto px-5 sm:px-8 py-8 sm:py-10">
      <header className="mb-8 flex flex-wrap items-start justify-between gap-3">
        <div>
          <h1 className="font-display text-3xl text-ink dark:text-ink-dark">おかえりなさい</h1>
          <p className="text-sm text-ink-soft dark:text-ink-dark/60 mt-1">
            พร้อมเรียนรู้คำศัพท์ใหม่วันนี้หรือยัง?
          </p>
        </div>
        <button
          type="button"
          onClick={() => dispatchOpenOnboarding("tutorial")}
          className="kotoba-btn focus-ring inline-flex items-center gap-1.5 rounded-lg border border-line dark:border-line-dark bg-paper dark:bg-paper-dark px-3 py-1.5 text-xs font-medium text-ai-700 dark:text-ai-200 hover:border-ai-300 dark:hover:border-ai-500"
        >
          <Sparkles size={13} />
          เปิด Tutorial แนะนำใช้งาน
        </button>
      </header>

      <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 mb-8">
        <StatCard label="คำศัพท์ที่บันทึก" value={vocab.length} />
        <StatCard label="Flashcards" value={cards.length} />
        <StatCard label="รู้แล้ว" value={knownCount} />
        <StatCard label="รอทบทวน" value={Math.max(cards.length - knownCount, 0)} />
      </div>

      <div className="grid sm:grid-cols-3 gap-3 mb-10">
        <Link
          href="/translation"
          className="kotoba-card focus-ring group flex items-center justify-between border border-line dark:border-line-dark rounded-lg p-5 hover:border-ai-300"
        >
          <div className="flex items-center gap-3 min-w-0">
            <div className="rounded-full bg-ai-50 dark:bg-ai-700/20 p-2.5 text-ai-600 dark:text-ai-300 shrink-0">
              <Languages size={18} className="kotoba-icon-translate" />
            </div>
            <div className="min-w-0">
              <p className="font-medium text-ink dark:text-ink-dark truncate">เริ่มแปลภาษา</p>
              <p className="text-xs text-ink-soft dark:text-ink-dark/50 truncate">Japanese / English → Thai</p>
            </div>
          </div>
          <ArrowRight size={16} className="kotoba-arrow-nudge shrink-0 text-ink-soft/40 group-hover:text-ai-600 dark:group-hover:text-ai-300" />
        </Link>

        <Link
          href="/flashcards"
          className="kotoba-card focus-ring group flex items-center justify-between border border-line dark:border-line-dark rounded-lg p-5 hover:border-vermilion/40"
        >
          <div className="flex items-center gap-3 min-w-0">
            <div className="rounded-full bg-vermilion/10 p-2.5 text-vermilion shrink-0">
              <Layers size={18} className="kotoba-icon-layers" />
            </div>
            <div className="min-w-0">
              <p className="font-medium text-ink dark:text-ink-dark truncate">ทบทวน Flashcards</p>
              <p className="text-xs text-ink-soft dark:text-ink-dark/50 truncate">{cards.length} การ์ดพร้อมทบทวน</p>
            </div>
          </div>
          <ArrowRight size={16} className="kotoba-arrow-nudge shrink-0 text-ink-soft/40 group-hover:text-vermilion" />
        </Link>

        <Link
          href="/screen-translator"
          className="kotoba-card focus-ring group flex items-center justify-between border border-line dark:border-line-dark rounded-lg p-5 hover:border-violet-400/60"
        >
          <div className="flex items-center gap-3 min-w-0">
            <div className="rounded-full bg-violet-500/10 p-2.5 text-violet-600 dark:text-violet-300 shrink-0">
              <MonitorPlay size={18} />
            </div>
            <div className="min-w-0">
              <p className="font-medium text-ink dark:text-ink-dark truncate">ScreenTranslator</p>
              <p className="text-xs text-ink-soft dark:text-ink-dark/50 truncate">Overlay แปลเกม · 0 Token</p>
            </div>
          </div>
          <ArrowRight size={16} className="kotoba-arrow-nudge shrink-0 text-ink-soft/40 group-hover:text-violet-600 dark:group-hover:text-violet-300" />
        </Link>
      </div>

      <section>
        <div className="flex items-center justify-between mb-3">
          <h2 className="text-xs uppercase tracking-wide text-ink-soft dark:text-ink-dark/50">
            คำศัพท์ที่เพิ่มล่าสุด
          </h2>
          <Link href="/saved" className="text-xs text-ai-600 dark:text-ai-300 hover:underline">
            ดูทั้งหมด
          </Link>
        </div>
        {vocab.length === 0 ? (
          <p className="text-sm text-ink-soft dark:text-ink-dark/50 border border-dashed border-line dark:border-line-dark rounded-lg py-8 text-center">
            ยังไม่มีคำศัพท์ที่บันทึกไว้ ลองแปลคำแรกของคุณดูสิ
          </p>
        ) : (
          <ul className="space-y-1.5">
            {vocab.slice(0, 5).map((v) => (
              <li
                key={v.id}
                className="kotoba-surface-transition flex items-baseline gap-3 border border-line dark:border-line-dark hover:border-ai-300/80 dark:hover:border-ai-500/70 rounded px-4 py-2.5"
              >
                <span
                  className={
                    v.sourceLanguage === "Japanese"
                      ? "font-jp text-base text-ink dark:text-ink-dark"
                      : "font-medium text-base text-ink dark:text-ink-dark"
                  }
                >
                  {v.word}
                </span>
                <span className="text-sm text-ink-soft dark:text-ink-dark/60 truncate">
                  {v.meaning[0]}
                </span>
              </li>
            ))}
          </ul>
        )}
      </section>
    </div>
  );
}

function StatCard({ label, value }: { label: string; value: number }) {
  return (
    <div className="kotoba-card border border-line dark:border-line-dark hover:border-ai-300/80 dark:hover:border-ai-500/70 rounded-lg p-4">
      <p className="font-display text-2xl text-ink dark:text-ink-dark">{value}</p>
      <p className="text-xs text-ink-soft dark:text-ink-dark/50 mt-0.5">{label}</p>
    </div>
  );
}
