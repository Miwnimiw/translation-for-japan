// SSR-safe settings persistence and pure helpers for Pillar 3: Local AI Zero-Token Mode.
// Never throws when localStorage is unavailable or contains malformed data.

export type LocalAiPreset = "ollama" | "lmstudio" | "custom";

export const LOCAL_AI_PRESETS = {
  ollama: "http://127.0.0.1:11434",
  lmstudio: "http://127.0.0.1:1234",
} as const;

export const LOCAL_AI_ENABLED_KEY = "kotoba.localAi.enabled";
export const LOCAL_AI_PRESET_KEY = "kotoba.localAi.preset";
export const LOCAL_AI_BASE_URL_KEY = "kotoba.localAi.baseUrl";
export const LOCAL_AI_MODEL_KEY = "kotoba.localAi.model";
export const LOCAL_AI_FALLBACK_TO_GEMINI_KEY = "kotoba.localAi.fallbackToGemini";
export const LOCAL_AI_WARNING_ACK_KEY = "kotoba.localAi.warningAcknowledged.v1";

export const LOCAL_AI_CACHE_MODEL_PREFIX = "local:";
const MAX_LOCAL_MODEL_NAME_LENGTH = 200;

export interface LocalAiSettings {
  enabled: boolean;
  preset: LocalAiPreset;
  baseUrl: string;
  model: string;
  fallbackToGemini: boolean;
  warningAcknowledged: boolean;
}

export const DEFAULT_LOCAL_AI_SETTINGS: Readonly<LocalAiSettings> = Object.freeze({
  enabled: false,
  preset: "ollama",
  baseUrl: LOCAL_AI_PRESETS.ollama,
  model: "",
  fallbackToGemini: false,
  warningAcknowledged: false,
});

const STRICT_LOOPBACK_URL_RE = /^http:\/\/(127\.0\.0\.1|localhost):(\d{1,5})\/?$/i;

function getSafeLocalStorage(): Storage | null {
  if (typeof window === "undefined") return null;
  try {
    return window.localStorage ?? null;
  } catch {
    return null;
  }
}

function readStorageItem(storage: Storage | null, key: string): string | null {
  if (!storage) return null;
  try {
    return storage.getItem(key);
  } catch {
    return null;
  }
}

function writeStorageItem(storage: Storage | null, key: string, value: string): void {
  if (!storage) return;
  try {
    storage.setItem(key, value);
  } catch {
    // Ignore storage quota / privacy mode failures safely
  }
}

function parseStrictBoolean(raw: string | null): boolean {
  return raw === "true";
}

function parsePreset(raw: unknown): LocalAiPreset {
  if (raw === "ollama" || raw === "lmstudio" || raw === "custom") {
    return raw;
  }
  return DEFAULT_LOCAL_AI_SETTINGS.preset;
}

function getDefaultBaseUrlForPreset(preset: LocalAiPreset): string {
  if (preset === "lmstudio") return LOCAL_AI_PRESETS.lmstudio;
  return LOCAL_AI_PRESETS.ollama;
}

function sanitizeStoredBaseUrl(raw: unknown, preset: LocalAiPreset): string {
  const fallback = getDefaultBaseUrlForPreset(preset);
  if (typeof raw !== "string") return fallback;
  const trimmed = raw.trim();
  const match = STRICT_LOOPBACK_URL_RE.exec(trimmed);
  if (!match) return fallback;
  const host = match[1].toLowerCase();
  const rawPort = match[2];
  const port = Number(rawPort);
  if (!Number.isInteger(port) || port < 1 || port > 65535 || String(port) !== rawPort) {
    return fallback;
  }
  return `http://${host}:${port}`;
}

function sanitizeModelName(raw: unknown): string {
  if (typeof raw !== "string") return "";
  // Strip control characters and trim safely
  const cleaned = raw.replace(/[\u0000-\u001F\u007F]/g, "").trim();
  if (!cleaned) return "";
  return cleaned.slice(0, MAX_LOCAL_MODEL_NAME_LENGTH);
}

/**
 * Reads Local AI settings from localStorage with strict safe-default recovery.
 * Safe to call during SSR (returns defaults without touching window).
 */
