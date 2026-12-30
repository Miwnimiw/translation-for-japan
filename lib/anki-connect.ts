// AnkiConnect Local Integration (127.0.0.1:8765) for 1-Click Sentence Mining
// with automatic game screenshot + WAV audio export.
// Enforces strict loopback URL validation; zero external dependencies.

import { synthesizeTtsWavBase64 } from "./tts-engine";
import type { SourceLanguage } from "./types";

export interface AnkiFieldMapping {
  word: string;
  reading: string;
  meaning: string;
  sentence: string;
  sentenceTranslation: string;
  picture: string;
  audio: string;
}

export interface AnkiSettings {
  enabled: boolean;
  endpointUrl: string;
  deckName: string;
  modelName: string;
  tags: string;
  includeScreenshot: boolean;
  includeAudio: boolean;
  allowDuplicate: boolean;
  fields: AnkiFieldMapping;
}

export interface AnkiCardExportInput {
  word: string;
  reading?: string | null;
  meaning: string;
  sentence?: string;
  sentenceTranslation?: string;
  screenshotBase64?: string | null;
  screenshotFilename?: string | null;
  audioBase64?: string | null;
  audioFilename?: string | null;
}

export const DEFAULT_ANKI_SETTINGS: AnkiSettings = {
  enabled: false,
  endpointUrl: "http://127.0.0.1:8765",
  deckName: "Default",
  modelName: "Basic",
  tags: "kotoba screen-translator",
  includeScreenshot: true,
  includeAudio: true,
  allowDuplicate: false,
  fields: {
    word: "Front",
    reading: "",
    meaning: "Back",
    sentence: "Back",
    sentenceTranslation: "Back",
    picture: "Back",
    audio: "Back",
  },
};

const ANKI_SETTINGS_KEY = "kotoba.anki.settings.v1";
const STRICT_LOOPBACK_RE = /^http:\/\/(127\.0\.0\.1|localhost):(\d{1,5})\/?$/i;

export class AnkiConnectError extends Error {
  readonly code: string;
  readonly httpStatus: number;

  constructor(code: string, message: string, httpStatus = 502) {
    super(message);
    this.name = "AnkiConnectError";
    this.code = code;
    this.httpStatus = httpStatus;
  }
}

export function validateAnkiLoopbackUrl(rawUrl: string): string {
  if (typeof rawUrl !== "string") {
    throw new AnkiConnectError("ANKI_INVALID_URL", "URL ของ AnkiConnect ไม่ถูกต้อง", 400);
  }
  const trimmed = rawUrl.trim();
  const match = STRICT_LOOPBACK_RE.exec(trimmed);
  if (!match || trimmed.includes("@") || trimmed.includes("?") || trimmed.includes("#")) {
    throw new AnkiConnectError(
      "ANKI_INVALID_URL",
      "อนุญาตเฉพาะ URL ภายในเครื่อง http://127.0.0.1:8765 หรือ http://localhost:<port> เท่านั้น",
      400
    );
  }
  const port = Number(match[2]);
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    throw new AnkiConnectError("ANKI_INVALID_URL", "หมายเลขพอร์ตของ AnkiConnect ไม่ถูกต้อง", 400);
  }
  return `http://${match[1].toLowerCase()}:${port}`;
}

