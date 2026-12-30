"use client";

import { useEffect, useMemo, useState } from "react";
import { BookMarked, ChevronDown, ChevronUp } from "lucide-react";
import type { SourceLanguage } from "@/lib/types";
import { matchGrammarInText, type GrammarPackEntry } from "@/lib/grammar-core";
import { getLoadedGrammarPackSync, loadGrammarPackAsync } from "@/lib/grammar-loader";
import GrammarReferenceModal, { getJlptBadgeClasses } from "@/components/GrammarReferenceModal";

interface GrammarMatchPanelProps {
  text: string;
  sourceLanguage: SourceLanguage;
}

export default function GrammarMatchPanel({ text, sourceLanguage }: GrammarMatchPanelProps) {
  const [entries, setEntries] = useState<GrammarPackEntry[]>(
    () => getLoadedGrammarPackSync()?.entries ?? []
  );
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [referenceOpen, setReferenceOpen] = useState(false);

  useEffect(() => {
    if (sourceLanguage !== "Japanese") return;
    if (entries.length > 0) return;
    let cancelled = false;
    void loadGrammarPackAsync().then((loaded) => {
      if (!cancelled && loaded) {
        setEntries(loaded.entries);
      }
    });
    return () => {
      cancelled = true;
    };
  }, [sourceLanguage, entries.length]);

  const matches = useMemo(() => {
    if (sourceLanguage !== "Japanese" || !text.trim() || entries.length === 0) {
      return [];
    }
    return matchGrammarInText(text, entries, { maxMatches: 12 });
  }, [text, sourceLanguage, entries]);

  // Auto-select the first grammar point (if any) when the analyzed text changes.
  useEffect(() => {
    if (matches.length === 0) {
      setSelectedId(null);
      return;
    }
    const firstGrammar = matches.find((m) => m.entry.category === "grammar");
    setSelectedId(firstGrammar ? firstGrammar.entry.id : matches[0].entry.id);
  }, [matches]);

  if (sourceLanguage !== "Japanese" || matches.length === 0) {
    return null;
  }

  const activeMatch = matches.find((m) => m.entry.id === selectedId) ?? null;

  return (
    <div className="kotoba-reveal mt-4 border border-line dark:border-line-dark rounded-lg bg-paper dark:bg-paper-dark overflow-hidden">
      <div className="flex flex-wrap items-center justify-between gap-2 px-4 py-2.5 border-b border-line dark:border-line-dark bg-ai-50/40 dark:bg-ai-700/10">
        <div className="flex items-center gap-2">
          <BookMarked size={14} className="text-ai-600 dark:text-ai-300" />
          <span className="text-xs font-medium text-ink dark:text-ink-dark">
            ไวยากรณ์ &amp; คำช่วยที่พบ
          </span>
          <span className="inline-flex items-center rounded-full bg-emerald-500/10 text-emerald-700 dark:text-emerald-300 border border-emerald-500/20 px-2 py-0.5 text-[10px] font-medium">
            0 Token · {matches.length} จุด
          </span>
        </div>
        <button
          type="button"
          onClick={() => setReferenceOpen(true)}
          className="kotoba-btn focus-ring text-[11px] font-medium text-ai-700 dark:text-ai-200 hover:underline"
        >
          เปิดคู่มือ N5–N1
        </button>
      </div>

      {/* Clickable Chips */}
      <div className="px-4 py-3 flex flex-wrap gap-1.5">
        {matches.map((match) => {
          const isSelected = match.entry.id === selectedId;
          return (
            <button
              key={match.entry.id}
              type="button"
              onClick={() => setSelectedId(isSelected ? null : match.entry.id)}
              className={`kotoba-btn focus-ring inline-flex items-center gap-1.5 rounded-full px-2.5 py-1 text-xs border transition-colors ${
                isSelected
                  ? "bg-ai-600 border-ai-600 text-white"
                  : "border-line dark:border-line-dark text-ink dark:text-ink-dark hover:border-ai-300 dark:hover:border-ai-500"
              }`}
            >
              <span
                className={`text-[10px] font-semibold px-1 rounded ${
                  isSelected
                    ? "bg-white/20 text-white"
                    : getJlptBadgeClasses(match.entry.level)
                }`}
              >
                {match.entry.level}
              </span>
              <span className="font-jp font-medium">{match.entry.pattern}</span>
              {isSelected ? <ChevronUp size={12} /> : <ChevronDown size={12} className="opacity-60" />}
            </button>
          );
        })}
      </div>

      {/* Expanded Grammar Detail Card */}
      {activeMatch && (
        <div className="px-4 pb-4 pt-3 border-t border-line dark:border-line-dark bg-ai-50/20 dark:bg-ai-700/5 space-y-2 text-xs">
          <div className="flex flex-wrap items-center gap-2">
            <span
              className={`inline-flex items-center px-1.5 py-0.5 rounded text-[10px] font-semibold border ${getJlptBadgeClasses(activeMatch.entry.level)}`}
            >
              {activeMatch.entry.level}
            </span>
            <span className="font-jp text-sm font-semibold text-ink dark:text-ink-dark">
              {activeMatch.entry.pattern}
            </span>
            {activeMatch.entry.reading && (
              <span className="font-jp text-ink-soft dark:text-ink-dark/60">
                ({activeMatch.entry.reading})
              </span>
            )}
            <span className="text-[11px] rounded-full px-2 py-0.5 border border-line dark:border-line-dark text-ink-soft dark:text-ink-dark/60">
              {activeMatch.entry.category === "particle" ? "คำช่วย" : "ไวยากรณ์"}
            </span>
            <span className="text-[11px] text-ink-soft dark:text-ink-dark/50 ml-auto font-jp">
              พบ「{activeMatch.matchedText}」
            </span>
          </div>

          <p className="text-sm font-medium text-ink dark:text-ink-dark">
            {activeMatch.entry.meaning}
          </p>

          <div>
            <span className="font-medium text-ink-soft dark:text-ink-dark/70">การเชื่อมรูป: </span>
            <span className="font-jp text-ink dark:text-ink-dark">{activeMatch.entry.formation}</span>
          </div>

          <p className="text-ink dark:text-ink-dark/90 leading-relaxed">
            {activeMatch.entry.explanation}
          </p>

          {activeMatch.entry.comparison && (
            <p className="rounded bg-amber-500/10 border border-amber-500/20 px-2.5 py-1.5 text-amber-900 dark:text-amber-200">
              <strong>เปรียบเทียบ:</strong> {activeMatch.entry.comparison}
            </p>
          )}

          {activeMatch.entry.examples.length > 0 && (
            <div className="pt-1 space-y-1">
              {activeMatch.entry.examples.map((ex, idx) => (
                <div
                  key={idx}
                  className="rounded border border-line/70 dark:border-line-dark/70 bg-paper dark:bg-paper-dark px-3 py-2"
                >
                  <p className="font-jp text-ink dark:text-ink-dark">{ex.original}</p>
                  {ex.reading && (
                    <p className="font-jp text-[11px] text-ink-soft dark:text-ink-dark/55">
                      {ex.reading}
                    </p>
                  )}
                  <p className="text-ink-soft dark:text-ink-dark/80 mt-0.5">{ex.translation}</p>
                </div>
              ))}
            </div>
          )}
        </div>
      )}

      <GrammarReferenceModal open={referenceOpen} onClose={() => setReferenceOpen(false)} />
    </div>
  );
}
