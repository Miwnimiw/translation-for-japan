/**
 * Kotoba JMdict Pipeline — Step 2: 200-Word Stratified Pilot + 60-Word Starter Control
 *
 * Samples deterministically (fixed seed) from `data-out/pool-core-{1,2,3}.json` plus a
 * 60-word control group from `public/dictionaries/kotoba-starter-v1.json`, translates in
 * 50-entry batches via the Gemini REST API (plain fetch, zero new dependencies), validates
 * every response, flags heuristic issues, and writes `data-out/pilot/pilot-review.md`.
 *
 * NEVER runs full translation. Stops after pilot output for human review.
 */

import fs from "node:fs";
import path from "node:path";
import {
  DATA_CACHE_DIR,
  DATA_OUT_DIR,
  STARTER_PACK_PATH,
  createSeededRng,
  escapeMdCell,
  loadRepoTsModule,
  resolvePipelineGeminiConfig,
  seededShuffle,
} from "./shared.mjs";

const PILOT_SEED = 20261215;
const BATCH_SIZE = 50;
const PROMPT_VERSION = "pilot-v1";
const MAX_RETRIES = 3;
const RETRY_BASE_MS = 2000;
const BETWEEN_BATCH_DELAY_MS = 1200;

const PILOT_OUT_DIR = path.join(DATA_OUT_DIR, "pilot");
const PILOT_CACHE_PATH = path.join(DATA_CACHE_DIR, `pilot-cache-${PROMPT_VERSION}.json`);

const THAI_CHAR_RE = /[\u0E00-\u0E7F]/;
const LATIN_CHAR_RE = /[A-Za-z]/;

const dictCore = loadRepoTsModule("lib/dictionary-core.ts");

const SYSTEM_PROMPT = `You are a professional Japanese-to-Thai lexicographer building a concise offline Japanese-Thai dictionary for Thai learners (Kotoba).

You will receive a JSON array of Japanese dictionary entries. Each item has:
- "id": stable string identifier (MUST be returned unchanged)
- "term": Japanese headword
- "reading": kana reading
- "pos": part of speech (Kotoba tag + Thai label)
- "englishGlosses": ALL English glosses from JMdict senses

Task:
Return ONLY a valid JSON array with the EXACT same items (exact same "id" values, nothing missing, nothing extra).
Each output object MUST have:
- "id": string (exact match to input id)
- "meanings": array of 1 to 3 concise, core Thai meanings (strings), ordered from most common sense first
- "lowConfidence": optional boolean (omit unless true; set true ONLY if you are uncertain about nuance, domain term, or translation accuracy)

Strict quality rules for "meanings":
1. Natural, idiomatic Thai that a Thai dictionary would use — NOT literal word-for-word translation from English.
2. Core meanings only (1-3 items). Drop archaic, rare, or overly obscure senses.
3. NO English words, NO Latin letters, NO romanization (romaji), NO Japanese characters inside meanings unless unavoidable (avoid completely whenever possible).
4. NO example sentences and NO long explanations. Keep each meaning short and scannable (typically 2-30 characters).
5. Mention politeness/humble/slang/colloquial register inside the meaning ONLY when essential (e.g. "(ภาษาพูด)", "(สุภาพ)", "(รูปถ่อมตัว)").
6. Never duplicate meanings within the same entry.
7. Match the Japanese term, reading, and POS — do not translate an unrelated homonym.`;

function buildUserPrompt(batch) {
  const payload = batch.map((item) => ({
    id: item.id,
    term: item.term,
    reading: item.reading,
    pos: `${item.posTag} (${item.partOfSpeech})`,
    englishGlosses: item.englishGloss,
  }));
  return `Translate the following ${batch.length} Japanese dictionary entries into concise core Thai dictionary meanings. Return ONLY a JSON array matching the exact input IDs.\n\n${JSON.stringify(payload)}`;
}

