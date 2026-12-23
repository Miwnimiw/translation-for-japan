import type {
  SourceLanguageChoiceType,
  TargetLanguageType,
  TranslationTaskType,
} from "./schemas";
import type { LocalTranslationSource } from "./translation-lookup";
import {
  LOCAL_AI_CACHE_MODEL_PREFIX,
  buildLocalCacheModelKey,
  isLocalCacheModelKey,
  type LocalAiSettings,
} from "./local-ai-settings";
import {
  buildCloudCacheModelKey,
  getCloudProviderDisplayName,
  parseCloudCacheModelKey,
  type CloudAiSettings,
  type NonGeminiCloudProviderId,
} from "./cloud-ai-settings";

// Pure UI & routing helpers for Pillar 3 (Stage C) + Multi-Provider Cloud AI — zero React,
// zero window, 100% unit-testable in Node.

export type TranslationDisplaySource = LocalTranslationSource | "local-ai" | "cloud-ai";
export type RequestedTranslationProvider = "gemini" | "local" | "cloud";

export interface CloudRouteConfig {
  preset: NonGeminiCloudProviderId;
  model: string;
  baseUrl?: string;
}

export const LOCAL_AI_ESCALATE_GEMINI_LABEL = "แปลละเอียดด้วย Gemini AI";
export const LOCAL_AI_RETRY_GEMINI_LABEL = "ลองแปลด้วย Gemini AI แทน";
export const LOCAL_AI_RETRY_VOCAB_GEMINI_LABEL = "ลองวิเคราะห์ด้วย Gemini AI แทน";
export const LOCAL_AI_MISSING_MODEL_MESSAGE =
  "เปิดใช้งาน Local AI Mode อยู่ แต่ยังไม่ได้เลือกโมเดลในหน้า Settings กรุณาเลือกโมเดลก่อน หรือกดลองใช้ Gemini AI แทน";
export const CLOUD_AI_MISSING_MODEL_MESSAGE =
  "ยังไม่ได้ระบุชื่อโมเดลสำหรับผู้ให้บริการ Cloud AI ที่เลือก กรุณาตั้งค่าในหน้า Settings";
export const CLOUD_AI_MISSING_BASE_URL_MESSAGE =
  "ยังไม่ได้ระบุ Base URL (https://...) สำหรับ Custom AI ในหน้า Settings";

export interface LocalAiRouteDecision {
  provider: RequestedTranslationProvider;
  localConfig?: {
    baseUrl: string;
    model: string;
  };
  cloudConfig?: CloudRouteConfig;
  /**
   * Ordered list of Cache v2 `model` keys to probe:
   * - Local AI active (Gemini cloud): `["", "local:<model>"]`
   * - Local AI active (Non-Gemini cloud): `["cloud:<preset>:<model>", "", "local:<model>"]`
   * - Cloud AI active: `["cloud:<preset>:<model>"]`
   * - Gemini mode or explicit Gemini escalation: `[""]` only.
   */
  cacheProbeModels: string[];
  /** Cache v2 `model` key used when writing a fresh response (`"local:<model>"`, `"cloud:<preset>:<model>"`, or `""`). */
  cacheWriteModel: string;
  /** True only when Local AI is active AND the user explicitly enabled automatic cloud fallback. */
  fallbackToGemini: boolean;
  /** Target cloud provider used when Local AI falls back automatically (`"gemini"` or `"cloud"`). */
  fallbackProvider?: "gemini" | "cloud";
  fallbackCloudConfig?: CloudRouteConfig;
  fallbackCacheWriteModel?: string;
  /** Non-null when active engine config is incomplete (missing model or custom Base URL). */
  missingModelError: string | null;
}

