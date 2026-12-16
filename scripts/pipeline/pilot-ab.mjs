/**
 * Kotoba JMdict Pipeline — Phase 1.5 (Sections C & D):
 * Hardened `pilot-v2` Validator & A/B Model Pilot on the EXACT SAME 240 Entries.
 *
 * - Loads the exact 240 sample entries from Phase 1 (`data-out/pilot/pilot-results.json`,
 *   seed `20261215`, exact same sample ids) so Model A and Model B are compared apples-to-apples.
 * - Uses opaque batch IDs `"01".."50"` (never sends Japanese terms or JMdict IDs as item IDs).
 * - Uses `temperature: 0` (lowest temperature allowed by the Gemini REST API).
 * - Strict allowlist per Thai meaning:
 *     Thai block U+0E00-U+0E7F, ASCII digits 0-9, space, and ( ) , . / · … ! ? - ONLY.
 *   Rejects any other script (Latin, Cyrillic, Han, kana, Hangul, etc.), 0 or >3 meanings,
 *   empty strings, duplicate meanings, or meaning identical to an English gloss (case-insensitive).
 * - On partial validation failures, keeps valid entries and re-requests ONLY failing IDs
 *   (max 2 retries per failing entry), then records remaining failures in a side file.
 * - Caches per model and prompt version in `data-cache/`; stops cleanly on HTTP 429 for resume.
 * - Preserves ALL Phase 1 `pilot-v1` files untouched.
 */

import fs from "node:fs";
import path from "node:path";
import {
  DATA_CACHE_DIR,
  DATA_OUT_DIR,
  ROOT_DIR,
  escapeMdCell,
  parseEnvFile,
} from "./shared.mjs";

const PILOT_SEED = 20261215;
const BATCH_SIZE = 50;
const PROMPT_VERSION = "pilot-v2";
const TEMPERATURE = 0;
const MAX_ENTRY_RETRIES = 2; // Max 2 re-requests for failing IDs
const MAX_TRANSPORT_RETRIES = 2;
const RETRY_BASE_MS = 2000;
const BETWEEN_BATCH_DELAY_MS = 1000;

const PILOT_OUT_DIR = path.join(DATA_OUT_DIR, "pilot");
const PHASE1_PILOT_RESULTS_PATH = path.join(PILOT_OUT_DIR, "pilot-results.json");

// Section C.2 exact character allowlist:
// Thai block U+0E00-U+0E7F, ASCII digits, space, and ( ) , . / · … ! ? - ONLY.
const ALLOWED_THAI_MEANING_RE = /^[\u0E00-\u0E7F0-9 (),./·…!?\-]+$/;
const THAI_CHAR_RE = /[\u0E00-\u0E7F]/;

// Foreign script detectors (for clear diagnostics & script-leak counting)
const LATIN_RE = /[A-Za-z]/;
const CYRILLIC_RE = /[\u0400-\u04FF]/;
const HAN_RE = /[\u3400-\u4DBF\u4E00-\u9FFF]/;
const KANA_RE = /[\u3040-\u30FF]/;
const HANGUL_RE = /[\u1100-\u11FF\uAC00-\uD7AF]/;

const SYSTEM_PROMPT_V2 = `You are a professional Japanese-to-Thai lexicographer building a concise offline Japanese-Thai dictionary for Thai learners (Kotoba).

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
2. FORBIDDEN CHARACTERS: ZERO Latin/English letters (A-Z, a-z), ZERO Cyrillic, ZERO Japanese kanji/hiragana/katakana, ZERO Korean Hangul, ZERO quotes, ZERO colons, ZERO semicolons, ZERO brackets. Transliterate loanwords into Thai script (e.g. "กิโลเมตร" not "km", "ดีเอ็นเอ" not "DNA", "เบอร์เกอร์" not "burger").
3. 1 to 3 core meanings per entry, ordered most common sense first. Never duplicate meanings in the same entry.
4. Natural, idiomatic Thai dictionary glosses — NOT literal English calques. Keep each meaning short and scannable (typically 2-30 characters, max 100).
5. Mention register/nuance inside parentheses ONLY when essential (e.g. "(ภาษาพูด)", "(สุภาพ)", "(รูปถ่อมตัว)").
6. Match the Japanese term, reading, and POS — do not translate an unrelated homonym.`;

function safeFileSlug(str) {
  return String(str).replace(/[^a-zA-Z0-9._-]+/g, "_");
}

