/**
 * Kotoba JMdict Pipeline — v17 Extension Pack Handoff (Export / Import / Assemble / Review Sample)
 *
 * Manages translation chunks for `ext1`, `ext2`, `ext3`, `ext4` (each 50,000 entries):
 *   - `export --pack=ext1`
 *       Exports all untranslated unique concepts into `data-out/v17/handoff/<pack>/to-claude/chunk-001.json`..
 *       (100 concepts per chunk) + manifest.
 *   - `import --pack=ext1`
 *       Reads `data-out/v17/handoff/<pack>/from-claude/out-*.json`, validates EVERY entry with strict
 *       `validateSingleEntryV3()` from `pilot-v3.mjs`, saves into `data-cache/v17-concepts-<pack>.json`,
 *       and when 100% of concepts are valid, assembles the full 50,000-entry pack:
 *         `data-out/translated/kotoba-jmdict-<pack>-50k-th-v17.json`
 *       validates it with `parseDictionaryPackFile()`, and exports a 200-entry stratified review sample
 *       at `data-out/v17/review-sample-<pack>.json` for Claude/ChatGPT spot-auditing.
 *
 * Usage:
 *   node scripts/pipeline/v17-handoff.mjs export --pack=ext1
 *   node scripts/pipeline/v17-handoff.mjs import --pack=ext1
 */

import fs from "node:fs";
import path from "node:path";
import {
  DATA_CACHE_DIR,
  DATA_OUT_DIR,
  REQUIRED_ENDING_BY_KOTOBA_POS,
  loadRepoTsModule,
} from "./shared.mjs";
import { validateSingleEntryV3 } from "./pilot-v3.mjs";

const ALLOWED_PACKS = new Set(["ext1", "ext2", "ext3", "ext4"]);
const CHUNK_SIZE = 100;
const KANA_ONLY_RE = /^[\u3040-\u30FF\u30FC\u30FB\u3005\u3001-\u3002\s\-・ー〜～]+$/;

function getPackContext(packKey) {
  if (!ALLOWED_PACKS.has(packKey)) {
    throw new Error("--pack must be ext1, ext2, ext3, or ext4");
  }
  const v17Dir = path.join(DATA_OUT_DIR, "v17");
  const poolPath = path.join(v17Dir, `pool-${packKey}-v17.json`);
  if (!fs.existsSync(poolPath)) {
    throw new Error(`Missing prepared v17 pool: ${poolPath}. Run prep-jmdict-v17-200k.mjs first.`);
  }
  const pool = JSON.parse(fs.readFileSync(poolPath, "utf8"));
  const handoffRoot = path.join(v17Dir, "handoff", packKey);
  const toDir = path.join(handoffRoot, "to-claude");
  const fromDir = path.join(handoffRoot, "from-claude");
  const manifestPath = path.join(handoffRoot, "manifest.json");
  const cachePath = path.join(DATA_CACHE_DIR, `v17-concepts-${packKey}.json`);
  const translatedDir = path.join(DATA_OUT_DIR, "translated");
  const outputPath = path.join(translatedDir, `kotoba-jmdict-${packKey}-50k-th-v17.json`);
  const reviewSamplePath = path.join(v17Dir, `review-sample-${packKey}.json`);

  const cache = fs.existsSync(cachePath) ? JSON.parse(fs.readFileSync(cachePath, "utf8")) : {};

  return {
    packKey,
    pool,
    handoffRoot,
    toDir,
    fromDir,
    manifestPath,
    cachePath,
    cache,
    translatedDir,
    outputPath,
    reviewSamplePath,
  };
}

function formatChunkItem(seqIdx, concept) {
  const shortId = String(seqIdx + 1).padStart(3, "0");
  const posLabel = concept.partOfSpeech ? `${concept.posTag} (${concept.partOfSpeech})` : concept.posTag;
  return {
    shortId,
    payload: {
      id: shortId,
      term: concept.term,
      reading: concept.reading,
      pos: posLabel.trim(),
      englishGlosses: concept.englishGloss ?? [],
    },
  };
}

function extractJsonArray(rawText) {
  const trimmed = String(rawText ?? "").trim();
  if (!trimmed) throw new Error("Empty file");
  const fenceMatch = trimmed.match(/```(?:json)?\s*([\s\S]*?)```/i);
  const candidate = fenceMatch ? fenceMatch[1].trim() : trimmed;
  try {
    const parsed = JSON.parse(candidate);
    if (Array.isArray(parsed)) return parsed;
  } catch {
    // fall through
  }
  const start = candidate.indexOf("[");
  const end = candidate.lastIndexOf("]");
  if (start === -1 || end === -1 || end <= start) {
    throw new Error("Could not locate JSON array");
  }
  const parsed = JSON.parse(candidate.slice(start, end + 1));
  if (!Array.isArray(parsed)) throw new Error("Payload is not a JSON array");
  return parsed;
}

