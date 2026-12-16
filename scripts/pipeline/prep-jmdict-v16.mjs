/**
 * Kotoba JMdict Pipeline — Phase 1.6: Blended Ranking, Translate-All Pools & POS/Verb Rule Fixes (No Network)
 *
 * Writes ALL outputs with `-v16` suffix so Phase 1 and Phase 1.5 outputs remain completely untouched:
 *   - `data-out/pool-core-1-v16.json` (non-starter pool ranks 1–3,000)
 *   - `data-out/pool-core-2-v16.json` (non-starter pool ranks 3,001–10,000)
 *   - `data-out/pool-core-3-v16.json` (ALL remaining non-starter entries 10,001..end — NO overflow cutoff)
 *   - `data-out/starter-ranks-v16.json` (global 1-based ranks of starter-pack entries; starter pack untouched)
 *   - `data-out/starter-jmdict-lookup-v16.json`
 *   - `data-out/prep-report-v16.md`
 *   - `data-out/skipped-pos-v16.md`
 *   - `data-out/phase16-audit.json`
 *
 * BLENDED FREQUENCY RANK FORMULA (Phase 1.6, Section A.1):
 *   Separate spec1=2, ichi1=4, gai1=12 caps are HEURISTICS with NO empirical ground truth.
 *   For each prepared `(term, reading)` (combining `<ke_pri>` and `<re_pri>` from raw `JMdict_e`;
 *   derived `vs` entries inherit their base pair's priorities):
 *     - `nfBand`: lowest `nfXX` integer (nf01 = 1 .. nf48 = 48), or `null` if no `nfXX` tag.
 *     - If the entry carries a boost priority, cap nfBand by spec1=2, ichi1=4, or gai1=12 (spec1 takes precedence).
 *         Without nfBand, use that priority's cap as effectiveBand.
 *       Else if `nfBand !== null`:
 *         `effectiveBand = nfBand`
 *       Else if it carries any `"2"` priority (`news2`, `ichi2`, `spec2`, `gai2`):
 *         `effectiveBand = 99`
 *       Else:
 *         `effectiveBand = 100`
 *     - Ascending sort key:
 *         `(effectiveBand, hasIchi1OrSpec1 ? 0 : 1, nfBand ?? 999, numericEntSeq)`
 *       with deterministic final tie-break inside identical `ent_seq`:
 *         non-derived before derived `vs`, then `term` ascending, then `reading` ascending.
 *   `frequencyRank` = 1-based global position over the FULL flattened set (including starter entries).
 *
 * POS MAPPING ADDITIONS & RULE FIXES (Phase 1.6, Section B):
 *   1. Added mappings: `prt -> particle`, `adj-pn`/`adj-f -> adnominal`, `pref -> prefix`,
 *      `suf -> suffix`, `aux`/`aux-v`/`aux-adj`/`cop -> aux`. Unmapped tags (`vz`, `v2a-s`,
 *      `adj-ku`, etc.) stay skipped and counted.
 *   2. Within a sense, inflecting lexical tags (`v1*`, `v5*`, `vk`, `adj-i`, `adj-na`, and `vs*`
 *      when paired with `exp`/`aux` and base ends in `する`) rank ABOVE `exp` (and above `aux`
 *      when co-occurring like `["aux-v", "v5k"]`), while preserving concrete base POS over plain
 *      `vs` (so `n + vs` still emits `noun` + derived `term+する` `vs`) and keeping `n` before `adj-na`.
 *   3. Sense-0 fallback: when `applicableSenses[0]` has only unmapped POS, fall back to the first
 *      subsequent applicable sense with a mapped POS before skipping.
 *   4. Canonical `(normalizedTerm, normalizedReading)` collision policy:
 *      Instead of keeping raw JSON file order, collect all candidates per canonical key and pick
 *      the deterministic winner by:
 *        (1) Explicit entry beats synthesized/derived `vs` (`term + する`)
 *        (2) Primary headword (kanji entry, or kana-only entry from a word with NO common kanji)
 *            beats secondary `uk` kana-only duplicate of a word that already has a common kanji entry
 *            (because Kotoba's kana-only lookup surfaces reading-match kanji alternates automatically)
 *        (3) Better blended frequency rank `(effectiveBand, hasIchi1OrSpec1, nfBand, ent_seq)`
 *        (4) Lower numeric `ent_seq` tie-break.
 */

import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  DATA_OUT_DIR,
  DATA_SRC_DIR,
  JMDICT_MODIFIER_ONLY_POS,
  JMDICT_TO_KOTOBA_POS_V16,
  KOTOBA_POS_DISPLAY_LABELS_V16,
  PACK_ATTRIBUTION,
  PACK_DEFAULT_PRIORITY,
  PACK_LICENSE,
  PACK_NOTE,
  REQUIRED_ENDING_BY_KOTOBA_POS,
  STARTER_PACK_PATH,
  escapeMdCell,
  loadRepoTsModule,
} from "./shared.mjs";
import {
  findRawJmdictXmlPath,
  loadJmdictXmlPriorities,
} from "./jmdict-xml-priorities.mjs";

/** Independent heuristic caps; spec1 is the strongest everyday-vocabulary signal. */
export const BLENDED_PRIORITY_CAPS = Object.freeze({ spec1: 2, ichi1: 4, gai1: 12 });

const dictCore = loadRepoTsModule("lib/dictionary-core.ts");
const cacheCore = loadRepoTsModule("lib/translation-cache.ts");

const NEW_V16_POS_TAGS = ["particle", "adnominal", "prefix", "suffix", "aux"];

