/**
 * Kotoba JMdict Pipeline — Phase 1.6 (Sections C & D):
 * `pilot-v3` Validation Upgrades & Model B Thinking-Budget Test (Same 240 Entries, Same IDs)
 *
 * - Keeps ALL Phase 1 (`pilot-v1`) and Phase 1.5 (`pilot-v2`) outputs untouched.
 * - Loads the exact 240 entries + cached Model A and Model B (default thinking) translations
 *   from `data-out/pilot/pilot-ab-results.json` (seed `20261215`, identical sample IDs).
 * - Adds Section C.1 validator rejections:
 *     1. Numbered prefixes (`^\d+[.)]\s`)
 *     2. Sentence-like list separators inside a meaning (`; ` or ` / `)
 *   on top of all `pilot-v2` rules (opaque `"01".."50"` IDs, `temperature: 0`, strict Thai allowlist,
 *   1-3 meanings, no duplicates, no English-gloss match, partial re-request of failing IDs max 2 retries).
 * - Tests Model B (`PIPELINE_GEMINI_MODEL_B`) under two API-verified thinking settings:
 *     1. Lowest allowed: `thinkingConfig: { thinkingBudget: 0 }` (0 thinking tokens)
 *     2. Medium setting: `thinkingConfig: { thinkingLevel: "MEDIUM" }`
 *   (Note: `thinkingLevel: "MINIMAL"` was rejected by the API with HTTP 400 INVALID_ARGUMENT.)
 * - Computes set-overlap comparison (`SAME` / `PARTIAL` / `DIFFERENT`) after trimming and removing
 *   punctuation for all 240 entries and for the 60 control rows against BOTH Model B default and Model A.
 * - Captures HTTP response headers / 429 error text verbatim (never invents free-tier limits).
 * - Writes `data-out/pilot/prompt-pilot-v3.txt`, `data-out/pilot/pilot-v3-results.json`, and
 *   `data-out/pilot/pilot-v3-review.md`.
 */

import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  DATA_CACHE_DIR,
  DATA_OUT_DIR,
  ROOT_DIR,
  escapeMdCell,
  parseEnvFile,
} from "./shared.mjs";

const PILOT_SEED = 20261215;
const BATCH_SIZE = 50;
const PROMPT_VERSION = "pilot-v3";
const TEMPERATURE = 0;
const MAX_ENTRY_RETRIES = 2;
const MAX_TRANSPORT_RETRIES = 5;
const RETRY_BASE_MS = 3000;
const REQUEST_TIMEOUT_MS = 180_000;
const BETWEEN_BATCH_DELAY_MS = 1000;

const PILOT_OUT_DIR = path.join(DATA_OUT_DIR, "pilot");
const PHASE15_AB_RESULTS_PATH = path.join(PILOT_OUT_DIR, "pilot-ab-results.json");
const PHASE16_AUDIT_PATH = path.join(DATA_OUT_DIR, "phase16-audit.json");

// Strict C.2 (Phase 1.5) + C.1 (Phase 1.6) validation regexes
export const ALLOWED_THAI_MEANING_RE = /^[\u0E00-\u0E7F0-9 (),./·…!?\-]+$/;
export const THAI_CHAR_RE = /[\u0E00-\u0E7F]/;
export const NUMBERED_PREFIX_RE = /^\d+[.)]\s/;
export const LIST_SEPARATOR_IN_MEANING_RE = /;\s|\s\/\s/;

const LATIN_RE = /[A-Za-z]/;
const CYRILLIC_RE = /[\u0400-\u04FF]/;
const HAN_RE = /[\u3400-\u4DBF\u4E00-\u9FFF]/;
const KANA_RE = /[\u3040-\u30FF]/;
const HANGUL_RE = /[\u1100-\u11FF\uAC00-\uD7AF]/;

const SYSTEM_PROMPT_V3 = `You are a professional Japanese-to-Thai lexicographer building a concise offline Japanese-Thai dictionary for Thai learners (Kotoba).

You will receive a JSON array of Japanese dictionary entries. Each item has:
- "id": a 2-digit opaque string ("01", "02", ..., "50") — MUST be returned unchanged
- "term": Japanese headword
- "reading": kana reading
- "pos": part of speech (Kotoba tag + Thai label)
- "englishGlosses": ALL English glosses from JMdict senses

Task:
Return ONLY a valid JSON array with the EXACT same items (exact same 2-digit "id" values, nothing missing, nothing extra).
Each output object MUST have:
- "id": string (exact 2-digit match to input id)
- "meanings": array of 1 to 3 concise, core Thai meanings (strings), ordered from most common sense first
- "lowConfidence": optional boolean (omit unless true; set true ONLY if uncertain about nuance, domain term, or accuracy)

STRICT OUTPUT CHARACTER & QUALITY RULES (non-compliant entries will be rejected):
1. ALLOWED CHARACTERS ONLY: Thai characters (U+0E00-U+0E7F), ASCII digits (0-9), spaces, and ONLY these punctuation marks: ( ) , . / · … ! ? -
2. FORBIDDEN CHARACTERS: ZERO Latin/English letters (A-Z, a-z), ZERO Cyrillic, ZERO Japanese kanji/hiragana/katakana, ZERO Korean Hangul, ZERO quotes, ZERO colons, ZERO semicolons, ZERO brackets. Transliterate loanwords into Thai script (e.g. "กิโลเมตร" not "km", "ดีเอ็นเอ" not "DNA").
3. ONE MEANING PER ARRAY ELEMENT: NEVER put numbered prefixes like "1. " or "2) " inside a meaning string. NEVER join multiple meanings inside one string with "; " or " / " — put separate senses as separate elements of the "meanings" array (1 to 3 items max).
4. Natural, idiomatic Thai dictionary glosses — NOT literal English calques. Keep each meaning short and scannable (typically 2-30 characters, max 100). Never duplicate meanings within the same entry.
5. Mention register/nuance inside parentheses ONLY when essential (e.g. "(ภาษาพูด)", "(สุภาพ)", "(รูปถ่อมตัว)").
6. Match the Japanese term, reading, and POS — do not translate an unrelated homonym.`;

const FROM_CACHE_ONLY = process.argv.includes("--from-cache-only");

