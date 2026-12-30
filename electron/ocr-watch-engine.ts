import { hammingDistanceHex64 } from "./image-hash";

/**
 * Pure, zero-dependency Change Detection & Typewriter Stability Engine for ScreenTranslator Auto-OCR.
 *
 * Combines 64-bit dHash + 32x8 Luma Grid MAD (Mean Absolute Difference) + Max Cell Diff
 * so even a single changed Japanese character in a wide subtitle box triggers reliably
 * while ignoring sub-pixel flicker or tiny video noise.
 *
 * Includes a Typewriter Stability Debounce state machine so RPG/Visual Novel text appearing
 * character-by-character waits until the sentence stops changing before invoking OCR once.
 */

export const WATCH_GRID_WIDTH = 32;
export const WATCH_GRID_HEIGHT = 8;
export const WATCH_GRID_CELLS = WATCH_GRID_WIDTH * WATCH_GRID_HEIGHT; // 256 bytes

export const DEFAULT_DHASH_DIFF_THRESHOLD = 2;
export const DEFAULT_GRID_MAD_THRESHOLD = 2.2;
export const DEFAULT_MAX_CELL_DIFF_THRESHOLD = 18;
export const DEFAULT_WATCH_INTERVAL_MS = 300;
export const DEFAULT_STABILITY_MS = 180;
export const IDLE_SLOWDOWN_AFTER_MS = 5_000;
export const MAX_ADAPTIVE_INTERVAL_MS = 900;

export interface RegionFrameSignature {
  /** 16-char hex 64-bit dHash */
  dHash: string;
  /** 256-byte (32x8) grayscale grid (0..255) */
  grid: Uint8Array;
  isBlank: boolean;
  width: number;
  height: number;
}

export interface FrameDiffMetrics {
  changed: boolean;
  dHashDistance: number;
  gridMad: number;
  maxCellDiff: number;
  dimensionChanged: boolean;
}

export interface FrameDiffThresholds {
  dHashThreshold?: number;
  gridMadThreshold?: number;
  maxCellDiffThreshold?: number;
}

/**
 * Computes a compact 32x8 grayscale grid + 9x8 64-bit dHash directly from BGRA or RGBA pixels.
 * Used by tests and by the Electron desktopCapturer fallback path.
 */
export function computeRegionFrameSignatureFromPixels(
  pixels: Uint8Array | Uint8ClampedArray,
  pixelFormat: "bgra" | "rgba",
  width: number,
  height: number,
  isBlank = false
): RegionFrameSignature {
  const safeW = Math.max(1, Math.floor(width));
  const safeH = Math.max(1, Math.floor(height));
  const grid = new Uint8Array(WATCH_GRID_CELLS);

  const sampleLumaAt = (px: number, py: number): number => {
    const cx = Math.max(0, Math.min(safeW - 1, px));
    const cy = Math.max(0, Math.min(safeH - 1, py));
    const off = (cy * safeW + cx) * 4;
    if (off + 2 >= pixels.length) return 0;
    const r = pixelFormat === "bgra" ? pixels[off + 2] : pixels[off];
    const g = pixels[off + 1];
    const b = pixelFormat === "bgra" ? pixels[off] : pixels[off + 2];
    return Math.max(0, Math.min(255, Math.round(0.299 * r + 0.587 * g + 0.114 * b)));
  };

  // 1. 32x8 grid (average within each cell with up to 2x2 sub-sampling for speed)
  for (let gy = 0; gy < WATCH_GRID_HEIGHT; gy += 1) {
    const y0 = Math.floor((gy * safeH) / WATCH_GRID_HEIGHT);
    const y1 = Math.max(y0 + 1, Math.floor(((gy + 1) * safeH) / WATCH_GRID_HEIGHT));
    const ym = Math.floor((y0 + y1) / 2);
    for (let gx = 0; gx < WATCH_GRID_WIDTH; gx += 1) {
      const x0 = Math.floor((gx * safeW) / WATCH_GRID_WIDTH);
      const x1 = Math.max(x0 + 1, Math.floor(((gx + 1) * safeW) / WATCH_GRID_WIDTH));
      const xm = Math.floor((x0 + x1) / 2);
      const avg = Math.round(
        (sampleLumaAt(x0, y0) +
          sampleLumaAt(xm, y0) +
          sampleLumaAt(x0, ym) +
          sampleLumaAt(xm, ym)) /
          4
      );
      grid[gy * WATCH_GRID_WIDTH + gx] = avg;
    }
  }

  // 2. 9x8 dHash from sampled pixels
  const small9x8 = new Uint8Array(9 * 8);
  for (let y = 0; y < 8; y += 1) {
    const py = Math.floor(((y + 0.5) * safeH) / 8);
    for (let x = 0; x < 9; x += 1) {
      const px = Math.floor(((x + 0.5) * safeW) / 9);
      small9x8[y * 9 + x] = sampleLumaAt(px, py);
    }
  }

  let bits = "";
  for (let y = 0; y < 8; y += 1) {
    for (let x = 0; x < 8; x += 1) {
      bits += small9x8[y * 9 + x] > small9x8[y * 9 + x + 1] ? "1" : "0";
    }
  }
  let hex = "";
  for (let i = 0; i < 64; i += 4) {
    hex += parseInt(bits.slice(i, i + 4), 2).toString(16);
  }

  return {
    dHash: hex,
    grid,
    isBlank,
    width: safeW,
    height: safeH,
  };
}

