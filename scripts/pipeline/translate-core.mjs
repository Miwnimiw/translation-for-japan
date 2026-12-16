/**
 * Resume-safe Phase 2 translator for a prepared pool (core-1 by default).
 * Uses the pilot-v3 prompt/validator, opaque batch IDs, per-batch cache,
 * multi-day Pacific quota guard, and retryable failed-entry side file.
 */
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { DATA_CACHE_DIR, DATA_OUT_DIR, ROOT_DIR, loadRepoTsModule, parseEnvFile } from "./shared.mjs";
import { processBatchV3, QuotaExhaustedError } from "./pilot-v3.mjs";

const BATCH_SIZE = 50;
const PROMPT_VERSION = "pilot-v3";
const RESERVE_PER_BATCH = 3;
const INTER_BATCH_DELAY_MS = 1100;

export const THINKING_SUPPORTED_MODELS = new Set(["gemini-3.8-flash"]);

export function resolveThinkingOption(model, budgetArg) {
  if (budgetArg !== undefined) {
    if (budgetArg.toLowerCase() === "none") {
      return { thinkingBudget: null, thinkingConfig: undefined, thinkingSlug: "no-thinking" };
    }
    const parsed = Number(budgetArg);
    if (!Number.isInteger(parsed) || parsed < 0) {
      throw new Error("--thinking-budget must be a non-negative integer or none");
    }
    if (!THINKING_SUPPORTED_MODELS.has(model)) {
      return { thinkingBudget: null, thinkingConfig: undefined, thinkingSlug: "no-thinking" };
    }
    return {
      thinkingBudget: parsed,
      thinkingConfig: { thinkingBudget: parsed },
      thinkingSlug: `budget${parsed}`,
    };
  }
  if (THINKING_SUPPORTED_MODELS.has(model)) {
    return {
      thinkingBudget: 0,
      thinkingConfig: { thinkingBudget: 0 },
      thinkingSlug: "budget0",
    };
  }
  return { thinkingBudget: null, thinkingConfig: undefined, thinkingSlug: "no-thinking" };
}

