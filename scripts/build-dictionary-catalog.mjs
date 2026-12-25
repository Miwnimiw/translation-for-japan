/**
 * Compresses the 5 translated Kotoba JMdict packs from `data-out/translated/`
 * into `public/dictionaries/packs/*.json.gz` (~13.4 MB total for 227,829 entries)
 * so Kotoba can offer 1-click offline Download & Auto-Install directly in Dictionary Manager.
 *
 * Usage:
 *   node scripts/build-dictionary-catalog.mjs
 */

import fs from "node:fs";
import path from "node:path";
import zlib from "node:zlib";
import { DATA_OUT_DIR, ROOT_DIR, loadRepoTsModule } from "./pipeline/shared.mjs";

const SRC_DIR = path.join(DATA_OUT_DIR, "translated");
const DEST_DIR = path.join(ROOT_DIR, "public", "dictionaries", "packs");

const PACKS = [
  { slug: "v16-all", src: "kotoba-jmdict-all-th-v16.json", dest: "v16-all.json.gz" },
  { slug: "ext1", src: "kotoba-jmdict-ext1-50k-th-v17.json", dest: "ext1.json.gz" },
  { slug: "ext2", src: "kotoba-jmdict-ext2-50k-th-v17.json", dest: "ext2.json.gz" },
  { slug: "ext3", src: "kotoba-jmdict-ext3-50k-th-v17.json", dest: "ext3.json.gz" },
  { slug: "ext4", src: "kotoba-jmdict-ext4-50k-th-v17.json", dest: "ext4.json.gz" },
];

const dictCore = loadRepoTsModule("lib/dictionary-core.ts");
fs.mkdirSync(DEST_DIR, { recursive: true });

let totalRaw = 0;
let totalGz = 0;
const summary = [];

for (const item of PACKS) {
  const srcPath = path.join(SRC_DIR, item.src);
  if (!fs.existsSync(srcPath)) {
    throw new Error(`Missing translated pack: ${srcPath}`);
  }
  const rawBuf = fs.readFileSync(srcPath);
  const parsedJson = JSON.parse(rawBuf.toString("utf8"));
  const checked = dictCore.parseDictionaryPackFile(parsedJson);
  if (!checked?.ok || checked.skippedCount > 0 || checked.duplicateCount > 0) {
    throw new Error(`Pack ${item.slug} failed validation: ${JSON.stringify(checked?.errors ?? checked)}`);
  }

  const gzBuf = zlib.gzipSync(rawBuf, { level: 9 });
  const destPath = path.join(DEST_DIR, item.dest);
  fs.writeFileSync(destPath, gzBuf);

  totalRaw += rawBuf.length;
  totalGz += gzBuf.length;
  summary.push({
    slug: item.slug,
    packId: checked.meta.packId,
    entries: checked.entries.length,
    rawBytes: rawBuf.length,
    gzBytes: gzBuf.length,
  });
}

console.log(
  JSON.stringify(
    {
      destDir: DEST_DIR,
      totalRawMB: Number((totalRaw / 1048576).toFixed(2)),
      totalGzMB: Number((totalGz / 1048576).toFixed(2)),
      packs: summary,
    },
    null,
    2
  )
);
