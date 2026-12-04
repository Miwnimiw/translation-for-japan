"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.BLANK_BORDER_MARGIN_PX = exports.BLANK_MIN_INTERIOR_GRADIENT = exports.BLANK_MIN_INTERIOR_EDGE_COUNT = exports.BLANK_DEV_THRESHOLD = exports.BLANK_EDGE_STEP_THRESHOLD = exports.PERCEPTUAL_MATCHING_ENABLED = exports.DEFAULT_BLANK_VARIANCE_THRESHOLD = exports.DEFAULT_MAX_DIMENSION_DIFF_RATIO = exports.DEFAULT_MAX_ASPECT_RATIO_DIFF = exports.DEFAULT_MAX_HAMMING_DISTANCE = exports.DHASH_GRID_HEIGHT = exports.DHASH_GRID_WIDTH = void 0;
exports.detectBlankFromPixels = detectBlankFromPixels;
exports.computeDHashFromPixels = computeDHashFromPixels;
exports.hammingDistanceHex64 = hammingDistanceHex64;
exports.areDimensionsCompatible = areDimensionsCompatible;
exports.DHASH_GRID_WIDTH = 9;
exports.DHASH_GRID_HEIGHT = 8;
exports.DEFAULT_MAX_HAMMING_DISTANCE = 3;
exports.DEFAULT_MAX_ASPECT_RATIO_DIFF = 0.12;
exports.DEFAULT_MAX_DIMENSION_DIFF_RATIO = 0.15;
exports.DEFAULT_BLANK_VARIANCE_THRESHOLD = 4.0;
/**
 * Perceptual image matching is intentionally DISABLED based on Stage 2 Electron measurements
 * (`docs/audit/duplicate-detection-phase2-measurements.md`, 11,352 different-sentence Japanese
 * pairs in 800x120 boxes vs 144 same-sentence perturbations using Electron `nativeImage.resize`):
 * - Current 64-bit dHash (9x8):   maxSame = 10 bits, minDiff = 0 bits (4,116 pairs <= 3, 668 == 0), gap = -10
 * - Candidate 256-bit dHash (17x16): maxSame = 20 bits, minDiff = 0 bits (201 pairs <= 3), gap = -20
 * - Candidate 64-bit + 48x16 MAD: maxSame = 2.24, minDiff = 0.02, gap = -2.21
 * No perceptual scheme achieved zero false matches with a positive separation gap.
 * Safe-default policy: exact SHA-256 matching only (zero silent wrong OCR results).
 */
exports.PERCEPTUAL_MATCHING_ENABLED = false;
/**
 * Original-pixel blank-guard thresholds derived from Stage 2 measurements (20 synthetic cases):
 * - All 8 must-REJECT cases (solid white/black/gray/blue, soft light/dark gradients, flat JPEG q70,
 *   1px outer border): max interiorEdgeCount = 0, max interiorGradient = 1.
 * - All 12 must-ACCEPT cases (12px/14px thin text, light-gray #C8C8C8 on white, single char in 800x120,
 *   subtitle strip, dark low-contrast): min interiorEdgeCount = 170, min maxInteriorGradient = 55.
 * Thresholds sit well below the accept floor to favor false-accept (send to OCR) over false-reject.
 */
exports.BLANK_EDGE_STEP_THRESHOLD = 12;
exports.BLANK_DEV_THRESHOLD = 12;
exports.BLANK_MIN_INTERIOR_EDGE_COUNT = 12;
exports.BLANK_MIN_INTERIOR_GRADIENT = 12;
exports.BLANK_BORDER_MARGIN_PX = 2;
function readLuma(pixels, offset, pixelFormat) {
    const r = pixelFormat === "bgra" ? pixels[offset + 2] : pixels[offset];
    const g = pixels[offset + 1];
    const b = pixelFormat === "bgra" ? pixels[offset] : pixels[offset + 2];
    return 0.299 * r + 0.587 * g + 0.114 * b;
}
/**
 * Detects blank/flat/gradient/border-only crops from full-resolution (or high-resolution) raw pixels.
 * Takes channel order explicitly ("bgra" for Electron NativeImage.toBitmap(), "rgba" for Canvas).
 * Safe-default: tiny (<4px) or invalid buffers return `isLikelyBlank: false` (never falsely reject).
 */
