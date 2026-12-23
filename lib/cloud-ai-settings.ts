// SSR-safe non-secret settings persistence and preset registry for Multi-Provider Cloud AI.
// API keys are NEVER stored here or in localStorage — they live exclusively in
// Electron DPAPI-encrypted userData files or server-side environment variables.

export type CloudProviderId =
  | "gemini"
  | "openai"
  | "openrouter"
  | "groq"
  | "deepseek"
  | "anthropic"
  | "custom";

export type NonGeminiCloudProviderId = Exclude<CloudProviderId, "gemini">;
export type CloudProtocolKind = "gemini" | "openai-compatible" | "anthropic";

export const ALL_CLOUD_PROVIDERS: readonly CloudProviderId[] = Object.freeze([
  "gemini",
  "openai",
  "openrouter",
  "groq",
  "deepseek",
  "anthropic",
  "custom",
]);

export const NON_GEMINI_CLOUD_PROVIDERS: readonly NonGeminiCloudProviderId[] = Object.freeze([
  "openai",
  "openrouter",
  "groq",
  "deepseek",
  "anthropic",
  "custom",
]);

export interface CloudProviderPresetMeta {
  id: CloudProviderId;
  label: string;
  badgeLabel: string;
  protocol: CloudProtocolKind;
  defaultBaseUrl: string;
  defaultModel: string;
  suggestedModels: readonly string[];
  supportsModelList: boolean;
  apiKeyPlaceholder: string;
  docsUrl: string;
  /** Primary env var injected by Electron DPAPI store. */
  kotobaEnvVar: string;
  /** Secondary standard env var for developer `.env.local` convenience. */
  standardEnvVar: string;
  freeTierHint?: string;
}

export const CLOUD_PROVIDER_PRESETS: Readonly<Record<CloudProviderId, CloudProviderPresetMeta>> =
  Object.freeze({
    gemini: {
      id: "gemini",
      label: "Google Gemini (แนะนำ)",
      badgeLabel: "Gemini",
      protocol: "gemini",
      defaultBaseUrl: "",
      defaultModel: "",
      suggestedModels: [],
      supportsModelList: false,
      apiKeyPlaceholder: "วาง API Key จาก Google AI Studio",
      docsUrl: "https://aistudio.google.com/apikey",
      kotobaEnvVar: "GEMINI_API_KEY",
      standardEnvVar: "GEMINI_API_KEY",
      freeTierHint: "รองรับทั้งการแปลภาษาและ OCR อ่านภาพความแม่นยำสูง",
    },
    openai: {
      id: "openai",
      label: "OpenAI",
      badgeLabel: "OpenAI",
      protocol: "openai-compatible",
      defaultBaseUrl: "https://api.openai.com/v1",
      defaultModel: "gpt-4o-mini",
      suggestedModels: ["gpt-4o-mini", "gpt-4.1-mini", "gpt-4.1-nano"],
      supportsModelList: true,
      apiKeyPlaceholder: "sk-...",
      docsUrl: "https://platform.openai.com/api-keys",
      kotobaEnvVar: "KOTOBA_CLOUD_KEY_OPENAI",
      standardEnvVar: "OPENAI_API_KEY",
    },
    openrouter: {
      id: "openrouter",
      label: "OpenRouter",
      badgeLabel: "OpenRouter",
      protocol: "openai-compatible",
      defaultBaseUrl: "https://openrouter.ai/api/v1",
      defaultModel: "google/gemma-3-12b-it:free",
      suggestedModels: [
        "google/gemma-3-12b-it:free",
        "meta-llama/llama-3.3-70b-instruct:free",
        "openai/gpt-4o-mini",
        "anthropic/claude-3.5-haiku",
      ],
      supportsModelList: true,
      apiKeyPlaceholder: "sk-or-v1-...",
      docsUrl: "https://openrouter.ai/keys",
      kotobaEnvVar: "KOTOBA_CLOUD_KEY_OPENROUTER",
      standardEnvVar: "OPENROUTER_API_KEY",
      freeTierHint: "รวมหลายค่ายในคีย์เดียว และมีโมเดล :free ให้ทดลองใช้งานได้ฟรี",
    },
    groq: {
      id: "groq",
      label: "Groq",
      badgeLabel: "Groq",
      protocol: "openai-compatible",
      defaultBaseUrl: "https://api.groq.com/openai/v1",
      defaultModel: "llama-3.3-70b-versatile",
      suggestedModels: ["llama-3.3-70b-versatile", "qwen/qwen3-32b", "llama-3.1-8b-instant"],
      supportsModelList: true,
      apiKeyPlaceholder: "gsk_...",
      docsUrl: "https://console.groq.com/keys",
      kotobaEnvVar: "KOTOBA_CLOUD_KEY_GROQ",
      standardEnvVar: "GROQ_API_KEY",
      freeTierHint: "มี Free Tier ความเร็วสูงให้ทดลองใช้งานได้ฟรี",
    },
    deepseek: {
      id: "deepseek",
      label: "DeepSeek",
      badgeLabel: "DeepSeek",
      protocol: "openai-compatible",
      defaultBaseUrl: "https://api.deepseek.com/v1",
      defaultModel: "deepseek-chat",
      suggestedModels: ["deepseek-chat", "deepseek-reasoner"],
      supportsModelList: true,
      apiKeyPlaceholder: "sk-...",
      docsUrl: "https://platform.deepseek.com/api_keys",
      kotobaEnvVar: "KOTOBA_CLOUD_KEY_DEEPSEEK",
      standardEnvVar: "DEEPSEEK_API_KEY",
    },
    anthropic: {
      id: "anthropic",
      label: "Claude (Anthropic)",
      badgeLabel: "Claude",
      protocol: "anthropic",
      defaultBaseUrl: "https://api.anthropic.com/v1",
      defaultModel: "claude-3-5-haiku-latest",
      suggestedModels: [
        "claude-3-5-haiku-latest",
        "claude-sonnet-4-20250514",
        "claude-3-5-sonnet-latest",
      ],
      supportsModelList: false,
      apiKeyPlaceholder: "sk-ant-...",
      docsUrl: "https://console.anthropic.com/settings/keys",
      kotobaEnvVar: "KOTOBA_CLOUD_KEY_ANTHROPIC",
      standardEnvVar: "ANTHROPIC_API_KEY",
    },
    custom: {
      id: "custom",
      label: "Custom (OpenAI-Compatible)",
      badgeLabel: "Custom AI",
      protocol: "openai-compatible",
      defaultBaseUrl: "",
      defaultModel: "",
      suggestedModels: [],
      supportsModelList: true,
      apiKeyPlaceholder: "วาง API Key ของผู้ให้บริการ",
      docsUrl: "",
      kotobaEnvVar: "KOTOBA_CLOUD_KEY_CUSTOM",
      standardEnvVar: "CUSTOM_AI_API_KEY",
      freeTierHint: "รองรับเซิร์ฟเวอร์ HTTPS ใดก็ได้ที่ใช้มาตรฐาน OpenAI (/chat/completions)",
    },
  });

