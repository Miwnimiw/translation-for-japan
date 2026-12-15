import type { DictionaryRequiredPos, LemmaCandidate } from "./dictionary-types";
import { normalizeLookupText } from "./translation-cache";

// Pure English lemmatizer — zero dependencies, zero I/O.
// Produces deterministic lemma candidates with POS constraints;
// verification against real dictionary entries is performed later by dictionary-db.ts.

interface IrregularMapping {
  lemma: string;
  requiredPos: DictionaryRequiredPos;
  label: string;
}

const IRREGULAR_MAP: Readonly<Record<string, readonly IrregularMapping[]>> = {
  // Irregular verbs (past & past participle)
  was: [{ lemma: "be", requiredPos: "verb", label: "รูปอดีต" }],
  were: [{ lemma: "be", requiredPos: "verb", label: "รูปอดีต" }],
  been: [{ lemma: "be", requiredPos: "verb", label: "รูปกริยาช่อง 3" }],
  am: [{ lemma: "be", requiredPos: "verb", label: "รูปปัจจุบัน" }],
  is: [{ lemma: "be", requiredPos: "verb", label: "รูปปัจจุบัน" }],
  are: [{ lemma: "be", requiredPos: "verb", label: "รูปปัจจุบัน" }],
  had: [{ lemma: "have", requiredPos: "verb", label: "รูปอดีต" }],
  has: [{ lemma: "have", requiredPos: "verb", label: "รูปเอกพจน์" }],
  did: [{ lemma: "do", requiredPos: "verb", label: "รูปอดีต" }],
  done: [{ lemma: "do", requiredPos: "verb", label: "รูปกริยาช่อง 3" }],
  does: [{ lemma: "do", requiredPos: "verb", label: "รูปเอกพจน์" }],
  went: [{ lemma: "go", requiredPos: "verb", label: "รูปอดีต" }],
  gone: [{ lemma: "go", requiredPos: "verb", label: "รูปกริยาช่อง 3" }],
  goes: [{ lemma: "go", requiredPos: "verb", label: "รูปเอกพจน์" }],
  ate: [{ lemma: "eat", requiredPos: "verb", label: "รูปอดีต" }],
  eaten: [{ lemma: "eat", requiredPos: "verb", label: "รูปกริยาช่อง 3" }],
  drank: [{ lemma: "drink", requiredPos: "verb", label: "รูปอดีต" }],
  drunk: [{ lemma: "drink", requiredPos: "verb", label: "รูปกริยาช่อง 3" }],
  saw: [{ lemma: "see", requiredPos: "verb", label: "รูปอดีต" }],
  seen: [{ lemma: "see", requiredPos: "verb", label: "รูปกริยาช่อง 3" }],
  came: [{ lemma: "come", requiredPos: "verb", label: "รูปอดีต" }],
  took: [{ lemma: "take", requiredPos: "verb", label: "รูปอดีต" }],
  taken: [{ lemma: "take", requiredPos: "verb", label: "รูปกริยาช่อง 3" }],
  gave: [{ lemma: "give", requiredPos: "verb", label: "รูปอดีต" }],
  given: [{ lemma: "give", requiredPos: "verb", label: "รูปกริยาช่อง 3" }],
  made: [{ lemma: "make", requiredPos: "verb", label: "รูปอดีต" }],
  knew: [{ lemma: "know", requiredPos: "verb", label: "รูปอดีต" }],
  known: [{ lemma: "know", requiredPos: "verb", label: "รูปกริยาช่อง 3" }],
  thought: [{ lemma: "think", requiredPos: "verb", label: "รูปอดีต" }],
  bought: [{ lemma: "buy", requiredPos: "verb", label: "รูปอดีต" }],
  brought: [{ lemma: "bring", requiredPos: "verb", label: "รูปอดีต" }],
  caught: [{ lemma: "catch", requiredPos: "verb", label: "รูปอดีต" }],
  taught: [{ lemma: "teach", requiredPos: "verb", label: "รูปอดีต" }],
  fought: [{ lemma: "fight", requiredPos: "verb", label: "รูปอดีต" }],
  sought: [{ lemma: "seek", requiredPos: "verb", label: "รูปอดีต" }],
  said: [{ lemma: "say", requiredPos: "verb", label: "รูปอดีต" }],
  told: [{ lemma: "tell", requiredPos: "verb", label: "รูปอดีต" }],
  spoke: [{ lemma: "speak", requiredPos: "verb", label: "รูปอดีต" }],
  spoken: [{ lemma: "speak", requiredPos: "verb", label: "รูปกริยาช่อง 3" }],
  wrote: [{ lemma: "write", requiredPos: "verb", label: "รูปอดีต" }],
  written: [{ lemma: "write", requiredPos: "verb", label: "รูปกริยาช่อง 3" }],
  got: [{ lemma: "get", requiredPos: "verb", label: "รูปอดีต" }],
  gotten: [{ lemma: "get", requiredPos: "verb", label: "รูปกริยาช่อง 3" }],
  found: [{ lemma: "find", requiredPos: "verb", label: "รูปอดีต" }],
  felt: [{ lemma: "feel", requiredPos: "verb", label: "รูปอดีต" }],
  left: [{ lemma: "leave", requiredPos: "verb", label: "รูปอดีต" }],
  kept: [{ lemma: "keep", requiredPos: "verb", label: "รูปอดีต" }],
  slept: [{ lemma: "sleep", requiredPos: "verb", label: "รูปอดีต" }],
  met: [{ lemma: "meet", requiredPos: "verb", label: "รูปอดีต" }],
  paid: [{ lemma: "pay", requiredPos: "verb", label: "รูปอดีต" }],
  ran: [{ lemma: "run", requiredPos: "verb", label: "รูปอดีต" }],
  sat: [{ lemma: "sit", requiredPos: "verb", label: "รูปอดีต" }],
  stood: [{ lemma: "stand", requiredPos: "verb", label: "รูปอดีต" }],
  understood: [{ lemma: "understand", requiredPos: "verb", label: "รูปอดีต" }],
  began: [{ lemma: "begin", requiredPos: "verb", label: "รูปอดีต" }],
  begun: [{ lemma: "begin", requiredPos: "verb", label: "รูปกริยาช่อง 3" }],
  broke: [{ lemma: "break", requiredPos: "verb", label: "รูปอดีต" }],
  broken: [{ lemma: "break", requiredPos: "verb", label: "รูปกริยาช่อง 3" }],
  built: [{ lemma: "build", requiredPos: "verb", label: "รูปอดีต" }],
  sent: [{ lemma: "send", requiredPos: "verb", label: "รูปอดีต" }],
  spent: [{ lemma: "spend", requiredPos: "verb", label: "รูปอดีต" }],
  lost: [{ lemma: "lose", requiredPos: "verb", label: "รูปอดีต" }],
  won: [{ lemma: "win", requiredPos: "verb", label: "รูปอดีต" }],
  heard: [{ lemma: "hear", requiredPos: "verb", label: "รูปอดีต" }],
  held: [{ lemma: "hold", requiredPos: "verb", label: "รูปอดีต" }],
  sold: [{ lemma: "sell", requiredPos: "verb", label: "รูปอดีต" }],
  wore: [{ lemma: "wear", requiredPos: "verb", label: "รูปอดีต" }],
  worn: [{ lemma: "wear", requiredPos: "verb", label: "รูปกริยาช่อง 3" }],
  chose: [{ lemma: "choose", requiredPos: "verb", label: "รูปอดีต" }],
  chosen: [{ lemma: "choose", requiredPos: "verb", label: "รูปกริยาช่อง 3" }],
  drove: [{ lemma: "drive", requiredPos: "verb", label: "รูปอดีต" }],
  driven: [{ lemma: "drive", requiredPos: "verb", label: "รูปกริยาช่อง 3" }],
  fell: [{ lemma: "fall", requiredPos: "verb", label: "รูปอดีต" }],
  fallen: [{ lemma: "fall", requiredPos: "verb", label: "รูปกริยาช่อง 3" }],
  flew: [{ lemma: "fly", requiredPos: "verb", label: "รูปอดีต" }],
  flown: [{ lemma: "fly", requiredPos: "verb", label: "รูปกริยาช่อง 3" }],
  forgot: [{ lemma: "forget", requiredPos: "verb", label: "รูปอดีต" }],
  forgotten: [{ lemma: "forget", requiredPos: "verb", label: "รูปกริยาช่อง 3" }],
  grew: [{ lemma: "grow", requiredPos: "verb", label: "รูปอดีต" }],
  grown: [{ lemma: "grow", requiredPos: "verb", label: "รูปกริยาช่อง 3" }],
  sang: [{ lemma: "sing", requiredPos: "verb", label: "รูปอดีต" }],
  sung: [{ lemma: "sing", requiredPos: "verb", label: "รูปกริยาช่อง 3" }],
  swam: [{ lemma: "swim", requiredPos: "verb", label: "รูปอดีต" }],
  swum: [{ lemma: "swim", requiredPos: "verb", label: "รูปกริยาช่อง 3" }],
  threw: [{ lemma: "throw", requiredPos: "verb", label: "รูปอดีต" }],
  thrown: [{ lemma: "throw", requiredPos: "verb", label: "รูปกริยาช่อง 3" }],
  woke: [{ lemma: "wake", requiredPos: "verb", label: "รูปอดีต" }],
  woken: [{ lemma: "wake", requiredPos: "verb", label: "รูปกริยาช่อง 3" }],
  drawn: [{ lemma: "draw", requiredPos: "verb", label: "รูปกริยาช่อง 3" }],
  drew: [{ lemma: "draw", requiredPos: "verb", label: "รูปอดีต" }],
  became: [{ lemma: "become", requiredPos: "verb", label: "รูปอดีต" }],
  shown: [{ lemma: "show", requiredPos: "verb", label: "รูปกริยาช่อง 3" }],
  meant: [{ lemma: "mean", requiredPos: "verb", label: "รูปอดีต" }],
  led: [{ lemma: "lead", requiredPos: "verb", label: "รูปอดีต" }],
  fed: [{ lemma: "feed", requiredPos: "verb", label: "รูปอดีต" }],
  hid: [{ lemma: "hide", requiredPos: "verb", label: "รูปอดีต" }],
  hidden: [{ lemma: "hide", requiredPos: "verb", label: "รูปกริยาช่อง 3" }],
  bit: [{ lemma: "bite", requiredPos: "verb", label: "รูปอดีต" }],
  bitten: [{ lemma: "bite", requiredPos: "verb", label: "รูปกริยาช่อง 3" }],
  rode: [{ lemma: "ride", requiredPos: "verb", label: "รูปอดีต" }],
  ridden: [{ lemma: "ride", requiredPos: "verb", label: "รูปกริยาช่อง 3" }],
  rose: [{ lemma: "rise", requiredPos: "verb", label: "รูปอดีต" }],
  risen: [{ lemma: "rise", requiredPos: "verb", label: "รูปกริยาช่อง 3" }],
  stole: [{ lemma: "steal", requiredPos: "verb", label: "รูปอดีต" }],
  stolen: [{ lemma: "steal", requiredPos: "verb", label: "รูปกริยาช่อง 3" }],
  tore: [{ lemma: "tear", requiredPos: "verb", label: "รูปอดีต" }],
  torn: [{ lemma: "tear", requiredPos: "verb", label: "รูปกริยาช่อง 3" }],

  // Irregular plural nouns
  children: [{ lemma: "child", requiredPos: "noun", label: "รูปพหูพจน์" }],
  men: [{ lemma: "man", requiredPos: "noun", label: "รูปพหูพจน์" }],
  women: [{ lemma: "woman", requiredPos: "noun", label: "รูปพหูพจน์" }],
  people: [{ lemma: "person", requiredPos: "noun", label: "รูปพหูพจน์" }],
  feet: [{ lemma: "foot", requiredPos: "noun", label: "รูปพหูพจน์" }],
  teeth: [{ lemma: "tooth", requiredPos: "noun", label: "รูปพหูพจน์" }],
  mice: [{ lemma: "mouse", requiredPos: "noun", label: "รูปพหูพจน์" }],
  geese: [{ lemma: "goose", requiredPos: "noun", label: "รูปพหูพจน์" }],
  oxen: [{ lemma: "ox", requiredPos: "noun", label: "รูปพหูพจน์" }],
  knives: [{ lemma: "knife", requiredPos: "noun", label: "รูปพหูพจน์" }],
  wives: [{ lemma: "wife", requiredPos: "noun", label: "รูปพหูพจน์" }],
  lives: [
    { lemma: "life", requiredPos: "noun", label: "รูปพหูพจน์" },
    { lemma: "live", requiredPos: "verb", label: "รูปเอกพจน์" },
  ],
  leaves: [
    { lemma: "leaf", requiredPos: "noun", label: "รูปพหูพจน์" },
    { lemma: "leave", requiredPos: "verb", label: "รูปเอกพจน์" },
  ],
  wolves: [{ lemma: "wolf", requiredPos: "noun", label: "รูปพหูพจน์" }],
  shelves: [{ lemma: "shelf", requiredPos: "noun", label: "รูปพหูพจน์" }],
  halves: [{ lemma: "half", requiredPos: "noun", label: "รูปพหูพจน์" }],
  thieves: [{ lemma: "thief", requiredPos: "noun", label: "รูปพหูพจน์" }],
  indices: [{ lemma: "index", requiredPos: "noun", label: "รูปพหูพจน์" }],
  criteria: [{ lemma: "criterion", requiredPos: "noun", label: "รูปพหูพจน์" }],
  phenomena: [{ lemma: "phenomenon", requiredPos: "noun", label: "รูปพหูพจน์" }],

  // Irregular adjectives / adverbs
  better: [
    { lemma: "good", requiredPos: "adj", label: "ขั้นกว่า" },
    { lemma: "well", requiredPos: "adv", label: "ขั้นกว่า" },
  ],
  best: [
    { lemma: "good", requiredPos: "adj", label: "ขั้นสูงสุด" },
    { lemma: "well", requiredPos: "adv", label: "ขั้นสูงสุด" },
  ],
  worse: [{ lemma: "bad", requiredPos: "adj", label: "ขั้นกว่า" }],
  worst: [{ lemma: "bad", requiredPos: "adj", label: "ขั้นสูงสุด" }],
  farther: [{ lemma: "far", requiredPos: "adj", label: "ขั้นกว่า" }],
  farthest: [{ lemma: "far", requiredPos: "adj", label: "ขั้นสูงสุด" }],
  further: [{ lemma: "far", requiredPos: "adj", label: "ขั้นกว่า" }],
  furthest: [{ lemma: "far", requiredPos: "adj", label: "ขั้นสูงสุด" }],
  less: [{ lemma: "little", requiredPos: "adj", label: "ขั้นกว่า" }],
  least: [{ lemma: "little", requiredPos: "adj", label: "ขั้นสูงสุด" }],
  more: [{ lemma: "much", requiredPos: "adj", label: "ขั้นกว่า" }],
  most: [{ lemma: "much", requiredPos: "adj", label: "ขั้นสูงสุด" }],
};