const MODEL_B_CONFIGS = [
  {
    key: "budget0",
    label: "Model B (thinkingBudget=0)",
    thinkingConfig: { thinkingBudget: 0 },
  },
  {
    key: "levelMedium",
    label: "Model B (thinkingLevel=MEDIUM)",
    thinkingConfig: { thinkingLevel: "MEDIUM" },
  },
];

function safeSlug(s) {
  return String(s).replace(/[^a-zA-Z0-9._-]+/g, "_");
}

function resolveEnvConfig() {
  const envLocal = parseEnvFile(path.join(ROOT_DIR, ".env.local"));
  const getVar = (name) => {
    const p = typeof process.env[name] === "string" ? process.env[name].trim() : "";
    if (p) return { value: p, source: "process.env" };
    const f = typeof envLocal[name] === "string" ? envLocal[name].trim() : "";
    if (f) return { value: f, source: ".env.local" };
    return { value: "", source: "none" };
  };
  const pk = getVar("PIPELINE_GEMINI_API_KEY");
  const fk = getVar("GEMINI_API_KEY");
  const apiKey = pk.value || fk.value;
  const modelA = getVar("GEMINI_MODEL").value;
  const modelB = getVar("PIPELINE_GEMINI_MODEL_B").value;
  return { apiKey, modelA, modelB };
}

function detectScriptLeak(text) {
  const scripts = [];
  if (LATIN_RE.test(text)) scripts.push("LATIN");
  if (CYRILLIC_RE.test(text)) scripts.push("CYRILLIC");
  if (HAN_RE.test(text)) scripts.push("HAN");
  if (KANA_RE.test(text)) scripts.push("KANA");
  if (HANGUL_RE.test(text)) scripts.push("HANGUL");
  return scripts;
}

/**
 * Section C.1 + Phase 1.5 C.2 strict validation of a single translated entry.
 */
export function validateSingleEntryV3(row, entry) {
  const reasons = [];
  let hasScriptLeak = false;

  if (!row || typeof row !== "object") {
    return { ok: false, reasons: ["NON_OBJECT_ROW"], hasScriptLeak: false, raw: row };
  }
  if (!Array.isArray(row.meanings) || row.meanings.length < 1 || row.meanings.length > 3) {
    return {
      ok: false,
      reasons: [`INVALID_MEANINGS_COUNT(${row.meanings?.length ?? "none"})`],
      hasScriptLeak: false,
      raw: row,
    };
  }

  const engLower = new Set((entry.englishGloss || []).map((g) => g.trim().toLowerCase()));
  const seenNormalized = new Set();
  const cleaned = [];

  for (const m of row.meanings) {
    if (typeof m !== "string" || !m.trim()) {
      reasons.push("EMPTY_MEANING");
      continue;
    }
    const trimmed = m.trim();
    if (trimmed.length > 100) {
      reasons.push(`MEANING_TOO_LONG(${trimmed.length})`);
    }
    if (NUMBERED_PREFIX_RE.test(trimmed)) {
      reasons.push("NUMBERED_PREFIX");
    }
    if (LIST_SEPARATOR_IN_MEANING_RE.test(trimmed)) {
      reasons.push("LIST_SEPARATOR_IN_MEANING");
    }

    const lower = trimmed.toLowerCase();
    if (engLower.has(lower)) reasons.push("IDENTICAL_TO_ENG");
    if (seenNormalized.has(lower)) reasons.push("DUPLICATE_MEANING");
    seenNormalized.add(lower);

    const leakedScripts = detectScriptLeak(trimmed);
    if (leakedScripts.length > 0) {
      hasScriptLeak = true;
      reasons.push(`SCRIPT_LEAK(${leakedScripts.join("+")})`);
    } else if (!ALLOWED_THAI_MEANING_RE.test(trimmed)) {
      const badChars = Array.from(
        new Set(Array.from(trimmed).filter((ch) => !ALLOWED_THAI_MEANING_RE.test(ch)))
      ).join("");
      reasons.push(`DISALLOWED_CHAR(${badChars})`);
    }

    if (!THAI_CHAR_RE.test(trimmed)) {
      reasons.push("NO_THAI_CHAR");
    }

    cleaned.push(trimmed);
  }

  if (reasons.length > 0) {
    return { ok: false, reasons: Array.from(new Set(reasons)), hasScriptLeak, raw: row };
  }
  return { ok: true, meanings: cleaned, lowConfidence: row.lowConfidence === true };
}

/**
 * Section C.2 set-overlap comparison:
 * Normalize each meaning by trimming and stripping punctuation, then compare SETS:
 *   SAME      = identical sets
 *   PARTIAL   = at least one meaning in common (non-identical)
 *   DIFFERENT = none in common (or either side failed/empty)
 */
export function normalizeMeaningForSet(m) {
  return String(m ?? "")
    .trim()
    .replace(/\p{P}+/gu, "")
    .replace(/\s+/g, " ")
    .trim()
    .toLowerCase();
}

export function compareMeaningSets(meaningsLeft, meaningsRight) {
  if (!Array.isArray(meaningsLeft) || !Array.isArray(meaningsRight)) return "DIFFERENT";
  const setL = new Set(meaningsLeft.map(normalizeMeaningForSet).filter(Boolean));
  const setR = new Set(meaningsRight.map(normalizeMeaningForSet).filter(Boolean));
  if (setL.size === 0 || setR.size === 0) return "DIFFERENT";

  let overlap = 0;
  for (const item of setL) {
    if (setR.has(item)) overlap += 1;
  }
  if (overlap === 0) return "DIFFERENT";
  if (overlap === setL.size && overlap === setR.size) return "SAME";
  return "PARTIAL";
}

export function summarizeSetComparison(rows, getLeft, getRight) {
  const all = { SAME: 0, PARTIAL: 0, DIFFERENT: 0, total: 0, missing: 0 };
  const control = { SAME: 0, PARTIAL: 0, DIFFERENT: 0, total: 0, missing: 0 };
  for (const r of rows) {
    const l = getLeft(r);
    const rr = getRight(r);
    if (l === null || rr === null) {
      all.missing += 1;
      if (r.bucket === "control") control.missing += 1;
      continue;
    }
    const rel = compareMeaningSets(l, rr);
    all.total += 1;
    all[rel] += 1;
    if (r.bucket === "control") {
      control.total += 1;
      control[rel] += 1;
    }
  }
  return { all, control };
}