function resolveCloudTarget(cloudSettings?: CloudAiSettings): {
  provider: "gemini" | "cloud";
  cloudConfig?: CloudRouteConfig;
  cacheWriteModel: string;
  missingModelError: string | null;
} {
  if (!cloudSettings || cloudSettings.activeProvider === "gemini") {
    return {
      provider: "gemini",
      cacheWriteModel: "",
      missingModelError: null,
    };
  }

  const preset = cloudSettings.activeProvider;
  const model = (cloudSettings.models?.[preset] ?? "").trim();
  const baseUrl = preset === "custom" ? (cloudSettings.customBaseUrl ?? "").trim() : undefined;

  if (preset === "custom" && !baseUrl) {
    return {
      provider: "cloud",
      cacheWriteModel: "",
      missingModelError: CLOUD_AI_MISSING_BASE_URL_MESSAGE,
    };
  }
  if (!model) {
    return {
      provider: "cloud",
      cacheWriteModel: "",
      missingModelError: CLOUD_AI_MISSING_MODEL_MESSAGE,
    };
  }

  return {
    provider: "cloud",
    cloudConfig: {
      preset,
      model,
      ...(baseUrl ? { baseUrl } : {}),
    },
    cacheWriteModel: buildCloudCacheModelKey(preset, model),
    missingModelError: null,
  };
}

/**
 * Pure routing decision shared by `/translation` and `/ocr`.
 * Enforces:
 * - Strict Zero-Token safe default (`fallbackToGemini: false` never silently spends cloud tokens).
 * - Explicit `forceProvider: "gemini"` escalation always routes to Gemini.
 * - Model-isolated Cache v2 keys (`""` vs `"local:<model>"` vs `"cloud:<preset>:<model>"`).
 */
export function resolveLocalAiRouting(
  settings: LocalAiSettings,
  options?: {
    forceProvider?: "gemini" | "cloud";
    cloudSettings?: CloudAiSettings;
  }
): LocalAiRouteDecision {
  if (options?.forceProvider === "gemini") {
    return {
      provider: "gemini",
      cacheProbeModels: [""],
      cacheWriteModel: "",
      fallbackToGemini: false,
      missingModelError: null,
    };
  }

  const cloudTarget = resolveCloudTarget(options?.cloudSettings);

  if (options?.forceProvider === "cloud" || !settings.enabled) {
    if (cloudTarget.provider === "cloud") {
      return {
        provider: "cloud",
        ...(cloudTarget.cloudConfig ? { cloudConfig: cloudTarget.cloudConfig } : {}),
        cacheProbeModels: cloudTarget.cacheWriteModel ? [cloudTarget.cacheWriteModel] : [],
        cacheWriteModel: cloudTarget.cacheWriteModel,
        fallbackToGemini: false,
        missingModelError: cloudTarget.missingModelError,
      };
    }
    return {
      provider: "gemini",
      cacheProbeModels: [""],
      cacheWriteModel: "",
      fallbackToGemini: false,
      missingModelError: null,
    };
  }

  const trimmedModel = typeof settings.model === "string" ? settings.model.trim() : "";
  if (!trimmedModel) {
    if (settings.fallbackToGemini) {
      if (cloudTarget.provider === "cloud" && !cloudTarget.missingModelError && cloudTarget.cloudConfig) {
        return {
          provider: "cloud",
          cloudConfig: cloudTarget.cloudConfig,
          cacheProbeModels: [cloudTarget.cacheWriteModel],
          cacheWriteModel: cloudTarget.cacheWriteModel,
          fallbackToGemini: false,
          missingModelError: null,
        };
      }
      return {
        provider: "gemini",
        cacheProbeModels: [""],
        cacheWriteModel: "",
        fallbackToGemini: false,
        missingModelError: null,
      };
    }
    return {
      provider: "local",
      cacheProbeModels: [""],
      cacheWriteModel: "",
      fallbackToGemini: false,
      missingModelError: LOCAL_AI_MISSING_MODEL_MESSAGE,
    };
  }

  const cacheModelKey = buildLocalCacheModelKey(trimmedModel);
  const hasValidCloudTarget =
    cloudTarget.provider === "cloud" && !cloudTarget.missingModelError && Boolean(cloudTarget.cloudConfig);
  const probeModels = hasValidCloudTarget
    ? [cloudTarget.cacheWriteModel, "", cacheModelKey]
    : ["", cacheModelKey];

  return {
    provider: "local",
    localConfig: {
      baseUrl: settings.baseUrl,
      model: trimmedModel,
    },
    cacheProbeModels: probeModels,
    cacheWriteModel: cacheModelKey,
    fallbackToGemini: Boolean(settings.fallbackToGemini),
    ...(settings.fallbackToGemini
      ? {
          fallbackProvider: hasValidCloudTarget ? "cloud" : "gemini",
          ...(hasValidCloudTarget && cloudTarget.cloudConfig
            ? {
                fallbackCloudConfig: cloudTarget.cloudConfig,
                fallbackCacheWriteModel: cloudTarget.cacheWriteModel,
              }
            : { fallbackCacheWriteModel: "" }),
        }
      : {}),
    missingModelError: null,
  };
}

