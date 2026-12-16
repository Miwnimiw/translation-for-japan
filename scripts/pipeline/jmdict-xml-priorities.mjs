/**
 * Dependency-free parser for raw EDRDG `JMdict_e` XML (plain or `.gz`).
 *
 * Extracts ONLY what Kotoba Phase 1.5 frequency ranking needs:
 *   - `<ent_seq>` (JMdict entry id)
 *   - `<k_ele>`: `<keb>` and its `<ke_pri>` priority tags
 *   - `<r_ele>`: `<reb>` and its `<re_pri>` priority tags
 *
 * DOCTYPE entities (such as `&v1;`, `&n;`) are NEVER resolved — POS/misc tags
 * are ignored here, and only the 5 standard XML character entities are decoded
 * inside `<keb>`/`<reb>` text if ever present.
 */

import fs from "node:fs";
import path from "node:path";
import zlib from "node:zlib";

function decodeBasicXmlEntities(text) {
  if (!text.includes("&")) return text;
  return text
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'");
}

function extractAllTagTexts(block, tagName) {
  const openTag = `<${tagName}>`;
  const closeTag = `</${tagName}>`;
  const out = [];
  let pos = 0;
  while (true) {
    const start = block.indexOf(openTag, pos);
    if (start === -1) break;
    const textStart = start + openTag.length;
    const end = block.indexOf(closeTag, textStart);
    if (end === -1) break;
    out.push(decodeBasicXmlEntities(block.slice(textStart, end).trim()));
    pos = end + closeTag.length;
  }
  return out;
}

function extractFirstTagText(block, tagName) {
  const openTag = `<${tagName}>`;
  const closeTag = `</${tagName}>`;
  const start = block.indexOf(openTag);
  if (start === -1) return null;
  const textStart = start + openTag.length;
  const end = block.indexOf(closeTag, textStart);
  if (end === -1) return null;
  return decodeBasicXmlEntities(block.slice(textStart, end).trim());
}

function extractElementBlocks(entryXml, tagName) {
  const openTag = `<${tagName}>`;
  const closeTag = `</${tagName}>`;
  const out = [];
  let pos = 0;
  while (true) {
    const start = entryXml.indexOf(openTag, pos);
    if (start === -1) break;
    const bodyStart = start + openTag.length;
    const end = entryXml.indexOf(closeTag, bodyStart);
    if (end === -1) break;
    out.push(entryXml.slice(bodyStart, end));
    pos = end + closeTag.length;
  }
  return out;
}

/**
 * Finds `JMdict_e*` (XML or `.gz`) inside `dataSrcDir`.
 * Returns absolute path, or null if missing.
 */
export function findRawJmdictXmlPath(dataSrcDir) {
  if (!fs.existsSync(dataSrcDir)) return null;
  const candidates = fs
    .readdirSync(dataSrcDir)
    .filter((name) => name.startsWith("JMdict_e"))
    .sort();
  if (candidates.length === 0) return null;
  // Prefer plain XML if both plain and .gz exist; otherwise take first match.
  const plain = candidates.find((c) => !c.endsWith(".gz"));
  return path.join(dataSrcDir, plain ?? candidates[0]);
}

/**
 * Parses `JMdict_e` (XML or `.gz`) and returns a Map keyed by `ent_seq` string:
 *   ent_seq -> {
 *     kanjiPriorities: Map<string, string[]>,
 *     kanaPriorities: Map<string, string[]>,
 *   }
 */