function loadPoolsAndStarter() {
  const readJson = (p) => {
    if (!fs.existsSync(p)) {
      throw new Error(`Required prep file missing: ${p}. Run \`npm run pack:prep\` first.`);
    }
    return JSON.parse(fs.readFileSync(p, "utf-8"));
  };

  const c1 = readJson(path.join(DATA_OUT_DIR, "pool-core-1.json"));
  const c2 = readJson(path.join(DATA_OUT_DIR, "pool-core-2.json"));
  const c3 = readJson(path.join(DATA_OUT_DIR, "pool-core-3.json"));
  const starterLookup = readJson(path.join(DATA_OUT_DIR, "starter-jmdict-lookup.json"));

  const starterRaw = fs.readFileSync(STARTER_PACK_PATH, "utf-8");
  const starterParsed = dictCore.parseDictionaryPackFile(starterRaw);
  if (!starterParsed.ok) {
    throw new Error(`Starter pack parse failed: ${starterParsed.error}`);
  }

  const allPool = [...c1.entries, ...c2.entries, ...c3.entries].map((e) => ({
    ...e,
    posTag: e.posTags[0],
  }));

  return {
    allPool,
    starterEntries: starterParsed.entries,
    starterJmdictEntries: starterLookup.entries.map((e) => ({ ...e, posTag: e.posTags[0] })),
  };
}

function samplePilotEntries({ allPool, starterEntries, starterJmdictEntries }) {
  const rng = createSeededRng(PILOT_SEED);
  const pickedIds = new Set();
  const samples = [];

  const takeFromSlice = (candidates, count, bucketName) => {
    const available = candidates.filter((e) => !pickedIds.has(e.id));
    const shuffled = seededShuffle(available, rng);
    const chosen = shuffled.slice(0, count);
    for (const item of chosen) {
      pickedIds.add(item.id);
      samples.push({ ...item, bucket: bucketName, curatedMeanings: null });
    }
    return chosen.length;
  };

  // Bucket 1: 60 from top ~500 by rank
  const top500Count = takeFromSlice(allPool.slice(0, 500), 60, "top-500");

  // Bucket 2: 50 from mid-rank (3,001..13,000)
  const midCount = takeFromSlice(allPool.slice(3000, 13000), 50, "mid-rank");

  // Bucket 3: 30 from the tail (17,001..20,000)
  const tailStart = Math.max(0, allPool.length - 3000);
  const tailCount = takeFromSlice(allPool.slice(tailStart), 30, "tail");

  // Bucket 4: 40 chosen from homophone groups (same reading, >= 2 distinct terms)
  const byReading = new Map();
  for (const e of allPool) {
    if (pickedIds.has(e.id)) continue;
    if (!byReading.has(e.reading)) byReading.set(e.reading, []);
    byReading.get(e.reading).push(e);
  }
  const homophoneGroups = [];
  for (const [reading, group] of byReading.entries()) {
    const distinctTerms = new Set(group.map((g) => g.term));
    if (distinctTerms.size >= 2) {
      // Deduplicate to 1 representative per distinct term in the group
      const reps = [];
      const seenT = new Set();
      for (const item of group) {
        if (seenT.has(item.term)) continue;
        seenT.add(item.term);
        reps.push(item);
      }
      if (reps.length >= 2) {
        homophoneGroups.push({ reading, reps });
      }
    }
  }
  const shuffledHomophones = seededShuffle(homophoneGroups, rng);
  let homophoneCount = 0;
  for (const grp of shuffledHomophones) {
    if (homophoneCount >= 40) break;
    const remaining = 40 - homophoneCount;
    const slice = grp.reps.slice(0, Math.min(grp.reps.length, remaining));
    // Avoid taking only 1 member of a homophone group if remaining === 1
    if (slice.length < 2 && remaining >= 2) continue;
    for (const item of slice) {
      if (pickedIds.has(item.id)) continue;
      pickedIds.add(item.id);
      samples.push({ ...item, bucket: "homophone", curatedMeanings: null });
      homophoneCount += 1;
    }
  }

  // Bucket 5: 60-word CONTROL group taken from existing starter pack (matched to JMdict English glosses)
  const jmdictByPair = new Map();
  for (const je of starterJmdictEntries) {
    jmdictByPair.set(`${je.term}\0${je.reading}`, je);
  }
  const controlCandidates = [];
  for (const se of starterEntries) {
    const key = `${se.normalizedTerm}\0${se.normalizedReading}`;
    const je = jmdictByPair.get(key);
    if (!je) continue;
    controlCandidates.push({
      id: `ctrl:${je.id}`,
      sourceId: je.sourceId,
      term: se.term,
      reading: se.reading,
      partOfSpeech: se.partOfSpeech || je.partOfSpeech,
      posTags: se.posTags?.length ? se.posTags : je.posTags,
      posTag: (se.posTags?.[0] || je.posTags?.[0]) ?? "noun",
      englishGloss: je.englishGloss,
      frequencyRank: je.frequencyRank,
      reviewStatus: "ai-unreviewed",
      bucket: "control",
      curatedMeanings: se.meanings,
    });
  }
  const shuffledControl = seededShuffle(controlCandidates, rng);
  const chosenControl = shuffledControl.slice(0, 60);
  for (const c of chosenControl) {
    samples.push(c);
  }

  return {
    samples,
    bucketCounts: {
      top500: top500Count,
      midRank: midCount,
      tail: tailCount,
      homophone: homophoneCount,
      jmdictSampledSubtotal: top500Count + midCount + tailCount + homophoneCount,
      control: chosenControl.length,
      total: samples.length,
    },
  };
}