/**
 * Formats the Local AI source badge shown in `/translation` and `/ocr`.
 */
export function buildLocalAiBadgeText(
  model: string | null | undefined,
  options?: { fromCache?: boolean }
): string {
  const trimmed = typeof model === "string" ? model.trim() : "";
  const prefix = options?.fromCache ? "จากแคช AI ในเครื่อง (0 Token)" : "จาก AI ในเครื่อง (0 Token)";
  return trimmed ? `${prefix} · ${trimmed}` : prefix;
}

/**
 * Formats the Cloud AI source badge shown in `/translation` and `/ocr`.
 */
export function buildCloudAiBadgeText(
  preset: NonGeminiCloudProviderId,
  model: string | null | undefined,
  options?: { fromCache?: boolean }
): string {
  const providerLabel = getCloudProviderDisplayName(preset);
  const trimmed = typeof model === "string" ? model.trim() : "";
  const prefix = options?.fromCache ? `จากแคช ${providerLabel} (0 Token)` : `จาก ${providerLabel}`;
  return trimmed ? `${prefix} · ${trimmed}` : prefix;
}

/**
 * Extracts the bare local model name from a Cache v2 model tag (`"local:<model>"`).
 */
export function extractModelFromCacheKey(modelKey: string | null | undefined): string | null {
  if (!isLocalCacheModelKey(modelKey)) return null;
  return (modelKey as string).slice(LOCAL_AI_CACHE_MODEL_PREFIX.length);
}

/**
 * Extracts Cloud AI preset & model from a Cache v2 model tag (`"cloud:<preset>:<model>"`).
 */
export function extractCloudFromCacheKey(
  modelKey: string | null | undefined
): { provider: NonGeminiCloudProviderId; model: string } | null {
  return parseCloudCacheModelKey(modelKey);
}

/**
 * Builds the `POST /api/translate` JSON request body for Gemini, Local AI, or Cloud AI.
 */
export function buildTranslateRequestPayload(input: {
  text: string;
  sourceLanguage: SourceLanguageChoiceType;
  targetLanguage?: TargetLanguageType;
  task: TranslationTaskType;
  context?: readonly string[];
  provider: RequestedTranslationProvider;
  localConfig?: { baseUrl: string; model: string };
  cloudConfig?: CloudRouteConfig;
}): Record<string, unknown> {
  const base: Record<string, unknown> = {
    text: input.text,
    sourceLanguage: input.sourceLanguage,
    targetLanguage: input.targetLanguage ?? "Thai",
    task: input.task,
  };

  if (input.context && input.context.length > 0) {
    base.context = [...input.context];
  }

  if (input.provider === "local" && input.localConfig) {
    base.provider = "local";
    base.localConfig = {
      baseUrl: input.localConfig.baseUrl,
      model: input.localConfig.model,
    };
  } else if (input.provider === "cloud" && input.cloudConfig) {
    base.provider = "cloud";
    base.cloudConfig = {
      preset: input.cloudConfig.preset,
      model: input.cloudConfig.model,
      ...(input.cloudConfig.baseUrl ? { baseUrl: input.cloudConfig.baseUrl } : {}),
    };
  }

  return base;
}

export interface SystemHardwareInfo {
  totalRamGb: number;
  cpuCores: number;
  platform: string;
}

