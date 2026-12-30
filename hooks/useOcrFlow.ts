"use client";

import { useEffect, useRef, useState, useCallback } from "react";
import { useRouter } from "next/navigation";
import { TranslationResult, FlashcardEntry, SavedTextEntry } from "@/lib/types";
import {
  addFlashcard,
  getSavedTexts,
  normalizeLookupText,
  saveSavedText,
  saveVocabulary,
  TRANSLATION_CACHE_PROMPT_VERSION,
  type TranslationCacheKeyParams,
} from "@/lib/storage";
import {
  getCachedTranslationAsync,
  setCachedTranslationAsync,
} from "@/lib/translation-cache-db";
import type { DictionaryHitMeta } from "@/lib/dictionary-types";
import {
  ensureStarterSeeded,
  getDictionaryEnabled,
  lookupLocalDictionaryAsync,
  recordDictionaryHit,
} from "@/lib/dictionary-db";
import { buildDictionaryHitView } from "@/lib/dictionary-ui";
import {
  getLocalSourceLookupPolicy,
  resolveCacheWriteParams,
  resolveLocalTranslationLookupAsync,
} from "@/lib/translation-lookup";
import { getLocalAiSettings } from "@/lib/local-ai-settings";
import {
  getCloudAiSettings,
  getCloudProviderDisplayName,
  type NonGeminiCloudProviderId,
} from "@/lib/cloud-ai-settings";
import {
  buildTranslateRequestPayload,
  extractCloudFromCacheKey,
  extractModelFromCacheKey,
  resolveLocalAiRouting,
  type CloudRouteConfig,
  type RequestedTranslationProvider,
  type TranslationDisplaySource,
} from "@/lib/local-ai-ui";
import { generateId } from "@/lib/id";
import { TranslationData, TranslationDataSchema } from "@/lib/schemas";
import {
  computeBlobFingerprint,
  computeCanvasFingerprint,
} from "@/lib/image-hash";
import {
  preprocessCanvasForOcr,
  preprocessImageFileForOcr,
} from "@/lib/ocr-image-preprocess";
import {
  lookupWebOcrCacheAsync,
  storeWebOcrCacheAsync,
} from "@/lib/ocr-cache-db";
import { cleanOcrText, getOcrAutoCleanEnabled } from "@/lib/ocr-text-cleaner";
import {
  DEFAULT_KEYBINDS,
  getKeybinds,
  isEditableEventTarget,
  isKeybindRecordingActive,
  isMouseAccelerator,
  matchesKeyboardEvent,
  matchesMouseEvent,
  saveKeybinds,
  subscribeKeybinds,
} from "@/lib/keybinds";

export type OcrMode = "screen" | "upload" | "extractor";
export type OcrSavedTextFeedback = "created" | "updated-filled" | "updated-unchanged" | null;

export interface ElectronOcrJobMeta {
  jobId: string;
  engine: "windows" | "gemini";
  durationMs?: number;
  hasRetainedCrop: boolean;
  fromCache?: boolean;
  cacheMatchType?: "exact" | "perceptual";
}

export interface OcrCleanupState {
  rawText: string;
  cleanedText: string;
  summaryLabel: string;
  source: "auto" | "ai";
  isRestored: boolean;
  providerLabel?: string;
}

// Survives React Strict Mode double-mount and /ocr -> /translation -> /ocr roundtrips
// so a completed/errored Electron OcrJob ID is never re-applied twice.
const MAX_TRACKED_JOB_IDS = 50;
const handledElectronOcrJobIds = new Set<string>();
const attachedElectronOcrJobIds = new Set<string>();

function trackJobId(set: Set<string>, id: string): void {
  if (set.has(id)) return;
  if (set.size >= MAX_TRACKED_JOB_IDS) {
    const oldest = set.values().next().value;
    if (oldest !== undefined) set.delete(oldest);
  }
  set.add(id);
}

