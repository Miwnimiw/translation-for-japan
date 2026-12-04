"use strict";

const crypto = require("node:crypto");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { app, nativeImage } = require("electron");

const REPO_ROOT = path.resolve(__dirname, "..", "..");
const imageHashMod = require(path.join(REPO_ROOT, "electron", "dist", "image-hash.js"));

const OUT_DIR = process.env.KOTOBA_DD_AUDIT_DIR || path.join(os.tmpdir(), "kotoba-dd-audit");
const MODE = process.argv.includes("--post") ? "post" : "baseline";
const REPORT_MD = path.join(REPO_ROOT, "docs", "audit", "duplicate-detection-phase2-measurements.md");
const VECTORS_JSON = path.join(REPO_ROOT, "docs", "audit", "dd-phase2-vectors.json");

function lumaFromBgra(buf, idx) {
  const b = buf[idx];
  const g = buf[idx + 1];
  const r = buf[idx + 2];
  return 0.299 * r + 0.587 * g + 0.114 * b;
}

function computeDHash16x16FromBgra(pixels, width = 17, height = 16) {
  const luma = new Float64Array(width * height);
  for (let i = 0; i < width * height; i++) {
    luma[i] = lumaFromBgra(pixels, i * 4);
  }
  const bits = new Uint8Array(256);
  let k = 0;
  for (let row = 0; row < height; row++) {
    const off = row * width;
    for (let col = 0; col < width - 1; col++) {
      bits[k++] = luma[off + col] > luma[off + col + 1] ? 1 : 0;
    }
  }
  return bits;
}

function hammingBits(a, b) {
  let d = 0;
  for (let i = 0; i < a.length; i++) {
    if (a[i] !== b[i]) d++;
  }
  return d;
}

function computeGrayThumbFromBgra(pixels, count) {
  const out = new Uint8Array(count);
  for (let i = 0; i < count; i++) {
    out[i] = Math.round(lumaFromBgra(pixels, i * 4));
  }
  return out;
}

function thumbMad(a, b) {
  let sum = 0;
  for (let i = 0; i < a.length; i++) {
    sum += Math.abs(a[i] - b[i]);
  }
  return sum / a.length;
}

function thumbMaxBlockMad(a, b, w, h, blockW = 8, blockH = 8) {
  let maxBlock = 0;
  for (let by = 0; by < h; by += blockH) {
    for (let bx = 0; bx < w; bx += blockW) {
      let sum = 0;
      let n = 0;
      for (let y = by; y < Math.min(h, by + blockH); y++) {
        for (let x = bx; x < Math.min(w, bx + blockW); x++) {
          const idx = y * w + x;
          sum += Math.abs(a[idx] - b[idx]);
          n++;
        }
      }
      const avg = n > 0 ? sum / n : 0;
      if (avg > maxBlock) maxBlock = avg;
    }
  }
  return maxBlock;
}

function computeOriginalPixelBlankMetrics(rawBgra, width, height) {
  const total = width * height;
  const luma = new Uint8Array(total);
  const hist = new Uint32Array(256);

  for (let i = 0; i < total; i++) {
    const y = Math.max(0, Math.min(255, Math.round(lumaFromBgra(rawBgra, i * 4))));
    luma[i] = y;
    hist[y]++;
  }

  // Exact median luminance via histogram
  const half = total >>> 1;
  let acc = 0;
  let median = 0;
  for (let v = 0; v < 256; v++) {
    acc += hist[v];
    if (acc > half) {
      median = v;
      break;
    }
  }

  // Interior region (skip 2px outer border so 1px window frames don't fool blank guard)
  const margin = width > 8 && height > 8 ? 2 : 0;
  const x0 = margin;
  const y0 = margin;
  const x1 = width - margin;
  const y1 = height - margin;
  const interiorCount = Math.max(1, (x1 - x0) * (y1 - y0));

  let dev12 = 0;
  let dev16 = 0;
  let dev20 = 0;
  let edge12 = 0;
  let edge16 = 0;
  let edge20 = 0;
  let maxGrad = 0;

  for (let y = y0; y < y1; y++) {
    const rowOff = y * width;
    for (let x = x0; x < x1; x++) {
      const idx = rowOff + x;
      const v = luma[idx];
      const d = Math.abs(v - median);
      if (d >= 12) dev12++;
      if (d >= 16) dev16++;
      if (d >= 20) dev20++;

      let g = 0;
      if (x + 1 < x1) {
        const gx = Math.abs(v - luma[idx + 1]);
        if (gx > g) g = gx;
      }
      if (y + 1 < y1) {
        const gy = Math.abs(v - luma[idx + width]);
        if (gy > g) g = gy;
      }
      if (g > maxGrad) maxGrad = g;
      if (g >= 12) edge12++;
      if (g >= 16) edge16++;
      if (g >= 20) edge20++;
    }
  }

  return {
    median,
    devFrac12: dev12 / interiorCount,
    devFrac16: dev16 / interiorCount,
    devFrac20: dev20 / interiorCount,
    edgeFrac12: edge12 / interiorCount,
    edgeFrac16: edge16 / interiorCount,
    edgeFrac20: edge20 / interiorCount,
    edgeCount16: edge16,
    maxGrad,
  };
}

