import { performance } from "perf_hooks";

export interface CapturePerfRecorder {
  mark: (name: string) => void;
  flush: (label: string) => void;
  logMetric: (tag: string, metrics: Record<string, number | string | boolean>) => void;
  reset: () => void;
}

/**
 * Lightweight monotonic telemetry recorder for Text Extractor capture & OCR stages.
 * Active only when `isEnabled()` is true (`KOTOBA_PERF=1` or `!app.isPackaged`).
 * Emits one structured line per capture containing only label and ms deltas since `hotkey`.
 * Never logs image data, OCR text, file paths, or secrets.
 */
export function createCapturePerfRecorder(isEnabled: () => boolean): CapturePerfRecorder {
  let originMs: number | null = null;
  let marks: Record<string, number> = {};

  function reset(): void {
    originMs = null;
    marks = {};
  }

  function mark(name: string): void {
    if (!isEnabled()) return;
    const now = performance.now();
    if (name === "hotkey" || originMs === null) {
      originMs = now;
      marks = { [name]: 0 };
      return;
    }
    marks[name] = Math.round((now - originMs) * 10) / 10;
  }

  function flush(label: string): void {
    if (!isEnabled() || originMs === null) {
      reset();
      return;
    }
    const payload = { label, marks: { ...marks } };
    reset();
    console.log("[Kotoba Perf]", JSON.stringify(payload));
  }

  function logMetric(tag: string, metrics: Record<string, number | string | boolean>): void {
    if (!isEnabled()) return;
    console.log(`[Kotoba Perf][${tag}]`, JSON.stringify(metrics));
  }

  return { mark, flush, logMetric, reset };
}