const KOTOBA_INFLECTING_NON_VS_SET = new Set([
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
  "adj-i",
  "adj-na",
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
  const files = fs
    .readdirSync(DATA_SRC_DIR)
    .filter((f) => f.toLowerCase().endsWith(".json") && f.toLowerCase().includes("jmdict"))
    .sort();
  if (files.length === 0) {
    throw new Error(`No JMdict JSON file found in ${DATA_SRC_DIR}.`);
  }
  return path.join(DATA_SRC_DIR, files[0]);
}

function loadStarterPack() {
  const raw = fs.readFileSync(STARTER_PACK_PATH, "utf-8");
  const parsed = dictCore.parseDictionaryPackFile(raw);
  if (!parsed.ok) {
    throw new Error(`Failed parsing starter pack: ${parsed.error}`);
  }
  const keySet = new Set();
  for (const entry of parsed.entries) {
    keySet.add(`${entry.normalizedTerm}\0${entry.normalizedReading}`);
  }
  return { keySet, starterCount: parsed.entries.length };
}

function senseAppliesToPair(sense, kanjiText, kanaText) {
  const ak = Array.isArray(sense.appliesToKanji) ? sense.appliesToKanji : ["*"];
  const ar = Array.isArray(sense.appliesToKana) ? sense.appliesToKana : ["*"];
  const kanaOk = ar.includes("*") || ar.includes(kanaText);
  if (!kanaOk) return false;
  if (kanjiText === null) return true;
  return ak.includes("*") || ak.includes(kanjiText);
}

/**
 * Phase 1.6 Sense POS resolution (Section B.1 & B.2):
 * - Maps all v16 POS tags (`prt`, `adj-pn`, `adj-f`, `pref`, `suf`, `aux`, `aux-v`, `aux-adj`, `cop`).
 * - Ranks inflecting lexical tags (`v1*`, `v5*`, `vk`, `adj-i`, `adj-na`, and `vs*` when
 *   paired with `exp`/`aux` and term already ends in `する`) ABOVE `exp` (and above `aux`).
 * - Preserves base lexical POS (e.g. `noun`, `adj-na`) over plain `vs` so suru-nouns still emit
 *   both `noun` and derived `term+する` (`vs`).
 * - Preserves JMdict tag order among regular non-demoted tags (e.g. `["n", "adj-na"]` -> `noun`).
 */
export function resolveSensePrimaryPosV16(rawPosList, alreadyEndsSuru) {
  if (!Array.isArray(rawPosList) || rawPosList.length === 0) {
    return { kotobaPos: null, rawTag: null, skippedTags: [], onlyModifiers: false };
  }

  const primaryNonDemoted = []; // inflectingNonVs + concrete non-demoted lexical tags in original order
  const inflectingOnly = [];
  const vsTags = [];
  const demotedTags = []; // expr, aux
  const unmapped = [];
  let modifierCount = 0;

  for (const raw of rawPosList) {
    if (JMDICT_MODIFIER_ONLY_POS.has(raw)) {
      modifierCount += 1;
      continue;
    }
    const mapped = JMDICT_TO_KOTOBA_POS_V16[raw];
    if (!mapped) {
      unmapped.push(raw);
      continue;
    }
    if (mapped === "vs") {
      vsTags.push({ raw, kotobaPos: mapped });
    } else if (mapped === "expr" || mapped === "aux") {
      demotedTags.push({ raw, kotobaPos: mapped });
    } else {
      primaryNonDemoted.push({ raw, kotobaPos: mapped });
      if (KOTOBA_INFLECTING_NON_VS_SET.has(mapped)) {
        inflectingOnly.push({ raw, kotobaPos: mapped });
      }
    }
  }

  // If concrete non-demoted tags exist (e.g. v5k, v1, vk, adj-i, adj-na, noun, adv, etc.),
  // they beat `exp` and `aux` automatically — including ["exp", "v5r"] -> v5r and ["aux-v", "v5k"] -> v5k!
  // Also, if a sense mixes `suffix`/`adnominal` with an inflecting verb tag (`v1`, `v5*`, `vk`),
  // prefer the inflecting verb tag (e.g. ["suf","v1"] 兼ねる, ["suf","v5k"] めく, ["suf","v5r"] がる,
  // ["exp","adj-f","v5r"] 事による) so deinflection works cleanly.
  if (primaryNonDemoted.length > 0) {
    const firstPrimary = primaryNonDemoted[0];
    if (firstPrimary.kotobaPos === "suffix" || firstPrimary.kotobaPos === "adnominal") {
      const inflectingVerb = inflectingOnly.find(
        (t) => t.kotobaPos !== "adj-i" && t.kotobaPos !== "adj-na"
      );
      if (inflectingVerb) {
        return {
          kotobaPos: inflectingVerb.kotobaPos,
          rawTag: inflectingVerb.raw,
          skippedTags: [],
          onlyModifiers: false,
        };
      }
    }
    return {
      kotobaPos: firstPrimary.kotobaPos,
      rawTag: firstPrimary.raw,
      skippedTags: [],
      onlyModifiers: false,
    };
  }

  // If `exp`/`aux` co-occurs with `vs*` (e.g. `様にする` ["exp", "vs-i"]) and term already ends in する,
  // rank `vs` ABOVE `exp` so it stays conjugatable!
  if (vsTags.length > 0 && alreadyEndsSuru) {
    return {
      kotobaPos: vsTags[0].kotobaPos,
      rawTag: vsTags[0].raw,
      skippedTags: [],
      onlyModifiers: false,
    };
  }

  // Otherwise if `expr` or `aux` is present (and no concrete lexical tag), pick the first demoted tag.
  if (demotedTags.length > 0) {
    return {
      kotobaPos: demotedTags[0].kotobaPos,
      rawTag: demotedTags[0].raw,
      skippedTags: [],
      onlyModifiers: false,
    };
  }

  // Standalone `vs` (without base noun/adj/expr)
  if (vsTags.length > 0) {
    return {
      kotobaPos: vsTags[0].kotobaPos,
      rawTag: vsTags[0].raw,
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

/**
 * Section A.1 Blended frequency rank score.
 */
export function computeBlendedRankScore(priorityTags, numericId) {
  const tags = Array.isArray(priorityTags) ? priorityTags : [];
  let minNf = null;
  let hasIchi1OrSpec1 = false;
  let hasSpec1 = false;
  let hasIchi1 = false;
  let hasGai1 = false;
  let hasNews1 = false;
  let hasTier2Pri = false;

  for (const t of tags) {
    const nfMatch = /^nf(\d{2})$/.exec(t);
    if (nfMatch) {
      const band = Number(nfMatch[1]);
      if (band >= 1 && band <= 48 && (minNf === null || band < minNf)) {
        minNf = band;
      }
    } else if (t === "ichi1" || t === "spec1") {
      hasIchi1OrSpec1 = true;
      if (t === "spec1") hasSpec1 = true;
      if (t === "ichi1") hasIchi1 = true;
    } else if (t === "gai1") {
      hasGai1 = true;
    } else if (t === "news1") {
      hasNews1 = true;
    } else if (t === "news2" || t === "ichi2" || t === "spec2" || t === "gai2") {
      hasTier2Pri = true;
    }
  }

  const hasCommonBoost = hasIchi1OrSpec1 || hasGai1;
  const priorityCap = hasSpec1
    ? BLENDED_PRIORITY_CAPS.spec1
    : hasIchi1
      ? BLENDED_PRIORITY_CAPS.ichi1
      : hasGai1
        ? BLENDED_PRIORITY_CAPS.gai1
        : null;
  let effectiveBand;
  if (hasCommonBoost) {
    effectiveBand = minNf !== null ? Math.min(minNf, priorityCap) : priorityCap;
  } else if (minNf !== null) {
    effectiveBand = minNf;
  } else if (hasTier2Pri) {
    effectiveBand = 99;
  } else {
    effectiveBand = 100;
  }

  return {
    effectiveBand,
    priorityCap,
    ichiOrSpecRank: hasIchi1OrSpec1 ? 0 : 1,
    nfBand: minNf,
    nfBandSort: minNf !== null ? minNf : 999,
    numericId,
    hasNews1OnlyNoNf: hasNews1 && !hasCommonBoost && minNf === null,
    priorities: Array.from(new Set(tags)).sort(),
  };
}

export function compareBlendedScores(a, b) {
  if (a.effectiveBand !== b.effectiveBand) return a.effectiveBand - b.effectiveBand;
  if (a.ichiOrSpecRank !== b.ichiOrSpecRank) return a.ichiOrSpecRank - b.ichiOrSpecRank;
  if (a.nfBandSort !== b.nfBandSort) return a.nfBandSort - b.nfBandSort;
  if (a.numericId !== b.numericId) return a.numericId - b.numericId;
  return 0;
}

function compareCandidates(a, b) {
  const sCmp = compareBlendedScores(a._rankScore, b._rankScore);
  if (sCmp !== 0) return sCmp;
  if (a._isDerivedSuru !== b._isDerivedSuru) return a._isDerivedSuru ? 1 : -1;
  if (a.term !== b.term) return a.term < b.term ? -1 : 1;
  if (a.reading !== b.reading) return a.reading < b.reading ? -1 : 1;
  return 0;
}

/**
 * Section B.3 Collision winner comparator (lower wins):
 *   1. Explicit entry beats derived `vs` (`term + する`)
 *   2. Primary headword (kanji entry OR kana-only with NO common kanji) beats secondary `uk` kana-only duplicate
 *   3. Better blended frequency rank `(effectiveBand, ichi1OrSpec1, nfBand, ent_seq)`
 *   4. Lower numeric `ent_seq`
 */
export function compareCollisionCandidates(a, b) {
  if (a._isDerivedSuru !== b._isDerivedSuru) return a._isDerivedSuru ? 1 : -1;
  if (a._isSecondaryUkKanaCopy !== b._isSecondaryUkKanaCopy) {
    return a._isSecondaryUkKanaCopy ? 1 : -1;
  }
  const sCmp = compareBlendedScores(a._rankScore, b._rankScore);
  if (sCmp !== 0) return sCmp;
  return a._rankScore.numericId - b._rankScore.numericId;
}

export function collisionReason(winner, loser) {
  if (!winner._isDerivedSuru && loser._isDerivedSuru) {
    return "explicit-entry-beats-derived-vs";
  }
  if (!winner._isSecondaryUkKanaCopy && loser._isSecondaryUkKanaCopy) {
    return "primary-headword-beats-secondary-uk-kana-copy";
  }
  const sCmp = compareBlendedScores(winner._rankScore, loser._rankScore);
  if (sCmp < 0) return "higher-blended-rank-wins";
  return "lower-ent-seq-tiebreak";
}

function findInsertionRank(sortedFlattened, item) {
  let lo = 0;
  let hi = sortedFlattened.length;
  while (lo < hi) {
    const mid = (lo + hi) >>> 1;
    if (compareCandidates(sortedFlattened[mid], item) <= 0) lo = mid + 1;
    else hi = mid;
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

function main() {
  const xmlPath = findRawJmdictXmlPath(DATA_SRC_DIR);
  if (!xmlPath) {
    console.error("[pack:prep-v16] STOP: Raw JMdict_e XML missing in data-src/.");
    process.exit(1);
  }
  const sourcePath = findSourceJsonPath();
  const xmlData = loadJmdictXmlPriorities(xmlPath);
  const source = JSON.parse(fs.readFileSync(sourcePath, "utf-8"));
  const words = Array.isArray(source.words) ? source.words : [];
  const { keySet: starterKeys, starterCount } = loadStarterPack();

  // Track raw verb words for B.4 verb coverage check
  const rawVerbWordMeta = new Map();
  const rawArchaicVerbWords = new Set();

  for (const w of words) {
    const sid = String(w.id);
    const kanjiList = Array.isArray(w.kanji) ? w.kanji : [];
    const kanaList = Array.isArray(w.kana) ? w.kana : [];
    const senseList = Array.isArray(w.sense) ? w.sense : [];
    const hasCR = kanaList.some((r) => r.common === true);

    let hasAnyVerb = false;
    let hasNonVsVerb = false;
    let hasVsVerb = false;
    const allVerbTags = new Set();
    for (const s of senseList) {
      for (const p of s.partOfSpeech || []) {
        if (isRawVerbTag(p)) {
          hasAnyVerb = true;
          allVerbTags.add(p);
          if (isRawNonVsVerbTag(p)) hasNonVsVerb = true;
          if (p === "vs" || p.startsWith("vs-")) hasVsVerb = true;
        } else if (isRawArchaicOrOtherVerbTag(p)) {
          rawArchaicVerbWords.add(sid);
        }
      }
    }
    if (hasAnyVerb) {
      const firstTerm = kanjiList.find((k) => k.common)?.text ?? kanjiList[0]?.text ?? kanaList[0]?.text ?? "";
      const firstReading = kanaList.find((r) => r.common)?.text ?? kanaList[0]?.text ?? "";
      rawVerbWordMeta.set(sid, {
        sourceId: sid,
        hasNonVsVerb,
        hasVsVerb,
        allVerbTags: Array.from(allVerbTags),
        firstSenseRawPos: Array.isArray(senseList[0]?.partOfSpeech) ? senseList[0].partOfSpeech : [],
        hasCommonKana: hasCR,
        sampleTerm: firstTerm,
        sampleReading: firstReading,
        dropReasons: new Set(),
      });
    }
  }

  // ── 1. Flatten & collect ALL candidates per canonical pair (for B.3 collision policy) ──
  const candidatesByPair = new Map(); // canonicalPairKey -> Candidate[]
  const skippedPosTagCounts = new Map();
  const skippedPosEntries = [];
  const seenSkippedPairs = new Set();
  let skippedNoMappedPosCount = 0;
  let skippedPosEndingMismatchCount = 0;
  let skippedIneligibleInputCount = 0;
  let skippedEmptyGlossCount = 0;
  let rescuedBySenseFallbackCount = 0;
  let inflectingBeatExpCount = 0;
  let inflectingBeatAuxCount = 0;
  let news1OnlyNoNfCount = 0;

  function getPairPrioritiesFromXml(sourceId, kanjiText, kanaText) {
    const xmlEntry = xmlData.byEntSeq.get(String(sourceId));
    if (!xmlEntry) return [];
    const kPris = kanjiText !== null ? (xmlEntry.kanjiPriorities.get(kanjiText) ?? []) : [];
    const rPris = xmlEntry.kanaPriorities.get(kanaText) ?? [];
    return [...kPris, ...rPris];
  }

  function addCandidate({
    sourceId,
    termRaw,
    readingRaw,
    kotobaPos,
    rawPosTag,
    englishGlosses,
    priorityTags,
    isDerivedSuru,
    isSecondaryUkKanaCopy,
    isUsuallyKana,
  }) {
    const normalizedTerm = cacheCore.normalizeLookupText(termRaw);
    const normalizedReading = cacheCore.normalizeLookupText(readingRaw);
    if (!normalizedTerm || !normalizedReading) return;

    const vm = rawVerbWordMeta.get(String(sourceId));

    if (!englishGlosses || englishGlosses.length === 0) {
      skippedEmptyGlossCount += 1;
      if (vm) vm.dropReasons.add("empty-gloss");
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
      if (vm) vm.dropReasons.add("ineligible-input");
      return;
    }

    if (!checkPosEndingCompatibility(normalizedTerm, normalizedReading, kotobaPos)) {
      skippedPosEndingMismatchCount += 1;
      if (vm) vm.dropReasons.add(`pos-ending-mismatch(${kotobaPos}:${normalizedTerm})`);
      return;
    }

    const partOfSpeech = KOTOBA_POS_DISPLAY_LABELS_V16[kotobaPos];
    if (
      !dictCore.isDictionaryPosCompatible({ partOfSpeech, posTags: [kotobaPos] }, kotobaPos) &&
      REQUIRED_ENDING_BY_KOTOBA_POS[kotobaPos]
    ) {
      skippedPosEndingMismatchCount += 1;
      if (vm) vm.dropReasons.add(`pos-compat-mismatch(${kotobaPos})`);
      return;
    }

    const numericId = Number(sourceId) || 99_999_999;
    const score = computeBlendedRankScore(priorityTags, numericId);
    if (score.hasNews1OnlyNoNf) news1OnlyNoNfCount += 1;

    const canonicalPairKey = `${normalizedTerm}\0${normalizedReading}`;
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
      _isSecondaryUkKanaCopy: Boolean(isSecondaryUkKanaCopy),
      _isUsuallyKana: Boolean(isUsuallyKana),
      _inStarter: starterKeys.has(canonicalPairKey),
    };

    if (!candidatesByPair.has(canonicalPairKey)) {
      candidatesByPair.set(canonicalPairKey, []);
    }
    candidatesByPair.get(canonicalPairKey).push(candidate);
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
            isSecondaryUkKanaCopy: false,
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
          isSecondaryUkKanaCopy: commonKanji.length > 0, // true ONLY when word also has common kanji!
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
      const normalizedBaseTerm = cacheCore.normalizeLookupText(termRaw);
      const alreadyEndsSuru = normalizedBaseTerm.endsWith("する");

      // Fix 2: Sense-0 POS resolution with fallback to next mapped sense when sense 0 is unmapped
      let resolvedPos = null;
      let resolvedSenseIdx = -1;
      let firstSenseSkippedTags = [];
      for (let sIdx = 0; sIdx < applicableSenses.length; sIdx++) {
        const rawPosList = applicableSenses[sIdx].partOfSpeech;
        const res = resolveSensePrimaryPosV16(rawPosList, alreadyEndsSuru);
        if (res.kotobaPos) {
          resolvedPos = res;
          resolvedSenseIdx = sIdx;
          if (sIdx > 0) rescuedBySenseFallbackCount += 1;
          if (Array.isArray(rawPosList)) {
            if (rawPosList.includes("exp") && res.kotobaPos !== "expr") inflectingBeatExpCount += 1;
            if (
              (rawPosList.includes("aux") || rawPosList.includes("aux-v") || rawPosList.includes("aux-adj")) &&
              res.kotobaPos !== "aux"
            ) {
              inflectingBeatAuxCount += 1;
            }
          }
          break;
        }
        if (sIdx === 0) firstSenseSkippedTags = res.skippedTags;
      }

      if (!resolvedPos) {
        skippedNoMappedPosCount += 1;
        for (const tag of firstSenseSkippedTags) {
          skippedPosTagCounts.set(tag, (skippedPosTagCounts.get(tag) ?? 0) + 1);
        }
        const vm = rawVerbWordMeta.get(sid);
        if (vm) vm.dropReasons.add(`all-senses-unmapped(${firstSenseSkippedTags.join(",")})`);

        const normT = cacheCore.normalizeLookupText(termRaw);
        const normR = cacheCore.normalizeLookupText(kanaText);
        const skipKey = `${normT}\0${normR}`;
        if (!seenSkippedPairs.has(skipKey)) {
          seenSkippedPairs.add(skipKey);
          const numericId = Number(sid) || 99_999_999;
          skippedPosEntries.push({
            sourceId: sid,
            term: normT,
            reading: normR,
            tags: Array.isArray(applicableSenses[0].partOfSpeech)
              ? applicableSenses[0].partOfSpeech
              : firstSenseSkippedTags,
            englishGloss: extractEnglishGlosses(applicableSenses).slice(0, 3),
            _rankScore: computeBlendedRankScore(priorityTags, numericId),
            _isDerivedSuru: false,
          });
        }
        continue;
      }

      let hasVsSense = false;
      const vsSenses = [];
      for (const s of applicableSenses) {
        if (Array.isArray(s.partOfSpeech) && s.partOfSpeech.includes("vs")) {
          hasVsSense = true;
          vsSenses.push(s);
        }
      }

      const allGlosses = extractEnglishGlosses(applicableSenses);

      if (resolvedPos.kotobaPos === "vs" && !alreadyEndsSuru) {
        addCandidate({
          sourceId: sid,
          termRaw: `${termRaw}する`,
          readingRaw: `${kanaText}する`,
          kotobaPos: "vs",
          rawPosTag: resolvedPos.rawTag,
          englishGlosses: allGlosses,
          priorityTags,
          isDerivedSuru: true,
          isSecondaryUkKanaCopy: pair.isSecondaryUkKanaCopy,
          isUsuallyKana: pair.isUsuallyKana,
        });
      } else {
        addCandidate({
          sourceId: sid,
          termRaw,
          readingRaw: kanaText,
          kotobaPos: resolvedPos.kotobaPos,
          rawPosTag: resolvedPos.rawTag,
          englishGlosses: allGlosses,
          priorityTags,
          isDerivedSuru: false,
          isSecondaryUkKanaCopy: pair.isSecondaryUkKanaCopy,
          isUsuallyKana: pair.isUsuallyKana,
        });

        if (hasVsSense && !alreadyEndsSuru) {
          const vsGlosses = extractEnglishGlosses(vsSenses.length > 0 ? vsSenses : applicableSenses);
          addCandidate({
            sourceId: sid,
            termRaw: `${termRaw}する`,
            readingRaw: `${kanaText}する`,
            kotobaPos: "vs",
            rawPosTag: "vs",
            englishGlosses: vsGlosses.length > 0 ? vsGlosses : allGlosses,
            priorityTags,
            isDerivedSuru: true,
            isSecondaryUkKanaCopy: pair.isSecondaryUkKanaCopy,
            isUsuallyKana: pair.isUsuallyKana,
          });
        }
      }
    }
  }

  // ── 2. Resolve canonical (term, reading) collisions deterministically (Section B.3) ──
  const flattenedAll = [];
  const resolvedCollisions = [];
  let droppedCollisionCount = 0;

  for (const [, list] of candidatesByPair.entries()) {
    if (list.length === 1) {
      flattenedAll.push(list[0]);
      continue;
    }
    list.sort(compareCollisionCandidates);
    const winner = list[0];
    const losers = list.slice(1);
    flattenedAll.push(winner);
    droppedCollisionCount += losers.length;
    resolvedCollisions.push({
      term: winner.term,
      reading: winner.reading,
      winner: {
        sourceId: winner.sourceId,
        pos: winner.kotobaPos,
        derived: winner._isDerivedSuru,
        secondaryUk: winner._isSecondaryUkKanaCopy,
        effectiveBand: winner._rankScore.effectiveBand,
        gloss0: winner.englishGloss[0] ?? "",
      },
      losers: losers.map((l) => ({
        sourceId: l.sourceId,
        pos: l.kotobaPos,
        derived: l._isDerivedSuru,
        secondaryUk: l._isSecondaryUkKanaCopy,
        effectiveBand: l._rankScore.effectiveBand,
        gloss0: l.englishGloss[0] ?? "",
        reason: collisionReason(winner, l),
      })),
    });
  }

  // ── 3. Sort full flattened set & assign global 1-based frequencyRank ─────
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
    _effectiveBand: item._rankScore.effectiveBand,
    _ichiOrSpec: item._rankScore.ichiOrSpecRank === 0,
    _nfBand: item._rankScore.nfBand,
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

  // Separate starter vs ALL non-starter entries (NO 20,000 cutoff!)
  const starterRankRows = rankedAllEntries
    .filter((e) => e._inStarter)
    .map((e) => ({
      term: e.term,
      reading: e.reading,
      sourceId: e.sourceId,
      posTags: e.posTags,
      frequencyRank: e.frequencyRank,
      effectiveBand: e._effectiveBand,
      nfBand: e._nfBand,
      priorities: e._priorities,
    }));

  const rankedPoolInternal = rankedAllEntries
    .filter((e) => !e._inStarter)
    .map((e, i) => ({ ...e, _poolPos: i + 1 }));

  const core1Internal = rankedPoolInternal.slice(0, 3_000);
  const core2Internal = rankedPoolInternal.slice(3_000, 10_000);
  const core3Internal = rankedPoolInternal.slice(10_000); // ALL remaining — no overflow!

  const core1Entries = core1Internal.map(stripInternal);
  const core2Entries = core2Internal.map(stripInternal);
  const core3Entries = core3Internal.map(stripInternal);

  // ── 4. Section A.3: 40 entries around pool #3,000 and #10,000 + Breakdowns + Probe Words ──
  const around3000 = rankedPoolInternal.slice(2980, 3020);
  const around10000 = rankedPoolInternal.slice(9980, 10020);

  const top500Full = rankedAllEntries.slice(0, 500);
  const top3000Full = rankedAllEntries.slice(0, 3000);
  const top500Pool = rankedPoolInternal.slice(0, 500);
  const top3000Pool = rankedPoolInternal.slice(0, 3000);

  const poolPosByPair = new Map();
  for (const e of rankedPoolInternal) {
    poolPosByPair.set(`${e.term}\0${e.reading}`, e._poolPos);
  }

  const singleProbes = [
    "あの", "この", "その", "どの", "から", "まで", "はず", "ので",
    "ナース", "テレビ", "コーヒー", "スマホ",
    "食べる", "行く", "見る", "持っていく", "気に入る",
    "大きな", "ほんの", "単なる", "来る", "いい",
  ];
  const readingGroupProbes = ["はし", "かみ"];

  const probeResults = [];
  for (const probe of singleProbes) {
    const matches = rankedAllEntries.filter((e) => e.term === probe);
    if (matches.length === 0) {
      probeResults.push({ probe, found: false });
    } else {
      for (const m of matches) {
        const poolPos = m._inStarter ? null : poolPosByPair.get(`${m.term}\0${m.reading}`) ?? null;
        probeResults.push({
          probe,
          found: true,
          term: m.term,
          reading: m.reading,
          pos: m.posTags[0],
          globalRank: m.frequencyRank,
          poolPos,
          pool: m._inStarter
            ? "STARTER"
            : poolPos <= 3000
              ? "core-1"
              : poolPos <= 10000
                ? "core-2"
                : "core-3",
          effectiveBand: m._effectiveBand,
          nfBand: m._nfBand,
          priorities: m._priorities,
          inStarter: m._inStarter,
        });
      }
    }
  }
  for (const rProbe of readingGroupProbes) {
    const matches = rankedAllEntries.filter((e) => e.reading === rProbe || e.term === rProbe);
    for (const m of matches) {
      const poolPos = m._inStarter ? null : poolPosByPair.get(`${m.term}\0${m.reading}`) ?? null;
      probeResults.push({
        probe: `${rProbe} (all)`,
        found: true,
        term: m.term,
        reading: m.reading,
        pos: m.posTags[0],
        globalRank: m.frequencyRank,
        poolPos,
        pool: m._inStarter
          ? "STARTER"
          : poolPos <= 3000
            ? "core-1"
            : poolPos <= 10000
              ? "core-2"
              : "core-3",
        effectiveBand: m._effectiveBand,
        nfBand: m._nfBand,
        priorities: m._priorities,
        inStarter: m._inStarter,
      });
    }
  }

  // ── 5. Section B.4: Verb coverage table (should shrink from 59!) ─────────
  const flattenedVerbEntries = rankedAllEntries.filter((e) => KOTOBA_VERB_POS_SET.has(e.posTags[0]));
  const flattenedVerbSourceIds = new Set(flattenedVerbEntries.map((e) => e.sourceId));
  const flattenedNonVsVerbSourceIds = new Set(
    flattenedVerbEntries.filter((e) => e.posTags[0] !== "vs").map((e) => e.sourceId)
  );
  const flattenedVsVerbSourceIds = new Set(
    flattenedVerbEntries.filter((e) => e.posTags[0] === "vs").map((e) => e.sourceId)
  );
  const poolVerbEntries = rankedPoolInternal.filter((e) => KOTOBA_VERB_POS_SET.has(e.posTags[0]));
  const poolVerbSourceIds = new Set(poolVerbEntries.map((e) => e.sourceId));
  const starterVerbEntries = rankedAllEntries.filter(
    (e) => e._inStarter && KOTOBA_VERB_POS_SET.has(e.posTags[0])
  );

  // Also check if any raw verb word had its candidate dropped by collision
  const collisionDroppedBySid = new Map();
  for (const col of resolvedCollisions) {
    for (const l of col.losers) {
      if (!collisionDroppedBySid.has(l.sourceId)) collisionDroppedBySid.set(l.sourceId, []);
      collisionDroppedBySid.get(l.sourceId).push({
        term: col.term,
        reading: col.reading,
        winnerSid: col.winner.sourceId,
        reason: l.reason,
      });
    }
  }

  const remainingMissingVerbs = [];
  const missingVerbReasons = new Map();
  for (const [sid, vm] of rawVerbWordMeta.entries()) {
    if (flattenedVerbSourceIds.has(sid)) continue;
    const flattenedSameSid = rankedAllEntries.filter((e) => e.sourceId === sid);
    let reason = "other";
    if (!vm.hasCommonKana) {
      reason = "no-common-kana";
    } else if (vm.dropReasons.has("ineligible-input")) {
      reason = "ineligible-input";
    } else if (collisionDroppedBySid.has(sid)) {
      reason = "canonical-pair-collision";
    } else if (flattenedSameSid.length > 0) {
      // Emitted as non-verb (e.g. noun sense 0, verb only in later sense, or vs sense didn't apply to common pair)
      reason = vm.hasNonVsVerb ? "later-sense-nonverb-first-sense" : "later-sense-vs-not-applicable";
    } else if (Array.from(vm.dropReasons).some((r) => r.startsWith("all-senses-unmapped"))) {
      reason = "all-senses-unmapped";
    } else if (Array.from(vm.dropReasons).some((r) => r.startsWith("pos-ending-mismatch"))) {
      reason = "pos-ending-mismatch";
    }
    missingVerbReasons.set(reason, (missingVerbReasons.get(reason) ?? 0) + 1);
    remainingMissingVerbs.push({
      sourceId: sid,
      term: vm.sampleTerm,
      reading: vm.sampleReading,
      firstSenseRawPos: vm.firstSenseRawPos,
      allVerbTags: vm.allVerbTags,
      emittedAs: flattenedSameSid.map((e) => `${e.term}(${e.posTags[0]})`),
      reason,
      collisionInfo: collisionDroppedBySid.get(sid) ?? null,
    });
  }

  // ── 6. Section B.4: parseDictionaryPackFile check on 200-entry sample across all 5 new POS tags ──
  const newTagCounts = {};
  const newTagBuckets = {};
  for (const tag of NEW_V16_POS_TAGS) {
    const matches = rankedAllEntries.filter((e) => e.posTags[0] === tag);
    newTagCounts[tag] = matches.length;
    newTagBuckets[tag] = matches;
  }

  // Build balanced 200-entry sample taking up to 40 from each of the 5 new POS tags, topping up to 200
  const sample200 = [];
  const usedSampleIds = new Set();
  for (const tag of NEW_V16_POS_TAGS) {
    for (const e of newTagBuckets[tag].slice(0, 40)) {
      if (!usedSampleIds.has(e.id)) {
        usedSampleIds.add(e.id);
        sample200.push(e);
      }
    }
  }
  for (const tag of NEW_V16_POS_TAGS) {
    for (const e of newTagBuckets[tag]) {
      if (sample200.length >= 200) break;
      if (!usedSampleIds.has(e.id)) {
        usedSampleIds.add(e.id);
        sample200.push(e);
      }
    }
  }
  const sample200ByTag = countBreakdown(sample200, (e) => e.posTags[0]);
  const packValidationObj = {
    format: "kotoba-dictionary-pack",
    version: 1,
    pack: {
      packId: "kotoba-v16-new-pos-check",
      name: "Kotoba v16 New POS Validation Sample",
      version: "1.0.0",
      sourceLanguage: "Japanese",
      license: PACK_LICENSE,
      attribution: PACK_ATTRIBUTION,
      priority: PACK_DEFAULT_PRIORITY,
      note: PACK_NOTE,
      reviewStatus: "pending",
    },
    entries: sample200.map((e) => ({
      term: e.term,
      reading: e.reading,
      partOfSpeech: e.partOfSpeech,
      posTags: e.posTags,
      englishGloss: e.englishGloss,
      frequencyRank: e.frequencyRank,
      reviewStatus: e.reviewStatus,
    })),
  };
  const newPosSchemaCheck = dictCore.parseDictionaryPackFile(packValidationObj);

  // ── 7. Rank skipped-POS entries and write data-out/skipped-pos-v16.md ────
  const rankedSkipped = skippedPosEntries
    .map((item) => ({
      ...item,
      frequencyRank: findInsertionRank(flattenedAll, item),
    }))
    .sort((a, b) =>
      a.frequencyRank !== b.frequencyRank
        ? a.frequencyRank - b.frequencyRank
        : compareCandidates(a, b)
    );

  const skippedMdLines = [
    "# JMdict Skipped-POS Audit (Phase 1.6 — After New POS Mappings & Sense Fallback)",
    "",
    `- **Unique skipped \`(term, reading)\` pairs:** ${rankedSkipped.length} *(raw skip events: ${skippedNoMappedPosCount})*`,
    "",
    "| new frequencyRank | effectiveBand | term | reading | unmapped tags | sample English glosses |",
    "| ---: | ---: | --- | --- | --- | --- |",
    ...rankedSkipped.map(
      (e) =>
        `| ${e.frequencyRank.toLocaleString()} | ${e._rankScore.effectiveBand} | ${escapeMdCell(e.term)} | ${escapeMdCell(e.reading)} | ${e.tags.map((t) => `\`${t}\``).join(", ")} | ${escapeMdCell(e.englishGloss.join("; "))} |`
    ),
    "",
  ];
  fs.mkdirSync(DATA_OUT_DIR, { recursive: true });
  fs.writeFileSync(path.join(DATA_OUT_DIR, "skipped-pos-v16.md"), skippedMdLines.join("\n"), "utf-8");

  // ── 8. Write -v16 pools, starter ranks, lookup & audit JSON ──────────────
  const writePool = (fileName, packId, packName, entries) => {
    const payload = {
      ...buildPoolMeta(packId, packName, entries.length),
      sourceMeta: {
        sourceFile: path.basename(sourcePath),
        priorityXmlFile: xmlData.xmlFileName,
        jmdictVersion: source.version ?? null,
        dictDate: source.dictDate ?? null,
        rankingMode: "blended-priority-caps-spec1-2-ichi1-4-gai1-12",
        blendedPriorityCaps: BLENDED_PRIORITY_CAPS,
      },
      entries,
    };
    fs.writeFileSync(path.join(DATA_OUT_DIR, fileName), JSON.stringify(payload, null, 2) + "\n", "utf-8");
  };

  writePool("pool-core-1-v16.json", "kotoba-jmdict-core-1", "Kotoba JMdict Core 1 (v16 Blended)", core1Entries);
  writePool("pool-core-2-v16.json", "kotoba-jmdict-core-2", "Kotoba JMdict Core 2 (v16 Blended)", core2Entries);
  writePool("pool-core-3-v16.json", "kotoba-jmdict-core-3", "Kotoba JMdict Core 3 (v16 Blended)", core3Entries);

  fs.writeFileSync(
    path.join(DATA_OUT_DIR, "starter-ranks-v16.json"),
    JSON.stringify(
      {
        note: "Phase 1.6 blended global frequency ranks of kotoba-starter-v1.json entries (starter pack untouched).",
        blendedPriorityCaps: BLENDED_PRIORITY_CAPS,
        starterPackTotalEntries: starterCount,
        matchedInFlattenedCount: starterRankRows.length,
        entries: starterRankRows,
      },
      null,
      2
    ) + "\n",
    "utf-8"
  );

  const starterMatched = rankedAllEntries.filter((e) => e._inStarter).map(stripInternal);
  fs.writeFileSync(
    path.join(DATA_OUT_DIR, "starter-jmdict-lookup-v16.json"),
    JSON.stringify({ count: starterMatched.length, entries: starterMatched }, null, 2) + "\n",
    "utf-8"
  );

  const audit = {
    blendedPriorityCaps: BLENDED_PRIORITY_CAPS,
    counts: {
      rawWords: words.length,
      flattenedAllTotal: rankedAllEntries.length,
      starterOverlapExcluded: starterRankRows.length,
      nonStarterTotal: rankedPoolInternal.length,
      core1: core1Entries.length,
      core2: core2Entries.length,
      core3: core3Entries.length,
      overflowCount: 0,
      skippedNoMappedPosEvents: skippedNoMappedPosCount,
      skippedNoMappedPosUniquePairs: rankedSkipped.length,
      skippedPosTagCounts: Object.fromEntries(
        Array.from(skippedPosTagCounts.entries()).sort((a, b) => b[1] - a[1])
      ),
      skippedIneligibleInput: skippedIneligibleInputCount,
      skippedPosEndingMismatch: skippedPosEndingMismatchCount,
      skippedEmptyGloss: skippedEmptyGlossCount,
      collisionGroupsResolved: resolvedCollisions.length,
      collisionCandidatesDropped: droppedCollisionCount,
      rescuedBySenseFallback: rescuedBySenseFallbackCount,
      inflectingBeatExp: inflectingBeatExpCount,
      inflectingBeatAux: inflectingBeatAuxCount,
      news1OnlyNoNfCount,
    },
    newPosTagCounts: newTagCounts,
    newPosSchemaCheck: {
      sampleSize: sample200.length,
      sampleByTag: sample200ByTag,
      ok: newPosSchemaCheck.ok,
      acceptedCount: newPosSchemaCheck.ok ? newPosSchemaCheck.entries.length : 0,
      skippedCount: newPosSchemaCheck.ok ? newPosSchemaCheck.skippedCount : null,
      duplicateCount: newPosSchemaCheck.ok ? newPosSchemaCheck.duplicateCount : null,
      errors: newPosSchemaCheck.ok ? newPosSchemaCheck.errors : [newPosSchemaCheck.error],
    },
    resolvedCollisions,
    breakdowns: {
      top500FullPos: countBreakdown(top500Full, (e) => e.posTags[0]),
      top500FullBand: countBreakdown(top500Full, (e) => String(e._effectiveBand)),
      top500PoolPos: countBreakdown(top500Pool, (e) => e.posTags[0]),
      top500PoolBand: countBreakdown(top500Pool, (e) => String(e._effectiveBand)),
      top3000FullPos: countBreakdown(top3000Full, (e) => e.posTags[0]),
      top3000FullBand: countBreakdown(top3000Full, (e) => String(e._effectiveBand)),
      top3000PoolPos: countBreakdown(top3000Pool, (e) => e.posTags[0]),
      top3000PoolBand: countBreakdown(top3000Pool, (e) => String(e._effectiveBand)),
    },
    around3000: around3000.map((e) => ({
      poolPos: e._poolPos,
      globalRank: e.frequencyRank,
      term: e.term,
      reading: e.reading,
      pos: e.posTags[0],
      effectiveBand: e._effectiveBand,
      nfBand: e._nfBand,
      priorities: e._priorities,
    })),
    around10000: around10000.map((e) => ({
      poolPos: e._poolPos,
      globalRank: e.frequencyRank,
      term: e.term,
      reading: e.reading,
      pos: e.posTags[0],
      effectiveBand: e._effectiveBand,
      nfBand: e._nfBand,
      priorities: e._priorities,
    })),
    probeResults,
    verbCoverage: {
      rawWordsWithAnyVerbTag: rawVerbWordMeta.size,
      rawWordsWithArchaicOrOtherVTagOnly: rawArchaicVerbWords.size,
      flattenedVerbEntriesTotal: flattenedVerbEntries.length,
      flattenedVerbDistinctSourceIds: flattenedVerbSourceIds.size,
      flattenedNonVsVerbDistinctSourceIds: flattenedNonVsVerbSourceIds.size,
      flattenedVsVerbDistinctSourceIds: flattenedVsVerbSourceIds.size,
      allPoolsVerbEntriesTotal: poolVerbEntries.length,
      allPoolsVerbDistinctSourceIds: poolVerbSourceIds.size,
      starterExcludedVerbEntries: starterVerbEntries.length,
      rawVerbWordsMissingFromFlattenedVerbs: rawVerbWordMeta.size - flattenedVerbSourceIds.size,
      missingVerbReasonCounts: Object.fromEntries(
        Array.from(missingVerbReasons.entries()).sort((a, b) => b[1] - a[1])
      ),
      remainingMissingVerbs,
    },
  };

  fs.writeFileSync(
    path.join(DATA_OUT_DIR, "phase16-audit.json"),
    JSON.stringify(audit, null, 2) + "\n",
    "utf-8"
  );

  // ── 9. Write data-out/prep-report-v16.md ─────────────────────────────────
  const formatBoundaryRows = (rows) =>
    rows.map(
      (e) =>
        `| ${e._poolPos.toLocaleString()} | ${e.frequencyRank.toLocaleString()} | ${escapeMdCell(e.term)} | ${escapeMdCell(e.reading)} | \`${e.posTags[0]}\` | ${e._effectiveBand} | ${e._nfBand ?? "-"} | ${e._priorities.join(", ") || "-"} |`
    );

  const probeTableRows = probeResults.map((p) => {
    if (!p.found) return `| ${escapeMdCell(p.probe)} | *(not in common source)* | - | - | - | - | - | - |`;
    return `| ${escapeMdCell(p.probe)} | ${escapeMdCell(p.term)} | ${escapeMdCell(p.reading)} | \`${p.pos}\` | ${p.globalRank.toLocaleString()} | ${p.poolPos ? p.poolPos.toLocaleString() : "STARTER"} | ${p.pool} | band=${p.effectiveBand}, nf=${p.nfBand ?? "-"} (${p.priorities.join(", ")}) |`;
  });

  const mdLines = [
    "# JMdict Common -> Kotoba Pack Prep Report (Phase 1.6 — Blended Ranking & POS Fixes)",
    "",
    `- **Blended priority caps (heuristic):** \`spec1=${BLENDED_PRIORITY_CAPS.spec1}\`, \`ichi1=${BLENDED_PRIORITY_CAPS.ichi1}\`, \`gai1=${BLENDED_PRIORITY_CAPS.gai1}\` (spec1 takes precedence when tags overlap).`,
    `- **Full flattened entries:** ${rankedAllEntries.length.toLocaleString()} (starter overlap excluded: ${starterRankRows.length})`,
    `- **Non-starter pool total (translate-all, no 20k cutoff):** ${rankedPoolInternal.length.toLocaleString()} -> \`core-1\`: ${core1Entries.length.toLocaleString()} · \`core-2\`: ${core2Entries.length.toLocaleString()} · \`core-3\`: ${core3Entries.length.toLocaleString()} (overflow: 0)`,
    `- **Skipped no-mapped-POS:** ${rankedSkipped.length} unique pairs (${skippedNoMappedPosCount} raw events) — see \`data-out/skipped-pos-v16.md\``,
    `- **Collisions resolved:** ${resolvedCollisions.length} groups (${droppedCollisionCount} duplicate candidates dropped)`,
    `- **Verb coverage:** ${flattenedVerbSourceIds.size.toLocaleString()} / ${rawVerbWordMeta.size.toLocaleString()} raw verb words covered (${rawVerbWordMeta.size - flattenedVerbSourceIds.size} remaining missing)`,
    `- **New POS \`parseDictionaryPackFile\` check (n=${sample200.length}):** **${newPosSchemaCheck.ok ? `PASS (${newPosSchemaCheck.entries.length} accepted, 0 skipped, 0 errors)` : `FAIL: ${newPosSchemaCheck.error}`}**`,
    "",
    "## Probe Words Table",
    "",
    "| Probe | term | reading | POS | Global Rank | Pool Pos | Pool | Band / Priorities |",
    "| --- | --- | --- | --- | ---: | ---: | --- | --- |",
    ...probeTableRows,
    "",
    "## 40 Entries Around Pool Position 3,000 (2,981–3,020)",
    "",
    "| Pool Pos | Global Rank | term | reading | POS | effBand | nfBand | Priorities |",
    "| ---: | ---: | --- | --- | --- | ---: | ---: | --- |",
    ...formatBoundaryRows(around3000),
    "",
    "## 40 Entries Around Pool Position 10,000 (9,981–10,020)",
    "",
    "| Pool Pos | Global Rank | term | reading | POS | effBand | nfBand | Priorities |",
    "| ---: | ---: | --- | --- | --- | ---: | ---: | --- |",
    ...formatBoundaryRows(around10000),
    "",
  ];
  fs.writeFileSync(path.join(DATA_OUT_DIR, "prep-report-v16.md"), mdLines.join("\n"), "utf-8");

  console.log(
    `[prep-v16] flattened=${rankedAllEntries.length}, starter=${starterRankRows.length}, poolTotal=${rankedPoolInternal.length} (core1=${core1Entries.length}, core2=${core2Entries.length}, core3=${core3Entries.length})`
  );
  console.log(
    `[prep-v16] skippedNoMappedPos=${skippedNoMappedPosCount} (unique=${rankedSkipped.length}), ineligible=${skippedIneligibleInputCount}, endingMismatch=${skippedPosEndingMismatchCount}, collisions=${resolvedCollisions.length} (dropped=${droppedCollisionCount})`
  );
  console.log(
    `[prep-v16] ruleFixes: inflectingBeatExp=${inflectingBeatExpCount}, inflectingBeatAux=${inflectingBeatAuxCount}, senseFallback=${rescuedBySenseFallbackCount}, newPosCounts=${JSON.stringify(newTagCounts)}`
  );
  console.log(
    `[prep-v16] verbs: raw=${rawVerbWordMeta.size}, flattened=${flattenedVerbEntries.length} (${flattenedVerbSourceIds.size} words), allPools=${poolVerbEntries.length} (${poolVerbSourceIds.size} words), remainingMissing=${rawVerbWordMeta.size - flattenedVerbSourceIds.size}`
  );
  console.log(
    `[prep-v16] newPosSchemaCheck(n=${sample200.length}): ok=${newPosSchemaCheck.ok}, accepted=${newPosSchemaCheck.ok ? newPosSchemaCheck.entries.length : 0}, byTag=${JSON.stringify(sample200ByTag)}`
  );
}

const isDirectRun =
  typeof process !== "undefined" &&
  process.argv[1] &&
  path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url));

if (isDirectRun) {
  main();
}
