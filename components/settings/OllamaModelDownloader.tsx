"use client";

import { useEffect, useRef, useState } from "react";
import {
  AlertTriangle,
  Check,
  CheckCircle2,
  Download,
  ExternalLink,
  Loader2,
  RefreshCw,
  Sparkles,
  X,
} from "lucide-react";
import {
  formatOllamaPullBytes,
  isOllamaModelInstalled,
  OLLAMA_DOWNLOAD_URL,
  OLLAMA_MODEL_CATALOG,
  type OllamaPullSseEvent,
} from "@/lib/ollama-models";
import { createSseEventParser } from "@/lib/screen-translator-stream";
import { openGuideExternalUrl } from "@/lib/user-guide-content";
import type { LocalAiPreset } from "@/lib/local-ai-settings";
import type { SystemHardwareInfo } from "@/lib/local-ai-ui";

interface OllamaModelDownloaderProps {
  baseUrl: string;
  preset: LocalAiPreset;
  selectedModel: string;
  installedModels: string[];
  ollamaConnected: boolean | null;
  hardwareInfo: SystemHardwareInfo | null;
  onModelInstalled: (modelId: string) => Promise<void> | void;
  onSelectModel: (modelId: string) => void;
  onRecheckConnection: () => void;
}

interface ActiveDownloadState {
  modelId: string;
  statusThai: string;
  percent: number | null;
  completed: number | null;
  total: number | null;
}

