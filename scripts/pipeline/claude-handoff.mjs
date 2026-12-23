/**
 * Kotoba JMdict Pipeline — Claude Chat Handoff Helper (Export & Validated Import)
 *
 * Exports untranslated / failed entries from a prepared pool (default: core-1) into
 * clean, compact 100-entry JSON chunks + a ready-to-paste pilot-v3 prompt for Claude Chat.
 *
 * After Claude translates any number of chunks and the JSON replies are saved into
 * `data-out/claude-handoff/from-claude/`, run `import` to:
 *   1. Extract JSON arrays (tolerating markdown ```json fences)
 *   2. Map sequential chunk IDs ("001".."100") back to exact JMdict entry IDs
 *   3. Validate EVERY entry with strict `validateSingleEntryV3()` from `pilot-v3.mjs`
 *   4. Merge completed 50-entry batches safely into the existing `translate-core.mjs` cache
 *      (preserving all existing Gemini-translated batches 100% intact)
 *   5. Export any rejected entries to `data-out/claude-handoff/to-claude/retry-rejected.json`
 *   6. When 100% of entries are accepted with 0 failures, validate with `parseDictionaryPackFile()`
 *      and assemble `data-out/translated/kotoba-jmdict-<pool>-th-v16.json`.
 *
 * Usage:
 *   node scripts/pipeline/claude-handoff.mjs export --pool=core-1
 *   node scripts/pipeline/claude-handoff.mjs import --pool=core-1
 */

import fs from "node:fs";
import path from "node:path";
import { DATA_CACHE_DIR, DATA_OUT_DIR, loadRepoTsModule } from "./shared.mjs";
import { validateSingleEntryV3 } from "./pilot-v3.mjs";
import { collectFailuresFromCache } from "./translate-core.mjs";

const BATCH_SIZE = 50;
const DEFAULT_CHUNK_SIZE = 100; // 2 exact 50-entry batches per file
const PROMPT_VERSION = "pilot-v3";
const DEFAULT_MODEL = "gemini-3.8-flash";
const DEFAULT_THINKING_SLUG = "budget0";

const CLAUDE_PROMPT_TEXT = `คุณคือนักทำพจนานุกรมญี่ปุ่น-ไทยมืออาชีพสำหรับแอป Kotoba (พจนานุกรมออฟไลน์สำหรับผู้เรียนชาวไทย)

ฉันจะแนบไฟล์ JSON รายการคำศัพท์ญี่ปุ่น (แต่ละรายการมี id, term, reading, pos, englishGlosses)
หน้าที่ของคุณคือแปลทุกคำเป็นภาษาไทยที่เป็นธรรมชาติและตอบกลับเป็น **JSON Array เท่านั้น** (ห้ามพิมพ์คำอธิบายอื่นปน หรือใส่ในโค้ดบล็อก \`\`\`json ได้)

รูปแบบแต่ละออบเจ็กต์ใน JSON Array:
{
  "id": "001",
  "meanings": ["ความหมายที่ 1", "ความหมายที่ 2"]
}
(ใส่ "lowConfidence": true เพิ่มได้เฉพาะคำที่ไม่มั่นใจจริง ๆ เท่านั้น)

กฎเหล็กที่ห้ามผิดแม้แต่ข้อเดียว (ระบบจะปฏิเสธคำที่ผิดกฎอัตโนมัติ):
1. คงค่า "id" ให้ตรงกับอินพุตทุกตัว ครบทุกข้อ ห้ามขาด ห้ามเกิน ห้ามข้าม
2. "meanings" ต้องมี 1 ถึง 3 ความหมายภาษาไทยที่กระชับ เป็นธรรมชาติ เรียงความหมายที่ใช้บ่อยที่สุดขึ้นก่อน (ความยาวแต่ละความหมายสั้นกระชับ 2–30 ตัวอักษร, ไม่เกิน 100 ตัวอักษร, ห้ามซ้ำกันในคำเดียวกัน)
3. อักขระที่อนุญาตใน "meanings" มีเฉพาะ: ภาษาไทย (ก-ฮ สระ วรรณยุกต์), ตัวเลขอารบิก (0-9), ช่องว่าง, และเครื่องหมายเหล่านี้เท่านั้น: ( ) , . / · … ! ? - และทุกความหมายต้องมีอักษรไทยอย่างน้อย 1 ตัว (ห้ามใส่แค่ตัวเลขล้วน เช่น "14" ให้เขียนว่า "จำนวน 14" หรือ "เลข 14")
4. ห้ามมีเด็ดขาด: ตัวอักษรภาษาอังกฤษ (A-Z, a-z), อักษรญี่ปุ่น (คันจิ/ฮิรางานะ/คาตาคานะ), เกาหลี, รัสเซีย, เครื่องหมายคำพูด (" '), โคลอน (:), เซมิโคลอน (;), วงเล็บเหลี่ยม ([ ]) — คำทับศัพท์ให้เขียนเป็นภาษาไทย เช่น "กิโลเมตร" ไม่ใช่ "km", "ดีเอ็นเอ" ไม่ใช่ "DNA"
5. หนึ่งความหมายต่อหนึ่งช่องใน array: ห้ามใส่เลขนำหน้าเช่น "1. " หรือ "2) " และห้ามเชื่อมหลายความหมายในช่องเดียวกันด้วย "; " หรือ " / "
6. ใส่ระดับภาษาในวงเล็บเฉพาะเมื่อจำเป็นจริง ๆ เท่านั้น เช่น "(ภาษาพูด)", "(สุภาพ)", "(รูปถ่อมตัว)"
7. แปลให้ตรงกับ term, reading และ pos ที่ให้มา (อย่าสลับกับคำพ้องเสียงตัวอื่น)

กรุณาแปลไฟล์ที่แนบมาให้ครบทุกข้อและส่งคืนเป็น JSON Array ของไฟล์นี้เท่านั้น:
`;