export const CLOUD_AI_ACTIVE_PROVIDER_KEY = "kotoba.cloudAi.activeProvider";
export const CLOUD_AI_MODELS_KEY = "kotoba.cloudAi.models";
export const CLOUD_AI_CUSTOM_BASE_URL_KEY = "kotoba.cloudAi.customBaseUrl";

export const CLOUD_AI_CACHE_MODEL_PREFIX = "cloud:";
const MAX_CLOUD_MODEL_LENGTH = 200;
const MAX_CLOUD_URL_LENGTH = 512;

export interface CloudAiSettings {
  activeProvider: CloudProviderId;
  models: Record<NonGeminiCloudProviderId, string>;
  customBaseUrl: string;
}

function buildDefaultModels(): Record<NonGeminiCloudProviderId, string> {
  return {
    openai: CLOUD_PROVIDER_PRESETS.openai.defaultModel,
    openrouter: CLOUD_PROVIDER_PRESETS.openrouter.defaultModel,
    groq: CLOUD_PROVIDER_PRESETS.groq.defaultModel,
    deepseek: CLOUD_PROVIDER_PRESETS.deepseek.defaultModel,
    anthropic: CLOUD_PROVIDER_PRESETS.anthropic.defaultModel,
    custom: CLOUD_PROVIDER_PRESETS.custom.defaultModel,
  };
}

export const DEFAULT_CLOUD_AI_SETTINGS: Readonly<CloudAiSettings> = Object.freeze({
  activeProvider: "gemini",
  models: Object.freeze(buildDefaultModels()),
  customBaseUrl: "",
});

export function isCloudProviderId(value: unknown): value is CloudProviderId {
  return (
    typeof value === "string" &&
    Object.prototype.hasOwnProperty.call(CLOUD_PROVIDER_PRESETS, value)
  );
}

export function isNonGeminiCloudProviderId(value: unknown): value is NonGeminiCloudProviderId {
  return isCloudProviderId(value) && value !== "gemini";
}

function sanitizeModelName(raw: unknown): string {
  if (typeof raw !== "string") return "";
  return raw
    .replace(/[\u0000-\u001F\u007F]/g, "")
    .trim()
    .slice(0, MAX_CLOUD_MODEL_LENGTH);
}

function sanitizeCustomBaseUrl(raw: unknown): string {
  if (typeof raw !== "string") return "";
  return raw
    .replace(/[\u0000-\u001F\u007F]/g, "")
    .trim()
    .slice(0, MAX_CLOUD_URL_LENGTH);
}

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

