// Zero-API-Key Free Web Translators (Google Translate GTX + Microsoft Edge/Bing Free)
// plus Smart Glossary Placeholder Protection for ScreenTranslator Phase 3.
// Zero external dependencies; uses native fetch() with strict timeouts and AbortSignal support.

import type { SourceLanguage } from "./types";
import type { SourceLanguageChoiceType } from "./schemas";

export type FreeWebTranslatorEngine = "google-free" | "bing-free";

export interface GlossaryTermPair {
  find: string;
  replace: string;
}

export interface ProtectedGlossaryText {
  text: string;
  tokens: Array<{ token: string; replace: string; find: string }>;
}

export interface FreeWebTranslateResult {
  translatedText: string;
  detectedLanguage: SourceLanguage;
  engine: FreeWebTranslatorEngine;
}

export interface FreeWebTranslateOptions {
  signal?: AbortSignal;
  timeoutMs?: number;
  fetchImpl?: typeof fetch;
  glossary?: readonly GlossaryTermPair[];
}

export class FreeWebTranslateError extends Error {
  readonly code: string;
  readonly httpStatus: number;

  constructor(code: string, message: string, httpStatus = 502) {
    super(message);
    this.name = "FreeWebTranslateError";
    this.code = code;
    this.httpStatus = httpStatus;
  }
}

const DEFAULT_TIMEOUT_MS = 8_000;
const BING_TOKEN_TTL_MS = 7 * 60 * 1000; // 7 min (Edge JWTs live ~10 min)
const JP_CHAR_RE = /[\u3040-\u309F\u30A0-\u30FF\u3400-\u4DBF\u4E00-\u9FFF]/;

let cachedBingToken: { token: string; expiresAt: number } | null = null;

export function resetBingTokenCacheForTests(): void {
  cachedBingToken = null;
}

/**
 * Replaces glossary terms with MT-safe uppercase alphanumeric tokens (e.g. `KGL0X`)
 * sorted longest-first so compound character names match before shorter substrings.
 */
export function protectGlossaryTerms(
  input: string,
  glossary?: readonly GlossaryTermPair[]
): ProtectedGlossaryText {
  if (!input || !Array.isArray(glossary) || glossary.length === 0) {
    return { text: input, tokens: [] };
  }

  const sorted = glossary
    .filter((g) => g && typeof g.find === "string" && g.find.trim().length > 0)
    .sort((a, b) => b.find.length - a.find.length);

  let text = input;
  const tokens: Array<{ token: string; replace: string; find: string }> = [];

  for (const item of sorted) {
    if (!text.includes(item.find)) continue;
    const token = `KGL${tokens.length}X`;
    text = text.split(item.find).join(token);
    tokens.push({ token, replace: item.replace, find: item.find });
  }

  return { text, tokens };
}

/**
 * Restores MT-safe glossary placeholders (`KGL0X`) back into the target Thai term
 * case-insensitively after translation completes.
 */
export function restoreGlossaryTerms(
  translatedText: string,
  tokens: ReadonlyArray<{ token: string; replace: string }>
): string {
  if (!translatedText || tokens.length === 0) return translatedText;
  let out = translatedText;
  for (const { token, replace } of tokens) {
    const re = new RegExp(token, "gi");
    out = out.replace(re, () => replace);
  }
  return out;
}

/**
 * Builds a concise glossary hint line containing ONLY the terms actually found in `text`,
 * suitable for passing as context to AI providers without wasting tokens on unused entries.
 */
export function buildGlossaryContextHint(
  text: string,
  glossary?: readonly GlossaryTermPair[]
): string | null {
  if (!text || !Array.isArray(glossary) || glossary.length === 0) return null;
  const matched: string[] = [];
  const seen = new Set<string>();
  const sorted = glossary
    .filter((g) => g && typeof g.find === "string" && g.find.trim().length > 0)
    .sort((a, b) => b.find.length - a.find.length);

  for (const g of sorted) {
    if (seen.has(g.find) || !text.includes(g.find)) continue;
    seen.add(g.find);
    matched.push(`${g.find}=${g.replace}`);
    if (matched.length >= 8) break;
  }

  if (matched.length === 0) return null;
  return `Glossary (keep exact Thai names/terms): ${matched.join(", ")}`;
}

function inferLanguage(rawLang: unknown, fallbackChoice: SourceLanguageChoiceType, originalText: string): SourceLanguage {
  if (typeof rawLang === "string") {
    const lower = rawLang.toLowerCase();
    if (lower.startsWith("en")) return "English";
    if (lower.startsWith("ja")) return "Japanese";
  }
  if (fallbackChoice === "English") return "English";
  if (fallbackChoice === "Japanese") return "Japanese";
  return JP_CHAR_RE.test(originalText) ? "Japanese" : "English";
}

