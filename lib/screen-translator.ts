// Core ScreenTranslator engine: settings persistence, text pre-processing (stutter dedupe,
// 0-token OCR auto-clean, Smart Filter vs Glossary protection), Per-Game Auto-Detect Profiles,
// history management, cross-window BroadcastChannel sync, and 3-tier Parallel Compare translation.

import { cleanOcrText } from "./ocr-text-cleaner";
import { normalizeLookupText } from "./storage";
import { lookupLocalDictionaryAsync, getDictionaryEnabled } from "./dictionary-db";
import { isDictionaryEligibleInput, mapDictionaryHitToTranslationData } from "./dictionary-core";
import {
  buildScreenTranslatorCacheKey,
  getScreenTranslatorCachedTranslationAsync,
  lookupScreenTranslatorVocabAsync,
  setScreenTranslatorCachedTranslationAsync,
} from "./screen-translator-cache";
import {
  createSseEventParser,
  detectStreamSourceLanguage,
  type StreamTranslateSseEvent,
} from "./screen-translator-stream";
import { getLocalAiSettings } from "./local-ai-settings";
import {
  getCloudAiSettings,
  getCloudProviderDisplayName,
} from "./cloud-ai-settings";
import {
  buildTranslateRequestPayload,
  resolveLocalAiRouting,
} from "./local-ai-ui";
import {
  buildGlossaryContextHint,
  type FreeWebTranslatorEngine,
  type GlossaryTermPair,
} from "./free-web-translator";
import { extractSpeakerAndDialogue } from "./hook-bridge-core";
import { generateId } from "./id";
import type { SourceLanguage } from "./types";

export type ScreenTranslatorSourceMode = "ocr-watch" | "clipboard" | "hook" | "manual";
export type ScreenTranslatorSourceLang = "auto" | "Japanese" | "English";
export type ScreenTranslatorEngine = "ai" | FreeWebTranslatorEngine;
export type ScreenTranslatorSecondaryEngine = "none" | ScreenTranslatorEngine;
export type ScreenTranslatorRuleKind = "glossary" | "filter";

export interface ScreenTranslatorReplaceRule {
  id: string;
  find: string;
  replace: string;
  isRegex?: boolean;
  kind?: ScreenTranslatorRuleKind;
  enabled: boolean;
}

export interface ScreenTranslatorPinnedRegionSnapshot {
  id: string;
  label: string;
  bounds: { x: number; y: number; width: number; height: number };
  enabled: boolean;
}

export interface ScreenTranslatorGameProfile {
  id: string;
  name: string;
  processName: string; // canonical lowercase with .exe, e.g. "p5r.exe"
  sourceLanguage: ScreenTranslatorSourceLang;
  ocrMode: "windows" | "auto" | "gemini" | "local-ocr";
  primaryEngine: ScreenTranslatorEngine;
  secondaryEngine: ScreenTranslatorSecondaryEngine;
  regions: ScreenTranslatorPinnedRegionSnapshot[];
  customReplaceRules: ScreenTranslatorReplaceRule[];
  updatedAt: number;
}

export interface ScreenTranslatorSettings {
  sourceMode: ScreenTranslatorSourceMode;
  clipboardAutoTranslate: boolean;
  sourceLanguage: ScreenTranslatorSourceLang;
  primaryEngine: ScreenTranslatorEngine;
  secondaryEngine: ScreenTranslatorSecondaryEngine;
  autoDetectGameProfile: boolean;
  activeProfileId: string | null;
  autoCleanOcr: boolean;
  dedupeStutter: boolean;
  extractSpeakerName: boolean;
  overlayOpacity: number; // 0..0.98 (0 = pure transparent floating text)
  autoHideToolbar: boolean;
  fontSize: number; // 14..34
  originalFontSize: number; // 12..26
  originalColor: string; // #RRGGBB
  translatedColor: string; // #RRGGBB
  textAlign: "left" | "center";
  showProviderBadge: boolean;
  showOriginal: boolean;
  showReading: boolean;
  textStroke: boolean;
  clickThrough: boolean;
  useSessionContext: boolean;
  streamAiTranslation: boolean;
  maxHistory: number;
  customReplaceRules: ScreenTranslatorReplaceRule[];
}

export interface ScreenTranslatorSecondaryResult {
  translatedText: string;
  providerLabel: string;
  latencyMs: number;
  fromCache: boolean;
  error?: string | null;
}

export interface ScreenTranslatorEntry {
  id: string;
  rawText: string;
  cleanedText: string;
  translatedText: string;
  reading: string | null;
  sourceLanguage: SourceLanguage;
  providerLabel: string;
  fromCache: boolean;
  latencyMs: number;
  source: "clipboard" | "manual" | "ocr" | "hook";
  createdAt: number;
  secondary?: ScreenTranslatorSecondaryResult | null;
  profileName?: string | null;
  speaker?: string | null;
}

export interface ScreenTranslatorStreamPreview {
  entryId: string;
  rawText: string;
  cleanedText: string;
  translatedText: string;
  sourceLanguage: SourceLanguage;
  providerLabel: string;
  source: "clipboard" | "manual" | "ocr" | "hook";
  speaker?: string | null;
  profileName?: string | null;
}

export type ScreenTranslatorBroadcastMessage =
  | { type: "settings-updated"; settings: ScreenTranslatorSettings }
  | { type: "entry-added"; entry: ScreenTranslatorEntry }
  | { type: "entry-updated"; entry: ScreenTranslatorEntry }
  | { type: "entry-deleted"; entryId: string }
  | { type: "stream-update"; preview: ScreenTranslatorStreamPreview | null }
  | { type: "request-reload"; entry: ScreenTranslatorEntry }
  | { type: "cache-updated" }
  | { type: "select-entry"; entryId: string }
  | { type: "status-update"; translating: boolean; error: string | null; pendingText?: string }
  | { type: "history-cleared" }
  | { type: "profiles-updated"; profiles: ScreenTranslatorGameProfile[] };

export const SCREEN_TRANSLATOR_MAX_INPUT_LENGTH = 600;
const SETTINGS_KEY = "kotoba.screenTranslator.settings.v1";
const HISTORY_KEY = "kotoba.screenTranslator.history.v1";
const PROFILES_KEY = "kotoba.screenTranslator.profiles.v1";
const CHANNEL_NAME = "kotoba:screen-translator";