function parseStoredModels(raw: string | null): Record<NonGeminiCloudProviderId, string> {
  const defaults = buildDefaultModels();
  if (!raw) return defaults;
  try {
    const parsed = JSON.parse(raw) as unknown;
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return defaults;
    const rec = parsed as Record<string, unknown>;
    for (const id of NON_GEMINI_CLOUD_PROVIDERS) {
      if (typeof rec[id] === "string") {
        defaults[id] = sanitizeModelName(rec[id]);
      }
    }
    return defaults;
  } catch {
    return defaults;
  }
}

/**
 * Reads non-secret Multi-Provider Cloud AI settings from localStorage safely.
 */
export function getCloudAiSettings(): CloudAiSettings {
  const storage = getSafeLocalStorage();
  if (!storage) {
    return {
      activeProvider: DEFAULT_CLOUD_AI_SETTINGS.activeProvider,
      models: buildDefaultModels(),
      customBaseUrl: "",
    };
  }

  const rawProvider = readStorageItem(storage, CLOUD_AI_ACTIVE_PROVIDER_KEY);
  const activeProvider: CloudProviderId = isCloudProviderId(rawProvider) ? rawProvider : "gemini";
  const models = parseStoredModels(readStorageItem(storage, CLOUD_AI_MODELS_KEY));
  const customBaseUrl = sanitizeCustomBaseUrl(
    readStorageItem(storage, CLOUD_AI_CUSTOM_BASE_URL_KEY)
  );

  return {
    activeProvider,
    models,
    customBaseUrl,
  };
}

/**
 * Merges, normalizes, and persists non-secret Cloud AI settings to localStorage.
 */
export function saveCloudAiSettings(
  partial: Partial<{
    activeProvider: CloudProviderId;
    models: Partial<Record<NonGeminiCloudProviderId, string>>;
    customBaseUrl: string;
  }>
): CloudAiSettings {
  const current = getCloudAiSettings();
  const safePartial = partial && typeof partial === "object" ? partial : {};

  const nextProvider: CloudProviderId = isCloudProviderId(safePartial.activeProvider)
    ? safePartial.activeProvider
    : current.activeProvider;

  const nextModels: Record<NonGeminiCloudProviderId, string> = { ...current.models };
  if (safePartial.models && typeof safePartial.models === "object") {
    for (const id of NON_GEMINI_CLOUD_PROVIDERS) {
      if (typeof safePartial.models[id] === "string") {
        nextModels[id] = sanitizeModelName(safePartial.models[id]);
      }
    }
  }

  const nextCustomBaseUrl =
    safePartial.customBaseUrl !== undefined
      ? sanitizeCustomBaseUrl(safePartial.customBaseUrl)
      : current.customBaseUrl;

  const next: CloudAiSettings = {
    activeProvider: nextProvider,
    models: nextModels,
    customBaseUrl: nextCustomBaseUrl,
  };

  const storage = getSafeLocalStorage();
  writeStorageItem(storage, CLOUD_AI_ACTIVE_PROVIDER_KEY, next.activeProvider);
  writeStorageItem(storage, CLOUD_AI_MODELS_KEY, JSON.stringify(next.models));
  writeStorageItem(storage, CLOUD_AI_CUSTOM_BASE_URL_KEY, next.customBaseUrl);

  return next;
}

/**
 * Builds the Cache v2 model tag for non-Gemini cloud providers: `"cloud:<provider>:<model>"`.
 */
export function buildCloudCacheModelKey(
  provider: NonGeminiCloudProviderId,
  model: string | null | undefined
): string {
  if (!isNonGeminiCloudProviderId(provider) || typeof model !== "string") return "";
  const trimmed = model.trim();
  if (!trimmed) return "";
  return `${CLOUD_AI_CACHE_MODEL_PREFIX}${provider}:${trimmed}`;
}

/**
 * Returns true if a Cache v2 model tag belongs to a non-Gemini Cloud AI provider.
 */
export function isCloudCacheModelKey(modelKey: string | null | undefined): boolean {
  return parseCloudCacheModelKey(modelKey) !== null;
}

/**
 * Parses `"cloud:<provider>:<model>"` back into provider + model, or returns `null`.
 */
export function parseCloudCacheModelKey(
  modelKey: string | null | undefined
): { provider: NonGeminiCloudProviderId; model: string } | null {
  if (typeof modelKey !== "string" || !modelKey.startsWith(CLOUD_AI_CACHE_MODEL_PREFIX)) {
    return null;
  }
  const rest = modelKey.slice(CLOUD_AI_CACHE_MODEL_PREFIX.length);
  const colonIdx = rest.indexOf(":");
  if (colonIdx <= 0) return null;
  const provider = rest.slice(0, colonIdx);
  const model = rest.slice(colonIdx + 1).trim();
  if (!isNonGeminiCloudProviderId(provider) || !model) return null;
  return { provider, model };
}

/**
 * Returns a short Thai/English provider display label (e.g. "OpenAI", "OpenRouter", "Claude").
 */
export function getCloudProviderDisplayName(provider: CloudProviderId): string {
  return CLOUD_PROVIDER_PRESETS[provider]?.badgeLabel ?? "Cloud AI";
}
