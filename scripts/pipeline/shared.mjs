import fs from "node:fs";
import path from "node:path";
import vm from "node:vm";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";

const require = createRequire(import.meta.url);
const ts = require("typescript");

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

export const ROOT_DIR = path.resolve(__dirname, "..", "..");
export const DATA_SRC_DIR = path.join(ROOT_DIR, "data-src");
export const DATA_OUT_DIR = path.join(ROOT_DIR, "data-out");
export const DATA_CACHE_DIR = path.join(ROOT_DIR, "data-cache");
export const STARTER_PACK_PATH = path.join(ROOT_DIR, "public", "dictionaries", "kotoba-starter-v1.json");

export const DEFAULT_GEMINI_MODEL = "gemini-flash-lite-latest"; // Matches lib/gemini.ts:88

export const PACK_LICENSE = "CC BY-SA 4.0";
export const PACK_ATTRIBUTION =
  "Derived from JMdict (EDRDG, CC BY-SA 4.0), modified: Thai glosses machine-generated with Google Gemini and not human-reviewed";
export const PACK_DEFAULT_PRIORITY = 100;
export const PACK_NOTE =
  "Machine-translated Thai glosses from JMdict common vocabulary (ai-unreviewed). Frequency ordering is approximate.";

/**
 * Loads a TypeScript module from the repository using typescript.transpileModule + vm,
 * matching scripts/build-starter-dict.mjs and tests/local-dictionary.test.mjs so we reuse
 * the exact canonical project implementations of normalizeLookupText, parseDictionaryPackFile,
 * isDictionaryEligibleInput, and isDictionaryPosCompatible.
 */
export function loadRepoTsModule(relPath) {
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

/**
 * Tiny manual .env.local parser (zero dependencies). Never prints or logs secret values.
 */
export function parseEnvFile(filePath) {
  const out = {};
  if (!fs.existsSync(filePath)) return out;
  const raw = fs.readFileSync(filePath, "utf-8");
  for (const line of raw.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith("#")) continue;
    const eqIdx = trimmed.indexOf("=");
    if (eqIdx <= 0) continue;
    const key = trimmed.slice(0, eqIdx).trim();
    let val = trimmed.slice(eqIdx + 1).trim();
    if (
      (val.startsWith('"') && val.endsWith('"') && val.length >= 2) ||
      (val.startsWith("'") && val.endsWith("'") && val.length >= 2)
    ) {
      val = val.slice(1, -1);
    }
    out[key] = val;
  }
  return out;
}

/**
 * Resolves pipeline Gemini API key & model from process.env + .env.local.
 * Key priority: PIPELINE_GEMINI_API_KEY -> GEMINI_API_KEY.
 * Model priority: PIPELINE_GEMINI_MODEL -> GEMINI_MODEL -> lib/gemini.ts default.
 */
export function resolvePipelineGeminiConfig() {
  const envLocal = parseEnvFile(path.join(ROOT_DIR, ".env.local"));
  const getVar = (name) => {
    const fromProc = typeof process.env[name] === "string" ? process.env[name].trim() : "";
    if (fromProc) return { value: fromProc, source: "process.env" };
    const fromFile = typeof envLocal[name] === "string" ? envLocal[name].trim() : "";
    if (fromFile) return { value: fromFile, source: ".env.local" };
    return { value: "", source: "none" };
  };

  const pipelineKey = getVar("PIPELINE_GEMINI_API_KEY");
  const fallbackKey = getVar("GEMINI_API_KEY");
  const apiKey = pipelineKey.value || fallbackKey.value;
  const keyVarName = pipelineKey.value
    ? `PIPELINE_GEMINI_API_KEY (${pipelineKey.source})`
    : fallbackKey.value
      ? `GEMINI_API_KEY (${fallbackKey.source})`
      : "none";

  const pipelineModel = getVar("PIPELINE_GEMINI_MODEL");
  const fallbackModel = getVar("GEMINI_MODEL");
  const model = pipelineModel.value || fallbackModel.value || DEFAULT_GEMINI_MODEL;
  const modelSource = pipelineModel.value
    ? `PIPELINE_GEMINI_MODEL (${pipelineModel.source})`
    : fallbackModel.value
      ? `GEMINI_MODEL (${fallbackModel.source})`
      : "lib/gemini.ts default";

  return { apiKey, keyVarName, model, modelSource };
}

/**
 * Deterministic PRNG (Mulberry32) for fixed-seed pilot sampling.
 */
export function createSeededRng(seed) {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export function seededShuffle(items, rng) {
  const copy = [...items];
  for (let i = copy.length - 1; i > 0; i--) {
    const j = Math.floor(rng() * (i + 1));
    [copy[i], copy[j]] = [copy[j], copy[i]];
  }
  return copy;
}

/**
 * Explicit JMdict raw POS tag -> Kotoba canonical POS tag mapping.
 * Modifier-only tags (vt, vi) are ignored when selecting a sense's primary POS.
 * Any tag not in JMDICT_TO_KOTOBA_POS is NEVER guessed — entries with only unmapped tags are skipped.
 */
export const JMDICT_MODIFIER_ONLY_POS = new Set(["vt", "vi"]);

export const JMDICT_TO_KOTOBA_POS = {
  // Ichidan verbs
  v1: "v1",
  "v1-s": "v1",
  // Godan verbs (including irregular endings)
  v5u: "v5u",
  "v5u-s": "v5u",
  v5k: "v5k",
  "v5k-s": "v5k",
  v5g: "v5g",
  v5s: "v5s",
  v5t: "v5t",
  v5n: "v5n",
  v5b: "v5b",
  v5m: "v5m",
  v5r: "v5r",
  "v5r-i": "v5r",
  v5aru: "v5r",
  // Irregular Kuru / Suru
  vk: "vk",
  vs: "vs",
  "vs-i": "vs",
  "vs-s": "vs",
  // Adjectives
  "adj-i": "adj-i",
  "adj-ix": "adj-i",
  "adj-na": "adj-na",
  // Nouns (and noun-like JMdict classes)
  n: "noun",
  "adj-no": "noun",
  "n-adv": "noun",
  "n-t": "noun",
  "n-suf": "noun",
  "n-pref": "noun",
  "n-pr": "noun",
  num: "noun",
  // Adverbs, pronouns, counters, conjunctions, interjections, expressions
  adv: "adv",
  "adv-to": "adv",
  pn: "pronoun",
  ctr: "counter",
  conj: "conj",
  int: "interj",
  exp: "expr",
};

export const JMDICT_TO_KOTOBA_POS_V16 = {
  ...JMDICT_TO_KOTOBA_POS,
  prt: "particle",
  "adj-pn": "adnominal",
  "adj-f": "adnominal",
  pref: "prefix",
  suf: "suffix",
  aux: "aux",
  "aux-v": "aux",
  "aux-adj": "aux",
  cop: "aux",
};

export const KOTOBA_POS_DISPLAY_LABELS = {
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

export const KOTOBA_POS_DISPLAY_LABELS_V16 = {
  ...KOTOBA_POS_DISPLAY_LABELS,
  particle: "คำช่วย",
  adnominal: "คำขยายนาม",
  prefix: "อุปสรรค (คำนำหน้า)",
  suffix: "ปัจจัย (คำต่อท้าย)",
  aux: "คำกริยาช่วย/คำเสริม",
};

export const REQUIRED_ENDING_BY_KOTOBA_POS = {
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

export function escapeMdCell(str) {
  return String(str ?? "")
    .replace(/\|/g, "\\|")
    .replace(/\r?\n/g, " ");
}