export const DEFAULT_SCREEN_TRANSLATOR_SETTINGS: ScreenTranslatorSettings = {
  sourceMode: "clipboard",
  clipboardAutoTranslate: true,
  sourceLanguage: "Japanese",
  primaryEngine: "ai",
  secondaryEngine: "none",
  autoDetectGameProfile: true,
  activeProfileId: null,
  autoCleanOcr: true,
  dedupeStutter: true,
  extractSpeakerName: true,
  overlayOpacity: 0,
  autoHideToolbar: true,
  fontSize: 20,
  originalFontSize: 15,
  originalColor: "#F8FAFC",
  translatedColor: "#FFFFFF",
  textAlign: "left",
  showProviderBadge: true,
  showOriginal: true,
  showReading: true,
  textStroke: true,
  clickThrough: false,
  useSessionContext: true,
  streamAiTranslation: true,
  maxHistory: 50,
  customReplaceRules: [],
};

export function getScreenTranslatorEngineLabel(engine: ScreenTranslatorEngine): string {
  if (engine === "google-free") return "Google Free (0 Quota)";
  if (engine === "bing-free") return "Bing Free (0 Quota)";
  return "AI ที่ตั้งค่าไว้";
}

// -------------------------------------------------------------
// Pure Text Pre-Processing Pipeline & Smart Glossary Split (0 Token)
// -------------------------------------------------------------

/**
 * Classifies custom rules into:
 * - `filterRules`: regex or deletion/pre-filter rules applied BEFORE translation
 * - `glossaryPairs`: literal character/term mappings protected via placeholders (Free Web)
 *   or concise glossary hints (AI) so names never get mistranslated.
 */
export function splitScreenTranslatorRules(
  rules: readonly ScreenTranslatorReplaceRule[] | undefined
): {
  filterRules: ScreenTranslatorReplaceRule[];
  glossaryPairs: GlossaryTermPair[];
} {
  const filterRules: ScreenTranslatorReplaceRule[] = [];
  const glossaryPairs: GlossaryTermPair[] = [];
  if (!Array.isArray(rules)) return { filterRules, glossaryPairs };

  for (const r of rules) {
    if (!r || !r.enabled || !r.find) continue;
    const isFilter = r.kind === "filter" || Boolean(r.isRegex) || !r.replace.trim();
    if (isFilter) {
      filterRules.push(r);
    } else {
      glossaryPairs.push({ find: r.find, replace: r.replace });
    }
  }
  return { filterRules, glossaryPairs };
}

/**
 * Removes obvious hook/clipboard stutter duplication:
 * - Identical consecutive lines ("こんにちは\nこんにちは" -> "こんにちは")
 * - Exact 2x or 3x full-string repetition ("ありがとうありがとう" -> "ありがとう")
 * - Character-level stutter common in VN text hooks ("ここんんににちちはは" -> "こんにちは")
 */
export function dedupeScreenTranslatorStutter(input: string): string {
  const normalized = input.replace(/\r\n?/g, "\n").trim();
  if (!normalized) return "";

  const lines = normalized.split("\n").map((l) => l.trim()).filter(Boolean);
  const dedupedLines: string[] = [];
  for (const line of lines) {
    if (dedupedLines.length === 0 || dedupedLines[dedupedLines.length - 1] !== line) {
      dedupedLines.push(line);
    }
  }
  let text = dedupedLines.join("\n");

  if (text.length >= 6 && text.length % 2 === 0) {
    const half = text.length / 2;
    if (text.slice(0, half) === text.slice(half)) {
      text = text.slice(0, half);
    }
  }
  if (text.length >= 9 && text.length % 3 === 0) {
    const third = text.length / 3;
    const unit = text.slice(0, third);
    if (unit + unit + unit === text) {
      text = unit;
    }
  }

  if (text.length >= 8 && text.length % 2 === 0 && !text.includes("\n")) {
    let allDoubled = true;
    let collapsed = "";
    for (let i = 0; i < text.length; i += 2) {
      if (text[i] !== text[i + 1]) {
        allDoubled = false;
        break;
      }
      collapsed += text[i];
    }
    if (allDoubled && collapsed.length >= 4) {
      text = collapsed;
    }
  }

  return text;
}

/**
 * Applies replacement rules safely (invalid regex never throws).
 */
export function applyReplaceRules(
  text: string,
  rules: readonly ScreenTranslatorReplaceRule[]
): string {
  let out = text;
  for (const rule of rules) {
    if (!rule.enabled || !rule.find) continue;
    try {
      if (rule.isRegex) {
        const re = new RegExp(rule.find, "g");
        out = out.replace(re, rule.replace);
      } else {
        out = out.split(rule.find).join(rule.replace);
      }
    } catch {
      /* ignore malformed user regex cleanly */
    }
  }
  return out;
}

export interface PreparedScreenText {
  accepted: boolean;
  reason?: "empty" | "too_long" | "no_readable_text";
  rawText: string;
  cleanedText: string;
  glossaryPairs: GlossaryTermPair[];
}

const READABLE_TEXT_RE = /[\u3040-\u30FF\u3400-\u9FFFA-Za-z0-9]/;

/**
 * Maps an extracted raw character name through active Glossary rules when available
 * (e.g. "アリス" + glossary "アリス -> อลิซ" => "อลิซ (アリス)").
 */
export function resolveSpeakerDisplayName(
  rawSpeaker: string | null | undefined,
  glossaryPairs: readonly GlossaryTermPair[]
): string | null {
  const cleaned = typeof rawSpeaker === "string" ? rawSpeaker.trim() : "";
  if (!cleaned) return null;
  const lower = cleaned.toLowerCase();
  for (const pair of glossaryPairs) {
    const find = pair.find.trim();
    const rep = pair.replace.trim();
    if (!find || !rep) continue;
    if (find === cleaned || find.toLowerCase() === lower) {
      return rep === cleaned ? cleaned : `${rep} (${cleaned})`;
    }
  }
  return cleaned;
}

/**
 * Extracts a Visual Novel character speaker prefix (e.g. 【アリス】「おはよう！」) after applying
 * stutter dedupe and user filter rules (so filtered tags like "[Voice]" are never treated as speakers).
 */
