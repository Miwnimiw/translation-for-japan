/**
 * Kotoba JMdict Pipeline — Step 1 (Phase 1.5): Source Prep, Real Priority Ranking & POS Gap Audit (No Network)
 *
 * Reads jmdict-simplified common JSON AND raw EDRDG `JMdict_e` XML (plain or `.gz`) from `data-src/`.
 * Produces ordered, schema-validated (untranslated) candidate pools in `data-out/`:
 *   - `data-out/pool-core-1.json` (non-starter pool ranks 1–3,000)
 *   - `data-out/pool-core-2.json` (non-starter pool ranks 3,001–10,000)
 *   - `data-out/pool-core-3.json` (non-starter pool ranks 10,001–20,000)
 *   - `data-out/pool-overflow.json` (remaining non-starter entries >20,000)
 *   - `data-out/starter-ranks.json` (real frequency ranks of starter-pack entries; starter pack itself untouched)
 *   - `data-out/starter-jmdict-lookup.json` (starter-matched JMdict entries for control group lookup)
 *   - `data-out/prep-report.md` (full prep + frequency + verb-coverage audit report)
 *   - `data-out/skipped-pos.md` (every entry skipped for unmapped POS, sorted by new frequencyRank)
 *   - `data-out/phase15-audit.json` (machine-readable Phase 1.5 A/B audit summary)
 *
 * Preserves any prior Phase 1 ID-ranked pools as `pool-core-{1,2,3}-idrank.json`.
 *
 * FLATTENING RULES (unchanged from Phase 1):
 * 1. Common Kanji x Applicable Reading:
 *    For each kanji element with `common === true`, pair with each kana element with
 *    `common === true` whose `appliesToKanji` contains `"*"` or that exact kanji text.
 * 2. Kana-only Entries:
 *    For each kana element with `common === true`, also emit a kana-only entry
 *    (`term = kana.text`, `reading = kana.text`) when EITHER:
 *    - the word has no `common === true` kanji elements, OR
 *    - at least one sense applicable to that kana is tagged `misc: ["uk"]` (usually written in kana).
 * 3. Per-Reading Sense Isolation (Never Merge Glosses Across Readings):
 *    Each flattened (term, reading) pair only collects senses whose `appliesToKanji` and
 *    `appliesToKana` match that specific pair. English glosses from unrelated readings are never merged.
 * 4. Primary POS Selection & Strict Mapping:
 *    Primary Kotoba POS is taken from the FIRST applicable sense using `JMDICT_TO_KOTOBA_POS`
 *    (ignoring `vt`/`vi` transitivity modifiers). If a sense combines a base POS (e.g. `n` or
 *    `adj-na`) with `vs`, the base POS wins for the base entry. Entries whose first applicable
 *    sense has no mapped POS are NOT guessed — they are skipped and recorded in `data-out/skipped-pos.md`.
 * 5. Suru-verb Expansion (`vs` senses):
 *    If any applicable sense includes `"vs"` and the base `term` does not already end in `"する"`,
 *    also emit a derived entry (`term + "する"`, `reading + "する"`) tagged `"vs"`, carrying the
 *    English glosses from the `vs`-tagged sense(s). Entries already ending in `"する"` emit directly
 *    as `"vs"` without doubling `"する"`.
 * 6. Lookup Eligibility & Starter-Pack Deduplication:
 *    - Entries failing `isDictionaryEligibleInput` are excluded and counted.
 *    - Entries whose `(normalizedTerm, normalizedReading)` already exists in
 *      `public/dictionaries/kotoba-starter-v1.json` are ranked inside the full flattened set
 *      (written to `data-out/starter-ranks.json`), then excluded from translation pools.
 *
 * REAL FREQUENCY RANK FORMULA (Phase 1.5 — from raw `JMdict_e` `<ke_pri>` / `<re_pri>`):
 *   For each prepared `(term, reading)`, combine the raw JMdict priority tags of its `<k_ele>`
 *   (`<ke_pri>`, when a kanji element is present) and its `<r_ele>` (`<re_pri>`). Derived `vs`
 *   entries (`term + する`) inherit their base `(term, reading)` priorities.
 *     - Tier 0: has an `nfXX` tag (`nf01`..`nf48`), ordered by lowest `nf` number (`1..48`),
 *               then numeric `ent_seq` (`sourceId`) ascending.
 *     - Tier 1: has `news1`, `ichi1`, `spec1`, or `gai1` (without `nfXX`), ordered by numeric `sourceId` ascending.
 *     - Tier 2: has `news2`, `ichi2`, `spec2`, or `gai2` only (no `nfXX`, no Tier 1), ordered by numeric `sourceId` ascending.
 *     - Tier 3: everything else, ordered by numeric `sourceId` ascending.
 *     - Stable tie-break within equal `(tier, nfNum, numericId)`:
 *       non-derived before derived `vs`, then `term` ascending, then `reading` ascending.
 *   `frequencyRank` = 1-based position over the FULL flattened set (including starter-pack entries).
 *   (Still an approximation derived from EDRDG newspaper/corpus priority tags, not an exact
 *   frequency count for every individual word.)
 */

import fs from "node:fs";
import path from "node:path";
import {
  DATA_OUT_DIR,
  DATA_SRC_DIR,
  JMDICT_MODIFIER_ONLY_POS,
  JMDICT_TO_KOTOBA_POS,
  KOTOBA_POS_DISPLAY_LABELS,
  PACK_ATTRIBUTION,
  PACK_DEFAULT_PRIORITY,
  PACK_LICENSE,
  PACK_NOTE,
  REQUIRED_ENDING_BY_KOTOBA_POS,
  ROOT_DIR,
  STARTER_PACK_PATH,
  escapeMdCell,
  loadRepoTsModule,
} from "./shared.mjs";
import {
  compareRealPriorityScores,
  computeRealPriorityRankScore,
  findRawJmdictXmlPath,
  loadJmdictXmlPriorities,
} from "./jmdict-xml-priorities.mjs";

const dictCore = loadRepoTsModule("lib/dictionary-core.ts");
const cacheCore = loadRepoTsModule("lib/translation-cache.ts");

const HIGHLIGHT_SKIPPED_POS_SET = new Set([
  "prt",
  "adj-pn",
  "aux",
  "aux-v",
  "cop",
  "pref",
  "suf",
]);

const KOTOBA_VERB_POS_SET = new Set([
  "v1",
  "v5u",
  "v5k",
  "v5g",
  "v5s",
  "v5t",
  "v5n",
  "v5b",
  "v5m",
  "v5r",
  "vk",
  "vs",
]);

function isRawVerbTag(tag) {
  return (
    tag === "v1" ||
    tag === "v1-s" ||
    tag.startsWith("v5") ||
    tag === "vk" ||
    tag === "vs" ||
    tag.startsWith("vs-")
  );
}

function isRawNonVsVerbTag(tag) {
  return tag === "v1" || tag === "v1-s" || tag.startsWith("v5") || tag === "vk";
}

function isRawArchaicOrOtherVerbTag(tag) {
  return /^v[24nrkz]/.test(tag) && !isRawVerbTag(tag);
}

function findSourceJsonPath() {
  if (!fs.existsSync(DATA_SRC_DIR)) {
    throw new Error(`Source directory not found: ${DATA_SRC_DIR}`);
  }
  const files = fs
    .readdirSync(DATA_SRC_DIR)
    .filter((f) => f.toLowerCase().endsWith(".json") && f.toLowerCase().includes("jmdict"))
    .sort();
  if (files.length === 0) {
    throw new Error(
      `No JMdict JSON file found in ${DATA_SRC_DIR}. Place jmdict-eng-common-*.json in data-src/.`
    );
  }
  return path.join(DATA_SRC_DIR, files[0]);
}

function loadStarterPackKeySet() {
  const raw = fs.readFileSync(STARTER_PACK_PATH, "utf-8");
  const parsed = dictCore.parseDictionaryPackFile(raw);
  if (!parsed.ok) {
    throw new Error(`Failed parsing starter pack: ${parsed.error}`);
  }
  const keySet = new Set();
  const byKey = new Map();
  for (const entry of parsed.entries) {
    const key = `${entry.normalizedTerm}\0${entry.normalizedReading}`;
    keySet.add(key);
    byKey.set(key, entry);
  }
  return { keySet, byKey, starterCount: parsed.entries.length };
}