/**
 * Evaluates whether two ROI frame signatures represent a meaningful visual change.
 */
export function evaluateFrameDiff(
  prev: RegionFrameSignature | null,
  next: RegionFrameSignature,
  thresholds?: FrameDiffThresholds
): FrameDiffMetrics {
  if (!prev) {
    return {
      changed: true,
      dHashDistance: 64,
      gridMad: 255,
      maxCellDiff: 255,
      dimensionChanged: true,
    };
  }

  const dHashThreshold = thresholds?.dHashThreshold ?? DEFAULT_DHASH_DIFF_THRESHOLD;
  const gridMadThreshold = thresholds?.gridMadThreshold ?? DEFAULT_GRID_MAD_THRESHOLD;
  const maxCellDiffThreshold =
    thresholds?.maxCellDiffThreshold ?? DEFAULT_MAX_CELL_DIFF_THRESHOLD;

  const dimensionChanged =
    Math.abs(prev.width - next.width) > 2 || Math.abs(prev.height - next.height) > 2;
  const dHashDistance = hammingDistanceHex64(prev.dHash, next.dHash);

  const len = Math.min(prev.grid.length, next.grid.length);
  let sumAbs = 0;
  let maxCellDiff = 0;
  for (let i = 0; i < len; i += 1) {
    const diff = Math.abs(prev.grid[i] - next.grid[i]);
    sumAbs += diff;
    if (diff > maxCellDiff) maxCellDiff = diff;
  }
  const gridMad = len > 0 ? sumAbs / len : 0;

  const changed =
    dimensionChanged ||
    dHashDistance >= dHashThreshold ||
    gridMad >= gridMadThreshold ||
    maxCellDiff >= maxCellDiffThreshold;

  return {
    changed,
    dHashDistance,
    gridMad,
    maxCellDiff,
    dimensionChanged,
  };
}

/**
 * Combines multiple pinned region signatures into one composite signature for atomic change tracking.
 */
export function combineRegionSignatures(
  signatures: readonly RegionFrameSignature[]
): RegionFrameSignature | null {
  if (signatures.length === 0) return null;
  if (signatures.length === 1) return signatures[0];

  const allBlank = signatures.every((s) => s.isBlank);
  const totalLen = signatures.reduce((acc, s) => acc + s.grid.length, 0);
  const mergedGrid = new Uint8Array(totalLen);
  let offset = 0;
  let totalW = 0;
  let totalH = 0;
  // XOR dHashes for a quick composite 64-bit hash; grid carries exact per-region cells.
  let accHi = 0;
  let accLo = 0;

  for (const sig of signatures) {
    mergedGrid.set(sig.grid, offset);
    offset += sig.grid.length;
    totalW += sig.width;
    totalH += sig.height;
    if (sig.dHash.length === 16) {
      accHi ^= parseInt(sig.dHash.slice(0, 8), 16) >>> 0;
      accLo ^= parseInt(sig.dHash.slice(8, 16), 16) >>> 0;
    }
  }

  const dHash =
    (accHi >>> 0).toString(16).padStart(8, "0") + (accLo >>> 0).toString(16).padStart(8, "0");

  return {
    dHash,
    grid: mergedGrid,
    isBlank: allBlank,
    width: totalW,
    height: totalH,
  };
}

export type WatchMachineAction =
  | { action: "noop"; phase: "idle" | "watching" | "settling" }
  | { action: "trigger-ocr"; phase: "ocr"; reason: "changed_and_stable" | "forced" };