function hasDoubledFinalConsonant(stem: string): boolean {
  if (stem.length < 3) return false;
  const last = stem[stem.length - 1];
  const prev = stem[stem.length - 2];
  return last === prev && /[bcdfgklmnprstvz]/.test(last);
}

/**
 * Pure English lemmatizer.
 * - Always returns the unmodified normalized surface first at depth 0 (`requiredPos: "any"`).
 * - Never lemmatizes length-1 surface strings.
 * - For multi-word phrases (2–3 tokens), keeps exact/lowercased forms and optionally
 *   lemmatizes only the leading verb token (e.g. "took care of" -> "take care of").
 */
export function lemmatizeEnglish(surface: string): LemmaCandidate[] {
  const normalized = normalizeLookupText(surface);
  if (!normalized) return [];

  const results: LemmaCandidate[] = [
    {
      term: normalized,
      steps: [],
      requiredPos: "any",
      depth: 0,
    },
  ];

  if (normalized.length <= 1) {
    return results;
  }

  const emitted = new Set<string>([`${normalized}\0any`]);
  const push = (
    term: string,
    steps: string[],
    requiredPos: DictionaryRequiredPos,
    depth: number
  ) => {
    if (!term || term.length < 1) return;
    const key = `${term}\0${requiredPos}`;
    if (emitted.has(key)) return;
    emitted.add(key);
    results.push({ term, steps, requiredPos, depth });
  };

  const lower = normalized.toLowerCase();
  if (lower !== normalized) {
    push(lower, [], "any", 0);
  }

  // Multi-word lexical phrase (e.g. phrasal verbs like "looking forward to" or "took care of")
  if (lower.includes(" ")) {
    const tokens = lower.split(" ");
    const rest = tokens.slice(1).join(" ");
    const firstWordLemmas = lemmatizeSingleEnglishWord(tokens[0]);
    for (const cand of firstWordLemmas) {
      if (cand.term !== tokens[0]) {
        push(`${cand.term} ${rest}`, cand.steps, cand.requiredPos, cand.depth);
      }
    }
    return results;
  }

  for (const cand of lemmatizeSingleEnglishWord(lower)) {
    push(cand.term, cand.steps, cand.requiredPos, cand.depth);
  }

  return results;
}