function safeSlug(value) {
  return String(value).replace(/[^a-zA-Z0-9._-]+/g, "_");
}

function getPoolContext(poolKey) {
  const allowedPools = new Set(["core-1", "core-2", "core-3"]);
  if (!allowedPools.has(poolKey)) throw new Error("--pool must be core-1, core-2, or core-3");

  const sourcePath = path.join(DATA_OUT_DIR, `pool-${poolKey}-v16.json`);
  const cachePath = path.join(
    DATA_CACHE_DIR,
    `translate-${poolKey}-${safeSlug(DEFAULT_MODEL)}-${DEFAULT_THINKING_SLUG}-${PROMPT_VERSION}.json`
  );
  const handoffRoot = path.join(DATA_OUT_DIR, "claude-handoff", poolKey);
  const toClaudeDir = path.join(handoffRoot, "to-claude");
  const fromClaudeDir = path.join(handoffRoot, "from-claude");
  const manifestPath = path.join(handoffRoot, "manifest.json");
  const promptPath = path.join(handoffRoot, "PROMPT-FOR-CLAUDE.txt");
  const outputDir = path.join(DATA_OUT_DIR, "translated");
  const outputPath = path.join(outputDir, `kotoba-jmdict-${poolKey}-th-v16.json`);
  const failurePath = path.join(outputDir, `${poolKey}-failed-v16.json`);

  if (!fs.existsSync(sourcePath)) throw new Error(`Missing prepared pool: ${sourcePath}`);
  const sourcePack = JSON.parse(fs.readFileSync(sourcePath, "utf8"));
  const entries = sourcePack.entries;
  const batches = [];
  for (let i = 0; i < entries.length; i += BATCH_SIZE) {
    batches.push(entries.slice(i, i + BATCH_SIZE));
  }
  const cacheKeys = batches.map(
    (batch, index) =>
      `${DEFAULT_MODEL}::${PROMPT_VERSION}::${DEFAULT_THINKING_SLUG}::${poolKey}::${index}::${batch[0].id}..${batch.at(-1).id}`
  );
  const cache = fs.existsSync(cachePath) ? JSON.parse(fs.readFileSync(cachePath, "utf8")) : {};

  return {
    poolKey,
    sourcePack,
    entries,
    batches,
    cacheKeys,
    cache,
    cachePath,
    handoffRoot,
    toClaudeDir,
    fromClaudeDir,
    manifestPath,
    promptPath,
    outputDir,
    outputPath,
    failurePath,
  };
}

function formatChunkItem(seqIndex, entry) {
  const shortId = String(seqIndex + 1).padStart(3, "0");
  const posTag = entry.posTags?.[0] ?? "";
  const posLabel = entry.partOfSpeech ? `${posTag} (${entry.partOfSpeech})` : posTag;
  return {
    shortId,
    payload: {
      id: shortId,
      term: entry.term,
      reading: entry.reading,
      pos: posLabel.trim(),
      englishGlosses: entry.englishGloss ?? [],
    },
  };
}