export function extractScreenTranslatorSpeaker(
  rawInput: string,
  settings: Pick<
    ScreenTranslatorSettings,
    "extractSpeakerName" | "dedupeStutter" | "customReplaceRules"
  >
): { speaker: string | null; rawSpeaker: string | null; dialogue: string } {
  const raw = typeof rawInput === "string" ? rawInput.trim() : "";
  if (!raw || !settings.extractSpeakerName) {
    return { speaker: null, rawSpeaker: null, dialogue: raw };
  }

  let working = settings.dedupeStutter ? dedupeScreenTranslatorStutter(raw) : raw;
  const { filterRules, glossaryPairs } = splitScreenTranslatorRules(settings.customReplaceRules);
  if (filterRules.length > 0) {
    working = applyReplaceRules(working, filterRules).trim();
  }

  const extracted = extractSpeakerAndDialogue(working);
  if (!extracted.speaker) {
    return { speaker: null, rawSpeaker: null, dialogue: raw };
  }

  return {
    speaker: resolveSpeakerDisplayName(extracted.speaker, glossaryPairs),
    rawSpeaker: extracted.speaker,
    dialogue: extracted.dialogue,
  };
}

export function prepareScreenTranslatorText(
  rawInput: string,
  settings: Pick<
    ScreenTranslatorSettings,
    "autoCleanOcr" | "dedupeStutter" | "customReplaceRules"
  >
): PreparedScreenText {
  const raw = typeof rawInput === "string" ? rawInput.trim() : "";
  if (!raw) {
    return { accepted: false, reason: "empty", rawText: "", cleanedText: "", glossaryPairs: [] };
  }
  if (raw.length > SCREEN_TRANSLATOR_MAX_INPUT_LENGTH) {
    return {
      accepted: false,
      reason: "too_long",
      rawText: raw,
      cleanedText: "",
      glossaryPairs: [],
    };
  }

  let current = raw;
  if (settings.dedupeStutter) {
    current = dedupeScreenTranslatorStutter(current);
  }

  // Apply filter rules (e.g. stripping game tags like "[Voice]") BEFORE 0-token OCR auto-clean
  // so dominant-script detection evaluates the actual dialogue text cleanly; keep glossary pairs
  // intact so original Japanese stays readable for Yomitan hover while placeholders protect MT/AI!
  const { filterRules, glossaryPairs } = splitScreenTranslatorRules(settings.customReplaceRules);
  if (filterRules.length > 0) {
    current = applyReplaceRules(current, filterRules).trim();
  }
  if (settings.autoCleanOcr) {
    current = cleanOcrText(current).cleanedText;
  }

  if (!current || !READABLE_TEXT_RE.test(current)) {
    return {
      accepted: false,
      reason: "no_readable_text",
      rawText: raw,
      cleanedText: "",
      glossaryPairs: [],
    };
  }

  return {
    accepted: true,
    rawText: raw,
    cleanedText: current,
    glossaryPairs,
  };
}

// -------------------------------------------------------------
// Per-Game Profiles Matching & Persistence
// -------------------------------------------------------------

export function normalizeGameProcessName(raw: string): string {
  if (typeof raw !== "string") return "";
  const cleaned = raw.trim().replace(/^.*[\\/]/, "").toLowerCase();
  if (!cleaned) return "";
  return cleaned.endsWith(".exe") ? cleaned : `${cleaned}.exe`;
}

export function findMatchingGameProfile(
  profiles: readonly ScreenTranslatorGameProfile[],
  rawProcessName: string
): ScreenTranslatorGameProfile | null {
  const target = normalizeGameProcessName(rawProcessName);
  if (!target) return null;
  return profiles.find((p) => normalizeGameProcessName(p.processName) === target) ?? null;
}

function isBrowser(): boolean {
  return typeof window !== "undefined";
}

function clamp(n: number, min: number, max: number, fallback: number): number {
  if (typeof n !== "number" || !Number.isFinite(n)) return fallback;
  return Math.max(min, Math.min(max, n));
}

function sanitizeHexColor(raw: unknown, fallback: string): string {
  if (typeof raw !== "string") return fallback;
  const trimmed = raw.trim();
  return /^#[0-9A-Fa-f]{6}$/.test(trimmed) ? trimmed.toUpperCase() : fallback;
}

function sanitizeEngine(raw: unknown, fallback: ScreenTranslatorEngine): ScreenTranslatorEngine {
  return raw === "ai" || raw === "google-free" || raw === "bing-free" ? raw : fallback;
}

function sanitizeSecondaryEngine(raw: unknown): ScreenTranslatorSecondaryEngine {
  return raw === "none" || raw === "ai" || raw === "google-free" || raw === "bing-free"
    ? raw
    : "none";
}

function sanitizeReplaceRules(raw: unknown): ScreenTranslatorReplaceRule[] {
  if (!Array.isArray(raw)) return [];
  return raw
    .filter(
      (r): r is ScreenTranslatorReplaceRule =>
        Boolean(r && typeof r === "object" && typeof r.id === "string" && typeof r.find === "string")
    )
    .map((r) => ({
      id: r.id,
      find: r.find,
      replace: typeof r.replace === "string" ? r.replace : "",
      isRegex: Boolean(r.isRegex),
      kind:
        r.kind === "filter" || r.kind === "glossary"
          ? r.kind
          : r.isRegex || !r.replace
            ? "filter"
            : "glossary",
      enabled: r.enabled !== false,
    }))
    .slice(0, 100);
}