function preserveOldIdRankPools() {
  const renamed = [];
  for (const n of [1, 2, 3]) {
    const curPath = path.join(DATA_OUT_DIR, `pool-core-${n}.json`);
    const backupPath = path.join(DATA_OUT_DIR, `pool-core-${n}-idrank.json`);
    if (fs.existsSync(backupPath)) {
      renamed.push({ pool: n, status: "already-preserved", path: backupPath });
      continue;
    }
    if (fs.existsSync(curPath)) {
      const existing = JSON.parse(fs.readFileSync(curPath, "utf-8"));
      if (existing?.sourceMeta?.hasExplicitPriorityTags === false) {
        fs.copyFileSync(curPath, backupPath);
        renamed.push({ pool: n, status: "copied-to-idrank", path: backupPath });
      } else {
        renamed.push({ pool: n, status: "skipped-already-realrank", path: backupPath });
      }
    }
  }
  return renamed;
}

function senseAppliesToPair(sense, kanjiText, kanaText) {
  const ak = Array.isArray(sense.appliesToKanji) ? sense.appliesToKanji : ["*"];
  const ar = Array.isArray(sense.appliesToKana) ? sense.appliesToKana : ["*"];

  const kanaOk = ar.includes("*") || ar.includes(kanaText);
  if (!kanaOk) return false;

  if (kanjiText === null) {
    return true;
  }
  return ak.includes("*") || ak.includes(kanjiText);
}

function resolveSensePrimaryPos(rawPosList) {
  if (!Array.isArray(rawPosList) || rawPosList.length === 0) {
    return { kotobaPos: null, rawTag: null, skippedTags: [], onlyModifiers: false };
  }

  const mappedNonVs = [];
  const mappedVs = [];
  const unmapped = [];
  let modifierCount = 0;

  for (const raw of rawPosList) {
    if (JMDICT_MODIFIER_ONLY_POS.has(raw)) {
      modifierCount += 1;
      continue;
    }
    const mapped = JMDICT_TO_KOTOBA_POS[raw];
    if (mapped) {
      if (mapped === "vs") {
        mappedVs.push({ raw, kotobaPos: mapped });
      } else {
        mappedNonVs.push({ raw, kotobaPos: mapped });
      }
    } else {
      unmapped.push(raw);
    }
  }

  if (mappedNonVs.length > 0) {
    return {
      kotobaPos: mappedNonVs[0].kotobaPos,
      rawTag: mappedNonVs[0].raw,
      skippedTags: [],
      onlyModifiers: false,
    };
  }
  if (mappedVs.length > 0) {
    return {
      kotobaPos: mappedVs[0].kotobaPos,
      rawTag: mappedVs[0].raw,
      skippedTags: [],
      onlyModifiers: false,
    };
  }
  return {
    kotobaPos: null,
    rawTag: null,
    skippedTags: unmapped.length > 0 ? unmapped : rawPosList,
    onlyModifiers: unmapped.length === 0 && modifierCount > 0,
  };
}

function extractEnglishGlosses(senses) {
  const seen = new Set();
  const glosses = [];
  for (const s of senses) {
    for (const g of s.gloss || []) {
      if (g?.lang !== "eng") continue;
      const text = typeof g.text === "string" ? g.text.trim() : "";
      if (!text || seen.has(text)) continue;
      seen.add(text);
      glosses.push(text);
    }
  }
  return glosses;
}

function checkPosEndingCompatibility(term, reading, kotobaPos) {
  const reqEndings = REQUIRED_ENDING_BY_KOTOBA_POS[kotobaPos];
  if (!reqEndings) return true;
  const termOk = reqEndings.some((end) => term.endsWith(end));
  const readOk = reqEndings.some((end) => reading.endsWith(end));
  return termOk && readOk;
}

function buildPoolMeta(packId, name, entryCount) {
  return {
    format: "kotoba-dictionary-pack",
    version: 1,
    pack: {
      packId,
      name,
      version: "1.0.0",
      sourceLanguage: "Japanese",
      license: PACK_LICENSE,
      attribution: PACK_ATTRIBUTION,
      priority: PACK_DEFAULT_PRIORITY,
      note: PACK_NOTE,
      reviewStatus: "pending",
    },
    metaSummary: {
      plannedEntryCount: entryCount,
      importOptionIsBuiltIn: false,
    },
  };
}

function compareCandidates(a, b) {
  const priCmp = compareRealPriorityScores(a._rankScore, b._rankScore);
  if (priCmp !== 0) return priCmp;
  if (a._isDerivedSuru !== b._isDerivedSuru) {
    return a._isDerivedSuru ? 1 : -1;
  }
  if (a.term !== b.term) return a.term < b.term ? -1 : 1;
  if (a.reading !== b.reading) return a.reading < b.reading ? -1 : 1;
  return 0;
}

/**
 * Binary search insertion rank (1-based) for a skipped entry inside the sorted full flattened list.
 */
function findInsertionRank(sortedFlattened, skippedItem) {
  let lo = 0;
  let hi = sortedFlattened.length;
  while (lo < hi) {
    const mid = (lo + hi) >>> 1;
    if (compareCandidates(sortedFlattened[mid], skippedItem) <= 0) {
      lo = mid + 1;
    } else {
      hi = mid;
    }
  }
  return lo + 1;
}

function countBreakdown(items, keyFn) {
  const map = new Map();
  for (const item of items) {
    const k = keyFn(item);
    map.set(k, (map.get(k) ?? 0) + 1);
  }
  return Object.fromEntries(Array.from(map.entries()).sort((a, b) => b[1] - a[1]));
}

