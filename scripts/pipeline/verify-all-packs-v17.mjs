/**
 * Kotoba JMdict Pipeline — Global Cross-Pack Integrity & Zero-Duplicate Auditor (Starter + v16-all + ext1..ext4)
 *
 * Verifies every existing translated pack individually AND cross-checks every canonical
 * `(normalizedTerm, normalizedReading)` key across ALL packs to guarantee 0 duplicates!
 *
 * Usage:
 *   node scripts/pipeline/verify-all-packs-v17.mjs
 */

import fs from "node:fs";
import path from "node:path";
import {
  DATA_OUT_DIR,
  REQUIRED_ENDING_BY_KOTOBA_POS,
  STARTER_PACK_PATH,
  loadRepoTsModule,
} from "./shared.mjs";
import { validateSingleEntryV3 } from "./pilot-v3.mjs";

const TRANSLATED_DIR = path.join(DATA_OUT_DIR, "translated");
const KANA_ONLY_RE = /^[\u3040-\u30FF\u30FC\u30FB\u3005\u3001-\u3002\s\-・ー〜～]+$/;

function main() {
  const dictCore = loadRepoTsModule("lib/dictionary-core.ts");
  const cacheCore = loadRepoTsModule("lib/translation-cache.ts");

  const targets = [
    { label: "starter", path: STARTER_PACK_PATH, runV3: false },
    {
      label: "v16-all",
      path: path.join(TRANSLATED_DIR, "kotoba-jmdict-all-th-v16.json"),
      runV3: true,
    },
    ...["ext1", "ext2", "ext3", "ext4"].map((k) => ({
      label: k,
      path: path.join(TRANSLATED_DIR, `kotoba-jmdict-${k}-50k-th-v17.json`),
      runV3: true,
    })),
  ];

  const globalOwnerByKey = new Map();
  const report = [];
  let totalGlobalEntries = 0;
  let totalCrossPackDuplicates = 0;
  let hasAnyFailure = false;

  for (const t of targets) {
    if (!fs.existsSync(t.path)) continue;
    const raw = fs.readFileSync(t.path, "utf8");
    const bytes = Buffer.byteLength(raw, "utf8");
    const pack = JSON.parse(raw);
    const parsed = dictCore.parseDictionaryPackFile(pack);

    let v3Fail = 0;
    let badReading = 0;
    let badPosEnding = 0;
    let rankOutOfOrder = 0;
    let prevRank = -Infinity;
    let internalDup = 0;
    let crossDup = 0;
    const crossDupByPack = {};
    const localKeys = new Set();

    for (const e of pack.entries) {
      const k = `${cacheCore.normalizeLookupText(e.term)}\0${cacheCore.normalizeLookupText(e.reading)}`;
      if (localKeys.has(k)) {
        internalDup += 1;
      } else {
        localKeys.add(k);
      }

      const prevOwner = globalOwnerByKey.get(k);
      if (prevOwner) {
        crossDup += 1;
        crossDupByPack[prevOwner] = (crossDupByPack[prevOwner] || 0) + 1;
        totalCrossPackDuplicates += 1;
      } else {
        globalOwnerByKey.set(k, t.label);
      }

      if (t.runV3) {
        const v3 = validateSingleEntryV3({ meanings: e.meanings }, e);
        if (!v3.ok) v3Fail += 1;
        if (!e.reading || !KANA_ONLY_RE.test(e.reading)) badReading += 1;
        const primaryPos = e.posTags?.[0] ?? "";
        const req = REQUIRED_ENDING_BY_KOTOBA_POS[primaryPos];
        if (req && !req.some((end) => e.term.endsWith(end) || e.reading.endsWith(end))) {
          badPosEnding += 1;
        }
        if (typeof e.frequencyRank === "number") {
          if (e.frequencyRank < prevRank) rankOutOfOrder += 1;
          prevRank = e.frequencyRank;
        }
      }
    }

    const ok =
      parsed.ok &&
      parsed.skippedCount === 0 &&
      parsed.duplicateCount === 0 &&
      bytes <= dictCore.DICTIONARY_MAX_PACK_IMPORT_BYTES &&
      pack.entries.length <= dictCore.DICTIONARY_MAX_PACK_ENTRIES &&
      v3Fail === 0 &&
      badReading === 0 &&
      badPosEnding === 0 &&
      rankOutOfOrder === 0 &&
      internalDup === 0 &&
      crossDup === 0;

    if (!ok) hasAnyFailure = true;
    totalGlobalEntries += pack.entries.length;

    report.push({
      pack: t.label,
      packId: pack.pack?.packId,
      priority: pack.pack?.priority,
      mb: Number((bytes / (1024 * 1024)).toFixed(2)),
      entries: pack.entries.length,
      parseOk: parsed.ok,
      skipped: parsed.skippedCount,
      duplicate: parsed.duplicateCount,
      v3Fail,
      badReading,
      badPosEnding,
      rankOutOfOrder,
      internalDup,
      crossDup,
      ...(crossDup > 0 ? { crossDupByPack } : {}),
      ok,
    });
  }

  console.log(
    JSON.stringify(
      {
        packsChecked: report.length,
        totalGlobalEntries,
        uniqueGlobalKeys: globalOwnerByKey.size,
        totalCrossPackDuplicates,
        allOk: !hasAnyFailure,
        packs: report,
      },
      null,
      2
    )
  );

  if (hasAnyFailure) {
    process.exitCode = 1;
  }
}

main();