async function fetchWithTimeout(
  url: string,
  init: Omit<RequestInit, "signal">,
  options?: { signal?: AbortSignal; timeoutMs?: number; fetchImpl?: typeof fetch }
): Promise<Response> {
  const fetchFn = options?.fetchImpl ?? fetch;
  if (options?.signal?.aborted) {
    throw new FreeWebTranslateError("ABORTED", "คำขอแปลถูกยกเลิกแล้ว", 499);
  }

  const controller = new AbortController();
  let reason: "user" | "timeout" | null = null;
  const onAbort = () => {
    reason = "user";
    controller.abort();
  };
  if (options?.signal) {
    options.signal.addEventListener("abort", onAbort, { once: true });
  }

  const timeoutMs =
    typeof options?.timeoutMs === "number" && Number.isFinite(options.timeoutMs) && options.timeoutMs > 0
      ? Math.floor(options.timeoutMs)
      : DEFAULT_TIMEOUT_MS;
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
      throw new FreeWebTranslateError("ABORTED", "คำขอแปลถูกยกเลิกแล้ว", 499);
    }
    if (reason === "timeout") {
      throw new FreeWebTranslateError(
        "FREE_TRANSLATE_TIMEOUT",
        "บริการแปลฟรีตอบกลับช้าเกินกำหนด กรุณาลองใหม่หรือสลับเครื่องมือแปล",
        504
      );
    }
    throw new FreeWebTranslateError(
      "FREE_TRANSLATE_NETWORK",
      err instanceof Error ? `เชื่อมต่อบริการแปลฟรีไม่สำเร็จ: ${err.message}` : "เชื่อมต่อบริการแปลฟรีไม่สำเร็จ",
      502
    );
  } finally {
    clearTimeout(timer);
    if (options?.signal) {
      options.signal.removeEventListener("abort", onAbort);
    }
  }
}

/**
 * Translates Japanese/English text into Thai using Google Translate free web endpoint (0 API Quota).
 */
export async function translateFreeGoogle(
  text: string,
  sourceLanguage: SourceLanguageChoiceType = "auto",
  options?: FreeWebTranslateOptions
): Promise<FreeWebTranslateResult> {
  const trimmed = typeof text === "string" ? text.trim() : "";
  if (!trimmed) {
    throw new FreeWebTranslateError("EMPTY_TEXT", "ไม่มีข้อความสำหรับแปล", 400);
  }

  const protectedPayload = protectGlossaryTerms(trimmed, options?.glossary);
  const sl = sourceLanguage === "Japanese" ? "ja" : sourceLanguage === "English" ? "en" : "auto";
  const url = `https://translate.googleapis.com/translate_a/single?client=gtx&sl=${sl}&tl=th&dt=t&q=${encodeURIComponent(
    protectedPayload.text
  )}`;

  const res = await fetchWithTimeout(
    url,
    {
      method: "GET",
      headers: {
        Accept: "application/json",
        "User-Agent": "Mozilla/5.0",
      },
    },
    options
  );

  if (res.status === 429) {
    throw new FreeWebTranslateError(
      "FREE_TRANSLATE_RATE_LIMIT",
      "Google Translate Free จำกัดคำขอชั่วคราว กรุณาสลับไปใช้ Bing Free หรือ AI แทนสักครู่",
      429
    );
  }
  if (!res.ok) {
    throw new FreeWebTranslateError(
      "FREE_TRANSLATE_HTTP_ERROR",
      `Google Translate Free ตอบกลับผิดพลาด (HTTP ${res.status})`,
      502
    );
  }

  let data: unknown;
  try {
    data = await res.json();
  } catch {
    throw new FreeWebTranslateError(
      "FREE_TRANSLATE_INVALID_JSON",
      "ไม่สามารถอ่านผลลัพธ์จาก Google Translate Free ได้",
      502
    );
  }

  if (!Array.isArray(data) || !Array.isArray(data[0])) {
    throw new FreeWebTranslateError(
      "FREE_TRANSLATE_INVALID_JSON",
      "รูปแบบข้อมูลจาก Google Translate Free ไม่ถูกต้อง",
      502
    );
  }

  const segments = data[0] as unknown[];
  const rawTranslated = segments
    .map((seg) => (Array.isArray(seg) && typeof seg[0] === "string" ? seg[0] : ""))
    .join("")
    .trim();

  if (!rawTranslated) {
    throw new FreeWebTranslateError(
      "FREE_TRANSLATE_EMPTY",
      "Google Translate Free ไม่คืนคำแปล",
      502
    );
  }

  const restored = restoreGlossaryTerms(rawTranslated, protectedPayload.tokens).trim();
  const detectedLanguage = inferLanguage(data[2], sourceLanguage, trimmed);

  return {
    translatedText: restored,
    detectedLanguage,
    engine: "google-free",
  };
}