function lemmatizeSingleEnglishWord(word: string): LemmaCandidate[] {
  const out: LemmaCandidate[] = [];
  if (word.length <= 2) return out;

  // 1. Irregular table
  const irregulars = IRREGULAR_MAP[word];
  if (irregulars) {
    for (const item of irregulars) {
      out.push({
        term: item.lemma,
        steps: [item.label],
        requiredPos: item.requiredPos,
        depth: 1,
      });
    }
  }

  // 2. Plurals & 3rd-person singular (-ies, -ves, -es, -s)
  if (word.endsWith("ies") && word.length > 4) {
    out.push({
      term: `${word.slice(0, -3)}y`,
      steps: ["รูปพหูพจน์/เอกพจน์"],
      requiredPos: "noun-or-verb",
      depth: 1,
    });
  }
  if (word.endsWith("ves") && word.length > 4) {
    out.push({
      term: `${word.slice(0, -3)}f`,
      steps: ["รูปพหูพจน์"],
      requiredPos: "noun",
      depth: 1,
    });
    out.push({
      term: `${word.slice(0, -3)}fe`,
      steps: ["รูปพหูพจน์"],
      requiredPos: "noun",
      depth: 1,
    });
  }
  if (
    word.endsWith("es") &&
    word.length > 3 &&
    /(s|sh|ch|x|z|o)es$/.test(word)
  ) {
    out.push({
      term: word.slice(0, -2),
      steps: ["รูปพหูพจน์/เอกพจน์"],
      requiredPos: "noun-or-verb",
      depth: 1,
    });
  }
  if (word.endsWith("s") && !word.endsWith("ss") && word.length > 2) {
    out.push({
      term: word.slice(0, -1),
      steps: ["รูปพหูพจน์/เอกพจน์"],
      requiredPos: "noun-or-verb",
      depth: 1,
    });
  }

  // 3. Past tense (-ied, -ed)
  if (word.endsWith("ied") && word.length > 4) {
    out.push({
      term: `${word.slice(0, -3)}y`,
      steps: ["รูปอดีต"],
      requiredPos: "verb",
      depth: 1,
    });
  } else if (word.endsWith("ed") && word.length > 3) {
    const stem = word.slice(0, -2);
    if (hasDoubledFinalConsonant(stem)) {
      out.push({
        term: stem.slice(0, -1),
        steps: ["รูปอดีต"],
        requiredPos: "verb",
        depth: 1,
      });
    }
    out.push({
      term: stem,
      steps: ["รูปอดีต"],
      requiredPos: "verb",
      depth: 1,
    });
    out.push({
      term: `${stem}e`,
      steps: ["รูปอดีต"],
      requiredPos: "verb",
      depth: 1,
    });
  }

  // 4. Present participle / Gerund (-ying, -ing)
  if (word.endsWith("ying") && word.length > 4) {
    out.push({
      term: `${word.slice(0, -4)}ie`,
      steps: ["รูปกำลังทำ (-ing)"],
      requiredPos: "verb",
      depth: 1,
    });
  }
  if (word.endsWith("ing") && word.length > 4) {
    const stem = word.slice(0, -3);
    if (hasDoubledFinalConsonant(stem)) {
      out.push({
        term: stem.slice(0, -1),
        steps: ["รูปกำลังทำ (-ing)"],
        requiredPos: "verb",
        depth: 1,
      });
    }
    out.push({
      term: stem,
      steps: ["รูปกำลังทำ (-ing)"],
      requiredPos: "verb",
      depth: 1,
    });
    out.push({
      term: `${stem}e`,
      steps: ["รูปกำลังทำ (-ing)"],
      requiredPos: "verb",
      depth: 1,
    });
  }

  // 5. Comparative / Superlative (-ier, -iest, -er, -est)
  if (word.endsWith("ier") && word.length > 4) {
    out.push({
      term: `${word.slice(0, -3)}y`,
      steps: ["ขั้นกว่า"],
      requiredPos: "adj",
      depth: 1,
    });
  } else if (word.endsWith("er") && word.length > 3) {
    const stem = word.slice(0, -2);
    if (hasDoubledFinalConsonant(stem)) {
      out.push({
        term: stem.slice(0, -1),
        steps: ["ขั้นกว่า"],
        requiredPos: "adj",
        depth: 1,
      });
    }
    out.push({
      term: stem,
      steps: ["ขั้นกว่า"],
      requiredPos: "adj",
      depth: 1,
    });
    out.push({
      term: `${stem}e`,
      steps: ["ขั้นกว่า"],
      requiredPos: "adj",
      depth: 1,
    });
  }

  if (word.endsWith("iest") && word.length > 5) {
    out.push({
      term: `${word.slice(0, -4)}y`,
      steps: ["ขั้นสูงสุด"],
      requiredPos: "adj",
      depth: 1,
    });
  } else if (word.endsWith("est") && word.length > 4) {
    const stem = word.slice(0, -3);
    if (hasDoubledFinalConsonant(stem)) {
      out.push({
        term: stem.slice(0, -1),
        steps: ["ขั้นสูงสุด"],
        requiredPos: "adj",
        depth: 1,
      });
    }
    out.push({
      term: stem,
      steps: ["ขั้นสูงสุด"],
      requiredPos: "adj",
      depth: 1,
    });
    out.push({
      term: `${stem}e`,
      steps: ["ขั้นสูงสุด"],
      requiredPos: "adj",
      depth: 1,
    });
  }

  return out;
}