function resolveAbConfig() {
  const envLocal = parseEnvFile(path.join(ROOT_DIR, ".env.local"));
  const getVar = (name) => {
    const fromProc = typeof process.env[name] === "string" ? process.env[name].trim() : "";
    if (fromProc) return { value: fromProc, source: "process.env" };
    const fromFile = typeof envLocal[name] === "string" ? envLocal[name].trim() : "";
    if (fromFile) return { value: fromFile, source: ".env.local" };
    return { value: "", source: "none" };
  };

  const pipelineKey = getVar("PIPELINE_GEMINI_API_KEY");
  const fallbackKey = getVar("GEMINI_API_KEY");
  const apiKey = pipelineKey.value || fallbackKey.value;
  const keyVarName = pipelineKey.value
    ? `PIPELINE_GEMINI_API_KEY (${pipelineKey.source})`
    : fallbackKey.value
      ? `GEMINI_API_KEY (${fallbackKey.source})`
      : "none";

  const modelA = getVar("GEMINI_MODEL");
  const modelB = getVar("PIPELINE_GEMINI_MODEL_B");

  return {
    apiKey,
    keyVarName,
    modelA: modelA.value,
    modelASource: modelA.source,
    modelB: modelB.value,
    modelBSource: modelB.source,
  };
}

function loadExactPhase1Samples() {
  if (!fs.existsSync(PHASE1_PILOT_RESULTS_PATH)) {
    throw new Error(
      `Missing Phase 1 pilot results at ${PHASE1_PILOT_RESULTS_PATH}. Cannot lock identical 240 sample IDs.`
    );
  }
  const parsed = JSON.parse(fs.readFileSync(PHASE1_PILOT_RESULTS_PATH, "utf-8"));
  if (parsed.seed !== PILOT_SEED) {
    throw new Error(`Unexpected Phase 1 seed: ${parsed.seed} (expected ${PILOT_SEED})`);
  }
  if (!Array.isArray(parsed.rows) || parsed.rows.length !== 240) {
    throw new Error(`Expected 240 sample rows in pilot-results.json, found ${parsed.rows?.length}`);
  }
  return parsed.rows.map((r) => ({
    id: r.id,
    sourceId: r.sourceId,
    term: r.term,
    reading: r.reading,
    partOfSpeech: r.partOfSpeech,
    posTags: r.posTags,
    posTag: r.posTag ?? r.posTags?.[0] ?? "noun",
    englishGloss: r.englishGloss,
    frequencyRank: r.frequencyRank,
    bucket: r.bucket,
    curatedMeanings: r.curatedMeanings ?? null,
  }));
}

function buildOpaqueBatchPayload(entries, isRetry) {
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
    ? "IMPORTANT RETRY: Your previous translation for these entries was rejected due to forbidden characters (English/Latin/Japanese/Cyrillic/unsupported punctuation) or invalid meaning count/duplicates. Use STRICTLY Thai script (U+0E00-U+0E7F), digits, spaces, and ( ) , . / · … ! ? - ONLY.\n\n"
    : "";

  const userText = `${retryNote}Translate the following ${entries.length} Japanese dictionary entries into concise core Thai dictionary meanings. Return ONLY a JSON array matching the exact 2-digit input IDs ("01".."${String(entries.length).padStart(2, "0")}").\n\n${JSON.stringify(payload)}`;

  return { opaqueToEntry, userText };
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
 * Strict Section C.2 validation of a single translated entry.
 * Returns `{ ok: true, meanings, lowConfidence }` or `{ ok: false, reasons, hasScriptLeak, raw }`.
 */
function validateSingleEntry(row, entry) {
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

    const lower = trimmed.toLowerCase();
    if (engLower.has(lower)) {
      reasons.push("IDENTICAL_TO_ENG");
    }
    if (seenNormalized.has(lower)) {
      reasons.push("DUPLICATE_MEANING");
    }
    seenNormalized.add(lower);

    const leakedScripts = detectScriptLeak(trimmed);
    if (leakedScripts.length > 0) {
      hasScriptLeak = true;
      reasons.push(`SCRIPT_LEAK(${leakedScripts.join("+")})`);
    } else if (!ALLOWED_THAI_MEANING_RE.test(trimmed)) {
      // Disallowed character outside the exact C.2 allowlist
      const badChars = Array.from(
        new Set(
          Array.from(trimmed).filter((ch) => !ALLOWED_THAI_MEANING_RE.test(ch))
        )
      ).join("");
      reasons.push(`DISALLOWED_CHAR(${badChars})`);
    }

    if (!THAI_CHAR_RE.test(trimmed)) {
      reasons.push("NO_THAI_CHAR");
    }

    cleaned.push(trimmed);
  }

  if (reasons.length > 0) {
    return {
      ok: false,
      reasons: Array.from(new Set(reasons)),
      hasScriptLeak,
      raw: row,
    };
  }

  return {
    ok: true,
    meanings: cleaned,
    lowConfidence: row.lowConfidence === true,
  };
}