function escapeHtml(raw: string): string {
  return raw
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

/**
 * Maps Kotoba card values + optional media tags into Anki note fields.
 * If multiple logical slots target the same Anki field (e.g. "Back"), joins them cleanly with `<br>`.
 */
export function buildAnkiNoteFields(
  card: AnkiCardExportInput,
  mapping: AnkiFieldMapping,
  media?: { pictureFilename?: string | null; audioFilename?: string | null }
): Record<string, string> {
  const buckets = new Map<string, string[]>();
  const append = (fieldName: string | undefined, html: string) => {
    const target = (fieldName ?? "").trim();
    if (!target || !html.trim()) return;
    const list = buckets.get(target) ?? [];
    list.push(html.trim());
    buckets.set(target, list);
  };

  if (card.word.trim()) {
    append(mapping.word, escapeHtml(card.word.trim()));
  }
  if (card.reading && card.reading.trim() && card.reading.trim() !== card.word.trim()) {
    append(mapping.reading, escapeHtml(card.reading.trim()));
  }
  if (card.meaning.trim()) {
    append(mapping.meaning, escapeHtml(card.meaning.trim()));
  }
  if (card.sentence && card.sentence.trim()) {
    append(mapping.sentence, escapeHtml(card.sentence.trim()));
  }
  if (card.sentenceTranslation && card.sentenceTranslation.trim()) {
    append(mapping.sentenceTranslation, escapeHtml(card.sentenceTranslation.trim()));
  }
  if (media?.pictureFilename) {
    append(mapping.picture, `<img src="${escapeHtml(media.pictureFilename)}">`);
  }
  if (media?.audioFilename) {
    append(mapping.audio, `[sound:${media.audioFilename}]`);
  }

  const out: Record<string, string> = {};
  for (const [fieldName, parts] of buckets.entries()) {
    out[fieldName] = parts.join("<br>");
  }
  return out;
}

export async function invokeAnkiConnect<T = unknown>(
  endpointUrl: string,
  action: string,
  params: Record<string, unknown> = {},
  options?: { signal?: AbortSignal; timeoutMs?: number; fetchImpl?: typeof fetch }
): Promise<T> {
  const canonical = validateAnkiLoopbackUrl(endpointUrl);
  const fetchFn = options?.fetchImpl ?? fetch;

  const controller = new AbortController();
  let reason: "user" | "timeout" | null = null;
  const onAbort = () => {
    reason = "user";
    controller.abort();
  };
  if (options?.signal) {
    if (options.signal.aborted) {
      throw new AnkiConnectError("ANKI_ABORTED", "ยกเลิกการส่งการ์ดเข้า Anki แล้ว", 499);
    }
    options.signal.addEventListener("abort", onAbort, { once: true });
  }

  const timer = setTimeout(() => {
    reason = "timeout";
    controller.abort();
  }, options?.timeoutMs ?? 8_000);

  let res: Response;
  try {
    res = await fetchFn(canonical, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ action, version: 6, params }),
      redirect: "error",
      signal: controller.signal,
    });
  } catch {
    if (reason === "user" || options?.signal?.aborted) {
      throw new AnkiConnectError("ANKI_ABORTED", "ยกเลิกการส่งการ์ดเข้า Anki แล้ว", 499);
    }
    if (reason === "timeout") {
      throw new AnkiConnectError("ANKI_TIMEOUT", "AnkiConnect ตอบกลับช้าเกินกำหนด", 504);
    }
    throw new AnkiConnectError(
      "ANKI_OFFLINE",
      "ไม่สามารถเชื่อมต่อ AnkiConnect ได้ กรุณาเปิดโปรแกรม Anki และติดตั้งปลั๊กอิน AnkiConnect (รหัส 2055492159)",
      503
    );
  } finally {
    clearTimeout(timer);
    if (options?.signal) options.signal.removeEventListener("abort", onAbort);
  }

  if (!res.ok) {
    throw new AnkiConnectError(
      "ANKI_HTTP_ERROR",
      `AnkiConnect ตอบกลับผิดพลาด (HTTP ${res.status})`,
      502
    );
  }

  const json = (await res.json()) as { result?: T; error?: string | null };
  if (json.error) {
    const lower = json.error.toLowerCase();
    if (lower.includes("duplicate")) {
      throw new AnkiConnectError("ANKI_DUPLICATE", "มีการ์ดคำนี้อยู่แล้วใน Deck ของ Anki", 409);
    }
    throw new AnkiConnectError("ANKI_API_ERROR", `AnkiConnect: ${json.error}`, 400);
  }

  return json.result as T;
}

// -------------------------------------------------------------
// Client Settings Persistence
// -------------------------------------------------------------

export function sanitizeAnkiSettings(raw: unknown): AnkiSettings {
  if (!raw || typeof raw !== "object") return { ...DEFAULT_ANKI_SETTINGS };
  const obj = raw as Partial<AnkiSettings>;
  const f = (obj.fields && typeof obj.fields === "object" ? obj.fields : {}) as Partial<AnkiFieldMapping>;
  return {
    enabled: Boolean(obj.enabled),
    endpointUrl:
      typeof obj.endpointUrl === "string" && obj.endpointUrl.trim()
        ? obj.endpointUrl.trim()
        : DEFAULT_ANKI_SETTINGS.endpointUrl,
    deckName:
      typeof obj.deckName === "string" && obj.deckName.trim()
        ? obj.deckName.trim()
        : DEFAULT_ANKI_SETTINGS.deckName,
    modelName:
      typeof obj.modelName === "string" && obj.modelName.trim()
        ? obj.modelName.trim()
        : DEFAULT_ANKI_SETTINGS.modelName,
    tags: typeof obj.tags === "string" ? obj.tags : DEFAULT_ANKI_SETTINGS.tags,
    includeScreenshot: obj.includeScreenshot !== false,
    includeAudio: obj.includeAudio !== false,
    allowDuplicate: Boolean(obj.allowDuplicate),
    fields: {
      word: typeof f.word === "string" ? f.word : DEFAULT_ANKI_SETTINGS.fields.word,
      reading: typeof f.reading === "string" ? f.reading : DEFAULT_ANKI_SETTINGS.fields.reading,
      meaning: typeof f.meaning === "string" ? f.meaning : DEFAULT_ANKI_SETTINGS.fields.meaning,
      sentence: typeof f.sentence === "string" ? f.sentence : DEFAULT_ANKI_SETTINGS.fields.sentence,
      sentenceTranslation:
        typeof f.sentenceTranslation === "string"
          ? f.sentenceTranslation
          : DEFAULT_ANKI_SETTINGS.fields.sentenceTranslation,
      picture: typeof f.picture === "string" ? f.picture : DEFAULT_ANKI_SETTINGS.fields.picture,
      audio: typeof f.audio === "string" ? f.audio : DEFAULT_ANKI_SETTINGS.fields.audio,
    },
  };
}

