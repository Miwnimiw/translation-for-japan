"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { Search, Trash2, X, ChevronLeft, ChevronRight, Loader2, Database } from "lucide-react";
import type { TranslationCacheEntry, TranslationCacheListPage } from "@/lib/translation-cache";
import {
  deleteCachedTranslationByKeyAsync,
  listCachedTranslationsAsync,
} from "@/lib/translation-cache-db";

interface TranslationCacheModalProps {
  open: boolean;
  onClose: () => void;
  onChanged?: () => void;
}

type LangFilter = "all" | "Japanese" | "English";
type TaskFilter = "all" | "translation" | "vocabulary";

const PAGE_SIZE = 25;

function formatLastUsed(ts: number): string {
  try {
    return new Date(ts).toLocaleString("th-TH", {
      year: "2-digit",
      month: "short",
      day: "numeric",
      hour: "2-digit",
      minute: "2-digit",
    });
  } catch {
    return "";
  }
}

export default function TranslationCacheModal({
  open,
  onClose,
  onChanged,
}: TranslationCacheModalProps) {
  const [search, setSearch] = useState("");
  const [langFilter, setLangFilter] = useState<LangFilter>("all");
  const [taskFilter, setTaskFilter] = useState<TaskFilter>("all");
  const [page, setPage] = useState(1);
  const [loading, setLoading] = useState(false);
  const [deletingKey, setDeletingKey] = useState<string | null>(null);
  const [data, setData] = useState<TranslationCacheListPage>({
    items: [],
    totalMatched: 0,
    page: 1,
    pageSize: PAGE_SIZE,
    totalPages: 1,
  });

  const requestSeqRef = useRef(0);
  const isMountedRef = useRef(true);

  useEffect(() => {
    isMountedRef.current = true;
    return () => {
      isMountedRef.current = false;
    };
  }, []);

  const loadPage = useCallback(
    async (nextPage: number, nextSearch: string, nextLang: LangFilter, nextTask: TaskFilter) => {
      const seq = ++requestSeqRef.current;
      setLoading(true);
      try {
        const res = await listCachedTranslationsAsync({
          search: nextSearch,
          sourceLanguage: nextLang,
          task: nextTask,
          page: nextPage,
          pageSize: PAGE_SIZE,
        });
        if (!isMountedRef.current || seq !== requestSeqRef.current) return;
        setData(res);
        if (res.page !== nextPage) {
          setPage(res.page);
        }
      } finally {
        if (isMountedRef.current && seq === requestSeqRef.current) {
          setLoading(false);
        }
      }
    },
    []
  );

  useEffect(() => {
    if (!open) return;
    const timer = setTimeout(() => {
      void loadPage(page, search, langFilter, taskFilter);
    }, search.trim() ? 150 : 0);
    return () => clearTimeout(timer);
  }, [open, page, search, langFilter, taskFilter, loadPage]);

  useEffect(() => {
    if (!open) return;
    function onKeyDown(e: KeyboardEvent) {
      if (e.key === "Escape") {
        e.stopPropagation();
        onClose();
      }
    }
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [open, onClose]);

  async function handleDelete(entry: TranslationCacheEntry) {
    if (deletingKey) return;
    setDeletingKey(entry.key);
    try {
      const ok = await deleteCachedTranslationByKeyAsync(entry.key);
      if (!isMountedRef.current) return;
      if (ok) {
        onChanged?.();
        await loadPage(page, search, langFilter, taskFilter);
      }
    } finally {
      if (isMountedRef.current) {
        setDeletingKey(null);
      }
    }
  }

  if (!open || typeof document === "undefined") return null;

  return createPortal(
    <div
      className="kotoba-modal-backdrop fixed inset-0 z-[70] flex items-end sm:items-center justify-center bg-ink/40 dark:bg-black/60 px-3 pb-3 sm:p-4"
      role="dialog"
      aria-modal="true"
      aria-labelledby="translation-cache-modal-title"
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div className="kotoba-modal-panel w-full max-w-2xl bg-paper dark:bg-paper-dark border border-line dark:border-line-dark rounded-xl shadow-2xl flex flex-col max-h-[85vh]">
        {/* Header */}
        <div className="flex items-start justify-between gap-3 px-5 py-4 border-b border-line dark:border-line-dark">
          <div className="min-w-0">
            <p className="text-[11px] uppercase tracking-wide text-ink-soft dark:text-ink-dark/50 flex items-center gap-1.5">
              <Database size={12} /> Local Translation Cache
            </p>
            <h3
              id="translation-cache-modal-title"
              className="mt-0.5 font-display text-lg text-ink dark:text-ink-dark"
            >
              จัดการรายการแคชคำแปล ({data.totalMatched.toLocaleString()} รายการ)
            </h3>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="ปิด"
            className="kotoba-btn focus-ring p-1.5 -mt-1 -mr-1 text-ink-soft hover:text-ink dark:text-ink-dark/60 dark:hover:text-ink-dark rounded"
          >
            <X size={18} className="kotoba-icon-close" />
          </button>
        </div>

        {/* Search & Filters */}
        <div className="px-5 py-3 border-b border-line dark:border-line-dark flex flex-col sm:flex-row gap-2">
          <div className="relative flex-1">
            <Search
              size={14}
              className="absolute left-3 top-1/2 -translate-y-1/2 text-ink-soft dark:text-ink-dark/50 pointer-events-none"
            />
            <input
              type="text"
              value={search}
              onChange={(e) => {
                setSearch(e.target.value);
                setPage(1);
              }}
              placeholder="ค้นหาข้อความต้นฉบับ คำแปล หรือคำอ่าน..."
              className="w-full rounded border border-line dark:border-line-dark bg-surface dark:bg-surface-dark pl-8 pr-3 py-1.5 text-sm text-ink dark:text-ink-dark placeholder:text-ink-soft/60 focus:outline-none focus:border-ai-500"
            />
          </div>
          <div className="flex items-center gap-2 shrink-0">
            <select
              aria-label="กรองตามภาษา"
              value={langFilter}
              onChange={(e) => {
                setLangFilter(e.target.value as LangFilter);
                setPage(1);
              }}
              className="rounded border border-line dark:border-line-dark bg-surface dark:bg-surface-dark px-2.5 py-1.5 text-xs text-ink dark:text-ink-dark focus:outline-none focus:border-ai-500"
            >
              <option value="all">ทุกภาษา</option>
              <option value="Japanese">Japanese</option>
              <option value="English">English</option>
            </select>
            <select
              aria-label="กรองตามประเภท"
              value={taskFilter}
              onChange={(e) => {
                setTaskFilter(e.target.value as TaskFilter);
                setPage(1);
              }}
              className="rounded border border-line dark:border-line-dark bg-surface dark:bg-surface-dark px-2.5 py-1.5 text-xs text-ink dark:text-ink-dark focus:outline-none focus:border-ai-500"
            >
              <option value="all">ทุกประเภท</option>
              <option value="translation">แปลภาษา</option>
              <option value="vocabulary">วิเคราะห์คำศัพท์</option>
            </select>
          </div>
        </div>

        {/* Entry List */}
        <div className="flex-1 overflow-y-auto px-5 py-3 space-y-2">
          {loading && data.items.length === 0 ? (
            <div className="py-12 flex items-center justify-center gap-2 text-sm text-ink-soft dark:text-ink-dark/60">
              <Loader2 size={16} className="animate-spin" /> กำลังโหลดรายการแคช...
            </div>
          ) : data.items.length === 0 ? (
            <div className="py-12 text-center text-sm text-ink-soft dark:text-ink-dark/60">
              {search.trim() || langFilter !== "all" || taskFilter !== "all"
                ? "ไม่พบรายการแคชที่ตรงกับเงื่อนไข"
                : "ยังไม่มีรายการในแคชคำแปล"}
            </div>
          ) : (
            data.items.map((entry) => {
              const isDeleting = deletingKey === entry.key;
              return (
                <div
                  key={entry.key}
                  className="border border-line dark:border-line-dark rounded-lg p-3 bg-surface/60 dark:bg-surface-dark/40 flex items-start justify-between gap-3"
                >
                  <div className="min-w-0 flex-1">
                    <div className="flex flex-wrap items-center gap-1.5 mb-1">
                      <span className="text-[10px] font-medium px-1.5 py-0.5 rounded bg-ai-50 dark:bg-ai-700/30 text-ai-700 dark:text-ai-200">
                        {entry.sourceLanguage}
                      </span>
                      <span className="text-[10px] px-1.5 py-0.5 rounded border border-line dark:border-line-dark text-ink-soft dark:text-ink-dark/70">
                        {entry.task === "vocabulary" ? "วิเคราะห์คำศัพท์" : "แปลภาษา"}
                      </span>
                      {entry.context.length > 0 && (
                        <span className="text-[10px] px-1.5 py-0.5 rounded border border-line dark:border-line-dark text-ink-soft dark:text-ink-dark/70">
                          มีบริบท ({entry.context.length})
                        </span>
                      )}
                      <span className="text-[10px] text-ink-soft dark:text-ink-dark/50">
                        Hit {(entry.hitCount ?? 0).toLocaleString()} ครั้ง
                      </span>
                      <span className="text-[10px] text-ink-soft dark:text-ink-dark/50">
                        · {formatLastUsed(entry.lastUsedAt)}
                      </span>
                    </div>
                    <p className="text-sm font-medium text-ink dark:text-ink-dark line-clamp-2 break-words">
                      {entry.text}
                    </p>
                    {entry.translation.reading && (
                      <p className="text-xs text-ink-soft dark:text-ink-dark/60 mt-0.5 line-clamp-1">
                        {entry.translation.reading}
                      </p>
                    )}
                    <p className="text-xs text-ai-700 dark:text-ai-200 mt-1 line-clamp-2 break-words">
                      {entry.translation.translatedText}
                    </p>
                  </div>
                  <button
                    type="button"
                    disabled={Boolean(deletingKey)}
                    onClick={() => void handleDelete(entry)}
                    aria-label="ลบรายการแคชนี้"
                    title="ลบรายการนี้"
                    className="kotoba-btn focus-ring shrink-0 p-1.5 rounded text-ink-soft hover:text-vermilion hover:bg-vermilion/10 dark:text-ink-dark/50 dark:hover:text-vermilion disabled:opacity-40"
                  >
                    {isDeleting ? (
                      <Loader2 size={14} className="animate-spin" />
                    ) : (
                      <Trash2 size={14} />
                    )}
                  </button>
                </div>
              );
            })
          )}
        </div>

        {/* Pagination Footer */}
        <div className="px-5 py-3 border-t border-line dark:border-line-dark flex items-center justify-between gap-2 text-xs text-ink-soft dark:text-ink-dark/60">
          <span>
            หน้า {data.page} / {data.totalPages}
          </span>
          <div className="flex items-center gap-1.5">
            <button
              type="button"
              disabled={loading || data.page <= 1}
              onClick={() => setPage((p) => Math.max(1, p - 1))}
              className="kotoba-btn focus-ring inline-flex items-center gap-1 rounded border border-line dark:border-line-dark px-2.5 py-1 text-ink dark:text-ink-dark hover:bg-surface dark:hover:bg-surface-dark disabled:opacity-40"
            >
              <ChevronLeft size={13} /> ก่อนหน้า
            </button>
            <button
              type="button"
              disabled={loading || data.page >= data.totalPages}
              onClick={() => setPage((p) => Math.min(data.totalPages, p + 1))}
              className="kotoba-btn focus-ring inline-flex items-center gap-1 rounded border border-line dark:border-line-dark px-2.5 py-1 text-ink dark:text-ink-dark hover:bg-surface dark:hover:bg-surface-dark disabled:opacity-40"
            >
              ถัดไป <ChevronRight size={13} />
            </button>
          </div>
        </div>
      </div>
    </div>,
    document.body
  );
}