export function sanitizeScreenTranslatorSettings(raw: unknown): ScreenTranslatorSettings {
  if (!raw || typeof raw !== "object") {
    return { ...DEFAULT_SCREEN_TRANSLATOR_SETTINGS };
  }
  const obj = raw as Partial<ScreenTranslatorSettings>;

  return {
    sourceMode:
      obj.sourceMode === "ocr-watch" ||
      obj.sourceMode === "hook" ||
      obj.sourceMode === "manual"
        ? obj.sourceMode
        : "clipboard",
    clipboardAutoTranslate:
      typeof obj.clipboardAutoTranslate === "boolean"
        ? obj.clipboardAutoTranslate
        : DEFAULT_SCREEN_TRANSLATOR_SETTINGS.clipboardAutoTranslate,
    sourceLanguage:
      obj.sourceLanguage === "auto" ||
      obj.sourceLanguage === "Japanese" ||
      obj.sourceLanguage === "English"
        ? obj.sourceLanguage
        : DEFAULT_SCREEN_TRANSLATOR_SETTINGS.sourceLanguage,
    primaryEngine: sanitizeEngine(obj.primaryEngine, DEFAULT_SCREEN_TRANSLATOR_SETTINGS.primaryEngine),
    secondaryEngine: sanitizeSecondaryEngine(obj.secondaryEngine),
    autoDetectGameProfile:
      typeof obj.autoDetectGameProfile === "boolean"
        ? obj.autoDetectGameProfile
        : DEFAULT_SCREEN_TRANSLATOR_SETTINGS.autoDetectGameProfile,
    activeProfileId:
      typeof obj.activeProfileId === "string" && obj.activeProfileId.trim()
        ? obj.activeProfileId.trim()
        : null,
    autoCleanOcr:
      typeof obj.autoCleanOcr === "boolean"
        ? obj.autoCleanOcr
        : DEFAULT_SCREEN_TRANSLATOR_SETTINGS.autoCleanOcr,
    dedupeStutter:
      typeof obj.dedupeStutter === "boolean"
        ? obj.dedupeStutter
        : DEFAULT_SCREEN_TRANSLATOR_SETTINGS.dedupeStutter,
    extractSpeakerName:
      typeof obj.extractSpeakerName === "boolean"
        ? obj.extractSpeakerName
        : DEFAULT_SCREEN_TRANSLATOR_SETTINGS.extractSpeakerName,
    overlayOpacity: clamp(
      obj.overlayOpacity ?? DEFAULT_SCREEN_TRANSLATOR_SETTINGS.overlayOpacity,
      0,
      0.98,
      DEFAULT_SCREEN_TRANSLATOR_SETTINGS.overlayOpacity
    ),
    autoHideToolbar:
      typeof obj.autoHideToolbar === "boolean"
        ? obj.autoHideToolbar
        : DEFAULT_SCREEN_TRANSLATOR_SETTINGS.autoHideToolbar,
    fontSize: Math.round(
      clamp(
        obj.fontSize ?? DEFAULT_SCREEN_TRANSLATOR_SETTINGS.fontSize,
        14,
        34,
        DEFAULT_SCREEN_TRANSLATOR_SETTINGS.fontSize
      )
    ),
    originalFontSize: Math.round(
      clamp(
        obj.originalFontSize ?? DEFAULT_SCREEN_TRANSLATOR_SETTINGS.originalFontSize,
        12,
        26,
        DEFAULT_SCREEN_TRANSLATOR_SETTINGS.originalFontSize
      )
    ),
    originalColor: sanitizeHexColor(
      obj.originalColor,
      DEFAULT_SCREEN_TRANSLATOR_SETTINGS.originalColor
    ),
    translatedColor: sanitizeHexColor(
      obj.translatedColor,
      DEFAULT_SCREEN_TRANSLATOR_SETTINGS.translatedColor
    ),
    textAlign: obj.textAlign === "center" ? "center" : "left",
    showProviderBadge:
      typeof obj.showProviderBadge === "boolean"
        ? obj.showProviderBadge
        : DEFAULT_SCREEN_TRANSLATOR_SETTINGS.showProviderBadge,
    showOriginal:
      typeof obj.showOriginal === "boolean"
        ? obj.showOriginal
        : DEFAULT_SCREEN_TRANSLATOR_SETTINGS.showOriginal,
    showReading:
      typeof obj.showReading === "boolean"
        ? obj.showReading
        : DEFAULT_SCREEN_TRANSLATOR_SETTINGS.showReading,
    textStroke:
      typeof obj.textStroke === "boolean"
        ? obj.textStroke
        : DEFAULT_SCREEN_TRANSLATOR_SETTINGS.textStroke,
    clickThrough:
      typeof obj.clickThrough === "boolean"
        ? obj.clickThrough
        : DEFAULT_SCREEN_TRANSLATOR_SETTINGS.clickThrough,
    useSessionContext:
      typeof obj.useSessionContext === "boolean"
        ? obj.useSessionContext
        : DEFAULT_SCREEN_TRANSLATOR_SETTINGS.useSessionContext,
    streamAiTranslation:
      typeof obj.streamAiTranslation === "boolean"
        ? obj.streamAiTranslation
        : DEFAULT_SCREEN_TRANSLATOR_SETTINGS.streamAiTranslation,
    maxHistory: Math.round(
      clamp(
        obj.maxHistory ?? DEFAULT_SCREEN_TRANSLATOR_SETTINGS.maxHistory,
        10,
        200,
        DEFAULT_SCREEN_TRANSLATOR_SETTINGS.maxHistory
      )
    ),
    customReplaceRules: sanitizeReplaceRules(obj.customReplaceRules),
  };
}

export function getScreenTranslatorSettings(): ScreenTranslatorSettings {
  if (!isBrowser()) return { ...DEFAULT_SCREEN_TRANSLATOR_SETTINGS };
  try {
    const raw = window.localStorage.getItem(SETTINGS_KEY);
    if (!raw) return { ...DEFAULT_SCREEN_TRANSLATOR_SETTINGS };
    return sanitizeScreenTranslatorSettings(JSON.parse(raw));
  } catch {
    return { ...DEFAULT_SCREEN_TRANSLATOR_SETTINGS };
  }
}

export function saveScreenTranslatorSettings(
  patch: Partial<ScreenTranslatorSettings>
): ScreenTranslatorSettings {
  const next = sanitizeScreenTranslatorSettings({
    ...getScreenTranslatorSettings(),
    ...patch,
  });
  if (isBrowser()) {
    try {
      window.localStorage.setItem(SETTINGS_KEY, JSON.stringify(next));
    } catch {
      /* ignore quota errors */
    }
    broadcastScreenTranslatorMessage({ type: "settings-updated", settings: next });
  }
  return next;
}

export function getGameProfiles(): ScreenTranslatorGameProfile[] {
  if (!isBrowser()) return [];
  try {
    const raw = window.localStorage.getItem(PROFILES_KEY);
    if (!raw) return [];
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed
      .filter(
        (p): p is ScreenTranslatorGameProfile =>
          Boolean(
            p &&
              typeof p === "object" &&
              typeof (p as ScreenTranslatorGameProfile).id === "string" &&
              typeof (p as ScreenTranslatorGameProfile).processName === "string"
          )
      )
      .map((p): ScreenTranslatorGameProfile => {
        const sourceLanguage: ScreenTranslatorSourceLang =
          p.sourceLanguage === "English" || p.sourceLanguage === "auto"
            ? p.sourceLanguage
            : "Japanese";
        const ocrMode: "windows" | "auto" | "gemini" | "local-ocr" =
          p.ocrMode === "auto" || p.ocrMode === "gemini" || p.ocrMode === "local-ocr"
            ? p.ocrMode
            : "windows";
        return {
          id: p.id,
          name: typeof p.name === "string" && p.name.trim() ? p.name.trim() : p.processName,
          processName: normalizeGameProcessName(p.processName),
          sourceLanguage,
          ocrMode,
          primaryEngine: sanitizeEngine(p.primaryEngine, "ai"),
          secondaryEngine: sanitizeSecondaryEngine(p.secondaryEngine),
          regions: Array.isArray(p.regions) ? p.regions.slice(0, 4) : [],
          customReplaceRules: sanitizeReplaceRules(p.customReplaceRules),
          updatedAt: typeof p.updatedAt === "number" ? p.updatedAt : Date.now(),
        };
      })
      .slice(0, 50);
  } catch {
    return [];
  }
}