export function buildOpaqueBatchPayload(entries, isRetry) {
  const opaqueToEntry = new Map();
  const payload = entries.map((item, idx) => {
    const opaqueId = String(idx + 1).padStart(2, "0");
    opaqueToEntry.set(opaqueId, item);
    return {
      id: opaqueId,
      term: item.term,
      reading: item.reading,
      pos: `${item.posTag} (${item.partOfSpeech})`,
      englishGlosses: item.englishGloss,
    };
  });

  const retryNote = isRetry
    ? "IMPORTANT RETRY: Previous output failed validation (forbidden script/punctuation, numbered prefix like '1. ', or '; '/' / ' separator inside one meaning). Return ONLY clean Thai dictionary glosses, 1 meaning per array element.\n\n"
    : "";

  const userText = `${retryNote}Translate the following ${entries.length} Japanese dictionary entries into concise core Thai dictionary meanings. Return ONLY a JSON array matching the exact 2-digit input IDs ("01".."${String(entries.length).padStart(2, "0")}").\n\n${JSON.stringify(payload)}`;

  return { opaqueToEntry, userText };
}

export class QuotaExhaustedError extends Error {
  constructor(message, status, headersObj) {
    super(message);
    this.name = "QuotaExhaustedError";
    this.status = status;
    this.headersObj = headersObj;
  }
}

async function callGeminiOnce({ apiKey, model, userText, thinkingConfig }) {
  const endpoint = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent`;
  const body = {
    systemInstruction: { parts: [{ text: SYSTEM_PROMPT_V3 }] },
    contents: [{ role: "user", parts: [{ text: userText }] }],
    generationConfig: {
      temperature: TEMPERATURE,
      responseMimeType: "application/json",
      thinkingConfig,
    },
  };

  let lastErr = null;
  for (let attempt = 1; attempt <= MAX_TRANSPORT_RETRIES + 1; attempt++) {
    const t0 = Date.now();
    try {
      const res = await fetch(endpoint, {
        method: "POST",
        headers: { "Content-Type": "application/json", "x-goog-api-key": apiKey },
        body: JSON.stringify(body),
        signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
      });

      const headersObj = {};
      for (const [k, v] of res.headers.entries()) {
        headersObj[k] = v;
      }

      if (res.status === 429) {
        const errText = await res.text().catch(() => "");
        throw new QuotaExhaustedError(`HTTP 429: ${errText.slice(0, 500)}`, 429, headersObj);
      }

      if (!res.ok) {
        const errText = await res.text().catch(() => "");
        if (/RESOURCE_EXHAUSTED|quota/i.test(errText)) {
          throw new QuotaExhaustedError(
            `HTTP ${res.status} Quota: ${errText.slice(0, 500)}`,
            res.status,
            headersObj
          );
        }
        // If HTTP 400 (parameter rejected), stop immediately without retrying!
        if (res.status === 400) {
          throw new Error(`HTTP 400 INVALID_ARGUMENT (STOP): ${errText.slice(0, 500)}`);
        }
        throw new Error(`HTTP ${res.status}: ${errText.slice(0, 400)}`);
      }

      const json = await res.json();
      const elapsedMs = Date.now() - t0;
      const rawText = json?.candidates?.[0]?.content?.parts?.[0]?.text;
      if (typeof rawText !== "string" || !rawText.trim()) {
        throw new Error("Empty candidate text in Gemini response");
      }

      let parsed;
      try {
        parsed = JSON.parse(rawText);
      } catch (e) {
        throw new Error(`Malformed JSON from model: ${e.message}`);
      }
      if (!Array.isArray(parsed)) {
        throw new Error("Model response is not a JSON array");
      }

      const usage = json?.usageMetadata ?? {};
      return {
        parsed,
        elapsedMs,
        headersObj,
        serviceTier: usage.serviceTier ?? headersObj["x-gemini-service-tier"] ?? null,
        usage: {
          promptTokenCount: Number(usage.promptTokenCount) || 0,
          candidatesTokenCount: Number(usage.candidatesTokenCount) || 0,
          thoughtsTokenCount: Number(usage.thoughtsTokenCount) || 0,
          totalTokenCount: Number(usage.totalTokenCount) || 0,
        },
      };
    } catch (err) {
      if (err instanceof QuotaExhaustedError) throw err;
      if (err.message.includes("HTTP 400 INVALID_ARGUMENT")) throw err;
      lastErr = err;
      if (attempt <= MAX_TRANSPORT_RETRIES) {
        const waitMs = Math.min(30_000, RETRY_BASE_MS * Math.pow(2, attempt - 1));
        console.warn(`[pilot-v3:${model}] transport attempt ${attempt} failed (${err.message}); retrying in ${waitMs}ms...`);
        await new Promise((r) => setTimeout(r, waitMs));
      }
    }
  }
  throw lastErr ?? new Error("Unknown Gemini API failure");
}

export async function processBatchV3({ apiKey, model, thinkingConfig, batch, batchIndex, totalBatches, tag }) {
  const acceptedById = {};
  const lastFailureById = {};
  let pending = [...batch];

  const totalUsage = {
    promptTokenCount: 0,
    candidatesTokenCount: 0,
    thoughtsTokenCount: 0,
    totalTokenCount: 0,
  };
  let totalElapsedMs = 0;
  let primaryElapsedMs = 0;
  let retryCalls = 0;
  let totalRejectedEntryEvents = 0;
  let totalScriptLeakEvents = 0;
  let observedHeaderKeys = [];
  let observedServiceTier = null;

  for (let round = 0; round <= MAX_ENTRY_RETRIES; round++) {
    if (pending.length === 0) break;
    const isRetry = round > 0;
    if (isRetry) {
      retryCalls += 1;
      console.log(`[pilot-v3:${tag}] batch ${batchIndex + 1}/${totalBatches} retry #${round}: ${pending.length} failing entries...`);
      await new Promise((r) => setTimeout(r, 1000));
    }

    const { opaqueToEntry, userText } = buildOpaqueBatchPayload(pending, isRetry);
    const resp = await callGeminiOnce({ apiKey, model, userText, thinkingConfig });
    observedHeaderKeys = Object.keys(resp.headersObj).sort();
    observedServiceTier = resp.serviceTier;

    totalUsage.promptTokenCount += resp.usage.promptTokenCount;
    totalUsage.candidatesTokenCount += resp.usage.candidatesTokenCount;
    totalUsage.thoughtsTokenCount += resp.usage.thoughtsTokenCount;
    totalUsage.totalTokenCount += resp.usage.totalTokenCount;
    totalElapsedMs += resp.elapsedMs;
    if (round === 0) primaryElapsedMs = resp.elapsedMs;

    const rowByOpaque = new Map();
    const dupOpaque = new Set();
    for (const row of resp.parsed) {
      if (!row || typeof row !== "object") continue;
      const oid = typeof row.id === "string" ? row.id.trim() : "";
      if (!opaqueToEntry.has(oid)) continue;
      if (rowByOpaque.has(oid)) dupOpaque.add(oid);
      else rowByOpaque.set(oid, row);
    }

    const nextPending = [];
    for (const [oid, entry] of opaqueToEntry.entries()) {
      if (dupOpaque.has(oid) || !rowByOpaque.has(oid)) {
        totalRejectedEntryEvents += 1;
        lastFailureById[entry.id] = {
          id: entry.id,
          term: entry.term,
          reading: entry.reading,
          reasons: [dupOpaque.has(oid) ? "DUPLICATE_ID" : "MISSING_ID"],
          hasScriptLeak: false,
          lastRaw: rowByOpaque.get(oid) ?? null,
        };
        nextPending.push(entry);
        continue;
      }

      const check = validateSingleEntryV3(rowByOpaque.get(oid), entry);
      if (check.ok) {
        acceptedById[entry.id] = {
          id: entry.id,
          meanings: check.meanings,
          ...(check.lowConfidence ? { lowConfidence: true } : {}),
        };
        delete lastFailureById[entry.id];
      } else {
        totalRejectedEntryEvents += 1;
        if (check.hasScriptLeak) totalScriptLeakEvents += 1;
        lastFailureById[entry.id] = {
          id: entry.id,
          term: entry.term,
          reading: entry.reading,
          reasons: check.reasons,
          hasScriptLeak: check.hasScriptLeak,
          lastRaw: check.raw,
        };
        nextPending.push(entry);
      }
    }
    pending = nextPending;
  }

  return {
    acceptedById,
    failedById: lastFailureById,
    usage: totalUsage,
    primaryElapsedMs,
    totalElapsedMs,
    retryCalls,
    totalRejectedEntryEvents,
    totalScriptLeakEvents,
    observedHeaderKeys,
    observedServiceTier,
  };
}