async function fetchBingEdgeToken(
  options?: { signal?: AbortSignal; timeoutMs?: number; fetchImpl?: typeof fetch },
  forceRefresh = false
): Promise<string> {
  if (!forceRefresh && cachedBingToken && cachedBingToken.expiresAt > Date.now()) {
    return cachedBingToken.token;
  }

  const res = await fetchWithTimeout(
    "https://edge.microsoft.com/translate/auth",
    {
      method: "GET",
      headers: {
        "User-Agent": "Mozilla/5.0",
      },
    },
    options
  );

  if (!res.ok) {
    throw new FreeWebTranslateError(
      "BING_AUTH_FAILED",
      `ไม่สามารถขอสิทธิ์เชื่อมต่อ Bing Free ได้ (HTTP ${res.status})`,
      502
    );
  }

  const token = (await res.text()).trim();
  if (!token || token.length < 20) {
    throw new FreeWebTranslateError(
      "BING_AUTH_FAILED",
      "โทเค็นของ Bing Free ไม่ถูกต้อง",
      502
    );
  }

  cachedBingToken = {
    token,
    expiresAt: Date.now() + BING_TOKEN_TTL_MS,
  };
  return token;
}

/**
 * Translates Japanese/English text into Thai using Microsoft Edge/Bing Translator Free endpoint (0 API Quota).
 */
export async function translateFreeBing(
  text: string,
  sourceLanguage: SourceLanguageChoiceType = "auto",
  options?: FreeWebTranslateOptions
): Promise<FreeWebTranslateResult> {
  const trimmed = typeof text === "string" ? text.trim() : "";
  if (!trimmed) {
    throw new FreeWebTranslateError("EMPTY_TEXT", "ไม่มีข้อความสำหรับแปล", 400);
  }

  const protectedPayload = protectGlossaryTerms(trimmed, options?.glossary);
  const fromParam =
    sourceLanguage === "Japanese" ? "&from=ja" : sourceLanguage === "English" ? "&from=en" : "";
  const url = `https://api-edge.cognitive.microsofttranslator.com/translate?to=th&api-version=3.0${fromParam}`;

  const attempt = async (forceRefreshToken: boolean): Promise<Response> => {
    const token = await fetchBingEdgeToken(options, forceRefreshToken);
    return fetchWithTimeout(
      url,
      {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${token}`,
          "User-Agent": "Mozilla/5.0",
        },
        body: JSON.stringify([{ Text: protectedPayload.text }]),
      },
      options
    );
  };

  let res = await attempt(false);
  if (res.status === 401) {
    cachedBingToken = null;
    res = await attempt(true);
  }

  if (res.status === 429) {
    throw new FreeWebTranslateError(
      "FREE_TRANSLATE_RATE_LIMIT",
      "Bing Translate Free จำกัดคำขอชั่วคราว กรุณาสลับไปใช้ Google Free หรือ AI แทนสักครู่",
      429
    );
  }
  if (!res.ok) {
    throw new FreeWebTranslateError(
      "FREE_TRANSLATE_HTTP_ERROR",
      `Bing Translate Free ตอบกลับผิดพลาด (HTTP ${res.status})`,
      502
    );
  }

  let data: unknown;
  try {
    data = await res.json();
  } catch {
    throw new FreeWebTranslateError(
      "FREE_TRANSLATE_INVALID_JSON",
      "ไม่สามารถอ่านผลลัพธ์จาก Bing Translate Free ได้",
      502
    );
  }

  const first = Array.isArray(data) ? (data[0] as Record<string, unknown> | undefined) : undefined;
  const translations = first && Array.isArray(first.translations) ? first.translations : [];
  const firstTranslation = translations[0] as Record<string, unknown> | undefined;
  const rawTranslated =
    firstTranslation && typeof firstTranslation.text === "string"
      ? firstTranslation.text.trim()
      : "";

  if (!rawTranslated) {
    throw new FreeWebTranslateError(
      "FREE_TRANSLATE_EMPTY",
      "Bing Translate Free ไม่คืนคำแปล",
      502
    );
  }

  const detectedObj =
    first && first.detectedLanguage && typeof first.detectedLanguage === "object"
      ? (first.detectedLanguage as Record<string, unknown>)
      : null;

  return {
    translatedText: restoreGlossaryTerms(rawTranslated, protectedPayload.tokens).trim(),
    detectedLanguage: inferLanguage(detectedObj?.language, sourceLanguage, trimmed),
    engine: "bing-free",
  };
}

export async function translateFreeWeb(
  engine: FreeWebTranslatorEngine,
  text: string,
  sourceLanguage: SourceLanguageChoiceType = "auto",
  options?: FreeWebTranslateOptions
): Promise<FreeWebTranslateResult> {
  if (engine === "bing-free") {
    return translateFreeBing(text, sourceLanguage, options);
  }
  return translateFreeGoogle(text, sourceLanguage, options);
}
