"use client";

import { useEffect, useMemo, useState } from "react";
import { BookMarked, Loader2, Search, X } from "lucide-react";
import {
  searchGrammarEntries,
  type GrammarCategory,
  type GrammarJlptLevel,
  type GrammarPackEntry,
} from "@/lib/grammar-core";
import { loadGrammarPackAsync } from "@/lib/grammar-loader";

interface GrammarReferenceModalProps {
  open: boolean;
  onClose: () => void;
  initialQuery?: string;
}

const LEVELS: Array<GrammarJlptLevel | "ALL"> = ["ALL", "N5", "N4", "N3", "N2", "N1"];

export function getJlptBadgeClasses(level: GrammarJlptLevel): string {
  switch (level) {
    case "N5":
      return "bg-emerald-500/10 text-emerald-700 dark:text-emerald-300 border-emerald-500/30";
    case "N4":
      return "bg-sky-500/10 text-sky-700 dark:text-sky-300 border-sky-500/30";
    case "N3":
      return "bg-indigo-500/10 text-indigo-700 dark:text-indigo-300 border-indigo-500/30";
    case "N2":
      return "bg-amber-500/10 text-amber-700 dark:text-amber-300 border-amber-500/30";
    case "N1":
      return "bg-rose-500/10 text-rose-700 dark:text-rose-300 border-rose-500/30";
  }
}