function loadCache(p) {
  if (!fs.existsSync(p)) return {};
  try {
    return JSON.parse(fs.readFileSync(p, "utf-8"));
  } catch {
    return {};
  }
}

function saveCache(p, obj) {
  fs.mkdirSync(DATA_CACHE_DIR, { recursive: true });
  fs.writeFileSync(p, JSON.stringify(obj, null, 2) + "\n", "utf-8");
}

function computeExtrapolation(targetEntries, sampleCount, usage, avgSecPerBatch, retryCalls) {
  const scale = targetEntries / sampleCount;
  const baseBatches = Math.ceil(targetEntries / BATCH_SIZE);
  const estRetryCalls = Math.round(retryCalls * scale);
  const totalSec = avgSecPerBatch * baseBatches;
  return {
    targetEntries,
    batches: baseBatches,
    estimatedRetryRequests: estRetryCalls,
    estimatedInputTokens: Math.round(usage.promptTokenCount * scale),
    estimatedOutputTokens: Math.round(usage.candidatesTokenCount * scale),
    estimatedThoughtsTokens: Math.round((usage.thoughtsTokenCount || 0) * scale),
    estimatedTotalTokens: Math.round(usage.totalTokenCount * scale),
    estimatedSerialHours: Number((totalSec / 3600).toFixed(2)),
  };
}

