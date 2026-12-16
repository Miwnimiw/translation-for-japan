import fs from "node:fs";
import path from "node:path";
import vm from "node:vm";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";

const require = createRequire(import.meta.url);
const ts = require("typescript");

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT_DIR = path.resolve(__dirname, "..");

const SOURCE_PATH = path.join(ROOT_DIR, "scripts", "data", "starter-curated.json");
const PACK_OUT_PATH = path.join(ROOT_DIR, "public", "dictionaries", "kotoba-starter-v1.json");
const REVIEW_OUT_PATH = path.join(ROOT_DIR, "docs", "dictionary-starter-review.md");

export const MAX_SHIPPED_PACK_BYTES = 150 * 1024;

// Exact POS tag vocabulary synchronized with lib/jp-deinflect.ts & lib/dictionary-core.ts.
export const ACCEPTED_INFLECTED_JP_POS_TAGS = [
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
  "adj-i",
  "adj-na",
];

export const ACCEPTED_NON_INFLECTED_JP_POS_TAGS = [
  "noun",
  "adv",
  "pronoun",
  "counter",
  "conj",
  "interj",
  "expr",
];

export const ACCEPTED_JP_POS_TAGS = [
  ...ACCEPTED_INFLECTED_JP_POS_TAGS,
  ...ACCEPTED_NON_INFLECTED_JP_POS_TAGS,
];

const ACCEPTED_POS_SET = new Set(ACCEPTED_JP_POS_TAGS);

const POS_DISPLAY_LABELS = {
  v1: "คำกริยา (Ichidan)",
  v5u: "คำกริยา (Godan -う)",
  v5k: "คำกริยา (Godan -く)",
  v5g: "คำกริยา (Godan -ぐ)",
  v5s: "คำกริยา (Godan -す)",
  v5t: "คำกริยา (Godan -つ)",
  v5n: "คำกริยา (Godan -ぬ)",
  v5b: "คำกริยา (Godan -ぶ)",
  v5m: "คำกริยา (Godan -む)",
  v5r: "คำกริยา (Godan -る)",
  vk: "คำกริยาพิเศษ (Kuru)",
  vs: "คำกริยา (Suru)",
  "adj-i": "คำคุณศัพท์ -i",
  "adj-na": "คำคุณศัพท์ -na",
  noun: "คำนาม",
  adv: "คำกริยาวิเศษณ์",
  pronoun: "คำสรรพนาม",
  counter: "คำลักษณนาม",
  conj: "คำสันธาน",
  interj: "คำอุทาน/ทักทาย",
  expr: "สำนวน",
};

const REQUIRED_ENDING_BY_POS = {
  v1: ["る"],
  v5u: ["う"],
  v5k: ["く"],
  v5g: ["ぐ"],
  v5s: ["す"],
  v5t: ["つ"],
  v5n: ["ぬ"],
  v5b: ["ぶ"],
  v5m: ["む"],
  v5r: ["る"],
  vk: ["来る", "くる"],
  vs: ["する"],
  "adj-i": ["い"],
};

const HIRAGANA_ONLY_RE = /^[\u3040-\u309F\u30FC]+$/;
const VALID_JLPT = new Set(["N5", "N4"]);

function loadTsModule(relPath) {
  const fullPath = path.resolve(ROOT_DIR, relPath);
  const cache = new Map();

  function compileAndRun(absPath) {
    if (cache.has(absPath)) return cache.get(absPath).exports;
    const source = fs.readFileSync(absPath, "utf-8");
    const transpiled = ts.transpileModule(source, {
      compilerOptions: {
        module: ts.ModuleKind.CommonJS,
        target: ts.ScriptTarget.ES2020,
      },
    });
    const mod = { exports: {} };
    cache.set(absPath, mod);

    const localRequire = (specifier) => {
      if (specifier.startsWith(".")) {
        const base = path.resolve(path.dirname(absPath), specifier);
        const tsCandidate = base.endsWith(".ts") ? base : `${base}.ts`;
        if (fs.existsSync(tsCandidate)) {
          return compileAndRun(tsCandidate);
        }
      }
      return require(specifier);
    };

    const sandbox = {
      exports: mod.exports,
      require: localRequire,
      module: mod,
      console,
      Date,
    };
    vm.runInNewContext(transpiled.outputText, sandbox);
    return mod.exports;
  }

  return compileAndRun(fullPath);
}

const dictCore = loadTsModule("lib/dictionary-core.ts");
const cacheCore = loadTsModule("lib/translation-cache.ts");

function escapeMdCell(str) {
  return String(str ?? "")
    .replace(/\|/g, "\\|")
    .replace(/\r?\n/g, " ");
}

/**
 * Pure deterministic builder: validates curated source entries against Stage 1 rules
 * (`normalizeLookupText`, `parseDictionaryPackFile`, exact POS vocabulary & endings)
 * and produces byte-identical JSON pack text + Markdown review table.
 */