export default function GrammarReferenceModal({
  open,
  onClose,
  initialQuery = "",
}: GrammarReferenceModalProps) {
  const [entries, setEntries] = useState<GrammarPackEntry[]>([]);
  const [loading, setLoading] = useState(false);
  const [query, setQuery] = useState(initialQuery);
  const [level, setLevel] = useState<GrammarJlptLevel | "ALL">("ALL");
  const [category, setCategory] = useState<GrammarCategory | "ALL">("ALL");
  const [expandedId, setExpandedId] = useState<string | null>(null);

  useEffect(() => {
    if (!open) return;
    setQuery(initialQuery);
    let cancelled = false;
    setLoading(true);
    void loadGrammarPackAsync().then((loaded) => {
      if (cancelled) return;
      setEntries(loaded?.entries ?? []);
      setLoading(false);
    });
    return () => {
      cancelled = true;
    };
  }, [open, initialQuery]);

  useEffect(() => {
    if (!open) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [open, onClose]);

  const filtered = useMemo(
    () => searchGrammarEntries(entries, query, { level, category }),
    [entries, query, level, category]
  );

  if (!open) return null;

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4 backdrop-blur-[1px]"
      onClick={onClose}
      role="dialog"
      aria-modal="true"
      aria-label="คู่มือไวยากรณ์และคำช่วยญี่ปุ่น N5–N1"
    >
      <div
        className="kotoba-reveal w-full max-w-2xl max-h-[85vh] flex flex-col rounded-xl border border-line dark:border-line-dark bg-paper dark:bg-paper-dark shadow-xl overflow-hidden"
        onClick={(e) => e.stopPropagation()}
      >
        {/* Header */}
        <div className="flex items-center justify-between gap-3 px-5 py-4 border-b border-line dark:border-line-dark bg-ai-50/50 dark:bg-ai-700/10">
          <div className="flex items-center gap-2.5 min-w-0">
            <BookMarked size={18} className="text-ai-600 dark:text-ai-300 shrink-0" />
            <div className="min-w-0">
              <h2 className="font-display text-base font-medium text-ink dark:text-ink-dark truncate">
                คู่มือไวยากรณ์และคำช่วยญี่ปุ่น N5–N1 (0 Token)
              </h2>
              <p className="text-xs text-ink-soft dark:text-ink-dark/60">
                ค้นหาคำอธิบายคำช่วยและไวยากรณ์ออฟไลน์ ({entries.length} โครงสร้าง)
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="ปิดหน้าต่าง"
            className="kotoba-btn focus-ring p-1.5 rounded-lg text-ink-soft dark:text-ink-dark/60 hover:text-ink dark:hover:text-ink-dark"
          >
            <X size={16} />
          </button>
        </div>

        {/* Search & Filters */}
        <div className="px-5 py-3 border-b border-line dark:border-line-dark space-y-2.5">
          <div className="relative">
            <Search
              size={14}
              className="absolute left-3 top-1/2 -translate-y-1/2 text-ink-soft dark:text-ink-dark/40"
            />
            <input
              type="text"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="ค้นหาไวยากรณ์ คำช่วย หรือความหมายไทย (เช่น は, なければならない, ทั้งๆ ที่)..."
              className="focus-ring w-full rounded-lg border border-line dark:border-line-dark bg-transparent pl-8 pr-3 py-2 text-xs text-ink dark:text-ink-dark placeholder:text-ink-soft/50 dark:placeholder:text-ink-dark/35"
            />
          </div>

          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex flex-wrap gap-1">
              {LEVELS.map((lv) => (
                <button
                  key={lv}
                  type="button"
                  onClick={() => setLevel(lv)}
                  className={`kotoba-btn focus-ring text-[11px] font-medium rounded-full px-2.5 py-1 border ${
                    level === lv
                      ? "bg-ai-600 border-ai-600 text-white"
                      : "border-line dark:border-line-dark text-ink-soft dark:text-ink-dark/60 hover:border-ai-300"
                  }`}
                >
                  {lv === "ALL" ? "ทุกระดับ" : lv}
                </button>
              ))}
            </div>
            <div className="flex gap-1">
              {(
                [
                  ["ALL", "ทั้งหมด"],
                  ["particle", "คำช่วย"],
                  ["grammar", "ไวยากรณ์"],
                ] as const
              ).map(([val, label]) => (
                <button
                  key={val}
                  type="button"
                  onClick={() => setCategory(val)}
                  className={`kotoba-btn focus-ring text-[11px] font-medium rounded-full px-2.5 py-1 border ${
                    category === val
                      ? "bg-ai-600 border-ai-600 text-white"
                      : "border-line dark:border-line-dark text-ink-soft dark:text-ink-dark/60 hover:border-ai-300"
                  }`}
                >
                  {label}
                </button>
              ))}
            </div>
          </div>
        </div>

        {/* Results List */}
        <div className="flex-1 overflow-y-auto px-5 py-3 space-y-2">
          {loading ? (
            <div className="py-10 flex items-center justify-center gap-2 text-xs text-ink-soft dark:text-ink-dark/60">
              <Loader2 size={15} className="animate-spin" />
              กำลังโหลดคู่มือไวยากรณ์...
            </div>
          ) : filtered.length === 0 ? (
            <div className="py-10 text-center text-xs text-ink-soft dark:text-ink-dark/60">
              ไม่พบโครงสร้างไวยากรณ์ที่ตรงกับเงื่อนไข
            </div>
          ) : (
            filtered.map((entry) => {
              const isOpen = expandedId === entry.id;
              return (
                <div
                  key={entry.id}
                  className="rounded-lg border border-line dark:border-line-dark bg-paper dark:bg-paper-dark overflow-hidden"
                >
                  <button
                    type="button"
                    onClick={() => setExpandedId(isOpen ? null : entry.id)}
                    className="w-full text-left px-3.5 py-2.5 flex flex-wrap items-center justify-between gap-2 hover:bg-ai-50/40 dark:hover:bg-ai-700/10 transition-colors"
                  >
                    <div className="flex flex-wrap items-center gap-2 min-w-0">
                      <span
                        className={`inline-flex items-center px-1.5 py-0.5 rounded text-[10px] font-semibold border ${getJlptBadgeClasses(entry.level)}`}
                      >
                        {entry.level}
                      </span>
                      <span className="font-jp text-sm font-medium text-ink dark:text-ink-dark">
                        {entry.pattern}
                      </span>
                      <span className="text-xs text-ink-soft dark:text-ink-dark/70">
                        — {entry.meaning}
                      </span>
                    </div>
                    <span className="text-[10px] text-ink-soft dark:text-ink-dark/50">
                      {entry.category === "particle" ? "คำช่วย" : "ไวยากรณ์"}
                    </span>
                  </button>

                  {isOpen && (
                    <div className="px-3.5 pb-3 pt-2 border-t border-line dark:border-line-dark bg-ai-50/20 dark:bg-ai-700/5 space-y-2 text-xs">
                      <div>
                        <span className="font-medium text-ink dark:text-ink-dark">การเชื่อมรูป: </span>
                        <span className="text-ink-soft dark:text-ink-dark/80 font-jp">
                          {entry.formation}
                        </span>
                      </div>
                      <p className="text-ink dark:text-ink-dark/90 leading-relaxed">
                        {entry.explanation}
                      </p>
                      {entry.comparison && (
                        <p className="rounded bg-amber-500/10 border border-amber-500/20 px-2.5 py-1.5 text-amber-900 dark:text-amber-200">
                          <strong>เปรียบเทียบ:</strong> {entry.comparison}
                        </p>
                      )}
                      {entry.examples.length > 0 && (
                        <div className="pt-1 space-y-1">
                          {entry.examples.map((ex, i) => (
                            <div
                              key={i}
                              className="rounded border border-line/70 dark:border-line-dark/70 bg-paper dark:bg-paper-dark px-2.5 py-1.5"
                            >
                              <p className="font-jp text-ink dark:text-ink-dark">{ex.original}</p>
                              {ex.reading && (
                                <p className="font-jp text-[11px] text-ink-soft dark:text-ink-dark/55">
                                  {ex.reading}
                                </p>
                              )}
                              <p className="text-ink-soft dark:text-ink-dark/80 mt-0.5">
                                {ex.translation}
                              </p>
                            </div>
                          ))}
                        </div>
                      )}
                    </div>
                  )}
                </div>
              );
            })
          )}
        </div>

        <div className="px-5 py-2.5 border-t border-line dark:border-line-dark text-[11px] text-ink-soft dark:text-ink-dark/50 flex items-center justify-between">
          <span>แสดง {filtered.length} / {entries.length} รายการ</span>
          <span>ทำงานแบบออฟไลน์ 100% (0 Token)</span>
        </div>
      </div>
    </div>
  );
}