async function runModelBSetting({ apiKey, modelB, cfg, batches }) {
  const cachePath = path.join(
    DATA_CACHE_DIR,
    `pilot-v3-cache-${safeSlug(modelB)}-${cfg.key}.json`
  );
  const cache = loadCache(cachePath);

  const acceptedAll = {};
  const failedAll = {};
  const stats = {
    key: cfg.key,
    label: cfg.label,
    model: modelB,
    promptVersion: PROMPT_VERSION,
    temperature: TEMPERATURE,
    thinkingConfig: cfg.thinkingConfig,
    batchesTotal: batches.length,
    retryCalls: 0,
    rejectedEntryEvents: 0,
    scriptLeakEvents: 0,
    finalFailedCount: 0,
    usage: {
      promptTokenCount: 0,
      candidatesTokenCount: 0,
      thoughtsTokenCount: 0,
      totalTokenCount: 0,
    },
    totalPrimaryElapsedMs: 0,
    totalElapsedMs: 0,
    observedHeaderKeys: [],
    observedServiceTier: null,
  };

  for (let bIdx = 0; bIdx < batches.length; bIdx++) {
    const batch = batches[bIdx];
    const cacheKey = `${modelB}::${PROMPT_VERSION}::${cfg.key}::batch-${bIdx}::${batch[0].id}..${batch.at(-1).id}`;

    let out;
    if (cache[cacheKey]) {
      out = cache[cacheKey];
      stats.completedBatches = (stats.completedBatches ?? 0) + 1;
      console.log(`[pilot-v3:${cfg.key}] batch ${bIdx + 1}/${batches.length}: loaded from cache`);
    } else if (FROM_CACHE_ONLY) {
      stats.missingBatches = (stats.missingBatches ?? 0) + 1;
      console.log(`[pilot-v3:${cfg.key}] batch ${bIdx + 1}/${batches.length}: NOT in cache (--from-cache-only; skipped due to HTTP 429 RPD limit)`);
      continue;
    } else {
      console.log(`[pilot-v3:${cfg.key}] batch ${bIdx + 1}/${batches.length} (${batch.length}): calling ${modelB} with ${JSON.stringify(cfg.thinkingConfig)}...`);
      try {
        out = await processBatchV3({
          apiKey,
          model: modelB,
          thinkingConfig: cfg.thinkingConfig,
          batch,
          batchIndex: bIdx,
          totalBatches: batches.length,
          tag: cfg.key,
        });
        cache[cacheKey] = out;
        saveCache(cachePath, cache);
        console.log(
          `[pilot-v3:${cfg.key}] batch ${bIdx + 1}/${batches.length} OK — ${(out.totalElapsedMs / 1000).toFixed(2)}s | in=${out.usage.promptTokenCount}, out=${out.usage.candidatesTokenCount}, thoughts=${out.usage.thoughtsTokenCount} | retries=${out.retryCalls}, rejected=${out.totalRejectedEntryEvents}, failed=${Object.keys(out.failedById).length}`
        );
      } catch (err) {
        if (err instanceof QuotaExhaustedError) {
          console.error(`[pilot-v3:${cfg.key}] STOPPED cleanly on HTTP ${err.status} at batch ${bIdx + 1}. Headers=${JSON.stringify(err.headersObj)}`);
          console.error(`[pilot-v3:${cfg.key}] Message: ${err.message}`);
          process.exit(2);
        }
        throw err;
      }
      if (bIdx + 1 < batches.length) {
        await new Promise((r) => setTimeout(r, BETWEEN_BATCH_DELAY_MS));
      }
    }

    Object.assign(acceptedAll, out.acceptedById);
    Object.assign(failedAll, out.failedById);
    stats.retryCalls += out.retryCalls;
    stats.rejectedEntryEvents += out.totalRejectedEntryEvents;
    stats.scriptLeakEvents += out.totalScriptLeakEvents;
    stats.usage.promptTokenCount += out.usage.promptTokenCount;
    stats.usage.candidatesTokenCount += out.usage.candidatesTokenCount;
    stats.usage.thoughtsTokenCount += out.usage.thoughtsTokenCount;
    stats.usage.totalTokenCount += out.usage.totalTokenCount;
    stats.totalPrimaryElapsedMs += out.primaryElapsedMs;
    stats.totalElapsedMs += out.totalElapsedMs;
    if (out.observedHeaderKeys?.length) stats.observedHeaderKeys = out.observedHeaderKeys;
    if (out.observedServiceTier) stats.observedServiceTier = out.observedServiceTier;
  }

  const completedBatches = stats.completedBatches ?? batches.length;
  stats.completedBatches = completedBatches;
  stats.completedEntries = Object.keys(acceptedAll).length + Object.keys(failedAll).length;
  stats.finalFailedCount = Object.keys(failedAll).length;
  stats.avgSecondsPerBatch =
    completedBatches > 0 ? Number((stats.totalElapsedMs / 1000 / completedBatches).toFixed(2)) : 0;
  stats.avgPrimarySecondsPerBatch =
    completedBatches > 0 ? Number((stats.totalPrimaryElapsedMs / 1000 / completedBatches).toFixed(2)) : 0;

  fs.mkdirSync(PILOT_OUT_DIR, { recursive: true });
  fs.writeFileSync(
    path.join(PILOT_OUT_DIR, `pilot-v3-failed-${safeSlug(modelB)}-${cfg.key}.json`),
    JSON.stringify({ model: modelB, setting: cfg.key, count: Object.keys(failedAll).length, entries: Object.values(failedAll) }, null, 2) + "\n",
    "utf-8"
  );

  return { acceptedAll, failedAll, stats };
}