function loadBatchCache() {
  if (!fs.existsSync(PILOT_CACHE_PATH)) return {};
  try {
    return JSON.parse(fs.readFileSync(PILOT_CACHE_PATH, "utf-8"));
  } catch {
    return {};
  }
}

function saveBatchCache(cacheObj) {
  fs.mkdirSync(DATA_CACHE_DIR, { recursive: true });
  fs.writeFileSync(PILOT_CACHE_PATH, JSON.stringify(cacheObj, null, 2) + "\n", "utf-8");
}

function validateBatchResponse(parsed, expectedBatch) {
  if (!Array.isArray(parsed)) {
    return { ok: false, reason: "Response is not a JSON array" };
  }
  const expectedIds = new Set(expectedBatch.map((b) => b.id));
  const seenIds = new Set();
  const byId = new Map();

  for (const row of parsed) {
    if (!row || typeof row !== "object") {
      return { ok: false, reason: "Array contains non-object item" };
    }
    const id = typeof row.id === "string" ? row.id : "";
    if (!expectedIds.has(id)) {
      return { ok: false, reason: `Unexpected id in response: "${id}"` };
    }
    if (seenIds.has(id)) {
      return { ok: false, reason: `Duplicate id in response: "${id}"` };
    }
    seenIds.add(id);

    if (!Array.isArray(row.meanings) || row.meanings.length < 1 || row.meanings.length > 3) {
      return { ok: false, reason: `Entry "${id}" has invalid meanings count (${row.meanings?.length})` };
    }

    const cleaned = [];
    for (const m of row.meanings) {
      if (typeof m !== "string" || !m.trim()) {
        return { ok: false, reason: `Entry "${id}" has empty meaning string` };
      }
      const trimmed = m.trim();
      if (trimmed.length > 100) {
        return { ok: false, reason: `Entry "${id}" meaning exceeds 100 chars (${trimmed.length})` };
      }
      cleaned.push(trimmed);
    }

    if (!cleaned.some((m) => THAI_CHAR_RE.test(m))) {
      return { ok: false, reason: `Entry "${id}" contains no Thai characters` };
    }

    byId.set(id, {
      id,
      meanings: cleaned,
      ...(row.lowConfidence === true ? { lowConfidence: true } : {}),
    });
  }

  for (const id of expectedIds) {
    if (!seenIds.has(id)) {
      return { ok: false, reason: `Missing id in response: "${id}"` };
    }
  }

  return { ok: true, byId };
}

class QuotaExhaustedError extends Error {
  constructor(message, status) {
    super(message);
    this.name = "QuotaExhaustedError";
    this.status = status;
  }
}

