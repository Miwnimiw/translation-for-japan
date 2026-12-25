"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import {
  AlertTriangle,
  BookOpen,
  CheckCircle2,
  Download,
  Loader2,
  RotateCcw,
  Search,
  Trash2,
  Upload,
  X,
} from "lucide-react";
import type { DictionaryPackMeta } from "@/lib/dictionary-types";
import { mapDictionaryHitToTranslationData } from "@/lib/dictionary-core";
import {
  DOWNLOADABLE_DICTIONARY_PACKS,
  TOTAL_DOWNLOADABLE_PACK_ENTRIES,
  type DownloadableDictionaryPack,
} from "@/lib/dictionary-catalog";
import {
  STARTER_PACK_ID,
  deleteDictionaryPack,
  getDictionaryEnabled,
  importDictionaryPack,
  listDictionaryPacks,
  lookupLocalDictionaryAsync,
  restoreStarterPack,
  setDictionaryPackEnabled,
} from "@/lib/dictionary-db";
import {
  buildDictionaryImportReport,
  buildDictionaryPackViewModels,
  formatDictionaryBytes,
  preflightDictionaryImport,
  type DictionaryImportReport,
} from "@/lib/dictionary-manager";
import { buildDictionaryHitView } from "@/lib/dictionary-ui";

interface DictionaryManagerModalProps {
  open: boolean;
  initialTab?: "installed" | "catalog";
  onClose: () => void;
  onChanged?: () => void;
  dictionaryEnabled?: boolean;
}

interface PendingCollision {
  fileName: string;
  rawText: string;
  packId: string;
  packName: string;
  entryCount: number;
}

interface TestLookupState {
  queried: string;
  status: "idle" | "loading" | "hit" | "miss" | "disabled" | "error";
  translatedText?: string;
  reading?: string | null;
  packName?: string;
  deinflectionPill?: string | null;
  coverageHint?: string | null;
}

