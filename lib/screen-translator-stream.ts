// Pure, zero-dependency helpers for ScreenTranslator AI Streaming (SSE).
// Safe for both Node server routes and browser/unit-test environments.

import type { SourceLanguage } from "./types";

const JP_CHAR_RE = /[\u3040-\u309F\u30A0-\u30FF\u3400-\u4DBF\u4E00-\u9FFF]/;

export function detectStreamSourceLanguage(
  text: string,
  requested: "auto" | "Japanese" | "English"
): SourceLanguage {
  if (requested === "Japanese" || requested === "English") return requested;
  return JP_CHAR_RE.test(text) ? "Japanese" : "English";
}

export function buildStreamTranslatePrompt(params: {
  text: string;
  sourceLanguage: "auto" | "Japanese" | "English";
  context?: readonly string[];
}): { systemInstruction: string; userPrompt: string } {
  const langLabel =
    params.sourceLanguage === "Japanese"
      ? "Japanese"
      : params.sourceLanguage === "English"
        ? "English"
        : "Japanese or English";

  const systemInstruction =
    `You are a fast, natural ${langLabel}-to-Thai game and Visual Novel subtitle translator. ` +
    "Output ONLY the natural, idiomatic Thai translation as plain text. " +
    "Do NOT include Japanese punctuation (。, 、), Chinese characters, romaji, notes, explanations, JSON, markdown, code blocks, or repeat the source or context lines. " +
    "Keep proper names, numbers, and abbreviations accurate and respect any glossary name hints provided in Context.";

  const ctxLines = Array.isArray(params.context)
    ? params.context.map((c) => c.trim()).filter(Boolean).slice(-3)
    : [];

  const userPrompt =
    ctxLines.length > 0
      ? `Context:\n${ctxLines.map((c) => `- ${c}`).join("\n")}\n\nTranslate to natural Thai:\n${params.text}`
      : `Translate to natural Thai:\n${params.text}`;

  return { systemInstruction, userPrompt };
}

/**
 * Stateful streaming filter that strips `<think>...</think>` reasoning blocks
 * (emitted by DeepSeek-R1 / Qwen3 reasoning models) incrementally across chunk boundaries.
 */
export function createThinkTagFilter(): {
  push: (chunk: string) => string;
  flush: () => string;
} {
  let insideThink = false;
  let pending = "";

  const OPEN_TAG = "<think>";
  const CLOSE_TAG = "</think>";

  function push(chunk: string): string {
    if (!chunk) return "";
    let buf = pending + chunk;
    pending = "";
    let out = "";

    while (buf.length > 0) {
      if (insideThink) {
        const closeIdx = buf.toLowerCase().indexOf(CLOSE_TAG);
        if (closeIdx !== -1) {
          buf = buf.slice(closeIdx + CLOSE_TAG.length);
          insideThink = false;
          continue;
        }
        // Keep up to CLOSE_TAG.length - 1 tail chars in case closing tag spans chunks
        if (buf.length >= CLOSE_TAG.length) {
          pending = buf.slice(-(CLOSE_TAG.length - 1));
        } else {
          pending = buf;
        }
        break;
      } else {
        const openIdx = buf.toLowerCase().indexOf(OPEN_TAG);
        if (openIdx !== -1) {
          out += buf.slice(0, openIdx);
          buf = buf.slice(openIdx + OPEN_TAG.length);
          insideThink = true;
          continue;
        }
        // Check if tail of buf could be the start of "<think>"
        const ltIdx = buf.lastIndexOf("<");
        if (ltIdx !== -1 && buf.length - ltIdx < OPEN_TAG.length) {
          const tail = buf.slice(ltIdx).toLowerCase();
          if (OPEN_TAG.startsWith(tail)) {
            out += buf.slice(0, ltIdx);
            pending = buf.slice(ltIdx);
            break;
          }
        }
        out += buf;
        break;
      }
    }

    return out;
  }

  function flush(): string {
    if (insideThink) {
      pending = "";
      return "";
    }
    const rem = pending;
    pending = "";
    return rem;
  }

  return { push, flush };
}

export type StreamTranslateSseEvent =
  | { type: "delta"; text: string }
  | {
      type: "done";
      translatedText: string;
      sourceLanguage: SourceLanguage;
      provider: "gemini" | "local" | "cloud";
      modelUsed?: string;
      cloudPreset?: string;
    }
  | { type: "error"; code: string; message: string };

/**
 * Incremental Server-Sent Events (`data: <json>\n\n`) line decoder.
 */
export function createSseEventParser(onData: (rawData: string) => void): {
  push: (chunk: string) => void;
  flush: () => void;
} {
  let buffer = "";

  function processLines(final: boolean) {
    const normalized = buffer.replace(/\r\n/g, "\n");
    const lines = normalized.split("\n");
    buffer = final ? "" : lines.pop() ?? "";
    for (const line of lines) {
      const trimmed = line.trim();
      if (!trimmed || trimmed.startsWith(":")) continue;
      if (trimmed.startsWith("data:")) {
        const payload = trimmed.slice(5).trim();
        if (payload) onData(payload);
      }
    }
  }

  return {
    push(chunk: string) {
      if (!chunk) return;
      buffer += chunk;
      processLines(false);
    },
    flush() {
      processLines(true);
    },
  };
}
