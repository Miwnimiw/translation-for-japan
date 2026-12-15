import type { DictionaryHitMeta } from "./dictionary-types";

// Pure UI copy builder for Local Dictionary hits (zero React/DOM imports so it is unit-testable).

export const DICTIONARY_BADGE_TEXT = "จากพจนานุกรมในเครื่อง (0 Token)";
export const DICTIONARY_COVERAGE_HINT =
  "ค้นจากเสียงอ่าน อาจมีคำอื่นที่ออกเสียงเหมือนกัน หากไม่ตรง กด “แปลละเอียดด้วย AI”";
export const DICTIONARY_ESCALATE_LABEL = "แปลละเอียดด้วย AI";

export interface DictionaryHitView {
  badgeText: string;
  deinflectionPill: string | null;
  coverageHint: string | null;
  escalateLabel: string;
}

function formatDisplaySteps(steps: readonly string[] | undefined): string {
  if (!Array.isArray(steps) || steps.length === 0) return "";
  // Data order from lib/jp-deinflect.ts is outside-in; reverse for display so chains read stem-outward.
  return [...steps].reverse().join(" · ");
}

/**
 * Formats plain UI strings/booleans from a `DictionaryHitMeta` record:
 * - `deinflectionPill`: shown only when `deinflectionSteps.length > 0`.
 *   - Single headword: `ผันจาก {matchedTerm} ({matchedReading}) · {steps}` (reading omitted if null).
 *   - Multi-headword: lists all matched headwords (`ผันจาก A / B · {steps}` when steps match,
 *     or `ผันจาก A · {stepsA} / B · {stepsB}` when steps differ).
 *   - Steps are reversed for display only so multi-step chains read stem-outward.
 * - `coverageHint`: shown only when matched by reading or when multiple distinct headwords are listed.
 *   Exact single-headword matches show no coverage hint to avoid visual clutter.
 */
export function buildDictionaryHitView(meta: DictionaryHitMeta): DictionaryHitView {
  let deinflectionPill: string | null = null;
  const alternates = Array.isArray(meta.alternates) ? meta.alternates : [];

  if (Array.isArray(meta.deinflectionSteps) && meta.deinflectionSteps.length > 0) {
    const primaryStepsText = formatDisplaySteps(meta.deinflectionSteps);
    if (alternates.length > 0) {
      const headwords = [
        { term: meta.matchedTerm, stepsText: primaryStepsText },
        ...alternates.map((alt) => ({
          term: alt.matchedTerm,
          stepsText:
            Array.isArray(alt.deinflectionSteps) && alt.deinflectionSteps.length > 0
              ? formatDisplaySteps(alt.deinflectionSteps)
              : primaryStepsText,
        })),
      ];
      const allSameSteps = headwords.every((item) => item.stepsText === primaryStepsText);
      if (allSameSteps) {
        deinflectionPill = `ผันจาก ${headwords.map((item) => item.term).join(" / ")} · ${primaryStepsText}`;
      } else {
        deinflectionPill = `ผันจาก ${headwords
          .map((item) => (item.stepsText ? `${item.term} · ${item.stepsText}` : item.term))
          .join(" / ")}`;
      }
    } else {
      const trimmedReading =
        typeof meta.matchedReading === "string" ? meta.matchedReading.trim() : "";
      const reading =
        trimmedReading.length > 0 && trimmedReading !== meta.matchedTerm.trim()
          ? trimmedReading
          : null;
      const headwordPart = reading ? `${meta.matchedTerm} (${reading})` : meta.matchedTerm;
      deinflectionPill = `ผันจาก ${headwordPart} · ${primaryStepsText}`;
    }
  }

  const showCoverageHint = meta.matchType === "reading" || alternates.length > 0;

  return {
    badgeText: DICTIONARY_BADGE_TEXT,
    deinflectionPill,
    coverageHint: showCoverageHint ? DICTIONARY_COVERAGE_HINT : null,
    escalateLabel: DICTIONARY_ESCALATE_LABEL,
  };
}