export function getAnkiSettings(): AnkiSettings {
  if (typeof window === "undefined") return { ...DEFAULT_ANKI_SETTINGS };
  try {
    const raw = window.localStorage.getItem(ANKI_SETTINGS_KEY);
    if (!raw) return { ...DEFAULT_ANKI_SETTINGS };
    return sanitizeAnkiSettings(JSON.parse(raw));
  } catch {
    return { ...DEFAULT_ANKI_SETTINGS };
  }
}

export function saveAnkiSettings(patch: Partial<AnkiSettings>): AnkiSettings {
  const cur = getAnkiSettings();
  const next = sanitizeAnkiSettings({
    ...cur,
    ...patch,
    fields: patch.fields ? { ...cur.fields, ...patch.fields } : cur.fields,
  });
  if (typeof window !== "undefined") {
    try {
      window.localStorage.setItem(ANKI_SETTINGS_KEY, JSON.stringify(next));
    } catch {
      /* ignore */
    }
  }
  return next;
}

/**
 * High-level 1-click Sentence Mining helper for Overlay Hover Popup & History:
 * automatically attaches latest game ROI screenshot (Electron RAM) and WAV TTS clip
 * before sending the note to local AnkiConnect (`POST /api/anki`).
 */
export async function exportCardToAnkiWithMedia(params: {
  word: string;
  reading?: string | null;
  meaning: string;
  sentence?: string;
  sentenceTranslation?: string;
  language: SourceLanguage;
  overrideSettings?: AnkiSettings;
}): Promise<{
  ok: boolean;
  noteId?: number;
  attachedPicture?: boolean;
  attachedAudio?: boolean;
  error?: string;
}> {
  const settings = params.overrideSettings ?? getAnkiSettings();
  if (!settings.enabled) {
    return {
      ok: false,
      error: "ยังไม่ได้เปิดใช้งาน AnkiConnect — เปิดและทดสอบการเชื่อมต่อได้ในหน้า ScreenTranslator",
    };
  }

  let screenshotBase64: string | null = null;
  let screenshotFilename: string | null = null;
  if (settings.includeScreenshot && settings.fields.picture.trim()) {
    try {
      const snap = await window.electronAPI?.getLatestScreenOcrSnapshot?.();
      if (snap?.base64) {
        screenshotBase64 = snap.base64;
        screenshotFilename = `kotoba_game_${snap.capturedAt || Date.now()}.png`;
      }
    } catch {
      /* optional media */
    }
  }

  let audioBase64: string | null = null;
  let audioFilename: string | null = null;
  if (settings.includeAudio && settings.fields.audio.trim()) {
    const speakTarget = params.word.trim() || params.sentence?.trim() || "";
    const wav = await synthesizeTtsWavBase64(speakTarget, params.language);
    if (wav) {
      audioBase64 = wav.base64;
      audioFilename = wav.filename;
    }
  }

  const tags = settings.tags
    .split(/[\s,]+/)
    .map((t) => t.trim())
    .filter(Boolean);

  try {
    const res = await fetch("/api/anki", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        action: "addNote",
        endpointUrl: settings.endpointUrl,
        deckName: settings.deckName,
        modelName: settings.modelName,
        tags: tags.length > 0 ? tags : ["kotoba"],
        allowDuplicate: settings.allowDuplicate,
        fields: settings.fields,
        card: {
          word: params.word,
          reading: params.reading ?? null,
          meaning: params.meaning,
          sentence: params.sentence,
          sentenceTranslation: params.sentenceTranslation,
          screenshotBase64,
          screenshotFilename,
          audioBase64,
          audioFilename,
        },
      }),
    });

    const data = await res.json();
    if (!res.ok || !data?.success) {
      return {
        ok: false,
        error: data?.error?.message || "ส่งการ์ดเข้า Anki ไม่สำเร็จ",
      };
    }

    return {
      ok: true,
      noteId: data.noteId,
      attachedPicture: Boolean(data.attachedPicture),
      attachedAudio: Boolean(data.attachedAudio),
    };
  } catch (err) {
    return {
      ok: false,
      error: err instanceof Error ? err.message : "เชื่อมต่อเซิร์ฟเวอร์ Anki ไม่สำเร็จ",
    };
  }
}