export function useOcrFlow() {
  const router = useRouter();
  const [mode, setMode] = useState<OcrMode>("screen");

  // Extracted / typed text
  const [text, setText] = useState("");
  const [copied, setCopied] = useState(false);
  const [copiedTranslation, setCopiedTranslation] = useState(false);

  // Screen capture & Region Selection states
  const [screenCanvas, setScreenCanvas] = useState<HTMLCanvasElement | null>(null);
  const screenCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const [isCapturingScreen, setIsCapturingScreen] = useState(false);
  const [isOcrLoading, setIsOcrLoading] = useState(false);
  const [ocrError, setOcrError] = useState<string | null>(null);
  const [lastElectronJobMeta, setLastElectronJobMeta] = useState<ElectronOcrJobMeta | null>(null);
  const ocrRequestIdRef = useRef(0);
  const ocrAbortControllerRef = useRef<AbortController | null>(null);
  const activeElectronJobIdRef = useRef<string | null>(null);
  const isMountedRef = useRef(true);
  const mountGenerationRef = useRef(0);

  // Modal popup for OCR result
  const [modalText, setModalText] = useState<string | null>(null);
  const [captureShortcut, setCaptureShortcut] = useState<string>(DEFAULT_KEYBINDS.captureScreen);

  // OCR Cleanup & AI Proofread state
  const [ocrCleanup, setOcrCleanup] = useState<OcrCleanupState | null>(null);
  const [isProofreading, setIsProofreading] = useState(false);
  const [aiProofreadError, setAiProofreadError] = useState<string | null>(null);
  const [aiProofreadNote, setAiProofreadNote] = useState<string | null>(null);
  const proofreadAbortControllerRef = useRef<AbortController | null>(null);
  const proofreadNoteTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  // Upload Image states
  const [imageFile, setImageFile] = useState<File | null>(null);
  const [imagePreview, setImagePreview] = useState<string | null>(null);
  const [isDragOver, setIsDragOver] = useState(false);
  const fileInputRef = useRef<HTMLInputElement>(null);

  // Direct Translation on this page (if user chooses to translate here)
  const [translating, setTranslating] = useState(false);
  const [translateError, setTranslateError] = useState<string | null>(null);
  const [translationData, setTranslationData] = useState<TranslationData | null>(null);
  const [translationSource, setTranslationSource] = useState<TranslationDisplaySource | null>(null);
  const [localAiModel, setLocalAiModel] = useState<string | null>(null);
  const [cloudAiInfo, setCloudAiInfo] = useState<{
    preset: NonGeminiCloudProviderId;
    model: string;
  } | null>(null);
  const [retryGeminiParams, setRetryGeminiParams] = useState<TranslationCacheKeyParams | null>(null);
  const [dictionaryMeta, setDictionaryMeta] = useState<DictionaryHitMeta | null>(null);
  const [vocabResult, setVocabResult] = useState<TranslationResult | null>(null);
  const [savedCard, setSavedCard] = useState(false);
  const [savedTextFeedback, setSavedTextFeedback] = useState<OcrSavedTextFeedback>(null);
  const [pendingDupCard, setPendingDupCard] = useState<FlashcardEntry | null>(null);
  const directTranslateRequestIdRef = useRef(0);
  const directTranslateAbortControllerRef = useRef<AbortController | null>(null);
  const lastDirectTranslateParamsRef = useRef<TranslationCacheKeyParams | null>(null);
  const savedTextTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const savedCardTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const applyExtractedOcrText = useCallback((rawExtracted: string) => {
    setAiProofreadError(null);
    setAiProofreadNote(null);
    if (getOcrAutoCleanEnabled()) {
      const cleaned = cleanOcrText(rawExtracted);
      if (cleaned.changed) {
        setOcrCleanup({
          rawText: rawExtracted,
          cleanedText: cleaned.cleanedText,
          summaryLabel: cleaned.summaryLabel || "ปรับข้อความอัตโนมัติ",
          source: "auto",
          isRestored: false,
        });
        setText(cleaned.cleanedText);
        setModalText(cleaned.cleanedText);
        return;
      }
    }
    setOcrCleanup(null);
    setText(rawExtracted);
    setModalText(rawExtracted);
  }, []);

  const handleRestoreRawOcrText = useCallback(() => {
    setOcrCleanup((prev) => {
      if (!prev || prev.isRestored) return prev;
      setText(prev.rawText);
      setModalText((cur) => (cur !== null ? prev.rawText : cur));
      return { ...prev, isRestored: true };
    });
  }, []);

  const handleReapplyOcrCleanup = useCallback(() => {
    setOcrCleanup((prev) => {
      if (!prev || !prev.isRestored) return prev;
      setText(prev.cleanedText);
      setModalText((cur) => (cur !== null ? prev.cleanedText : cur));
      return { ...prev, isRestored: false };
    });
  }, []);

  const handleAiProofreadOcrText = useCallback(
    async (overrideText?: string) => {
      const input = (overrideText ?? text).trim();
      if (!input || isProofreading) return;

      if (proofreadAbortControllerRef.current) {
        proofreadAbortControllerRef.current.abort();
      }
      const controller = new AbortController();
      proofreadAbortControllerRef.current = controller;

      setIsProofreading(true);
      setAiProofreadError(null);
      setAiProofreadNote(null);

      try {
        const routing = resolveLocalAiRouting(getLocalAiSettings(), {
          cloudSettings: getCloudAiSettings(),
        });
        const payload: Record<string, unknown> = {
          text: input,
          provider: routing.provider,
        };
        if (routing.provider === "local" && routing.localConfig) {
          payload.localConfig = routing.localConfig;
        } else if (routing.provider === "cloud" && routing.cloudConfig) {
          payload.cloudConfig = routing.cloudConfig;
        }

        const res = await fetch("/api/ocr/clean", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(payload),
          signal: controller.signal,
        });

        const data = await res.json();
        if (!isMountedRef.current || controller.signal.aborted) return;

        if (!res.ok || !data?.success) {
          throw new Error(data?.error?.message || "ตรวจแก้ข้อความด้วย AI ไม่สำเร็จ");
        }

        const nextText = typeof data.cleanedText === "string" ? data.cleanedText.trim() : "";
        if (!nextText) {
          throw new Error("ผลลัพธ์การตรวจแก้ข้อความว่างเปล่า");
        }

        const providerLabel =
          data.provider === "local"
            ? "Local AI (0 Token)"
            : data.provider === "cloud" && data.cloudPreset
              ? getCloudProviderDisplayName(data.cloudPreset)
              : "Gemini AI";

        if (data.changed && nextText !== input) {
          setOcrCleanup({
            rawText: input,
            cleanedText: nextText,
            summaryLabel:
              typeof data.changesSummary === "string" && data.changesSummary.trim()
                ? data.changesSummary.trim()
                : "แก้คำที่สแกนเพี้ยนเรียบร้อย",
            source: "ai",
            isRestored: false,
            providerLabel,
          });
          setText(nextText);
          setModalText((cur) => (cur !== null ? nextText : cur));
        } else {
          setAiProofreadNote(`ตรวจแล้ว (${providerLabel}): ไม่พบคำสแกนเพี้ยน`);
          if (proofreadNoteTimerRef.current) clearTimeout(proofreadNoteTimerRef.current);
          proofreadNoteTimerRef.current = setTimeout(() => {
            if (isMountedRef.current) setAiProofreadNote(null);
            proofreadNoteTimerRef.current = null;
          }, 3500);
        }
      } catch (err) {
        if (!isMountedRef.current || controller.signal.aborted) return;
        setAiProofreadError(
          err instanceof Error ? err.message : "เกิดข้อผิดพลาดในการตรวจแก้ข้อความด้วย AI"
        );
      } finally {
        if (proofreadAbortControllerRef.current === controller) {
          proofreadAbortControllerRef.current = null;
          if (isMountedRef.current) {
            setIsProofreading(false);
          }
        }
      }
    },
    [text, isProofreading]
  );

  // Detect Electron environment after mount (avoids SSR/client hydration mismatch)
  const [isElectron, setIsElectron] = useState(false);
  useEffect(() => {
    setIsElectron(!!window.electronAPI?.isElectron);
    try {
      if (getDictionaryEnabled()) {
        void ensureStarterSeeded().catch(() => {});
      }
    } catch {
      // Never throw or block rendering if storage/IndexedDB is unavailable.
    }
  }, []);

  // -------------------------------------------------------------
  // 1. Screen Capture API Implementation
  // -------------------------------------------------------------

  const releaseCanvasResource = useCallback((canvas: HTMLCanvasElement | null | undefined) => {
    if (!canvas) return;
    const ctx = canvas.getContext("2d");
    if (ctx) {
      ctx.clearRect(0, 0, canvas.width, canvas.height);
    }
    canvas.width = 0;
    canvas.height = 0;
  }, []);

  const clearScreenCanvas = useCallback(() => {
    if (screenCanvasRef.current) {
      releaseCanvasResource(screenCanvasRef.current);
      screenCanvasRef.current = null;
    }
    setScreenCanvas((prev) => {
      releaseCanvasResource(prev);
      return null;
    });
  }, [releaseCanvasResource]);

  useEffect(() => {
    isMountedRef.current = true;
    const generation = ++mountGenerationRef.current;
    const isUnmountedGeneration = () =>
      !isMountedRef.current && mountGenerationRef.current === generation;

    return () => {
      isMountedRef.current = false;
      if (screenCanvasRef.current) {
        releaseCanvasResource(screenCanvasRef.current);
        screenCanvasRef.current = null;
      }
      queueMicrotask(() => {
        if (!isUnmountedGeneration()) {
          return;
        }
        ocrRequestIdRef.current += 1;
        if (ocrAbortControllerRef.current) {
          ocrAbortControllerRef.current.abort();
          ocrAbortControllerRef.current = null;
        }
      });
    };
  }, [releaseCanvasResource]);

  const beginOcrRequest = useCallback(() => {
    if (ocrAbortControllerRef.current) {
      ocrAbortControllerRef.current.abort();
      ocrAbortControllerRef.current = null;
    }
    if (activeElectronJobIdRef.current) {
      activeElectronJobIdRef.current = null;
      if (typeof window !== "undefined" && window.electronAPI?.cancelOcrJob) {
        void window.electronAPI.cancelOcrJob();
      }
    }
    const requestId = ++ocrRequestIdRef.current;
    const controller = new AbortController();
    ocrAbortControllerRef.current = controller;
    return { requestId, controller };
  }, []);

  const isCurrentOcrRequest = useCallback(
    (requestId: number, controller: AbortController) => {
      return (
        isMountedRef.current &&
        ocrRequestIdRef.current === requestId &&
        ocrAbortControllerRef.current === controller &&
        !controller.signal.aborted
      );
    },
    []
  );

  const cancelActiveOcrRequest = useCallback((resetUiState = true) => {
    ocrRequestIdRef.current += 1;
    if (ocrAbortControllerRef.current) {
      ocrAbortControllerRef.current.abort();
      ocrAbortControllerRef.current = null;
    }
    if (activeElectronJobIdRef.current) {
      activeElectronJobIdRef.current = null;
      if (typeof window !== "undefined" && window.electronAPI?.cancelOcrJob) {
        void window.electronAPI.cancelOcrJob();
      }
    }
    if (resetUiState && isMountedRef.current) {
      setIsOcrLoading(false);
    }
  }, []);

  function isAbortError(err: unknown, controller: AbortController): boolean {
    return (
      controller.signal.aborted ||
      (err instanceof DOMException && err.name === "AbortError") ||
      (err instanceof Error && err.name === "AbortError")
    );
  }

  const startScreenCapture = useCallback(async () => {
    if (isCapturingScreen || isOcrLoading || screenCanvas) return;

    // ── Electron path: use native desktopCapturer overlay ────────
    if (typeof window !== "undefined" && window.electronAPI?.isElectron) {
      setOcrError(null);
      await window.electronAPI.triggerCapture();
      return;
    }

    // ── Browser path: getDisplayMedia ────────────────────────────
    if (typeof navigator === "undefined" || !navigator.mediaDevices?.getDisplayMedia) {
      setOcrError("เบราว์เซอร์นี้ไม่รองรับ Screen Capture API กรุณาใช้การอัปโหลดรูปภาพแทน");
      return;
    }

    setOcrError(null);
    setIsCapturingScreen(true);

    let stream: MediaStream | null = null;
    let video: HTMLVideoElement | null = null;
    try {
      stream = await navigator.mediaDevices.getDisplayMedia({
        video: {
          displaySurface: "monitor",
        },
        audio: false,
      });

      video = document.createElement("video");
      video.srcObject = stream;
      video.muted = true;
      video.playsInline = true;

      await new Promise<void>((resolve, reject) => {
        video!.onloadedmetadata = async () => {
          try {
            await video!.play();
            resolve();
          } catch (err) {
            reject(err);
          }
        };
        video!.onerror = () => reject(new Error("ไม่สามารถเปิดสตรีมหน้าจอได้"));
      });

      await new Promise((r) => setTimeout(r, 120));

      const canvas = document.createElement("canvas");
      canvas.width = video.videoWidth;
      canvas.height = video.videoHeight;
      const ctx = canvas.getContext("2d");
      if (!ctx) {
        releaseCanvasResource(canvas);
        throw new Error("ไม่สามารถสร้าง Canvas Context ได้");
      }

      ctx.drawImage(video, 0, 0, canvas.width, canvas.height);

      stream.getTracks().forEach((track) => track.stop());
      video.pause();
      video.srcObject = null;
      video = null;

      if (screenCanvasRef.current && screenCanvasRef.current !== canvas) {
        releaseCanvasResource(screenCanvasRef.current);
      }
      screenCanvasRef.current = canvas;
      setScreenCanvas(canvas);
    } catch (err) {
      if (err instanceof DOMException && err.name === "NotAllowedError") {
        // Soft cancel, no scary error
      } else {
        const msg = err instanceof Error ? err.message : "ไม่สามารถจับภาพหน้าจอได้";
        setOcrError(msg);
      }
    } finally {
      if (stream) {
        stream.getTracks().forEach((track) => track.stop());
      }
      if (video) {
        video.onloadedmetadata = null;
        video.onerror = null;
        video.pause();
        video.srcObject = null;
      }
      setIsCapturingScreen(false);
    }
  }, [isCapturingScreen, isOcrLoading, releaseCanvasResource, screenCanvas]);

  const resetDirectTranslationState = useCallback(() => {
    directTranslateRequestIdRef.current += 1;
    if (directTranslateAbortControllerRef.current) {
      directTranslateAbortControllerRef.current.abort();
      directTranslateAbortControllerRef.current = null;
    }
    if (savedTextTimerRef.current) {
      clearTimeout(savedTextTimerRef.current);
      savedTextTimerRef.current = null;
    }
    if (savedCardTimerRef.current) {
      clearTimeout(savedCardTimerRef.current);
      savedCardTimerRef.current = null;
    }
    lastDirectTranslateParamsRef.current = null;
    setTranslating(false);
    setTranslateError(null);
    setTranslationData(null);
    setTranslationSource(null);
    setLocalAiModel(null);
    setCloudAiInfo(null);
    setRetryGeminiParams(null);
    setDictionaryMeta(null);
    setVocabResult(null);
    setPendingDupCard(null);
    setSavedTextFeedback(null);
    setSavedCard(false);
  }, []);

  // -------------------------------------------------------------
  // 1b. Electron IPC: attach to main-owned OcrJob
  // -------------------------------------------------------------

  useEffect(() => {
    const api = typeof window !== "undefined" ? window.electronAPI : undefined;
    if (!api?.getCurrentOcrJob || !api?.onOcrJobUpdated) return;

    const applyJobSnapshot = (job: DesktopOcrJobSnapshot | null) => {
      if (!job || !isMountedRef.current) return;

      if (job.status === "running") {
        ocrRequestIdRef.current += 1;
        if (ocrAbortControllerRef.current) {
          ocrAbortControllerRef.current.abort();
          ocrAbortControllerRef.current = null;
        }
        if (!attachedElectronOcrJobIds.has(job.id)) {
          trackJobId(attachedElectronOcrJobIds, job.id);
          api.notifyOcrPerf?.("renderer_attached");
        }
        activeElectronJobIdRef.current = job.id;
        setLastElectronJobMeta((prev) =>
          prev ? { ...prev, fromCache: false, cacheMatchType: undefined } : prev
        );
        setIsOcrLoading(true);
        setOcrError(null);
        return;
      }

      if (handledElectronOcrJobIds.has(job.id)) {
        if (activeElectronJobIdRef.current === job.id) {
          activeElectronJobIdRef.current = null;
          setIsOcrLoading(false);
        }
        return;
      }

      if (!attachedElectronOcrJobIds.has(job.id)) {
        trackJobId(attachedElectronOcrJobIds, job.id);
        api.notifyOcrPerf?.("renderer_attached");
      }
      trackJobId(handledElectronOcrJobIds, job.id);

      const wasActiveElectronJob = activeElectronJobIdRef.current === job.id;
      if (wasActiveElectronJob || job.status !== "cancelled") {
        activeElectronJobIdRef.current = null;
        if (wasActiveElectronJob || !ocrAbortControllerRef.current) {
          setIsOcrLoading(false);
        }
      }

      if (job.status === "done") {
        const extracted = String(job.result || "").trim();
        if (!extracted) {
          setOcrError("ไม่พบข้อความที่อ่านได้ในพื้นที่ที่เลือก กรุณาลองเลือกพื้นที่ใหม่");
          return;
        }
        ocrRequestIdRef.current += 1;
        if (ocrAbortControllerRef.current) {
          ocrAbortControllerRef.current.abort();
          ocrAbortControllerRef.current = null;
        }
        setIsOcrLoading(false);
        setOcrError(null);
        resetDirectTranslationState();
        applyExtractedOcrText(extracted);
        setLastElectronJobMeta({
          jobId: job.id,
          engine: job.engine,
          durationMs: job.durationMs,
          hasRetainedCrop: Boolean(job.hasRetainedCrop),
          fromCache: Boolean(job.fromCache),
          cacheMatchType: job.cacheMatchType,
        });
        requestAnimationFrame(() => {
          api.notifyOcrPerf?.("result_shown");
        });
        return;
      }

      if (job.status === "error") {
        setLastElectronJobMeta((prev) => ({
          jobId: job.id,
          engine: prev?.engine ?? job.engine,
          durationMs: prev?.durationMs ?? job.durationMs,
          hasRetainedCrop: Boolean(job.hasRetainedCrop),
        }));
        setOcrError(job.error || "เกิดข้อผิดพลาดในการอ่านข้อความ");
      }
    };

    void api
      .getCurrentOcrJob()
      .then((job) => {
        applyJobSnapshot(job);
      })
      .catch(() => {
        // ignore transient IPC errors during reload
      });

    const offJobUpdate = api.onOcrJobUpdated((snapshot) => {
      applyJobSnapshot(snapshot);
    });
    const offError = api.onCaptureError((message) => {
      if (!isMountedRef.current) return;
      activeElectronJobIdRef.current = null;
      if (!ocrAbortControllerRef.current) {
        setIsOcrLoading(false);
      }
      setOcrError(`จับภาพหน้าจอไม่สำเร็จ: ${message}`);
    });

    return () => {
      offJobUpdate();
      offError();
    };
  }, [resetDirectTranslationState, applyExtractedOcrText]);

  // -------------------------------------------------------------
  // 2. Dynamic Keyboard Shortcut Listener (User-customizable OCR Keybind)
  // -------------------------------------------------------------

  useEffect(() => {
    setCaptureShortcut(getKeybinds().captureScreen);
    const unsub = subscribeKeybinds((next) => {
      setCaptureShortcut(next.captureScreen);
    });
    if (typeof window !== "undefined" && window.electronAPI?.getSettings) {
      void window.electronAPI
        .getSettings()
        .then((ds) => {
          if (!isMountedRef.current || !ds || typeof ds.shortcut !== "string") return;
          const current = getKeybinds().captureScreen;
          if (ds.shortcut !== current) {
            saveKeybinds({ captureScreen: ds.shortcut });
          }
          setCaptureShortcut(ds.shortcut);
        })
        .catch(() => {});
    }
    return unsub;
  }, []);

  useEffect(() => {
    function handleKeyDown(e: KeyboardEvent) {
      if (isKeybindRecordingActive() || e.isComposing) return;
      if (!captureShortcut) return;
      if (isEditableEventTarget(e.target)) {
        return;
      }

      if (matchesKeyboardEvent(e, captureShortcut)) {
        e.preventDefault();
        void startScreenCapture();
      }
    }

    function handleMouseDown(e: MouseEvent) {
      if (isKeybindRecordingActive()) return;
      if (!captureShortcut || !isMouseAccelerator(captureShortcut)) return;
      // On Electron Desktop, the global WindowsMouseHookManager already fires triggerCapture
      if (typeof window !== "undefined" && window.electronAPI?.isElectron) return;
      if (matchesMouseEvent(e, captureShortcut)) {
        e.preventDefault();
        void startScreenCapture();
      }
    }

    window.addEventListener("keydown", handleKeyDown);
    window.addEventListener("mousedown", handleMouseDown, true);
    return () => {
      window.removeEventListener("keydown", handleKeyDown);
      window.removeEventListener("mousedown", handleMouseDown, true);
    };
  }, [startScreenCapture, captureShortcut]);

  // -------------------------------------------------------------
  // 3. OCR Processing with Cropped Region
  // -------------------------------------------------------------

  async function handleRegionSelected(croppedCanvas: HTMLCanvasElement) {
    clearScreenCanvas();
    const { requestId, controller } = beginOcrRequest();
    setIsOcrLoading(true);
    setOcrError(null);

    try {
      const fingerprint = computeCanvasFingerprint(croppedCanvas);
      if (fingerprint?.isLikelyBlank) {
        releaseCanvasResource(croppedCanvas);
        throw new Error(
          "พื้นที่ที่เลือกไม่มีข้อความ (ภาพพื้นหลังเรียบ) กรุณาลากเลือกบริเวณที่มีตัวหนังสือ"
        );
      }

      let preprocessed: Awaited<ReturnType<typeof preprocessCanvasForOcr>> | null = null;
      try {
        preprocessed = await preprocessCanvasForOcr(croppedCanvas, {
          baseName: "cropped-screen-region",
        });
      } finally {
        releaseCanvasResource(croppedCanvas);
      }

      if (!isCurrentOcrRequest(requestId, controller)) return;
      if (!preprocessed?.blob) throw new Error("ไม่สามารถแปลงภาพสำหรับ OCR ได้");

      const cachedHit = await lookupWebOcrCacheAsync(
        preprocessed.blob,
        preprocessed.width,
        preprocessed.height
      );
      if (!isCurrentOcrRequest(requestId, controller)) return;
      if (cachedHit) {
        setLastElectronJobMeta(null);
        resetDirectTranslationState();
        applyExtractedOcrText(cachedHit.text);
        return;
      }

      const formData = new FormData();
      formData.append("image", preprocessed.blob, preprocessed.filename);

      const res = await fetch("/api/ocr", {
        method: "POST",
        body: formData,
        signal: controller.signal,
      });
      if (!isCurrentOcrRequest(requestId, controller)) return;

      const data = await res.json();
      if (!isCurrentOcrRequest(requestId, controller)) return;

      if (!res.ok) {
        throw new Error(data.error?.message || data.error || "อ่านข้อความไม่สำเร็จ");
      }

      const extracted = String(data.text || "").trim();
      if (!extracted) {
        throw new Error("ไม่พบข้อความที่อ่านได้ในพื้นที่ที่เลือก กรุณาลองเลือกพื้นที่ใหม่");
      }

      if (!isCurrentOcrRequest(requestId, controller)) return;
      void storeWebOcrCacheAsync(
        preprocessed.blob,
        preprocessed.width,
        preprocessed.height,
        extracted
      );
      setLastElectronJobMeta(null);
      resetDirectTranslationState();
      applyExtractedOcrText(extracted);
    } catch (err) {
      if (isAbortError(err, controller) || !isCurrentOcrRequest(requestId, controller)) {
        return;
      }
      setOcrError(err instanceof Error ? err.message : "เกิดข้อผิดพลาดในการอ่านข้อความ");
    } finally {
      if (ocrRequestIdRef.current === requestId) {
        ocrAbortControllerRef.current = null;
        if (isMountedRef.current) {
          setIsOcrLoading(false);
        }
      }
    }
  }

  // -------------------------------------------------------------
  // 4. Modal Result Actions
  // -------------------------------------------------------------

  function handleModalConfirm(finalText: string) {
    setModalText(null);
    setText(finalText);

    if (typeof window !== "undefined") {
      try {
        window.sessionStorage.setItem("kotoba.pendingTranslateText", finalText);
      } catch {
        // Ignore storage errors so navigation still completes
      }
    }
    router.push("/translation");
  }

  function handleRereadWithGemini() {
    if (isOcrLoading) return;
    if (typeof window !== "undefined" && window.electronAPI?.rereadOcrJob) {
      setOcrError(null);
      void window.electronAPI.rereadOcrJob();
    }
  }

  function handleModalCaptureAgain() {
    if (isOcrLoading) {
      cancelActiveOcrRequest(true);
    }
    setModalText(null);
    void startScreenCapture();
  }

  function handleModalCancel() {
    if (isOcrLoading) {
      cancelActiveOcrRequest(true);
    }
    setModalText(null);
  }

  // -------------------------------------------------------------
  // 5. Image File Upload Handlers
  // -------------------------------------------------------------

  const clearUploadedImage = useCallback(() => {
    setImageFile(null);
    setImagePreview(null);
    if (fileInputRef.current) {
      fileInputRef.current.value = "";
    }
  }, []);

  useEffect(() => {
    if (!imageFile) {
      setImagePreview(null);
      return;
    }

    const objectUrl = URL.createObjectURL(imageFile);
    setImagePreview(objectUrl);

    return () => {
      URL.revokeObjectURL(objectUrl);
    };
  }, [imageFile]);

  function handleFileSelect(file: File) {
    const allowed = ["image/jpeg", "image/jpg", "image/png", "image/webp"];
    if (!allowed.includes(file.type)) {
      setOcrError("รองรับเฉพาะไฟล์ JPG, JPEG, PNG และ WEBP เท่านั้น");
      return;
    }
    if (file.size > 8 * 1024 * 1024) {
      setOcrError("ไฟล์รูปภาพมีขนาดใหญ่เกินไป (สูงสุด 8MB)");
      return;
    }

    setOcrError(null);
    setImageFile(file);
  }

  async function handleExtractFromUploadedImage() {
    if (!imageFile || isOcrLoading) return;
    const { requestId, controller } = beginOcrRequest();
    setIsOcrLoading(true);
    setOcrError(null);
    try {
      const fingerprint = await computeBlobFingerprint(imageFile);
      if (!isCurrentOcrRequest(requestId, controller)) return;
      if (fingerprint?.isLikelyBlank) {
        throw new Error(
          "รูปภาพที่เลือกไม่มีข้อความ (ภาพพื้นหลังเรียบ) กรุณาเลือกรูปที่มีตัวหนังสือ"
        );
      }

      const electronRunUploadOcr =
        typeof window !== "undefined" ? window.electronAPI?.runOcrOnImageBuffer : undefined;
      if (typeof electronRunUploadOcr === "function") {
        let uploadBlob: Blob = imageFile;
        let uploadMime = imageFile.type || "image/png";
        if (uploadMime === "image/webp") {
          const converted = await preprocessImageFileForOcr(imageFile, { forcePng: true });
          if (!isCurrentOcrRequest(requestId, controller)) return;
          uploadBlob = converted.blob;
          uploadMime = "image/png";
        }
        const bytes = new Uint8Array(await uploadBlob.arrayBuffer());
        if (!isCurrentOcrRequest(requestId, controller)) return;

        const ipcRes = await electronRunUploadOcr(bytes, uploadMime);
        if (!isMountedRef.current || controller.signal.aborted) return;

        if (ipcRes?.ok && ipcRes.job) {
          if (ocrRequestIdRef.current === requestId) {
            ocrRequestIdRef.current += 1;
            ocrAbortControllerRef.current = null;
          }
          if (!handledElectronOcrJobIds.has(ipcRes.job.id)) {
            activeElectronJobIdRef.current = ipcRes.job.id;
          }
          clearUploadedImage();
          return;
        }
        if (!isCurrentOcrRequest(requestId, controller)) return;
        if (!ipcRes?.fallbackToHttp) {
          throw new Error(ipcRes?.error || "อ่านข้อความจากรูปภาพไม่สำเร็จ");
        }
      }

      const preprocessed = await preprocessImageFileForOcr(imageFile);
      if (!isCurrentOcrRequest(requestId, controller)) return;

      const cachedHit = await lookupWebOcrCacheAsync(
        preprocessed.blob,
        preprocessed.width,
        preprocessed.height
      );
      if (!isCurrentOcrRequest(requestId, controller)) return;
      if (cachedHit) {
        setLastElectronJobMeta(null);
        resetDirectTranslationState();
        applyExtractedOcrText(cachedHit.text);
        clearUploadedImage();
        return;
      }

      const formData = new FormData();
      formData.append("image", preprocessed.blob, preprocessed.filename);
      const res = await fetch("/api/ocr", {
        method: "POST",
        body: formData,
        signal: controller.signal,
      });
      if (!isCurrentOcrRequest(requestId, controller)) return;

      const data = await res.json();
      if (!isCurrentOcrRequest(requestId, controller)) return;

      if (!res.ok) {
        throw new Error(data.error?.message || data.error || "อ่านข้อความจากรูปภาพไม่สำเร็จ");
      }
      const extracted = String(data.text || "").trim();
      if (!extracted) {
        throw new Error("ไม่พบข้อความที่อ่านได้ในรูปภาพที่เลือก กรุณาลองเลือกรูปภาพใหม่");
      }
      if (!isCurrentOcrRequest(requestId, controller)) return;
      void storeWebOcrCacheAsync(
        preprocessed.blob,
        preprocessed.width,
        preprocessed.height,
        extracted
      );
      setLastElectronJobMeta(null);
      resetDirectTranslationState();
      applyExtractedOcrText(extracted);
      clearUploadedImage();
    } catch (err) {
      if (isAbortError(err, controller) || !isCurrentOcrRequest(requestId, controller)) {
        return;
      }
      setOcrError(err instanceof Error ? err.message : "เกิดข้อผิดพลาดที่ไม่ทราบสาเหตุ");
    } finally {
      if (ocrRequestIdRef.current === requestId) {
        ocrAbortControllerRef.current = null;
        if (isMountedRef.current) {
          setIsOcrLoading(false);
        }
      }
    }
  }

  // -------------------------------------------------------------
  // 6. Direct Translation on OCR Page
  // -------------------------------------------------------------

  useEffect(() => {
    return () => {
      directTranslateRequestIdRef.current += 1;
      if (directTranslateAbortControllerRef.current) {
        directTranslateAbortControllerRef.current.abort();
        directTranslateAbortControllerRef.current = null;
      }
      if (savedTextTimerRef.current) clearTimeout(savedTextTimerRef.current);
      if (savedCardTimerRef.current) clearTimeout(savedCardTimerRef.current);
      if (proofreadNoteTimerRef.current) clearTimeout(proofreadNoteTimerRef.current);
      if (proofreadAbortControllerRef.current) {
        proofreadAbortControllerRef.current.abort();
        proofreadAbortControllerRef.current = null;
      }
    };
  }, []);

  async function runDirectTranslate(
    forcedLang: "Japanese" | "English" | "auto" = "auto",
    options?: {
      forceRefresh?: boolean;
      forceProvider?: "gemini" | "cloud";
      capturedParams?: TranslationCacheKeyParams;
    }
  ) {
    const trimmed = (options?.capturedParams?.text ?? text).trim();
    if (!trimmed) {
      setTranslateError("ไม่มีข้อความให้แปล กรุณาพิมพ์หรืออ่านข้อความจากภาพก่อน");
      return;
    }

    const forceRefresh = Boolean(options?.forceRefresh);
    if (directTranslateAbortControllerRef.current) {
      directTranslateAbortControllerRef.current.abort();
      directTranslateAbortControllerRef.current = null;
    }
    const requestId = ++directTranslateRequestIdRef.current;

    const requestParams: TranslationCacheKeyParams = options?.capturedParams
      ? { ...options.capturedParams, model: "" }
      : {
          text: trimmed,
          sourceLanguage: forcedLang,
          targetLanguage: "Thai",
          task: "translation",
          context: [],
          model: "",
          promptVersion: TRANSLATION_CACHE_PROMPT_VERSION,
        };

    setTranslateError(null);
    setSavedTextFeedback(null);
    setSavedCard(false);
    setPendingDupCard(null);
    setVocabResult(null);
    setDictionaryMeta(null);
    setLocalAiModel(null);
    setCloudAiInfo(null);
    setRetryGeminiParams(null);

    const localAiSettings = getLocalAiSettings();
    const cloudAiSettings = getCloudAiSettings();
    const routing = resolveLocalAiRouting(localAiSettings, {
      forceProvider: options?.forceProvider,
      cloudSettings: cloudAiSettings,
    });

    const localLookupPolicy = getLocalSourceLookupPolicy({
      forceRefresh,
      context: requestParams.context,
    });
    if (!localLookupPolicy.skipAllLocalSources) {
      let matchedCacheModel: string | null = null;
      const getCachedForRouting = async (probeParams: TranslationCacheKeyParams) => {
        for (const candidateModel of routing.cacheProbeModels) {
          const hit = await getCachedTranslationAsync({
            ...probeParams,
            model: candidateModel,
          });
          if (hit) {
            matchedCacheModel = hit.model || candidateModel;
            return hit;
          }
        }
        return null;
      };

      const localHit = await resolveLocalTranslationLookupAsync({
        params: requestParams,
        savedTexts: localLookupPolicy.skipContextFreeSources ? [] : getSavedTexts(),
        getCachedAsync: getCachedForRouting,
        lookupDictionaryAsync: localLookupPolicy.skipContextFreeSources
          ? undefined
          : lookupLocalDictionaryAsync,
      });
      if (!isMountedRef.current || requestId !== directTranslateRequestIdRef.current) {
        return;
      }
      if (localHit) {
        if (localHit.source === "dictionary") {
          recordDictionaryHit();
          lastDirectTranslateParamsRef.current = requestParams;
          setTranslating(false);
          setTranslationData(localHit.data);
          setTranslationSource("dictionary");
          setLocalAiModel(null);
          setDictionaryMeta(localHit.dictionaryMeta ?? null);
          setVocabResult(null);
          return;
        }
        const cachedCloud =
          localHit.source === "cache" ? extractCloudFromCacheKey(matchedCacheModel) : null;
        lastDirectTranslateParamsRef.current = requestParams;
        setTranslating(false);
        setTranslationData(localHit.data);
        setTranslationSource(localHit.source);
        setLocalAiModel(
          localHit.source === "cache" ? extractModelFromCacheKey(matchedCacheModel) : null
        );
        setCloudAiInfo(
          cachedCloud ? { preset: cachedCloud.provider, model: cachedCloud.model } : null
        );
        setDictionaryMeta(null);
        return;
      }
      setTranslationData(null);
      setTranslationSource(null);
      setLocalAiModel(null);
      setCloudAiInfo(null);
      setDictionaryMeta(null);
    }

    if (routing.missingModelError) {
      setTranslating(false);
      setTranslateError(routing.missingModelError);
      setRetryGeminiParams(requestParams);
      return;
    }

    const controller = new AbortController();
    directTranslateAbortControllerRef.current = controller;
    setTranslating(true);

    const executeDirectFetch = async (
      provider: RequestedTranslationProvider,
      localConfig?: { baseUrl: string; model: string },
      cloudConfig?: CloudRouteConfig
    ): Promise<{
      parsedData: TranslationData;
      provider: RequestedTranslationProvider;
      cloudPreset: NonGeminiCloudProviderId | null;
      modelUsed: string | null;
    } | null> => {
      const res = await fetch("/api/translate", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(
          buildTranslateRequestPayload({
            text: requestParams.text,
            sourceLanguage: requestParams.sourceLanguage,
            targetLanguage: requestParams.targetLanguage ?? "Thai",
            task: "translation",
            provider,
            localConfig,
            cloudConfig,
          })
        ),
        signal: controller.signal,
      });

      if (controller.signal.aborted || res.status === 499) {
        return null;
      }

      const body = await res.json().catch(() => null);
      if (controller.signal.aborted) {
        return null;
      }

      if (!res.ok || !body?.success) {
        throw new Error(
          body?.error?.message ||
            (provider === "local"
              ? "ไม่สามารถแปลข้อความด้วย Local AI ได้ กรุณาตรวจสอบ Ollama / LM Studio"
              : res.status === 429
                ? "โควตาการเรียกใช้ AI API เต็มชั่วคราว กรุณารอสักครู่ (พจนานุกรมในเครื่องยังใช้งานได้)"
                : "แปลข้อความไม่สำเร็จ")
        );
      }

      const parsedData = TranslationDataSchema.safeParse(body.data);
      if (!parsedData.success || !parsedData.data.translatedText.trim()) {
        throw new Error("ข้อมูลคำแปลจากเซิร์ฟเวอร์ไม่ถูกต้อง");
      }

      const resolvedProvider: RequestedTranslationProvider =
        body.provider === "local" ? "local" : body.provider === "cloud" ? "cloud" : provider;
      const modelUsed =
        typeof body.modelUsed === "string" && body.modelUsed.trim()
          ? body.modelUsed.trim()
          : (localConfig?.model ?? cloudConfig?.model ?? null);
      const cloudPreset: NonGeminiCloudProviderId | null =
        resolvedProvider === "cloud"
          ? ((body.cloudPreset as NonGeminiCloudProviderId | undefined) ?? cloudConfig?.preset ?? null)
          : null;

      return { parsedData: parsedData.data, provider: resolvedProvider, cloudPreset, modelUsed };
    };

    try {
      let resolved: {
        parsedData: TranslationData;
        provider: RequestedTranslationProvider;
        cloudPreset: NonGeminiCloudProviderId | null;
        modelUsed: string | null;
      } | null = null;

      try {
        resolved = await executeDirectFetch(
          routing.provider,
          routing.localConfig,
          routing.cloudConfig
        );
      } catch (localErr) {
        if (isAbortError(localErr, controller)) {
          return;
        }
        if (routing.provider === "local" && routing.fallbackToGemini) {
          const fbProvider = routing.fallbackProvider ?? "gemini";
          resolved = await executeDirectFetch(fbProvider, undefined, routing.fallbackCloudConfig);
        } else {
          if (
            routing.provider === "local" &&
            isMountedRef.current &&
            requestId === directTranslateRequestIdRef.current
          ) {
            setRetryGeminiParams(requestParams);
          }
          throw localErr;
        }
      }

      if (!resolved) {
        return;
      }

      const effectiveCacheModel =
        resolved.provider === "local"
          ? routing.cacheWriteModel
          : resolved.provider === "cloud"
            ? (routing.provider === "cloud"
                ? routing.cacheWriteModel
                : (routing.fallbackCacheWriteModel ?? ""))
            : "";
      const cacheWriteParams = resolveCacheWriteParams(
        { ...requestParams, model: effectiveCacheModel },
        resolved.parsedData
      );
      void setCachedTranslationAsync(cacheWriteParams, resolved.parsedData);

      if (!isMountedRef.current || requestId !== directTranslateRequestIdRef.current) {
        return;
      }

      lastDirectTranslateParamsRef.current = { ...cacheWriteParams, model: "" };
      setTranslationData(resolved.parsedData);
      setTranslationSource(
        resolved.provider === "local"
          ? "local-ai"
          : resolved.provider === "cloud"
            ? "cloud-ai"
            : null
      );
      setLocalAiModel(resolved.provider === "local" ? resolved.modelUsed : null);
      setCloudAiInfo(
        resolved.provider === "cloud" && resolved.cloudPreset
          ? { preset: resolved.cloudPreset, model: resolved.modelUsed ?? "" }
          : null
      );
      setRetryGeminiParams(null);
      setDictionaryMeta(null);
    } catch (err) {
      if (
        isAbortError(err, controller) ||
        !isMountedRef.current ||
        requestId !== directTranslateRequestIdRef.current
      ) {
        return;
      }
      const msg = err instanceof Error ? err.message : "";
      if (err instanceof TypeError || /failed to fetch|networkerror/i.test(msg)) {
        setTranslateError(
          "ไม่สามารถเชื่อมต่อเซิร์ฟเวอร์ AI ได้ในขณะนี้ (ออฟไลน์หรือเครือข่ายขัดข้อง) — พจนานุกรมในเครื่องยังใช้งานได้ตามปกติ"
        );
      } else {
        setTranslateError(msg || "เกิดข้อผิดพลาดในการแปล");
      }
    } finally {
      if (directTranslateRequestIdRef.current === requestId) {
        directTranslateAbortControllerRef.current = null;
        if (isMountedRef.current) {
          setTranslating(false);
        }
      }
    }
  }

  function handleRetranslateDirect() {
    if (!translationData || translating) return;
    const baseParams: TranslationCacheKeyParams = lastDirectTranslateParamsRef.current ?? {
      text: translationData.originalText,
      sourceLanguage: translationData.sourceLanguage,
      targetLanguage: "Thai",
      task: "translation",
      context: [],
      model: "",
      promptVersion: TRANSLATION_CACHE_PROMPT_VERSION,
    };
    const shouldEscalateToCloud =
      translationSource === "dictionary" ||
      translationSource === "local-ai" ||
      (translationSource === "cache" && localAiModel !== null);
    void runDirectTranslate(baseParams.sourceLanguage, {
      forceRefresh: true,
      ...(shouldEscalateToCloud ? { forceProvider: "cloud" as const } : {}),
      capturedParams: baseParams,
    });
  }

  function handleClearText() {
    resetDirectTranslationState();
    setText("");
    setLastElectronJobMeta(null);
    setOcrCleanup(null);
    setAiProofreadError(null);
    setAiProofreadNote(null);
    if (proofreadAbortControllerRef.current) {
      proofreadAbortControllerRef.current.abort();
      proofreadAbortControllerRef.current = null;
      setIsProofreading(false);
    }
    if (typeof window !== "undefined" && window.electronAPI?.clearRetainedOcrCrop) {
      void window.electronAPI.clearRetainedOcrCrop();
    }
  }

  async function handleCopy() {
    if (!text) return;
    try {
      await navigator.clipboard.writeText(text);
      setCopied(true);
      setTimeout(() => {
        if (isMountedRef.current) setCopied(false);
      }, 1500);
    } catch {
      // ignore
    }
  }

  async function handleCopyTranslation(translatedText: string) {
    if (!translatedText) return;
    try {
      await navigator.clipboard.writeText(translatedText);
      setCopiedTranslation(true);
      setTimeout(() => {
        if (isMountedRef.current) setCopiedTranslation(false);
      }, 1500);
    } catch {
      // ignore
    }
  }

  function handleSaveText() {
    if (!translationData) return;
    setPendingDupCard(null);
    const reading = translationData.reading || vocabResult?.reading || null;
    const normalizedOriginal = normalizeLookupText(translationData.originalText);
    const existingBefore = getSavedTexts().find(
      (item) =>
        normalizeLookupText(item.originalText) === normalizedOriginal &&
        item.sourceLanguage === translationData.sourceLanguage
    );

    const entry: SavedTextEntry = {
      id: generateId("text"),
      originalText: translationData.originalText,
      reading,
      translatedSummary: translationData.translatedText,
      result: vocabResult || {
        sourceLanguage: translationData.sourceLanguage,
        word: translationData.originalText,
        reading,
        meaning: [translationData.translatedText],
        explanation: "",
        examples: [],
        relatedWords: [],
      },
      sourceLanguage: translationData.sourceLanguage,
      createdAt: new Date().toISOString(),
      ...(translationSource === "dictionary" ? { savedFrom: "dictionary" as const } : {}),
    };

    const res = saveSavedText(entry);
    let feedback: OcrSavedTextFeedback = "created";
    if (res.status === "updated") {
      const changed =
        !existingBefore ||
        (existingBefore.reading ?? null) !== (res.entry.reading ?? null) ||
        existingBefore.translatedSummary !== res.entry.translatedSummary ||
        JSON.stringify(existingBefore.result) !== JSON.stringify(res.entry.result);
      feedback = changed ? "updated-filled" : "updated-unchanged";
    }

    setSavedTextFeedback(feedback);
    if (savedTextTimerRef.current) clearTimeout(savedTextTimerRef.current);
    savedTextTimerRef.current = setTimeout(() => {
      if (isMountedRef.current) setSavedTextFeedback(null);
      savedTextTimerRef.current = null;
    }, 3000);
  }

  function markOcrCardAdded() {
    setSavedCard(true);
    if (savedCardTimerRef.current) clearTimeout(savedCardTimerRef.current);
    savedCardTimerRef.current = setTimeout(() => {
      if (isMountedRef.current) setSavedCard(false);
      savedCardTimerRef.current = null;
    }, 2000);
  }

  function handleAddFlashcard() {
    if (!translationData) return;
    const reading = translationData.reading || null;
    const savedVocabEntry = saveVocabulary({
      id: generateId("vocab"),
      sourceLanguage: translationData.sourceLanguage,
      word: translationData.originalText,
      reading,
      meaning: [translationData.translatedText],
      explanation: "",
      examples: [],
      relatedWords: [],
      createdAt: new Date().toISOString(),
    });
    const card: FlashcardEntry = {
      id: generateId("card"),
      vocabularyId: savedVocabEntry.id,
      word: translationData.originalText,
      reading,
      meaning: [translationData.translatedText],
      explanation: "",
      examples: [],
      language: translationData.sourceLanguage,
      createdAt: new Date().toISOString(),
      reviewStatus: "new",
    };

    const res = addFlashcard(card);
    if (res.duplicate) {
      setPendingDupCard(card);
      return;
    }
    setPendingDupCard(null);
    markOcrCardAdded();
  }

  function handleConfirmAddDuplicateCard() {
    if (!pendingDupCard) return;
    addFlashcard(pendingDupCard, { allowDuplicate: true });
    setPendingDupCard(null);
    markOcrCardAdded();
  }

  const dictView =
    translationSource === "dictionary" && dictionaryMeta
      ? buildDictionaryHitView(dictionaryMeta)
      : null;

  return {
    mode,
    setMode,
    text,
    setText,
    copied,
    copiedTranslation,
    screenCanvas,
    isCapturingScreen,
    isOcrLoading,
    ocrError,
    setOcrError,
    lastElectronJobMeta,
    ocrCleanup,
    isProofreading,
    aiProofreadError,
    aiProofreadNote,
    modalText,
    captureShortcut,
    imagePreview,
    isDragOver,
    setIsDragOver,
    fileInputRef,
    translating,
    translateError,
    translationData,
    translationSource,
    localAiModel,
    cloudAiInfo,
    retryGeminiParams,
    savedCard,
    savedTextFeedback,
    pendingDupCard,
    setPendingDupCard,
    isElectron,
    dictView,
    clearScreenCanvas,
    cancelActiveOcrRequest,
    startScreenCapture,
    handleRegionSelected,
    handleModalConfirm,
    handleRereadWithGemini,
    handleRestoreRawOcrText,
    handleReapplyOcrCleanup,
    handleAiProofreadOcrText,
    handleModalCaptureAgain,
    handleModalCancel,
    clearUploadedImage,
    handleFileSelect,
    handleExtractFromUploadedImage,
    runDirectTranslate,
    handleRetranslateDirect,
    handleClearText,
    handleCopy,
    handleCopyTranslation,
    handleSaveText,
    handleAddFlashcard,
    handleConfirmAddDuplicateCard,
  };
}
