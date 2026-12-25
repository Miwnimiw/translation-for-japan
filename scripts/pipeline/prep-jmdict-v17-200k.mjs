/**
 * Kotoba JMdict Pipeline — Phase v17: Prepare 200,000 Zero-Duplicate Extension Words (4 × 50,000 Packs)
 *
 * Reads local `data-src/JMdict_e.gz` (zero network) and extracts 200,000 clean modern Japanese entries
 * guaranteed to have ZERO canonical `(normalizedTerm, normalizedReading)` overlap with:
 *   - `public/dictionaries/kotoba-starter-v1.json` (572 entries)
 *   - `data-out/translated/kotoba-jmdict-all-th-v16.json` (27,829 entries)
 *   - or with each other across all 4 extension packs (`ext1` .. `ext4`)!
 *
 * Outputs:
 *   - `data-out/v17/pool-ext1-v17.json` (ranks 1 – 50,000, priority 110)
 *   - `data-out/v17/pool-ext2-v17.json` (ranks 50,001 – 100,000, priority 120)
 *   - `data-out/v17/pool-ext3-v17.json` (ranks 100,001 – 150,000, priority 130)
 *   - `data-out/v17/pool-ext4-v17.json` (ranks 150,001 – 200,000, priority 140)
 *   - `data-out/prep-report-v17-200k.md`
 *
 * Usage:
 *   node scripts/pipeline/prep-jmdict-v17-200k.mjs
 */

import fs from "node:fs";
import path from "node:path";
import zlib from "node:zlib";
import {
  DATA_OUT_DIR,
  DATA_SRC_DIR,
  JMDICT_MODIFIER_ONLY_POS,
  JMDICT_TO_KOTOBA_POS_V16,
  KOTOBA_POS_DISPLAY_LABELS_V16,
  PACK_LICENSE,
  REQUIRED_ENDING_BY_KOTOBA_POS,
  STARTER_PACK_PATH,
  loadRepoTsModule,
} from "./shared.mjs";

const V16_ALL_PATH = path.join(DATA_OUT_DIR, "translated", "kotoba-jmdict-all-th-v16.json");
const JMDICT_GZ_PATH = path.join(DATA_SRC_DIR, "JMdict_e.gz");
const V17_OUT_DIR = path.join(DATA_OUT_DIR, "v17");
const REPORT_PATH = path.join(DATA_OUT_DIR, "prep-report-v17-200k.md");

const PACK_SIZE = 50_000;
const PACK_COUNT = 4;
const TARGET_TOTAL = PACK_SIZE * PACK_COUNT; // 200,000

const BAD_INFO = new Set(["rK", "sK", "oK", "iK", "rk", "sk", "ok", "ik"]);
const BAD_MISC = new Set(["arch", "obs", "obsc", "dated", "rare", "hist"]);
const KANA_ONLY_RE = /^[\u3040-\u30FF\u30FC\u30FB\u3005\u3001-\u3002\s\-・ー〜～]+$/;

const INFLECTING_OR_CORE_FUNC_POS = new Set([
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
  "adv",
  "interj",
  "conj",
  "particle",
  "pronoun",
  "counter",
  "adnominal",
  "prefix",
  "suffix",
  "aux",
]);

const POPULAR_FIELDS = new Set([
  "comp",
  "food",
  "sports",
  "music",
  "game",
  "vidg",
  "anime",
  "manga",
  "internet",
  "bus",
  "econ",
  "finc",
  "cloth",
  "archit",
  "photo",
  "film",
  "tv",
  "print",
  "baseb",
  "sumo",
  "MA",
  "mahj",
  "med",
  "gastron",
  "ski",
  "golf",
  "fish",
  "tradem",
  "rail",
  "aviat",
]);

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

function decodeBasicXmlEntities(text) {
  if (!text || !text.includes("&")) return text;
  return text
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'");
}

function extractTags(block, tag) {
  const out = [];
  const open = `<${tag}>`;
  const close = `</${tag}>`;
  let pos = 0;
  while (true) {
    const start = block.indexOf(open, pos);
    if (start === -1) break;
    const bodyStart = start + open.length;
    const end = block.indexOf(close, bodyStart);
    if (end === -1) break;
    out.push(block.slice(bodyStart, end));
    pos = end + close.length;
  }
  return out;
}