class QuotaExhaustedError extends Error {
  constructor(message, status) {
    super(message);
    this.name = "QuotaExhaustedError";
    this.status = status;
  }
}

async function callGeminiOnce({ apiKey, model, userText }) {
  const endpoint = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent`;
  const body = {
    systemInstruction: {
      parts: [{ text: SYSTEM_PROMPT_V2 }],
    },
    contents: [
      {
        role: "user",
        parts: [{ text: userText }],
      },
    ],
    generationConfig: {
      temperature: TEMPERATURE,
      responseMimeType: "application/json",
    },
  };

  let lastErr = null;
  for (let attempt = 1; attempt <= MAX_TRANSPORT_RETRIES + 1; attempt++) {
    const t0 = Date.now();
    try {
      const res = await fetch(endpoint, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "x-goog-api-key": apiKey,
        },
        body: JSON.stringify(body),
      });

      if (res.status === 429) {
        const errText = await res.text().catch(() => "");
        throw new QuotaExhaustedError(
          `HTTP 429 Rate Limit / Quota Exceeded: ${errText.slice(0, 300)}`,
          429
        );
      }

      if (!res.ok) {
        const errText = await res.text().catch(() => "");
        if (/RESOURCE_EXHAUSTED|quota/i.test(errText)) {
          throw new QuotaExhaustedError(
            `Quota error (HTTP ${res.status}): ${errText.slice(0, 300)}`,
            res.status
          );
        }
        throw new Error(`HTTP ${res.status}: ${errText.slice(0, 300)}`);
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
      } catch (parseErr) {
        throw new Error(`Malformed JSON from model: ${parseErr.message}`);
      }
      if (!Array.isArray(parsed)) {
        throw new Error("Model response is not a JSON array");
      }

      const usage = json?.usageMetadata ?? {};
      return {
        parsed,
        elapsedMs,
        usage: {
          promptTokenCount: Number(usage.promptTokenCount) || 0,
          candidatesTokenCount: Number(usage.candidatesTokenCount) || 0,
          thoughtsTokenCount: Number(usage.thoughtsTokenCount) || 0,
          totalTokenCount: Number(usage.totalTokenCount) || 0,
        },
      };
    } catch (err) {
      if (err instanceof QuotaExhaustedError) throw err;
      lastErr = err;
      if (attempt <= MAX_TRANSPORT_RETRIES) {
        const waitMs = RETRY_BASE_MS * Math.pow(2, attempt - 1);
        console.warn(`[pilot-ab:${model}] transport/JSON attempt ${attempt} failed (${err.message}); retrying in ${waitMs}ms...`);
        await new Promise((r) => setTimeout(r, waitMs));
      }
    }
  }
  throw lastErr ?? new Error("Unknown Gemini API failure");
}

/**
 * Processes one 50-entry batch with partial per-entry validation and targeted retries
 * (re-requesting ONLY failing IDs, max 2 retries).
 */
async function processBatchWithPartialRetries({ apiKey, model, batch, batchIndex, totalBatches }) {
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

  for (let round = 0; round <= MAX_ENTRY_RETRIES; round++) {
    if (pending.length === 0) break;
    const isRetry = round > 0;
    if (isRetry) {
      retryCalls += 1;
      console.log(
        `[pilot-ab:${model}] batch ${batchIndex + 1}/${totalBatches} retry #${round}: re-requesting ${pending.length} failing entries...`
      );
      await new Promise((r) => setTimeout(r, 1000));
    }

    const { opaqueToEntry, userText } = buildOpaqueBatchPayload(pending, isRetry);
    const resp = await callGeminiOnce({ apiKey, model, userText });

    totalUsage.promptTokenCount += resp.usage.promptTokenCount;
    totalUsage.candidatesTokenCount += resp.usage.candidatesTokenCount;
    totalUsage.thoughtsTokenCount += resp.usage.thoughtsTokenCount;
    totalUsage.totalTokenCount += resp.usage.totalTokenCount;
    totalElapsedMs += resp.elapsedMs;
    if (round === 0) primaryElapsedMs = resp.elapsedMs;

    // Index response rows by opaque ID (ignore duplicates / unexpected IDs cleanly)
    const rowByOpaque = new Map();
    const duplicateOpaque = new Set();
    for (const row of resp.parsed) {
      if (!row || typeof row !== "object") continue;
      const oid = typeof row.id === "string" ? row.id.trim() : "";
      if (!opaqueToEntry.has(oid)) continue;
      if (rowByOpaque.has(oid)) {
        duplicateOpaque.add(oid);
      } else {
        rowByOpaque.set(oid, row);
      }
    }

    const nextPending = [];
    for (const [oid, entry] of opaqueToEntry.entries()) {
      if (duplicateOpaque.has(oid)) {
        totalRejectedEntryEvents += 1;
        lastFailureById[entry.id] = {
          id: entry.id,
          term: entry.term,
          reading: entry.reading,
          posTag: entry.posTag,
          englishGloss: entry.englishGloss,
          reasons: ["DUPLICATE_ID_IN_RESPONSE"],
          hasScriptLeak: false,
          lastRaw: rowByOpaque.get(oid) ?? null,
        };
        nextPending.push(entry);
        continue;
      }

      const row = rowByOpaque.get(oid);
      if (!row) {
        totalRejectedEntryEvents += 1;
        lastFailureById[entry.id] = {
          id: entry.id,
          term: entry.term,
          reading: entry.reading,
          posTag: entry.posTag,
          englishGloss: entry.englishGloss,
          reasons: ["MISSING_FROM_RESPONSE"],
          hasScriptLeak: false,
          lastRaw: null,
        };
        nextPending.push(entry);
        continue;
      }

      const check = validateSingleEntry(row, entry);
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
          posTag: entry.posTag,
          englishGloss: entry.englishGloss,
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
  };
}