export function saveGameProfile(
  profile: Omit<ScreenTranslatorGameProfile, "updatedAt">
): ScreenTranslatorGameProfile[] {
  const normalizedProc = normalizeGameProcessName(profile.processName);
  if (!normalizedProc) return getGameProfiles();
  const nextProfile: ScreenTranslatorGameProfile = {
    ...profile,
    processName: normalizedProc,
    name: profile.name.trim() || normalizedProc.replace(/\.exe$/i, ""),
    customReplaceRules: sanitizeReplaceRules(profile.customReplaceRules),
    updatedAt: Date.now(),
  };

  const existing = getGameProfiles();
  const filtered = existing.filter(
    (p) => p.id !== nextProfile.id && p.processName !== normalizedProc
  );
  const nextList = [nextProfile, ...filtered].slice(0, 50);
  if (isBrowser()) {
    try {
      window.localStorage.setItem(PROFILES_KEY, JSON.stringify(nextList));
    } catch {
      /* ignore */
    }
    broadcastScreenTranslatorMessage({ type: "profiles-updated", profiles: nextList });
  }
  return nextList;
}

export function deleteGameProfile(id: string): ScreenTranslatorGameProfile[] {
  const nextList = getGameProfiles().filter((p) => p.id !== id);
  if (isBrowser()) {
    try {
      window.localStorage.setItem(PROFILES_KEY, JSON.stringify(nextList));
    } catch {
      /* ignore */
    }
    broadcastScreenTranslatorMessage({ type: "profiles-updated", profiles: nextList });
  }
  return nextList;
}

// -------------------------------------------------------------
// History Persistence
// -------------------------------------------------------------

export function getScreenTranslatorHistory(): ScreenTranslatorEntry[] {
  if (!isBrowser()) return [];
  try {
    const raw = window.localStorage.getItem(HISTORY_KEY);
    if (!raw) return [];
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed.filter(
      (e): e is ScreenTranslatorEntry =>
        Boolean(
          e &&
            typeof e === "object" &&
            typeof (e as ScreenTranslatorEntry).id === "string" &&
            typeof (e as ScreenTranslatorEntry).cleanedText === "string" &&
            typeof (e as ScreenTranslatorEntry).translatedText === "string"
        )
    );
  } catch {
    return [];
  }
}

export function pushScreenTranslatorHistory(
  entry: ScreenTranslatorEntry,
  maxHistory = 50
): ScreenTranslatorEntry[] {
  const prev = getScreenTranslatorHistory();
  const next = [entry, ...prev.filter((item) => item.id !== entry.id)].slice(
    0,
    Math.max(10, maxHistory)
  );
  if (isBrowser()) {
    try {
      window.localStorage.setItem(HISTORY_KEY, JSON.stringify(next));
    } catch {
      /* ignore */
    }
    broadcastScreenTranslatorMessage({ type: "entry-added", entry });
  }
  return next;
}

export function updateScreenTranslatorHistoryEntry(
  entry: ScreenTranslatorEntry
): ScreenTranslatorEntry[] {
  const prev = getScreenTranslatorHistory();
  const exists = prev.some((item) => item.id === entry.id);
  const next = exists
    ? prev.map((item) => (item.id === entry.id ? entry : item))
    : [entry, ...prev];
  if (isBrowser()) {
    try {
      window.localStorage.setItem(HISTORY_KEY, JSON.stringify(next));
    } catch {
      /* ignore */
    }
    broadcastScreenTranslatorMessage({ type: "entry-updated", entry });
  }
  return next;
}

export function deleteScreenTranslatorHistoryEntry(entryId: string): ScreenTranslatorEntry[] {
  const prev = getScreenTranslatorHistory();
  const next = prev.filter((item) => item.id !== entryId);
  if (isBrowser()) {
    try {
      if (next.length === 0) {
        window.localStorage.removeItem(HISTORY_KEY);
      } else {
        window.localStorage.setItem(HISTORY_KEY, JSON.stringify(next));
      }
    } catch {
      /* ignore */
    }
    if (next.length === 0) {
      broadcastScreenTranslatorMessage({ type: "history-cleared" });
    } else {
      broadcastScreenTranslatorMessage({ type: "entry-deleted", entryId });
    }
  }
  return next;
}

export function clearScreenTranslatorHistory(): void {
  if (!isBrowser()) return;
  try {
    window.localStorage.removeItem(HISTORY_KEY);
  } catch {
    /* ignore */
  }
  broadcastScreenTranslatorMessage({ type: "history-cleared" });
}

// -------------------------------------------------------------
// Cross-Window Sync (BroadcastChannel + storage event fallback)
// -------------------------------------------------------------

export function broadcastScreenTranslatorMessage(
  msg: ScreenTranslatorBroadcastMessage
): void {
  if (!isBrowser()) return;
  try {
    if (typeof BroadcastChannel !== "undefined") {
      const ch = new BroadcastChannel(CHANNEL_NAME);
      ch.postMessage(msg);
      ch.close();
    }
  } catch {
    /* ignore */
  }
}