function extractFeatures(fullPath) {
  const bytes = fs.readFileSync(fullPath);
  const sha256 = crypto.createHash("sha256").update(bytes).digest("hex");
  const img = nativeImage.createFromPath(fullPath);
  if (img.isEmpty()) {
    throw new Error(`Failed to decode image: ${fullPath}`);
  }
  const size = img.getSize();

  // Real Electron downscale path: nativeImage.resize(...).toBitmap() (BGRA)
  const bmp9x8 = img.resize({ width: 9, height: 8, quality: "good" }).toBitmap();
  const h64 = imageHashMod.computeDHashFromPixels(bmp9x8, "bgra");

  const bmp17x16 = img.resize({ width: 17, height: 16, quality: "good" }).toBitmap();
  const bits256 = computeDHash16x16FromBgra(bmp17x16, 17, 16);

  const bmp48x16 = img.resize({ width: 48, height: 16, quality: "good" }).toBitmap();
  const thumb48x16 = computeGrayThumbFromBgra(bmp48x16, 48 * 16);

  const bmp64x16 = img.resize({ width: 64, height: 16, quality: "good" }).toBitmap();
  const thumb64x16 = computeGrayThumbFromBgra(bmp64x16, 64 * 16);

  // Also test new implementation's blank guard if present in Stage 3 post-mode
  let postBlankResult = null;
  let rawBitmap = null;
  if (typeof imageHashMod.detectBlankFromPixels === "function") {
    rawBitmap = img.toBitmap();
    postBlankResult = imageHashMod.detectBlankFromPixels(rawBitmap, "bgra", size.width, size.height);
  }

  return {
    sha256,
    width: size.width,
    height: size.height,
    dHash64: h64.dHash,
    luminanceVariance9x8: h64.luminanceVariance,
    isLikelyBlank9x8: h64.isLikelyBlank,
    bits256,
    thumb48x16,
    thumb64x16,
    bmp9x8: Array.from(bmp9x8),
    postBlankResult,
    getRawBitmap: () => {
      if (!rawBitmap) rawBitmap = img.toBitmap();
      return rawBitmap;
    },
  };
}

function summarizeNumbers(arr) {
  if (arr.length === 0) return { min: 0, p50: 0, p95: 0, max: 0 };
  const sorted = [...arr].sort((a, b) => a - b);
  return {
    min: sorted[0],
    p50: sorted[Math.floor(sorted.length * 0.5)],
    p95: sorted[Math.floor(sorted.length * 0.95)],
    max: sorted[sorted.length - 1],
  };
}