function loadModelCache(cachePath) {
  if (!fs.existsSync(cachePath)) return {};
  try {
    return JSON.parse(fs.readFileSync(cachePath, "utf-8"));
  } catch {
    return {};
  }
}

function saveModelCache(cachePath, cacheObj) {
  fs.mkdirSync(DATA_CACHE_DIR, { recursive: true });
  fs.writeFileSync(cachePath, JSON.stringify(cacheObj, null, 2) + "\n", "utf-8");
}

function evaluateReportHeuristics(entry, accepted, failed) {
  const flags = [];
  if (failed) {
    flags.push(`FAILED(${failed.reasons.join("+")})`);
    return flags;
  }
  const meanings = accepted?.meanings ?? [];
  const engLower = new Set((entry.englishGloss || []).map((g) => g.trim().toLowerCase()));

  if (meanings.length === 0 || meanings.length > 3) flags.push("BAD_COUNT");
  const seen = new Set();
  for (const m of meanings) {
    const clean = m.trim();
    const lower = clean.toLowerCase();
    if (engLower.has(lower) && !flags.includes("IDENTICAL_TO_ENG")) flags.push("IDENTICAL_TO_ENG");
    const leaks = detectScriptLeak(clean);
    if (leaks.length > 0 && !flags.includes("SCRIPT_LEAK")) flags.push(`SCRIPT_LEAK(${leaks.join("+")})`);
    if (seen.has(lower) && !flags.includes("DUPLICATE_MEANING")) flags.push("DUPLICATE_MEANING");
    seen.add(lower);
    if (clean.length > 45 && !flags.includes("LONG_MEANING")) flags.push("LONG_MEANING");
  }
  if (accepted?.lowConfidence === true) flags.push("LOW_CONFIDENCE");
  return flags;
}

function normalizeFirstMeaning(m) {
  if (typeof m !== "string") return "";
  return m
    .trim()
    .replace(/\s+/g, " ")
    .replace(/（/g, "(")
    .replace(/）/g, ")")
    .toLowerCase();
}