export function subscribeScreenTranslatorMessages(
  onMessage: (msg: ScreenTranslatorBroadcastMessage) => void
): () => void {
  if (!isBrowser()) return () => {};
  let channel: BroadcastChannel | null = null;
  try {
    if (typeof BroadcastChannel !== "undefined") {
      channel = new BroadcastChannel(CHANNEL_NAME);
      channel.onmessage = (event: MessageEvent<ScreenTranslatorBroadcastMessage>) => {
        if (event.data && typeof event.data.type === "string") {
          onMessage(event.data);
        }
      };
    }
  } catch {
    channel = null;
  }

  const onStorage = (e: StorageEvent) => {
    if (e.key === SETTINGS_KEY) {
      onMessage({ type: "settings-updated", settings: getScreenTranslatorSettings() });
    } else if (e.key === PROFILES_KEY) {
      onMessage({ type: "profiles-updated", profiles: getGameProfiles() });
    } else if (e.key === HISTORY_KEY) {
      const hist = getScreenTranslatorHistory();
      if (hist.length === 0) {
        onMessage({ type: "history-cleared" });
      } else {
        onMessage({ type: "entry-updated", entry: hist[0] });
      }
    }
  };
  window.addEventListener("storage", onStorage);

  return () => {
    if (channel) {
      try {
        channel.close();
      } catch {
        /* ignore */
      }
    }
    window.removeEventListener("storage", onStorage);
  };
}

// -------------------------------------------------------------
// Single-Engine & Progressive Dual-Engine Parallel Translation Runner
// -------------------------------------------------------------

interface SingleEngineTranslationOutput {
  translatedText: string;
  reading: string | null;
  sourceLanguage: SourceLanguage;
  providerLabel: string;
  fromCache: boolean;
  latencyMs: number;
}

async function runFreeWebEngine(params: {
  engine: FreeWebTranslatorEngine;
  cleanedText: string;
  sourceLanguage: ScreenTranslatorSourceLang;
  glossaryPairs: GlossaryTermPair[];
  bypassCache?: boolean;
  signal?: AbortSignal;
}): Promise<SingleEngineTranslationOutput> {
  const startedAt = Date.now();
  const { engine, cleanedText, sourceLanguage, glossaryPairs, bypassCache = false, signal } = params;
  const glossarySig = glossaryPairs.map((g) => `${g.find}=${g.replace}`).join("|");
  const engineKey = `free:${engine}${glossarySig ? `:g=${glossarySig.slice(0, 60)}` : ""}`;

  const cacheKey = buildScreenTranslatorCacheKey({
    text: cleanedText,
    sourceLanguage,
    engineKey,
  });

  if (!bypassCache) {
    const cached = await getScreenTranslatorCachedTranslationAsync(cacheKey);
    if (cached) {
      return {
        translatedText: cached.translatedText,
        reading: cached.reading ?? null,
        sourceLanguage: cached.sourceLanguage,
        providerLabel: `${engine === "bing-free" ? "Bing Free" : "Google Free"} (แคช ST · 0T)`,
        fromCache: true,
        latencyMs: Math.max(1, Date.now() - startedAt),
      };
    }
  }

  const res = await fetch("/api/screen-translator/free-translate", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      text: cleanedText,
      engine,
      sourceLanguage,
      glossary: glossaryPairs.length > 0 ? glossaryPairs : undefined,
    }),
    signal,
  });

  const payload = await res.json();
  if (!res.ok || !payload?.success || typeof payload?.translatedText !== "string") {
    throw new Error(payload?.error?.message || "บริการแปลฟรีไม่สามารถแปลข้อความได้");
  }

  const resolvedLang: SourceLanguage =
    payload.sourceLanguage === "English" ? "English" : "Japanese";
  const providerLabel = engine === "bing-free" ? "Bing Free (0 Quota)" : "Google Free (0 Quota)";

  void setScreenTranslatorCachedTranslationAsync({
    key: cacheKey,
    originalText: normalizeLookupText(cleanedText),
    translatedText: payload.translatedText,
    reading: null,
    sourceLanguage: resolvedLang,
    providerLabel,
  }).catch(() => {});

  return {
    translatedText: payload.translatedText,
    reading: null,
    sourceLanguage: resolvedLang,
    providerLabel,
    fromCache: false,
    latencyMs: Math.max(1, Date.now() - startedAt),
  };
}

