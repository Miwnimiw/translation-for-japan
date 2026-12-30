// Multi-Engine TTS (Web Speech / VOICEVOX Local / Windows SAPI5) + Auto-Speak settings.
// Enforces strict loopback validation for VOICEVOX endpoints (127.0.0.1 / localhost only).

import type { SourceLanguage } from "./types";

export type TtsEngineId = "web-speech" | "voicevox" | "windows-sapi";

export interface VoicevoxSpeakerOption {
  id: number;
  name: string;
  style: string;
  label: string;
}

export interface TtsSettings {
  engine: TtsEngineId;
  autoSpeak: boolean;
  rate: number; // 0.6..1.6
  volume: number; // 0.1..1.0
  webVoiceName: string;
  voicevoxUrl: string;
  voicevoxSpeakerId: number;
  sapiVoiceName: string;
}

export const DEFAULT_TTS_SETTINGS: TtsSettings = {
  engine: "web-speech",
  autoSpeak: false,
  rate: 1.0,
  volume: 0.95,
  webVoiceName: "",
  voicevoxUrl: "http://127.0.0.1:50021",
  voicevoxSpeakerId: 1,
  sapiVoiceName: "",
};

const TTS_SETTINGS_KEY = "kotoba.tts.settings.v1";
const TTS_EVENT = "kotoba:tts-settings-changed";
const STRICT_LOOPBACK_RE = /^http:\/\/(127\.0\.0\.1|localhost):(\d{1,5})\/?$/i;

export class TtsEngineError extends Error {
  readonly code: string;
  readonly httpStatus: number;

  constructor(code: string, message: string, httpStatus = 502) {
    super(message);
    this.name = "TtsEngineError";
    this.code = code;
    this.httpStatus = httpStatus;
  }
}

/**
 * Strictly validates that a local TTS server URL (e.g. VOICEVOX) points ONLY to
 * `http://127.0.0.1:<port>` or `http://localhost:<port>` with no credentials, query, or path.
 */
export function validateTtsLoopbackUrl(rawUrl: string): string {
  if (typeof rawUrl !== "string") {
    throw new TtsEngineError("TTS_INVALID_URL", "URL ของ VOICEVOX ไม่ถูกต้อง", 400);
  }
  const trimmed = rawUrl.trim();
  const match = STRICT_LOOPBACK_RE.exec(trimmed);
  if (!match || trimmed.includes("@") || trimmed.includes("?") || trimmed.includes("#")) {
    throw new TtsEngineError(
      "TTS_INVALID_URL",
      "อนุญาตเฉพาะ URL ภายในเครื่อง http://127.0.0.1:<port> หรือ http://localhost:<port> เท่านั้น",
      400
    );
  }
  const port = Number(match[2]);
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    throw new TtsEngineError("TTS_INVALID_URL", "หมายเลขพอร์ตของ VOICEVOX ไม่ถูกต้อง", 400);
  }
  return `http://${match[1].toLowerCase()}:${port}`;
}

async function fetchLocalTts(
  url: string,
  init: Omit<RequestInit, "signal">,
  options?: { signal?: AbortSignal; timeoutMs?: number; fetchImpl?: typeof fetch }
): Promise<Response> {
  const fetchFn = options?.fetchImpl ?? fetch;
  const controller = new AbortController();
  let reason: "user" | "timeout" | null = null;
  const onAbort = () => {
    reason = "user";
    controller.abort();
  };
  if (options?.signal) {
    if (options.signal.aborted) {
      throw new TtsEngineError("TTS_ABORTED", "ยกเลิกการสร้างเสียงแล้ว", 499);
    }
    options.signal.addEventListener("abort", onAbort, { once: true });
  }

  const timeoutMs = options?.timeoutMs ?? 12_000;
  const timer = setTimeout(() => {
    reason = "timeout";
    controller.abort();
  }, timeoutMs);

  try {
    return await fetchFn(url, {
      ...init,
      redirect: "error",
      signal: controller.signal,
    });
  } catch (err) {
    if (reason === "user" || options?.signal?.aborted) {
      throw new TtsEngineError("TTS_ABORTED", "ยกเลิกการสร้างเสียงแล้ว", 499);
    }
    if (reason === "timeout") {
      throw new TtsEngineError("TTS_TIMEOUT", "VOICEVOX ตอบกลับช้าเกินกำหนด", 504);
    }
    throw new TtsEngineError(
      "TTS_OFFLINE",
      "ไม่สามารถเชื่อมต่อ VOICEVOX ได้ กรุณาเปิดโปรแกรม VOICEVOX ในเครื่องก่อน",
      503
    );
  } finally {
    clearTimeout(timer);
    if (options?.signal) {
      options.signal.removeEventListener("abort", onAbort);
    }
  }
}