export function getLocalAiSettings(): LocalAiSettings {
  const storage = getSafeLocalStorage();
  if (!storage) {
    return { ...DEFAULT_LOCAL_AI_SETTINGS };
  }

  const preset = parsePreset(readStorageItem(storage, LOCAL_AI_PRESET_KEY));
  const enabled = parseStrictBoolean(readStorageItem(storage, LOCAL_AI_ENABLED_KEY));
  const baseUrl = sanitizeStoredBaseUrl(readStorageItem(storage, LOCAL_AI_BASE_URL_KEY), preset);
  const model = sanitizeModelName(readStorageItem(storage, LOCAL_AI_MODEL_KEY));
  const fallbackToGemini = parseStrictBoolean(
    readStorageItem(storage, LOCAL_AI_FALLBACK_TO_GEMINI_KEY)
  );
  const warningAcknowledged = parseStrictBoolean(
    readStorageItem(storage, LOCAL_AI_WARNING_ACK_KEY)
  );

  return {
    enabled,
    preset,
    baseUrl,
    model,
    fallbackToGemini,
    warningAcknowledged,
  };
}

/**
 * Merges, validates, and persists partial Local AI settings to localStorage.
 * Returns the normalized resulting settings object; never throws.
 */
export function saveLocalAiSettings(partial: Partial<LocalAiSettings>): LocalAiSettings {
  const current = getLocalAiSettings();
  const safePartial = partial && typeof partial === "object" ? partial : {};

  const nextPreset =
    safePartial.preset !== undefined ? parsePreset(safePartial.preset) : current.preset;

  const baseUrlSource =
    safePartial.baseUrl !== undefined
      ? safePartial.baseUrl
      : safePartial.preset === "ollama" || safePartial.preset === "lmstudio"
        ? getDefaultBaseUrlForPreset(nextPreset)
        : current.baseUrl;

  const next: LocalAiSettings = {
    enabled:
      typeof safePartial.enabled === "boolean" ? safePartial.enabled : current.enabled,
    preset: nextPreset,
    baseUrl: sanitizeStoredBaseUrl(baseUrlSource, nextPreset),
    model:
      safePartial.model !== undefined ? sanitizeModelName(safePartial.model) : current.model,
    fallbackToGemini:
      typeof safePartial.fallbackToGemini === "boolean"
        ? safePartial.fallbackToGemini
        : current.fallbackToGemini,
    warningAcknowledged:
      typeof safePartial.warningAcknowledged === "boolean"
        ? safePartial.warningAcknowledged
        : current.warningAcknowledged,
  };

  const storage = getSafeLocalStorage();
  writeStorageItem(storage, LOCAL_AI_ENABLED_KEY, String(next.enabled));
  writeStorageItem(storage, LOCAL_AI_PRESET_KEY, next.preset);
  writeStorageItem(storage, LOCAL_AI_BASE_URL_KEY, next.baseUrl);
  writeStorageItem(storage, LOCAL_AI_MODEL_KEY, next.model);
  writeStorageItem(storage, LOCAL_AI_FALLBACK_TO_GEMINI_KEY, String(next.fallbackToGemini));
  writeStorageItem(storage, LOCAL_AI_WARNING_ACK_KEY, String(next.warningAcknowledged));

  return next;
}

/**
 * Pure helper: returns true when the user is enabling Local AI for the first time
 * before acknowledging the 3-tier hardware recommendation modal.
 */
export function shouldShowLocalAiHardwareWarning(
  settings: Pick<LocalAiSettings, "enabled" | "warningAcknowledged">,
  nextEnabled?: boolean
): boolean {
  if (settings.warningAcknowledged) return false;
  if (nextEnabled !== undefined) {
    return nextEnabled === true;
  }
  return !settings.enabled;
}

/**
 * Builds the model-isolated Cache v2 key prefix for Local AI responses ("local:<model>").
 * Returns "" for blank input so callers can detect an unset model cleanly.
 */
export function buildLocalCacheModelKey(model: string | null | undefined): string {
  if (typeof model !== "string") return "";
  const trimmed = model.trim();
  if (!trimmed) return "";
  return `${LOCAL_AI_CACHE_MODEL_PREFIX}${trimmed}`;
}

/**
 * Returns true if a Cache v2 model tag belongs to a Local AI engine response.
 */
export function isLocalCacheModelKey(model: string | null | undefined): boolean {
  return (
    typeof model === "string" &&
    model.startsWith(LOCAL_AI_CACHE_MODEL_PREFIX) &&
    model.length > LOCAL_AI_CACHE_MODEL_PREFIX.length
  );
}
