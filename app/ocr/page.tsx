"use client";

import { useEffect, useRef, useState, useCallback } from "react";
import { useRouter } from "next/navigation";
import {
  Loader2,
  Upload,
  Copy,
  Check,
  ScanText,
  FileText,
  X,
  Camera,
  Layers,
  Sparkles,
  ArrowRight,
  Monitor,
  RotateCcw,
} from "lucide-react";
import ScreenRegionSelector from "@/components/ScreenRegionSelector";
import OcrResultModal from "@/components/OcrResultModal";
import ResultCard from "@/components/ResultCard";
import { TranslationResult, VocabularyEntry, FlashcardEntry, SavedTextEntry } from "@/lib/types";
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
import { getCloudAiSettings, type NonGeminiCloudProviderId } from "@/lib/cloud-ai-settings";
import {
  LOCAL_AI_ESCALATE_GEMINI_LABEL,
  LOCAL_AI_RETRY_GEMINI_LABEL,
  buildCloudAiBadgeText,
  buildLocalAiBadgeText,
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

type Mode = "screen" | "upload" | "extractor";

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

export default function OcrPage() {
  const router = useRouter();
  const [mode, setMode] = useState<Mode>("screen");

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
  const [lastElectronJobMeta, setLastElectronJobMeta] = useState<{
    jobId: string;
    engine: "windows" | "gemini";
    durationMs?: number;
    hasRetainedCrop: boolean;
    fromCache?: boolean;
    cacheMatchType?: "exact" | "perceptual";
  } | null>(null);
  const ocrRequestIdRef = useRef(0);
  const ocrAbortControllerRef = useRef<AbortController | null>(null);
  const activeElectronJobIdRef = useRef<string | null>(null);
  const isMountedRef = useRef(true);
  const mountGenerationRef = useRef(0);

  // Modal popup for OCR result
  const [modalText, setModalText] = useState<string | null>(null);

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
  const [savedTextFeedback, setSavedTextFeedback] = useState<
    "created" | "updated-filled" | "updated-unchanged" | null
  >(null);
  const [pendingDupCard, setPendingDupCard] = useState<FlashcardEntry | null>(null);
  const directTranslateRequestIdRef = useRef(0);
  const directTranslateAbortControllerRef = useRef<AbortController | null>(null);
  const lastDirectTranslateParamsRef = useRef<TranslationCacheKeyParams | null>(null);
  const savedTextTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const savedCardTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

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
      // The overlay will crop the region and fire ocr-image-ready IPC
      // which is handled in the useEffect below.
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
      // Prompt screen sharing picker
      stream = await navigator.mediaDevices.getDisplayMedia({
        video: {
          displaySurface: "monitor",
        },
        audio: false,
      });

      // Capture single video frame onto an offscreen canvas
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

      // Brief delay to ensure a crisp frame is rendered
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

      // Stop all tracks immediately so sharing indicator disappears
      stream.getTracks().forEach((track) => track.stop());
      video.pause();
      video.srcObject = null;
      video = null;

      // Open selection overlay (release any prior canvas first)
      if (screenCanvasRef.current && screenCanvasRef.current !== canvas) {
        releaseCanvasResource(screenCanvasRef.current);
      }
      screenCanvasRef.current = canvas;
      setScreenCanvas(canvas);
    } catch (err) {
      // User cancelled picker dialog or permission denied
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
  // 1b. Electron IPC: attach to main-owned OcrJob (Phase 2)
  //     Main process starts OCR immediately in parallel with window focus/navigation.
  //     Safe under React Strict Mode double-mount and never applies the same job id twice.
  // -------------------------------------------------------------

  useEffect(() => {
    const api = typeof window !== "undefined" ? window.electronAPI : undefined;
    if (!api?.getCurrentOcrJob || !api?.onOcrJobUpdated) return;

    const applyJobSnapshot = (job: DesktopOcrJobSnapshot | null) => {
      if (!job || !isMountedRef.current) return;

      if (job.status === "running") {
        // Supersede any in-flight browser/upload OCR request so it cannot overwrite this Electron job.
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
        // Supersede any in-flight browser/upload OCR request before applying Electron OCR text.
        ocrRequestIdRef.current += 1;
        if (ocrAbortControllerRef.current) {
          ocrAbortControllerRef.current.abort();
          ocrAbortControllerRef.current = null;
        }
        setIsOcrLoading(false);
        setOcrError(null);
        resetDirectTranslationState();
        setText(extracted);
        setModalText(extracted);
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

    // Note: no "disposed" guard before reading current job — in React Strict Mode
    // both mounts attach idempotently via handledElectronOcrJobIds without losing updates.
    void api.getCurrentOcrJob().then((job) => {
      applyJobSnapshot(job);
    }).catch(() => {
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
  }, [resetDirectTranslationState]);

  // -------------------------------------------------------------
  // 2. Keyboard Shortcut Listener (Ctrl + Shift + E)
  // -------------------------------------------------------------

  useEffect(() => {
    function handleKeyDown(e: KeyboardEvent) {
      const target = e.target as HTMLElement | null;
      if (
        target &&
        (target.tagName === "INPUT" ||
          target.tagName === "TEXTAREA" ||
          target.isContentEditable)
      ) {
        return;
      }

      if ((e.ctrlKey || e.metaKey) && e.shiftKey && (e.key === "E" || e.key === "e")) {
        e.preventDefault();
        startScreenCapture();
      }
    }

    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [startScreenCapture]);

  // -------------------------------------------------------------
  // 3. OCR Processing with Cropped Region
  // -------------------------------------------------------------

  async function handleRegionSelected(croppedCanvas: HTMLCanvasElement) {
    // Close overlay and release the full-screen source canvas backing store
    clearScreenCanvas();
    const { requestId, controller } = beginOcrRequest();
    setIsOcrLoading(true);
    setOcrError(null);

    try {
      // Compute original-pixel blank-guard fingerprint before releasing croppedCanvas
      const fingerprint = computeCanvasFingerprint(croppedCanvas);
      if (fingerprint?.isLikelyBlank) {
        releaseCanvasResource(croppedCanvas);
        throw new Error(
          "พื้นที่ที่เลือกไม่มีข้อความ (ภาพพื้นหลังเรียบ) กรุณาลากเลือกบริเวณที่มีตัวหนังสือ"
        );
      }

      // Downscale oversized crops (<= 1280 px) & smart PNG/JPEG encode before releasing croppedCanvas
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

      // Persistent IndexedDB exact-SHA-256 Web OCR cache (0 Token on identical re-capture)
      const cachedHit = await lookupWebOcrCacheAsync(
        preprocessed.blob,
        preprocessed.width,
        preprocessed.height
      );
      if (!isCurrentOcrRequest(requestId, controller)) return;
      if (cachedHit) {
        setLastElectronJobMeta(null);
        resetDirectTranslationState();
        setText(cachedHit.text);
        setModalText(cachedHit.text);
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
      // Update textarea and open result modal
      setLastElectronJobMeta(null);
      resetDirectTranslationState();
      setText(extracted);
      setModalText(extracted);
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

    // Save to sessionStorage and navigate to Translation page
    if (typeof window !== "undefined") {
      try {
        window.sessionStorage.setItem("kotoba.pendingTranslateText", finalText);
      } catch {
        // Ignore storage errors (e.g. private/quota) so navigation still completes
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
    startScreenCapture();
  }

  function handleModalCancel() {
    if (isOcrLoading) {
      cancelActiveOcrRequest(true);
    }
    setModalText(null);
  }

  // -------------------------------------------------------------
  // 5. Image File Upload Handlers (Phase 3 requirements)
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

      // On Electron Desktop, route uploaded images through the main-process OCR pipeline
      // (respects user's ocrEngine: Auto / Windows OCR / Gemini + persistent ocr-cache.json + 1-click AI re-read).
      const electronRunUploadOcr =
        typeof window !== "undefined" ? window.electronAPI?.runOcrOnImageBuffer : undefined;
      if (typeof electronRunUploadOcr === "function") {
        let uploadBlob: Blob = imageFile;
        let uploadMime = imageFile.type || "image/png";
        // Electron nativeImage natively decodes PNG/JPEG; transcode WEBP to PNG first.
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
          // Hand off lifecycle to the existing onOcrJobUpdated subscription; bump requestId
          // so the `finally` block never clears `isOcrLoading` while the Electron job runs.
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

      // Web mode (or Electron fallback): clamp oversized uploads (<= 1280 px) & smart PNG/JPEG encode
      const preprocessed = await preprocessImageFileForOcr(imageFile);
      if (!isCurrentOcrRequest(requestId, controller)) return;

      // Persistent IndexedDB exact-SHA-256 Web OCR cache (0 Token on identical re-upload)
      const cachedHit = await lookupWebOcrCacheAsync(
        preprocessed.blob,
        preprocessed.width,
        preprocessed.height
      );
      if (!isCurrentOcrRequest(requestId, controller)) return;
      if (cachedHit) {
        setLastElectronJobMeta(null);
        resetDirectTranslationState();
        setText(cachedHit.text);
        setModalText(cachedHit.text);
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
      setText(extracted);
      setModalText(extracted);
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

    // forceRefresh === true bypasses Saved Text, Cache v2, and Local Dictionary entirely
    // so explicit escalation ("แปลละเอียดด้วย Gemini AI" / "แปลใหม่") calls the target AI directly.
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
    let feedback: "created" | "updated-filled" | "updated-unchanged" = "created";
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

  return (
    <div className="max-w-3xl mx-auto px-5 sm:px-8 py-8 sm:py-10">
      <header className="mb-6">
        <h1 className="font-display text-2xl text-ink dark:text-ink-dark">Text Extractor / OCR</h1>
        <p className="text-sm text-ink-soft dark:text-ink-dark/60 mt-1">
          จับข้อความจากพื้นที่บนหน้าจอ (Screen Region Capture) หรืออัปโหลดรูปภาพ ก่อนส่งไปแปลภาษา
        </p>
      </header>

      {/* Prominent Screen Capture Action Banner */}
      <div className="mb-6 p-5 rounded-xl border-2 border-ai-300 dark:border-ai-500 bg-gradient-to-r from-ai-50 via-paper to-sky-50 dark:from-ai-700/20 dark:via-paper-dark dark:to-sky-950/20 shadow-sm flex flex-col sm:flex-row items-start sm:items-center justify-between gap-4">
        <div>
          <div className="flex items-center gap-2">
            <span className="inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-full text-xs font-semibold bg-ai-600 text-white">
              <Camera size={12} /> PowerToys Style
            </span>
            <span className="text-xs text-ink-soft dark:text-ink-dark/60">
              ลากครอบข้อความจากพื้นที่ใดก็ได้บนหน้าจอ
            </span>
          </div>
          <h2 className="text-lg font-display font-medium text-ink dark:text-ink-dark mt-1">
            Capture Screen Text
          </h2>
          <p className="text-xs text-ink-soft dark:text-ink-dark/50 mt-0.5">
            {isElectron
              ? "กดปุ่มนี้หรือกด Ctrl+Shift+E จากแอปใดก็ได้ เพื่อเปิด Overlay จับข้อความ"
              : <>
                กดปุ่มนี้หรือกดคีย์ลัด{" "}
                <kbd className="px-1.5 py-0.5 rounded bg-paper dark:bg-paper-dark border border-line dark:border-line-dark font-mono text-[11px] text-ink dark:text-ink-dark">
                  Ctrl + Shift + E
                </kbd>{" "}
                เพื่อเริ่มจับภาพพื้นที่หน้าจอ
              </>
            }
          </p>
        </div>

        <button
          onClick={startScreenCapture}
          disabled={isCapturingScreen || isOcrLoading}
          className="kotoba-btn focus-ring whitespace-nowrap inline-flex items-center gap-2 bg-ai-600 hover:bg-ai-700 disabled:opacity-50 text-white text-sm font-medium rounded-lg px-5 py-3 shadow cursor-pointer disabled:cursor-not-allowed"
        >
          {isCapturingScreen ? (
            <Loader2 size={16} className="animate-spin" />
          ) : (
            <Camera size={16} className="kotoba-icon-camera" />
          )}
          <span>Capture Screen Text</span>
          <span className="hidden sm:inline-block text-[11px] opacity-75 bg-white/20 px-1.5 py-0.5 rounded ml-0.5 font-mono">
            Ctrl+Shift+E
          </span>
        </button>
      </div>

      {/* Mode Navigation Tabs */}
      <div className="flex gap-2 mb-5">
        <button
          onClick={() => setMode("screen")}
          className={`kotoba-btn focus-ring inline-flex items-center gap-1.5 text-xs sm:text-sm font-medium rounded-full px-4 py-1.5 border ${mode === "screen"
            ? "bg-ai-600 border-ai-600 text-white"
            : "border-line dark:border-line-dark text-ink-soft dark:text-ink-dark/60 hover:border-ai-300"
            }`}
        >
          <Monitor size={14} className="kotoba-icon-lift" /> Screen Region Capture
        </button>
        <button
          onClick={() => setMode("upload")}
          className={`kotoba-btn focus-ring inline-flex items-center gap-1.5 text-xs sm:text-sm font-medium rounded-full px-4 py-1.5 border ${mode === "upload"
            ? "bg-ai-600 border-ai-600 text-white"
            : "border-line dark:border-line-dark text-ink-soft dark:text-ink-dark/60 hover:border-ai-300"
            }`}
        >
          <Upload size={14} className="kotoba-icon-upload" /> Upload Image (JPG/PNG)
        </button>
        <button
          onClick={() => setMode("extractor")}
          className={`kotoba-btn focus-ring inline-flex items-center gap-1.5 text-xs sm:text-sm font-medium rounded-full px-4 py-1.5 border ${mode === "extractor"
            ? "bg-ai-600 border-ai-600 text-white"
            : "border-line dark:border-line-dark text-ink-soft dark:text-ink-dark/60 hover:border-ai-300"
            }`}
        >
          <FileText size={14} className="kotoba-icon-lift" /> Manual Text Extractor
        </button>
      </div>

      {/* Mode 1: Screen Capture Guide */}
      {mode === "screen" && (
        <div className="border border-line dark:border-line-dark rounded-xl p-5 mb-5 bg-paper dark:bg-paper-dark">
          <h3 className="text-sm font-medium text-ink dark:text-ink-dark mb-2 flex items-center gap-2">
            <ScanText size={16} className="text-ai-600 dark:text-ai-300" />
            วิธีใช้งาน Screen Region Capture
          </h3>
          {isElectron ? (
            <ol className="text-xs text-ink-soft dark:text-ink-dark/70 space-y-2 list-decimal list-inside leading-relaxed">
              <li>เปิดแอปหรือเว็บไซต์ที่มีข้อความที่ต้องการ</li>
              <li>
                กดคีย์ลัด{" "}
                <kbd className="px-1.5 py-0.5 rounded bg-ink/5 dark:bg-white/5 border border-line dark:border-line-dark font-mono">
                  Ctrl + Shift + E
                </kbd>{" "}
                จากที่ใดก็ได้ หรือคลิกปุ่ม <strong>&quot;Capture Screen Text&quot;</strong>
              </li>
              <li>
                หน้าจอจะมืดลง ให้<strong>คลิกเมาส์ค้างแล้วลากครอบข้อความ</strong>ที่ต้องการ (ลากใหม่ได้จนกว่าจะพอดี)
              </li>
              <li>
                กดปุ่ม <strong>✓ จับข้อความ</strong> หรือกด{" "}
                <kbd className="px-1.5 py-0.5 rounded bg-ink/5 dark:bg-white/5 border border-line dark:border-line-dark font-mono">
                  Enter
                </kbd>{" "}
                เพื่อเริ่มอ่านข้อความ
              </li>
              <li>
                ตรวจสอบและแก้ไขข้อความในหน้าต่างผลลัพธ์ แล้วกดยืนยันเพื่อนำไปแปลภาษา
              </li>
            </ol>
          ) : (
            <ol className="text-xs text-ink-soft dark:text-ink-dark/70 space-y-2 list-decimal list-inside leading-relaxed">
              <li>
                คลิกปุ่ม <strong>&quot;Capture Screen Text&quot;</strong> ด้านบน หรือกดคีย์ลัด{" "}
                <kbd className="px-1.5 py-0.5 rounded bg-ink/5 dark:bg-white/5 border border-line dark:border-line-dark font-mono">
                  Ctrl + Shift + E
                </kbd>
              </li>
              <li>เลือกหน้าจอ, หน้าต่างโปรแกรม หรือแท็บที่ต้องการจับภาพ</li>
              <li>
                เมื่อหน้าจอขึ้นกรอบสีดำ ให้<strong>คลิกเมาส์ค้างแล้วลากครอบข้อความ</strong>ภาษาญี่ปุ่นหรืออังกฤษ
              </li>
              <li>
                กดปุ่ม <strong>Capture Text</strong> หรือกด{" "}
                <kbd className="px-1.5 py-0.5 rounded bg-ink/5 dark:bg-white/5 border border-line dark:border-line-dark font-mono">
                  Enter
                </kbd>{" "}
                เพื่ออ่านข้อความด้วย Gemini OCR
              </li>
              <li>ตรวจสอบและแก้ไขข้อความในหน้าต่างผลลัพธ์ แล้วกดยืนยันเพื่อนำไปแปลภาษา</li>
            </ol>
          )}
        </div>
      )}

      {/* Mode 2: File Upload Box */}
      {mode === "upload" && (
        <div className="border border-line dark:border-line-dark rounded-xl p-5 mb-5 bg-paper dark:bg-paper-dark">
          <input
            ref={fileInputRef}
            type="file"
            accept="image/jpeg,image/jpg,image/png,image/webp"
            className="hidden"
            onChange={(e) => {
              const f = e.target.files?.[0];
              if (f) handleFileSelect(f);
              e.target.value = "";
            }}
          />
          {!imagePreview ? (
            <div
              onDragOver={(e) => {
                e.preventDefault();
                setIsDragOver(true);
              }}
              onDragLeave={() => setIsDragOver(false)}
              onDrop={(e) => {
                e.preventDefault();
                setIsDragOver(false);
                const f = e.dataTransfer.files?.[0];
                if (f) handleFileSelect(f);
              }}
              onClick={() => fileInputRef.current?.click()}
              data-drag-over={isDragOver ? "true" : "false"}
              className={`kotoba-dropzone cursor-pointer w-full flex flex-col items-center justify-center gap-2.5 border-2 border-dashed rounded-xl py-10 transition-colors ${isDragOver
                ? "border-ai-500 bg-ai-50/50 dark:bg-ai-700/20 text-ai-600"
                : "border-line dark:border-line-dark text-ink-soft dark:text-ink-dark/60 hover:border-ai-300 hover:text-ai-600"
                }`}
            >
              <Upload size={24} className="kotoba-icon-upload" />
              <div className="text-center">
                <span className="text-sm font-medium">
                  คลิกเพื่อเลือกรูปภาพ หรือลากไฟล์มาวางที่นี่
                </span>
                <p className="text-xs text-ink-soft/70 dark:text-ink-dark/40 mt-1">
                  รองรับไฟล์ JPG, JPEG, PNG และ WEBP (ขนาดไม่เกิน 8MB)
                </p>
              </div>
            </div>
          ) : (
            <div>
              <div className="relative inline-block">
                {/* eslint-disable-next-line @next/next/no-img-element */}
                <img
                  src={imagePreview}
                  alt="ตัวอย่างรูปภาพที่อัปโหลด"
                  className="max-h-72 rounded-lg border border-line dark:border-line-dark object-contain"
                />
                <button
                  onClick={clearUploadedImage}
                  aria-label="ลบรูปภาพ"
                  className="kotoba-btn focus-ring absolute -top-2 -right-2 bg-paper dark:bg-paper-dark border border-line dark:border-line-dark rounded-full p-1 text-ink-soft hover:text-vermilion shadow"
                >
                  <X size={14} className="kotoba-icon-close" />
                </button>
              </div>
              <div className="mt-4 flex items-center gap-2">
                <button
                  onClick={handleExtractFromUploadedImage}
                  disabled={isOcrLoading}
                  className="kotoba-btn focus-ring inline-flex items-center gap-1.5 bg-ai-600 hover:bg-ai-700 disabled:opacity-60 text-white text-sm font-medium rounded-lg px-4 py-2 cursor-pointer"
                >
                  {isOcrLoading ? (
                    <Loader2 size={15} className="animate-spin" />
                  ) : (
                    <ScanText size={15} className="kotoba-icon-scan" />
                  )}
                  Extract Text from Image
                </button>
                <button
                  onClick={() => fileInputRef.current?.click()}
                  className="kotoba-btn focus-ring text-xs text-ink-soft dark:text-ink-dark/60 hover:text-ink dark:hover:text-ink-dark px-3 py-2 rounded-lg border border-line dark:border-line-dark"
                >
                  เลือกภาพใหม่
                </button>
              </div>
            </div>
          )}
        </div>
      )}

      {/* Loading Animation during OCR */}
      {isOcrLoading && (
        <div className="kotoba-reveal mb-5 p-4 rounded-xl border border-ai-200 dark:border-ai-700 bg-ai-50/80 dark:bg-ai-700/20 space-y-2.5 text-ai-700 dark:text-ai-200 text-sm">
          <div className="flex items-center justify-between gap-3">
            <div className="flex items-center gap-3">
              <Loader2 size={18} className="animate-spin text-ai-600 dark:text-ai-300" />
              <span>กำลังอ่านข้อความจากพื้นที่ที่เลือก...</span>
            </div>
            <button
              type="button"
              onClick={() => cancelActiveOcrRequest(true)}
              className="kotoba-btn focus-ring text-xs font-medium px-2.5 py-1 rounded border border-ai-300 dark:border-ai-600 hover:bg-ai-100 dark:hover:bg-ai-700/40"
            >
              ยกเลิก
            </button>
          </div>
          <div className="h-1 w-full rounded-full bg-ai-200/70 dark:bg-ai-700/50 overflow-hidden">
            <div className="kotoba-progress-indeterminate h-full w-1/2 rounded-full bg-ai-600 dark:bg-ai-300" />
          </div>
        </div>
      )}

      {/* Error Banner */}
      {ocrError && (
        <div className="kotoba-reveal mb-5 p-4 rounded-xl border border-vermilion/30 bg-vermilion/10 text-vermilion text-sm flex items-start justify-between gap-3">
          <div>
            <p className="font-medium">เกิดข้อผิดพลาดในการอ่านข้อความ</p>
            <p className="text-xs mt-0.5">{ocrError}</p>
          </div>
          <button onClick={() => setOcrError(null)} className="kotoba-btn focus-ring p-1 rounded hover:opacity-80">
            <X size={15} className="kotoba-icon-close" />
          </button>
        </div>
      )}

      {/* Textarea: Review & Edit Extracted Text */}
      <div className="border border-line dark:border-line-dark rounded-xl bg-paper dark:bg-paper-dark overflow-hidden shadow-sm">
        <div className="px-4 py-2.5 border-b border-line dark:border-line-dark flex flex-wrap items-center justify-between gap-2 text-xs text-ink-soft dark:text-ink-dark/60">
          <div className="flex flex-wrap items-center gap-2">
            <span>ข้อความที่ได้จาก Text Extractor / OCR (สามารถพิมพ์หรือแก้ไขได้ที่นี่)</span>
            {isElectron && lastElectronJobMeta && (
              <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[11px] font-medium bg-ai-50 dark:bg-ai-700/30 text-ai-700 dark:text-ai-200 border border-ai-200 dark:border-ai-600">
                {lastElectronJobMeta.engine === "windows" ? "Windows OCR" : "Gemini"}
                {typeof lastElectronJobMeta.durationMs === "number"
                  ? ` · ${(lastElectronJobMeta.durationMs / 1000).toFixed(2)}s`
                  : ""}
              </span>
            )}
          </div>
          <div className="flex items-center gap-2">
            {isElectron && lastElectronJobMeta && (
              <button
                type="button"
                disabled={isOcrLoading || !lastElectronJobMeta.hasRetainedCrop}
                onClick={handleRereadWithGemini}
                className="kotoba-btn focus-ring inline-flex items-center gap-1 text-[11px] font-medium px-2 py-1 rounded-md border border-ai-300 dark:border-ai-500 text-ai-700 dark:text-ai-200 hover:bg-ai-50 dark:hover:bg-ai-700/20 disabled:opacity-40 disabled:cursor-not-allowed"
              >
                <Sparkles size={12} className="kotoba-icon-sparkle" />
                อ่านใหม่ด้วย AI (Gemini)
              </button>
            )}
            <span>{text.length} ตัวอักษร</span>
          </div>
        </div>

        <textarea
          value={text}
          onChange={(e) => setText(e.target.value)}
          placeholder="ข้อความที่อ่านได้จากหน้าจอหรือรูปภาพจะปรากฏที่นี่... หรือพิมพ์/วางข้อความเพื่อนำไปแปลภาษา"
          rows={7}
          className="focus-ring w-full resize-y bg-transparent px-4 py-3 text-[15px] text-ink dark:text-ink-dark placeholder:text-ink-soft/50 dark:placeholder:text-ink-dark/30 leading-relaxed font-sans"
        />

        <div className="flex flex-wrap items-center gap-2 px-3 py-2.5 border-t border-line dark:border-line-dark bg-ai-50/30 dark:bg-ai-700/5">
          <button
            onClick={() => runDirectTranslate("Japanese")}
            disabled={translating || !text.trim()}
            className="kotoba-btn focus-ring inline-flex items-center gap-1.5 bg-ai-600 hover:bg-ai-700 text-white text-xs sm:text-sm font-medium rounded-lg px-3.5 py-2 disabled:opacity-50 cursor-pointer disabled:cursor-not-allowed"
          >
            {translating ? (
              <Loader2 size={14} className="animate-spin" />
            ) : (
              <LanguagesIcon className="kotoba-icon-translate" />
            )}
            Translation for Japan
          </button>

          <button
            onClick={() => runDirectTranslate("English")}
            disabled={translating || !text.trim()}
            className="kotoba-btn focus-ring inline-flex items-center gap-1.5 text-xs sm:text-sm text-ai-700 dark:text-ai-200 border border-ai-300 dark:border-ai-500 rounded-lg px-3.5 py-2 hover:bg-ai-50 dark:hover:bg-ai-700/20 disabled:opacity-50 cursor-pointer disabled:cursor-not-allowed"
          >
            {translating ? (
              <Loader2 size={14} className="animate-spin" />
            ) : (
              <LanguagesIcon className="kotoba-icon-translate" />
            )}
            Translation for English
          </button>

          <div className="flex-1" />

          <button
            onClick={handleCopy}
            disabled={!text}
            className="kotoba-btn focus-ring inline-flex items-center gap-1.5 text-xs text-ink-soft dark:text-ink-dark/60 hover:text-ink dark:hover:text-ink-dark px-2.5 py-2 rounded-lg border border-line dark:border-line-dark disabled:opacity-40"
          >
            {copied ? (
              <Check size={14} className="text-emerald-500 kotoba-icon-success-pop" />
            ) : (
              <Copy size={14} className="kotoba-icon-copy" />
            )}
            {copied ? "Copied" : "Copy Text"}
          </button>

          <button
            onClick={() => {
              resetDirectTranslationState();
              setText("");
              setLastElectronJobMeta(null);
              if (typeof window !== "undefined" && window.electronAPI?.clearRetainedOcrCrop) {
                void window.electronAPI.clearRetainedOcrCrop();
              }
            }}
            disabled={!text && !translationData && !translating}
            className="kotoba-btn focus-ring text-xs text-ink-soft dark:text-ink-dark/60 hover:text-vermilion px-2.5 py-2 rounded-lg disabled:opacity-40"
          >
            Clear
          </button>
        </div>
      </div>

      {/* Translation Error Banner */}
      {translateError && (
        <div className="kotoba-reveal mt-4 p-4 rounded-xl border border-vermilion/30 bg-vermilion/10 text-vermilion text-sm">
          <p>{translateError}</p>
          {retryGeminiParams && (
            <button
              type="button"
              disabled={translating}
              onClick={() => {
                const params = retryGeminiParams;
                void runDirectTranslate(params.sourceLanguage, {
                  forceRefresh: true,
                  forceProvider: "gemini",
                  capturedParams: params,
                });
              }}
              className="kotoba-btn focus-ring mt-2.5 inline-flex items-center gap-1.5 text-xs font-medium text-ai-700 dark:text-ai-200 bg-paper dark:bg-paper-dark border border-ai-300 dark:border-ai-500 rounded-lg px-3 py-1.5 hover:bg-ai-50 dark:hover:bg-ai-700/20 disabled:opacity-50"
            >
              <RotateCcw size={12} />
              {LOCAL_AI_RETRY_GEMINI_LABEL}
            </button>
          )}
        </div>
      )}

      {/* Translation Result Card (if user translates here) */}
      {translationData && (
        <div className="kotoba-reveal mt-6 border border-line dark:border-line-dark rounded-xl bg-paper dark:bg-paper-dark overflow-hidden shadow-sm">
          <div className="flex flex-wrap items-center justify-between gap-2 px-5 py-3 border-b border-line dark:border-line-dark bg-ai-50/50 dark:bg-ai-700/10">
            <div className="flex flex-wrap items-center gap-2">
              <span className="text-xs uppercase tracking-wide font-medium text-ai-700 dark:text-ai-300">
                {translationData.sourceLanguage} → {translationData.targetLanguage}
              </span>
              {translationSource && (
                <>
                  <span
                    className={
                      translationSource === "dictionary"
                        ? "inline-flex items-center px-2 py-0.5 rounded-full text-[11px] font-medium border bg-indigo-500/10 text-indigo-700 dark:text-indigo-300 border-indigo-500/30"
                        : translationSource === "local-ai" ||
                            (translationSource === "cache" && localAiModel !== null)
                          ? "inline-flex items-center px-2 py-0.5 rounded-full text-[11px] font-medium border bg-teal-500/10 text-teal-700 dark:text-teal-300 border-teal-500/30"
                          : translationSource === "cloud-ai" ||
                              (translationSource === "cache" && cloudAiInfo !== null)
                            ? "inline-flex items-center px-2 py-0.5 rounded-full text-[11px] font-medium border bg-sky-500/10 text-sky-700 dark:text-sky-300 border-sky-500/30"
                            : "inline-flex items-center px-2 py-0.5 rounded-full text-[11px] font-medium border bg-amber-500/10 text-amber-700 dark:text-amber-300 border-amber-500/30"
                    }
                  >
                    {translationSource === "dictionary"
                      ? (dictView?.badgeText ?? "จากพจนานุกรมในเครื่อง (0 Token)")
                      : translationSource === "local-ai"
                        ? buildLocalAiBadgeText(localAiModel)
                        : translationSource === "cloud-ai" && cloudAiInfo
                          ? buildCloudAiBadgeText(cloudAiInfo.preset, cloudAiInfo.model)
                          : translationSource === "saved"
                            ? "จากคลังที่บันทึกไว้"
                            : localAiModel !== null
                              ? buildLocalAiBadgeText(localAiModel, { fromCache: true })
                              : cloudAiInfo !== null
                                ? buildCloudAiBadgeText(cloudAiInfo.preset, cloudAiInfo.model, {
                                    fromCache: true,
                                  })
                                : "จากแคช (0 Token)"}
                  </span>
                  {dictView?.deinflectionPill && (
                    <span className="inline-flex items-center px-2 py-0.5 rounded-full text-[11px] border bg-indigo-500/5 text-indigo-700/90 dark:text-indigo-200/90 border-indigo-500/20">
                      {dictView.deinflectionPill}
                    </span>
                  )}
                  <button
                    type="button"
                    disabled={translating}
                    onClick={handleRetranslateDirect}
                    className="kotoba-btn focus-ring inline-flex items-center gap-1 text-[11px] font-medium text-ai-700 dark:text-ai-200 border border-ai-300 dark:border-ai-500 rounded-full px-2.5 py-0.5 hover:bg-ai-50 dark:hover:bg-ai-700/20 disabled:opacity-50 disabled:cursor-not-allowed"
                  >
                    {translating ? (
                      <Loader2 size={11} className="animate-spin" />
                    ) : (
                      <RotateCcw size={11} className="kotoba-icon-reset" />
                    )}
                    {translationSource === "dictionary"
                      ? (dictView?.escalateLabel ?? "แปลละเอียดด้วย AI")
                      : translationSource === "local-ai" ||
                          (translationSource === "cache" && localAiModel !== null)
                        ? LOCAL_AI_ESCALATE_GEMINI_LABEL
                        : "แปลใหม่"}
                  </button>
                </>
              )}
            </div>
            <button
              onClick={() => void handleCopyTranslation(translationData.translatedText)}
              className="kotoba-btn focus-ring inline-flex items-center gap-1.5 text-xs text-ink-soft hover:text-ai-600 dark:text-ink-dark/60 dark:hover:text-ai-300 rounded px-2 py-1"
            >
              {copiedTranslation ? (
                <Check size={13} className="text-emerald-500 kotoba-icon-success-pop" />
              ) : (
                <Copy size={13} className="kotoba-icon-copy" />
              )}
              {copiedTranslation ? "Copied" : "Copy Translation"}
            </button>
          </div>
          <div className="p-5 sm:p-6 space-y-4">
            <div>
              <p className="text-xs text-ink-soft dark:text-ink-dark/50 mb-1">คำแปลภาษาไทย:</p>
              <p className="text-xl sm:text-2xl text-ink dark:text-ink-dark font-medium leading-relaxed">
                {translationData.translatedText}
              </p>
              {dictView?.coverageHint && (
                <p className="mt-1.5 text-xs text-ink-soft dark:text-ink-dark/60">
                  {dictView.coverageHint}
                </p>
              )}
            </div>
            <div className="pt-3 border-t border-line dark:border-line-dark flex flex-wrap gap-2">
              <button
                onClick={handleSaveText}
                className={`kotoba-btn focus-ring inline-flex items-center gap-1.5 text-xs font-medium rounded-lg border border-ai-300 dark:border-ai-500 text-ai-700 dark:text-ai-100 px-3.5 py-2 hover:bg-ai-50 dark:hover:bg-ai-700/20 ${
                  savedTextFeedback ? "kotoba-feedback-pop bg-ai-50 dark:bg-ai-700/20" : ""
                }`}
              >
                {savedTextFeedback === "created"
                  ? "บันทึกแล้ว ✓"
                  : savedTextFeedback === "updated-filled"
                    ? "มีข้อความนี้อยู่แล้ว (อัปเดตข้อมูลที่ขาดให้แล้ว)"
                    : savedTextFeedback === "updated-unchanged"
                      ? "มีข้อความนี้อยู่ในคลังแล้ว"
                      : "บันทึกข้อความ (Save Text)"}
              </button>
              <button
                onClick={handleAddFlashcard}
                className={`kotoba-btn focus-ring inline-flex items-center gap-1.5 text-xs font-medium rounded-lg border border-vermilion/40 text-vermilion px-3.5 py-2 hover:bg-vermilion/10 ${
                  savedCard ? "kotoba-feedback-pop bg-vermilion/10" : ""
                }`}
              >
                {savedCard ? "เพิ่มลง Flashcards แล้ว ✓" : "สร้าง Flashcard"}
              </button>
            </div>
            {pendingDupCard && (
              <div className="kotoba-reveal flex flex-wrap items-center justify-between gap-2 rounded-lg border border-amber-500/30 bg-amber-500/10 px-3 py-2 text-xs">
                <span className="text-ink dark:text-ink-dark">มีการ์ดคำนี้อยู่แล้ว</span>
                <div className="flex items-center gap-1.5">
                  <button
                    type="button"
                    onClick={handleConfirmAddDuplicateCard}
                    className="kotoba-btn focus-ring rounded border border-vermilion/40 bg-paper dark:bg-paper-dark px-2.5 py-1 text-xs font-medium text-vermilion hover:bg-vermilion/10"
                  >
                    เพิ่มอยู่ดี
                  </button>
                  <button
                    type="button"
                    onClick={() => setPendingDupCard(null)}
                    aria-label="ปิดข้อความแจ้งเตือน"
                    className="kotoba-btn focus-ring rounded p-1 text-ink-soft hover:text-ink dark:text-ink-dark/60 dark:hover:text-ink-dark"
                  >
                    <X size={13} className="kotoba-icon-close" />
                  </button>
                </div>
              </div>
            )}
          </div>
        </div>
      )}

      {/* Screen Region Selection Overlay */}
      {screenCanvas && (
        <ScreenRegionSelector
          sourceCanvas={screenCanvas}
          onConfirm={handleRegionSelected}
          onCancel={clearScreenCanvas}
        />
      )}

      {/* OCR Result Modal Popup */}
      {modalText !== null && (
        <OcrResultModal
          initialText={modalText}
          engineMeta={isElectron ? lastElectronJobMeta : null}
          isRereading={isElectron && isOcrLoading}
          rereadError={isElectron ? ocrError : null}
          onRereadWithGemini={isElectron ? handleRereadWithGemini : undefined}
          onConfirm={handleModalConfirm}
          onCaptureAgain={handleModalCaptureAgain}
          onCancel={handleModalCancel}
        />
      )}
    </div>
  );
}

function LanguagesIcon({ className }: { className?: string }) {
  return (
    <svg
      xmlns="http://www.w3.org/2000/svg"
      width="15"
      height="15"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="2"
      strokeLinecap="round"
      strokeLinejoin="round"
      className={className}
    >
      <path d="m5 8 6 6" />
      <path d="m4 14 6-6 2-3" />
      <path d="M2 5h12" />
      <path d="M7 2h1" />
      <path d="m22 22-5-10-5 10" />
      <path d="M14 18h6" />
    </svg>
  );
}