export function buildStarterPackOutputs(curatedSource) {
  if (!curatedSource || typeof curatedSource !== "object") {
    throw new Error("Curated starter source must be a JSON object.");
  }
  if (!curatedSource.pack || typeof curatedSource.pack !== "object") {
    throw new Error("Curated starter source missing `pack` header.");
  }
  if (!Array.isArray(curatedSource.entries) || curatedSource.entries.length === 0) {
    throw new Error("Curated starter source must have a non-empty `entries` array.");
  }

  const packId = String(curatedSource.pack.packId || "").trim();
  const seenIds = new Set();
  const normalizedRows = [];

  for (let i = 0; i < curatedSource.entries.length; i++) {
    const raw = curatedSource.entries[i];
    const rowLabel = `entries[${i}] (${raw?.term ?? "?"})`;

    if (!raw || typeof raw !== "object") {
      throw new Error(`Invalid entry at ${rowLabel}: not an object.`);
    }

    // Disallow examples, kanjiBreakdown, frequencyRank in v1 curated pack.
    if (raw.examples !== undefined) {
      throw new Error(`Disallowed field \`examples\` in ${rowLabel}.`);
    }
    if (raw.frequencyRank !== undefined) {
      throw new Error(`Disallowed field \`frequencyRank\` in ${rowLabel}.`);
    }

    const term = typeof raw.term === "string" ? raw.term.trim() : "";
    const normalizedTerm = cacheCore.normalizeLookupText(term);
    if (!term || !normalizedTerm) {
      throw new Error(`Empty term at ${rowLabel}.`);
    }

    const reading = typeof raw.reading === "string" ? raw.reading.trim() : "";
    const normalizedReading = cacheCore.normalizeLookupText(reading);
    if (!reading || !HIRAGANA_ONLY_RE.test(normalizedReading)) {
      throw new Error(`Reading must be hiragana-only at ${rowLabel}: got "${reading}".`);
    }

    const posTag = typeof raw.pos === "string" ? raw.pos.trim() : "";
    if (!ACCEPTED_POS_SET.has(posTag)) {
      throw new Error(`Invalid POS tag "${posTag}" at ${rowLabel}.`);
    }

    const requiredEndings = REQUIRED_ENDING_BY_POS[posTag];
    if (requiredEndings) {
      const termOk = requiredEndings.some((end) => normalizedTerm.endsWith(end));
      const readOk = requiredEndings.some((end) => normalizedReading.endsWith(end));
      if (!termOk || !readOk) {
        throw new Error(
          `POS/ending mismatch at ${rowLabel}: pos="${posTag}" requires ending ${requiredEndings.join("/")} on term "${normalizedTerm}" & reading "${normalizedReading}".`
        );
      }
    }

    if (!Array.isArray(raw.meanings) || raw.meanings.length === 0 || raw.meanings.length > 3) {
      throw new Error(`Meanings must have 1–3 Thai glosses at ${rowLabel}.`);
    }
    const meanings = raw.meanings.map((m) => {
      if (typeof m !== "string" || !m.trim()) {
        throw new Error(`Empty meaning string at ${rowLabel}.`);
      }
      return m.trim();
    });

    let jlptLevel = undefined;
    if (raw.jlpt !== undefined && raw.jlpt !== null && raw.jlpt !== "") {
      if (!VALID_JLPT.has(raw.jlpt)) {
        throw new Error(`Invalid JLPT level "${raw.jlpt}" at ${rowLabel}.`);
      }
      jlptLevel = raw.jlpt;
    }

    const checkNote =
      typeof raw.check === "string" && raw.check.trim().length > 0 ? raw.check.trim() : "";

    const canonicalId = dictCore.buildDictionaryEntryId(packId, normalizedTerm, normalizedReading);
    if (seenIds.has(canonicalId)) {
      throw new Error(`Duplicate canonical entry id "${canonicalId}" at ${rowLabel}.`);
    }
    seenIds.add(canonicalId);

    const partOfSpeech = POS_DISPLAY_LABELS[posTag];
    if (
      ACCEPTED_INFLECTED_JP_POS_TAGS.includes(posTag) &&
      !dictCore.isDictionaryPosCompatible({ partOfSpeech, posTags: [posTag] }, posTag)
    ) {
      throw new Error(`POS compatibility check failed for ${rowLabel} (${posTag}).`);
    }

    normalizedRows.push({
      term: normalizedTerm,
      reading: normalizedReading,
      posTag,
      partOfSpeech,
      meanings,
      ...(jlptLevel ? { jlptLevel } : {}),
      checkNote,
    });
  }

  // Deterministic sort: reading -> term -> posTag (code-point order for cross-locale stability).
  normalizedRows.sort((a, b) => {
    if (a.reading !== b.reading) return a.reading < b.reading ? -1 : 1;
    if (a.term !== b.term) return a.term < b.term ? -1 : 1;
    if (a.posTag !== b.posTag) return a.posTag < b.posTag ? -1 : 1;
    return 0;
  });

  const packFile = {
    format: "kotoba-dictionary-pack",
    version: 1,
    pack: {
      packId: curatedSource.pack.packId,
      name: curatedSource.pack.name,
      version: curatedSource.pack.version,
      sourceLanguage: curatedSource.pack.sourceLanguage,
      license: curatedSource.pack.license,
      attribution: curatedSource.pack.attribution,
      reviewStatus: curatedSource.pack.reviewStatus,
    },
    entries: normalizedRows.map((row) => ({
      term: row.term,
      reading: row.reading,
      partOfSpeech: row.partOfSpeech,
      posTags: [row.posTag],
      meanings: row.meanings,
      ...(row.jlptLevel ? { jlptLevel: row.jlptLevel } : {}),
    })),
  };

  // Strict validation via Stage 1 `parseDictionaryPackFile`
  // Compact JSON keeps shipped bundle fast to fetch/parse and well under the 150 KB budget.
  const packJson = JSON.stringify(packFile) + "\n";
  const byteSize = Buffer.byteLength(packJson, "utf8");
  if (byteSize > MAX_SHIPPED_PACK_BYTES) {
    throw new Error(
      `Starter pack JSON exceeds 150 KB budget (${(byteSize / 1024).toFixed(1)} KB).`
    );
  }

  const parsed = dictCore.parseDictionaryPackFile(packJson);
  if (!parsed.ok) {
    throw new Error(`parseDictionaryPackFile rejected generated pack: ${parsed.error}`);
  }
  if (parsed.skippedCount > 0 || parsed.duplicateCount > 0) {
    throw new Error(
      `Generated pack had skipped (${parsed.skippedCount}) or duplicate (${parsed.duplicateCount}) entries.`
    );
  }

  // Build Markdown review document
  const flaggedRows = normalizedRows.filter((r) => r.checkNote.length > 0);
  const lines = [
    "# Kotoba Curated Starter Pack — Proofreading & Review Table",
    "",
    `- **Pack ID:** \`${packFile.pack.packId}\``,
    `- **Name:** ${packFile.pack.name}`,
    `- **Version:** \`${packFile.pack.version}\``,
    `- **License:** ${packFile.pack.license}`,
    `- **Review Status:** \`${packFile.pack.reviewStatus}\``,
    `- **Total Entries:** ${normalizedRows.length}`,
    `- **Entries with editorial notes:** ${flaggedRows.length}`,
    `- **Output Size:** ${(byteSize / 1024).toFixed(1)} KB`,
    "",
    "## Priority Review Notes",
    "",
  ];

  if (flaggedRows.length === 0) {
    lines.push("*(No entries flagged.)*", "");
  } else {
    lines.push("| Term | Reading | POS | JLPT | Thai Meanings | Check |");
    lines.push("| --- | --- | --- | --- | --- | --- |");
    for (const row of flaggedRows) {
      lines.push(
        `| ${escapeMdCell(row.term)} | ${escapeMdCell(row.reading)} | \`${row.posTag}\` | ${row.jlptLevel ?? "-"} | ${escapeMdCell(row.meanings.join(" · "))} | ${escapeMdCell(row.checkNote)} |`
      );
    }
    lines.push("");
  }

  lines.push("## All Entries", "");
  lines.push("| # | Term | Reading | POS | JLPT | Thai Meanings | Check |");
  lines.push("| ---: | --- | --- | --- | --- | --- | --- |");
  normalizedRows.forEach((row, idx) => {
    lines.push(
      `| ${idx + 1} | ${escapeMdCell(row.term)} | ${escapeMdCell(row.reading)} | \`${row.posTag}\` | ${row.jlptLevel ?? "-"} | ${escapeMdCell(row.meanings.join(" · "))} | ${escapeMdCell(row.checkNote || "-")} |`
    );
  });
  lines.push("");

  const reviewMarkdown = lines.join("\n");

  return {
    packJson,
    reviewMarkdown,
    entryCount: normalizedRows.length,
    flaggedCount: flaggedRows.length,
    byteSize,
  };
}

function main() {
  if (!fs.existsSync(SOURCE_PATH)) {
    console.error(`[dict:build] Source file not found: ${SOURCE_PATH}`);
    process.exit(1);
  }
  const rawText = fs.readFileSync(SOURCE_PATH, "utf-8");
  const curated = JSON.parse(rawText);
  const built = buildStarterPackOutputs(curated);

  fs.mkdirSync(path.dirname(PACK_OUT_PATH), { recursive: true });
  fs.mkdirSync(path.dirname(REVIEW_OUT_PATH), { recursive: true });
  fs.writeFileSync(PACK_OUT_PATH, built.packJson, "utf-8");
  fs.writeFileSync(REVIEW_OUT_PATH, built.reviewMarkdown, "utf-8");

  console.log(
    `[dict:build] wrote ${built.entryCount} entries (${(built.byteSize / 1024).toFixed(1)} KB, ${built.flaggedCount} with editorial notes)`
  );
  console.log(`[dict:build] pack:   ${path.relative(ROOT_DIR, PACK_OUT_PATH)}`);
  console.log(`[dict:build] review: ${path.relative(ROOT_DIR, REVIEW_OUT_PATH)}`);
}

if (process.argv[1] && path.resolve(process.argv[1]) === __filename) {
  main();
}