function runExport(packKey) {
  const ctx = getPackContext(packKey);
  const pending = ctx.pool.concepts.filter((c) => !ctx.cache[c.conceptId]);

  fs.mkdirSync(ctx.toDir, { recursive: true });
  fs.mkdirSync(ctx.fromDir, { recursive: true });

  for (const name of fs.readdirSync(ctx.toDir)) {
    if (/^chunk-\d+\.json$/.test(name)) {
      fs.rmSync(path.join(ctx.toDir, name), { force: true });
    }
  }

  const chunksMeta = [];
  for (let offset = 0; offset < pending.length; offset += CHUNK_SIZE) {
    const slice = pending.slice(offset, offset + CHUNK_SIZE);
    const chunkNum = Math.floor(offset / CHUNK_SIZE) + 1;
    const fileName = `chunk-${String(chunkNum).padStart(3, "0")}.json`;
    const idMap = {};
    const rows = [];

    slice.forEach((concept, idx) => {
      const { shortId, payload } = formatChunkItem(idx, concept);
      idMap[shortId] = concept.conceptId;
      rows.push(payload);
    });

    fs.writeFileSync(path.join(ctx.toDir, fileName), JSON.stringify(rows) + "\n", "utf8");
    chunksMeta.push({ fileName, count: rows.length, idMap });
  }

  const manifest = {
    packKey,
    generatedAt: new Date().toISOString(),
    chunkSize: CHUNK_SIZE,
    totalConcepts: ctx.pool.concepts.length,
    totalPendingConcepts: pending.length,
    chunks: chunksMeta,
  };
  fs.writeFileSync(ctx.manifestPath, JSON.stringify(manifest) + "\n", "utf8");

  console.log(
    `[v17-handoff] exported ${pending.length}/${ctx.pool.concepts.length} pending concepts for ${packKey} into ${chunksMeta.length} chunk(s) at ${ctx.toDir}`
  );
}

function resolveChunkIdMap(fileName, manifestChunks, chunkByName) {
  const numMatch =
    fileName.match(/(?:chunk|out|reply|res|result)[-_]?0*(\d+)/i) ??
    fileName.match(/^0*(\d+)\.(?:json|txt)$/i);
  if (!numMatch) return null;
  const num = Number(numMatch[1]);
  if (!Number.isInteger(num) || num < 1) return null;
  const c3 = chunkByName.get(`chunk-${String(num).padStart(3, "0")}.json`);
  if (c3) return c3.idMap;
  const c2 = chunkByName.get(`chunk-${String(num).padStart(2, "0")}.json`);
  if (c2) return c2.idMap;
  return manifestChunks[num - 1]?.idMap ?? null;
}

function buildStratifiedReviewSample(entries, sampleSize = 200) {
  const step = Math.max(1, Math.floor(entries.length / sampleSize));
  const out = [];
  for (let i = 0; i < entries.length && out.length < sampleSize; i += step) {
    const e = entries[i];
    out.push({
      rank: e.frequencyRank,
      term: e.term,
      reading: e.reading,
      pos: e.posTags?.[0] ?? "",
      meanings: e.meanings,
      englishGloss: e.englishGloss,
    });
  }
  return out;
}