async function runModelOnBatches({ apiKey, model, batches }) {
  const cachePath = path.join(
    DATA_CACHE_DIR,
    `pilot-ab-cache-${PROMPT_VERSION}-${safeFileSlug(model)}.json`
  );
  const cache = loadModelCache(cachePath);

  const acceptedAll = {};
  const failedAll = {};
  const stats = {
    model,
    promptVersion: PROMPT_VERSION,
    temperature: TEMPERATURE,
    batchesTotal: batches.length,
    cachedBatches: 0,
    liveBatches: 0,
    retryCalls: 0,
    rejectedEntryEvents: 0,
    scriptLeakEvents: 0,
    finalFailedCount: 0,
    finalSurvivingScriptLeaks: 0,
    lowConfidenceCount: 0,
    usage: {
      promptTokenCount: 0,
      candidatesTokenCount: 0,
      thoughtsTokenCount: 0,
      totalTokenCount: 0,
    },
    totalPrimaryElapsedMs: 0,
    totalElapsedMs: 0,
  };

  for (let bIdx = 0; bIdx < batches.length; bIdx++) {
    const batch = batches[bIdx];
    const cacheKey = `${model}::${PROMPT_VERSION}::t${TEMPERATURE}::batch-${bIdx}::${batch[0].id}..${batch.at(-1).id}`;

    let batchOut;
    if (cache[cacheKey]) {
      batchOut = cache[cacheKey];
      stats.cachedBatches += 1;
      console.log(`[pilot-ab:${model}] batch ${bIdx + 1}/${batches.length} (${batch.length}): loaded from cache`);
    } else {
      console.log(`[pilot-ab:${model}] batch ${bIdx + 1}/${batches.length} (${batch.length}): calling Gemini (temp=${TEMPERATURE})...`);
      try {
        batchOut = await processBatchWithPartialRetries({
          apiKey,
          model,
          batch,
          batchIndex: bIdx,
          totalBatches: batches.length,
        });
        cache[cacheKey] = batchOut;
        saveModelCache(cachePath, cache);
        stats.liveBatches += 1;
        console.log(
          `[pilot-ab:${model}] batch ${bIdx + 1}/${batches.length} OK — ${(batchOut.totalElapsedMs / 1000).toFixed(2)}s | in=${batchOut.usage.promptTokenCount}, out=${batchOut.usage.candidatesTokenCount}, thoughts=${batchOut.usage.thoughtsTokenCount} | retries=${batchOut.retryCalls}, rejected=${batchOut.totalRejectedEntryEvents}, scriptLeaks=${batchOut.totalScriptLeakEvents}, failed=${Object.keys(batchOut.failedById).length}`
        );
      } catch (err) {
        if (err instanceof QuotaExhaustedError) {
          console.error(
            `[pilot-ab:${model}] STOPPED cleanly on HTTP 429 / quota limit at batch ${bIdx + 1}/${batches.length}.`
          );
          console.error(
            `[pilot-ab:${model}] Progress saved in ${path.relative(ROOT_DIR, cachePath)}. Re-run to resume.`
          );
          process.exit(2);
        }
        throw err;
      }

      if (bIdx + 1 < batches.length) {
        await new Promise((r) => setTimeout(r, BETWEEN_BATCH_DELAY_MS));
      }
    }

    Object.assign(acceptedAll, batchOut.acceptedById);
    Object.assign(failedAll, batchOut.failedById);
    stats.retryCalls += batchOut.retryCalls;
    stats.rejectedEntryEvents += batchOut.totalRejectedEntryEvents;
    stats.scriptLeakEvents += batchOut.totalScriptLeakEvents;
    stats.usage.promptTokenCount += batchOut.usage.promptTokenCount;
    stats.usage.candidatesTokenCount += batchOut.usage.candidatesTokenCount;
    stats.usage.thoughtsTokenCount += batchOut.usage.thoughtsTokenCount;
    stats.usage.totalTokenCount += batchOut.usage.totalTokenCount;
    stats.totalPrimaryElapsedMs += batchOut.primaryElapsedMs;
    stats.totalElapsedMs += batchOut.totalElapsedMs;
  }

  stats.finalFailedCount = Object.keys(failedAll).length;
  for (const item of Object.values(acceptedAll)) {
    if (item.lowConfidence === true) stats.lowConfidenceCount += 1;
    for (const m of item.meanings || []) {
      if (detectScriptLeak(m).length > 0) stats.finalSurvivingScriptLeaks += 1;
    }
  }

  stats.avgSecondsPerBatch = Number((stats.totalElapsedMs / 1000 / batches.length).toFixed(2));
  stats.avgPrimarySecondsPerBatch = Number((stats.totalPrimaryElapsedMs / 1000 / batches.length).toFixed(2));

  // Extrapolate 20,000-entry estimate (marked ESTIMATE)
  const totalSamples = batches.reduce((acc, b) => acc + b.length, 0);
  const scale = 20_000 / totalSamples;
  stats.extrapolated20kEstimate = {
    note: "ESTIMATE ONLY — linear extrapolation from 240-entry pilot",
    estimatedPrimaryRequests: Math.ceil(20_000 / BATCH_SIZE),
    estimatedRetryRequests: Math.round(stats.retryCalls * scale),
    estimatedInputTokens: Math.round(stats.usage.promptTokenCount * scale),
    estimatedOutputTokens: Math.round(stats.usage.candidatesTokenCount * scale),
    estimatedThoughtsTokens: Math.round(stats.usage.thoughtsTokenCount * scale),
    estimatedTotalTokens: Math.round(stats.usage.totalTokenCount * scale),
  };

  // Write side files for failed IDs and lowConfidence entries
  fs.mkdirSync(PILOT_OUT_DIR, { recursive: true });
  const failedList = Object.values(failedAll);
  fs.writeFileSync(
    path.join(PILOT_OUT_DIR, `pilot-v2-failed-${safeFileSlug(model)}.json`),
    JSON.stringify({ model, promptVersion: PROMPT_VERSION, count: failedList.length, entries: failedList }, null, 2) + "\n",
    "utf-8"
  );

  const lowConfList = Object.values(acceptedAll).filter((r) => r.lowConfidence === true);
  fs.writeFileSync(
    path.join(PILOT_OUT_DIR, `pilot-v2-low-confidence-${safeFileSlug(model)}.json`),
    JSON.stringify({ model, promptVersion: PROMPT_VERSION, count: lowConfList.length, entries: lowConfList }, null, 2) + "\n",
    "utf-8"
  );

  return { acceptedAll, failedAll, stats, failedIds: Object.keys(failedAll) };
}