/**
 * Fetches available VOICEVOX speakers & styles from local VOICEVOX engine (`GET /speakers`).
 */
export async function listVoicevoxSpeakers(
  baseUrl: string,
  options?: { signal?: AbortSignal; timeoutMs?: number; fetchImpl?: typeof fetch }
): Promise<VoicevoxSpeakerOption[]> {
  const canonical = validateTtsLoopbackUrl(baseUrl);
  const res = await fetchLocalTts(
    `${canonical}/speakers`,
    { method: "GET", headers: { Accept: "application/json" } },
    { ...options, timeoutMs: options?.timeoutMs ?? 5_000 }
  );
  if (!res.ok) {
    throw new TtsEngineError(
      "VOICEVOX_HTTP_ERROR",
      `โหลดรายชื่อเสียง VOICEVOX ไม่สำเร็จ (HTTP ${res.status})`,
      502
    );
  }
  const raw: unknown = await res.json();
  if (!Array.isArray(raw)) return [];

  const out: VoicevoxSpeakerOption[] = [];
  for (const sp of raw) {
    if (!sp || typeof sp !== "object") continue;
    const obj = sp as { name?: unknown; styles?: unknown };
    const name = typeof obj.name === "string" ? obj.name.trim() : "";
    if (!name || !Array.isArray(obj.styles)) continue;
    for (const st of obj.styles) {
      if (!st || typeof st !== "object") continue;
      const sObj = st as { id?: unknown; name?: unknown };
      if (typeof sObj.id === "number" && Number.isFinite(sObj.id)) {
        const styleName = typeof sObj.name === "string" ? sObj.name.trim() : "Normal";
        out.push({
          id: sObj.id,
          name,
          style: styleName,
          label: `${name} (${styleName})`,
        });
      }
    }
  }
  return out;
}

/**
 * 2-step VOICEVOX WAV synthesis:
 * 1) `POST /audio_query?text=...&speaker=<id>`
 * 2) Adjust `speedScale`, then `POST /synthesis?speaker=<id>` -> raw WAV bytes.
 */
export async function synthesizeVoicevoxWav(params: {
  baseUrl: string;
  text: string;
  speakerId: number;
  rate?: number;
  signal?: AbortSignal;
  timeoutMs?: number;
  fetchImpl?: typeof fetch;
}): Promise<Uint8Array> {
  const canonical = validateTtsLoopbackUrl(params.baseUrl);
  const trimmed = params.text.trim();
  if (!trimmed) {
    throw new TtsEngineError("TTS_EMPTY", "ไม่มีข้อความสำหรับอ่านออกเสียง", 400);
  }
  const speaker = Math.max(0, Math.floor(params.speakerId));
  const rate =
    typeof params.rate === "number" && Number.isFinite(params.rate)
      ? Math.max(0.5, Math.min(2.0, params.rate))
      : 1.0;

  const queryRes = await fetchLocalTts(
    `${canonical}/audio_query?text=${encodeURIComponent(trimmed)}&speaker=${speaker}`,
    { method: "POST", headers: { Accept: "application/json" } },
    params
  );
  if (!queryRes.ok) {
    throw new TtsEngineError(
      "VOICEVOX_QUERY_FAILED",
      `VOICEVOX audio_query ผิดพลาด (HTTP ${queryRes.status})`,
      502
    );
  }

  const queryJson = (await queryRes.json()) as Record<string, unknown>;
  queryJson.speedScale = rate;

  const synthRes = await fetchLocalTts(
    `${canonical}/synthesis?speaker=${speaker}`,
    {
      method: "POST",
      headers: { "Content-Type": "application/json", Accept: "audio/wav" },
      body: JSON.stringify(queryJson),
    },
    params
  );
  if (!synthRes.ok) {
    throw new TtsEngineError(
      "VOICEVOX_SYNTH_FAILED",
      `VOICEVOX สร้างไฟล์เสียงไม่สำเร็จ (HTTP ${synthRes.status})`,
      502
    );
  }

  const buf = await synthRes.arrayBuffer();
  return new Uint8Array(buf);
}