function extractJsonArray(rawText) {
  const trimmed = String(rawText ?? "").trim();
  if (!trimmed) throw new Error("Empty file");

  // Strip markdown code fence if present
  const fenceMatch = trimmed.match(/```(?:json)?\s*([\s\S]*?)```/i);
  const candidate = fenceMatch ? fenceMatch[1].trim() : trimmed;

  try {
    const parsed = JSON.parse(candidate);
    if (Array.isArray(parsed)) return parsed;
  } catch {
    // Fall through to bracket scan
  }

  const start = candidate.indexOf("[");
  const end = candidate.lastIndexOf("]");
  if (start === -1 || end === -1 || end <= start) {
    throw new Error("Could not locate a JSON array `[...]` in file");
  }
  const parsed = JSON.parse(candidate.slice(start, end + 1));
  if (!Array.isArray(parsed)) {
    throw new Error("Parsed JSON payload is not an array");
  }
  return parsed;
}

function runExport(poolKey, chunkSize) {
  const ctx = getPoolContext(poolKey);
  const entryById = new Map(ctx.entries.map((e) => [e.id, e]));

  // 1. Collect all uncached batches in order (keeps 100-entry chunks aligned with 2x50 batches)
  const pendingItems = [];
  for (let b = 0; b < ctx.batches.length; b++) {
    const key = ctx.cacheKeys[b];
    if (ctx.cache[key]) continue;
    for (const entry of ctx.batches[b]) {
      pendingItems.push({ entry, batchIndex: b, cacheKey: key });
    }
  }

  // 2. Append any pending failures from already-cached batches (e.g. batch 12) at the end
  const cachedFailures = collectFailuresFromCache(ctx.cache, ctx.cacheKeys);
  const cacheKeyToBatchIndex = new Map(ctx.cacheKeys.map((k, idx) => [k, idx]));
  for (const failure of cachedFailures) {
    const entry = entryById.get(failure.id);
    if (!entry) continue;
    pendingItems.push({
      entry,
      batchIndex: cacheKeyToBatchIndex.get(failure.cacheKey) ?? -1,
      cacheKey: failure.cacheKey,
    });
  }

  fs.mkdirSync(ctx.toClaudeDir, { recursive: true });
  fs.mkdirSync(ctx.fromClaudeDir, { recursive: true });

  // Clean old chunk-*.json files before writing fresh export
  for (const name of fs.readdirSync(ctx.toClaudeDir)) {
    if (/^chunk-\d+\.json$/.test(name)) {
      fs.rmSync(path.join(ctx.toClaudeDir, name), { force: true });
    }
  }

  const chunksMeta = [];
  for (let offset = 0; offset < pendingItems.length; offset += chunkSize) {
    const slice = pendingItems.slice(offset, offset + chunkSize);
    const chunkNum = Math.floor(offset / chunkSize) + 1;
    const fileName = `chunk-${String(chunkNum).padStart(2, "0")}.json`;
    const idMap = {};
    const rows = [];

    slice.forEach((item, idx) => {
      const { shortId, payload } = formatChunkItem(idx, item.entry);
      idMap[shortId] = {
        entryId: item.entry.id,
        batchIndex: item.batchIndex,
        cacheKey: item.cacheKey,
      };
      rows.push(payload);
    });

    const outFile = path.join(ctx.toClaudeDir, fileName);
    fs.writeFileSync(outFile, JSON.stringify(rows, null, 2) + "\n", "utf8");
    chunksMeta.push({
      fileName,
      count: rows.length,
      batchRange: Array.from(new Set(slice.map((s) => s.batchIndex + 1))).sort((a, b) => a - b),
      idMap,
    });
  }

  const manifest = {
    pool: poolKey,
    generatedAt: new Date().toISOString(),
    chunkSize,
    totalPendingEntries: pendingItems.length,
    cachedFailuresIncluded: cachedFailures.length,
    chunks: chunksMeta,
  };

  fs.writeFileSync(ctx.manifestPath, JSON.stringify(manifest, null, 2) + "\n", "utf8");
  fs.writeFileSync(ctx.promptPath, CLAUDE_PROMPT_TEXT, "utf8");

  console.log(
    `[claude-handoff] exported ${pendingItems.length} pending entries into ${chunksMeta.length} chunk(s) at ${ctx.toClaudeDir}`
  );
  console.log(`[claude-handoff] prompt saved to ${ctx.promptPath}`);
  console.log(`[claude-handoff] drop Claude JSON replies into ${ctx.fromClaudeDir}`);
}