async function main() {
  const { apiKey, modelA, modelB } = resolveEnvConfig();
  if (!apiKey || !modelA || !modelB) {
    console.error("[pilot-v3] ERROR: Missing apiKey, GEMINI_MODEL, or PIPELINE_GEMINI_MODEL_B.");
    process.exit(1);
  }

  const abBaseline = JSON.parse(fs.readFileSync(PHASE15_AB_RESULTS_PATH, "utf-8"));
  const v16Audit = fs.existsSync(PHASE16_AUDIT_PATH)
    ? JSON.parse(fs.readFileSync(PHASE16_AUDIT_PATH, "utf-8"))
    : null;
  const v16PoolTotal = v16Audit?.counts?.nonStarterTotal ?? 27_829;

  const samples = abBaseline.rows;
  if (!Array.isArray(samples) || samples.length !== 240 || abBaseline.seed !== PILOT_SEED) {
    throw new Error("Phase 1.5 baseline sample lock mismatch.");
  }

  const batches = [];
  for (let i = 0; i < samples.length; i += BATCH_SIZE) {
    batches.push(samples.slice(i, i + BATCH_SIZE));
  }

  fs.mkdirSync(PILOT_OUT_DIR, { recursive: true });
  fs.writeFileSync(
    path.join(PILOT_OUT_DIR, `prompt-${PROMPT_VERSION}.txt`),
    `PROMPT_VERSION=${PROMPT_VERSION}\nTEMPERATURE=${TEMPERATURE}\nMODEL_B=${modelB}\nCONFIGS=${JSON.stringify(MODEL_B_CONFIGS)}\nNUMBERED_PREFIX_RE=${NUMBERED_PREFIX_RE}\nLIST_SEPARATOR_RE=${LIST_SEPARATOR_IN_MEANING_RE}\n\n--- SYSTEM PROMPT ---\n${SYSTEM_PROMPT_V3}\n`,
    "utf-8"
  );

  // Run both thinking configurations on Model B
  const runsByKey = {};
  for (const cfg of MODEL_B_CONFIGS) {
    runsByKey[cfg.key] = await runModelBSetting({ apiKey, modelB, cfg, batches });
  }

  // Re-evaluate Phase 1.5 Model A and Model B default under the new pilot-v3 validator (audit only)
  let v3RetroRejectsModelA = 0;
  let v3RetroRejectsModelBDefault = 0;
  const v3RetroRejectExamplesA = [];
  for (const r of samples) {
    const chkA = validateSingleEntryV3({ meanings: r.meaningsA }, r);
    if (!chkA.ok) {
      v3RetroRejectsModelA += 1;
      v3RetroRejectExamplesA.push({ term: r.term, meaningsA: r.meaningsA, reasons: chkA.reasons });
    }
    const chkB = validateSingleEntryV3({ meanings: r.meaningsB }, r);
    if (!chkB.ok) v3RetroRejectsModelBDefault += 1;
  }

  // Build unified comparison rows
  const rows = samples.map((r) => {
    const mA = r.meaningsA ?? null;
    const mBDef = r.meaningsB ?? null;
    const mB0 = runsByKey.budget0.acceptedAll[r.id]?.meanings ?? null;
    const mBMed = runsByKey.levelMedium.acceptedAll[r.id]?.meanings ?? null;

    return {
      id: r.id,
      term: r.term,
      reading: r.reading,
      posTag: r.posTag,
      bucket: r.bucket,
      englishGloss: r.englishGloss,
      curatedMeanings: r.curatedMeanings ?? null,
      meaningsA: mA,
      meaningsBDefault: mBDef,
      meaningsBBudget0: mB0,
      meaningsBMedium: mBMed,
      rel_A_vs_BDefault: compareMeaningSets(mA, mBDef),
      rel_B0_vs_BDefault: mB0 ? compareMeaningSets(mB0, mBDef) : "UNRUN_429",
      rel_B0_vs_A: mB0 ? compareMeaningSets(mB0, mA) : "UNRUN_429",
      rel_BMed_vs_BDefault: mBMed ? compareMeaningSets(mBMed, mBDef) : "UNRUN_429",
      rel_BMed_vs_A: mBMed ? compareMeaningSets(mBMed, mA) : "UNRUN_429",
    };
  });

  const cmp = {
    A_vs_BDefault: summarizeSetComparison(rows, (r) => r.meaningsA, (r) => r.meaningsBDefault),
    B0_vs_BDefault: summarizeSetComparison(rows, (r) => r.meaningsBBudget0, (r) => r.meaningsBDefault),
    B0_vs_A: summarizeSetComparison(rows, (r) => r.meaningsBBudget0, (r) => r.meaningsA),
    BMed_vs_BDefault: summarizeSetComparison(rows, (r) => r.meaningsBMedium, (r) => r.meaningsBDefault),
    BMed_vs_A: summarizeSetComparison(rows, (r) => r.meaningsBMedium, (r) => r.meaningsA),
  };

  // Extrapolations for BOTH 27,574 (prompt baseline) and v16PoolTotal (27,829)
  const buildAllExtrapolations = (targetEntries) => ({
    modelA: computeExtrapolation(
      targetEntries,
      samples.length,
      abBaseline.modelA.usage,
      abBaseline.modelA.avgSecondsPerBatch,
      abBaseline.modelA.retryCalls
    ),
    modelBDefault: computeExtrapolation(
      targetEntries,
      samples.length,
      abBaseline.modelB.usage,
      abBaseline.modelB.avgSecondsPerBatch,
      abBaseline.modelB.retryCalls
    ),
    modelBBudget0: computeExtrapolation(
      targetEntries,
      samples.length,
      runsByKey.budget0.stats.usage,
      runsByKey.budget0.stats.avgSecondsPerBatch,
      runsByKey.budget0.stats.retryCalls
    ),
    modelBMedium: computeExtrapolation(
      targetEntries,
      runsByKey.levelMedium.stats.completedEntries || samples.length,
      runsByKey.levelMedium.stats.usage,
      runsByKey.levelMedium.stats.avgSecondsPerBatch,
      runsByKey.levelMedium.stats.retryCalls
    ),
  });

  const extrap27574 = buildAllExtrapolations(27_574);
  const extrapV16 = buildAllExtrapolations(v16PoolTotal);

  const summaryPayload = {
    promptVersion: PROMPT_VERSION,
    temperature: TEMPERATURE,
    seed: PILOT_SEED,
    sampleCount: samples.length,
    modelA,
    modelB,
    retroV3AuditOnPhase15: {
      modelARejectsUnderV3Rules: v3RetroRejectsModelA,
      modelBDefaultRejectsUnderV3Rules: v3RetroRejectsModelBDefault,
      modelARejectExamples: v3RetroRejectExamplesA,
    },
    modelBDefaultCachedStats: {
      avgSecondsPerBatch: abBaseline.modelB.avgSecondsPerBatch,
      usage: abBaseline.modelB.usage,
      rejectedEntryEvents: abBaseline.modelB.rejectedEntryEvents,
      retryCalls: abBaseline.modelB.retryCalls,
      finalFailedCount: abBaseline.modelB.finalFailedCount,
    },
    modelACachedStats: {
      avgSecondsPerBatch: abBaseline.modelA.avgSecondsPerBatch,
      usage: abBaseline.modelA.usage,
      rejectedEntryEvents: abBaseline.modelA.rejectedEntryEvents,
      retryCalls: abBaseline.modelA.retryCalls,
      finalFailedCount: abBaseline.modelA.finalFailedCount,
    },
    testedModelBConfigs: {
      budget0: runsByKey.budget0.stats,
      levelMedium: runsByKey.levelMedium.stats,
    },
    setOverlapComparisons: cmp,
    extrapolation27574_ESTIMATE: extrap27574,
    extrapolationV16Pool_ESTIMATE: extrapV16,
  };

  fs.writeFileSync(
    path.join(PILOT_OUT_DIR, "pilot-v3-results.json"),
    JSON.stringify({ ...summaryPayload, rows }, null, 2) + "\n",
    "utf-8"
  );

  // Format review markdown per Section C.2:
  // "In the review file, list every DIFFERENT row first, then PARTIAL rows with the homophone group, with Thai from A and B side by side."
  const fmtRel = (c) => `SAME=${c.SAME}, PARTIAL=${c.PARTIAL}, DIFFERENT=${c.DIFFERENT} (n=${c.total})`;
  const fmtRow = (r) => {
    const ctrl =
      r.bucket === "control" && Array.isArray(r.curatedMeanings)
        ? `**[CTRL]** ${r.curatedMeanings.join(" · ")}`
        : `[${r.bucket}]`;
    return `| ${escapeMdCell(r.term)} | ${escapeMdCell(r.reading)} | \`${r.posTag}\` | ${escapeMdCell(r.englishGloss.join("; "))} | ${escapeMdCell((r.meaningsA || ["FAILED"]).join(" · "))} | ${escapeMdCell((r.meaningsBDefault || ["FAILED"]).join(" · "))} | ${escapeMdCell((r.meaningsBBudget0 || ["UNRUN_429"]).join(" · "))} | ${escapeMdCell((r.meaningsBMedium || ["UNRUN_429"]).join(" · "))} | A/Bdef:${r.rel_A_vs_BDefault} · B0/Bdef:${r.rel_B0_vs_BDefault} · B0/A:${r.rel_B0_vs_A} · BMed/Bdef:${r.rel_BMed_vs_BDefault} | ${escapeMdCell(ctrl)} |`;
  };

  // Every row where ANY primary comparison (A vs BDefault, B0 vs BDefault, B0 vs A, BMed vs BDefault, BMed vs A) is DIFFERENT
  const differentRows = rows.filter(
    (r) =>
      r.rel_A_vs_BDefault === "DIFFERENT" ||
      r.rel_B0_vs_BDefault === "DIFFERENT" ||
      r.rel_B0_vs_A === "DIFFERENT" ||
      r.rel_BMed_vs_BDefault === "DIFFERENT" ||
      r.rel_BMed_vs_A === "DIFFERENT"
  );
  const differentIdSet = new Set(differentRows.map((r) => r.id));

  const partialHomophoneRows = rows.filter(
    (r) =>
      !differentIdSet.has(r.id) &&
      r.bucket === "homophone" &&
      (r.rel_A_vs_BDefault === "PARTIAL" ||
        r.rel_B0_vs_BDefault === "PARTIAL" ||
        r.rel_B0_vs_A === "PARTIAL" ||
        r.rel_BMed_vs_BDefault === "PARTIAL" ||
        r.rel_BMed_vs_A === "PARTIAL")
  );
  const shownIds = new Set([...differentIdSet, ...partialHomophoneRows.map((r) => r.id)]);
  const remainingRows = rows.filter((r) => !shownIds.has(r.id));

  const s0 = runsByKey.budget0.stats;
  const sM = runsByKey.levelMedium.stats;

  const mdLines = [
    "# Kotoba JMdict Pilot v3 — Thinking-Budget Test & Set-Overlap Review (Phase 1.6)",
    "",
    `- **Prompt version:** \`${PROMPT_VERSION}\` (saved in \`data-out/pilot/prompt-${PROMPT_VERSION}.txt\`; all v1 & v2 files preserved)`,
    `- **Temperature:** \`${TEMPERATURE}\` · **Sample:** exact same 240 entries (seed \`${PILOT_SEED}\`, 5 batches of <=50, opaque IDs \`"01".."50"\`)`,
    `- **Model A (cached Phase 1.5):** \`${modelA}\` · **Model B:** \`${modelB}\``,
    `- **API headers observed on HTTP 200:** \`${s0.observedHeaderKeys.join(", ")}\` (serviceTier: \`${s0.observedServiceTier ?? "unknown"}\`; NO \`x-ratelimit-*\` headers returned by Google API on 200 OK)`,
    `- **Phase 1.6 C.1 retroactive check on Phase 1.5 outputs:** Model A would have had **${v3RetroRejectsModelA}** entry(ies) rejected by new numbered-prefix / list-separator rules; Model B default had **${v3RetroRejectsModelBDefault}**.`,
    "",
    "## 1. Per-Configuration Performance & Token Summary (240 Entries)",
    "",
    "| Configuration | Avg sec/batch | Input Tokens | Output Tokens | Thinking Tokens | Total Tokens | Rejected Entries | Retries | Failed IDs |",
    "| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |",
    `| Model A (\`${modelA}\`, Phase 1.5 cached) | ${abBaseline.modelA.avgSecondsPerBatch} s | ${abBaseline.modelA.usage.promptTokenCount.toLocaleString()} | ${abBaseline.modelA.usage.candidatesTokenCount.toLocaleString()} | 0 | ${abBaseline.modelA.usage.totalTokenCount.toLocaleString()} | ${abBaseline.modelA.rejectedEntryEvents} | ${abBaseline.modelA.retryCalls} | ${abBaseline.modelA.finalFailedCount} |`,
    `| Model B Default (\`${modelB}\`, Phase 1.5 cached) | ${abBaseline.modelB.avgSecondsPerBatch} s | ${abBaseline.modelB.usage.promptTokenCount.toLocaleString()} | ${abBaseline.modelB.usage.candidatesTokenCount.toLocaleString()} | ${abBaseline.modelB.usage.thoughtsTokenCount.toLocaleString()} | ${abBaseline.modelB.usage.totalTokenCount.toLocaleString()} | ${abBaseline.modelB.rejectedEntryEvents} | ${abBaseline.modelB.retryCalls} | ${abBaseline.modelB.finalFailedCount} |`,
    `| **Model B Lowest (\`thinkingBudget: 0\`, v3 — ${s0.completedEntries}/240)** | **${s0.avgSecondsPerBatch} s** | **${s0.usage.promptTokenCount.toLocaleString()}** | **${s0.usage.candidatesTokenCount.toLocaleString()}** | **${s0.usage.thoughtsTokenCount.toLocaleString()}** | **${s0.usage.totalTokenCount.toLocaleString()}** | **${s0.rejectedEntryEvents}** | **${s0.retryCalls}** | **${s0.finalFailedCount}** |`,
    `| **Model B Medium (\`thinkingLevel: "MEDIUM"\`, v3 — ${sM.completedEntries}/240${sM.missingBatches ? ", stopped on HTTP 429 20 RPD" : ""})** | **${sM.avgSecondsPerBatch} s** | **${sM.usage.promptTokenCount.toLocaleString()}** | **${sM.usage.candidatesTokenCount.toLocaleString()}** | **${sM.usage.thoughtsTokenCount.toLocaleString()}** | **${sM.usage.totalTokenCount.toLocaleString()}** | **${sM.rejectedEntryEvents}** | **${sM.retryCalls}** | **${sM.finalFailedCount}** |`,
    "",
    "## 2. Set-Overlap Disagreement Summary (`SAME` / `PARTIAL` / `DIFFERENT`)",
    "",
    "| Comparison | All 240 Entries | 60 Control Rows |",
    "| --- | --- | --- |",
    `| Model A vs Model B Default | ${fmtRel(cmp.A_vs_BDefault.all)} | ${fmtRel(cmp.A_vs_BDefault.control)} |`,
    `| **Model B (\`thinkingBudget=0\`) vs Model B Default** | ${fmtRel(cmp.B0_vs_BDefault.all)} | ${fmtRel(cmp.B0_vs_BDefault.control)} |`,
    `| **Model B (\`thinkingBudget=0\`) vs Model A** | ${fmtRel(cmp.B0_vs_A.all)} | ${fmtRel(cmp.B0_vs_A.control)} |`,
    `| **Model B (\`thinkingLevel=MEDIUM\`) vs Model B Default** | ${fmtRel(cmp.BMed_vs_BDefault.all)} | ${fmtRel(cmp.BMed_vs_BDefault.control)} |`,
    `| **Model B (\`thinkingLevel=MEDIUM\`) vs Model A** | ${fmtRel(cmp.BMed_vs_A.all)} | ${fmtRel(cmp.BMed_vs_A.control)} |`,
    "",
    "## 3. Full-Pool Extrapolations (**ESTIMATE ONLY**)",
    "",
    "### A. Extrapolated for 27,574 Entries (Phase 1.5 Non-Starter Count — **ESTIMATE**)",
    "",
    "| Configuration | Base Batches (50/req) | Est. Retry Reqs | Est. Total Tokens (**ESTIMATE**) | Est. Serial Hours (**ESTIMATE**) |",
    "| --- | ---: | ---: | ---: | ---: |",
    `| Model A (\`${modelA}\`) | ${extrap27574.modelA.batches} | ~${extrap27574.modelA.estimatedRetryRequests} | ~${extrap27574.modelA.estimatedTotalTokens.toLocaleString()} | ~${extrap27574.modelA.estimatedSerialHours} h |`,
    `| Model B Default (\`${modelB}\`) | ${extrap27574.modelBDefault.batches} | ~${extrap27574.modelBDefault.estimatedRetryRequests} | ~${extrap27574.modelBDefault.estimatedTotalTokens.toLocaleString()} | ~${extrap27574.modelBDefault.estimatedSerialHours} h |`,
    `| Model B Lowest (\`thinkingBudget=0\`) | ${extrap27574.modelBBudget0.batches} | ~${extrap27574.modelBBudget0.estimatedRetryRequests} | ~${extrap27574.modelBBudget0.estimatedTotalTokens.toLocaleString()} | ~${extrap27574.modelBBudget0.estimatedSerialHours} h |`,
    `| Model B Medium (\`thinkingLevel=MEDIUM\`) | ${extrap27574.modelBMedium.batches} | ~${extrap27574.modelBMedium.estimatedRetryRequests} | ~${extrap27574.modelBMedium.estimatedTotalTokens.toLocaleString()} | ~${extrap27574.modelBMedium.estimatedSerialHours} h |`,
    "",
    `### B. Extrapolated for ${v16PoolTotal.toLocaleString()} Entries (Phase 1.6 v16 Non-Starter Count — **ESTIMATE**)`,
    "",
    "| Configuration | Base Batches (50/req) | Est. Retry Reqs | Est. Total Tokens (**ESTIMATE**) | Est. Serial Hours (**ESTIMATE**) |",
    "| --- | ---: | ---: | ---: | ---: |",
    `| Model A (\`${modelA}\`) | ${extrapV16.modelA.batches} | ~${extrapV16.modelA.estimatedRetryRequests} | ~${extrapV16.modelA.estimatedTotalTokens.toLocaleString()} | ~${extrapV16.modelA.estimatedSerialHours} h |`,
    `| Model B Default (\`${modelB}\`) | ${extrapV16.modelBDefault.batches} | ~${extrapV16.modelBDefault.estimatedRetryRequests} | ~${extrapV16.modelBDefault.estimatedTotalTokens.toLocaleString()} | ~${extrapV16.modelBDefault.estimatedSerialHours} h |`,
    `| Model B Lowest (\`thinkingBudget=0\`) | ${extrapV16.modelBBudget0.batches} | ~${extrapV16.modelBBudget0.estimatedRetryRequests} | ~${extrapV16.modelBBudget0.estimatedTotalTokens.toLocaleString()} | ~${extrapV16.modelBBudget0.estimatedSerialHours} h |`,
    `| Model B Medium (\`thinkingLevel=MEDIUM\`) | ${extrapV16.modelBMedium.batches} | ~${extrapV16.modelBMedium.estimatedRetryRequests} | ~${extrapV16.modelBMedium.estimatedTotalTokens.toLocaleString()} | ~${extrapV16.modelBMedium.estimatedSerialHours} h |`,
    "",
    `## 4. All DIFFERENT Rows First (${differentRows.length} rows)`,
    "",
    "| term | reading | POS | English glosses | Model A | Model B Default | Model B (budget=0) | Model B (MEDIUM) | Overlap Flags | Bucket / Control |",
    "| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |",
    ...differentRows.map(fmtRow),
    "",
    `## 5. PARTIAL Rows — Homophone Group (${partialHomophoneRows.length} rows)`,
    "",
    "| term | reading | POS | English glosses | Model A | Model B Default | Model B (budget=0) | Model B (MEDIUM) | Overlap Flags | Bucket / Control |",
    "| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |",
    ...partialHomophoneRows.map(fmtRow),
    "",
    `## 6. Remaining PARTIAL & SAME Rows (${remainingRows.length} rows)`,
    "",
    "| term | reading | POS | English glosses | Model A | Model B Default | Model B (budget=0) | Model B (MEDIUM) | Overlap Flags | Bucket / Control |",
    "| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |",
    ...remainingRows.map(fmtRow),
    "",
  ];

  fs.writeFileSync(path.join(PILOT_OUT_DIR, "pilot-v3-review.md"), mdLines.join("\n"), "utf-8");
  console.log("[pilot-v3] DONE! Wrote data-out/pilot/pilot-v3-review.md");
  console.log(JSON.stringify(summaryPayload, null, 2));
}

const isDirectRun =
  typeof process !== "undefined" &&
  process.argv[1] &&
  path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url));

if (isDirectRun) {
  main().catch((err) => {
    console.error("[pilot-v3] Fatal error:", err.message);
    process.exit(1);
  });
}
