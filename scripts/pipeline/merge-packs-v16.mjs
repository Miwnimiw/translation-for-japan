/**
 * Kotoba JMdict Pipeline — Merge Translated v16 Packs (core-1 + core-2 + core-3)
 *
 * Combines `kotoba-jmdict-core-1-th-v16.json`, `kotoba-jmdict-core-2-th-v16.json`,
 * and `kotoba-jmdict-core-3-th-v16.json` into a single import-ready pack:
 *   `data-out/translated/kotoba-jmdict-all-th-v16.json` (27,829 entries)
 *
 * Enforces strict validation:
 *   - 0 duplicate `(term, reading)` entries across pools
 *   - 0 overlap with built-in Starter Pack
 *   - Strict V3 Thai gloss validation on every entry
 *   - Canonical `parseDictionaryPackFile()` schema + size/count limits check
 *
 * Usage:
 *   node scripts/pipeline/merge-packs-v16.mjs
 */

import fs from "node:fs";
import path from "node:path";
import {
  DATA_OUT_DIR,
  PACK_DEFAULT_PRIORITY,
  PACK_LICENSE,
  REQUIRED_ENDING_BY_KOTOBA_POS,
  STARTER_PACK_PATH,
  loadRepoTsModule,
} from "./shared.mjs";
import { validateSingleEntryV3 } from "./pilot-v3.mjs";

const TRANSLATED_DIR = path.join(DATA_OUT_DIR, "translated");
const POOLS = ["core-1", "core-2", "core-3"];
const OUTPUT_PATH = path.join(TRANSLATED_DIR, "kotoba-jmdict-all-th-v16.json");
const KANA_ONLY_RE = /^[\u3040-\u30FF\u30FC\u30FB\u3005\u3001-\u3002\s\-・ー〜～]+$/;

function main() {
  const dictCore = loadRepoTsModule("lib/dictionary-core.ts");
  const starterPack = JSON.parse(fs.readFileSync(STARTER_PACK_PATH, "utf8"));
  const starterKeys = new Set(starterPack.entries.map((e) => `${e.term}\0${e.reading}`));

  const mergedEntries = [];
  const seenKeys = new Set();
  const perPoolCounts = {};
  let duplicateCrossPool = 0;
  let overlapStarter = 0;
  let v3Fail = 0;
  let badReading = 0;
  let badPosEnding = 0;
  let rankOutOfOrder = 0;
  let prevRank = -Infinity;
  const posCounts = {};

  for (const pool of POOLS) {
    const filePath = path.join(TRANSLATED_DIR, `kotoba-jmdict-${pool}-th-v16.json`);
    if (!fs.existsSync(filePath)) {
      throw new Error(`Missing translated pool pack: ${filePath}`);
    }
    const pack = JSON.parse(fs.readFileSync(filePath, "utf8"));
    if (!Array.isArray(pack.entries) || pack.entries.length === 0) {
      throw new Error(`Pack ${pool} has no entries`);
    }
    perPoolCounts[pool] = pack.entries.length;

    for (const entry of pack.entries) {
      const key = `${entry.term}\0${entry.reading}`;
      if (seenKeys.has(key)) {
        duplicateCrossPool += 1;
        continue;
      }
      seenKeys.add(key);

      if (starterKeys.has(key)) {
        overlapStarter += 1;
      }

      const v3 = validateSingleEntryV3({ meanings: entry.meanings }, entry);
      if (!v3.ok) v3Fail += 1;
      if (!entry.reading || !KANA_ONLY_RE.test(entry.reading)) badReading += 1;

      const primaryPos = entry.posTags?.[0] ?? "unknown";
      posCounts[primaryPos] = (posCounts[primaryPos] || 0) + 1;

      const reqEndings = REQUIRED_ENDING_BY_KOTOBA_POS[primaryPos];
      if (
        reqEndings &&
        !reqEndings.some((end) => entry.term.endsWith(end) || entry.reading.endsWith(end))
      ) {
        badPosEnding += 1;
      }

      if (typeof entry.frequencyRank === "number") {
        if (entry.frequencyRank < prevRank) rankOutOfOrder += 1;
        prevRank = entry.frequencyRank;
      }

      mergedEntries.push(entry);
    }
  }

  if (duplicateCrossPool > 0 || v3Fail > 0 || overlapStarter > 0) {
    throw new Error(
      `Pre-merge integrity failure: duplicateCrossPool=${duplicateCrossPool}, v3Fail=${v3Fail}, overlapStarter=${overlapStarter}`
    );
  }

  const mergedPack = {
    format: "kotoba-dictionary-pack",
    version: 1,
    pack: {
      packId: "kotoba-jmdict-all-th-v16",
      name: "Kotoba JMdict Full Thai Dictionary (v16 · 27,829 Words)",
      version: "1.0.0",
      sourceLanguage: "Japanese",
      license: PACK_LICENSE,
      attribution:
        "Derived from JMdict (EDRDG, CC BY-SA 4.0), modified: Thai glosses machine-generated with Google Gemini and Anthropic Claude and not human-reviewed",
      priority: PACK_DEFAULT_PRIORITY,
      note: "Complete JMdict v16 Thai dictionary combining core-1 (3,000), core-2 (7,000), and core-3 (17,829); reviewStatus is pending human review.",
      reviewStatus: "pending",
    },
    metaSummary: {
      plannedEntryCount: mergedEntries.length,
      importOptionIsBuiltIn: false,
      pools: perPoolCounts,
    },
    entries: mergedEntries,
  };

  const serialized = JSON.stringify(mergedPack) + "\n";
  const byteSize = Buffer.byteLength(serialized, "utf8");
  const checked = dictCore.parseDictionaryPackFile(mergedPack);

  if (
    !checked?.ok ||
    checked.entries.length !== mergedEntries.length ||
    checked.skippedCount > 0 ||
    checked.duplicateCount > 0
  ) {
    throw new Error(
      `Merged pack failed parseDictionaryPackFile(): ${JSON.stringify(checked?.errors ?? checked)}`
    );
  }

  fs.mkdirSync(TRANSLATED_DIR, { recursive: true });
  fs.writeFileSync(OUTPUT_PATH, serialized, "utf8");

  console.log(
    JSON.stringify(
      {
        outputPath: OUTPUT_PATH,
        bytes: byteSize,
        mb: Number((byteSize / (1024 * 1024)).toFixed(2)),
        pools: perPoolCounts,
        totalEntries: checked.entries.length,
        parseOk: checked.ok,
        skipped: checked.skippedCount,
        duplicate: checked.duplicateCount,
        errors: checked.errors?.length ?? 0,
        v3Fail,
        badReading,
        badPosEnding,
        rankOutOfOrder,
        overlapStarter,
        duplicateCrossPool,
        posBreakdown: Object.fromEntries(Object.entries(posCounts).sort((a, b) => b[1] - a[1])),
      },
      null,
      2
    )
  );
}

main();