function resolveChunkIdMap(fileName, manifestChunks, chunkMetaByName, retryIdMap) {
  if (/retry/i.test(fileName)) {
    return retryIdMap;
  }

  const chunkMatch = fileName.match(/(chunk-\d+)/i);
  if (chunkMatch) {
    const exact = chunkMetaByName.get(`${chunkMatch[1].toLowerCase()}.json`);
    if (exact) return exact.idMap;
  }

  // Also support common output filenames like out-01.json, reply-01.json, result-1.json, 01.json
  const numMatch =
    fileName.match(/(?:chunk|out|reply|res|result|batch)[-_]?0*(\d+)/i) ??
    fileName.match(/^0*(\d+)\.(?:json|txt)$/i);
  if (numMatch) {
    const chunkNum = Number(numMatch[1]);
    if (Number.isInteger(chunkNum) && chunkNum >= 1) {
      const paddedName = `chunk-${String(chunkNum).padStart(2, "0")}.json`;
      const byPadded = chunkMetaByName.get(paddedName);
      if (byPadded) return byPadded.idMap;
      const byExactNum = chunkMetaByName.get(`chunk-${chunkNum}.json`);
      if (byExactNum) return byExactNum.idMap;
      const byIndex = manifestChunks[chunkNum - 1];
      if (byIndex) return byIndex.idMap;
    }
  }

  return null;
}

