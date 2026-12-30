// Pure, zero-dependency Game Text Hook utilities for ScreenTranslator Phase 5:
// - Strict loopback WebSocket URL & port validators
// - Universal Textractor / LunaHook / Agent / HTTP JSON payload parser
// - Japanese & English Visual Novel Speaker Name Extractor
// - Hook character-burst / prefix-extension merger

export interface ParsedHookPayload {
  threadId: string;
  threadName: string;
  text: string;
  processName?: string;
}

export interface ExtractedSpeakerDialogue {
  speaker: string | null;
  dialogue: string;
}

export interface HookThreadSummary {
  id: string;
  name: string;
  lastText: string;
  messageCount: number;
  lastSeenAt: number;
}

const HOOK_WS_URL_RE = /^ws:\/\/(127\.0\.0\.1|localhost):(\d{1,5})(\/[A-Za-z0-9._~/-]*)?$/i;

export const HOOK_CLIENT_PRESETS = [
  { id: "textractor", label: "Textractor (:6677)", url: "ws://127.0.0.1:6677" },
  { id: "agent", label: "Agent (:9001)", url: "ws://127.0.0.1:9001" },
  { id: "lunahook", label: "LunaHook (:2333)", url: "ws://127.0.0.1:2333" },
] as const;

export function validateHookPort(rawPort: number): number {
  const n = Math.floor(Number(rawPort));
  if (!Number.isInteger(n) || n < 1024 || n > 65535) {
    throw new Error("พอร์ต Hook Server ต้องอยู่ระหว่าง 1024 ถึง 65535");
  }
  return n;
}

/**
 * Strictly allows ONLY `ws://127.0.0.1:<port>[/path]` or `ws://localhost:<port>[/path]`.
 */
export function validateHookWsUrl(rawUrl: string): string {
  if (typeof rawUrl !== "string") {
    throw new Error("URL ของ WebSocket Hook ไม่ถูกต้อง");
  }
  const trimmed = rawUrl.trim();
  const match = HOOK_WS_URL_RE.exec(trimmed);
  if (
    !match ||
    trimmed.includes("@") ||
    trimmed.includes("?") ||
    trimmed.includes("#") ||
    trimmed.includes("..")
  ) {
    throw new Error(
      "อนุญาตเฉพาะ WebSocket ภายในเครื่อง ws://127.0.0.1:<port> หรือ ws://localhost:<port> เท่านั้น"
    );
  }
  const port = Number(match[2]);
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    throw new Error("หมายเลขพอร์ตของ WebSocket Hook ไม่ถูกต้อง");
  }
  const pathname = match[3] || "";
  return `ws://${match[1].toLowerCase()}:${port}${pathname}`;
}

/**
 * Parses incoming hook frames from Textractor, LunaHook, Agent, or custom HTTP POST scripts.
 */
export function parseHookMessage(raw: string): ParsedHookPayload | null {
  if (typeof raw !== "string") return null;
  const trimmed = raw.trim();
  if (!trimmed) return null;

  if (trimmed.startsWith("{") && trimmed.endsWith("}")) {
    try {
      const obj = JSON.parse(trimmed) as Record<string, unknown>;
      const rawText =
        typeof obj.text === "string"
          ? obj.text
          : typeof obj.sentence === "string"
            ? obj.sentence
            : typeof obj.content === "string"
              ? obj.content
              : typeof obj.message === "string"
                ? obj.message
                : "";
      const cleanText = rawText.trim();
      if (!cleanText) return null;

      const rawId =
        obj.threadId ?? obj.handle ?? obj.ctx ?? obj.id ?? obj.hookId ?? "default";
      const threadId = String(rawId).trim() || "default";

      const rawName =
        typeof obj.threadName === "string" && obj.threadName.trim()
          ? obj.threadName.trim()
          : typeof obj.name === "string" && obj.name.trim()
            ? obj.name.trim()
            : typeof obj.hookName === "string" && obj.hookName.trim()
              ? obj.hookName.trim()
              : threadId === "default"
                ? "Default Hook"
                : `Thread ${threadId}`;

      const processName =
        typeof obj.processName === "string" && obj.processName.trim()
          ? obj.processName.trim()
          : typeof obj.process === "string" && obj.process.trim()
            ? obj.process.trim()
            : undefined;

      return { threadId, threadName: rawName, text: cleanText, processName };
    } catch {
      /* treat as plain text */
    }
  }

  return {
    threadId: "default",
    threadName: "Default Hook",
    text: trimmed,
  };
}

