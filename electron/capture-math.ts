export interface RectDip {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface SizeDim {
  width: number;
  height: number;
}

export interface CropRectPx {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface DisplaySourceLike {
  id: string;
  display_id: string;
}

export interface ClampedDimensions {
  width: number;
  height: number;
  resized: boolean;
}

export interface CropEncodingChoice {
  buffer: Buffer;
  mimeType: "image/png" | "image/jpeg";
  ext: "png" | "jpg";
  filename: string;
  pngBytes: number;
  jpegBytes: number;
  chosenBytes: number;
}

export const CROP_MAX_LONGEST_EDGE_PX = 1280;
export const CROP_JPEG_QUALITY = 90;
export const CROP_LOSSLESS_PNG_MAX_BYTES = 120 * 1024; // Keep lossless PNG <= 120 KB for razor-sharp small kana (っ/つ, ょ/よ)
export const CROP_AUTO_TRIM_PADDING_PX = 10;
export const CROP_AUTO_TRIM_TOLERANCE = 16;
export const CROP_AUTO_TRIM_MIN_AREA_SAVED = 0.15;
export const CROP_AUTO_TRIM_MIN_EDGE_PX = 24;
export const WIN_OCR_UPSCALE_THRESHOLD_PX = 1200;
export const WIN_OCR_THIN_STRIP_HEIGHT_PX = 350;
export const WIN_OCR_MAX_DIMENSION_PX = 2400;

export interface ContentBoundingBox {
  x: number;
  y: number;
  width: number;
  height: number;
  trimmed: boolean;
  savedAreaRatio: number;
}

export interface WindowsOcrDimensions {
  width: number;
  height: number;
  resized: boolean;
  upscaled: boolean;
}

/**
 * Converts a selection rectangle in overlay DIP coordinates into an integer pixel
 * rectangle suitable for `NativeImage.crop()`, using independent X and Y scale factors,
 * floor/ceil rounding, bounds clamping, and a 1 px minimum size.
 */
export function computeCropRect(
  selectionDip: RectDip,
  displayBoundsDip: SizeDim,
  imageSizePx: SizeDim
): CropRectPx {
  const dispW = displayBoundsDip.width;
  const dispH = displayBoundsDip.height;
  const imgW = Math.floor(imageSizePx.width);
  const imgH = Math.floor(imageSizePx.height);

  if (!Number.isFinite(dispW) || !Number.isFinite(dispH) || dispW <= 0 || dispH <= 0) {
    throw new Error("Invalid display bounds for crop computation");
  }
  if (!Number.isFinite(imgW) || !Number.isFinite(imgH) || imgW < 1 || imgH < 1) {
    throw new Error("Invalid image size for crop computation");
  }
  if (
    !Number.isFinite(selectionDip.x) ||
    !Number.isFinite(selectionDip.y) ||
    !Number.isFinite(selectionDip.width) ||
    !Number.isFinite(selectionDip.height)
  ) {
    throw new Error("Invalid selection coordinates");
  }

  const scaleX = imgW / dispW;
  const scaleY = imgH / dispH;

  const rawLeft = Math.floor(selectionDip.x * scaleX);
  const rawTop = Math.floor(selectionDip.y * scaleY);
  const rawRight = Math.ceil((selectionDip.x + Math.max(0, selectionDip.width)) * scaleX);
  const rawBottom = Math.ceil((selectionDip.y + Math.max(0, selectionDip.height)) * scaleY);

  const left = Math.max(0, Math.min(imgW - 1, rawLeft));
  const top = Math.max(0, Math.min(imgH - 1, rawTop));
  const right = Math.max(left + 1, Math.min(imgW, rawRight));
  const bottom = Math.max(top + 1, Math.min(imgH, rawBottom));

  return {
    x: left,
    y: top,
    width: Math.max(1, right - left),
    height: Math.max(1, bottom - top),
  };
}

/**
 * Selects the matching desktopCapturer screen source for `targetDisplayId`.
 * Never silently falls back to `sources[0]` on multi-monitor setups when display IDs disagree.
 */
export function selectDisplaySource<T extends DisplaySourceLike>(
  sources: readonly T[],
  targetDisplayId: number | string,
  allDisplayIds: ReadonlyArray<number | string> = []
): T | null {
  if (!sources.length) return null;

  const targetStr = String(targetDisplayId);
  const exact = sources.find((s) => s.display_id === targetStr);
  if (exact) return exact;

  if (sources.length === 1) {
    return sources[0];
  }

  const allEmpty = sources.every((s) => !s.display_id || s.display_id.trim() === "");
  if (allEmpty) {
    const idx = allDisplayIds.findIndex((id) => String(id) === targetStr);
    if (idx >= 0 && idx < sources.length) {
      return sources[idx];
    }
  }

  return null;
}

/**
 * Conservatively detects uniform solid-color border padding around captured text
 * and returns a tighter bounding box with safe padding (`paddingPx`, default 10 px).
 *
 * Safety invariants:
 * - Only trims when the outer perimeter itself is uniform (within `tolerance`),
 *   so busy manga/game artwork is never cropped blindly.
 * - Preserves `paddingPx` around all 4 sides so edge strokes/punctuation stay intact.
 * - Skips trimming if area saved is below `minAreaReductionRatio` (default 15%) or
 *   if the trimmed box would be smaller than `minEdgePx`.
 */
export function computeContentBoundingBox(
  pixels: Uint8Array | Buffer,
  format: "bgra" | "rgba",
  width: number,
  height: number,
  options?: {
    paddingPx?: number;
    tolerance?: number;
    minAreaReductionRatio?: number;
    minEdgePx?: number;
  }
): ContentBoundingBox {
  const safeW = Math.floor(width);
  const safeH = Math.floor(height);
  const fullBox: ContentBoundingBox = {
    x: 0,
    y: 0,
    width: Math.max(1, safeW),
    height: Math.max(1, safeH),
    trimmed: false,
    savedAreaRatio: 0,
  };

  if (
    !pixels ||
    !Number.isFinite(safeW) ||
    !Number.isFinite(safeH) ||
    safeW < 4 ||
    safeH < 4 ||
    pixels.length < safeW * safeH * 4
  ) {
    return fullBox;
  }

  const paddingPx = Math.max(0, Math.round(options?.paddingPx ?? CROP_AUTO_TRIM_PADDING_PX));
  const tolerance = Math.max(1, Math.round(options?.tolerance ?? CROP_AUTO_TRIM_TOLERANCE));
  const minAreaReduction = options?.minAreaReductionRatio ?? CROP_AUTO_TRIM_MIN_AREA_SAVED;
  const minEdgePx = Math.max(4, Math.round(options?.minEdgePx ?? CROP_AUTO_TRIM_MIN_EDGE_PX));

  const rOff = format === "bgra" ? 2 : 0;
  const gOff = 1;
  const bOff = format === "bgra" ? 0 : 2;

  const readRgb = (px: number, py: number): [number, number, number] => {
    const idx = (py * safeW + px) * 4;
    return [pixels[idx + rOff], pixels[idx + gOff], pixels[idx + bOff]];
  };

  // Sample 8 perimeter points (4 corners + 4 edge midpoints) to verify uniform border color
  const midX = Math.floor(safeW / 2);
  const midY = Math.floor(safeH / 2);
  const perimeterSamples = [
    readRgb(0, 0),
    readRgb(safeW - 1, 0),
    readRgb(0, safeH - 1),
    readRgb(safeW - 1, safeH - 1),
    readRgb(midX, 0),
    readRgb(midX, safeH - 1),
    readRgb(0, midY),
    readRgb(safeW - 1, midY),
  ];

  const medianOf = (arr: number[]): number => {
    const sorted = [...arr].sort((a, b) => a - b);
    return sorted[Math.floor(sorted.length / 2)];
  };
  const bgR = medianOf(perimeterSamples.map((s) => s[0]));
  const bgG = medianOf(perimeterSamples.map((s) => s[1]));
  const bgB = medianOf(perimeterSamples.map((s) => s[2]));

  // Require at least 6 of 8 perimeter samples to match the estimated background color
  let matchingPerimeter = 0;
  for (const [r, g, b] of perimeterSamples) {
    if (
      Math.abs(r - bgR) <= tolerance &&
      Math.abs(g - bgG) <= tolerance &&
      Math.abs(b - bgB) <= tolerance
    ) {
      matchingPerimeter += 1;
    }
  }
  if (matchingPerimeter < 6) {
    return fullBox;
  }

  const isForeground = (px: number, py: number): boolean => {
    const idx = (py * safeW + px) * 4;
    return (
      Math.abs(pixels[idx + rOff] - bgR) > tolerance ||
      Math.abs(pixels[idx + gOff] - bgG) > tolerance ||
      Math.abs(pixels[idx + bOff] - bgB) > tolerance
    );
  };

  let top = -1;
  for (let y = 0; y < safeH && top === -1; y++) {
    for (let x = 0; x < safeW; x++) {
      if (isForeground(x, y)) {
        top = y;
        break;
      }
    }
  }
  if (top === -1) {
    return fullBox;
  }

  let bottom = top;
  for (let y = safeH - 1; y >= top; y--) {
    let found = false;
    for (let x = 0; x < safeW; x++) {
      if (isForeground(x, y)) {
        bottom = y;
        found = true;
        break;
      }
    }
    if (found) break;
  }

  let left = safeW - 1;
  for (let x = 0; x < safeW; x++) {
    let found = false;
    for (let y = top; y <= bottom; y++) {
      if (isForeground(x, y)) {
        left = x;
        found = true;
        break;
      }
    }
    if (found) break;
  }

  let right = left;
  for (let x = safeW - 1; x >= left; x--) {
    let found = false;
    for (let y = top; y <= bottom; y++) {
      if (isForeground(x, y)) {
        right = x;
        found = true;
        break;
      }
    }
    if (found) break;
  }

  const paddedLeft = Math.max(0, left - paddingPx);
  const paddedTop = Math.max(0, top - paddingPx);
  const paddedRight = Math.min(safeW, right + 1 + paddingPx);
  const paddedBottom = Math.min(safeH, bottom + 1 + paddingPx);

  const trimW = paddedRight - paddedLeft;
  const trimH = paddedBottom - paddedTop;
  if (trimW < minEdgePx || trimH < minEdgePx) {
    return fullBox;
  }

  const originalArea = safeW * safeH;
  const trimmedArea = trimW * trimH;
  const savedAreaRatio = originalArea > 0 ? 1 - trimmedArea / originalArea : 0;
  if (savedAreaRatio < minAreaReduction) {
    return fullBox;
  }

  return {
    x: paddedLeft,
    y: paddedTop,
    width: trimW,
    height: trimH,
    trimmed: true,
    savedAreaRatio,
  };
}

/**
 * Computes proportionally clamped dimensions when the longest edge exceeds `maxEdge`.
 * Never upscales images whose longest edge is already <= `maxEdge`.
 */
export function computeClampedDimensions(
  width: number,
  height: number,
  maxEdge = CROP_MAX_LONGEST_EDGE_PX
): ClampedDimensions {
  const safeW = Math.max(1, Math.round(width));
  const safeH = Math.max(1, Math.round(height));
  const longest = Math.max(safeW, safeH);

  if (longest <= maxEdge || maxEdge < 1) {
    return { width: safeW, height: safeH, resized: false };
  }

  const ratio = maxEdge / longest;
  return {
    width: Math.max(1, Math.round(safeW * ratio)),
    height: Math.max(1, Math.round(safeH * ratio)),
    resized: true,
  };
}

/**
 * Keeps lossless PNG for compact text crops (`pngBytes <= pngKeepMaxBytes`) so small Japanese
 * kana strokes (っ/つ, ょ/よ, ゛/゜, 、/。) stay pixel-sharp without JPEG chroma blur.
 * Switches to JPEG only on larger crops where JPEG is strictly smaller than PNG.
 */
export function chooseCropEncoding(
  pngBuffer: Buffer,
  jpegBuffer: Buffer,
  pngKeepMaxBytes = CROP_LOSSLESS_PNG_MAX_BYTES
): CropEncodingChoice {
  const pngBytes = pngBuffer.length;
  const jpegBytes = jpegBuffer.length;

  if (pngBytes > pngKeepMaxBytes && jpegBytes > 0 && jpegBytes < pngBytes) {
    return {
      buffer: jpegBuffer,
      mimeType: "image/jpeg",
      ext: "jpg",
      filename: "electron-screen-capture.jpg",
      pngBytes,
      jpegBytes,
      chosenBytes: jpegBytes,
    };
  }

  return {
    buffer: pngBuffer,
    mimeType: "image/png",
    ext: "png",
    filename: "electron-screen-capture.png",
    pngBytes,
    jpegBytes,
    chosenBytes: pngBytes,
  };
}

/**
 * Computes optimal dimensions for local Windows.Media.Ocr recognition:
 * - Upscales small crops 2x (longest edge <= 1200 px) so tiny Japanese punctuation
 *   (、, 。, ゛, ゜, ー) and small kana are recognized cleanly.
 * - Proportionally upscales wide thin subtitle strips (height < 350 px) up to 2400 px.
 * - Caps maximum edge at 2400 px (safely below WinRT OcrEngine.MaxImageDimension = 4096).
 */
export function computeWindowsOcrDimensions(
  width: number,
  height: number,
  maxDimension = WIN_OCR_MAX_DIMENSION_PX
): WindowsOcrDimensions {
  const safeW = Math.max(1, Math.round(width));
  const safeH = Math.max(1, Math.round(height));
  const longest = Math.max(safeW, safeH);

  if (longest > maxDimension && maxDimension >= 1) {
    const ratio = maxDimension / longest;
    return {
      width: Math.max(1, Math.round(safeW * ratio)),
      height: Math.max(1, Math.round(safeH * ratio)),
      resized: true,
      upscaled: false,
    };
  }

  if (longest <= WIN_OCR_UPSCALE_THRESHOLD_PX) {
    const scale = Math.min(2, maxDimension / longest);
    if (scale > 1) {
      return {
        width: Math.max(1, Math.round(safeW * scale)),
        height: Math.max(1, Math.round(safeH * scale)),
        resized: true,
        upscaled: true,
      };
    }
  } else if (safeH < WIN_OCR_THIN_STRIP_HEIGHT_PX && longest < maxDimension) {
    const scale = Math.min(2, maxDimension / longest);
    if (scale > 1.05) {
      return {
        width: Math.max(1, Math.round(safeW * scale)),
        height: Math.max(1, Math.round(safeH * scale)),
        resized: true,
        upscaled: true,
      };
    }
  }

  return {
    width: safeW,
    height: safeH,
    resized: false,
    upscaled: false,
  };
}