function extractGlosses(senseBlock) {
  const out = [];
  const re = /<gloss(?:\s+[^>]*)?>([\s\S]*?)<\/gloss>/g;
  for (const m of senseBlock.matchAll(re)) {
    const clean = decodeBasicXmlEntities(m[1].replace(/<[^>]+>/g, "").trim());
    if (clean) out.push(clean);
  }
  return out;
}

function extractEntityCodes(block, tag) {
  const out = [];
  const re = new RegExp(`<${tag}>&([A-Za-z0-9_-]+);<\\/${tag}>`, "g");
  for (const m of block.matchAll(re)) out.push(m[1]);
  return out;
}

function resolveSensePrimaryPos(rawPosList, alreadyEndsSuru) {
  if (!Array.isArray(rawPosList) || rawPosList.length === 0) return null;
  const primaryNonDemoted = [];
  const inflectingOnly = [];
  const vsTags = [];
  const demotedTags = [];

  for (const raw of rawPosList) {
    if (JMDICT_MODIFIER_ONLY_POS.has(raw)) continue;
    const mapped = JMDICT_TO_KOTOBA_POS_V16[raw];
    if (!mapped) continue;
    if (mapped === "vs") {
      vsTags.push(mapped);
    } else if (mapped === "expr" || mapped === "aux") {
      demotedTags.push(mapped);
    } else {
      primaryNonDemoted.push(mapped);
      if (KOTOBA_INFLECTING_NON_VS_SET.has(mapped)) {
        inflectingOnly.push(mapped);
      }
    }
  }

  if (primaryNonDemoted.length > 0) {
    const first = primaryNonDemoted[0];
    if (first === "suffix" || first === "adnominal") {
      const verb = inflectingOnly.find((t) => t !== "adj-i" && t !== "adj-na");
      if (verb) return verb;
    }
    return first;
  }
  if (vsTags.length > 0 && alreadyEndsSuru) return "vs";
  if (demotedTags.length > 0) return demotedTags[0];
  if (vsTags.length > 0 && alreadyEndsSuru) return "vs";
  return null;
}

function hasValidPosEnding(pos, term, reading) {
  const req = REQUIRED_ENDING_BY_KOTOBA_POS[pos];
  if (!req) return true;
  return req.some((end) => term.endsWith(end) || reading.endsWith(end));
}

function getBestNfBand(priList) {
  let best = 999;
  for (const p of priList) {
    const m = /^nf(\d{2})$/.exec(p);
    if (m) {
      const n = Number(m[1]);
      if (n >= 1 && n <= 48 && n < best) best = n;
    }
  }
  return best;
}

function computeCandidateRankTuple(c) {
  // Lower tuple = higher priority (placed into earlier pack ext1 -> ext2 -> ext3 -> ext4)
  // tier:
  //   1 = carries official JMdict priority tag (nfXX, spec, ichi, news, gai)
  //   2 = everyday inflecting verbs/adjectives/adverbs/interj/func/short expr (no narrow specialist field)
  //   3 = general modern noun/vs (no narrow specialist field) or popular domain (comp/food/sports/music/game/anime/med/econ/bus)
  //   4 = secondary variants of lower-tier or specialized/technical domains (bot/zool/chem/law/Buddh/etc.)
  const hasNarrowField =
    c.fields.length > 0 && !c.fields.some((f) => POPULAR_FIELDS.has(f));
  const isShortExpr = c.posTag === "expr" && c.term.length <= 8;
  const isCoreLexical = INFLECTING_OR_CORE_FUNC_POS.has(c.posTag) || isShortExpr;

  let tier;
  if (c.hasPriority) {
    tier = 1;
  } else if (isCoreLexical && !hasNarrowField && !c.isDerivedVs) {
    tier = 2;
  } else if (!hasNarrowField) {
    tier = 3;
  } else {
    tier = 4;
  }

  // Within each tier:
  // 1) priority nfBand (if tier 1)
  // 2) primary headword before secondary kanji/kana variant
  // 3) explicit entry before derived `term+する`
  // 4) non-field general vocabulary before tagged domain vocabulary (in tier 3)
  // 5) concise word length bucket: <=5 chars (0), 6-8 chars (1), 9+ chars (2)
  // 6) classic EDICT core ent_seq (<1,700,000) before later additions
  // 7) ent_seq numeric ascending, then term/reading lexicographic
  const primaryPenalty = c.isPrimary ? 0 : 1;
  const derivedPenalty = c.isDerivedVs ? 1 : 0;
  const fieldPenalty = c.fields.length === 0 ? 0 : 1;
  const lenBucket = c.term.length <= 5 ? 0 : c.term.length <= 8 ? 1 : 2;
  const classicPenalty = c.numericEntSeq < 1_700_000 ? 0 : 1;

  return [
    tier,
    c.nfBand,
    primaryPenalty,
    derivedPenalty,
    fieldPenalty,
    lenBucket,
    classicPenalty,
    c.numericEntSeq,
  ];
}