export interface LocalAiHardwareTier {
  id: "minimum" | "recommended" | "best";
  title: string;
  badge: string;
  cpu: string;
  ram: string;
  gpuVram: string;
  storage: string;
  models: string;
  workloadNote: string;
}

export const LOCAL_AI_HARDWARE_TIERS: readonly LocalAiHardwareTier[] = Object.freeze([
  {
    id: "minimum",
    title: "Minimum Requirements",
    badge: "ขั้นต่ำ",
    cpu: "6 cores",
    ram: "16 GB",
    gpuVram: "6 GB หรือ CPU fallback",
    storage: "10 GB SSD",
    models: "3B–4B Q4 (เช่น gemma3:4b, qwen2.5:3b)",
    workloadNote: "เหมาะกับการใช้งานเบา ๆ (Chrome ไม่กี่แท็บ หรือเกม 2D/Visual Novel; โหมด CPU ล้วนจะช้ากว่า)",
  },
  {
    id: "recommended",
    title: "Recommended / Best Value",
    badge: "แนะนำ · คุ้มค่าที่สุด",
    cpu: "6–8 cores",
    ram: "32 GB",
    gpuVram: "12 GB",
    storage: "25 GB NVMe",
    models: "7B–12B Q4 (เช่น gemma3:12b, qwen2.5:7b–14b)",
    workloadNote: "ลื่นไหลพร้อมเปิด Chrome หลายแท็บ + เครื่องมือพัฒนา (VS Code) หรือเล่นเกมระดับกลางควบคู่กัน",
  },
  {
    id: "best",
    title: "Best Performance",
    badge: "ประสิทธิภาพสูงสุด",
    cpu: "8–16 cores",
    ram: "64 GB",
    gpuVram: "16–24 GB",
    storage: "50 GB+ NVMe",
    models: "14B–27B Q4/Q5 (เช่น gemma3:27b, qwen2.5:14b–32b)",
    workloadNote: "รองรับการเล่นเกม 3D AAA, สตรีมมิ่ง, Docker/IDE หนัก ๆ และ Chrome 40+ แท็บพร้อมกันโดยไม่สะดุด",
  },
]);

/**
 * Safely reads read-only coarse hardware metrics from Electron IPC.
 * Returns `null` in browser environments or whenever IPC is unavailable/invalid; never throws.
 */
export async function readSystemHardwareInfoSafe(
  api:
    | {
        getSystemHardwareInfo?: () => Promise<SystemHardwareInfo | null>;
      }
    | null
    | undefined
): Promise<SystemHardwareInfo | null> {
  if (!api || typeof api.getSystemHardwareInfo !== "function") {
    return null;
  }
  try {
    const raw = await api.getSystemHardwareInfo();
    if (!raw || typeof raw !== "object") return null;
    const totalRamGb = Number(raw.totalRamGb);
    const cpuCores = Number(raw.cpuCores);
    const platform = typeof raw.platform === "string" ? raw.platform.trim() : "";
    if (
      !Number.isFinite(totalRamGb) ||
      totalRamGb <= 0 ||
      !Number.isFinite(cpuCores) ||
      cpuCores <= 0 ||
      !platform
    ) {
      return null;
    }
    return {
      totalRamGb: Math.round(totalRamGb),
      cpuCores: Math.round(cpuCores),
      platform,
    };
  } catch {
    return null;
  }
}

/**
 * Formats coarse host hardware metrics for the Local AI hardware modal pill.
 */
export function formatSystemHardwareSummary(
  info: SystemHardwareInfo | null | undefined
): string | null {
  if (
    !info ||
    !Number.isFinite(info.totalRamGb) ||
    info.totalRamGb <= 0 ||
    !Number.isFinite(info.cpuCores) ||
    info.cpuCores <= 0
  ) {
    return null;
  }
  return `เครื่องนี้ตรวจพบ: RAM ${Math.round(info.totalRamGb)} GB · CPU ${Math.round(info.cpuCores)} คอร์`;
}
