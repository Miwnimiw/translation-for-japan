/**
 * Resume-safe Phase 2 translator for a prepared pool (core-1 by default).
 * Uses the pilot-v3 prompt/validator, opaque batch IDs, and per-batch cache.
 */
import fs from "node:fs";
import path from "node:path";
import { DATA_CACHE_DIR, DATA_OUT_DIR, ROOT_DIR, loadRepoTsModule, parseEnvFile } from "./shared.mjs";
import { processBatchV3, QuotaExhaustedError } from "./pilot-v3.mjs";

const BATCH_SIZE = 50;
const PROMPT_VERSION = "pilot-v3";
const poolKey = process.argv.find((arg) => arg.startsWith("--pool="))?.slice(7) ?? "core-1";
const modelArg = process.argv.find((arg) => arg.startsWith("--model="))?.slice(8);
const isDryRun = process.argv.includes("--dry-run");
const allowedPools = new Set(["core-1", "core-2", "core-3"]);
if (!allowedPools.has(poolKey)) throw new Error("--pool must be core-1, core-2, or core-3");

const safeSlug = (value) => String(value).replace(/[^a-zA-Z0-9._-]+/g, "_");
const envFile = parseEnvFile(path.join(ROOT_DIR, ".env.local"));
const envValue = (key) => String(process.env[key] ?? envFile[key] ?? "").trim();
const apiKey = envValue("PIPELINE_GEMINI_API_KEY") || envValue("GEMINI_API_KEY");
const model = modelArg || envValue("PIPELINE_GEMINI_MODEL_B") || envValue("GEMINI_MODEL") || "gemini-3.8-flash";
const budgetArg = process.argv.find((arg) => arg.startsWith("--thinking-budget="))?.slice(18);
const thinkingBudget = budgetArg === undefined ? (model === "gemini-3.8-flash" ? 0 : null) : budgetArg.toLowerCase() === "none" ? null : Number(budgetArg);
if (thinkingBudget !== null && (!Number.isInteger(thinkingBudget) || thinkingBudget < 0)) throw new Error("--thinking-budget must be a non-negative integer or none");
const thinkingConfig = thinkingBudget === null ? undefined : { thinkingBudget };
const thinkingSlug = thinkingBudget === null ? "no-thinking" : `budget${thinkingBudget}`;
const dailyBudgetArg = process.argv.find((arg) => arg.startsWith("--daily-budget="))?.slice(15);
const DAILY_CALL_BUDGET = dailyBudgetArg === undefined ? 18 : Number(dailyBudgetArg);
if (!Number.isInteger(DAILY_CALL_BUDGET) || DAILY_CALL_BUDGET < 1) throw new Error("--daily-budget must be a positive integer");
const sourcePath = path.join(DATA_OUT_DIR, `pool-${poolKey}-v16.json`);
const cachePath = path.join(DATA_CACHE_DIR, `translate-${poolKey}-${safeSlug(model)}-${thinkingSlug}-${PROMPT_VERSION}.json`);
const outputDir = path.join(DATA_OUT_DIR, "translated");
const outputPath = path.join(outputDir, `kotoba-jmdict-${poolKey}-th-v16.json`);
const quotaStatePath = path.join(DATA_CACHE_DIR, `translate-${safeSlug(model)}-quota.json`);
const pacificDay = new Intl.DateTimeFormat("en-CA", { timeZone: "America/Los_Angeles", year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date());
const quotaState = fs.existsSync(quotaStatePath) ? JSON.parse(fs.readFileSync(quotaStatePath, "utf8")) : {};
if (quotaState.day !== pacificDay) { quotaState.day = pacificDay; quotaState.reservedCalls = 0; quotaState.exhausted = false; }
const RESERVE_PER_BATCH = 3;
const cache = fs.existsSync(cachePath) ? JSON.parse(fs.readFileSync(cachePath, "utf8")) : {};
const dictionaryCore = loadRepoTsModule("lib/dictionary-core.ts");

function saveQuotaState() { fs.mkdirSync(DATA_CACHE_DIR, { recursive: true }); fs.writeFileSync(quotaStatePath, JSON.stringify(quotaState, null, 2) + "\n", "utf8"); }

function saveCache() {
  fs.mkdirSync(DATA_CACHE_DIR, { recursive: true });
  fs.writeFileSync(cachePath, JSON.stringify(cache, null, 2) + "\n", "utf8");
}

async function main() {
  if (!fs.existsSync(sourcePath)) throw new Error(`Missing prepared pool: ${sourcePath}`);
  const sourcePack = JSON.parse(fs.readFileSync(sourcePath, "utf8"));
  const entries = sourcePack.entries;
  if (!Array.isArray(entries) || entries.length === 0) throw new Error("Prepared pool has no entries");
  const batches = [];
  for (let i = 0; i < entries.length; i += BATCH_SIZE) batches.push(entries.slice(i, i + BATCH_SIZE));
  const cacheKeys = batches.map((batch, index) => `${model}::${PROMPT_VERSION}::budget0::${poolKey}::${index}::${batch[0].id}..${batch.at(-1).id}`);
  const cachedCount = cacheKeys.filter((key) => cache[key]).length;
  console.log(`[translate] pool=${poolKey} entries=${entries.length} batches=${batches.length} model=${model} thinkingBudget=${thinkingBudget ?? "omitted"} cached=${cachedCount}`);
  if (isDryRun) return;
  if (quotaState.exhausted) { console.log("[translate] Gemini quota was exhausted for this Pacific day; resume after the reset."); return; }
  if (!apiKey) throw new Error("Missing PIPELINE_GEMINI_API_KEY or GEMINI_API_KEY in environment/.env.local");

  for (let i = 0; i < batches.length; i++) {
    const key = cacheKeys[i];
    if (cache[key]) continue;
    if (quotaState.reservedCalls + RESERVE_PER_BATCH > DAILY_CALL_BUDGET) {
      saveQuotaState();
      console.log(`[translate] daily safe-call budget reached (${quotaState.reservedCalls}/${DAILY_CALL_BUDGET}); resume after the Pacific quota day resets.`);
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
        tag: `${poolKey}-budget0`,
      });
      quotaState.reservedCalls = Math.max(0, quotaState.reservedCalls - RESERVE_PER_BATCH) + 1 + result.retryCalls;
      saveQuotaState();
      cache[key] = result;
      saveCache();
      console.log(`[translate] saved batch ${i + 1}; retries=${result.retryCalls}, failed=${Object.keys(result.failedById).length}`);
      if (i + 1 < batches.length) await new Promise((resolve) => setTimeout(resolve, 1100));
    } catch (error) {
      saveCache();
      if (error instanceof QuotaExhaustedError) {
        quotaState.exhausted = true;
        saveQuotaState();
        console.error(`[translate] quota reached at batch ${i + 1}; cached completed batches are resumable. ${error.message}`);
        process.exitCode = 2;
        return;
      }
      quotaState.reservedCalls = Math.max(0, quotaState.reservedCalls - RESERVE_PER_BATCH) + 1;
      saveQuotaState();
      throw error;
    }
  }

  if (!cacheKeys.every((key) => cache[key])) {
    console.log(`[translate] ${poolKey} paused with ${Object.keys(cache).filter((key) => key.includes(`::${poolKey}::`)).length}/${batches.length} cached batches; rerun after the daily quota resets.`);
    return;
  }
  const translatedById = new Map();
  for (const key of cacheKeys) {
    const result = cache[key];
    if (!result) throw new Error("Internal error: a batch is missing from the cache");
    for (const [id, row] of Object.entries(result.acceptedById ?? {})) translatedById.set(id, row);
    if (Object.keys(result.failedById ?? {}).length > 0) {
      const failures = Object.values(result.failedById);
      const failurePath = path.join(outputDir, `${poolKey}-failed-v16.json`);
      fs.mkdirSync(outputDir, { recursive: true });
      fs.writeFileSync(failurePath, JSON.stringify({ model, count: failures.length, entries: failures }, null, 2) + "\n", "utf8");
      console.warn(`[translate] ${failures.length} entries remain in the failure side file; successful entries will still be packed.`);
    }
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
    entries: entries.filter((entry) => translatedById.has(entry.id)).map((entry) => {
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
  if (!checked?.ok || checked.entries.length !== translatedById.size || checked.skippedCount > 0 || checked.duplicateCount > 0) {
    throw new Error(`Generated pack failed schema validation: ${JSON.stringify(checked?.errors ?? checked)}`);
  }
  fs.mkdirSync(outputDir, { recursive: true });
  fs.writeFileSync(outputPath, JSON.stringify(translatedPack) + "\n", "utf8");
  console.log(`[translate] complete: ${checked.entries.length} entries -> ${outputPath}`);
}

main().catch((error) => {
  console.error(`[translate] ERROR: ${error.message}`);
  process.exitCode = 1;
});
