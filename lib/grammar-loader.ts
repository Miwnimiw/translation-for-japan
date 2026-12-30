"use client";

import {
  GRAMMAR_PACK_PUBLIC_URL,
  parseGrammarPackFile,
  type GrammarPackEntry,
  type GrammarPackHeader,
} from "./grammar-core";

export interface LoadedGrammarPack {
  pack: GrammarPackHeader;
  entries: GrammarPackEntry[];
}

let cachedPack: LoadedGrammarPack | null = null;
let inflightPromise: Promise<LoadedGrammarPack | null> | null = null;

/**
 * Loads and caches the bundled N5-N1 Grammar & Particle Pack JSON in memory (0 Token).
 * Safe-default: returns `null` if unavailable and never throws into UI callers.
 */
export async function loadGrammarPackAsync(): Promise<LoadedGrammarPack | null> {
  if (cachedPack) return cachedPack;
  if (inflightPromise) return inflightPromise;

  inflightPromise = (async () => {
    try {
      const res = await fetch(GRAMMAR_PACK_PUBLIC_URL, { cache: "force-cache" });
      if (!res.ok) return null;
      const text = await res.text();
      const parsed = parseGrammarPackFile(text);
      if (!parsed.ok) return null;
      cachedPack = {
        pack: parsed.pack,
        entries: parsed.entries,
      };
      return cachedPack;
    } catch {
      return null;
    } finally {
      inflightPromise = null;
    }
  })();

  return inflightPromise;
}

export function getLoadedGrammarPackSync(): LoadedGrammarPack | null {
  return cachedPack;
}