export function loadJmdictXmlPriorities(xmlPath) {
  if (!xmlPath || !fs.existsSync(xmlPath)) {
    throw new Error(
      `Raw JMdict XML file (JMdict_e / JMdict_e.gz) not found at: ${xmlPath}`
    );
  }

  const rawBuf = fs.readFileSync(xmlPath);
  const xmlText = xmlPath.toLowerCase().endsWith(".gz")
    ? zlib.gunzipSync(rawBuf).toString("utf-8")
    : rawBuf.toString("utf-8");

  const byEntSeq = new Map();
  let totalEntriesParsed = 0;
  let entriesWithAnyPri = 0;
  let entriesWithNfPri = 0;

  let pos = xmlText.indexOf("<entry>");
  while (pos !== -1) {
    const end = xmlText.indexOf("</entry>", pos);
    if (end === -1) break;
    const block = xmlText.slice(pos + 7, end);
    pos = xmlText.indexOf("<entry>", end + 8);

    const entSeq = extractFirstTagText(block, "ent_seq");
    if (!entSeq) continue;

    totalEntriesParsed += 1;
    const kanjiPriorities = new Map();
    const kanaPriorities = new Map();
    let hasAnyPri = false;
    let hasNf = false;

    for (const kBlock of extractElementBlocks(block, "k_ele")) {
      const keb = extractFirstTagText(kBlock, "keb");
      if (!keb) continue;
      const pris = extractAllTagTexts(kBlock, "ke_pri");
      if (pris.length > 0) {
        hasAnyPri = true;
        if (pris.some((t) => /^nf\d{2}$/.test(t))) hasNf = true;
      }
      kanjiPriorities.set(keb, pris);
    }

    for (const rBlock of extractElementBlocks(block, "r_ele")) {
      const reb = extractFirstTagText(rBlock, "reb");
      if (!reb) continue;
      const pris = extractAllTagTexts(rBlock, "re_pri");
      if (pris.length > 0) {
        hasAnyPri = true;
        if (pris.some((t) => /^nf\d{2}$/.test(t))) hasNf = true;
      }
      kanaPriorities.set(reb, pris);
    }

    if (hasAnyPri) entriesWithAnyPri += 1;
    if (hasNf) entriesWithNfPri += 1;

    byEntSeq.set(entSeq, { kanjiPriorities, kanaPriorities });
  }

  return {
    xmlFileName: path.basename(xmlPath),
    totalEntriesParsed,
    entriesWithAnyPri,
    entriesWithNfPri,
    byEntSeq,
  };
}

/**
 * Evaluates Kotoba Phase 1.5 real frequency ranking tuple from raw JMdict priority tags.
 *
 * RANK FORMULA:
 * - Tier 0: has an `nfXX` tag (01..48), ordered by lowest `nf` number (`1..48`), then numeric `sourceId`.
 * - Tier 1: has `news1`, `ichi1`, `spec1`, or `gai1` (without `nf`), ordered by numeric `sourceId`.
 * - Tier 2: has `news2`, `ichi2`, `spec2`, or `gai2` only (no `nf`, no Tier 1), ordered by numeric `sourceId`.
 * - Tier 3: everything else, ordered by numeric `sourceId`.
 *
 * Lower (tier, nfNum, numericId) = more frequent.
 */
export function computeRealPriorityRankScore(priorityTags, numericId) {
  const tags = Array.isArray(priorityTags) ? priorityTags : [];
  let minNf = Infinity;
  let hasTier1 = false;
  let hasTier2 = false;

  for (const tag of tags) {
    const nfMatch = /^nf(\d{2})$/.exec(tag);
    if (nfMatch) {
      const n = Number(nfMatch[1]);
      if (n >= 1 && n <= 48 && n < minNf) {
        minNf = n;
      }
    } else if (
      tag === "news1" ||
      tag === "ichi1" ||
      tag === "spec1" ||
      tag === "gai1"
    ) {
      hasTier1 = true;
    } else if (
      tag === "news2" ||
      tag === "ichi2" ||
      tag === "spec2" ||
      tag === "gai2"
    ) {
      hasTier2 = true;
    }
  }

  if (Number.isFinite(minNf)) {
    return {
      tier: 0,
      nfNum: minNf,
      numericId,
      hasNf: true,
      priorities: Array.from(new Set(tags)).sort(),
    };
  }
  if (hasTier1) {
    return {
      tier: 1,
      nfNum: 999,
      numericId,
      hasNf: false,
      priorities: Array.from(new Set(tags)).sort(),
    };
  }
  if (hasTier2) {
    return {
      tier: 2,
      nfNum: 999,
      numericId,
      hasNf: false,
      priorities: Array.from(new Set(tags)).sort(),
    };
  }
  return {
    tier: 3,
    nfNum: 999,
    numericId,
    hasNf: false,
    priorities: Array.from(new Set(tags)).sort(),
  };
}

export function compareRealPriorityScores(a, b) {
  if (a.tier !== b.tier) return a.tier - b.tier;
  if (a.nfNum !== b.nfNum) return a.nfNum - b.nfNum;
  if (a.numericId !== b.numericId) return a.numericId - b.numericId;
  return 0;
}