export default function OllamaModelDownloader({
  baseUrl,
  preset,
  selectedModel,
  installedModels,
  ollamaConnected,
  onModelInstalled,
  onSelectModel,
  onRecheckConnection,
}: OllamaModelDownloaderProps) {
  const [activeDownload, setActiveDownload] = useState<ActiveDownloadState | null>(null);
  const [feedback, setFeedback] = useState<{ ok: boolean; text: string } | null>(null);
  const abortRef = useRef<AbortController | null>(null);

  useEffect(() => {
    return () => {
      abortRef.current?.abort();
      abortRef.current = null;
    };
  }, []);

  if (preset === "lmstudio") {
    return (
      <div className="mt-3 rounded-lg border border-line/80 dark:border-line-dark bg-surface/60 dark:bg-surface-dark/50 px-3 py-2.5 text-[11px] text-ink-soft dark:text-ink-dark/65 leading-relaxed">
        สำหรับ <strong>LM Studio</strong>: ค้นหาและกดโหลดโมเดล{" "}
        <code className="font-mono">Qwen2.5-7B-Instruct</code> ในแท็บ Search ของโปรแกรม LM Studio
        จากนั้นเปิดแท็บ <strong>Developer</strong> แล้วกด <strong>Start Server</strong>{" "}
        (หรือสลับ Preset เป็น <strong>Ollama</strong> เพื่อกดดาวน์โหลดโมเดลใน Kotoba ได้ใน 1 คลิก)
      </div>
    );
  }

  function handleCancelDownload() {
    if (abortRef.current) {
      abortRef.current.abort();
      abortRef.current = null;
    }
    setActiveDownload(null);
    setFeedback({ ok: false, text: "ยกเลิกการดาวน์โหลดโมเดลแล้ว" });
  }

  async function handleDownloadModel(modelId: string) {
    if (activeDownload) return;
    const controller = new AbortController();
    abortRef.current = controller;

    setFeedback(null);
    setActiveDownload({
      modelId,
      statusThai: "กำลังเชื่อมต่อ Ollama...",
      percent: null,
      completed: null,
      total: null,
    });

    let completedSuccessfully = false;
    let errorMessage: string | null = null;

    try {
      const res = await fetch("/api/local-llm/pull", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          baseUrl: baseUrl.trim() || "http://127.0.0.1:11434",
          model: modelId,
        }),
        signal: controller.signal,
      });

      if (!res.ok || !res.body) {
        const errJson = await res.json().catch(() => null);
        throw new Error(
          errJson?.error?.message ||
            "ไม่พบเซิร์ฟเวอร์ Ollama ในเครื่อง (กรุณาติดตั้งและเปิดโปรแกรม Ollama ก่อนกดดาวน์โหลด)"
        );
      }

      const reader = res.body.getReader();
      const decoder = new TextDecoder("utf-8");

      const parser = createSseEventParser((raw) => {
        try {
          const ev = JSON.parse(raw) as OllamaPullSseEvent;
          if (ev.type === "progress") {
            setActiveDownload((prev) =>
              prev
                ? {
                    ...prev,
                    statusThai: ev.statusThai,
                    percent: ev.percent ?? prev.percent,
                    completed: ev.completed ?? prev.completed,
                    total: ev.total ?? prev.total,
                  }
                : null
            );
          } else if (ev.type === "done") {
            completedSuccessfully = true;
          } else if (ev.type === "error") {
            errorMessage = ev.message;
          }
        } catch {
          /* ignore malformed event */
        }
      });

      try {
        while (true) {
          const { value, done } = await reader.read();
          if (done) break;
          if (value) parser.push(decoder.decode(value, { stream: true }));
        }
        parser.push(decoder.decode());
        parser.flush();
      } finally {
        reader.releaseLock();
      }

      if (errorMessage) {
        throw new Error(errorMessage);
      }

      if (completedSuccessfully) {
        setActiveDownload(null);
        await onModelInstalled(modelId);
        setFeedback({
          ok: true,
          text: `ดาวน์โหลด ${modelId} เสร็จสมบูรณ์และตั้งเป็นโมเดลหลักให้เรียบร้อยแล้ว!`,
        });
      }
    } catch (err) {
      if (controller.signal.aborted) return;
      setFeedback({
        ok: false,
        text: err instanceof Error ? err.message : "ดาวน์โหลดโมเดลไม่สำเร็จ",
      });
    } finally {
      if (abortRef.current === controller) {
        abortRef.current = null;
      }
      setActiveDownload(null);
    }
  }

  return (
    <div className="mt-3 rounded-lg border border-ai-200/80 dark:border-ai-700/60 bg-ai-50/35 dark:bg-ai-700/10 p-3 space-y-3">
      {/* Header */}
      <div className="flex flex-wrap items-center justify-between gap-2">
        <p className="text-xs font-semibold text-ink dark:text-ink-dark flex items-center gap-1.5">
          <Sparkles size={13} className="text-ai-600 dark:text-ai-300" />
          ดาวน์โหลดโมเดล Ollama ใน Kotoba
        </p>

        <a
          href={OLLAMA_DOWNLOAD_URL}
          target="_blank"
          rel="noopener noreferrer"
          onClick={(e) => {
            const api = typeof window !== "undefined" ? window.electronAPI : undefined;
            if (openGuideExternalUrl(OLLAMA_DOWNLOAD_URL, api)) {
              e.preventDefault();
            }
          }}
          className="kotoba-btn focus-ring inline-flex items-center gap-1 rounded border border-line dark:border-line-dark bg-paper dark:bg-paper-dark px-2.5 py-1 text-[11px] font-medium text-ink dark:text-ink-dark hover:border-ai-400 shrink-0"
        >
          <span>ดาวน์โหลด Ollama</span>
          <ExternalLink size={11} />
        </a>
      </div>

      {/* Ollama Offline Helper Banner */}
      {ollamaConnected === false && (
        <div className="rounded-md border border-amber-500/40 bg-amber-500/10 px-3 py-2 text-[11px] text-ink dark:text-ink-dark flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-start gap-1.5 min-w-0 flex-1">
            <AlertTriangle size={13} className="text-amber-600 dark:text-amber-400 shrink-0 mt-0.5" />
            <span>
              ยังไม่พบ Ollama ทำงานในเครื่อง — กด <strong>ดาวน์โหลด Ollama</strong>{" "}
              ติดตั้งและเปิดแอปให้เสร็จ แล้วกดตรวจสอบอีกครั้ง
            </span>
          </div>
          <button
            type="button"
            onClick={onRecheckConnection}
            className="kotoba-btn focus-ring inline-flex items-center gap-1 rounded bg-paper dark:bg-paper-dark border border-amber-500/40 px-2.5 py-1 text-[11px] font-medium text-ink dark:text-ink-dark hover:bg-amber-500/15 shrink-0"
          >
            <RefreshCw size={11} />
            ตรวจใหม่อีกครั้ง
          </button>
        </div>
      )}

      {/* Active Download Progress Bar */}
      {activeDownload && (
        <div className="rounded-lg border border-ai-300 dark:border-ai-600 bg-paper dark:bg-paper-dark p-3 space-y-2 text-xs">
          <div className="flex items-center justify-between gap-2">
            <div className="flex items-center gap-1.5 min-w-0">
              <Loader2 size={13} className="animate-spin text-ai-600 dark:text-ai-300 shrink-0" />
              <span className="font-semibold text-ink dark:text-ink-dark truncate">
                {activeDownload.modelId}
              </span>
              <span className="text-[11px] text-ink-soft dark:text-ink-dark/65 truncate">
                · {activeDownload.statusThai}
              </span>
            </div>
            <button
              type="button"
              onClick={handleCancelDownload}
              className="kotoba-btn focus-ring inline-flex items-center gap-1 rounded border border-line dark:border-line-dark px-2 py-0.5 text-[11px] text-ink-soft hover:text-vermilion shrink-0"
            >
              <X size={11} />
              ยกเลิก
            </button>
          </div>

          <div className="h-2 w-full rounded-full bg-surface dark:bg-surface-dark overflow-hidden">
            <div
              className="h-full bg-ai-600 dark:bg-ai-400 transition-all duration-300"
              style={{ width: `${activeDownload.percent ?? 8}%` }}
            />
          </div>

          <div className="flex items-center justify-between text-[11px] font-mono text-ink-soft dark:text-ink-dark/65">
            <span>
              {activeDownload.completed !== null && activeDownload.total !== null
                ? `${formatOllamaPullBytes(activeDownload.completed)} / ${formatOllamaPullBytes(activeDownload.total)}`
                : "กำลังดึงข้อมูลจาก Ollama..."}
            </span>
            <span>{activeDownload.percent !== null ? `${activeDownload.percent}%` : "..."}</span>
          </div>
        </div>
      )}

      {/* Feedback Banner */}
      {feedback && (
        <div
          className={`kotoba-reveal flex items-start justify-between gap-2 rounded border px-2.5 py-2 text-xs ${
            feedback.ok
              ? "border-emerald-500/40 bg-emerald-500/10 text-emerald-800 dark:text-emerald-200"
              : "border-vermilion/35 bg-vermilion/10 text-vermilion"
          }`}
        >
          <span className="flex items-start gap-1.5">
            {feedback.ok ? (
              <CheckCircle2 size={13} className="shrink-0 mt-0.5" />
            ) : (
              <AlertTriangle size={13} className="shrink-0 mt-0.5" />
            )}
            <span>{feedback.text}</span>
          </span>
          <button
            type="button"
            onClick={() => setFeedback(null)}
            aria-label="ปิดข้อความแจ้งเตือน"
            className="p-0.5 opacity-70 hover:opacity-100"
          >
            <X size={12} />
          </button>
        </div>
      )}

      {/* Model Catalog Grid (neutral cards with explicit PC spec per model) */}
      <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
        {OLLAMA_MODEL_CATALOG.map((model) => {
          const installed = isOllamaModelInstalled(model.id, installedModels);
          const isSelected =
            installed && selectedModel.trim().toLowerCase() === model.id.toLowerCase();
          const isDownloadingThis = activeDownload?.modelId === model.id;

          return (
            <div
              key={model.id}
              className="rounded-lg border border-line dark:border-line-dark bg-paper dark:bg-paper-dark p-3 flex flex-col justify-between gap-2.5"
            >
              <div className="space-y-1.5">
                <div className="flex flex-wrap items-baseline justify-between gap-x-2 gap-y-0.5">
                  <div className="flex flex-wrap items-baseline gap-1.5">
                    <span className="text-xs font-semibold text-ink dark:text-ink-dark">
                      {model.label}
                    </span>
                    <code className="font-mono text-[11px] text-ai-700 dark:text-ai-200">
                      {model.id}
                    </code>
                  </div>
                  <span className="font-mono text-[10px] text-ink-soft dark:text-ink-dark/55 shrink-0">
                    {model.sizeLabel}
                  </span>
                </div>

                <span className="inline-flex items-center rounded bg-surface dark:bg-surface-dark border border-line dark:border-line-dark px-2 py-0.5 text-[10px] font-medium text-ink dark:text-ink-dark">
                  {model.specLabel}
                </span>

                <p className="text-[11px] text-ink-soft dark:text-ink-dark/65 leading-snug">
                  {model.description}
                </p>
              </div>

              <div className="pt-1 border-t border-line/60 dark:border-line-dark/60">
                {isSelected ? (
                  <span className="w-full inline-flex items-center justify-center gap-1 rounded bg-emerald-500/15 text-emerald-700 dark:text-emerald-300 px-2.5 py-1.5 text-[11px] font-medium">
                    <Check size={12} />
                    กำลังใช้งาน
                  </span>
                ) : installed ? (
                  <button
                    type="button"
                    disabled={Boolean(activeDownload)}
                    onClick={() => onSelectModel(model.id)}
                    className="kotoba-btn focus-ring w-full inline-flex items-center justify-center gap-1 rounded border border-emerald-500/40 bg-emerald-500/10 text-emerald-700 dark:text-emerald-300 hover:bg-emerald-500/20 px-2.5 py-1.5 text-[11px] font-medium disabled:opacity-45"
                  >
                    <Check size={12} />
                    ติดตั้งแล้ว · เลือกใช้
                  </button>
                ) : (
                  <button
                    type="button"
                    disabled={Boolean(activeDownload)}
                    onClick={() => void handleDownloadModel(model.id)}
                    className="kotoba-btn focus-ring w-full inline-flex items-center justify-center gap-1.5 rounded border border-ai-300 dark:border-ai-600 bg-ai-50/50 dark:bg-ai-700/20 text-ai-700 dark:text-ai-200 hover:bg-ai-600 hover:text-white hover:border-ai-600 px-2.5 py-1.5 text-[11px] font-medium transition-colors disabled:opacity-45"
                  >
                    {isDownloadingThis ? (
                      <Loader2 size={12} className="animate-spin" />
                    ) : (
                      <Download size={12} />
                    )}
                    {isDownloadingThis ? "กำลังโหลด..." : "ดาวน์โหลด (1 คลิก)"}
                  </button>
                )}
              </div>
            </div>
          );
        })}
      </div>
    </div>
  );
}