// -------------------------------------------------------------
// Client Settings Persistence & Playback Controller
// -------------------------------------------------------------

function clamp(n: number, min: number, max: number, fallback: number): number {
  if (typeof n !== "number" || !Number.isFinite(n)) return fallback;
  return Math.max(min, Math.min(max, n));
}

export function sanitizeTtsSettings(raw: unknown): TtsSettings {
  if (!raw || typeof raw !== "object") return { ...DEFAULT_TTS_SETTINGS };
  const obj = raw as Partial<TtsSettings>;
  const engine: TtsEngineId =
    obj.engine === "voicevox" || obj.engine === "windows-sapi" ? obj.engine : "web-speech";
  return {
    engine,
    autoSpeak: Boolean(obj.autoSpeak),
    rate: Math.round(clamp(obj.rate ?? 1.0, 0.6, 1.6, 1.0) * 100) / 100,
    volume: Math.round(clamp(obj.volume ?? 0.95, 0.1, 1.0, 0.95) * 100) / 100,
    webVoiceName: typeof obj.webVoiceName === "string" ? obj.webVoiceName : "",
    voicevoxUrl:
      typeof obj.voicevoxUrl === "string" && obj.voicevoxUrl.trim()
        ? obj.voicevoxUrl.trim()
        : DEFAULT_TTS_SETTINGS.voicevoxUrl,
    voicevoxSpeakerId:
      typeof obj.voicevoxSpeakerId === "number" && Number.isFinite(obj.voicevoxSpeakerId)
        ? Math.max(0, Math.floor(obj.voicevoxSpeakerId))
        : 1,
    sapiVoiceName: typeof obj.sapiVoiceName === "string" ? obj.sapiVoiceName : "",
  };
}

export function getTtsSettings(): TtsSettings {
  if (typeof window === "undefined") return { ...DEFAULT_TTS_SETTINGS };
  try {
    const raw = window.localStorage.getItem(TTS_SETTINGS_KEY);
    if (!raw) return { ...DEFAULT_TTS_SETTINGS };
    return sanitizeTtsSettings(JSON.parse(raw));
  } catch {
    return { ...DEFAULT_TTS_SETTINGS };
  }
}

export function saveTtsSettings(patch: Partial<TtsSettings>): TtsSettings {
  const next = sanitizeTtsSettings({ ...getTtsSettings(), ...patch });
  if (typeof window !== "undefined") {
    try {
      window.localStorage.setItem(TTS_SETTINGS_KEY, JSON.stringify(next));
      window.dispatchEvent(new CustomEvent(TTS_EVENT, { detail: next }));
    } catch {
      /* ignore */
    }
  }
  return next;
}

export function subscribeTtsSettings(cb: (settings: TtsSettings) => void): () => void {
  if (typeof window === "undefined") return () => {};
  const onCustom = () => cb(getTtsSettings());
  const onStorage = (e: StorageEvent) => {
    if (e.key === TTS_SETTINGS_KEY) cb(getTtsSettings());
  };
  window.addEventListener(TTS_EVENT, onCustom);
  window.addEventListener("storage", onStorage);
  return () => {
    window.removeEventListener(TTS_EVENT, onCustom);
    window.removeEventListener("storage", onStorage);
  };
}

let activeAudioEl: HTMLAudioElement | null = null;
let activeTtsAbort: AbortController | null = null;