async function runConfiguredAiEngine(params: {
  cleanedText: string;
  settings: ScreenTranslatorSettings;
  recentContext: string[];
  glossaryPairs: GlossaryTermPair[];
  bypassCache?: boolean;
  onStreamChunk?: (accumulatedText: string, providerLabel: string) => void;
  signal?: AbortSignal;
}): Promise<SingleEngineTranslationOutput> {
  const startedAt = Date.now();
  const {
    cleanedText,
    settings,
    recentContext,
    glossaryPairs,
    bypassCache = false,
    onStreamChunk,
    signal,
  } = params;

  const glossaryHint = buildGlossaryContextHint(cleanedText, glossaryPairs);
  const contextLines: string[] = [];
  if (glossaryHint) contextLines.push(glossaryHint);
  if (settings.useSessionContext) {
    const remainingSlots = Math.max(0, 3 - contextLines.length);
    contextLines.push(...recentContext.slice(-remainingSlots));
  }

  // Tier 0: ScreenTranslator's own dedicated learned vocab cache (0 Token, isolated from main app)
  if (!bypassCache && !glossaryHint) {
    const savedVocab = await lookupScreenTranslatorVocabAsync(cleanedText);
    if (savedVocab) {
      return {
        translatedText: savedVocab.meaning,
        reading: savedVocab.reading,
        sourceLanguage: savedVocab.sourceLanguage,
        providerLabel: "แคชศัพท์ ScreenTranslator (0T)",
        fromCache: true,
        latencyMs: Math.max(1, Date.now() - startedAt),
      };
    }
  }

  // Tier 1: 0-Token Offline Dictionary (single words without glossary overrides)
  if (
    !bypassCache &&
    !glossaryHint &&
    getDictionaryEnabled() &&
    isDictionaryEligibleInput({
      text: cleanedText,
      sourceLanguage: settings.sourceLanguage,
      context: [],
    })
  ) {
    const dictHit = await lookupLocalDictionaryAsync({
      text: cleanedText,
      sourceLanguage: settings.sourceLanguage,
      task: "translation",
      context: [],
    });
    if (dictHit) {
      const mapped = mapDictionaryHitToTranslationData(dictHit, cleanedText);
      return {
        translatedText: mapped.data.translatedText,
        reading: mapped.data.reading ?? null,
        sourceLanguage: mapped.data.sourceLanguage,
        providerLabel: "พจนานุกรมในเครื่อง (0 Token)",
        fromCache: true,
        latencyMs: Math.max(1, Date.now() - startedAt),
      };
    }
  }

  // Tier 2: Dedicated ScreenTranslator-only Translation Cache (isolated from main Kotoba cache!)
  const routing = resolveLocalAiRouting(getLocalAiSettings(), {
    cloudSettings: getCloudAiSettings(),
  });
  const engineKey =
    routing.provider === "local" && routing.localConfig
      ? `local:${routing.localConfig.model}`
      : routing.provider === "cloud" && routing.cloudConfig
        ? `cloud:${routing.cloudConfig.preset}:${routing.cloudConfig.model}`
        : "gemini";

  const cacheKey = buildScreenTranslatorCacheKey({
    text: cleanedText,
    sourceLanguage: settings.sourceLanguage,
    engineKey,
    context: contextLines,
  });

  if (!bypassCache) {
    const cached = await getScreenTranslatorCachedTranslationAsync(cacheKey);
    if (cached) {
      return {
        translatedText: cached.translatedText,
        reading: cached.reading ?? null,
        sourceLanguage: cached.sourceLanguage,
        providerLabel: "แคช ScreenTranslator (0T)",
        fromCache: true,
        latencyMs: Math.max(1, Date.now() - startedAt),
      };
    }
  }

  const requestBody = buildTranslateRequestPayload({
    text: cleanedText,
    sourceLanguage: settings.sourceLanguage,
    targetLanguage: "Thai",
    task: "translation",
    context: contextLines,
    provider: routing.provider,
    localConfig: routing.localConfig ?? undefined,
    cloudConfig: routing.cloudConfig ?? undefined,
  });

  const liveProviderLabel =
    routing.provider === "local"
      ? `Local AI · ${routing.localConfig?.model || "0 Token"}`
      : routing.provider === "cloud" && routing.cloudConfig
        ? getCloudProviderDisplayName(routing.cloudConfig.preset)
        : "Gemini AI";

  // Tier 3A: Streaming AI Mode (progressive token-by-token subtitles on Overlay!)
  if (settings.streamAiTranslation && onStreamChunk) {
    const streamRes = await fetch("/api/screen-translator/stream-translate", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(requestBody),
      signal,
    });

    if (streamRes.ok && streamRes.body) {
      const reader = streamRes.body.getReader();
      const decoder = new TextDecoder("utf-8");
      let accumulated = "";
      let finalTranslated: string | null = null;
      let resolvedLang: SourceLanguage = detectStreamSourceLanguage(
        cleanedText,
        settings.sourceLanguage
      );
      let finalProviderLabel = liveProviderLabel;
      let streamError: string | null = null;

      const sseParser = createSseEventParser((raw) => {
        try {
          const ev = JSON.parse(raw) as StreamTranslateSseEvent;
          if (ev.type === "delta" && typeof ev.text === "string") {
            accumulated += ev.text;
            onStreamChunk(accumulated, `${finalProviderLabel} · Streaming`);
          } else if (ev.type === "done") {
            finalTranslated = ev.translatedText || accumulated;
            resolvedLang = ev.sourceLanguage === "English" ? "English" : "Japanese";
            if (ev.provider === "local") {
              finalProviderLabel = `Local AI · ${ev.modelUsed || "0 Token"}`;
            } else if (ev.provider === "cloud" && ev.cloudPreset) {
              finalProviderLabel = getCloudProviderDisplayName(
                ev.cloudPreset as Parameters<typeof getCloudProviderDisplayName>[0]
              );
            } else {
              finalProviderLabel = "Gemini AI";
            }
          } else if (ev.type === "error") {
            streamError = ev.message || "แปลแบบ Streaming ไม่สำเร็จ";
          }
        } catch {
          /* ignore malformed event */
        }
      });

      try {
        while (true) {
          const { value, done } = await reader.read();
          if (done) break;
          if (value) sseParser.push(decoder.decode(value, { stream: true }));
        }
        sseParser.push(decoder.decode());
        sseParser.flush();
      } finally {
        reader.releaseLock();
      }

      if (streamError && !finalTranslated) {
        throw new Error(streamError);
      }

      const translatedText = (finalTranslated ?? accumulated).trim();
      if (translatedText) {
        void setScreenTranslatorCachedTranslationAsync({
          key: cacheKey,
          originalText: normalizeLookupText(cleanedText),
          translatedText,
          reading: null,
          sourceLanguage: resolvedLang,
          providerLabel: finalProviderLabel,
        }).catch(() => {});

        return {
          translatedText,
          reading: null,
          sourceLanguage: resolvedLang,
          providerLabel: `${finalProviderLabel} (Stream)`,
          fromCache: false,
          latencyMs: Math.max(1, Date.now() - startedAt),
        };
      }
    } else if (!streamRes.ok) {
      const errJson = await streamRes.json().catch(() => null);
      throw new Error(errJson?.error?.message || "ไม่สามารถแปลข้อความแบบ Streaming ได้");
    }
  }

  // Tier 3B: Standard JSON AI Translation fallback
  const res = await fetch("/api/translate", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(requestBody),
    signal,
  });

  const payload = await res.json();
  if (!res.ok || !payload?.success || !payload?.data) {
    throw new Error(payload?.error?.message || "ไม่สามารถแปลข้อความได้");
  }

  const data = payload.data;
  const resolvedLang: SourceLanguage =
    data.sourceLanguage === "English" ? "English" : "Japanese";

  const providerLabel =
    payload.provider === "local"
      ? `Local AI · ${payload.modelUsed || "0 Token"}`
      : payload.provider === "cloud" && payload.cloudPreset
        ? getCloudProviderDisplayName(payload.cloudPreset)
        : "Gemini AI";

  void setScreenTranslatorCachedTranslationAsync({
    key: cacheKey,
    originalText: normalizeLookupText(cleanedText),
    translatedText: data.translatedText,
    reading: data.reading ?? null,
    sourceLanguage: resolvedLang,
    providerLabel,
  }).catch(() => {});

  return {
    translatedText: data.translatedText,
    reading: data.reading ?? null,
    sourceLanguage: resolvedLang,
    providerLabel,
    fromCache: false,
    latencyMs: Math.max(1, Date.now() - startedAt),
  };
}

/**
 * Pure progressive dual-engine coordinator (exported for deterministic unit testing!).
 * Runs `primaryFn` and optional `secondaryFn` in parallel:
 * - Emits via `onProgressiveUpdate` as soon as the primary result arrives.
 * - Never fails the whole translation if the secondary engine errors.
 * - Gracefully falls back to secondary if primary fails while secondary succeeds.
 */