function runImport(packKey) {
  const ctx = getPackContext(packKey);
  if (!fs.existsSync(ctx.manifestPath)) {
    throw new Error(`Missing manifest: ${ctx.manifestPath}. Run export first.`);
  }
  const manifest = JSON.parse(fs.readFileSync(ctx.manifestPath, "utf8"));
  const chunkByName = new Map(manifest.chunks.map((c) => [c.fileName, c]));
  const conceptById = new Map(ctx.pool.concepts.map((c) => [c.conceptId, c]));

  const files = fs.existsSync(ctx.fromDir)
    ? fs
        .readdirSync(ctx.fromDir)
        .filter((f) => /\.(json|txt)$/i.test(f))
        .sort()
    : [];

  let validRows = 0;
  let newCached = 0;
  const rejected = [];

  for (const fileName of files) {
    const rawText = fs.readFileSync(path.join(ctx.fromDir, fileName), "utf8");
    let rows;
    try {
      rows = extractJsonArray(rawText);
    } catch (err) {
      console.error(`[v17-handoff] SKIP ${fileName}: ${err.message}`);
      continue;
    }

    const idMap = resolveChunkIdMap(fileName, manifest.chunks, chunkByName);
    for (const row of rows) {
      const rawId = typeof row?.id === "string" ? row.id.trim() : String(row?.id ?? "").trim();
      const conceptId = conceptById.has(rawId) ? rawId : idMap?.[rawId];
      const concept = conceptId ? conceptById.get(conceptId) : null;
      if (!concept) {
        rejected.push({ fileName, rawId, reasons: ["UNKNOWN_ID"] });
        continue;
      }

      const check = validateSingleEntryV3(row, concept);
      if (!check.ok) {
        rejected.push({
          fileName,
          rawId,
          conceptId: concept.conceptId,
          term: concept.term,
          reasons: check.reasons,
        });
        continue;
      }

      if (!ctx.cache[concept.conceptId]) newCached += 1;
      ctx.cache[concept.conceptId] = {
        meanings: check.meanings,
        ...(check.lowConfidence ? { lowConfidence: true } : {}),
      };
      validRows += 1;
    }
  }

  fs.mkdirSync(DATA_CACHE_DIR, { recursive: true });
  fs.writeFileSync(ctx.cachePath, JSON.stringify(ctx.cache) + "\n", "utf8");

  const doneConcepts = ctx.pool.concepts.filter((c) => ctx.cache[c.conceptId]).length;
  const totalConcepts = ctx.pool.concepts.length;
  const unresolvedRejected = rejected.filter((r) => !r.conceptId || !ctx.cache[r.conceptId]);

  console.log(
    `[v17-handoff] pack=${packKey} files=${files.length} validRows=${validRows} newCached=${newCached} unresolvedRejected=${unresolvedRejected.length} progress=${doneConcepts}/${totalConcepts}`
  );

  if (unresolvedRejected.length > 0) {
    for (const r of unresolvedRejected.slice(0, 10)) {
      console.warn(`  REJECT ${r.fileName} id=${r.rawId} (${r.term ?? "?"}): ${r.reasons.join(", ")}`);
    }
  }

  if (doneConcepts === totalConcepts && unresolvedRejected.length === 0) {
    let v3Fail = 0;
    let badReading = 0;
    let badPosEnding = 0;

    const finalEntries = ctx.pool.entries.map((entry) => {
      const translated = ctx.cache[entry.conceptId];
      if (!translated) {
        throw new Error(`Missing translated concept ${entry.conceptId} for ${entry.term}`);
      }
      const v3 = validateSingleEntryV3({ meanings: translated.meanings }, entry);
      if (!v3.ok) v3Fail += 1;
      if (!entry.reading || !KANA_ONLY_RE.test(entry.reading)) badReading += 1;
      const primaryPos = entry.posTags?.[0] ?? "";
      const reqEnd = REQUIRED_ENDING_BY_KOTOBA_POS[primaryPos];
      if (reqEnd && !reqEnd.some((end) => entry.term.endsWith(end) || entry.reading.endsWith(end))) {
        badPosEnding += 1;
      }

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
    });

    if (v3Fail > 0 || badReading > 0 || badPosEnding > 0) {
      throw new Error(
        `Entry validation failed during assembly: v3Fail=${v3Fail}, badReading=${badReading}, badPosEnding=${badPosEnding}`
      );
    }

    const packObj = {
      format: "kotoba-dictionary-pack",
      version: 1,
      pack: ctx.pool.pack,
      metaSummary: {
        plannedEntryCount: finalEntries.length,
        importOptionIsBuiltIn: false,
      },
      entries: finalEntries,
    };

    const dictCore = loadRepoTsModule("lib/dictionary-core.ts");
    const checked = dictCore.parseDictionaryPackFile(packObj);
    if (
      !checked?.ok ||
      checked.entries.length !== finalEntries.length ||
      checked.skippedCount > 0 ||
      checked.duplicateCount > 0
    ) {
      throw new Error(
        `Generated pack ${packKey} failed parseDictionaryPackFile(): ${JSON.stringify(checked?.errors ?? checked)}`
      );
    }

    const serialized = JSON.stringify(packObj) + "\n";
    const bytes = Buffer.byteLength(serialized, "utf8");
    if (bytes > dictCore.DICTIONARY_MAX_PACK_IMPORT_BYTES) {
      throw new Error(
        `Pack ${packKey} exceeds 25 MB import limit: ${(bytes / 1024 / 1024).toFixed(2)} MB`
      );
    }

    fs.mkdirSync(ctx.translatedDir, { recursive: true });
    fs.writeFileSync(ctx.outputPath, serialized, "utf8");

    const sample = buildStratifiedReviewSample(finalEntries, 200);
    fs.writeFileSync(ctx.reviewSamplePath, JSON.stringify(sample, null, 2) + "\n", "utf8");

    console.log(
      `[v17-handoff] COMPLETE! ${packKey}: ${checked.entries.length} entries (${(bytes / 1024 / 1024).toFixed(2)} MB) -> ${ctx.outputPath}`
    );
    console.log(`[v17-handoff] Review sample (200 entries) -> ${ctx.reviewSamplePath}`);
  }
}

const cmd = process.argv[2];
const packKey = process.argv.find((a) => a.startsWith("--pack="))?.slice(7) ?? "ext1";

if (cmd === "export") {
  runExport(packKey);
} else if (cmd === "import") {
  runImport(packKey);
} else {
  console.error("Usage: node scripts/pipeline/v17-handoff.mjs <export|import> --pack=<ext1|ext2|ext3|ext4>");
  process.exitCode = 1;
}