async function main() {
  const cfg = resolveAbConfig();
  if (!cfg.apiKey) {
    console.error("[pilot-ab] ERROR: No API key found in PIPELINE_GEMINI_API_KEY or GEMINI_API_KEY.");
    process.exit(1);
  }
  if (!cfg.modelA) {
    console.error("[pilot-ab] STOP: GEMINI_MODEL (Model A) is unset.");
    process.exit(1);
  }
  if (!cfg.modelB) {
    console.error("[pilot-ab] STOP: PIPELINE_GEMINI_MODEL_B (Model B) is unset. Will NOT guess a model name.");
    process.exit(1);
  }

  const samples = loadExactPhase1Samples();
  const batches = [];
  for (let i = 0; i < samples.length; i += BATCH_SIZE) {
    batches.push(samples.slice(i, i + BATCH_SIZE));
  }

  console.log(`[pilot-ab] Model A = ${cfg.modelA} (${cfg.modelASource})`);
  console.log(`[pilot-ab] Model B = ${cfg.modelB} (${cfg.modelBSource})`);
  console.log(`[pilot-ab] Key = ${cfg.keyVarName} | Prompt = ${PROMPT_VERSION} | Temperature = ${TEMPERATURE}`);
  console.log(`[pilot-ab] Locked exact Phase 1 sample set: ${samples.length} entries (${batches.length} batches of <=${BATCH_SIZE})`);

  fs.mkdirSync(PILOT_OUT_DIR, { recursive: true });
  fs.writeFileSync(
    path.join(PILOT_OUT_DIR, `prompt-${PROMPT_VERSION}.txt`),
    `PROMPT_VERSION=${PROMPT_VERSION}\nTEMPERATURE=${TEMPERATURE}\nMODEL_A=${cfg.modelA}\nMODEL_B=${cfg.modelB}\nALLOWED_REGEX=${ALLOWED_THAI_MEANING_RE.toString()}\n\n--- SYSTEM PROMPT ---\n${SYSTEM_PROMPT_V2}\n`,
    "utf-8"
  );

  const runA = await runModelOnBatches({ apiKey: cfg.apiKey, model: cfg.modelA, batches });
  const runB = await runModelOnBatches({ apiKey: cfg.apiKey, model: cfg.modelB, batches });

  // Side-by-side comparison & disagreement analysis
  let totalDisagree = 0;
  let controlTotal = 0;
  let controlDisagree = 0;
  let controlMatchA = 0;
  let controlMatchB = 0;

  const comparisonRows = samples.map((entry) => {
    const accA = runA.acceptedAll[entry.id] ?? null;
    const failA = runA.failedAll[entry.id] ?? null;
    const accB = runB.acceptedAll[entry.id] ?? null;
    const failB = runB.failedAll[entry.id] ?? null;

    const flagsA = evaluateReportHeuristics(entry, accA, failA);
    const flagsB = evaluateReportHeuristics(entry, accB, failB);

    const firstA = normalizeFirstMeaning(accA?.meanings?.[0] ?? "");
    const firstB = normalizeFirstMeaning(accB?.meanings?.[0] ?? "");
    const disagree = Boolean(failA || failB || !firstA || !firstB || firstA !== firstB);

    if (disagree) totalDisagree += 1;
    if (entry.bucket === "control") {
      controlTotal += 1;
      if (disagree) controlDisagree += 1;
      const curatedSet = new Set((entry.curatedMeanings || []).map(normalizeFirstMeaning));
      if (firstA && curatedSet.has(firstA)) controlMatchA += 1;
      if (firstB && curatedSet.has(firstB)) controlMatchB += 1;
    }

    return {
      ...entry,
      meaningsA: accA?.meanings ?? null,
      meaningsB: accB?.meanings ?? null,
      failedA: failA ? failA.reasons : null,
      failedB: failB ? failB.reasons : null,
      flagsA,
      flagsB,
      disagree,
    };
  });

  const overallDisagreePct = ((totalDisagree / samples.length) * 100).toFixed(1);
  const controlDisagreePct =
    controlTotal > 0 ? ((controlDisagree / controlTotal) * 100).toFixed(1) : "0.0";

  // Write structured A/B JSON
  const summaryJson = {
    promptVersion: PROMPT_VERSION,
    temperature: TEMPERATURE,
    seed: PILOT_SEED,
    sampleCount: samples.length,
    controlCount: controlTotal,
    disagreement: {
      overallCount: totalDisagree,
      overallRatePct: Number(overallDisagreePct),
      controlCount: controlDisagree,
      controlRatePct: Number(controlDisagreePct),
      controlFirstMeaningExactCuratedMatchA: controlMatchA,
      controlFirstMeaningExactCuratedMatchB: controlMatchB,
    },
    modelA: {
      ...runA.stats,
      failedIds: runA.failedIds,
    },
    modelB: {
      ...runB.stats,
      failedIds: runB.failedIds,
    },
  };

  fs.writeFileSync(
    path.join(PILOT_OUT_DIR, "pilot-ab-results.json"),
    JSON.stringify({ ...summaryJson, rows: comparisonRows }, null, 2) + "\n",
    "utf-8"
  );

  // Build data-out/pilot/pilot-ab-review.md
  const mdTableRows = comparisonRows.map((row) => {
    const thaiA = row.meaningsA ? row.meaningsA.join(" · ") : `**[FAILED]**`;
    const thaiB = row.meaningsB ? row.meaningsB.join(" · ") : `**[FAILED]**`;
    const disagreeCell = row.disagree ? "**DISAGREE**" : "-";
    const flagsACell = row.flagsA.length > 0 ? row.flagsA.join(", ") : "-";
    const flagsBCell = row.flagsB.length > 0 ? row.flagsB.join(", ") : "-";
    const ctrlCell =
      row.bucket === "control" && Array.isArray(row.curatedMeanings)
        ? `**[CTRL]** ${row.curatedMeanings.join(" · ")}`
        : `[${row.bucket}]`;
    return `| ${escapeMdCell(row.term)} | ${escapeMdCell(row.reading)} | \`${row.posTag}\` | ${escapeMdCell(row.englishGloss.join("; "))} | ${escapeMdCell(thaiA)} | ${escapeMdCell(thaiB)} | ${disagreeCell} | ${escapeMdCell(flagsACell)} | ${escapeMdCell(flagsBCell)} | ${escapeMdCell(ctrlCell)} |`;
  });

  const mdLines = [
    "# Kotoba JMdict A/B Model Pilot Review (Phase 1.5 — `pilot-v2`)",
    "",
    `- **Model A:** \`${cfg.modelA}\` (${cfg.modelASource})`,
    `- **Model B:** \`${cfg.modelB}\` (${cfg.modelBSource})`,
    `- **Prompt version:** \`${PROMPT_VERSION}\` (saved in \`data-out/pilot/prompt-${PROMPT_VERSION}.txt\`)`,
    `- **Temperature:** \`${TEMPERATURE}\` (lowest allowed by Gemini REST API)`,
    `- **Sample lock:** Exact same **${samples.length} entries** from Phase 1 (seed \`${PILOT_SEED}\`, identical sample IDs, 50/batch, opaque batch IDs \`"01".."50"\`)`,
    `- **Allowed character rule:** Thai \`U+0E00–U+0E7F\`, ASCII digits \`0-9\`, space, and \`( ) , . / · … ! ? -\` only; failing entries re-requested individually (max ${MAX_ENTRY_RETRIES} retries).`,
    "",
    "## Side-by-Side Comparison Table (All 240 Entries)",
    "",
    "| term | reading | POS | English glosses | Thai (Model A) | Thai (Model B) | DISAGREE | flags A | flags B | control / bucket |",
    "| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |",
    ...mdTableRows,
    "",
    "## Summary Table per Model",
    "",
    `| Metric | Model A (\`${cfg.modelA}\`) | Model B (\`${cfg.modelB}\`) |`,
    "| --- | ---: | ---: |",
    `| Script leaks detected (rejected attempts / final surviving) | ${runA.stats.scriptLeakEvents} / ${runA.stats.finalSurvivingScriptLeaks} | ${runB.stats.scriptLeakEvents} / ${runB.stats.finalSurvivingScriptLeaks} |`,
    `| Rejected entry attempts (all validation rules) | ${runA.stats.rejectedEntryEvents} | ${runB.stats.rejectedEntryEvents} |`,
    `| Partial retry calls made (max 2/entry) | ${runA.stats.retryCalls} | ${runB.stats.retryCalls} |`,
    `| Final failed IDs (after max 2 retries) | ${runA.stats.finalFailedCount} | ${runB.stats.finalFailedCount} |`,
    `| Low-confidence entries (side file) | ${runA.stats.lowConfidenceCount} | ${runB.stats.lowConfidenceCount} |`,
    `| Overall disagreement rate (A vs B first meaning, n=${samples.length}) | ${totalDisagree}/${samples.length} (${overallDisagreePct}%) | ${totalDisagree}/${samples.length} (${overallDisagreePct}%) |`,
    `| Control-group disagreement rate (A vs B first meaning, n=${controlTotal}) | ${controlDisagree}/${controlTotal} (${controlDisagreePct}%) | ${controlDisagree}/${controlTotal} (${controlDisagreePct}%) |`,
    `| Control first-meaning exact match with curated Thai (n=${controlTotal}) | ${controlMatchA}/${controlTotal} | ${controlMatchB}/${controlTotal} |`,
    `| Pilot input tokens | ${runA.stats.usage.promptTokenCount.toLocaleString()} | ${runB.stats.usage.promptTokenCount.toLocaleString()} |`,
    `| Pilot output tokens (candidates) | ${runA.stats.usage.candidatesTokenCount.toLocaleString()} | ${runB.stats.usage.candidatesTokenCount.toLocaleString()} |`,
    `| Pilot thinking tokens (API thoughtsTokenCount) | ${runA.stats.usage.thoughtsTokenCount.toLocaleString()} | ${runB.stats.usage.thoughtsTokenCount.toLocaleString()} |`,
    `| Pilot total tokens (API totalTokenCount) | ${runA.stats.usage.totalTokenCount.toLocaleString()} | ${runB.stats.usage.totalTokenCount.toLocaleString()} |`,
    `| **20,000-entry input tokens (ESTIMATE)** | ~${runA.stats.extrapolated20kEstimate.estimatedInputTokens.toLocaleString()} | ~${runB.stats.extrapolated20kEstimate.estimatedInputTokens.toLocaleString()} |`,
    `| **20,000-entry output tokens (ESTIMATE)** | ~${runA.stats.extrapolated20kEstimate.estimatedOutputTokens.toLocaleString()} | ~${runB.stats.extrapolated20kEstimate.estimatedOutputTokens.toLocaleString()} |`,
    `| **20,000-entry thinking tokens (ESTIMATE)** | ~${runA.stats.extrapolated20kEstimate.estimatedThoughtsTokens.toLocaleString()} | ~${runB.stats.extrapolated20kEstimate.estimatedThoughtsTokens.toLocaleString()} |`,
    `| **20,000-entry total tokens (ESTIMATE)** | ~${runA.stats.extrapolated20kEstimate.estimatedTotalTokens.toLocaleString()} | ~${runB.stats.extrapolated20kEstimate.estimatedTotalTokens.toLocaleString()} |`,
    `| **20,000-entry API requests incl. retries (ESTIMATE)** | ~${(runA.stats.extrapolated20kEstimate.estimatedPrimaryRequests + runA.stats.extrapolated20kEstimate.estimatedRetryRequests).toLocaleString()} (400 base + ~${runA.stats.extrapolated20kEstimate.estimatedRetryRequests} retry) | ~${(runB.stats.extrapolated20kEstimate.estimatedPrimaryRequests + runB.stats.extrapolated20kEstimate.estimatedRetryRequests).toLocaleString()} (400 base + ~${runB.stats.extrapolated20kEstimate.estimatedRetryRequests} retry) |`,
    `| Average seconds per batch (incl. retries) | ${runA.stats.avgSecondsPerBatch} s | ${runB.stats.avgSecondsPerBatch} s |`,
    `| Average seconds per primary batch | ${runA.stats.avgPrimarySecondsPerBatch} s | ${runB.stats.avgPrimarySecondsPerBatch} s |`,
    "",
    "### Failed IDs Side Files",
    "",
    `- Model A failed IDs (${runA.failedIds.length}): \`data-out/pilot/pilot-v2-failed-${safeFileSlug(cfg.modelA)}.json\`${runA.failedIds.length > 0 ? ` — ${runA.failedIds.join(", ")}` : " (none)"}`,
    `- Model B failed IDs (${runB.failedIds.length}): \`data-out/pilot/pilot-v2-failed-${safeFileSlug(cfg.modelB)}.json\`${runB.failedIds.length > 0 ? ` — ${runB.failedIds.join(", ")}` : " (none)"}`,
    "",
  ];

  fs.writeFileSync(path.join(PILOT_OUT_DIR, "pilot-ab-review.md"), mdLines.join("\n"), "utf-8");

  console.log(`[pilot-ab] DONE! Wrote data-out/pilot/pilot-ab-review.md`);
  console.log(JSON.stringify(summaryJson, null, 2));
}

main().catch((err) => {
  console.error("[pilot-ab] Fatal error:", err.message);
  process.exit(1);
});