export default function DictionaryManagerModal({
  open,
  initialTab = "installed",
  onClose,
  onChanged,
  dictionaryEnabled,
}: DictionaryManagerModalProps) {
  const [activeTab, setActiveTab] = useState<"installed" | "catalog">(initialTab);
  const [packs, setPacks] = useState<DictionaryPackMeta[]>([]);
  const [loading, setLoading] = useState(false);
  const [busyPackId, setBusyPackId] = useState<string | null>(null);
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);
  const [restoringStarter, setRestoringStarter] = useState(false);
  const [statusMessage, setStatusMessage] = useState<{ ok: boolean; text: string } | null>(null);

  // Import state
  const [importing, setImporting] = useState(false);
  const [importProgress, setImportProgress] = useState<{ written: number; total: number } | null>(
    null
  );
  const [pendingCollision, setPendingCollision] = useState<PendingCollision | null>(null);
  const [importReport, setImportReport] = useState<DictionaryImportReport | null>(null);

  // Built-in Catalog Download & Auto-Install state
  const [downloadingSlug, setDownloadingSlug] = useState<string | null>(null);
  const [downloadPhase, setDownloadPhase] = useState<"fetching" | "importing" | null>(null);
  const [downloadBatchProgress, setDownloadBatchProgress] = useState<{
    current: number;
    total: number;
    title: string;
  } | null>(null);
  const cancelBatchRef = useRef(false);

  // Offline test lookup state
  const [testQuery, setTestQuery] = useState("");
  const [testResult, setTestResult] = useState<TestLookupState>({
    queried: "",
    status: "idle",
  });

  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const requestSeqRef = useRef(0);
  const lookupSeqRef = useRef(0);
  const isMountedRef = useRef(true);

  useEffect(() => {
    isMountedRef.current = true;
    return () => {
      isMountedRef.current = false;
    };
  }, []);

  const loadPacks = useCallback(async () => {
    const seq = ++requestSeqRef.current;
    setLoading(true);
    try {
      const list = await listDictionaryPacks();
      if (!isMountedRef.current || seq !== requestSeqRef.current) return;
      setPacks(list);
    } catch {
      if (!isMountedRef.current || seq !== requestSeqRef.current) return;
      setPacks([]);
    } finally {
      if (isMountedRef.current && seq === requestSeqRef.current) {
        setLoading(false);
      }
    }
  }, []);

  useEffect(() => {
    if (!open) return;
    setActiveTab(initialTab);
    setConfirmDeleteId(null);
    setPendingCollision(null);
    setStatusMessage(null);
    void loadPacks();
  }, [open, initialTab, loadPacks]);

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

  const packViewModels = useMemo(() => buildDictionaryPackViewModels(packs), [packs]);
  const installedPackIdSet = useMemo(() => new Set(packs.map((p) => p.packId)), [packs]);
  const uninstalledCatalogPacks = useMemo(
    () => DOWNLOADABLE_DICTIONARY_PACKS.filter((item) => !installedPackIdSet.has(item.packId)),
    [installedPackIdSet]
  );
  const installedCatalogCount =
    DOWNLOADABLE_DICTIONARY_PACKS.length - uninstalledCatalogPacks.length;
  const hasStarterPack = useMemo(
    () => packs.some((p) => p.packId === STARTER_PACK_ID || p.isBuiltIn),
    [packs]
  );

  async function installSingleCatalogPack(
    item: DownloadableDictionaryPack,
    batchInfo?: { current: number; total: number }
  ): Promise<boolean> {
    setDownloadingSlug(item.slug);
    setDownloadPhase("fetching");
    setImportProgress(null);
    setDownloadBatchProgress(
      batchInfo
        ? { current: batchInfo.current, total: batchInfo.total, title: item.title }
        : { current: 1, total: 1, title: item.title }
    );

    try {
      const res = await fetch(item.downloadUrl, { cache: "no-store" });
      if (!res.ok) {
        const errBody = await res.json().catch(() => null);
        throw new Error(errBody?.error || `ดาวน์โหลดไม่สำเร็จ (HTTP ${res.status})`);
      }
      const rawText = await res.text();
      if (!isMountedRef.current) return false;

      setDownloadPhase("importing");
      const imported = await importDictionaryPack(rawText, {
        replaceExisting: true,
        isBuiltIn: false,
        onProgress: (written, total) => {
          if (isMountedRef.current) {
            setImportProgress({ written, total });
          }
        },
      });
      if (!isMountedRef.current) return false;

      if (!imported.ok) {
        setImportReport(
          buildDictionaryImportReport({
            ok: false,
            error: imported.error,
          })
        );
        return false;
      }

      setImportReport(
        buildDictionaryImportReport({
          ok: true,
          packId: imported.meta.packId,
          packName: imported.meta.name,
          entryCount: imported.entryCount,
          skippedCount: imported.skippedCount,
          duplicateCount: imported.duplicateCount,
          errors: imported.errors,
        })
      );
      await loadPacks();
      onChanged?.();
      return true;
    } catch (err) {
      if (!isMountedRef.current) return false;
      setImportReport(
        buildDictionaryImportReport({
          ok: false,
          error:
            err instanceof Error ? err.message : `ไม่สามารถดาวน์โหลดชุด "${item.title}" ได้`,
        })
      );
      return false;
    }
  }

  async function handleDownloadCatalogPack(item: DownloadableDictionaryPack) {
    if (importing || Boolean(downloadingSlug) || Boolean(busyPackId)) return;
    cancelBatchRef.current = false;
    setImporting(true);
    setPendingCollision(null);
    setImportReport(null);
    setStatusMessage(null);
    try {
      const ok = await installSingleCatalogPack(item);
      if (isMountedRef.current && ok) {
        setStatusMessage({
          ok: true,
          text: `ติดตั้ง "${item.title}" (${item.entryCount.toLocaleString()} คำ) ลงพจนานุกรมเรียบร้อยแล้ว`,
        });
      }
    } finally {
      if (isMountedRef.current) {
        setImporting(false);
        setDownloadingSlug(null);
        setDownloadPhase(null);
        setDownloadBatchProgress(null);
        setImportProgress(null);
      }
    }
  }

  async function handleDownloadAllMissingPacks() {
    if (importing || Boolean(downloadingSlug) || Boolean(busyPackId)) return;
    const queue = [...uninstalledCatalogPacks];
    if (queue.length === 0) return;

    cancelBatchRef.current = false;
    setImporting(true);
    setPendingCollision(null);
    setImportReport(null);
    setStatusMessage(null);

    let installedCount = 0;
    let totalEntriesAdded = 0;
    try {
      for (let i = 0; i < queue.length; i++) {
        if (!isMountedRef.current || cancelBatchRef.current) break;
        const item = queue[i];
        const ok = await installSingleCatalogPack(item, {
          current: i + 1,
          total: queue.length,
        });
        if (!ok) break;
        installedCount += 1;
        totalEntriesAdded += item.entryCount;
      }

      if (isMountedRef.current && installedCount > 0) {
        setStatusMessage({
          ok: true,
          text: cancelBatchRef.current
            ? `หยุดแล้ว — ติดตั้งสำเร็จ ${installedCount}/${queue.length} ชุด (+${totalEntriesAdded.toLocaleString()} คำ)`
            : `ดาวน์โหลดและติดตั้งครบ ${installedCount} ชุด (+${totalEntriesAdded.toLocaleString()} คำ) ลงพจนานุกรมแล้ว`,
        });
      }
    } finally {
      if (isMountedRef.current) {
        setImporting(false);
        setDownloadingSlug(null);
        setDownloadPhase(null);
        setDownloadBatchProgress(null);
        setImportProgress(null);
      }
    }
  }

  async function executeImport(rawText: string, replaceExisting: boolean) {
    setImporting(true);
    setImportProgress(null);
    setPendingCollision(null);
    setImportReport(null);
    setStatusMessage(null);

    try {
      const res = await importDictionaryPack(rawText, {
        replaceExisting,
        isBuiltIn: false,
        onProgress: (written, total) => {
          if (isMountedRef.current) {
            setImportProgress({ written, total });
          }
        },
      });
      if (!isMountedRef.current) return;

      if (!res.ok) {
        setImportReport(
          buildDictionaryImportReport({
            ok: false,
            error: res.error,
          })
        );
        return;
      }

      setImportReport(
        buildDictionaryImportReport({
          ok: true,
          packId: res.meta.packId,
          packName: res.meta.name,
          entryCount: res.entryCount,
          skippedCount: res.skippedCount,
          duplicateCount: res.duplicateCount,
          errors: res.errors,
        })
      );
      await loadPacks();
      onChanged?.();
    } catch {
      if (!isMountedRef.current) return;
      setImportReport(
        buildDictionaryImportReport({
          ok: false,
          error: "นำเข้าชุดพจนานุกรมไม่สำเร็จ",
        })
      );
    } finally {
      if (isMountedRef.current) {
        setImporting(false);
        setImportProgress(null);
      }
    }
  }

  async function handleFileSelect(e: React.ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    e.target.value = "";
    if (!file || importing) return;

    setPendingCollision(null);
    setImportReport(null);
    setStatusMessage(null);

    const existingPackIds = packs.map((p) => p.packId);
    const earlyCheck = preflightDictionaryImport({
      fileName: file.name,
      fileSizeBytes: file.size,
      existingPackIds,
    });
    if (!earlyCheck.ok) {
      setImportReport(
        buildDictionaryImportReport({
          ok: false,
          error: earlyCheck.error,
          rejectedCount: earlyCheck.rejectedCount,
        })
      );
      return;
    }

    let rawText = "";
    try {
      rawText = await file.text();
    } catch {
      if (!isMountedRef.current) return;
      setImportReport(
        buildDictionaryImportReport({
          ok: false,
          error: "ไม่สามารถอ่านไฟล์ที่เลือกได้",
        })
      );
      return;
    }

    if (!isMountedRef.current) return;

    const fullCheck = preflightDictionaryImport({
      fileName: file.name,
      fileSizeBytes: file.size,
      rawText,
      existingPackIds,
    });

    if (!fullCheck.ok) {
      setImportReport(
        buildDictionaryImportReport({
          ok: false,
          error: fullCheck.error,
          rejectedCount: fullCheck.rejectedCount,
        })
      );
      return;
    }

    if (fullCheck.requiresReplaceConfirm && fullCheck.parsed) {
      setPendingCollision({
        fileName: file.name,
        rawText,
        packId: fullCheck.parsed.meta.packId,
        packName: fullCheck.parsed.meta.name,
        entryCount: fullCheck.parsed.entries.length,
      });
      return;
    }

    await executeImport(rawText, false);
  }

  async function handleTogglePack(packId: string, nextEnabled: boolean) {
    if (busyPackId || importing) return;
    setBusyPackId(packId);
    setStatusMessage(null);
    try {
      const ok = await setDictionaryPackEnabled(packId, nextEnabled);
      if (!isMountedRef.current) return;
      if (ok) {
        await loadPacks();
        onChanged?.();
      } else {
        setStatusMessage({ ok: false, text: "ไม่สามารถเปลี่ยนสถานะชุดพจนานุกรมได้" });
      }
    } catch {
      if (isMountedRef.current) {
        setStatusMessage({ ok: false, text: "ไม่สามารถเปลี่ยนสถานะชุดพจนานุกรมได้" });
      }
    } finally {
      if (isMountedRef.current) setBusyPackId(null);
    }
  }

  async function handleDeletePack(packId: string) {
    if (busyPackId || importing) return;
    setBusyPackId(packId);
    setStatusMessage(null);
    try {
      const ok = await deleteDictionaryPack(packId);
      if (!isMountedRef.current) return;
      setConfirmDeleteId(null);
      if (ok) {
        setStatusMessage({ ok: true, text: "ลบชุดพจนานุกรมเรียบร้อยแล้ว" });
        await loadPacks();
        onChanged?.();
      } else {
        setStatusMessage({ ok: false, text: "ลบชุดพจนานุกรมไม่สำเร็จ" });
      }
    } catch {
      if (isMountedRef.current) {
        setConfirmDeleteId(null);
        setStatusMessage({ ok: false, text: "ลบชุดพจนานุกรมไม่สำเร็จ" });
      }
    } finally {
      if (isMountedRef.current) setBusyPackId(null);
    }
  }

  async function handleRestoreStarter() {
    if (restoringStarter || importing) return;
    setRestoringStarter(true);
    setStatusMessage(null);
    try {
      const res = await restoreStarterPack();
      if (!isMountedRef.current) return;
      if (res.ok) {
        setStatusMessage({
          ok: true,
          text: `กู้คืนชุดเริ่มต้นสำเร็จ (${res.entryCount.toLocaleString()} คำ)`,
        });
        await loadPacks();
        onChanged?.();
      } else {
        setStatusMessage({ ok: false, text: res.error });
      }
    } catch {
      if (isMountedRef.current) {
        setStatusMessage({ ok: false, text: "ไม่สามารถกู้คืนชุดเริ่มต้นได้" });
      }
    } finally {
      if (isMountedRef.current) setRestoringStarter(false);
    }
  }

  async function handleTestLookup(e?: React.FormEvent) {
    e?.preventDefault();
    const q = testQuery.trim();
    if (!q) {
      setTestResult({ queried: "", status: "idle" });
      return;
    }

    const enabledNow = dictionaryEnabled ?? getDictionaryEnabled();
    if (!enabledNow) {
      setTestResult({ queried: q, status: "disabled" });
      return;
    }

    const seq = ++lookupSeqRef.current;
    setTestResult({ queried: q, status: "loading" });

    try {
      const hit = await lookupLocalDictionaryAsync({
        text: q,
        sourceLanguage: "auto",
        task: "translation",
        context: [],
      });
      if (!isMountedRef.current || seq !== lookupSeqRef.current) return;

      if (!hit) {
        setTestResult({ queried: q, status: "miss" });
        return;
      }

      const mapped = mapDictionaryHitToTranslationData(hit, q);
      const view = buildDictionaryHitView(mapped.meta);
      setTestResult({
        queried: q,
        status: "hit",
        translatedText: mapped.data.translatedText,
        reading: mapped.data.reading,
        packName: mapped.meta.packName,
        deinflectionPill: view.deinflectionPill,
        coverageHint: view.coverageHint,
      });
    } catch {
      if (!isMountedRef.current || seq !== lookupSeqRef.current) return;
      setTestResult({ queried: q, status: "error" });
    }
  }

  if (!open || typeof document === "undefined") return null;

  const isDictEnabledNow = dictionaryEnabled ?? getDictionaryEnabled();

  return createPortal(
    <div
      className="kotoba-modal-backdrop fixed inset-0 z-[70] flex items-end sm:items-center justify-center bg-ink/40 dark:bg-black/60 px-3 pb-3 sm:p-4"
      role="dialog"
      aria-modal="true"
      aria-labelledby="dictionary-manager-modal-title"
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div className="kotoba-modal-panel w-full max-w-2xl bg-paper dark:bg-paper-dark border border-line dark:border-line-dark rounded-xl shadow-2xl flex flex-col max-h-[85vh]">
        {/* Header */}
        <div className="flex items-start justify-between gap-3 px-5 py-4 border-b border-line dark:border-line-dark">
          <div className="min-w-0">
            <p className="text-[11px] uppercase tracking-wide text-ink-soft dark:text-ink-dark/50 flex items-center gap-1.5">
              <BookOpen size={12} /> Local Dictionary Manager
            </p>
            <h3
              id="dictionary-manager-modal-title"
              className="mt-0.5 font-display text-lg text-ink dark:text-ink-dark"
            >
              จัดการชุดพจนานุกรมในเครื่อง ({packViewModels.length} ชุด)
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

        {/* Mode Tabs: Installed vs Downloadable Catalog */}
        <div className="px-5 pt-2.5 border-b border-line dark:border-line-dark flex items-center gap-1.5">
          <button
            type="button"
            onClick={() => setActiveTab("installed")}
            className={`kotoba-btn focus-ring px-3 py-2 text-xs font-medium border-b-2 -mb-px transition-colors ${
              activeTab === "installed"
                ? "border-ai-600 text-ai-700 dark:text-ai-200"
                : "border-transparent text-ink-soft dark:text-ink-dark/60 hover:text-ink dark:hover:text-ink-dark"
            }`}
          >
            ติดตั้งแล้ว ({packViewModels.length} ชุด)
          </button>
          <button
            type="button"
            onClick={() => setActiveTab("catalog")}
            className={`kotoba-btn focus-ring inline-flex items-center gap-1.5 px-3 py-2 text-xs font-medium border-b-2 -mb-px transition-colors ${
              activeTab === "catalog"
                ? "border-ai-600 text-ai-700 dark:text-ai-200"
                : "border-transparent text-ink-soft dark:text-ink-dark/60 hover:text-ink dark:hover:text-ink-dark"
            }`}
          >
            <Download size={12} />
            ดาวน์โหลด Pack ({DOWNLOADABLE_DICTIONARY_PACKS.length} ชุด ·{" "}
            {TOTAL_DOWNLOADABLE_PACK_ENTRIES.toLocaleString()} คำ)
          </button>
        </div>

        {/* Toolbar: Import & Restore */}
        <div className="px-5 py-3 border-b border-line dark:border-line-dark space-y-2.5">
          <input
            ref={fileInputRef}
            type="file"
            accept=".json,application/json"
            onChange={(e) => void handleFileSelect(e)}
            className="hidden"
          />
          {activeTab === "installed" ? (
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex flex-wrap items-center gap-2">
                <button
                  type="button"
                  disabled={importing || Boolean(busyPackId)}
                  onClick={() => fileInputRef.current?.click()}
                  className="kotoba-btn focus-ring inline-flex items-center gap-1.5 text-xs font-medium bg-ai-600 hover:bg-ai-700 text-white rounded px-3 py-1.5 disabled:opacity-50"
                >
                  {importing && !downloadingSlug ? (
                    <Loader2 size={13} className="animate-spin" />
                  ) : (
                    <Upload size={13} />
                  )}
                  นำเข้า Pack (.json)
                </button>
                <button
                  type="button"
                  disabled={importing || Boolean(busyPackId)}
                  onClick={() => setActiveTab("catalog")}
                  className="kotoba-btn focus-ring inline-flex items-center gap-1.5 text-xs font-medium text-ai-700 dark:text-ai-200 border border-ai-300 dark:border-ai-500 rounded px-3 py-1.5 hover:bg-ai-50 dark:hover:bg-ai-700/20 disabled:opacity-50"
                >
                  <Download size={13} />
                  ดาวน์โหลด Pack
                </button>
                {!loading && !hasStarterPack && (
                  <button
                    type="button"
                    disabled={restoringStarter || importing}
                    onClick={() => void handleRestoreStarter()}
                    className="kotoba-btn focus-ring inline-flex items-center gap-1.5 text-xs font-medium text-ai-700 dark:text-ai-200 border border-ai-300 dark:border-ai-500 rounded px-3 py-1.5 hover:bg-ai-50 dark:hover:bg-ai-700/20 disabled:opacity-50"
                  >
                    {restoringStarter ? (
                      <Loader2 size={13} className="animate-spin" />
                    ) : (
                      <RotateCcw size={13} />
                    )}
                    กู้คืนชุดเริ่มต้น
                  </button>
                )}
              </div>
              <span className="text-[11px] text-ink-soft dark:text-ink-dark/50">
                รองรับไฟล์ .json สูงสุด 25 MB / 50,000 คำต่อชุด
              </span>
            </div>
          ) : (
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="text-xs text-ink-soft dark:text-ink-dark/70">
                กดดาวน์โหลดแล้วระบบจะนำเข้าลงพจนานุกรมในเครื่องให้อัตโนมัติ (0 คำซ้ำ · ติดตั้งแล้ว{" "}
                <span className="font-medium text-ink dark:text-ink-dark">
                  {installedCatalogCount}/{DOWNLOADABLE_DICTIONARY_PACKS.length}
                </span>{" "}
                ชุด)
              </div>
              {uninstalledCatalogPacks.length > 0 && (
                <button
                  type="button"
                  disabled={importing || Boolean(busyPackId)}
                  onClick={() => void handleDownloadAllMissingPacks()}
                  className="kotoba-btn focus-ring inline-flex items-center gap-1.5 text-xs font-medium bg-ai-600 hover:bg-ai-700 text-white rounded px-3 py-1.5 disabled:opacity-50"
                >
                  {importing && downloadingSlug ? (
                    <Loader2 size={13} className="animate-spin" />
                  ) : (
                    <Download size={13} />
                  )}
                  ติดตั้งทั้งหมดที่เหลือ ({uninstalledCatalogPacks.length} ชุด)
                </button>
              )}
            </div>
          )}

          {/* Import / Download Progress */}
          {importing && (
            <div className="rounded border border-ai-200 dark:border-ai-700/60 bg-ai-50/60 dark:bg-ai-700/15 px-3 py-2 text-xs text-ink dark:text-ink-dark space-y-1.5">
              <div className="flex items-center justify-between gap-2">
                <span className="inline-flex items-center gap-1.5 min-w-0">
                  <Loader2 size={13} className="animate-spin text-ai-600 dark:text-ai-300 shrink-0" />
                  <span className="truncate">
                    {downloadBatchProgress
                      ? `${
                          downloadBatchProgress.total > 1
                            ? `[${downloadBatchProgress.current}/${downloadBatchProgress.total}] `
                            : ""
                        }${
                          downloadPhase === "fetching"
                            ? "กำลังดาวน์โหลด"
                            : "กำลังนำเข้าลงพจนานุกรม"
                        }: ${downloadBatchProgress.title}`
                      : "กำลังนำเข้าชุดพจนานุกรม..."}
                  </span>
                </span>
                <div className="flex items-center gap-2 shrink-0">
                  {importProgress && importProgress.total > 0 && (
                    <span className="font-mono text-[11px] text-ink-soft dark:text-ink-dark/60">
                      {importProgress.written.toLocaleString()} / {importProgress.total.toLocaleString()} คำ
                    </span>
                  )}
                  {downloadBatchProgress && downloadBatchProgress.total > 1 && (
                    <button
                      type="button"
                      onClick={() => {
                        cancelBatchRef.current = true;
                      }}
                      className="kotoba-btn focus-ring text-[11px] text-vermilion border border-vermilion/40 rounded px-2 py-0.5 hover:bg-vermilion/10"
                    >
                      หยุดหลังชุดนี้
                    </button>
                  )}
                </div>
              </div>
              {importProgress && importProgress.total > 0 && (
                <div className="h-1.5 w-full rounded-full bg-ai-200/70 dark:bg-ai-700/40 overflow-hidden">
                  <div
                    className="h-full rounded-full bg-ai-600 dark:bg-ai-400 transition-all duration-150"
                    style={{
                      width: `${Math.min(100, Math.round((importProgress.written / importProgress.total) * 100))}%`,
                    }}
                  />
                </div>
              )}
            </div>
          )}

          {/* Explicit packId Collision Confirmation */}
          {pendingCollision && (
            <div className="kotoba-reveal rounded-lg border border-amber-500/40 bg-amber-500/10 px-3 py-2.5 text-xs space-y-2">
              <div className="flex items-start gap-2 text-ink dark:text-ink-dark">
                <AlertTriangle size={14} className="text-amber-600 dark:text-amber-400 shrink-0 mt-0.5" />
                <div>
                  <p className="font-medium">
                    พบชุดพจนานุกรมรหัส <code className="font-mono">{pendingCollision.packId}</code> อยู่ในเครื่องแล้ว
                  </p>
                  <p className="text-ink-soft dark:text-ink-dark/70 mt-0.5">
                    ไฟล์ “{pendingCollision.fileName}” ({pendingCollision.packName} ·{" "}
                    {pendingCollision.entryCount.toLocaleString()} คำ) ต้องการแทนที่ชุดเดิมหรือไม่?
                  </p>
                </div>
              </div>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  disabled={importing}
                  onClick={() => void executeImport(pendingCollision.rawText, true)}
                  className="kotoba-btn focus-ring text-xs font-medium bg-ai-600 hover:bg-ai-700 text-white rounded px-3 py-1 disabled:opacity-50"
                >
                  แทนที่ชุดเดิม
                </button>
                <button
                  type="button"
                  disabled={importing}
                  onClick={() => setPendingCollision(null)}
                  className="kotoba-btn focus-ring text-xs text-ink-soft dark:text-ink-dark/70 rounded px-2.5 py-1 hover:bg-surface dark:hover:bg-surface-dark"
                >
                  ยกเลิก
                </button>
              </div>
            </div>
          )}

          {/* Import Report */}
          {importReport && (
            <div
              className={`kotoba-reveal rounded-lg border px-3 py-2.5 text-xs space-y-1.5 ${
                importReport.ok
                  ? "border-emerald-500/40 bg-emerald-500/10 text-ink dark:text-ink-dark"
                  : "border-vermilion/40 bg-vermilion/10 text-vermilion"
              }`}
            >
              <div className="flex items-start justify-between gap-2">
                <p className="font-medium flex items-center gap-1.5">
                  {importReport.ok ? (
                    <CheckCircle2 size={14} className="text-emerald-600 dark:text-emerald-400 shrink-0" />
                  ) : (
                    <AlertTriangle size={14} className="shrink-0" />
                  )}
                  <span>{importReport.summaryText}</span>
                </p>
                <button
                  type="button"
                  onClick={() => setImportReport(null)}
                  aria-label="ปิดรายงานการนำเข้า"
                  className="kotoba-btn focus-ring p-0.5 rounded opacity-70 hover:opacity-100"
                >
                  <X size={13} />
                </button>
              </div>
              <div className="flex flex-wrap gap-x-3 gap-y-0.5 text-[11px] opacity-85">
                <span>รับเข้า: {importReport.accepted.toLocaleString()}</span>
                <span>ข้ามไม่สมบูรณ์: {importReport.skipped.toLocaleString()}</span>
                <span>ซ้ำในไฟล์: {importReport.duplicateInFile.toLocaleString()}</span>
                <span>ปฏิเสธ: {importReport.rejected.toLocaleString()}</span>
              </div>
              {importReport.errors.length > 0 && (
                <ul className="list-disc pl-4 space-y-0.5 text-[11px] opacity-90">
                  {importReport.errors.map((err, i) => (
                    <li key={i}>{err}</li>
                  ))}
                  {importReport.totalErrorCount > importReport.errors.length && (
                    <li>
                      และอีก {(importReport.totalErrorCount - importReport.errors.length).toLocaleString()} รายการ
                    </li>
                  )}
                </ul>
              )}
            </div>
          )}

          {statusMessage && (
            <p
              className={`text-xs ${
                statusMessage.ok ? "text-ai-600 dark:text-ai-300" : "text-vermilion"
              }`}
            >
              {statusMessage.text}
            </p>
          )}
        </div>

        {/* Installed Packs List OR Download Catalog */}
        <div className="flex-1 overflow-y-auto px-5 py-3 space-y-2.5">
          {activeTab === "catalog" ? (
            DOWNLOADABLE_DICTIONARY_PACKS.map((item) => {
              const isInstalled = installedPackIdSet.has(item.packId);
              const isDownloadingThis = downloadingSlug === item.slug;
              return (
                <div
                  key={item.slug}
                  className="border border-line dark:border-line-dark rounded-lg p-3.5 bg-surface/60 dark:bg-surface-dark/40 flex flex-col sm:flex-row sm:items-center justify-between gap-3"
                >
                  <div className="min-w-0 flex-1 space-y-1">
                    <div className="flex flex-wrap items-center gap-1.5">
                      <span className="text-sm font-medium text-ink dark:text-ink-dark">
                        {item.title}
                      </span>
                      <span
                        className={`text-[10px] font-medium px-1.5 py-0.5 rounded ${
                          item.recommended
                            ? "bg-ai-50 dark:bg-ai-700/30 text-ai-700 dark:text-ai-200"
                            : "border border-line dark:border-line-dark text-ink-soft dark:text-ink-dark/70"
                        }`}
                      >
                        {item.badge}
                      </span>
                      {isInstalled && (
                        <span className="inline-flex items-center gap-1 text-[10px] font-medium px-1.5 py-0.5 rounded border border-emerald-500/40 bg-emerald-500/10 text-emerald-700 dark:text-emerald-300">
                          <CheckCircle2 size={10} /> ติดตั้งแล้ว
                        </span>
                      )}
                    </div>
                    <p className="text-xs text-ink-soft dark:text-ink-dark/70 leading-relaxed">
                      {item.subtitle}
                    </p>
                    <div className="flex flex-wrap items-center gap-x-3 gap-y-0.5 text-[11px] text-ink-soft dark:text-ink-dark/60">
                      <span className="font-medium text-ink dark:text-ink-dark/80">
                        {item.entryCount.toLocaleString()} คำ
                      </span>
                      <span>· ขนาดในเครื่อง ~{formatDictionaryBytes(item.rawBytes)}</span>
                      <span>· Priority {item.priority}</span>
                    </div>
                  </div>
                  <div className="flex items-center gap-2 shrink-0">
                    {isInstalled ? (
                      <button
                        type="button"
                        disabled={importing || Boolean(busyPackId)}
                        onClick={() => void handleDownloadCatalogPack(item)}
                        className="kotoba-btn focus-ring inline-flex items-center gap-1.5 text-xs font-medium text-ink dark:text-ink-dark border border-line dark:border-line-dark rounded px-3 py-1.5 hover:bg-surface dark:hover:bg-surface-dark disabled:opacity-50"
                      >
                        {isDownloadingThis ? (
                          <Loader2 size={13} className="animate-spin" />
                        ) : (
                          <RotateCcw size={13} />
                        )}
                        อัปเดตทับ
                      </button>
                    ) : (
                      <button
                        type="button"
                        disabled={importing || Boolean(busyPackId)}
                        onClick={() => void handleDownloadCatalogPack(item)}
                        className="kotoba-btn focus-ring inline-flex items-center gap-1.5 text-xs font-medium bg-ai-600 hover:bg-ai-700 text-white rounded px-3 py-1.5 disabled:opacity-50"
                      >
                        {isDownloadingThis ? (
                          <Loader2 size={13} className="animate-spin" />
                        ) : (
                          <Download size={13} />
                        )}
                        ดาวน์โหลดและติดตั้ง
                      </button>
                    )}
                  </div>
                </div>
              );
            })
          ) : loading && packViewModels.length === 0 ? (
            <div className="py-10 flex items-center justify-center gap-2 text-sm text-ink-soft dark:text-ink-dark/60">
              <Loader2 size={16} className="animate-spin" /> กำลังโหลดรายการชุดพจนานุกรม...
            </div>
          ) : packViewModels.length === 0 ? (
            <div className="py-10 text-center space-y-2">
              <p className="text-sm text-ink-soft dark:text-ink-dark/60">
                ยังไม่มีชุดพจนานุกรมติดตั้งในเครื่อง
              </p>
              <p className="text-xs text-ink-soft/80 dark:text-ink-dark/40">
                กด “กู้คืนชุดเริ่มต้น” หรือ “นำเข้า Pack (.json)” เพื่อเริ่มใช้งานแบบออฟไลน์
              </p>
            </div>
          ) : (
            packViewModels.map((pack) => {
              const isBusy = busyPackId === pack.packId;
              const isConfirmingDelete = confirmDeleteId === pack.packId;
              return (
                <div
                  key={pack.packId}
                  className="border border-line dark:border-line-dark rounded-lg p-3.5 bg-surface/60 dark:bg-surface-dark/40 space-y-2"
                >
                  <div className="flex items-start justify-between gap-3">
                    <div className="min-w-0 flex-1">
                      <div className="flex flex-wrap items-center gap-1.5">
                        <span className="text-sm font-medium text-ink dark:text-ink-dark break-words">
                          {pack.name}
                        </span>
                        <span className="text-[10px] font-mono px-1.5 py-0.5 rounded border border-line dark:border-line-dark text-ink-soft dark:text-ink-dark/70">
                          v{pack.version}
                        </span>
                        {pack.isBuiltIn && (
                          <span className="text-[10px] font-medium px-1.5 py-0.5 rounded bg-ai-50 dark:bg-ai-700/30 text-ai-700 dark:text-ai-200">
                            ชุดเริ่มต้น
                          </span>
                        )}
                        <span className="text-[10px] px-1.5 py-0.5 rounded border border-line dark:border-line-dark text-ink-soft dark:text-ink-dark/70">
                          {pack.sourceLanguage}
                        </span>
                        {pack.packReviewStatus && (
                          <span
                            className={`text-[10px] px-1.5 py-0.5 rounded border ${
                              pack.packReviewStatus === "reviewed"
                                ? "border-emerald-500/40 bg-emerald-500/10 text-emerald-700 dark:text-emerald-300"
                                : "border-amber-500/40 bg-amber-500/10 text-amber-700 dark:text-amber-300"
                            }`}
                          >
                            {pack.packReviewStatus === "reviewed" ? "ตรวจสอบแล้ว" : "รอตรวจสอบ"}
                          </span>
                        )}
                      </div>

                      <div className="mt-1.5 flex flex-wrap items-center gap-x-3 gap-y-0.5 text-xs text-ink-soft dark:text-ink-dark/70">
                        <span>{pack.entryCount.toLocaleString()} คำ</span>
                        <span>· {pack.sizeLabel}</span>
                        <span className="font-mono text-[11px] opacity-80">ID: {pack.packId}</span>
                      </div>

                      {pack.hasEntryReviewCounts && (
                        <p className="mt-1 text-[11px] text-ink-soft dark:text-ink-dark/60">
                          สถานะรายการ: ตรวจแล้ว {(pack.reviewedCount ?? 0).toLocaleString()} คำ ·
                          AI ยังไม่ตรวจ {(pack.aiUnreviewedCount ?? 0).toLocaleString()} คำ
                        </p>
                      )}

                      <p className="mt-1 text-[11px] text-ink-soft dark:text-ink-dark/60 break-words">
                        สัญญาอนุญาต: {pack.license}
                        {pack.attribution ? ` · แหล่งที่มา: ${pack.attribution}` : ""}
                      </p>

                      {pack.note && (
                        <p className="mt-1 text-[11px] text-ink-soft dark:text-ink-dark/60 italic break-words">
                          หมายเหตุ: {pack.note}
                        </p>
                      )}
                    </div>

                    <div className="flex items-center gap-2 shrink-0">
                      <button
                        type="button"
                        role="switch"
                        aria-checked={pack.enabled}
                        aria-label={`${pack.enabled ? "ปิด" : "เปิด"}ใช้งาน ${pack.name}`}
                        disabled={Boolean(busyPackId) || importing}
                        onClick={() => void handleTogglePack(pack.packId, !pack.enabled)}
                        className={`kotoba-btn focus-ring text-[11px] font-medium rounded-full px-2.5 py-1 border disabled:opacity-50 ${
                          pack.enabled
                            ? "bg-ai-600 border-ai-600 text-white"
                            : "bg-slate-200/80 border-slate-400/70 text-slate-700 dark:bg-slate-700/70 dark:border-slate-500 dark:text-slate-200"
                        }`}
                      >
                        {pack.enabled ? "เปิดอยู่" : "ปิดอยู่"}
                      </button>
                      <button
                        type="button"
                        disabled={Boolean(busyPackId) || importing}
                        onClick={() =>
                          setConfirmDeleteId((cur) => (cur === pack.packId ? null : pack.packId))
                        }
                        aria-label={`ลบชุดพจนานุกรม ${pack.name}`}
                        title="ลบชุดพจนานุกรมนี้"
                        className="kotoba-btn focus-ring p-1.5 rounded text-ink-soft hover:text-vermilion hover:bg-vermilion/10 dark:text-ink-dark/50 dark:hover:text-vermilion disabled:opacity-40"
                      >
                        {isBusy ? (
                          <Loader2 size={14} className="animate-spin" />
                        ) : (
                          <Trash2 size={14} />
                        )}
                      </button>
                    </div>
                  </div>

                  {/* In-page Delete Confirmation */}
                  {isConfirmingDelete && (
                    <div className="kotoba-reveal flex flex-wrap items-center justify-between gap-2 rounded bg-vermilion/10 border border-vermilion/30 px-3 py-2 text-xs">
                      <span className="text-ink dark:text-ink-dark flex items-center gap-1.5">
                        <AlertTriangle size={13} className="text-vermilion shrink-0" />
                        ยืนยันการลบชุด “{pack.name}” ({pack.entryCount.toLocaleString()} คำ)?
                      </span>
                      <div className="flex items-center gap-1.5">
                        <button
                          type="button"
                          disabled={isBusy}
                          onClick={() => void handleDeletePack(pack.packId)}
                          className="kotoba-btn focus-ring text-xs font-medium bg-vermilion text-white rounded px-2.5 py-1 hover:opacity-90 disabled:opacity-50"
                        >
                          ยืนยันลบ
                        </button>
                        <button
                          type="button"
                          disabled={isBusy}
                          onClick={() => setConfirmDeleteId(null)}
                          className="kotoba-btn focus-ring text-xs text-ink-soft dark:text-ink-dark/70 rounded px-2 py-1"
                        >
                          ยกเลิก
                        </button>
                      </div>
                    </div>
                  )}
                </div>
              );
            })
          )}
        </div>

        {/* Offline Test Lookup Box */}
        <div className="px-5 py-3.5 border-t border-line dark:border-line-dark bg-surface/40 dark:bg-surface-dark/30 space-y-2 rounded-b-xl">
          <p className="text-xs font-medium text-ink dark:text-ink-dark">
            ทดสอบค้นหาแบบออฟไลน์ (0 Token)
          </p>
          {!isDictEnabledNow ? (
            <p className="text-xs text-ink-soft dark:text-ink-dark/60">
              พจนานุกรมในเครื่องถูกปิดใช้งานอยู่ กรุณาเปิดใช้งานในหน้าตั้งค่าก่อนทดสอบค้นหา
            </p>
          ) : (
            <>
              <form onSubmit={(e) => void handleTestLookup(e)} className="flex gap-2">
                <div className="relative flex-1">
                  <Search
                    size={13}
                    className="absolute left-2.5 top-1/2 -translate-y-1/2 text-ink-soft dark:text-ink-dark/50 pointer-events-none"
                  />
                  <input
                    type="text"
                    value={testQuery}
                    onChange={(e) => setTestQuery(e.target.value)}
                    placeholder="ลองพิมพ์ เช่น 食べなかった, 帰った, はし, いる..."
                    className="focus-ring w-full rounded border border-line dark:border-line-dark bg-paper dark:bg-paper-dark pl-8 pr-3 py-1.5 text-xs text-ink dark:text-ink-dark placeholder:text-ink-soft/60"
                  />
                </div>
                <button
                  type="submit"
                  disabled={testResult.status === "loading" || !testQuery.trim()}
                  className="kotoba-btn focus-ring shrink-0 inline-flex items-center gap-1 text-xs font-medium bg-ai-600 hover:bg-ai-700 text-white rounded px-3 py-1.5 disabled:opacity-50"
                >
                  {testResult.status === "loading" ? (
                    <Loader2 size={12} className="animate-spin" />
                  ) : (
                    <Search size={12} />
                  )}
                  ทดสอบค้นหา
                </button>
              </form>

              {testResult.status === "hit" && (
                <div className="kotoba-reveal rounded border border-indigo-400/40 bg-indigo-500/5 px-3 py-2 text-xs space-y-1">
                  <div className="flex flex-wrap items-center justify-between gap-1.5">
                    <span className="font-medium text-ink dark:text-ink-dark">
                      {testResult.queried}
                      {testResult.reading && testResult.reading !== testResult.queried
                        ? ` (${testResult.reading})`
                        : ""}
                    </span>
                    <span className="text-[10px] text-indigo-700 dark:text-indigo-300">
                      พบใน: {testResult.packName}
                    </span>
                  </div>
                  <p className="text-sm font-medium text-ink dark:text-ink-dark">
                    {testResult.translatedText}
                  </p>
                  {testResult.deinflectionPill && (
                    <p className="text-[11px] text-indigo-700 dark:text-indigo-300">
                      {testResult.deinflectionPill}
                    </p>
                  )}
                  {testResult.coverageHint && (
                    <p className="text-[11px] text-ink-soft dark:text-ink-dark/60">
                      {testResult.coverageHint}
                    </p>
                  )}
                </div>
              )}

              {testResult.status === "miss" && (
                <p className="text-xs text-ink-soft dark:text-ink-dark/60">
                  ไม่พบ “{testResult.queried}” ในชุดพจนานุกรมที่เปิดใช้งาน (ระบบจะส่งให้ Gemini แปลตามปกติ)
                </p>
              )}

              {testResult.status === "error" && (
                <p className="text-xs text-vermilion">ไม่สามารถทดสอบค้นหาได้ในขณะนี้</p>
              )}
            </>
          )}
        </div>
      </div>
    </div>,
    document.body
  );
}
