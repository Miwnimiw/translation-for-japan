export const DHASH_GRID_WIDTH = 9;
export const DHASH_GRID_HEIGHT = 8;
export const DEFAULT_MAX_HAMMING_DISTANCE = 3;
export const DEFAULT_MAX_ASPECT_RATIO_DIFF = 0.12;
export const DEFAULT_MAX_DIMENSION_DIFF_RATIO = 0.15;
export const DEFAULT_BLANK_VARIANCE_THRESHOLD = 4.0;

export interface ImageHashMetrics {
  dHash: string;
  luminanceVariance: number;
  isLikelyBlank: boolean;
}

/**
 * Computes a 64-bit horizontal difference hash (dHash) and luminance variance
 * from a 9x8 raw pixel buffer (BGRA from Electron NativeImage.toBitmap() or RGBA from Canvas).
 */
export function computeDHashFromPixels(
  pixels: Uint8Array | Uint8ClampedArray,
  pixelFormat: "bgra" | "rgba",
  width = DHASH_GRID_WIDTH,
  height = DHASH_GRID_HEIGHT,
  blankVarianceThreshold = DEFAULT_BLANK_VARIANCE_THRESHOLD
): ImageHashMetrics {
  const expectedPixels = width * height;
  if (width !== DHASH_GRID_WIDTH || height !== DHASH_GRID_HEIGHT) {
    throw new Error(`dHash requires a ${DHASH_GRID_WIDTH}x${DHASH_GRID_HEIGHT} pixel grid`);
  }
  if (pixels.length < expectedPixels * 4) {
    throw new Error(
      `Pixel buffer too small: expected at least ${expectedPixels * 4} bytes, got ${pixels.length}`
    );
  }

  const luma = new Float64Array(expectedPixels);
  let sum = 0;

  for (let i = 0; i < expectedPixels; i++) {
    const offset = i * 4;
    const r = pixelFormat === "bgra" ? pixels[offset + 2] : pixels[offset];
    const g = pixels[offset + 1];
    const b = pixelFormat === "bgra" ? pixels[offset] : pixels[offset + 2];
    const y = 0.299 * r + 0.587 * g + 0.114 * b;
    luma[i] = y;
    sum += y;
  }

  const mean = sum / expectedPixels;
  let sqDiffSum = 0;
  for (let i = 0; i < expectedPixels; i++) {
    const diff = luma[i] - mean;
    sqDiffSum += diff * diff;
  }
  const luminanceVariance = sqDiffSum / expectedPixels;

  let hash = BigInt(0);
  let bitIndex = BigInt(0);
  for (let row = 0; row < height; row++) {
    const rowOffset = row * width;
    for (let col = 0; col < width - 1; col++) {
      if (luma[rowOffset + col] > luma[rowOffset + col + 1]) {
        hash |= BigInt(1) << bitIndex;
      }
      bitIndex += BigInt(1);
    }
  }

  return {
    dHash: hash.toString(16).padStart(16, "0"),
    luminanceVariance,
    isLikelyBlank: luminanceVariance < blankVarianceThreshold,
  };
}

/**
 * Computes the Hamming distance (0..64) between two 16-character 64-bit hex dHashes.
 */
export function hammingDistanceHex64(hashA: string, hashB: string): number {
  if (!/^[0-9a-f]{16}$/i.test(hashA) || !/^[0-9a-f]{16}$/i.test(hashB)) {
    return 64;
  }
  let xor = BigInt(`0x${hashA}`) ^ BigInt(`0x${hashB}`);
  let dist = 0;
  const zero = BigInt(0);
  const one = BigInt(1);
  while (xor > zero) {
    xor &= xor - one;
    dist += 1;
  }
  return dist;
}

/**
 * Guards against perceptual false positives across different sentence lengths or aspect ratios.
 */
export function areDimensionsCompatible(
  w1: number,
  h1: number,
  w2: number,
  h2: number,
  maxAspectRatioDiff = DEFAULT_MAX_ASPECT_RATIO_DIFF,
  maxDimensionDiffRatio = DEFAULT_MAX_DIMENSION_DIFF_RATIO
): boolean {
  if (w1 <= 0 || h1 <= 0 || w2 <= 0 || h2 <= 0) return false;
  const r1 = w1 / h1;
  const r2 = w2 / h2;
  const aspectDiff = Math.abs(r1 - r2) / Math.max(r1, r2);
  if (aspectDiff > maxAspectRatioDiff) return false;

  const widthDiff = Math.abs(w1 - w2) / Math.max(w1, w2);
  const heightDiff = Math.abs(h1 - h2) / Math.max(h1, h2);
  return widthDiff <= maxDimensionDiffRatio && heightDiff <= maxDimensionDiffRatio;
}