function detectBlankFromPixels(pixels, pixelFormat, width, height, options) {
    const safeWidth = Math.floor(width);
    const safeHeight = Math.floor(height);
    if (safeWidth < 4 || safeHeight < 4 || pixels.length < safeWidth * safeHeight * 4) {
        return {
            medianLuminance: 0,
            interiorDevFraction: 0,
            interiorEdgeFraction: 0,
            interiorEdgeCount: 0,
            maxInteriorGradient: 0,
            isLikelyBlank: false,
        };
    }
    const edgeStepThreshold = options?.edgeStepThreshold ?? exports.BLANK_EDGE_STEP_THRESHOLD;
    const devThreshold = options?.devThreshold ?? exports.BLANK_DEV_THRESHOLD;
    const minInteriorEdgeCount = options?.minInteriorEdgeCount ?? exports.BLANK_MIN_INTERIOR_EDGE_COUNT;
    const minInteriorGradient = options?.minInteriorGradient ?? exports.BLANK_MIN_INTERIOR_GRADIENT;
    const borderMargin = options?.borderMarginPx ?? (safeWidth > 8 && safeHeight > 8 ? exports.BLANK_BORDER_MARGIN_PX : 0);
    const total = safeWidth * safeHeight;
    const luma = new Uint8Array(total);
    const hist = new Uint32Array(256);
    for (let i = 0; i < total; i++) {
        const y = Math.max(0, Math.min(255, Math.round(readLuma(pixels, i * 4, pixelFormat))));
        luma[i] = y;
        hist[y] += 1;
    }
    // Exact median luminance from 256-bin histogram
    const half = total >>> 1;
    let acc = 0;
    let medianLuminance = 0;
    for (let v = 0; v < 256; v++) {
        acc += hist[v];
        if (acc > half) {
            medianLuminance = v;
            break;
        }
    }
    const x0 = Math.min(borderMargin, Math.floor((safeWidth - 1) / 2));
    const y0 = Math.min(borderMargin, Math.floor((safeHeight - 1) / 2));
    const x1 = safeWidth - x0;
    const y1 = safeHeight - y0;
    const interiorCount = Math.max(1, (x1 - x0) * (y1 - y0));
    let interiorDevCount = 0;
    let interiorEdgeCount = 0;
    let maxInteriorGradient = 0;
    for (let y = y0; y < y1; y++) {
        const rowOffset = y * safeWidth;
        for (let x = x0; x < x1; x++) {
            const idx = rowOffset + x;
            const v = luma[idx];
            if (Math.abs(v - medianLuminance) >= devThreshold) {
                interiorDevCount += 1;
            }
            let grad = 0;
            if (x + 1 < x1) {
                const gx = Math.abs(v - luma[idx + 1]);
                if (gx > grad)
                    grad = gx;
            }
            if (y + 1 < y1) {
                const gy = Math.abs(v - luma[idx + safeWidth]);
                if (gy > grad)
                    grad = gy;
            }
            if (grad > maxInteriorGradient) {
                maxInteriorGradient = grad;
            }
            if (grad >= edgeStepThreshold) {
                interiorEdgeCount += 1;
            }
        }
    }
    const isLikelyBlank = interiorEdgeCount < minInteriorEdgeCount || maxInteriorGradient < minInteriorGradient;
    return {
        medianLuminance,
        interiorDevFraction: interiorDevCount / interiorCount,
        interiorEdgeFraction: interiorEdgeCount / interiorCount,
        interiorEdgeCount,
        maxInteriorGradient,
        isLikelyBlank,
    };
}
/**
 * Computes a 64-bit horizontal difference hash (dHash) and luminance variance
 * from a 9x8 raw pixel buffer (BGRA from Electron NativeImage.toBitmap() or RGBA from Canvas).
 */
function computeDHashFromPixels(pixels, pixelFormat, width = exports.DHASH_GRID_WIDTH, height = exports.DHASH_GRID_HEIGHT, blankVarianceThreshold = exports.DEFAULT_BLANK_VARIANCE_THRESHOLD) {
    const expectedPixels = width * height;
    if (width !== exports.DHASH_GRID_WIDTH || height !== exports.DHASH_GRID_HEIGHT) {
        throw new Error(`dHash requires a ${exports.DHASH_GRID_WIDTH}x${exports.DHASH_GRID_HEIGHT} pixel grid`);
    }
    if (pixels.length < expectedPixels * 4) {
        throw new Error(`Pixel buffer too small: expected at least ${expectedPixels * 4} bytes, got ${pixels.length}`);
    }
    const luma = new Float64Array(expectedPixels);
    let sum = 0;
    for (let i = 0; i < expectedPixels; i++) {
        const y = readLuma(pixels, i * 4, pixelFormat);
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
function hammingDistanceHex64(hashA, hashB) {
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
 * Guards against dimension/aspect mismatches between cached entries and incoming crops.
 */
function areDimensionsCompatible(w1, h1, w2, h2, maxAspectRatioDiff = exports.DEFAULT_MAX_ASPECT_RATIO_DIFF, maxDimensionDiffRatio = exports.DEFAULT_MAX_DIMENSION_DIFF_RATIO) {
    if (w1 <= 0 || h1 <= 0 || w2 <= 0 || h2 <= 0)
        return false;
    const r1 = w1 / h1;
    const r2 = w2 / h2;
    const aspectDiff = Math.abs(r1 - r2) / Math.max(r1, r2);
    if (aspectDiff > maxAspectRatioDiff)
        return false;
    const widthDiff = Math.abs(w1 - w2) / Math.max(w1, w2);
    const heightDiff = Math.abs(h1 - h2) / Math.max(h1, h2);
    return widthDiff <= maxDimensionDiffRatio && heightDiff <= maxDimensionDiffRatio;
}
//# sourceMappingURL=image-hash.js.map