export function getPacificDay(now = new Date()) {
  return new Intl.DateTimeFormat("en-CA", {
    timeZone: "America/Los_Angeles",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(now);
}

export function collectFailuresFromCache(cache, cacheKeys) {
  const failures = [];
  for (const key of cacheKeys) {
    const result = cache[key];
    if (!result || !result.failedById) continue;
    for (const row of Object.values(result.failedById)) {
      failures.push({ ...row, cacheKey: key });
    }
  }
  return failures;
}

export function mergeRetriedResultsIntoCache(cache, failures, retriedResult) {
  let healedCount = 0;
  for (const failure of failures) {
    const batchRecord = cache[failure.cacheKey];
    if (!batchRecord) continue;
    const accepted = retriedResult.acceptedById?.[failure.id];
    if (accepted) {
      batchRecord.acceptedById = batchRecord.acceptedById ?? {};
      batchRecord.acceptedById[failure.id] = accepted;
      if (batchRecord.failedById) {
        delete batchRecord.failedById[failure.id];
      }
      healedCount += 1;
    } else if (retriedResult.failedById?.[failure.id]) {
      batchRecord.failedById = batchRecord.failedById ?? {};
      batchRecord.failedById[failure.id] = retriedResult.failedById[failure.id];
    }
  }
  return healedCount;
}

async function main() {
  const poolKey = process.argv.find((arg) => arg.startsWith("--pool="))?.slice(7) ?? "core-1";
  const modelArg = process.argv.find((arg) => arg.startsWith("--model="))?.slice(8);
  const isDryRun = process.argv.includes("--dry-run");
  const isRetryFailed = process.argv.includes("--retry-failed");
  const allowedPools = new Set(["core-1", "core-2", "core-3"]);
  if (!allowedPools.has(poolKey)) throw new Error("--pool must be core-1, core-2, or core-3");

  const safeSlug = (value) => String(value).replace(/[^a-zA-Z0-9._-]+/g, "_");
  const envFile = parseEnvFile(path.join(ROOT_DIR, ".env.local"));
  const envValue = (key) => String(process.env[key] ?? envFile[key] ?? "").trim();
  const apiKey = envValue("PIPELINE_GEMINI_API_KEY") || envValue("GEMINI_API_KEY");
  const model = modelArg || envValue("PIPELINE_GEMINI_MODEL_B") || envValue("GEMINI_MODEL") || "gemini-3.8-flash";

  const budgetArg = process.argv.find((arg) => arg.startsWith("--thinking-budget="))?.slice(18);
  const { thinkingBudget, thinkingConfig, thinkingSlug } = resolveThinkingOption(model, budgetArg);

  const dailyBudgetArg = process.argv.find((arg) => arg.startsWith("--daily-budget="))?.slice(15);
  const DAILY_CALL_BUDGET = dailyBudgetArg === undefined ? 18 : Number(dailyBudgetArg);
  if (!Number.isInteger(DAILY_CALL_BUDGET) || DAILY_CALL_BUDGET < 1) {
    throw new Error("--daily-budget must be a positive integer");
  }

  const sourcePath = path.join(DATA_OUT_DIR, `pool-${poolKey}-v16.json`);
  const cachePath = path.join(DATA_CACHE_DIR, `translate-${poolKey}-${safeSlug(model)}-${thinkingSlug}-${PROMPT_VERSION}.json`);
  const outputDir = path.join(DATA_OUT_DIR, "translated");
  const outputPath = path.join(outputDir, `kotoba-jmdict-${poolKey}-th-v16.json`);
  const failurePath = path.join(outputDir, `${poolKey}-failed-v16.json`);
  const quotaStatePath = path.join(DATA_CACHE_DIR, `translate-${safeSlug(model)}-quota.json`);

  const pacificDay = getPacificDay();
  const quotaState = fs.existsSync(quotaStatePath) ? JSON.parse(fs.readFileSync(quotaStatePath, "utf8")) : {};
  if (quotaState.day !== pacificDay) {
    quotaState.day = pacificDay;
    quotaState.reservedCalls = 0;
    quotaState.exhausted = false;
  }

  const cache = fs.existsSync(cachePath) ? JSON.parse(fs.readFileSync(cachePath, "utf8")) : {};
  const dictionaryCore = loadRepoTsModule("lib/dictionary-core.ts");

  const saveQuotaState = () => {
    fs.mkdirSync(DATA_CACHE_DIR, { recursive: true });
    fs.writeFileSync(quotaStatePath, JSON.stringify(quotaState, null, 2) + "\n", "utf8");
  };
  const saveCache = () => {
    fs.mkdirSync(DATA_CACHE_DIR, { recursive: true });
    fs.writeFileSync(cachePath, JSON.stringify(cache, null, 2) + "\n", "utf8");
  };

  if (!fs.existsSync(sourcePath)) throw new Error(`Missing prepared pool: ${sourcePath}`);
  const sourcePack = JSON.parse(fs.readFileSync(sourcePath, "utf8"));
  const entries = sourcePack.entries;
  if (!Array.isArray(entries) || entries.length === 0) throw new Error("Prepared pool has no entries");

  const batches = [];
  for (let i = 0; i < entries.length; i += BATCH_SIZE) batches.push(entries.slice(i, i + BATCH_SIZE));
  const keySlot = thinkingBudget === 0 ? "budget0" : thinkingSlug;
  const cacheKeys = batches.map(
    (batch, index) => `${model}::${PROMPT_VERSION}::${keySlot}::${poolKey}::${index}::${batch[0].id}..${batch.at(-1).id}`
  );
  const cachedCount = cacheKeys.filter((key) => cache[key]).length;
  const cachedFailures = collectFailuresFromCache(cache, cacheKeys);

  console.log(
    `[translate] pool=${poolKey} entries=${entries.length} batches=${batches.length} model=${model} thinkingBudget=${thinkingBudget ?? "omitted"} cached=${cachedCount} pendingFailures=${cachedFailures.length} pacificDay=${pacificDay} quotaExhausted=${Boolean(quotaState.exhausted)} reserved=${quotaState.reservedCalls}/${DAILY_CALL_BUDGET}`
  );
  if (isDryRun) return;
  if (quotaState.exhausted) {
    console.log(`[translate] Gemini quota is marked exhausted for Pacific day ${pacificDay}; resume after the daily reset.`);
    return;
  }
  if (!apiKey) throw new Error("Missing PIPELINE_GEMINI_API_KEY or GEMINI_API_KEY in environment/.env.local");

  // Optional targeted retry pass for previously failed entries without discarding successful batch caches
  if (isRetryFailed) {
    if (cachedFailures.length === 0) {
      console.log(`[translate] no pending failures in cache for ${poolKey}.`);
    } else {
      const entryById = new Map(entries.map((e) => [e.id, e]));
      for (let offset = 0; offset < cachedFailures.length; offset += BATCH_SIZE) {
        if (quotaState.reservedCalls + RESERVE_PER_BATCH > DAILY_CALL_BUDGET) {
          saveQuotaState();
          console.log(`[translate] daily safe-call budget reached (${quotaState.reservedCalls}/${DAILY_CALL_BUDGET}) during --retry-failed; resume after reset.`);
          return;
        }
        const slice = cachedFailures.slice(offset, offset + BATCH_SIZE);
        const retryBatch = slice
          .map((f) => entryById.get(f.id))
          .filter(Boolean)
          .map((entry) => ({ ...entry, posTag: entry.posTags?.[0] ?? "" }));
        if (retryBatch.length === 0) continue;

        quotaState.reservedCalls += RESERVE_PER_BATCH;
        saveQuotaState();
        console.log(`[translate] retrying ${retryBatch.length} failed entries for ${poolKey}...`);
        try {
          const retried = await processBatchV3({
            apiKey,
            model,
            thinkingConfig,
            batch: retryBatch,
            batchIndex: 0,
            totalBatches: 1,
            tag: `${poolKey}-retry-failed`,
          });
          quotaState.reservedCalls = Math.max(0, quotaState.reservedCalls - RESERVE_PER_BATCH) + 1 + retried.retryCalls;
          saveQuotaState();
          const healed = mergeRetriedResultsIntoCache(cache, slice, retried);
          saveCache();
          console.log(`[translate] retry-failed healed ${healed}/${retryBatch.length} entries.`);
        } catch (error) {
          saveCache();
          if (error instanceof QuotaExhaustedError) {
            quotaState.exhausted = true;
            saveQuotaState();
            console.error(`[translate] quota reached during --retry-failed; progress preserved. ${error.message}`);
            process.exitCode = 2;
            return;
          }
          quotaState.reservedCalls = Math.max(0, quotaState.reservedCalls - RESERVE_PER_BATCH) + 1;
          saveQuotaState();
          throw error;
        }
      }
    }
  } else {
    for (let i = 0; i < batches.length; i++) {
      const key = cacheKeys[i];
      if (cache[key]) continue;
      if (quotaState.reservedCalls + RESERVE_PER_BATCH > DAILY_CALL_BUDGET) {
        saveQuotaState();
        console.log(
          `[translate] daily safe-call budget reached (${quotaState.reservedCalls}/${DAILY_CALL_BUDGET}); resume after the Pacific quota day resets.`
        );
        break;
      }
      quotaState.reservedCalls += RESERVE_PER_BATCH;
      saveQuotaState();
      const batch = batches[i].map((entry) => ({ ...entry, posTag: entry.posTags?.[0] ?? "" }));
      console.log(`[translate] ${poolKey} batch ${i + 1}/${batches.length} (${batch.length} entries)`);
      try {
        const result = await processBatchV3({
          apiKey,
          model,
          thinkingConfig,
          batch,
          batchIndex: i,
          totalBatches: batches.length,
          tag: `${poolKey}-${thinkingSlug}`,
        });
        quotaState.reservedCalls = Math.max(0, quotaState.reservedCalls - RESERVE_PER_BATCH) + 1 + result.retryCalls;
        saveQuotaState();
        cache[key] = result;
        saveCache();
        console.log(
          `[translate] saved batch ${i + 1}; retries=${result.retryCalls}, failed=${Object.keys(result.failedById).length}`
        );
        if (i + 1 < batches.length) await new Promise((resolve) => setTimeout(resolve, INTER_BATCH_DELAY_MS));
      } catch (error) {
        saveCache();
        if (error instanceof QuotaExhaustedError) {
          quotaState.exhausted = true;
          saveQuotaState();
          console.error(
            `[translate] quota reached at batch ${i + 1}; cached completed batches are resumable. ${error.message}`
          );
          process.exitCode = 2;
          return;
        }
        quotaState.reservedCalls = Math.max(0, quotaState.reservedCalls - RESERVE_PER_BATCH) + 1;
        saveQuotaState();
        throw error;
      }
    }
  }

  if (!cacheKeys.every((key) => cache[key])) {
    const doneCount = cacheKeys.filter((key) => cache[key]).length;
    console.log(
      `[translate] ${poolKey} paused with ${doneCount}/${batches.length} cached batches; rerun after the daily quota resets.`
    );
    return;
  }

  const translatedById = new Map();
  for (const key of cacheKeys) {
    const result = cache[key];
    if (!result) throw new Error("Internal error: a batch is missing from the cache");
    for (const [id, row] of Object.entries(result.acceptedById ?? {})) {
      translatedById.set(id, row);
    }
  }

  const allFailures = collectFailuresFromCache(cache, cacheKeys);
  if (allFailures.length > 0) {
    fs.mkdirSync(outputDir, { recursive: true });
    fs.writeFileSync(
      failurePath,
      JSON.stringify({ model, count: allFailures.length, entries: allFailures }, null, 2) + "\n",
      "utf8"
    );
    console.warn(
      `[translate] ${allFailures.length} failed entry(ies) exported to ${failurePath}; run with --retry-failed to retry without discarding cached batches.`
    );
  } else if (fs.existsSync(failurePath)) {
    fs.rmSync(failurePath, { force: true });
  }

  const translatedPack = {
    format: "kotoba-dictionary-pack",
    version: 1,
    pack: {
      ...sourcePack.pack,
      packId: `kotoba-jmdict-${poolKey}-th-v16`,
      name: `Kotoba JMdict ${poolKey} Thai (v16)`,
      note: "Machine-translated Thai glosses from JMdict; reviewStatus is pending human review.",
      reviewStatus: "pending",
    },
    metaSummary: { plannedEntryCount: translatedById.size, importOptionIsBuiltIn: false },
    entries: entries
      .filter((entry) => translatedById.has(entry.id))
      .map((entry) => {
        const translated = translatedById.get(entry.id);
        return {
          term: entry.term,
          reading: entry.reading,
          partOfSpeech: entry.partOfSpeech,
          posTags: entry.posTags,
          meanings: translated.meanings,
          englishGloss: entry.englishGloss,
          frequencyRank: entry.frequencyRank,
          reviewStatus: "ai-unreviewed",
        };
      }),
  };

  const checked = dictionaryCore.parseDictionaryPackFile(translatedPack);
  if (
    !checked?.ok ||
    checked.entries.length !== translatedById.size ||
    checked.skippedCount > 0 ||
    checked.duplicateCount > 0
  ) {
    throw new Error(`Generated pack failed schema validation: ${JSON.stringify(checked?.errors ?? checked)}`);
  }

  fs.mkdirSync(outputDir, { recursive: true });
  fs.writeFileSync(outputPath, JSON.stringify(translatedPack) + "\n", "utf8");
  console.log(`[translate] complete: ${checked.entries.length} entries -> ${outputPath}`);
}

const isDirectRun =
  typeof process !== "undefined" &&
  process.argv[1] &&
  path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url));

if (isDirectRun) {
  main().catch((error) => {
    console.error(`[translate] ERROR: ${error.message}`);
    process.exitCode = 1;
  });
}