export interface OcrWatchStateMachine {
  observeFrame: (
    sig: RegionFrameSignature,
    nowMs: number,
    options?: { stabilityMs?: number; thresholds?: FrameDiffThresholds }
  ) => WatchMachineAction;
  markOcrCommitted: (sig: RegionFrameSignature, nowMs: number) => void;
  requestForceTrigger: () => void;
  reset: () => void;
  getNextPollDelayMs: (baseIntervalMs: number, nowMs: number) => number;
  getPhase: () => "idle" | "watching" | "settling";
}

/**
 * Typewriter Stability Debounce + Adaptive Polling State Machine.
 * - Ignores identical frames (returns `noop`) so idle CPU stays near 0%.
 * - Waits until rapidly changing frames (e.g. Visual Novel typewriter effect) settle
 *   for `stabilityMs` before firing `trigger-ocr` once.
 * - Handles blank cutscene frames cleanly by resetting committed signature so when
 *   dialogue reappears (even the same text!), it triggers OCR again.
 */
export function createOcrWatchStateMachine(): OcrWatchStateMachine {
  let committedSig: RegionFrameSignature | null = null;
  let pendingSig: RegionFrameSignature | null = null;
  let pendingChangedAt = 0;
  let lastActivityAt = 0;
  let forcePending = false;
  let phase: "idle" | "watching" | "settling" = "idle";

  function observeFrame(
    sig: RegionFrameSignature,
    nowMs: number,
    options?: { stabilityMs?: number; thresholds?: FrameDiffThresholds }
  ): WatchMachineAction {
    const stabilityMs = Math.max(0, options?.stabilityMs ?? DEFAULT_STABILITY_MS);

    if (forcePending) {
      forcePending = false;
      pendingSig = null;
      lastActivityAt = nowMs;
      if (sig.isBlank) {
        committedSig = null;
        phase = "watching";
        return { action: "noop", phase };
      }
      phase = "watching";
      return { action: "trigger-ocr", phase: "ocr", reason: "forced" };
    }

    if (sig.isBlank) {
      committedSig = null;
      pendingSig = null;
      phase = "watching";
      return { action: "noop", phase };
    }

    const diffFromCommitted = evaluateFrameDiff(committedSig, sig, options?.thresholds);
    if (!diffFromCommitted.changed) {
      pendingSig = null;
      phase = "watching";
      return { action: "noop", phase };
    }

    // Frame differs from last committed OCR frame.
    if (stabilityMs === 0) {
      pendingSig = null;
      lastActivityAt = nowMs;
      phase = "watching";
      return { action: "trigger-ocr", phase: "ocr", reason: "changed_and_stable" };
    }

    if (!pendingSig) {
      pendingSig = sig;
      pendingChangedAt = nowMs;
      lastActivityAt = nowMs;
      phase = "settling";
      return { action: "noop", phase };
    }

    const diffFromPending = evaluateFrameDiff(pendingSig, sig, options?.thresholds);
    if (diffFromPending.changed) {
      // Text is still animating/typing — reset stability clock!
      pendingSig = sig;
      pendingChangedAt = nowMs;
      lastActivityAt = nowMs;
      phase = "settling";
      return { action: "noop", phase };
    }

    // Frame has stayed stable relative to `pendingSig`
    if (nowMs - pendingChangedAt >= stabilityMs) {
      pendingSig = null;
      lastActivityAt = nowMs;
      phase = "watching";
      return { action: "trigger-ocr", phase: "ocr", reason: "changed_and_stable" };
    }

    phase = "settling";
    return { action: "noop", phase };
  }

  function markOcrCommitted(sig: RegionFrameSignature, nowMs: number): void {
    committedSig = sig;
    pendingSig = null;
    lastActivityAt = nowMs;
    phase = "watching";
  }

  function requestForceTrigger(): void {
    forcePending = true;
  }

  function reset(): void {
    committedSig = null;
    pendingSig = null;
    pendingChangedAt = 0;
    lastActivityAt = 0;
    forcePending = false;
    phase = "idle";
  }

  function getNextPollDelayMs(baseIntervalMs: number, nowMs: number): number {
    const safeBase = Math.max(120, Math.min(2000, Math.round(baseIntervalMs)));
    if (phase === "settling") {
      // Poll snappily while settling so typewriter completion is caught fast
      return Math.max(90, Math.min(safeBase, 140));
    }
    if (lastActivityAt > 0 && nowMs - lastActivityAt >= IDLE_SLOWDOWN_AFTER_MS) {
      return Math.min(MAX_ADAPTIVE_INTERVAL_MS, Math.round(safeBase * 1.8));
    }
    return safeBase;
  }

  return {
    observeFrame,
    markOcrCommitted,
    requestForceTrigger,
    reset,
    getNextPollDelayMs,
    getPhase: () => phase,
  };
}