function compareTuples(a, b) {
  for (let i = 0; i < a.length; i++) {
    if (a[i] !== b[i]) return a[i] - b[i];
  }
  return 0;
}

function main() {
  const dictCore = loadRepoTsModule("lib/dictionary-core.ts");
  const cacheCore = loadRepoTsModule("lib/translation-cache.ts");

  if (!fs.existsSync(V16_ALL_PATH)) {
    throw new Error(`Missing v16-all pack: ${V16_ALL_PATH}`);
  }
  if (!fs.existsSync(JMDICT_GZ_PATH)) {
    throw new Error(`Missing raw JMdict_e.gz: ${JMDICT_GZ_PATH}`);
  }

  // 1. Load Global Blacklist (Starter 572 + v16-all 27,829 = 28,401 canonical keys)
  const existingKeys = new Set();
  const starterPack = JSON.parse(fs.readFileSync(STARTER_PACK_PATH, "utf8"));
  for (const e of starterPack.entries) {
    existingKeys.add(
      `${cacheCore.normalizeLookupText(e.term)}\0${cacheCore.normalizeLookupText(e.reading)}`
    );
  }
  const v16Pack = JSON.parse(fs.readFileSync(V16_ALL_PATH, "utf8"));
  let maxV16Rank = 0;
  for (const e of v16Pack.entries) {
    existingKeys.add(
      `${cacheCore.normalizeLookupText(e.term)}\0${cacheCore.normalizeLookupText(e.reading)}`
    );
    if (typeof e.frequencyRank === "number" && e.frequencyRank > maxV16Rank) {
      maxV16Rank = e.frequencyRank;
    }
  }
  console.log(
    `[prep-v17] loaded blacklist: ${existingKeys.size} keys (starter=${starterPack.entries.length}, v16-all=${v16Pack.entries.length}, maxV16Rank=${maxV16Rank})`
  );

  // 2. Parse full JMdict_e.gz
  const xml = zlib.gunzipSync(fs.readFileSync(JMDICT_GZ_PATH)).toString("utf8");
  const entryBlocks = xml.split("<entry>").slice(1);
  console.log(`[prep-v17] parsed ${entryBlocks.length} raw XML entries from JMdict_e.gz`);

  // Collect best candidate per canonical (normalizedTerm, normalizedReading)
  const bestByKey = new Map();
  let skippedExisting = 0;
  let skippedBadMisc = 0;
  let skippedUnmappedPos = 0;
  let skippedBadEnding = 0;
  let skippedIneligible = 0;
  let collisionsResolved = 0;

  function considerCandidate(cand) {
    const normTerm = cacheCore.normalizeLookupText(cand.term);
    const normReading = cacheCore.normalizeLookupText(cand.reading);
    if (!normTerm || !normReading) {
      skippedIneligible += 1;
      return;
    }
    const canonicalKey = `${normTerm}\0${normReading}`;
    if (existingKeys.has(canonicalKey)) {
      skippedExisting += 1;
      return;
    }
    if (!KANA_ONLY_RE.test(cand.reading)) {
      skippedIneligible += 1;
      return;
    }
    if (!hasValidPosEnding(cand.posTag, cand.term, cand.reading)) {
      skippedBadEnding += 1;
      return;
    }
    if (
      !dictCore.isDictionaryEligibleInput({
        text: cand.term,
        sourceLanguage: "Japanese",
        task: "translation",
      })
    ) {
      skippedIneligible += 1;
      return;
    }

    cand.canonicalKey = canonicalKey;
    cand.rankTuple = computeCandidateRankTuple(cand);

    const prev = bestByKey.get(canonicalKey);
    if (!prev) {
      bestByKey.set(canonicalKey, cand);
      return;
    }
    collisionsResolved += 1;
    // Prefer explicit over derived vs, primary over secondary, then better rankTuple
    const cmp = compareTuples(cand.rankTuple, prev.rankTuple);
    if (
      cmp < 0 ||
      (cmp === 0 &&
        (cand.term < prev.term || (cand.term === prev.term && cand.reading < prev.reading)))
    ) {
      bestByKey.set(canonicalKey, cand);
    }
  }

  for (const rawBlock of entryBlocks) {
    const endIdx = rawBlock.indexOf("</entry>");
    const block = endIdx >= 0 ? rawBlock.slice(0, endIdx) : rawBlock;

    const entSeq = extractTags(block, "ent_seq")[0]?.trim() || "";
    const numericEntSeq = Number(entSeq) || 9_999_999;

    const kEles = extractTags(block, "k_ele").map((kb) => ({
      text: decodeBasicXmlEntities(extractTags(kb, "keb")[0]?.trim() || ""),
      infos: extractEntityCodes(kb, "ke_inf"),
      pris: extractTags(kb, "ke_pri").map((s) => s.trim()),
    }));
    const rEles = extractTags(block, "r_ele").map((rb) => ({
      text: decodeBasicXmlEntities(extractTags(rb, "reb")[0]?.trim() || ""),
      infos: extractEntityCodes(rb, "re_inf"),
      pris: extractTags(rb, "re_pri").map((s) => s.trim()),
      noKanji: rb.includes("<re_nokanji/>"),
      restr: extractTags(rb, "re_restr").map((s) => decodeBasicXmlEntities(s.trim())),
    }));
    const senses = extractTags(block, "sense").map((sb) => ({
      pos: extractEntityCodes(sb, "pos"),
      misc: extractEntityCodes(sb, "misc"),
      field: extractEntityCodes(sb, "field"),
      stagk: extractTags(sb, "stagk").map((s) => decodeBasicXmlEntities(s.trim())),
      stagr: extractTags(sb, "stagr").map((s) => decodeBasicXmlEntities(s.trim())),
      gloss: extractGlosses(sb),
    }));

    if (rEles.length === 0 || senses.length === 0) continue;

    // Inherit POS across senses per JMdict specification
    let lastPos = [];
    for (const s of senses) {
      if (s.pos.length > 0) lastPos = s.pos;
      else s.pos = lastPos;
    }

    // Keep only non-archaic/non-obsolete/non-rare senses with non-empty English glosses
    const cleanSenses = senses.filter(
      (s) => s.gloss.length > 0 && !s.misc.some((m) => BAD_MISC.has(m))
    );
    if (cleanSenses.length === 0) {
      skippedBadMisc += 1;
      continue;
    }

    const cleanKanji = kEles.filter((k) => k.text && !k.infos.some((i) => BAD_INFO.has(i)));
    const cleanKana = rEles.filter((r) => r.text && !r.infos.some((i) => BAD_INFO.has(i)));
    if (cleanKana.length === 0) continue;

    // Build all valid (term, reading, isPrimary, priorities) pairs
    const pairList = [];
    if (cleanKanji.length === 0) {
      cleanKana.forEach((r, idx) => {
        pairList.push({
          term: r.text,
          reading: r.text,
          kanjiText: null,
          isPrimary: idx === 0,
          pris: r.pris,
        });
      });
    } else {
      let emittedPrimary = false;
      for (let ri = 0; ri < cleanKana.length; ri++) {
        const r = cleanKana[ri];
        if (r.noKanji) {
          pairList.push({
            term: r.text,
            reading: r.text,
            kanjiText: null,
            isPrimary: !emittedPrimary,
            pris: r.pris,
          });
          emittedPrimary = true;
        } else {
          const matchingKanji =
            r.restr.length > 0
              ? cleanKanji.filter((k) => r.restr.includes(k.text))
              : cleanKanji;
          matchingKanji.forEach((k, ki) => {
            const isPrim = !emittedPrimary && ri === 0 && ki === 0;
            if (isPrim) emittedPrimary = true;
            pairList.push({
              term: k.text,
              reading: r.text,
              kanjiText: k.text,
              isPrimary: isPrim,
              pris: [...k.pris, ...r.pris],
            });
          });
        }
      }
      // If entry is marked `uk` (usually written using kana alone), also add kana-only pair
      const primaryUk = cleanSenses[0].misc.includes("uk");
      if (primaryUk) {
        const r0 = cleanKana[0];
        pairList.push({
          term: r0.text,
          reading: r0.text,
          kanjiText: null,
          isPrimary: false,
          pris: r0.pris,
        });
      }
    }

    for (const pair of pairList) {
      // Filter senses applicable to this (kanjiText, reading) pair
      const applicableSenses = cleanSenses.filter((s) => {
        const okK =
          s.stagk.length === 0 || (pair.kanjiText !== null && s.stagk.includes(pair.kanjiText));
        const okR = s.stagr.length === 0 || s.stagr.includes(pair.reading);
        return okK && okR;
      });
      if (applicableSenses.length === 0) continue;

      // Resolve primary POS from first applicable sense with mapped POS
      let primaryPos = null;
      let primarySense = null;
      const alreadyEndsSuru = pair.term.endsWith("する");
      for (const s of applicableSenses) {
        const resolved = resolveSensePrimaryPos(s.pos, alreadyEndsSuru);
        if (resolved) {
          primaryPos = resolved;
          primarySense = s;
          break;
        }
      }
      if (!primaryPos || !primarySense) {
        skippedUnmappedPos += 1;
        continue;
      }

      // Collect deduplicated English glosses across applicable senses (capped at 12 for compact prompts)
      const glossSet = new Set();
      const fieldSet = new Set();
      for (const s of applicableSenses) {
        for (const g of s.gloss) {
          if (glossSet.size < 12) glossSet.add(g);
        }
        for (const f of s.field) fieldSet.add(f);
      }
      const englishGloss = Array.from(glossSet);
      if (englishGloss.length === 0) continue;

      const fields = Array.from(fieldSet).sort();
      const uniquePris = Array.from(new Set(pair.pris));
      const hasPriority = uniquePris.length > 0;
      const nfBand = getBestNfBand(uniquePris);

      considerCandidate({
        entSeq,
        numericEntSeq,
        term: pair.term,
        reading: pair.reading,
        posTag: primaryPos,
        partOfSpeech: KOTOBA_POS_DISPLAY_LABELS_V16[primaryPos] || primaryPos,
        englishGloss,
        fields,
        hasPriority,
        nfBand,
        isPrimary: pair.isPrimary,
        isDerivedVs: false,
      });

      // Emit derived `term+する` (`vs`) when noun also has `vs` tag (matching v16 policy)
      const hasVsTag = applicableSenses.some((s) =>
        s.pos.some((p) => p === "vs" || p === "vs-i" || p === "vs-s")
      );
      if (primaryPos === "noun" && hasVsTag && !pair.term.endsWith("する")) {
        considerCandidate({
          entSeq,
          numericEntSeq,
          term: `${pair.term}する`,
          reading: `${pair.reading}する`,
          posTag: "vs",
          partOfSpeech: KOTOBA_POS_DISPLAY_LABELS_V16.vs,
          englishGloss,
          fields,
          hasPriority,
          nfBand,
          isPrimary: pair.isPrimary,
          isDerivedVs: true,
        });
      }
    }
  }

  const allCandidates = Array.from(bestByKey.values());
  allCandidates.sort((a, b) => {
    const cmp = compareTuples(a.rankTuple, b.rankTuple);
    if (cmp !== 0) return cmp;
    if (a.term !== b.term) return a.term.localeCompare(b.term);
    return a.reading.localeCompare(b.reading);
  });

  console.log(
    `[prep-v17] eligible unique non-existing candidates: ${allCandidates.length} (skippedExisting=${skippedExisting}, skippedBadMisc=${skippedBadMisc}, skippedUnmappedPos=${skippedUnmappedPos}, skippedBadEnding=${skippedBadEnding}, skippedIneligible=${skippedIneligible}, collisionsResolved=${collisionsResolved})`
  );

  if (allCandidates.length < TARGET_TOTAL) {
    throw new Error(
      `Not enough eligible candidates for ${TARGET_TOTAL} words (only found ${allCandidates.length})`
    );
  }

  const selected = allCandidates.slice(0, TARGET_TOTAL);
  const startRank = Math.max(30_001, maxV16Rank + 1);

  fs.mkdirSync(V17_OUT_DIR, { recursive: true });

  const packSummaries = [];
  const globalCheckSet = new Set(existingKeys);

  for (let p = 0; p < PACK_COUNT; p++) {
    const packKey = `ext${p + 1}`;
    const priority = 110 + p * 10;
    const slice = selected.slice(p * PACK_SIZE, (p + 1) * PACK_SIZE);

    // Group identical (entSeq, posTag, englishGloss) inside this pack so kanji/kana variants
    // share 100% consistent Thai meanings while cutting redundant translation work ~20-25%!
    const conceptMap = new Map();
    const concepts = [];
    const entries = [];
    const tierCounts = { 1: 0, 2: 0, 3: 0, 4: 0 };
    const posCounts = {};

    slice.forEach((cand, idx) => {
      if (globalCheckSet.has(cand.canonicalKey)) {
        throw new Error(`CRITICAL DUPLICATE DETECTED: ${cand.canonicalKey}`);
      }
      globalCheckSet.add(cand.canonicalKey);

      const globalPos = p * PACK_SIZE + idx;
      const frequencyRank = startRank + globalPos;
      const entryId = `${packKey}-${String(idx + 1).padStart(5, "0")}`;

      const conceptSignature = `${cand.entSeq}::${cand.posTag}::${cand.englishGloss.join("\u001F")}`;
      let conceptId = conceptMap.get(conceptSignature);
      if (!conceptId) {
        conceptId = `${packKey}-c${String(concepts.length + 1).padStart(5, "0")}`;
        conceptMap.set(conceptSignature, conceptId);
        concepts.push({
          conceptId,
          entSeq: cand.entSeq,
          term: cand.term,
          reading: cand.reading,
          posTag: cand.posTag,
          partOfSpeech: cand.partOfSpeech,
          englishGloss: cand.englishGloss,
        });
      }

      const tier = cand.rankTuple[0];
      tierCounts[tier] = (tierCounts[tier] || 0) + 1;
      posCounts[cand.posTag] = (posCounts[cand.posTag] || 0) + 1;

      entries.push({
        id: entryId,
        conceptId,
        entSeq: cand.entSeq,
        term: cand.term,
        reading: cand.reading,
        partOfSpeech: cand.partOfSpeech,
        posTags: [cand.posTag],
        englishGloss: cand.englishGloss,
        frequencyRank,
      });
    });

    const poolPayload = {
      format: "kotoba-jmdict-v17-pool",
      version: 1,
      packKey,
      pack: {
        packId: `kotoba-jmdict-${packKey}-50k-th-v17`,
        name: `Kotoba JMdict Extension ${p + 1} Thai (v17 · 50,000 Words)`,
        version: "1.0.0",
        sourceLanguage: "Japanese",
        license: PACK_LICENSE,
        attribution:
          "Derived from JMdict (EDRDG, CC BY-SA 4.0), modified: Thai glosses machine-generated with Google Gemini and not human-reviewed",
        priority,
        note: `JMdict v17 extension pack ${p + 1}/4 (${(p * PACK_SIZE + 1).toLocaleString()}–${((p + 1) * PACK_SIZE).toLocaleString()}, zero overlap with Starter & v16-all); reviewStatus is pending human review.`,
        reviewStatus: "pending",
      },
      stats: {
        entryCount: entries.length,
        uniqueConceptCount: concepts.length,
        sharedVariantSavings: entries.length - concepts.length,
        tierCounts,
        posCounts: Object.fromEntries(Object.entries(posCounts).sort((a, b) => b[1] - a[1])),
      },
      concepts,
      entries,
    };

    const outPath = path.join(V17_OUT_DIR, `pool-${packKey}-v17.json`);
    fs.writeFileSync(outPath, JSON.stringify(poolPayload) + "\n", "utf8");

    packSummaries.push({
      packKey,
      priority,
      entryCount: entries.length,
      uniqueConceptCount: concepts.length,
      chunksNeeded: Math.ceil(concepts.length / 100),
      tierCounts,
      topPos: Object.entries(posCounts)
        .sort((a, b) => b[1] - a[1])
        .slice(0, 6)
        .map(([k, v]) => `${k}:${v}`)
        .join(", "),
      samples: entries.slice(0, 8).map((e) => `${e.term} (${e.reading}, ${e.posTags[0]})`),
    });

    console.log(
      `[prep-v17] wrote ${outPath}: entries=${entries.length}, uniqueConcepts=${concepts.length} (${Math.ceil(concepts.length / 100)} chunks of 100), tiers=${JSON.stringify(tierCounts)}`
    );
  }

  // Write prep report markdown
  const totalUniqueConcepts = packSummaries.reduce((s, p) => s + p.uniqueConceptCount, 0);
  const totalChunks = packSummaries.reduce((s, p) => s + p.chunksNeeded, 0);
  const mdLines = [
    "# Kotoba JMdict v17 — 200,000-Word Extension Prep Report (4 × 50,000 Packs, Zero-Duplicate)",
    "",
    `- **Source:** \`data-src/JMdict_e.gz\` (${entryBlocks.length.toLocaleString()} raw XML entries)`,
    `- **Global Blacklist Excluded:** ${existingKeys.size.toLocaleString()} canonical keys (Starter 572 + v16-all 27,829)`,
    `- **Eligible Non-Existing Modern Candidates:** ${allCandidates.length.toLocaleString()}`,
    `- **Selected for v17:** **${TARGET_TOTAL.toLocaleString()} entries** across 4 non-overlapping 50,000-word packs`,
    `- **Unique Concepts to Translate:** **${totalUniqueConcepts.toLocaleString()}** (${totalChunks} chunks × 100 concepts; variant sharing saves ${(TARGET_TOTAL - totalUniqueConcepts).toLocaleString()} redundant translations)`,
    `- **Verified Zero Duplicates:** 0 overlap with Starter, 0 overlap with v16-all, 0 overlap across ext1–ext4`,
    "",
    "## Pack Breakdown",
    "",
    "| Pack | Priority | Entries | Unique Concepts | Chunks (100/chunk) | Tiers (T1/T2/T3/T4) | Top POS |",
    "| --- | ---: | ---: | ---: | ---: | --- | --- |",
    ...packSummaries.map(
      (s) =>
        `| \`${s.packKey}\` | ${s.priority} | ${s.entryCount.toLocaleString()} | ${s.uniqueConceptCount.toLocaleString()} | ${s.chunksNeeded} | ${s.tierCounts[1]}/${s.tierCounts[2]}/${s.tierCounts[3]}/${s.tierCounts[4]} | ${s.topPos} |`
    ),
    "",
    "## First 8 Sample Words Per Pack",
    "",
    ...packSummaries.map((s) => `- **${s.packKey}**: ${s.samples.join(" · ")}`),
    "",
  ];
  fs.writeFileSync(REPORT_PATH, mdLines.join("\n"), "utf8");
  console.log(`[prep-v17] report saved to ${REPORT_PATH}`);
  console.log(
    `[prep-v17] DONE! Total entries=${TARGET_TOTAL}, uniqueConcepts=${totalUniqueConcepts}, totalChunks=${totalChunks}`
  );
}

main();