export async function executeDualEngineTranslation<T extends { translatedText: string; providerLabel: string; latencyMs: number; fromCache: boolean }>(params: {
  primaryFn: () => Promise<T>;
  secondaryFn?: (() => Promise<T>) | null;
  secondaryFallbackLabel?: string;
  onPrimaryReady?: (primary: T) => void;
}): Promise<{ primary: T; secondary: ScreenTranslatorSecondaryResult | null }> {
  if (!params.secondaryFn) {
    const primary = await params.primaryFn();
    params.onPrimaryReady?.(primary);
    return { primary, secondary: null };
  }

  const primaryPromise = params.primaryFn().then(
    (value) => {
      params.onPrimaryReady?.(value);
      return { ok: true as const, value };
    },
    (error: unknown) => ({ ok: false as const, error })
  );

  const secondaryPromise = params.secondaryFn().then(
    (value) => ({ ok: true as const, value }),
    (error: unknown) => ({ ok: false as const, error })
  );

  const [pRes, sRes] = await Promise.all([primaryPromise, secondaryPromise]);

  if (pRes.ok) {
    if (sRes.ok) {
      return {
        primary: pRes.value,
        secondary: {
          translatedText: sRes.value.translatedText,
          providerLabel: sRes.value.providerLabel,
          latencyMs: sRes.value.latencyMs,
          fromCache: sRes.value.fromCache,
          error: null,
        },
      };
    }
    const rawErrMsg =
      sRes.error &&
      typeof sRes.error === "object" &&
      "message" in sRes.error &&
      typeof (sRes.error as { message?: unknown }).message === "string"
        ? (sRes.error as { message: string }).message
        : "";
    const errMsg = rawErrMsg || "เครื่องมือแปลรองไม่ตอบสนอง";
    return {
      primary: pRes.value,
      secondary: {
        translatedText: "",
        providerLabel: params.secondaryFallbackLabel || "เครื่องมือแปลรอง",
        latencyMs: 0,
        fromCache: false,
        error: errMsg,
      },
    };
  }

  // Primary failed: promote secondary cleanly if it succeeded!
  if (sRes.ok) {
    return { primary: sRes.value, secondary: null };
  }

  throw pRes.error instanceof Error ? pRes.error : new Error("ไม่สามารถแปลข้อความได้");
}

export async function translateForScreenTranslator(params: {
  rawText: string;
  cleanedText: string;
  source: "clipboard" | "manual" | "ocr" | "hook";
  settings: ScreenTranslatorSettings;
  recentContext?: string[];
  glossaryPairs?: GlossaryTermPair[];
  ocrPrefix?: string;
  profileName?: string | null;
  speaker?: string | null;
  bypassCache?: boolean;
  signal?: AbortSignal;
  onProgressiveEntry?: (entry: ScreenTranslatorEntry) => void;
  onStreamPreview?: (preview: ScreenTranslatorStreamPreview) => void;
}): Promise<ScreenTranslatorEntry> {
  const {
    rawText,
    cleanedText,
    source,
    settings,
    signal,
    ocrPrefix,
    profileName = null,
    speaker = null,
    bypassCache = false,
  } = params;
  const recentContext = Array.isArray(params.recentContext) ? params.recentContext : [];
  const glossaryPairs =
    params.glossaryPairs ?? splitScreenTranslatorRules(settings.customReplaceRules).glossaryPairs;

  const entryId = generateId("st");
  const createdAt = Date.now();
  const formatLabel = (base: string) => (ocrPrefix ? `${ocrPrefix} → ${base}` : base);
  const detectedLang = detectStreamSourceLanguage(cleanedText, settings.sourceLanguage);

  let lastStreamEmit = 0;
  const emitStreamChunk = (accumulatedText: string, providerLabel: string) => {
    if (!params.onStreamPreview) return;
    const now = Date.now();
    if (now - lastStreamEmit < 32 && accumulatedText.length > 2) return;
    lastStreamEmit = now;
    params.onStreamPreview({
      entryId,
      rawText,
      cleanedText,
      translatedText: accumulatedText,
      sourceLanguage: detectedLang,
      providerLabel: formatLabel(providerLabel),
      source,
      speaker,
      profileName,
    });
  };

  const runEngine = (eng: ScreenTranslatorEngine, isPrimary: boolean) => {
    if (eng === "google-free" || eng === "bing-free") {
      return runFreeWebEngine({
        engine: eng,
        cleanedText,
        sourceLanguage: settings.sourceLanguage,
        glossaryPairs,
        bypassCache,
        signal,
      });
    }
    return runConfiguredAiEngine({
      cleanedText,
      settings,
      recentContext,
      glossaryPairs,
      bypassCache,
      onStreamChunk: isPrimary && params.onStreamPreview ? emitStreamChunk : undefined,
      signal,
    });
  };

  const hasSecondary =
    settings.secondaryEngine !== "none" && settings.secondaryEngine !== settings.primaryEngine;
  const secondaryEngine = hasSecondary
    ? (settings.secondaryEngine as ScreenTranslatorEngine)
    : null;

  const { primary, secondary } = await executeDualEngineTranslation({
    primaryFn: () => runEngine(settings.primaryEngine, true),
    secondaryFn: secondaryEngine ? () => runEngine(secondaryEngine, false) : null,
    secondaryFallbackLabel: secondaryEngine
      ? getScreenTranslatorEngineLabel(secondaryEngine)
      : undefined,
    onPrimaryReady:
      hasSecondary && params.onProgressiveEntry
        ? (p) => {
            params.onProgressiveEntry?.({
              id: entryId,
              rawText,
              cleanedText,
              translatedText: p.translatedText,
              reading: p.reading,
              sourceLanguage: p.sourceLanguage,
              providerLabel: formatLabel(p.providerLabel),
              fromCache: p.fromCache,
              latencyMs: p.latencyMs,
              source,
              createdAt,
              secondary: null,
              profileName,
              speaker,
            });
          }
        : undefined,
  });

  // Prefer Hiragana reading from AI if primary was free web and secondary was AI
  return {
    id: entryId,
    rawText,
    cleanedText,
    translatedText: primary.translatedText,
    reading: primary.reading,
    sourceLanguage: primary.sourceLanguage,
    providerLabel: formatLabel(primary.providerLabel),
    fromCache: primary.fromCache,
    latencyMs: primary.latencyMs,
    source,
    createdAt,
    secondary,
    profileName,
    speaker,
  };
}