export function stopActiveTts(): void {
  if (activeTtsAbort) {
    activeTtsAbort.abort();
    activeTtsAbort = null;
  }
  if (activeAudioEl) {
    try {
      activeAudioEl.pause();
      activeAudioEl.src = "";
    } catch {
      /* ignore */
    }
    activeAudioEl = null;
  }
  if (typeof window !== "undefined" && "speechSynthesis" in window) {
    try {
      window.speechSynthesis.cancel();
    } catch {
      /* ignore */
    }
  }
}

/**
 * Generates a WAV base64 audio clip for Anki export (VOICEVOX or Windows SAPI5).
 * Returns `null` when using `web-speech` (which has no raw audio export) or on error.
 */
export async function synthesizeTtsWavBase64(
  text: string,
  lang: SourceLanguage,
  overrideSettings?: TtsSettings
): Promise<{ base64: string; filename: string } | null> {
  const trimmed = text.trim();
  if (!trimmed) return null;
  const settings = overrideSettings ?? getTtsSettings();
  const engine: "voicevox" | "windows-sapi" =
    settings.engine === "voicevox" ? "voicevox" : "windows-sapi";

  try {
    const res = await fetch("/api/tts", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        action: "synthesize",
        engine,
        text: trimmed,
        lang,
        rate: settings.rate,
        voicevoxUrl: settings.voicevoxUrl,
        voicevoxSpeakerId: settings.voicevoxSpeakerId,
        sapiVoiceName: settings.sapiVoiceName,
      }),
    });
    const data = await res.json();
    if (!res.ok || !data?.success || typeof data.audioBase64 !== "string") {
      return null;
    }
    return {
      base64: data.audioBase64,
      filename: `kotoba_tts_${Date.now()}.wav`,
    };
  } catch {
    return null;
  }
}

/**
 * Speaks text immediately using the user's configured TTS engine, cancelling any
 * previously playing utterance so subtitles never talk over each other.
 */
export async function speakWithConfiguredTts(
  text: string,
  lang: SourceLanguage,
  overrideSettings?: TtsSettings
): Promise<{ ok: boolean; error?: string }> {
  const trimmed = text.trim();
  if (!trimmed || typeof window === "undefined") return { ok: false };

  stopActiveTts();
  const settings = overrideSettings ?? getTtsSettings();

  if (settings.engine === "web-speech") {
    if (!("speechSynthesis" in window)) {
      return { ok: false, error: "เบราว์เซอร์ไม่รองรับ Web Speech TTS" };
    }
    try {
      const utter = new SpeechSynthesisUtterance(trimmed);
      utter.lang = lang === "English" ? "en-US" : "ja-JP";
      utter.rate = settings.rate;
      utter.volume = settings.volume;
      if (settings.webVoiceName) {
        const match = window.speechSynthesis
          .getVoices()
          .find((v) => v.name === settings.webVoiceName);
        if (match) utter.voice = match;
      }
      window.speechSynthesis.speak(utter);
      return { ok: true };
    } catch {
      return { ok: false, error: "ไม่สามารถเล่นเสียง Web Speech ได้" };
    }
  }

  const controller = new AbortController();
  activeTtsAbort = controller;

  try {
    const res = await fetch("/api/tts", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        action: "synthesize",
        engine: settings.engine,
        text: trimmed,
        lang,
        rate: settings.rate,
        voicevoxUrl: settings.voicevoxUrl,
        voicevoxSpeakerId: settings.voicevoxSpeakerId,
        sapiVoiceName: settings.sapiVoiceName,
      }),
      signal: controller.signal,
    });
    const data = await res.json();
    if (controller.signal.aborted) return { ok: false };
    if (!res.ok || !data?.success || typeof data.audioBase64 !== "string") {
      return { ok: false, error: data?.error?.message || "สร้างเสียงไม่สำเร็จ" };
    }

    const audio = new Audio(`data:audio/wav;base64,${data.audioBase64}`);
    audio.volume = settings.volume;
    activeAudioEl = audio;
    await audio.play();
    return { ok: true };
  } catch (err) {
    if (controller.signal.aborted) return { ok: false };
    return {
      ok: false,
      error: err instanceof Error ? err.message : "ไม่สามารถเล่นเสียง TTS ได้",
    };
  } finally {
    if (activeTtsAbort === controller) activeTtsAbort = null;
  }
}