function main() {
  // ── 0. Enforce required raw JMdict_e XML input (Section A) ───────────────
  const xmlPath = findRawJmdictXmlPath(DATA_SRC_DIR);
  if (!xmlPath) {
    console.error(
      "[pack:prep] STOP: Raw JMdict XML (JMdict_e or JMdict_e.gz) not found in data-src/. Will NOT invent a ranking."
    );
    process.exit(1);
  }

  const sourcePath = findSourceJsonPath();
  console.log(`[pack:prep] Parsing raw XML priorities from data-src/${path.basename(xmlPath)}...`);
  const xmlData = loadJmdictXmlPriorities(xmlPath);
  console.log(
    `[pack:prep] Parsed ${xmlData.totalEntriesParsed.toLocaleString()} raw JMdict XML entries (${xmlData.entriesWithAnyPri.toLocaleString()} with priority tags, ${xmlData.entriesWithNfPri.toLocaleString()} with nfXX)`
  );

  // Preserve Phase 1 ID-ranked pools before overwriting
  fs.mkdirSync(DATA_OUT_DIR, { recursive: true });
  const preservedStatus = preserveOldIdRankPools();
  console.log("[pack:prep] Old ID-ranked pool backup:", preservedStatus.map((p) => `core-${p.pool}:${p.status}`).join(", "));

  const rawText = fs.readFileSync(sourcePath, "utf-8");
  const source = JSON.parse(rawText);
  const words = Array.isArray(source.words) ? source.words : [];

  const { keySet: starterKeys, starterCount } = loadStarterPackKeySet();

  // ── 1. Join ent_seq & Raw Source Statistics ──────────────────────────────
  let matchedEntSeqCount = 0;
  const unmatchedEntSeqIds = [];
  let matchedWordsWithNf = 0;
  let matchedWordsWithAnyPri = 0;

  const rawPosDist = new Map();
  let entriesWithCommonKanji = 0;
  let entriesWithCommonKana = 0;
  let entriesWithBothCommon = 0;
  let entriesKanaOnlyNoCommonKanji = 0;
  let entriesWithMultiKanji = 0;
  let entriesWithMultiKana = 0;
  let entriesWithMultiSensesDiffPos = 0;
  let totalCommonKanjiEls = 0;
  let totalNonCommonKanjiEls = 0;
  let totalCommonKanaEls = 0;
  let totalNonCommonKanaEls = 0;
  let entriesWithUkTag = 0;

  // Verb coverage audit tracking (Section B.3)
  const rawVerbWordMeta = new Map(); // sourceId -> { hasNonVsVerb, hasVsVerb, firstSenseTags, allVerbTags, sampleTerm, sampleReading, hadOnlyModifiersFirstSense }
  const rawArchaicVerbWords = new Set();

  for (const w of words) {
    const sid = String(w.id);
    const xmlEntry = xmlData.byEntSeq.get(sid);
    if (xmlEntry) {
      matchedEntSeqCount += 1;
      let wHasPri = false;
      let wHasNf = false;
      for (const pris of xmlEntry.kanjiPriorities.values()) {
        if (pris.length > 0) wHasPri = true;
        if (pris.some((t) => /^nf\d{2}$/.test(t))) wHasNf = true;
      }
      for (const pris of xmlEntry.kanaPriorities.values()) {
        if (pris.length > 0) wHasPri = true;
        if (pris.some((t) => /^nf\d{2}$/.test(t))) wHasNf = true;
      }
      if (wHasPri) matchedWordsWithAnyPri += 1;
      if (wHasNf) matchedWordsWithNf += 1;
    } else {
      unmatchedEntSeqIds.push(sid);
    }

    const kanjiList = Array.isArray(w.kanji) ? w.kanji : [];
    const kanaList = Array.isArray(w.kana) ? w.kana : [];
    const senseList = Array.isArray(w.sense) ? w.sense : [];

    const hasCK = kanjiList.some((k) => k.common === true);
    const hasCR = kanaList.some((r) => r.common === true);
    if (hasCK) entriesWithCommonKanji += 1;
    if (hasCR) entriesWithCommonKana += 1;
    if (hasCK && hasCR) entriesWithBothCommon += 1;
    if (!hasCK && hasCR) entriesKanaOnlyNoCommonKanji += 1;

    if (kanjiList.length > 1) entriesWithMultiKanji += 1;
    if (kanaList.length > 1) entriesWithMultiKana += 1;

    for (const k of kanjiList) {
      if (k.common) totalCommonKanjiEls += 1;
      else totalNonCommonKanjiEls += 1;
    }
    for (const r of kanaList) {
      if (r.common) totalCommonKanaEls += 1;
      else totalNonCommonKanaEls += 1;
    }

    const mappedSensePosSet = new Set();
    let hasUk = false;
    let hasAnyVerb = false;
    let hasNonVsVerb = false;
    let hasVsVerb = false;
    const allVerbTags = new Set();

    for (const s of senseList) {
      if (Array.isArray(s.misc) && s.misc.includes("uk")) hasUk = true;
      for (const p of s.partOfSpeech || []) {
        rawPosDist.set(p, (rawPosDist.get(p) ?? 0) + 1);
        if (isRawVerbTag(p)) {
          hasAnyVerb = true;
          allVerbTags.add(p);
          if (isRawNonVsVerbTag(p)) hasNonVsVerb = true;
          if (p === "vs" || p.startsWith("vs-")) hasVsVerb = true;
        } else if (isRawArchaicOrOtherVerbTag(p)) {
          rawArchaicVerbWords.add(sid);
        }
      }
      const res = resolveSensePrimaryPos(s.partOfSpeech);
      if (res.kotobaPos) mappedSensePosSet.add(res.kotobaPos);
    }

    if (hasAnyVerb) {
      const firstSense = senseList[0];
      const firstPosRes = resolveSensePrimaryPos(firstSense?.partOfSpeech);
      const firstTerm = kanjiList.find((k) => k.common)?.text ?? kanjiList[0]?.text ?? kanaList[0]?.text ?? "";
      const firstReading = kanaList.find((r) => r.common)?.text ?? kanaList[0]?.text ?? "";
      rawVerbWordMeta.set(sid, {
        sourceId: sid,
        hasNonVsVerb,
        hasVsVerb,
        allVerbTags: Array.from(allVerbTags),
        firstSenseRawPos: Array.isArray(firstSense?.partOfSpeech) ? firstSense.partOfSpeech : [],
        firstSenseMappedPos: firstPosRes.kotobaPos,
        firstSenseOnlyModifiers: firstPosRes.onlyModifiers,
        hasCommonKana: hasCR,
        sampleTerm: firstTerm,
        sampleReading: firstReading,
        dropReasons: new Set(),
      });
    }

    if (hasUk) entriesWithUkTag += 1;
    if (mappedSensePosSet.size > 1) entriesWithMultiSensesDiffPos += 1;
  }

  // ── 2. Flattening, Real Priority Lookup & Skipped-POS Capture ────────────
  const skippedPosTagCounts = new Map();
  const skippedPosEntries = [];
  const seenSkippedPairs = new Set();
  let skippedNoMappedPosCount = 0;
  let skippedPosEndingMismatchCount = 0;
  let skippedIneligibleInputCount = 0;
  let skippedEmptyGlossCount = 0;
  let skippedDuplicatePairCount = 0;
  let excludedStarterOverlapCount = 0;
  let derivedSuruVerbCount = 0;
  let flattenedConflictingPosCount = 0;

  const seenCanonicalPairs = new Set();
  const flattenedAll = []; // ALL valid flattened entries (including starter pack)

  function getPairPrioritiesFromXml(sourceId, kanjiText, kanaText) {
    const xmlEntry = xmlData.byEntSeq.get(String(sourceId));
    if (!xmlEntry) return [];
    const kPris = kanjiText !== null ? (xmlEntry.kanjiPriorities.get(kanjiText) ?? []) : [];
    const rPris = xmlEntry.kanaPriorities.get(kanaText) ?? [];
    return [...kPris, ...rPris];
  }

  function tryEmitCandidate({
    sourceId,
    termRaw,
    readingRaw,
    kotobaPos,
    rawPosTag,
    englishGlosses,
    priorityTags,
    hasConflictingSensePos,
    isDerivedSuru,
    isUsuallyKana,
  }) {
    const normalizedTerm = cacheCore.normalizeLookupText(termRaw);
    const normalizedReading = cacheCore.normalizeLookupText(readingRaw);
    if (!normalizedTerm || !normalizedReading) return;

    const verbMeta = rawVerbWordMeta.get(String(sourceId));

    if (!englishGlosses || englishGlosses.length === 0) {
      skippedEmptyGlossCount += 1;
      if (verbMeta) verbMeta.dropReasons.add("empty-gloss");
      return;
    }

    if (
      !dictCore.isDictionaryEligibleInput({
        text: normalizedTerm,
        sourceLanguage: "Japanese",
        task: "translation",
        context: [],
      })
    ) {
      skippedIneligibleInputCount += 1;
      if (verbMeta) verbMeta.dropReasons.add("ineligible-input");
      return;
    }

    if (!checkPosEndingCompatibility(normalizedTerm, normalizedReading, kotobaPos)) {
      skippedPosEndingMismatchCount += 1;
      if (verbMeta) verbMeta.dropReasons.add(`pos-ending-mismatch(${kotobaPos}:${normalizedTerm})`);
      return;
    }

    const partOfSpeech = KOTOBA_POS_DISPLAY_LABELS[kotobaPos];
    if (
      !dictCore.isDictionaryPosCompatible({ partOfSpeech, posTags: [kotobaPos] }, kotobaPos) &&
      REQUIRED_ENDING_BY_KOTOBA_POS[kotobaPos]
    ) {
      skippedPosEndingMismatchCount += 1;
      if (verbMeta) verbMeta.dropReasons.add(`pos-compat-mismatch(${kotobaPos})`);
      return;
    }

    const canonicalPairKey = `${normalizedTerm}\0${normalizedReading}`;
    if (seenCanonicalPairs.has(canonicalPairKey)) {
      skippedDuplicatePairCount += 1;
      return;
    }
    seenCanonicalPairs.add(canonicalPairKey);

    const numericId = Number(sourceId) || 99_999_999;
    const score = computeRealPriorityRankScore(priorityTags, numericId);

    const candidate = {
      sourceId: String(sourceId),
      term: normalizedTerm,
      reading: normalizedReading,
      partOfSpeech,
      posTags: [kotobaPos],
      kotobaPos,
      rawPosTag,
      englishGloss: englishGlosses,
      reviewStatus: "ai-unreviewed",
      _rankScore: score,
      _isDerivedSuru: Boolean(isDerivedSuru),
      _isUsuallyKana: Boolean(isUsuallyKana),
      _hasConflictingSensePos: Boolean(hasConflictingSensePos),
      _inStarter: starterKeys.has(canonicalPairKey),
    };

    if (isDerivedSuru) derivedSuruVerbCount += 1;
    if (hasConflictingSensePos) flattenedConflictingPosCount += 1;
    if (candidate._inStarter) excludedStarterOverlapCount += 1;

    flattenedAll.push(candidate);
  }

  for (const w of words) {
    const sid = String(w.id);
    const kanjiList = Array.isArray(w.kanji) ? w.kanji : [];
    const kanaList = Array.isArray(w.kana) ? w.kana : [];
    const senseList = Array.isArray(w.sense) ? w.sense : [];

    const commonKanji = kanjiList.filter((k) => k.common === true);
    const commonKana = kanaList.filter((r) => r.common === true);
    if (commonKana.length === 0) {
      const vm = rawVerbWordMeta.get(sid);
      if (vm) vm.dropReasons.add("no-common-kana");
      continue;
    }

    const pairsToProcess = [];

    for (const k of commonKanji) {
      for (const r of commonKana) {
        const applies = Array.isArray(r.appliesToKanji) ? r.appliesToKanji : ["*"];
        if (applies.includes("*") || applies.includes(k.text)) {
          pairsToProcess.push({
            kanjiObj: k,
            kanaObj: r,
            isUsuallyKana: false,
          });
        }
      }
    }

    for (const r of commonKana) {
      const applicableForKana = senseList.filter((s) => senseAppliesToPair(s, null, r.text));
      const isUk = applicableForKana.some((s) => Array.isArray(s.misc) && s.misc.includes("uk"));
      if (commonKanji.length === 0 || isUk) {
        pairsToProcess.push({
          kanjiObj: null,
          kanaObj: r,
          isUsuallyKana: isUk,
        });
      }
    }

    for (const pair of pairsToProcess) {
      const kanjiText = pair.kanjiObj ? pair.kanjiObj.text : null;
      const kanaText = pair.kanaObj.text;
      const termRaw = kanjiText ?? kanaText;

      const applicableSenses = senseList.filter((s) => senseAppliesToPair(s, kanjiText, kanaText));
      if (applicableSenses.length === 0) continue;

      const priorityTags = getPairPrioritiesFromXml(sid, kanjiText, kanaText);

      const firstSensePos = resolveSensePrimaryPos(applicableSenses[0].partOfSpeech);
      if (!firstSensePos.kotobaPos) {
        skippedNoMappedPosCount += 1;
        for (const tag of firstSensePos.skippedTags) {
          skippedPosTagCounts.set(tag, (skippedPosTagCounts.get(tag) ?? 0) + 1);
        }

        const vm = rawVerbWordMeta.get(sid);
        if (vm) {
          vm.dropReasons.add(
            firstSensePos.onlyModifiers
              ? "first-sense-vt-vi-only"
              : `first-sense-unmapped(${firstSensePos.skippedTags.join(",")})`
          );
        }

        const normT = cacheCore.normalizeLookupText(termRaw);
        const normR = cacheCore.normalizeLookupText(kanaText);
        const skipPairKey = `${normT}\0${normR}`;
        if (!seenSkippedPairs.has(skipPairKey)) {
          seenSkippedPairs.add(skipPairKey);
          const numericId = Number(sid) || 99_999_999;
          skippedPosEntries.push({
            sourceId: sid,
            term: normT,
            reading: normR,
            tags: Array.isArray(applicableSenses[0].partOfSpeech)
              ? applicableSenses[0].partOfSpeech
              : firstSensePos.skippedTags,
            allSenseTags: Array.from(
              new Set(applicableSenses.flatMap((s) => s.partOfSpeech || []))
            ),
            englishGloss: extractEnglishGlosses(applicableSenses).slice(0, 3),
            _rankScore: computeRealPriorityRankScore(priorityTags, numericId),
            _isDerivedSuru: false,
          });
        }
        continue;
      }

      const distinctMappedPos = new Set();
      let hasVsSense = false;
      const vsSenses = [];
      for (const s of applicableSenses) {
        const p = resolveSensePrimaryPos(s.partOfSpeech);
        if (p.kotobaPos) distinctMappedPos.add(p.kotobaPos);
        if (Array.isArray(s.partOfSpeech) && s.partOfSpeech.includes("vs")) {
          hasVsSense = true;
          vsSenses.push(s);
        }
      }

      const allGlosses = extractEnglishGlosses(applicableSenses);
      const normalizedBaseTerm = cacheCore.normalizeLookupText(termRaw);
      const alreadyEndsSuru = normalizedBaseTerm.endsWith("する");

      if (firstSensePos.kotobaPos === "vs" && !alreadyEndsSuru) {
        tryEmitCandidate({
          sourceId: sid,
          termRaw: `${termRaw}する`,
          readingRaw: `${kanaText}する`,
          kotobaPos: "vs",
          rawPosTag: firstSensePos.rawTag,
          englishGlosses: allGlosses,
          priorityTags,
          hasConflictingSensePos: distinctMappedPos.size > 1,
          isDerivedSuru: true,
          isUsuallyKana: pair.isUsuallyKana,
        });
      } else {
        tryEmitCandidate({
          sourceId: sid,
          termRaw,
          readingRaw: kanaText,
          kotobaPos: firstSensePos.kotobaPos,
          rawPosTag: firstSensePos.rawTag,
          englishGlosses: allGlosses,
          priorityTags,
          hasConflictingSensePos: distinctMappedPos.size > 1,
          isDerivedSuru: false,
          isUsuallyKana: pair.isUsuallyKana,
        });

        if (hasVsSense && !alreadyEndsSuru) {
          const vsGlosses = extractEnglishGlosses(vsSenses.length > 0 ? vsSenses : applicableSenses);
          tryEmitCandidate({
            sourceId: sid,
            termRaw: `${termRaw}する`,
            readingRaw: `${kanaText}する`,
            kotobaPos: "vs",
            rawPosTag: "vs",
            englishGlosses: vsGlosses.length > 0 ? vsGlosses : allGlosses,
            priorityTags,
            hasConflictingSensePos: distinctMappedPos.size > 1,
            isDerivedSuru: true,
            isUsuallyKana: pair.isUsuallyKana,
          });
        }
      }
    }
  }

  // ── 3. Sort Full Flattened Set & Assign Global 1-Based frequencyRank ─────
  flattenedAll.sort(compareCandidates);

  const rankedAllEntries = flattenedAll.map((item, idx) => ({
    id: `${item.sourceId}:${item.term}:${item.reading}`,
    sourceId: item.sourceId,
    term: item.term,
    reading: item.reading,
    partOfSpeech: item.partOfSpeech,
    posTags: item.posTags,
    englishGloss: item.englishGloss,
    frequencyRank: idx + 1,
    reviewStatus: item.reviewStatus,
    _tier: item._rankScore.tier,
    _nfNum: item._rankScore.hasNf ? item._rankScore.nfNum : null,
    _priorities: item._rankScore.priorities,
    _inStarter: item._inStarter,
    _isDerivedSuru: item._isDerivedSuru,
  }));

  const stripInternal = (e) => ({
    id: e.id,
    sourceId: e.sourceId,
    term: e.term,
    reading: e.reading,
    partOfSpeech: e.partOfSpeech,
    posTags: e.posTags,
    englishGloss: e.englishGloss,
    frequencyRank: e.frequencyRank,
    reviewStatus: e.reviewStatus,
  });

  // Separate starter-pack ranks (side file) vs non-starter pool entries
  const starterRankRows = rankedAllEntries
    .filter((e) => e._inStarter)
    .map((e) => ({
      term: e.term,
      reading: e.reading,
      sourceId: e.sourceId,
      posTags: e.posTags,
      frequencyRank: e.frequencyRank,
      tier: e._tier,
      nf: e._nfNum ? `nf${String(e._nfNum).padStart(2, "0")}` : null,
      priorities: e._priorities,
    }));

  const rankedPoolInternal = rankedAllEntries.filter((e) => !e._inStarter);
  const core1Internal = rankedPoolInternal.slice(0, 3_000);
  const core2Internal = rankedPoolInternal.slice(3_000, 10_000);
  const core3Internal = rankedPoolInternal.slice(10_000, 20_000);
  const overflowInternal = rankedPoolInternal.slice(20_000);

  const core1Entries = core1Internal.map(stripInternal);
  const core2Entries = core2Internal.map(stripInternal);
  const core3Entries = core3Internal.map(stripInternal);
  const overflowEntries = overflowInternal.map(stripInternal);
  const top20kInternal = [...core1Internal, ...core2Internal, ...core3Internal];

  // ── 4. Overlap with Old ID-Based Top 3,000 ───────────────────────────────
  let oldTop3kOverlapCount = null;
  const oldCore1Path = path.join(DATA_OUT_DIR, "pool-core-1-idrank.json");
  if (fs.existsSync(oldCore1Path)) {
    const oldCore1 = JSON.parse(fs.readFileSync(oldCore1Path, "utf-8"));
    const oldPairSet = new Set(
      (oldCore1.entries || []).map((e) => `${e.term}\0${e.reading}`)
    );
    oldTop3kOverlapCount = 0;
    for (const e of core1Entries) {
      if (oldPairSet.has(`${e.term}\0${e.reading}`)) {
        oldTop3kOverlapCount += 1;
      }
    }
  }

  // ── 5. Section A.5 Stats: nf counts, top 50, boundary slices, top 500 ────
  const flattenedWithNfCount = rankedAllEntries.filter((e) => e._nfNum !== null).length;
  const pool20kWithNfCount = top20kInternal.filter((e) => e._nfNum !== null).length;
  const nonStarterAllWithNfCount = rankedPoolInternal.filter((e) => e._nfNum !== null).length;

  const top50Full = rankedAllEntries.slice(0, 50);
  const around3000Pool = rankedPoolInternal.slice(2995, 3005).map((e, i) => ({
    poolPos: 2996 + i,
    ...e,
  }));
  const around10000Pool = rankedPoolInternal.slice(9995, 10005).map((e, i) => ({
    poolPos: 9996 + i,
    ...e,
  }));

  const top500Full = rankedAllEntries.slice(0, 500);
  const top500Pool = rankedPoolInternal.slice(0, 500);
  const top500FullPosBreakdown = countBreakdown(top500Full, (e) => e.posTags[0]);
  const top500FullTierBreakdown = countBreakdown(top500Full, (e) => `Tier ${e._tier}`);
  const top500PoolPosBreakdown = countBreakdown(top500Pool, (e) => e.posTags[0]);
  const top500PoolTierBreakdown = countBreakdown(top500Pool, (e) => `Tier ${e._tier}`);

  // Tier breakdown across full flattened set and 20k pool
  const fullTierBreakdown = countBreakdown(rankedAllEntries, (e) => `Tier ${e._tier}`);
  const pool20kTierBreakdown = countBreakdown(top20kInternal, (e) => `Tier ${e._tier}`);

  // ── 6. Section B.1: Skipped-POS Audit Ranked & Highlighted ───────────────
  const rankedSkippedPos = skippedPosEntries
    .map((item) => {
      const rank = findInsertionRank(flattenedAll, item);
      const highlightTags = item.tags.filter((t) => HIGHLIGHT_SKIPPED_POS_SET.has(t));
      return {
        ...item,
        frequencyRank: rank,
        tier: item._rankScore.tier,
        nf: item._rankScore.hasNf ? `nf${String(item._rankScore.nfNum).padStart(2, "0")}` : null,
        highlightTags,
        isTop5000Highlighted: rank <= 5000 && highlightTags.length > 0,
      };
    })
    .sort((a, b) => {
      if (a.frequencyRank !== b.frequencyRank) return a.frequencyRank - b.frequencyRank;
      return compareCandidates(a, b);
    });

  const top5000HighlightedSkipped = rankedSkippedPos.filter((e) => e.isTop5000Highlighted);
  const top5000HighlightedByTag = {};
  for (const e of top5000HighlightedSkipped) {
    for (const t of e.highlightTags) {
      top5000HighlightedByTag[t] = (top5000HighlightedByTag[t] ?? 0) + 1;
    }
  }

  // Write data-out/skipped-pos.md
  const skippedHighlightRows = top5000HighlightedSkipped.map(
    (e) =>
      `| ${e.frequencyRank.toLocaleString()} | Tier ${e.tier}${e.nf ? ` (${e.nf})` : ""} | ${escapeMdCell(e.term)} | ${escapeMdCell(e.reading)} | ${e.tags.map((t) => (HIGHLIGHT_SKIPPED_POS_SET.has(t) ? `**\`${t}\`**` : `\`${t}\``)).join(", ")} | ${escapeMdCell(e.englishGloss.join("; "))} |`
  );
  const skippedAllRows = rankedSkippedPos.map(
    (e) =>
      `| ${e.frequencyRank.toLocaleString()} | ${e.isTop5000Highlighted ? "HIGHLIGHT (<=5k)" : `Tier ${e.tier}`} | ${escapeMdCell(e.term)} | ${escapeMdCell(e.reading)} | ${e.tags.map((t) => `\`${t}\``).join(", ")} | ${escapeMdCell(e.englishGloss.join("; "))} |`
  );

  const skippedMdLines = [
    "# JMdict Skipped-POS Gap Audit (Phase 1.5, Section B.1)",
    "",
    `- **Total unique skipped \`(term, reading)\` pairs (first sense had no mapped Kotoba POS):** ${rankedSkippedPos.length.toLocaleString()} *(total raw skip events before pair dedup: ${skippedNoMappedPosCount.toLocaleString()})*`,
    `- **Highlighted entries (\`prt\`, \`adj-pn\`, \`aux\`, \`aux-v\`, \`cop\`, \`pref\`, \`suf\`) inside Top 5,000 (\`frequencyRank <= 5,000\`):** **${top5000HighlightedSkipped.length.toLocaleString()}**`,
    `- **Ranking note:** Each skipped entry's \`new frequencyRank\` is its exact 1-based insertion rank in the sorted full flattened set using the identical raw \`JMdict_e\` priority formula (without altering valid flattened ranks).`,
    "",
    "## Highlighted Tag Counts Inside Top 5,000",
    "",
    "| Highlighted Tag | Count in Top 5,000 |",
    "| --- | ---: |",
    ...Object.entries(top5000HighlightedByTag)
      .sort((a, b) => b[1] - a[1])
      .map(([tag, cnt]) => `| \`${tag}\` | ${cnt.toLocaleString()} |`),
    "",
    "## Highlighted Entries Inside Top 5,000 (`prt`, `adj-pn`, `aux`, `aux-v`, `cop`, `pref`, `suf`)",
    "",
    "| new frequencyRank | Tier / nf | term | reading | tags | sample English glosses |",
    "| ---: | --- | --- | --- | --- | --- |",
    ...(skippedHighlightRows.length > 0 ? skippedHighlightRows : ["| - | - | *(none)* | - | - | - |"]),
    "",
    `## All Skipped Entries Sorted by New Frequency Rank (${rankedSkippedPos.length.toLocaleString()} entries)`,
    "",
    "| new frequencyRank | Flag / Tier | term | reading | tags | sample English glosses |",
    "| ---: | --- | --- | --- | --- | --- |",
    ...skippedAllRows,
    "",
  ];
  fs.writeFileSync(path.join(DATA_OUT_DIR, "skipped-pos.md"), skippedMdLines.join("\n"), "utf-8");

  // ── 7. Section B.3: Verb Coverage Audit ──────────────────────────────────
  const flattenedVerbEntries = rankedAllEntries.filter((e) => KOTOBA_VERB_POS_SET.has(e.posTags[0]));
  const flattenedVerbSourceIds = new Set(flattenedVerbEntries.map((e) => e.sourceId));
  const flattenedNonVsVerbSourceIds = new Set(
    flattenedVerbEntries.filter((e) => e.posTags[0] !== "vs").map((e) => e.sourceId)
  );
  const flattenedVsVerbSourceIds = new Set(
    flattenedVerbEntries.filter((e) => e.posTags[0] === "vs").map((e) => e.sourceId)
  );

  const pool20kVerbEntries = top20kInternal.filter((e) => KOTOBA_VERB_POS_SET.has(e.posTags[0]));
  const pool20kVerbSourceIds = new Set(pool20kVerbEntries.map((e) => e.sourceId));
  const starterVerbEntries = rankedAllEntries.filter(
    (e) => e._inStarter && KOTOBA_VERB_POS_SET.has(e.posTags[0])
  );
  const overflowVerbEntries = overflowInternal.filter((e) => KOTOBA_VERB_POS_SET.has(e.posTags[0]));

  const rawVerbTotal = rawVerbWordMeta.size;
  let rawNonVsVerbWords = 0;
  let rawVsVerbWords = 0;
  let rawBothNonVsAndVs = 0;
  for (const vm of rawVerbWordMeta.values()) {
    if (vm.hasNonVsVerb) rawNonVsVerbWords += 1;
    if (vm.hasVsVerb) rawVsVerbWords += 1;
    if (vm.hasNonVsVerb && vm.hasVsVerb) rawBothNonVsAndVs += 1;
  }

  // Classify every raw verb word that has NO flattened verb entry
  const missingVerbReasons = new Map();
  const droppedByFirstSenseRuleExamples = [];
  const droppedByVtViOnlyExamples = [];
  const droppedByEndingMismatchExamples = [];
  const droppedByUnmappedFirstSenseExamples = [];
  const droppedByIneligibleExamples = [];
  const droppedOtherExamples = [];

  for (const [sid, vm] of rawVerbWordMeta.entries()) {
    if (flattenedVerbSourceIds.has(sid)) continue;

    let category = "other";
    if (!vm.hasCommonKana) {
      category = "no-common-kana";
    } else if (vm.firstSenseOnlyModifiers) {
      category = "first-sense-vt-vi-only";
      droppedByVtViOnlyExamples.push(vm);
    } else if (
      vm.firstSenseMappedPos &&
      !KOTOBA_VERB_POS_SET.has(vm.firstSenseMappedPos) &&
      vm.hasNonVsVerb
    ) {
      category = "first-sense-nonverb-drops-later-verb-sense";
      droppedByFirstSenseRuleExamples.push(vm);
    } else if (
      vm.firstSenseMappedPos &&
      !KOTOBA_VERB_POS_SET.has(vm.firstSenseMappedPos) &&
      vm.hasVsVerb
    ) {
      // Has vs* (e.g. vs-i/vs-s/vs-c or vs on a sense not applicable to common pair, or derived vs failed ending/eligibility)
      const reasonsStr = Array.from(vm.dropReasons).join(";");
      if (reasonsStr.includes("ineligible-input")) {
        category = "derived-vs-failed-eligibility";
        droppedByIneligibleExamples.push(vm);
      } else if (reasonsStr.includes("pos-ending-mismatch")) {
        category = "derived-vs-ending-mismatch";
        droppedByEndingMismatchExamples.push(vm);
      } else {
        category = "later-sense-vs-not-emitted";
        droppedByFirstSenseRuleExamples.push(vm);
      }
    } else if (!vm.firstSenseMappedPos) {
      category = "first-sense-unmapped-pos";
      droppedByUnmappedFirstSenseExamples.push(vm);
    } else if (Array.from(vm.dropReasons).some((r) => r.startsWith("pos-ending-mismatch"))) {
      category = "verb-pos-ending-mismatch";
      droppedByEndingMismatchExamples.push(vm);
    } else if (vm.dropReasons.has("ineligible-input")) {
      category = "verb-failed-eligibility";
      droppedByIneligibleExamples.push(vm);
    } else {
      droppedOtherExamples.push(vm);
    }

    missingVerbReasons.set(category, (missingVerbReasons.get(category) ?? 0) + 1);
  }

  // Also check: raw words with non-`vs` verb (v1/v5/vk) in a LATER sense where sense 0 was NOT a verb
  // (even if sense 0 had `vs` so the word got a `vs` entry, the v1/v5/vk verb itself was dropped!)
  const droppedNonVsByFirstSenseRule = [];
  for (const [sid, vm] of rawVerbWordMeta.entries()) {
    if (vm.hasNonVsVerb && !flattenedNonVsVerbSourceIds.has(sid)) {
      if (vm.firstSenseMappedPos && !KOTOBA_VERB_POS_SET.has(vm.firstSenseMappedPos)) {
        droppedNonVsByFirstSenseRule.push(vm);
      }
    }
  }

  // Check if ANY sense in the entire raw dataset has ONLY vt/vi (no lexical POS)
  let totalSensesWithOnlyVtVi = 0;
  for (const w of words) {
    for (const s of w.sense || []) {
      const r = resolveSensePrimaryPos(s.partOfSpeech);
      if (r.onlyModifiers) totalSensesWithOnlyVtVi += 1;
    }
  }

  const verbCoverageAudit = {
    rawWordsWithAnyVerbTag: rawVerbTotal,
    rawWordsWithNonVsVerbTag: rawNonVsVerbWords,
    rawWordsWithVsTag: rawVsVerbWords,
    rawWordsWithBothNonVsAndVs: rawBothNonVsAndVs,
    rawWordsWithArchaicOrOtherVTagOnly: rawArchaicVerbWords.size,
    totalSensesWithOnlyVtVi,
    flattenedVerbEntriesTotal: flattenedVerbEntries.length,
    flattenedVerbDistinctSourceIds: flattenedVerbSourceIds.size,
    flattenedNonVsVerbDistinctSourceIds: flattenedNonVsVerbSourceIds.size,
    flattenedVsVerbDistinctSourceIds: flattenedVsVerbSourceIds.size,
    pool20kVerbEntriesTotal: pool20kVerbEntries.length,
    pool20kVerbDistinctSourceIds: pool20kVerbSourceIds.size,
    starterExcludedVerbEntries: starterVerbEntries.length,
    overflowVerbEntries: overflowVerbEntries.length,
    rawVerbWordsMissingFromFlattenedVerbs: rawVerbTotal - flattenedVerbSourceIds.size,
    missingVerbReasonCounts: Object.fromEntries(
      Array.from(missingVerbReasons.entries()).sort((a, b) => b[1] - a[1])
    ),
    droppedNonVsByFirstSenseRuleCount: droppedNonVsByFirstSenseRule.length,
    examplesFirstSenseDropsVerb: droppedByFirstSenseRuleExamples.slice(0, 15).map((v) => ({
      sourceId: v.sourceId,
      term: v.sampleTerm,
      reading: v.sampleReading,
      firstSenseRawPos: v.firstSenseRawPos,
      allVerbTags: v.allVerbTags,
    })),
    examplesUnmappedFirstSense: droppedByUnmappedFirstSenseExamples.slice(0, 10).map((v) => ({
      sourceId: v.sourceId,
      term: v.sampleTerm,
      reading: v.sampleReading,
      firstSenseRawPos: v.firstSenseRawPos,
      allVerbTags: v.allVerbTags,
    })),
    examplesEndingMismatch: droppedByEndingMismatchExamples.slice(0, 15).map((v) => ({
      sourceId: v.sourceId,
      term: v.sampleTerm,
      reading: v.sampleReading,
      firstSenseRawPos: v.firstSenseRawPos,
      allVerbTags: v.allVerbTags,
      reasons: Array.from(v.dropReasons),
    })),
    examplesIneligible: droppedByIneligibleExamples.slice(0, 10).map((v) => ({
      sourceId: v.sourceId,
      term: v.sampleTerm,
      reading: v.sampleReading,
      firstSenseRawPos: v.firstSenseRawPos,
      allVerbTags: v.allVerbTags,
    })),
    examplesOther: droppedOtherExamples.slice(0, 10).map((v) => ({
      sourceId: v.sourceId,
      term: v.sampleTerm,
      reading: v.sampleReading,
      firstSenseRawPos: v.firstSenseRawPos,
      allVerbTags: v.allVerbTags,
      reasons: Array.from(v.dropReasons),
    })),
  };

  // ── 8. Schema Check Against parseDictionaryPackFile ──────────────────────
  const schemaCheckSample = {
    ...buildPoolMeta(
      "kotoba-jmdict-core-1",
      "Kotoba JMdict Core 1 (Top 3,000 — Machine-Translated)",
      core1Entries.length
    ),
    entries: core1Entries.slice(0, 50).map((e) => ({
      term: e.term,
      reading: e.reading,
      partOfSpeech: e.partOfSpeech,
      posTags: e.posTags,
      englishGloss: e.englishGloss,
      frequencyRank: e.frequencyRank,
      reviewStatus: e.reviewStatus,
    })),
  };
  delete schemaCheckSample.metaSummary;
  const schemaCheck = dictCore.parseDictionaryPackFile(schemaCheckSample);

  // ── 9. Write Pool Files, Starter Ranks, Lookup & Reports ─────────────────
  const writePool = (fileName, packId, packName, entries) => {
    const payload = {
      ...buildPoolMeta(packId, packName, entries.length),
      sourceMeta: {
        sourceFile: path.basename(sourcePath),
        priorityXmlFile: xmlData.xmlFileName,
        jmdictVersion: source.version ?? null,
        dictDate: source.dictDate ?? null,
        hasExplicitPriorityTags: true,
        rankingMode: "jmdict-e-xml-real-priorities",
      },
      entries,
    };
    fs.writeFileSync(path.join(DATA_OUT_DIR, fileName), JSON.stringify(payload, null, 2) + "\n", "utf-8");
  };

  writePool("pool-core-1.json", "kotoba-jmdict-core-1", "Kotoba JMdict Core 1 (AI Unreviewed)", core1Entries);
  writePool("pool-core-2.json", "kotoba-jmdict-core-2", "Kotoba JMdict Core 2 (AI Unreviewed)", core2Entries);
  writePool("pool-core-3.json", "kotoba-jmdict-core-3", "Kotoba JMdict Core 3 (AI Unreviewed)", core3Entries);
  writePool(
    "pool-overflow.json",
    "kotoba-jmdict-overflow",
    "Kotoba JMdict Overflow (>20,000 — Untranslated)",
    overflowEntries
  );

  // Side file: starter-ranks.json (do NOT modify starter pack)
  fs.writeFileSync(
    path.join(DATA_OUT_DIR, "starter-ranks.json"),
    JSON.stringify(
      {
        note: "Real frequency ranks of kotoba-starter-v1.json entries inside the full flattened JMdict set (starter pack file itself is NOT modified).",
        starterPackTotalEntries: starterCount,
        matchedInFlattenedCount: starterRankRows.length,
        entries: starterRankRows,
      },
      null,
      2
    ) + "\n",
    "utf-8"
  );

  // Starter lookup (updated with new ranks)
  const starterMatched = rankedAllEntries.filter((e) => e._inStarter).map(stripInternal);
  fs.writeFileSync(
    path.join(DATA_OUT_DIR, "starter-jmdict-lookup.json"),
    JSON.stringify({ count: starterMatched.length, entries: starterMatched }, null, 2) + "\n",
    "utf-8"
  );

  const matchRatePct = words.length > 0 ? ((matchedEntSeqCount / words.length) * 100).toFixed(2) : "0.00";

  // Machine-readable audit summary for clean reporting
  const auditSummary = {
    sourceJson: path.basename(sourcePath),
    sourceXml: xmlData.xmlFileName,
    xmlTotalEntriesParsed: xmlData.totalEntriesParsed,
    xmlEntriesWithAnyPri: xmlData.entriesWithAnyPri,
    xmlEntriesWithNfPri: xmlData.entriesWithNfPri,
    join: {
      jmdictSimplifiedWords: words.length,
      matchedEntSeqCount,
      unmatchedCount: unmatchedEntSeqIds.length,
      matchRatePct: Number(matchRatePct),
      unmatchedEntSeqIds,
      matchedWordsWithAnyPri,
      matchedWordsWithNf,
    },
    counts: {
      flattenedAllTotal: rankedAllEntries.length,
      flattenedWithNf: flattenedWithNfCount,
      starterOverlapExcluded: excludedStarterOverlapCount,
      nonStarterPoolTotal: rankedPoolInternal.length,
      nonStarterAllWithNf: nonStarterAllWithNfCount,
      core1: core1Entries.length,
      core2: core2Entries.length,
      core3: core3Entries.length,
      pool20kWithNf: pool20kWithNfCount,
      overflow: overflowEntries.length,
      derivedSuruVerbCount,
      oldIdRankTop3kOverlap: oldTop3kOverlapCount,
    },
    tierBreakdowns: {
      fullFlattened: fullTierBreakdown,
      pool20k: pool20kTierBreakdown,
      top500Full: top500FullTierBreakdown,
      top500Pool: top500PoolTierBreakdown,
    },
    top500PosBreakdowns: {
      top500Full: top500FullPosBreakdown,
      top500Pool: top500PoolPosBreakdown,
    },
    top50Full: top50Full.map((e) => ({
      rank: e.frequencyRank,
      term: e.term,
      reading: e.reading,
      pos: e.posTags[0],
      tier: e._tier,
      nf: e._nfNum ? `nf${String(e._nfNum).padStart(2, "0")}` : null,
      priorities: e._priorities,
      inStarter: e._inStarter,
    })),
    around3000Pool: around3000Pool.map((e) => ({
      poolPos: e.poolPos,
      globalRank: e.frequencyRank,
      term: e.term,
      reading: e.reading,
      pos: e.posTags[0],
      tier: e._tier,
      nf: e._nfNum ? `nf${String(e._nfNum).padStart(2, "0")}` : null,
      priorities: e._priorities,
    })),
    around10000Pool: around10000Pool.map((e) => ({
      poolPos: e.poolPos,
      globalRank: e.frequencyRank,
      term: e.term,
      reading: e.reading,
      pos: e.posTags[0],
      tier: e._tier,
      nf: e._nfNum ? `nf${String(e._nfNum).padStart(2, "0")}` : null,
      priorities: e._priorities,
    })),
    skippedPos: {
      uniquePairs: rankedSkippedPos.length,
      rawSkipEvents: skippedNoMappedPosCount,
      top5000HighlightedCount: top5000HighlightedSkipped.length,
      top5000HighlightedByTag,
      top25HighlightedPreview: top5000HighlightedSkipped.slice(0, 25).map((e) => ({
        rank: e.frequencyRank,
        term: e.term,
        reading: e.reading,
        tags: e.tags,
        gloss: e.englishGloss[0] ?? "",
      })),
    },
    verbCoverageAudit,
    schemaCheckOk: schemaCheck.ok,
  };

  fs.writeFileSync(
    path.join(DATA_OUT_DIR, "phase15-audit.json"),
    JSON.stringify(auditSummary, null, 2) + "\n",
    "utf-8"
  );

  // ── 10. Write Updated data-out/prep-report.md ────────────────────────────
  const formatEntryTableRow = (posCol, e) =>
    `| ${posCol} | ${e.frequencyRank.toLocaleString()} | ${escapeMdCell(e.term)} | ${escapeMdCell(e.reading)} | \`${e.posTags[0]}\` | Tier ${e._tier}${e._nfNum ? ` (nf${String(e._nfNum).padStart(2, "0")})` : ""} | ${e._priorities.join(", ") || "-"} | ${e._inStarter ? "STARTER" : "-"} |`;

  const reportLines = [
    "# JMdict Common -> Kotoba Pack Prep Report (Phase 1.5 — Real Frequency Ranking & POS Audit)",
    "",
    `- **jmdict-simplified source:** \`data-src/${path.basename(sourcePath)}\` (version \`${source.version ?? "?"}\`, dictDate \`${source.dictDate ?? "?"}\`)`,
    `- **Raw JMdict XML priorities source:** \`data-src/${xmlData.xmlFileName}\` (${xmlData.totalEntriesParsed.toLocaleString()} XML entries parsed)`,
    `- **\`ent_seq\` join match rate:** **${matchedEntSeqCount.toLocaleString()} / ${words.length.toLocaleString()} (${matchRatePct}%)** — unmatched: **${unmatchedEntSeqIds.length}**`,
    `- **Starter pack baseline:** \`public/dictionaries/kotoba-starter-v1.json\` (${starterCount} entries; ranks exported to \`data-out/starter-ranks.json\`, starter pack untouched)`,
    "",
    "## 1. Real Priority Coverage & Pool Counts",
    "",
    "| Metric | Count |",
    "| --- | ---: |",
    `| Raw JMdict-simplified entries matched to \`JMdict_e\` | ${matchedEntSeqCount.toLocaleString()} / ${words.length.toLocaleString()} (${matchRatePct}%) |`,
    `| Matched raw words with an \`nfXX\` tag | ${matchedWordsWithNf.toLocaleString()} |`,
    `| Full flattened entries (incl. starter) | ${rankedAllEntries.length.toLocaleString()} |`,
    `| Full flattened entries with an \`nfXX\` tag | ${flattenedWithNfCount.toLocaleString()} |`,
    `| Starter-pack overlap (ranked in \`starter-ranks.json\`, excluded from pools) | ${excludedStarterOverlapCount.toLocaleString()} |`,
    `| Non-starter pool total | ${rankedPoolInternal.length.toLocaleString()} |`,
    `| **\`pool-core-1.json\` (pool #1–3,000)** | **${core1Entries.length.toLocaleString()}** |`,
    `| **\`pool-core-2.json\` (pool #3,001–10,000)** | **${core2Entries.length.toLocaleString()}** |`,
    `| **\`pool-core-3.json\` (pool #10,001–20,000)** | **${core3Entries.length.toLocaleString()}** |`,
    `| Top 20,000 pool entries with an \`nfXX\` tag | ${pool20kWithNfCount.toLocaleString()} |`,
    `| **\`pool-overflow.json\` (>20,000 untranslated)** | **${overflowEntries.length.toLocaleString()}** |`,
    `| **Overlap: old ID-rank top 3,000 vs new real-rank top 3,000** | **${oldTop3kOverlapCount !== null ? `${oldTop3kOverlapCount.toLocaleString()} / 3,000` : "N/A"}** |`,
    "",
    "## 2. Top 50 Most Frequent Entries (Full Flattened Set)",
    "",
    "| # | Global Rank | term | reading | POS | Tier / nf | Raw Priorities | Starter |",
    "| ---: | ---: | --- | --- | --- | --- | --- | --- |",
    ...top50Full.map((e, i) => formatEntryTableRow(i + 1, e)),
    "",
    "## 3. Pool Boundary Spot-Check: Around Position 3,000 (`core-1` / `core-2` cutoff)",
    "",
    "| Pool Pos | Global Rank | term | reading | POS | Tier / nf | Raw Priorities | Starter |",
    "| ---: | ---: | --- | --- | --- | --- | --- | --- |",
    ...around3000Pool.map((e) => formatEntryTableRow(e.poolPos.toLocaleString(), e)),
    "",
    "## 4. Pool Boundary Spot-Check: Around Position 10,000 (`core-2` / `core-3` cutoff)",
    "",
    "| Pool Pos | Global Rank | term | reading | POS | Tier / nf | Raw Priorities | Starter |",
    "| ---: | ---: | --- | --- | --- | --- | --- | --- |",
    ...around10000Pool.map((e) => formatEntryTableRow(e.poolPos.toLocaleString(), e)),
    "",
    "## 5. Top 500 Breakdown (POS & Tier)",
    "",
    "### Top 500 (Full Flattened Set) — Tier Breakdown",
    "",
    "| Tier | Count |",
    "| --- | ---: |",
    ...Object.entries(top500FullTierBreakdown).map(([k, v]) => `| ${k} | ${v} |`),
    "",
    "### Top 500 (Full Flattened Set) — POS Breakdown",
    "",
    "| Kotoba POS | Count |",
    "| --- | ---: |",
    ...Object.entries(top500FullPosBreakdown).map(([k, v]) => `| \`${k}\` | ${v} |`),
    "",
    "### Top 500 (Non-Starter Pool) — POS Breakdown",
    "",
    "| Kotoba POS | Count |",
    "| --- | ---: |",
    ...Object.entries(top500PoolPosBreakdown).map(([k, v]) => `| \`${k}\` | ${v} |`),
    "",
    "## 6. Verb Coverage Audit (Section B.3)",
    "",
    "| Metric | Count |",
    "| --- | ---: |",
    `| Raw JMdict words with ANY verb tag (\`v1*\`, \`v5*\`, \`vk\`, \`vs*\`) in any sense | ${verbCoverageAudit.rawWordsWithAnyVerbTag.toLocaleString()} |`,
    `| — with non-\`vs\` verb tag (\`v1*\`, \`v5*\`, \`vk\`) | ${verbCoverageAudit.rawWordsWithNonVsVerbTag.toLocaleString()} |`,
    `| — with \`vs*\` tag (\`vs\`, \`vs-i\`, \`vs-s\`, \`vs-c\`) | ${verbCoverageAudit.rawWordsWithVsTag.toLocaleString()} |`,
    `| Flattened entries with mapped verb POS (full flattened set) | ${verbCoverageAudit.flattenedVerbEntriesTotal.toLocaleString()} (${verbCoverageAudit.flattenedVerbDistinctSourceIds.toLocaleString()} distinct raw words) |`,
    `| Pool top-20,000 entries with mapped verb POS | ${verbCoverageAudit.pool20kVerbEntriesTotal.toLocaleString()} (${verbCoverageAudit.pool20kVerbDistinctSourceIds.toLocaleString()} distinct raw words) |`,
    `| Raw verb words missing from flattened verb entries | ${verbCoverageAudit.rawVerbWordsMissingFromFlattenedVerbs.toLocaleString()} |`,
    `| Senses with ONLY \`vt\`/\`vi\` (no lexical POS) across entire dataset | ${verbCoverageAudit.totalSensesWithOnlyVtVi.toLocaleString()} |`,
    "",
    "### Missing Verb Word Breakdown",
    "",
    "| Drop Reason | Raw Words |",
    "| --- | ---: |",
    ...Object.entries(verbCoverageAudit.missingVerbReasonCounts).map(
      ([reason, cnt]) => `| \`${reason}\` | ${cnt.toLocaleString()} |`
    ),
    "",
    "## 7. Skipped-POS Summary (Full Table in `data-out/skipped-pos.md`)",
    "",
    `- Unique skipped \`(term, reading)\` pairs: **${rankedSkippedPos.length.toLocaleString()}**`,
    `- Highlighted (\`prt\`, \`adj-pn\`, \`aux\`, \`aux-v\`, \`cop\`, \`pref\`, \`suf\`) in Top 5,000: **${top5000HighlightedSkipped.length.toLocaleString()}**`,
    `- Schema validation via \`parseDictionaryPackFile\`: **${schemaCheck.ok ? "PASS" : `FAIL: ${schemaCheck.error}`}**`,
    "",
  ];

  fs.writeFileSync(path.join(DATA_OUT_DIR, "prep-report.md"), reportLines.join("\n"), "utf-8");

  console.log(`[pack:prep] ent_seq join: ${matchedEntSeqCount}/${words.length} (${matchRatePct}%), unmatched=${unmatchedEntSeqIds.length}`);
  console.log(
    `[pack:prep] nfXX entries: rawWords=${matchedWordsWithNf}, flattenedAll=${flattenedWithNfCount}, pool20k=${pool20kWithNfCount}`
  );
  console.log(
    `[pack:prep] pools: core-1=${core1Entries.length}, core-2=${core2Entries.length}, core-3=${core3Entries.length}, overflow=${overflowEntries.length} | oldTop3kOverlap=${oldTop3kOverlapCount}`
  );
  console.log(
    `[pack:prep] skipped-pos: unique=${rankedSkippedPos.length}, top5000Highlighted=${top5000HighlightedSkipped.length}`
  );
  console.log(
    `[pack:prep] verbs: rawWords=${verbCoverageAudit.rawWordsWithAnyVerbTag}, flattenedEntries=${verbCoverageAudit.flattenedVerbEntriesTotal} (${verbCoverageAudit.flattenedVerbDistinctSourceIds} words), pool20k=${verbCoverageAudit.pool20kVerbEntriesTotal} (${verbCoverageAudit.pool20kVerbDistinctSourceIds} words), missingRawVerbWords=${verbCoverageAudit.rawVerbWordsMissingFromFlattenedVerbs}`
  );
  console.log(`[pack:prep] schemaCheck=${schemaCheck.ok ? "PASS" : `FAIL: ${schemaCheck.error}`}`);
}

main();