/**
 * Merges rapid sub-debounce hook bursts from the same game thread:
 * - Prefix extension ("お" -> "おは" -> "おはよう") keeps the longer full sentence
 * - Duplicate echo ("おはよう" -> "おはよう") stays deduplicated
 * - Distinct chunk append ("おはよう" + "ございます") concatenates cleanly
 */
export function mergeHookBurstText(previous: string, incoming: string): string {
  const prev = previous.trim();
  const next = incoming.trim();
  if (!prev) return next;
  if (!next) return prev;
  if (next === prev) return prev;
  if (next.startsWith(prev)) return next;
  if (prev.startsWith(next)) return prev;
  // Overlapping suffix/prefix merge (e.g. "こんに" + "にちは" -> "こんにちは")
  const maxOverlap = Math.min(prev.length, next.length, 16);
  for (let len = maxOverlap; len >= 2; len -= 1) {
    if (prev.endsWith(next.slice(0, len))) {
      return prev + next.slice(len);
    }
  }
  return `${prev}${next}`;
}

const SPEAKER_END_PUNCT_RE = /[。！？!?.…、,]/;
const BRACKET_SPEAKER_RE = /^(?:【([^】]{1,18})】|［([^］]{1,18})］|\[([^\]]{1,18})\])\s*([\s\S]+)$/;
const QUOTE_SPEAKER_RE = /^([^\s「」『』（）()【】［］。！？!?:：]{1,14})\s*([「『（][\s\S]+)$/;
const COLON_SPEAKER_RE = /^([^\s「」『』【】。！？!?:：]{1,18})\s*[：:]\s*([\s\S]+)$/;

/**
 * Extracts character speaker name + dialogue body from common Visual Novel text formats:
 * - 【アリス】「おはよう！」
 * - ［アリス］おはよう！
 * - アリス「おはよう！」
 * - アリス：おはよう！ / Alice: Good morning!
 * - Multi-line: アリス\n「おはよう！」
 * Preserves regular non-dialogue sentences untouched (`speaker: null`).
 */
export function extractSpeakerAndDialogue(rawText: string): ExtractedSpeakerDialogue {
  const trimmed = typeof rawText === "string" ? rawText.replace(/\r\n?/g, "\n").trim() : "";
  if (!trimmed) return { speaker: null, dialogue: "" };

  // 1. Bracketed speaker: 【アリス】... / ［アリス］... / [Alice]...
  const bm = BRACKET_SPEAKER_RE.exec(trimmed);
  if (bm) {
    const sp = (bm[1] ?? bm[2] ?? bm[3] ?? "").trim();
    const dlg = (bm[4] ?? "").trim();
    if (sp && dlg && !SPEAKER_END_PUNCT_RE.test(sp)) {
      return { speaker: sp, dialogue: dlg };
    }
  }

  // 2. Multi-line: short speaker line + quoted dialogue line
  const nlIdx = trimmed.indexOf("\n");
  if (nlIdx > 0) {
    const firstLine = trimmed.slice(0, nlIdx).trim();
    const rest = trimmed.slice(nlIdx + 1).trim();
    if (
      firstLine.length >= 1 &&
      firstLine.length <= 16 &&
      !SPEAKER_END_PUNCT_RE.test(firstLine) &&
      rest.length > 0 &&
      /^[「『（("]/.test(rest)
    ) {
      return { speaker: firstLine, dialogue: rest };
    }
  }

  // 3. Inline speaker before Japanese quote: アリス「おはよう！」
  const qm = QUOTE_SPEAKER_RE.exec(trimmed);
  if (qm) {
    const sp = qm[1].trim();
    const dlg = qm[2].trim();
    if (sp && dlg && !SPEAKER_END_PUNCT_RE.test(sp)) {
      return { speaker: sp, dialogue: dlg };
    }
  }

  // 4. Colon-delimited speaker: アリス：おはよう！ or Alice: Good morning!
  const cm = COLON_SPEAKER_RE.exec(trimmed);
  if (cm) {
    const sp = cm[1].trim();
    const dlg = cm[2].trim();
    // Avoid misclassifying URLs (http:...) or timestamps (12:30)
    if (
      sp &&
      dlg &&
      !/^https?$/i.test(sp) &&
      !/^\d+$/.test(sp) &&
      !SPEAKER_END_PUNCT_RE.test(sp)
    ) {
      return { speaker: sp, dialogue: dlg };
    }
  }

  return { speaker: null, dialogue: trimmed };
}