async function callGeminiBatch({ apiKey, model, batch }) {
  const endpoint = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent`;
  const body = {
    systemInstruction: {
      parts: [{ text: SYSTEM_PROMPT }],
    },
    contents: [
      {
        role: "user",
        parts: [{ text: buildUserPrompt(batch) }],
      },
    ],
    generationConfig: {
      temperature: 0.1,
      responseMimeType: "application/json",
    },
  };

  let lastErr = null;
  for (let attempt = 1; attempt <= MAX_RETRIES; attempt++) {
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
          throw new QuotaExhaustedError(`Quota error (HTTP ${res.status}): ${errText.slice(0, 300)}`, res.status);
        }
        throw new Error(`HTTP ${res.status}: ${errText.slice(0, 300)}`);
      }

      const json = await res.json();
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

      const validated = validateBatchResponse(parsed, batch);
      if (!validated.ok) {
        throw new Error(`Validation failed: ${validated.reason}`);
      }

      const usage = json?.usageMetadata ?? {};
      return {
        results: Array.from(validated.byId.values()),
        usage: {
          promptTokenCount: Number(usage.promptTokenCount) || 0,
          candidatesTokenCount: Number(usage.candidatesTokenCount) || 0,
          totalTokenCount: Number(usage.totalTokenCount) || 0,
        },
      };
    } catch (err) {
      if (err instanceof QuotaExhaustedError) {
        throw err;
      }
      lastErr = err;
      if (attempt < MAX_RETRIES) {
        const waitMs = RETRY_BASE_MS * Math.pow(2, attempt - 1);
        console.warn(`[pack:pilot] attempt ${attempt} failed (${err.message}); retrying in ${waitMs}ms...`);
        await new Promise((r) => setTimeout(r, waitMs));
      }
    }
  }
  throw lastErr ?? new Error("Unknown Gemini batch failure");
}

function evaluateHeuristics(entry, translated) {
  const flags = [];
  const meanings = translated?.meanings ?? [];
  const engLower = new Set((entry.englishGloss || []).map((g) => g.trim().toLowerCase()));

  if (meanings.length === 0 || meanings.length > 3) {
    flags.push("BAD_COUNT");
  }

  const seenM = new Set();
  for (const m of meanings) {
    const clean = m.trim();
    const lower = clean.toLowerCase();
    if (engLower.has(lower)) {
      if (!flags.includes("IDENTICAL_TO_ENG")) flags.push("IDENTICAL_TO_ENG");
    }
    if (LATIN_CHAR_RE.test(clean)) {
      if (!flags.includes("LATIN_IN_THAI")) flags.push("LATIN_IN_THAI");
    }
    if (seenM.has(lower)) {
      if (!flags.includes("DUPLICATE_MEANING")) flags.push("DUPLICATE_MEANING");
    }
    seenM.add(lower);

    if (clean.length > 45) {
      if (!flags.includes("LONG_MEANING")) flags.push("LONG_MEANING");
    }
    // Romanization-like check: ASCII-only or contains hyphenated syllable romanization
    if (/^[A-Za-z0-9\s'-]+$/.test(clean) || /\b[a-z]{2,}-[a-z]{2,}\b/i.test(clean)) {
      if (!flags.includes("ROMANIZED_READING")) flags.push("ROMANIZED_READING");
    }
  }

  if (translated?.lowConfidence === true) {
    flags.push("LOW_CONFIDENCE");
  }

  return flags;
}

async function main() {
  const config = resolvePipelineGeminiConfig();
  if (!config.apiKey) {
    console.error("[pack:pilot] ERROR: No API key found in PIPELINE_GEMINI_API_KEY or GEMINI_API_KEY (.env.local / env).");
    process.exit(1);
  }

  const { allPool, starterEntries, starterJmdictEntries } = loadPoolsAndStarter();
  const { samples, bucketCounts } = samplePilotEntries({
    allPool,
    starterEntries,
    starterJmdictEntries,
  });

  console.log(`[pack:pilot] model=${config.model} (${config.modelSource}), key=${config.keyVarName}`);
  console.log(`[pack:pilot] sampled buckets:`, bucketCounts);

  fs.mkdirSync(PILOT_OUT_DIR, { recursive: true });
  fs.writeFileSync(
    path.join(PILOT_OUT_DIR, `prompt-${PROMPT_VERSION}.txt`),
    `PROMPT_VERSION=${PROMPT_VERSION}\nMODEL=${config.model}\n\n--- SYSTEM PROMPT ---\n${SYSTEM_PROMPT}\n`,
    "utf-8"
  );

  // Split into 50-entry batches
  const batches = [];
  for (let i = 0; i < samples.length; i += BATCH_SIZE) {
    batches.push(samples.slice(i, i + BATCH_SIZE));
  }

  const batchCache = loadBatchCache();
  const resultMap = new Map();
  let totalPromptTokens = 0;
  let totalOutputTokens = 0;
  let totalAllTokens = 0;
  let cachedBatchesUsed = 0;
  let apiCallsMade = 0;

  for (let bIdx = 0; bIdx < batches.length; bIdx++) {
    const batch = batches[bIdx];
    const cacheKey = `${config.model}::${PROMPT_VERSION}::batch-${bIdx}::${batch[0].id}..${batch.at(-1).id}`;

    if (batchCache[cacheKey]) {
      const cached = batchCache[cacheKey];
      for (const r of cached.results) resultMap.set(r.id, r);
      totalPromptTokens += cached.usage.promptTokenCount;
      totalOutputTokens += cached.usage.candidatesTokenCount;
      totalAllTokens += cached.usage.totalTokenCount;
      cachedBatchesUsed += 1;
      console.log(`[pack:pilot] batch ${bIdx + 1}/${batches.length} (${batch.length} entries): loaded from cache`);
      continue;
    }

    console.log(`[pack:pilot] batch ${bIdx + 1}/${batches.length} (${batch.length} entries): calling Gemini...`);
    try {
      const out = await callGeminiBatch({
        apiKey: config.apiKey,
        model: config.model,
        batch,
      });
      apiCallsMade += 1;
      batchCache[cacheKey] = out;
      saveBatchCache(batchCache);

      for (const r of out.results) resultMap.set(r.id, r);
      totalPromptTokens += out.usage.promptTokenCount;
      totalOutputTokens += out.usage.candidatesTokenCount;
      totalAllTokens += out.usage.totalTokenCount;

      console.log(
        `[pack:pilot] batch ${bIdx + 1}/${batches.length} OK — in=${out.usage.promptTokenCount}, out=${out.usage.candidatesTokenCount}`
      );
    } catch (err) {
      if (err instanceof QuotaExhaustedError) {
        console.error(`[pack:pilot] STOPPED cleanly on HTTP 429 / quota limit at batch ${bIdx + 1}/${batches.length}.`);
        console.error(`[pack:pilot] Progress saved in ${path.relative(process.cwd(), PILOT_CACHE_PATH)}. Re-run later to resume.`);
        process.exit(2);
      }
      console.error(`[pack:pilot] Batch ${bIdx + 1} failed after ${MAX_RETRIES} retries: ${err.message}`);
      process.exit(1);
    }

    if (bIdx + 1 < batches.length) {
      await new Promise((r) => setTimeout(r, BETWEEN_BATCH_DELAY_MS));
    }
  }

  // Evaluate heuristics and collect lowConfidence side file
  const flagTotals = new Map();
  const lowConfidenceRows = [];
  const combinedRows = samples.map((entry) => {
    const translated = resultMap.get(entry.id);
    const flags = evaluateHeuristics(entry, translated);
    for (const f of flags) {
      flagTotals.set(f, (flagTotals.get(f) ?? 0) + 1);
    }
    if (translated?.lowConfidence === true) {
      lowConfidenceRows.push({
        id: entry.id,
        term: entry.term,
        reading: entry.reading,
        posTag: entry.posTag,
        bucket: entry.bucket,
        englishGloss: entry.englishGloss,
        meanings: translated.meanings,
      });
    }
    return {
      ...entry,
      meanings: translated?.meanings ?? [],
      lowConfidence: translated?.lowConfidence === true,
      flags,
    };
  });

  // Extrapolate 20,000-entry estimate clearly marked as ESTIMATE
  const scaleFactor = 20_000 / samples.length;
  const estRequests = Math.ceil(20_000 / BATCH_SIZE);
  const estInputTokens = Math.round(totalPromptTokens * scaleFactor);
  const estOutputTokens = Math.round(totalOutputTokens * scaleFactor);
  const estTotalTokens = Math.round((totalPromptTokens + totalOutputTokens) * scaleFactor);

  // Write side file for lowConfidence entries (NEVER placed inside pack entries)
  fs.writeFileSync(
    path.join(PILOT_OUT_DIR, "pilot-low-confidence.json"),
    JSON.stringify({ count: lowConfidenceRows.length, entries: lowConfidenceRows }, null, 2) + "\n",
    "utf-8"
  );

  // Write structured results JSON
  fs.writeFileSync(
    path.join(PILOT_OUT_DIR, "pilot-results.json"),
    JSON.stringify(
      {
        promptVersion: PROMPT_VERSION,
        model: config.model,
        seed: PILOT_SEED,
        bucketCounts,
        batchesCount: batches.length,
        apiCallsMade,
        cachedBatchesUsed,
        usage: {
          promptTokenCount: totalPromptTokens,
          candidatesTokenCount: totalOutputTokens,
          totalTokenCount: totalAllTokens,
        },
        extrapolated20kEstimate: {
          note: "ESTIMATE ONLY — linear extrapolation from pilot sample",
          targetEntries: 20_000,
          batchSize: BATCH_SIZE,
          estimatedRequests: estRequests,
          estimatedInputTokens: estInputTokens,
          estimatedOutputTokens: estOutputTokens,
          estimatedTotalTokens: estTotalTokens,
        },
        heuristicFlagCounts: Object.fromEntries(flagTotals),
        rows: combinedRows,
      },
      null,
      2
    ) + "\n",
    "utf-8"
  );

  // Write human-readable pilot-review.md
  const flagSummaryRows =
    flagTotals.size > 0
      ? Array.from(flagTotals.entries())
          .sort((a, b) => b[1] - a[1])
          .map(([k, v]) => `| \`${k}\` | ${v} |`)
      : ["| *(none)* | 0 |"];

  const tableRows = combinedRows.map((row) => {
    const engStr = row.englishGloss.join("; ");
    const thaiStr = row.meanings.join(" · ");
    const flagStr = row.flags.length > 0 ? row.flags.join(", ") : "-";
    const controlStr =
      row.bucket === "control" && Array.isArray(row.curatedMeanings)
        ? `**[CTRL]** ${row.curatedMeanings.join(" · ")}`
        : `[${row.bucket}]`;
    return `| ${escapeMdCell(row.term)} | ${escapeMdCell(row.reading)} | \`${row.posTag}\` | ${escapeMdCell(engStr)} | ${escapeMdCell(thaiStr)} | ${escapeMdCell(flagStr)} | ${escapeMdCell(controlStr)} |`;
  });

  const mdLines = [
    "# Kotoba JMdict Pilot Translation Review (Phase 1, Step 2)",
    "",
    `- **Model:** \`${config.model}\` (${config.modelSource})`,
    `- **Prompt version:** \`${PROMPT_VERSION}\` (saved in \`data-out/pilot/prompt-${PROMPT_VERSION}.txt\`)`,
    `- **Deterministic seed:** \`${PILOT_SEED}\``,
    `- **Batch size / total batches:** ${BATCH_SIZE} entries/request (${batches.length} batches)`,
    `- **Sample breakdown:** top-500=${bucketCounts.top500}, mid-rank=${bucketCounts.midRank}, tail=${bucketCounts.tail}, homophone=${bucketCounts.homophone} (JMdict sampled subtotal = **${bucketCounts.jmdictSampledSubtotal}**) + starter control = **${bucketCounts.control}** -> **${bucketCounts.total} total entries**`,
    "",
    "## Token Usage & Extrapolated 20,000-Entry Estimate",
    "",
    "| Metric | Pilot Actual (" + samples.length + " entries) | Extrapolated ~20,000 Entries (**ESTIMATE**) |",
    "| --- | ---: | ---: |",
    `| API Requests (50/batch) | ${batches.length} | ~${estRequests.toLocaleString()} |`,
    `| Input Tokens | ${totalPromptTokens.toLocaleString()} | ~${estInputTokens.toLocaleString()} |`,
    `| Output Tokens | ${totalOutputTokens.toLocaleString()} | ~${estOutputTokens.toLocaleString()} |`,
    `| Total Tokens (API reported) | ${totalAllTokens.toLocaleString()} | ~${estTotalTokens.toLocaleString()} |`,
    "",
    "## Automatic Heuristic Flags (Report Only)",
    "",
    "| Flag | Count |",
    "| --- | ---: |",
    ...flagSummaryRows,
    "",
    `- Low-confidence entries saved to side file: \`data-out/pilot/pilot-low-confidence.json\` (${lowConfidenceRows.length} entries).`,
    "",
    "## Pilot Translation Table (All " + combinedRows.length + " Entries)",
    "",
    "| term | reading | POS | English glosses | Thai | flags | control-match |",
    "| --- | --- | --- | --- | --- | --- | --- |",
    ...tableRows,
    "",
  ];

  fs.writeFileSync(path.join(PILOT_OUT_DIR, "pilot-review.md"), mdLines.join("\n"), "utf-8");

  console.log(`[pack:pilot] DONE! Wrote data-out/pilot/pilot-review.md (${combinedRows.length} rows)`);
  console.log(
    `[pack:pilot] Tokens: input=${totalPromptTokens}, output=${totalOutputTokens}, total=${totalAllTokens} | est20k: reqs=${estRequests}, in~${estInputTokens}, out~${estOutputTokens}`
  );
  console.log(`[pack:pilot] Flags:`, Object.fromEntries(flagTotals));
}

main().catch((err) => {
  console.error("[pack:pilot] Fatal error:", err.message);
  process.exit(1);
});