function run() {
  const manifestPath = path.join(OUT_DIR, "manifest.json");
  if (!fs.existsSync(manifestPath)) {
    throw new Error(`Manifest missing at ${manifestPath}`);
  }
  const manifest = JSON.parse(fs.readFileSync(manifestPath, "utf-8").replace(/^\uFEFF/, ""));

  // Extract features for corpus
  const corpusFeatures = new Map();
  const byGroup = new Map();
  for (const entry of manifest.corpus) {
    const feat = extractFeatures(path.join(OUT_DIR, entry.path));
    const rec = { ...entry, feat };
    corpusFeatures.set(entry.id, rec);
    if (!byGroup.has(entry.groupId)) byGroup.set(entry.groupId, []);
    byGroup.get(entry.groupId).push(rec);
  }

  // (a) Different-sentence pairs within each (geometry, font, colors) group
  const diffPairs = [];
  const hist64 = new Array(65).fill(0);
  let countLe3 = 0;
  let countLe6 = 0;
  let countLe10 = 0;
  let minDist64 = 64;
  let minDist256 = 256;
  let minMad48 = Infinity;
  let minMad64 = Infinity;
  let minBlockMad48 = Infinity;

  for (const [groupId, items] of byGroup.entries()) {
    for (let i = 0; i < items.length; i++) {
      for (let j = i + 1; j < items.length; j++) {
        const a = items[i];
        const b = items[j];
        const d64 = imageHashMod.hammingDistanceHex64(a.feat.dHash64, b.feat.dHash64);
        const d256 = hammingBits(a.feat.bits256, b.feat.bits256);
        const mad48 = thumbMad(a.feat.thumb48x16, b.feat.thumb48x16);
        const mad64 = thumbMad(a.feat.thumb64x16, b.feat.thumb64x16);
        const blockMad48 = thumbMaxBlockMad(a.feat.thumb48x16, b.feat.thumb48x16, 48, 16);

        hist64[d64]++;
        if (d64 <= 3) countLe3++;
        if (d64 <= 6) countLe6++;
        if (d64 <= 10) countLe10++;
        if (d64 < minDist64) minDist64 = d64;
        if (d256 < minDist256) minDist256 = d256;
        if (mad48 < minMad48) minMad48 = mad48;
        if (mad64 < minMad64) minMad64 = mad64;
        if (blockMad48 < minBlockMad48) minBlockMad48 = blockMad48;

        diffPairs.push({
          groupId,
          aId: a.id,
          bId: b.id,
          aText: a.text,
          bText: b.text,
          d64,
          d256,
          mad48,
          mad64,
          blockMad48,
        });
      }
    }
  }

  diffPairs.sort((x, y) => x.d64 - y.d64 || x.d256 - y.d256 || x.mad48 - y.mad48);
  const closest10By64 = diffPairs.slice(0, 10);
  const closest10By256 = [...diffPairs].sort((x, y) => x.d256 - y.d256 || x.mad48 - y.mad48).slice(0, 10);
  const closest10ByMad48 = [...diffPairs].sort((x, y) => x.mad48 - y.mad48).slice(0, 10);

  // (b) Same-sentence perturbations
  const perturbResults = [];
  const perturbByKind = new Map();
  for (const p of manifest.perturbations) {
    const base = corpusFeatures.get(p.baseId);
    const pFeat = extractFeatures(path.join(OUT_DIR, p.path));
    const d64 = imageHashMod.hammingDistanceHex64(base.feat.dHash64, pFeat.dHash64);
    const d256 = hammingBits(base.feat.bits256, pFeat.bits256);
    const mad48 = thumbMad(base.feat.thumb48x16, pFeat.thumb48x16);
    const mad64 = thumbMad(base.feat.thumb64x16, pFeat.thumb64x16);
    const blockMad48 = thumbMaxBlockMad(base.feat.thumb48x16, pFeat.thumb48x16, 48, 16);
    const dimCompat = imageHashMod.areDimensionsCompatible(base.feat.width, base.feat.height, pFeat.width, pFeat.height);
    const exactSha = base.feat.sha256 === pFeat.sha256;

    const rec = {
      baseId: p.baseId,
      kind: p.kind,
      text: p.text,
      d64,
      d256,
      mad48,
      mad64,
      blockMad48,
      dimCompat,
      exactSha,
      baseFeat: base.feat,
      pFeat,
    };
    perturbResults.push(rec);
    if (!perturbByKind.has(p.kind)) perturbByKind.set(p.kind, []);
    perturbByKind.get(p.kind).push(rec);
  }

  const allPerturbD64 = summarizeNumbers(perturbResults.map((r) => r.d64));
  const allPerturbD256 = summarizeNumbers(perturbResults.map((r) => r.d256));
  const allPerturbMad48 = summarizeNumbers(perturbResults.map((r) => r.mad48));
  const allPerturbMad64 = summarizeNumbers(perturbResults.map((r) => r.mad64));
  const allPerturbBlockMad48 = summarizeNumbers(perturbResults.map((r) => r.blockMad48));

  // Evaluate candidate two-stage schemes: d64 <= T64 AND mad48 <= TMad (and also 256-bit)
  const diffFilterD64Le10 = diffPairs.filter((p) => p.d64 <= 10);
  const diffMinMadWhenD64Le10 = diffFilterD64Le10.length
    ? Math.min(...diffFilterD64Le10.map((p) => p.mad48))
    : Infinity;
  const diffMinBlockMadWhenD64Le10 = diffFilterD64Le10.length
    ? Math.min(...diffFilterD64Le10.map((p) => p.blockMad48))
    : Infinity;

  // (c) Blank guard measurements
  const blankResults = [];
  for (const b of manifest.blankGuard) {
    const feat = extractFeatures(path.join(OUT_DIR, b.path));
    const rawMetrics = computeOriginalPixelBlankMetrics(feat.getRawBitmap(), feat.width, feat.height);
    blankResults.push({
      id: b.id,
      expected: b.expected,
      description: b.description,
      width: feat.width,
      height: feat.height,
      luminanceVariance9x8: feat.luminanceVariance9x8,
      currentIsLikelyBlank9x8: feat.isLikelyBlank9x8,
      postBlankResult: feat.postBlankResult,
      ...rawMetrics,
    });
  }

  // Evaluate post-hardening scheme if MODE === "post"
  let postFalseMatches = null;
  let postSameMatches = null;
  if (MODE === "post") {
    const ocrCacheMod = require(path.join(REPO_ROOT, "electron", "dist", "ocr-cache.js"));
    const perceptualEnabled = Boolean(imageHashMod.PERCEPTUAL_MATCHING_ENABLED);
    postFalseMatches = 0;
    for (const [groupId, items] of byGroup.entries()) {
      const cache = ocrCacheMod.createPersistentOcrCache({ maxEntries: 500 });
      for (const item of items) {
        const hit = cache.lookup({
          sha256: item.feat.sha256,
          dHash: item.feat.dHash64,
          width: item.feat.width,
          height: item.feat.height,
          engine: "gemini",
          language: "Japanese",
          route: "normal",
          thumb: item.feat.thumb48x16,
        });
        if (hit && hit.entry.text !== item.text) {
          postFalseMatches++;
        }
        cache.store({
          sha256: item.feat.sha256,
          dHash: item.feat.dHash64,
          width: item.feat.width,
          height: item.feat.height,
          text: item.text,
          engine: "gemini",
          language: "Japanese",
          route: "normal",
          thumb: item.feat.thumb48x16,
        });
      }
    }
    postSameMatches = { total: perturbResults.length, matched: 0, exact: 0, perceptual: 0, perceptualEnabled };
    for (const p of perturbResults) {
      const cache = ocrCacheMod.createPersistentOcrCache({ maxEntries: 10 });
      cache.store({
        sha256: p.baseFeat.sha256,
        dHash: p.baseFeat.dHash64,
        width: p.baseFeat.width,
        height: p.baseFeat.height,
        text: p.text,
        engine: "gemini",
        language: "Japanese",
        route: "normal",
        thumb: p.baseFeat.thumb48x16,
      });
      const hit = cache.lookup({
        sha256: p.pFeat.sha256,
        dHash: p.pFeat.dHash64,
        width: p.pFeat.width,
        height: p.pFeat.height,
        engine: "gemini",
        language: "Japanese",
        route: "normal",
        thumb: p.pFeat.thumb48x16,
      });
      if (hit && hit.entry.text === p.text) {
        postSameMatches.matched++;
        if (hit.matchType === "exact") postSameMatches.exact++;
        else postSameMatches.perceptual++;
      }
    }
  }

  // Format report markdown
  const lines = [];
  if (MODE === "baseline") {
    lines.push("# Kotoba — Phase 2 OCR Duplicate Detection Measurements");
    lines.push("");
    lines.push(`- **Generated:** ${new Date().toISOString()}`);
    lines.push(`- **Runtime:** Electron ${process.versions.electron} (real \`nativeImage.resize(...).toBitmap()\` BGRA path)`);
    lines.push(`- **Code under test:** \`electron/dist/image-hash.js\` (\`computeDHashFromPixels\`, \`hammingDistanceHex64\`, \`areDimensionsCompatible\`)`);
    lines.push(`- **Corpus:** ${manifest.sentenceCount} distinct Japanese sentences (6–30 chars, incl. small/full kana & 1-char diff pairs) × ${byGroup.size} groups (800×120, Yu Gothic / MS Gothic / Meiryo, 24px / 32px, light / dark) = **${manifest.corpus.length} images**, **${diffPairs.length} different-sentence pairs**`);
    lines.push(`- **Same-sentence perturbations:** **${perturbResults.length} cases** (16 base images × 9 perturbations: shift 1/2/3px, 2×2px, crop ±2px, rescale 98%/102%, JPEG q80)`);
    lines.push(`- **Blank guard corpus:** **${blankResults.length} cases** (12 must-ACCEPT, 8 must-REJECT)`);
    lines.push("");

    lines.push("## 1. Different-Sentence Pair Distances (Same Geometry, Font, Colors)");
    lines.push("");
    lines.push("| Metric | Min (all 11,352 diff pairs) | Count ≤ 3 | Count ≤ 6 | Count ≤ 10 |");
    lines.push("|---|---:|---:|---:|---:|");
    lines.push(`| Current 64-bit dHash (9×8) | **${minDist64}** | **${countLe3}** | **${countLe6}** | **${countLe10}** |`);
    lines.push(`| Candidate 256-bit dHash (17×16) | **${minDist256}** | ${diffPairs.filter((p) => p.d256 <= 3).length} | ${diffPairs.filter((p) => p.d256 <= 6).length} | ${diffPairs.filter((p) => p.d256 <= 10).length} |`);
    lines.push(`| Candidate 48×16 Grayscale MAD | **${minMad48.toFixed(3)}** | ${diffPairs.filter((p) => p.mad48 <= 3).length} | ${diffPairs.filter((p) => p.mad48 <= 6).length} | ${diffPairs.filter((p) => p.mad48 <= 10).length} |`);
    lines.push(`| Candidate 64×16 Grayscale MAD | **${minMad64.toFixed(3)}** | ${diffPairs.filter((p) => p.mad64 <= 3).length} | ${diffPairs.filter((p) => p.mad64 <= 6).length} | ${diffPairs.filter((p) => p.mad64 <= 10).length} |`);
    lines.push(`| Candidate 48×16 Max 8×8-Block MAD | **${minBlockMad48.toFixed(3)}** | ${diffPairs.filter((p) => p.blockMad48 <= 3).length} | ${diffPairs.filter((p) => p.blockMad48 <= 6).length} | ${diffPairs.filter((p) => p.blockMad48 <= 10).length} |`);
    lines.push("");

    lines.push("### 64-bit dHash Histogram (Different-Sentence Pairs, buckets 0..20 and >20)");
    lines.push("");
    const bucketRows = [];
    for (let b = 0; b <= 20; b++) {
      if (hist64[b] > 0 || b <= 10) bucketRows.push(`${b}: ${hist64[b]}`);
    }
    const gt20 = hist64.slice(21).reduce((a, b) => a + b, 0);
    bucketRows.push(`>20: ${gt20}`);
    lines.push("`" + bucketRows.join(" | ") + "`");
    lines.push("");

    lines.push("### 10 Closest Different-Sentence Pairs (by 64-bit dHash)");
    lines.push("");
    lines.push("| # | Group | Sentence A | Sentence B | d64 | d256 | MAD 48×16 | MaxBlock 48×16 |");
    lines.push("|---:|---|---|---|---:|---:|---:|---:|");
    closest10By64.forEach((p, i) => {
      lines.push(`| ${i + 1} | \`${p.groupId}\` | ${p.aText} | ${p.bText} | ${p.d64} | ${p.d256} | ${p.mad48.toFixed(2)} | ${p.blockMad48.toFixed(2)} |`);
    });
    lines.push("");

    lines.push("### 10 Closest Different-Sentence Pairs (by 256-bit dHash)");
    lines.push("");
    lines.push("| # | Group | Sentence A | Sentence B | d256 | d64 | MAD 48×16 | MaxBlock 48×16 |");
    lines.push("|---:|---|---|---|---:|---:|---:|---:|");
    closest10By256.forEach((p, i) => {
      lines.push(`| ${i + 1} | \`${p.groupId}\` | ${p.aText} | ${p.bText} | ${p.d256} | ${p.d64} | ${p.mad48.toFixed(2)} | ${p.blockMad48.toFixed(2)} |`);
    });
    lines.push("");

    lines.push("### 10 Closest Different-Sentence Pairs (by 48×16 MAD)");
    lines.push("");
    lines.push("| # | Group | Sentence A | Sentence B | MAD 48×16 | MaxBlock 48×16 | d64 | d256 |");
    lines.push("|---:|---|---|---|---:|---:|---:|---:|");
    closest10ByMad48.forEach((p, i) => {
      lines.push(`| ${i + 1} | \`${p.groupId}\` | ${p.aText} | ${p.bText} | ${p.mad48.toFixed(2)} | ${p.blockMad48.toFixed(2)} | ${p.d64} | ${p.d256} |`);
    });
    lines.push("");

    lines.push("## 2. Same-Sentence Perturbations (144 Cases)");
    lines.push("");
    lines.push("| Perturbation | Count | d64 (min / p50 / max) | d256 (min / p50 / max) | MAD 48×16 (min / p50 / max) | MaxBlock 48×16 (max) | DimCompat |");
    lines.push("|---|---:|---|---|---|---|---|");
    for (const [kind, list] of perturbByKind.entries()) {
      const s64 = summarizeNumbers(list.map((r) => r.d64));
      const s256 = summarizeNumbers(list.map((r) => r.d256));
      const sm48 = summarizeNumbers(list.map((r) => r.mad48));
      const sbm48 = summarizeNumbers(list.map((r) => r.blockMad48));
      const compat = list.filter((r) => r.dimCompat).length;
      lines.push(`| \`${kind}\` | ${list.length} | ${s64.min} / ${s64.p50} / ${s64.max} | ${s256.min} / ${s256.p50} / ${s256.max} | ${sm48.min.toFixed(2)} / ${sm48.p50.toFixed(2)} / ${sm48.max.toFixed(2)} | ${sbm48.max.toFixed(2)} | ${compat}/${list.length} |`);
    }
    lines.push(`| **ALL** | **${perturbResults.length}** | **${allPerturbD64.min} / ${allPerturbD64.p50} / ${allPerturbD64.max}** | **${allPerturbD256.min} / ${allPerturbD256.p50} / ${allPerturbD256.max}** | **${allPerturbMad48.min.toFixed(2)} / ${allPerturbMad48.p50.toFixed(2)} / ${allPerturbMad48.max.toFixed(2)}** | **${allPerturbBlockMad48.max.toFixed(2)}** | ${perturbResults.filter((r) => r.dimCompat).length}/${perturbResults.length} |`);
    lines.push("");

    lines.push("## 3. Candidate Scheme Separation Summary (Decision Table Inputs)");
    lines.push("");
    lines.push("| Scheme | Max Same-Sentence Distance | Min Different-Sentence Distance | Separation Gap | Satisfies Stage 3 Decision Rule? |");
    lines.push("|---|---:|---:|---:|---|");
    const gap64 = minDist64 - allPerturbD64.max;
    const gap256 = minDist256 - allPerturbD256.max;
    const gapMad48 = minMad48 - allPerturbMad48.max;
    const gapMad48Filter = diffMinMadWhenD64Le10 - allPerturbMad48.max;
    lines.push(`| Current 64-bit dHash (9×8) | ${allPerturbD64.max} bits | ${minDist64} bits (${countLe3} pairs ≤ 3) | ${gap64} bits | ${gap64 >= 2 ? "YES" : "NO (overlap)"} |`);
    lines.push(`| Candidate 256-bit dHash (17×16) | ${allPerturbD256.max} bits | ${minDist256} bits | ${gap256} bits | ${gap256 >= 26 ? "YES" : "NO (overlap)"} |`);
    lines.push(`| Candidate 64-bit (≤10) + 48×16 MAD | ${allPerturbMad48.max.toFixed(2)} | ${diffMinMadWhenD64Le10 === Infinity ? "∞" : diffMinMadWhenD64Le10.toFixed(2)} (global min ${minMad48.toFixed(2)}) | ${gapMad48Filter === Infinity ? "∞" : gapMad48Filter.toFixed(2)} (global ${gapMad48.toFixed(2)}) | ${gapMad48 > 0 && gapMad48 >= 0.1 * minMad48 ? "CHECK" : "NO (overlap)"} |`);
    lines.push("");

    lines.push("## 4. Blank Guard Measurements (Current 9×8 Grid vs. Original Full-Resolution Pixels)");
    lines.push("");
    lines.push("Note: Current `luminanceVariance` is computed on the **9×8 downscaled grid** (`electron/image-hash.ts:18-73`). Candidate metrics (`devFrac*`, `edgeFrac*`, `maxGrad`) are computed on **original full-resolution interior pixels** (excluding 2 px outer frame).");
    lines.push("");
    lines.push("| Case ID | Expected | 9×8 Var (`<4.0`=blank) | Current Verdict | Orig `devFrac16` | Orig `edgeFrac16` | Orig `edgeCount16` | Orig `maxGrad` |");
    lines.push("|---|---|---:|---|---:|---:|---:|---:|");
    let currentAcceptErrors = 0;
    let currentRejectErrors = 0;
    for (const r of blankResults) {
      const curVerdict = r.currentIsLikelyBlank9x8 ? "REJECT" : "ACCEPT";
      const ok = curVerdict === r.expected;
      if (!ok && r.expected === "ACCEPT") currentAcceptErrors++;
      if (!ok && r.expected === "REJECT") currentRejectErrors++;
      lines.push(`| \`${r.id}\` | ${r.expected} | ${r.luminanceVariance9x8.toFixed(3)} | ${curVerdict} (${ok ? "OK" : "**FAIL**"}) | ${(r.devFrac16 * 100).toFixed(3)}% | ${(r.edgeFrac16 * 100).toFixed(3)}% | ${r.edgeCount16} | ${r.maxGrad} |`);
    }
    lines.push("");
    lines.push(`- **Current 9×8 blank guard failures:** ${currentAcceptErrors} false REJECTs (must-ACCEPT rejected!), ${currentRejectErrors} false ACCEPTs (must-REJECT accepted).`);
    lines.push("");

    fs.writeFileSync(REPORT_MD, lines.join("\n"), "utf-8");

    // Save compact numeric regression vectors (NO image files in repo)
    const closestVectorPairs = closest10By64.slice(0, 5).map((p) => {
      const a = corpusFeatures.get(p.aId);
      const b = corpusFeatures.get(p.bId);
      return {
        groupId: p.groupId,
        aText: p.aText,
        bText: p.bText,
        d64: p.d64,
        d256: p.d256,
        mad48: Number(p.mad48.toFixed(3)),
        a: { sha256: a.feat.sha256, dHash64: a.feat.dHash64, width: a.feat.width, height: a.feat.height, bmp9x8: a.feat.bmp9x8 },
        b: { sha256: b.feat.sha256, dHash64: b.feat.dHash64, width: b.feat.width, height: b.feat.height, bmp9x8: b.feat.bmp9x8 },
      };
    });
    const worstSameVectors = [...perturbResults]
      .sort((a, b) => b.d64 - a.d64 || b.mad48 - a.mad48)
      .slice(0, 5)
      .map((p) => ({
        baseId: p.baseId,
        kind: p.kind,
        text: p.text,
        d64: p.d64,
        d256: p.d256,
        mad48: Number(p.mad48.toFixed(3)),
        base: { sha256: p.baseFeat.sha256, dHash64: p.baseFeat.dHash64, width: p.baseFeat.width, height: p.baseFeat.height },
        perturbed: { sha256: p.pFeat.sha256, dHash64: p.pFeat.dHash64, width: p.pFeat.width, height: p.pFeat.height },
      }));
    const blankSummaryVectors = blankResults.map((r) => ({
      id: r.id,
      expected: r.expected,
      width: r.width,
      height: r.height,
      luminanceVariance9x8: Number(r.luminanceVariance9x8.toFixed(4)),
      devFrac16: Number(r.devFrac16.toFixed(6)),
      edgeFrac16: Number(r.edgeFrac16.toFixed(6)),
      edgeCount16: r.edgeCount16,
      maxGrad: r.maxGrad,
    }));

    fs.writeFileSync(
      VECTORS_JSON,
      JSON.stringify(
        {
          generatedAt: new Date().toISOString(),
          summary: {
            diffPairCount: diffPairs.length,
            d64MinDiff: minDist64,
            d64CountLe3: countLe3,
            d64CountLe6: countLe6,
            d64CountLe10: countLe10,
            d256MinDiff: minDist256,
            mad48MinDiff: Number(minMad48.toFixed(3)),
            sameMaxD64: allPerturbD64.max,
            sameMaxD256: allPerturbD256.max,
            sameMaxMad48: Number(allPerturbMad48.max.toFixed(3)),
            currentBlankFalseRejects: currentAcceptErrors,
            currentBlankFalseAccepts: currentRejectErrors,
          },
          closestDifferentPairs: closestVectorPairs,
          worstSameSentenceCases: worstSameVectors,
          blankGuardSummary: blankSummaryVectors,
        },
        null,
        2
      ),
      "utf-8"
    );

    console.log(
      JSON.stringify(
        {
          mode: MODE,
          diffPairs: diffPairs.length,
          d64MinDiff: minDist64,
          d64CountLe3: countLe3,
          d64CountLe6: countLe6,
          d64CountLe10: countLe10,
          d256MinDiff: minDist256,
          mad48MinDiff: Number(minMad48.toFixed(3)),
          sameMaxD64: allPerturbD64.max,
          sameMaxD256: allPerturbD256.max,
          sameMaxMad48: Number(allPerturbMad48.max.toFixed(3)),
          currentBlankFalseRejects: currentAcceptErrors,
          currentBlankFalseAccepts: currentRejectErrors,
        },
        null,
        2
      )
    );
  } else {
    // Post-hardening append mode
    const postLines = [];
    postLines.push("");
    postLines.push("---");
    postLines.push("");
    postLines.push("## 5. Post-Hardening Re-Measurement (Stage 3 Verification)");
    postLines.push("");
    postLines.push(`- **Measured At:** ${new Date().toISOString()}`);
    postLines.push(`- **Perceptual Matching Enabled:** \`${postSameMatches.perceptualEnabled}\``);
    postLines.push(`- **Different-sentence false matches (11,352 pairs across 12 groups):** **${postFalseMatches}** (target: 0)`);
    postLines.push(`- **Same-sentence perturbation hits:** ${postSameMatches.matched}/${postSameMatches.total} (exact: ${postSameMatches.exact}, perceptual: ${postSameMatches.perceptual})`);
    postLines.push("");
    postLines.push("### Post-Hardening Blank Guard Results (Original-Pixel Detector)");
    postLines.push("");
    postLines.push("| Case ID | Expected | Post Verdict | Match? | Interior `edgeCount` | Interior `devFrac` | `maxGrad` |");
    postLines.push("|---|---|---|---|---:|---:|---:|");
    let postAcceptFails = 0;
    let postRejectFails = 0;
    for (const r of blankResults) {
      const verdict = r.postBlankResult?.isLikelyBlank ? "REJECT" : "ACCEPT";
      const ok = verdict === r.expected;
      if (!ok && r.expected === "ACCEPT") postAcceptFails++;
      if (!ok && r.expected === "REJECT") postRejectFails++;
      postLines.push(`| \`${r.id}\` | ${r.expected} | ${verdict} | ${ok ? "PASS" : "**FAIL**"} | ${r.postBlankResult?.interiorEdgeCount ?? "-"} | ${r.postBlankResult ? (r.postBlankResult.interiorDevFraction * 100).toFixed(3) + "%" : "-"} | ${r.postBlankResult?.maxInteriorGradient ?? "-"} |`);
    }
    postLines.push("");
    postLines.push(`- **Post-hardening blank guard errors:** **${postAcceptFails}** false REJECTs, **${postRejectFails}** false ACCEPTs.`);
    postLines.push("");

    fs.appendFileSync(REPORT_MD, postLines.join("\n"), "utf-8");
    console.log(
      JSON.stringify(
        {
          mode: MODE,
          postFalseMatches,
          postSameMatches,
          postAcceptFails,
          postRejectFails,
        },
        null,
        2
      )
    );
  }
}

app.whenReady().then(() => {
  try {
    run();
    app.exit(0);
  } catch (err) {
    console.error(err);
    app.exit(1);
  }
});