function runImport(poolKey) {
  const ctx = getPoolContext(poolKey);
  if (!fs.existsSync(ctx.manifestPath)) {
    throw new Error(`Missing manifest: ${ctx.manifestPath}. Run export first.`);
  }
  const manifest = JSON.parse(fs.readFileSync(ctx.manifestPath, "utf8"));
  const chunkMetaByName = new Map(manifest.chunks.map((c) => [c.fileName, c]));
  const entryById = new Map(ctx.entries.map((e) => [e.id, e]));
  const entryMetaById = new Map();
  ctx.batches.forEach((batch, bIdx) => {
    const cacheKey = ctx.cacheKeys[bIdx];
    for (const entry of batch) {
      entryMetaById.set(entry.id, { entry, batchIndex: bIdx, cacheKey });
    }
  });

  if (!fs.existsSync(ctx.fromClaudeDir)) {
    throw new Error(`Missing folder: ${ctx.fromClaudeDir}`);
  }

  const files = fs
    .readdirSync(ctx.fromClaudeDir)
    .filter((f) => /\.(json|txt)$/i.test(f))
    .sort();

  if (files.length === 0) {
    console.log(`[claude-handoff] no reply files found in ${ctx.fromClaudeDir}`);
    return;
  }

  // Staging accepted entries per batch cacheKey before writing completed batches
  const stagedByCacheKey = new Map();
  const rejected = [];
  let totalAccepted = 0;
  let totalFilesRead = 0;

  // Also load retry-rejected map if present
  const retryMapPath = path.join(ctx.handoffRoot, "retry-map.json");
  const retryIdMap = fs.existsSync(retryMapPath)
    ? JSON.parse(fs.readFileSync(retryMapPath, "utf8"))
    : {};

  for (const fileName of files) {
    const fullPath = path.join(ctx.fromClaudeDir, fileName);
    const rawText = fs.readFileSync(fullPath, "utf8");
    let rows;
    try {
      rows = extractJsonArray(rawText);
    } catch (err) {
      console.error(`[claude-handoff] SKIP ${fileName}: ${err.message}`);
      continue;
    }
    totalFilesRead += 1;

    // Resolve chunk idMap by matching chunk-XX / out-XX / retry-rejected in filename, or direct entry IDs
    const idMap = resolveChunkIdMap(fileName, manifest.chunks, chunkMetaByName, retryIdMap);

    for (const row of rows) {
      const rawId = typeof row?.id === "string" ? row.id.trim() : String(row?.id ?? "").trim();
      let resolved = null;
      if (entryMetaById.has(rawId)) {
        resolved = entryMetaById.get(rawId);
      } else if (idMap && idMap[rawId]) {
        const mapped = idMap[rawId];
        resolved = entryMetaById.get(mapped.entryId) ?? null;
      }

      if (!resolved) {
        rejected.push({ fileName, rawId, reasons: ["UNKNOWN_ID"], raw: row });
        continue;
      }

      const check = validateSingleEntryV3(row, resolved.entry);
      if (!check.ok) {
        rejected.push({
          fileName,
          rawId,
          entryId: resolved.entry.id,
          term: resolved.entry.term,
          reading: resolved.entry.reading,
          reasons: check.reasons,
          raw: row,
        });
        continue;
      }

      const acceptedRow = {
        id: resolved.entry.id,
        meanings: check.meanings,
        ...(check.lowConfidence ? { lowConfidence: true } : {}),
      };
      if (!stagedByCacheKey.has(resolved.cacheKey)) {
        stagedByCacheKey.set(resolved.cacheKey, new Map());
      }
      stagedByCacheKey.get(resolved.cacheKey).set(resolved.entry.id, acceptedRow);
      totalAccepted += 1;
    }
  }

  // Merge staged entries into cache:
  // - If cacheKey ALREADY exists (e.g. healing batch 12 failures), merge accepted entries & delete healed failures.
  // - If cacheKey does NOT exist yet, only save as a cached batch once ALL 50 entries in that batch are accepted
  //   (or preserve partial work in a side staging file so translate-core.mjs never sees a half-empty batch!).
  const partialStagingPath = path.join(ctx.handoffRoot, "partial-staging.json");
  const prevPartial = fs.existsSync(partialStagingPath)
    ? JSON.parse(fs.readFileSync(partialStagingPath, "utf8"))
    : {};

  let healedFailures = 0;
  let completedNewBatches = 0;

  for (let b = 0; b < ctx.batches.length; b++) {
    const key = ctx.cacheKeys[b];
    const staged = stagedByCacheKey.get(key);
    const prevMap = prevPartial[key] ?? {};
    const mergedMap = { ...prevMap };
    if (staged) {
      for (const [id, row] of staged.entries()) {
        mergedMap[id] = row;
      }
    }

    if (ctx.cache[key]) {
      // Heal existing cached batch failures
      if (staged) {
        ctx.cache[key].acceptedById = ctx.cache[key].acceptedById ?? {};
        for (const [id, row] of staged.entries()) {
          if (ctx.cache[key].failedById?.[id]) {
            delete ctx.cache[key].failedById[id];
            healedFailures += 1;
          }
          ctx.cache[key].acceptedById[id] = row;
        }
      }
      delete prevPartial[key];
      continue;
    }

    const batchEntries = ctx.batches[b];
    const acceptedCount = batchEntries.filter((e) => mergedMap[e.id]).length;
    if (acceptedCount === batchEntries.length) {
      ctx.cache[key] = {
        acceptedById: mergedMap,
        failedById: {},
        retryCalls: 0,
        source: "claude-manual",
        importedAt: new Date().toISOString(),
      };
      delete prevPartial[key];
      completedNewBatches += 1;
    } else if (acceptedCount > 0) {
      prevPartial[key] = mergedMap;
    }
  }

  fs.mkdirSync(DATA_CACHE_DIR, { recursive: true });
  fs.writeFileSync(ctx.cachePath, JSON.stringify(ctx.cache, null, 2) + "\n", "utf8");
  fs.writeFileSync(partialStagingPath, JSON.stringify(prevPartial, null, 2) + "\n", "utf8");

  // Filter out rejections whose entryId has already been accepted (e.g. healed by a retry file)
  const acceptedEntryIds = new Set();
  for (const key of ctx.cacheKeys) {
    const acceptedMap = ctx.cache[key]?.acceptedById ?? prevPartial[key];
    if (!acceptedMap) continue;
    for (const id of Object.keys(acceptedMap)) acceptedEntryIds.add(id);
  }
  const unresolvedRejected = rejected.filter((item) => !item.entryId || !acceptedEntryIds.has(item.entryId));

  // Write retry-rejected.json if any entries still fail validation
  const retryOutPath = path.join(ctx.toClaudeDir, "retry-rejected.json");
  if (unresolvedRejected.length > 0) {
    const retryRows = [];
    const newRetryMap = {};
    const seenRetryIds = new Set();
    for (const item of unresolvedRejected) {
      if (!item.entryId || seenRetryIds.has(item.entryId)) continue;
      const entry = entryById.get(item.entryId);
      if (!entry) continue;
      seenRetryIds.add(item.entryId);
      const { shortId, payload } = formatChunkItem(retryRows.length, entry);
      newRetryMap[shortId] = { entryId: entry.id };
      retryRows.push({ ...payload, previousRejectionReasons: item.reasons });
    }
    fs.writeFileSync(retryOutPath, JSON.stringify(retryRows, null, 2) + "\n", "utf8");
    fs.writeFileSync(retryMapPath, JSON.stringify(newRetryMap, null, 2) + "\n", "utf8");
  } else if (fs.existsSync(retryOutPath)) {
    fs.rmSync(retryOutPath, { force: true });
  }

  const cachedBatchCount = ctx.cacheKeys.filter((k) => ctx.cache[k]).length;
  const remainingFailures = collectFailuresFromCache(ctx.cache, ctx.cacheKeys);
  const partialEntryCount = Object.values(prevPartial).reduce(
    (sum, obj) => sum + Object.keys(obj).length,
    0
  );

  console.log(
    `[claude-handoff] read=${totalFilesRead} file(s), validRows=${totalAccepted}, rejectedRows=${unresolvedRejected.length}, completedNewBatches=${completedNewBatches}, healedFailures=${healedFailures}`
  );
  console.log(
    `[claude-handoff] pool=${poolKey} cachedBatches=${cachedBatchCount}/${ctx.batches.length} partialEntries=${partialEntryCount} pendingFailures=${remainingFailures.length}`
  );
  if (unresolvedRejected.length > 0) {
    console.warn(`[claude-handoff] rejected details (first 10):`);
    for (const r of unresolvedRejected.slice(0, 10)) {
      console.warn(`  - ${r.fileName} id=${r.rawId} (${r.term ?? "?"}): ${r.reasons.join(", ")}`);
    }
    console.warn(`[claude-handoff] retry chunk saved to ${retryOutPath}`);
  }

  // Assemble & validate final pack if 100% complete with 0 failures!
  if (cachedBatchCount === ctx.batches.length && remainingFailures.length === 0) {
    const translatedById = new Map();
    for (const key of ctx.cacheKeys) {
      for (const [id, row] of Object.entries(ctx.cache[key].acceptedById ?? {})) {
        translatedById.set(id, row);
      }
    }

    const translatedPack = {
      format: "kotoba-dictionary-pack",
      version: 1,
      pack: {
        ...ctx.sourcePack.pack,
        packId: `kotoba-jmdict-${poolKey}-th-v16`,
        name: `Kotoba JMdict ${poolKey} Thai (v16)`,
        attribution:
          "Derived from JMdict (EDRDG, CC BY-SA 4.0), modified: Thai glosses machine-generated with Google Gemini and Anthropic Claude and not human-reviewed",
        note: "Machine-translated Thai glosses from JMdict; reviewStatus is pending human review.",
        reviewStatus: "pending",
      },
      metaSummary: { plannedEntryCount: translatedById.size, importOptionIsBuiltIn: false },
      entries: ctx.entries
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

    const dictionaryCore = loadRepoTsModule("lib/dictionary-core.ts");
    const checked = dictionaryCore.parseDictionaryPackFile(translatedPack);
    if (
      !checked?.ok ||
      checked.entries.length !== ctx.entries.length ||
      checked.skippedCount > 0 ||
      checked.duplicateCount > 0
    ) {
      throw new Error(
        `Generated pack failed schema validation: ${JSON.stringify(checked?.errors ?? checked)}`
      );
    }

    fs.mkdirSync(ctx.outputDir, { recursive: true });
    fs.writeFileSync(ctx.outputPath, JSON.stringify(translatedPack) + "\n", "utf8");
    if (fs.existsSync(ctx.failurePath)) fs.rmSync(ctx.failurePath, { force: true });
    console.log(
      `[claude-handoff] COMPLETE! Validated ${checked.entries.length} entries -> ${ctx.outputPath}`
    );
  }
}

const command = process.argv[2];
const poolKey = process.argv.find((a) => a.startsWith("--pool="))?.slice(7) ?? "core-1";
const chunkSizeArg = process.argv.find((a) => a.startsWith("--chunk="))?.slice(8);
const chunkSize = chunkSizeArg ? Number(chunkSizeArg) : DEFAULT_CHUNK_SIZE;

if (command === "export") {
  if (!Number.isInteger(chunkSize) || chunkSize < 1) {
    throw new Error("--chunk must be a positive integer");
  }
  runExport(poolKey, chunkSize);
} else if (command === "import") {
  runImport(poolKey);
} else {
  console.error("Usage: node scripts/pipeline/claude-handoff.mjs <export|import> [--pool=core-1] [--chunk=100]");
  process.exitCode = 1;
}
