// Pure dimension/encoding helpers + browser Canvas preprocessing for OCR uploads & captures.
// Keeps pure math 100% unit-testable in Node without DOM globals.

export const OCR_UPLOAD_MAX_LONGEST_EDGE_PX = 1280;
export const OCR_UPLOAD_LOSSLESS_PNG_MAX_BYTES = 120 * 1024;
export const OCR_UPLOAD_JPEG_QUALITY = 0.9;
export const OCR_UPLOAD_MAX_BYTES = 8 * 1024 * 1024;

export interface OcrTargetDimensions {
  width: number;
  height: number;
  resized: boolean;
}

export interface EncodedOcrChoice {
  mimeType: "image/png" | "image/jpeg";
  ext: "png" | "jpg";
  filename: string;
}

export interface PreprocessedOcrImage {
  blob: Blob;
  filename: string;
  mimeType: string;
  width: number;
  height: number;
  originalWidth: number;
  originalHeight: number;
  resized: boolean;
  encodedBytes: number;
}

/**
 * Proportionally clamps image dimensions so the longest edge never exceeds
 * `maxLongestEdgePx`. Never upscales images that are already within bounds.
 */
export function computeOcrUploadTargetDimensions(
  width: number,
  height: number,
  maxLongestEdgePx = OCR_UPLOAD_MAX_LONGEST_EDGE_PX
): OcrTargetDimensions {
  const safeW = Math.max(1, Math.round(Number.isFinite(width) ? width : 1));
  const safeH = Math.max(1, Math.round(Number.isFinite(height) ? height : 1));
  const safeMax = Math.max(1, Math.round(Number.isFinite(maxLongestEdgePx) ? maxLongestEdgePx : OCR_UPLOAD_MAX_LONGEST_EDGE_PX));

  const longest = Math.max(safeW, safeH);
  if (longest <= safeMax) {
    return { width: safeW, height: safeH, resized: false };
  }

  const ratio = safeMax / longest;
  return {
    width: Math.max(1, Math.round(safeW * ratio)),
    height: Math.max(1, Math.round(safeH * ratio)),
    resized: true,
  };
}

/**
 * Mirrors Electron's smart crop encoding policy:
 * - Keeps lossless PNG whenever <= 120 KB for razor-sharp small Japanese kana (っ/つ, ょ/よ).
 * - Uses JPEG only for larger images when JPEG is strictly smaller than PNG.
 */
export function pickEncodedOcrImage(
  pngBytes: number,
  jpegBytes: number,
  baseName = "ocr-image"
): EncodedOcrChoice {
  const safePng = Number.isFinite(pngBytes) && pngBytes > 0 ? pngBytes : 0;
  const safeJpeg = Number.isFinite(jpegBytes) && jpegBytes > 0 ? jpegBytes : 0;

  if (
    safePng > 0 &&
    (safePng <= OCR_UPLOAD_LOSSLESS_PNG_MAX_BYTES || safeJpeg <= 0 || safePng <= safeJpeg)
  ) {
    return {
      mimeType: "image/png",
      ext: "png",
      filename: `${baseName}.png`,
    };
  }

  if (safeJpeg > 0) {
    return {
      mimeType: "image/jpeg",
      ext: "jpg",
      filename: `${baseName}.jpg`,
    };
  }

  return {
    mimeType: "image/png",
    ext: "png",
    filename: `${baseName}.png`,
  };
}

function releaseTempCanvas(canvas: HTMLCanvasElement | null): void {
  if (!canvas) return;
  try {
    canvas.width = 0;
    canvas.height = 0;
  } catch {
    // Ignore detached canvas errors
  }
}

function canvasToBlobAsync(
  canvas: HTMLCanvasElement,
  mimeType: "image/png" | "image/jpeg",
  quality?: number
): Promise<Blob | null> {
  return new Promise((resolve) => {
    try {
      canvas.toBlob((blob) => resolve(blob), mimeType, quality);
    } catch {
      resolve(null);
    }
  });
}

async function encodeCanvasSmart(
  canvas: HTMLCanvasElement,
  baseName: string
): Promise<{ blob: Blob; choice: EncodedOcrChoice }> {
  const pngBlob = await canvasToBlobAsync(canvas, "image/png");
  if (!pngBlob) {
    throw new Error("ไม่สามารถแปลงภาพสำหรับ OCR ได้");
  }

  let jpegBlob: Blob | null = null;
  if (pngBlob.size > OCR_UPLOAD_LOSSLESS_PNG_MAX_BYTES) {
    jpegBlob = await canvasToBlobAsync(canvas, "image/jpeg", OCR_UPLOAD_JPEG_QUALITY);
  }

  const choice = pickEncodedOcrImage(pngBlob.size, jpegBlob?.size ?? 0, baseName);
  const chosenBlob = choice.mimeType === "image/jpeg" && jpegBlob ? jpegBlob : pngBlob;
  return { blob: chosenBlob, choice };
}

/**
 * Preprocesses a browser-captured region canvas before POST /api/ocr:
 * clamps oversized dimensions (<= 1280 px) and applies smart PNG/JPEG encoding.
 * Does NOT release `sourceCanvas` — caller retains ownership.
 */
export async function preprocessCanvasForOcr(
  sourceCanvas: HTMLCanvasElement,
  options?: { maxLongestEdgePx?: number; baseName?: string }
): Promise<PreprocessedOcrImage> {
  const originalWidth = Math.max(1, sourceCanvas.width || 1);
  const originalHeight = Math.max(1, sourceCanvas.height || 1);
  const target = computeOcrUploadTargetDimensions(
    originalWidth,
    originalHeight,
    options?.maxLongestEdgePx ?? OCR_UPLOAD_MAX_LONGEST_EDGE_PX
  );
  const baseName = options?.baseName ?? "cropped-screen-region";

  let workCanvas: HTMLCanvasElement = sourceCanvas;
  let ownsWorkCanvas = false;

  if (target.resized) {
    workCanvas = document.createElement("canvas");
    workCanvas.width = target.width;
    workCanvas.height = target.height;
    const ctx = workCanvas.getContext("2d");
    if (!ctx) {
      releaseTempCanvas(workCanvas);
      throw new Error("ไม่สามารถเตรียม Canvas สำหรับย่อขนาดภาพได้");
    }
    ctx.imageSmoothingEnabled = true;
    ctx.imageSmoothingQuality = "high";
    ctx.drawImage(sourceCanvas, 0, 0, target.width, target.height);
    ownsWorkCanvas = true;
  }

  try {
    const { blob, choice } = await encodeCanvasSmart(workCanvas, baseName);
    return {
      blob,
      filename: choice.filename,
      mimeType: choice.mimeType,
      width: target.width,
      height: target.height,
      originalWidth,
      originalHeight,
      resized: target.resized,
      encodedBytes: blob.size,
    };
  } finally {
    if (ownsWorkCanvas) {
      releaseTempCanvas(workCanvas);
    }
  }
}

async function decodeImageBlob(
  blob: Blob
): Promise<{
  source: CanvasImageSource;
  width: number;
  height: number;
  cleanup: () => void;
}> {
  if (typeof createImageBitmap === "function") {
    try {
      const bitmap = await createImageBitmap(blob);
      return {
        source: bitmap,
        width: bitmap.width,
        height: bitmap.height,
        cleanup: () => {
          try {
            bitmap.close();
          } catch {
            // ignore
          }
        },
      };
    } catch {
      // Fall through to HTMLImageElement
    }
  }

  const objectUrl = URL.createObjectURL(blob);
  try {
    const img = await new Promise<HTMLImageElement>((resolve, reject) => {
      const el = new Image();
      el.onload = () => resolve(el);
      el.onerror = () => reject(new Error("ไม่สามารถอ่านไฟล์รูปภาพได้"));
      el.src = objectUrl;
    });
    return {
      source: img,
      width: img.naturalWidth || img.width,
      height: img.naturalHeight || img.height,
      cleanup: () => URL.revokeObjectURL(objectUrl),
    };
  } catch (err) {
    URL.revokeObjectURL(objectUrl);
    throw err;
  }
}

/**
 * Preprocesses an uploaded image file before POST /api/ocr:
 * clamps dimensions <= 1280 px, smartly chooses lossless PNG (<= 120 KB) or JPEG q=0.90,
 * and preserves the original file untouched when already within bounds and smaller.
 */
export async function preprocessImageFileForOcr(
  file: File,
  options?: { maxLongestEdgePx?: number; forcePng?: boolean }
): Promise<PreprocessedOcrImage> {
  const decoded = await decodeImageBlob(file);
  let canvas: HTMLCanvasElement | null = null;
  try {
    const originalWidth = Math.max(1, decoded.width);
    const originalHeight = Math.max(1, decoded.height);
    const target = computeOcrUploadTargetDimensions(
      originalWidth,
      originalHeight,
      options?.maxLongestEdgePx ?? OCR_UPLOAD_MAX_LONGEST_EDGE_PX
    );

    canvas = document.createElement("canvas");
    canvas.width = target.width;
    canvas.height = target.height;
    const ctx = canvas.getContext("2d");
    if (!ctx) {
      throw new Error("ไม่สามารถสร้าง Canvas สำหรับเตรียมภาพ OCR ได้");
    }
    ctx.imageSmoothingEnabled = true;
    ctx.imageSmoothingQuality = "high";
    ctx.drawImage(decoded.source, 0, 0, target.width, target.height);

    if (options?.forcePng) {
      const pngBlob = await canvasToBlobAsync(canvas, "image/png");
      if (!pngBlob) {
        throw new Error("ไม่สามารถแปลงภาพเป็น PNG สำหรับ OCR ได้");
      }
      return {
        blob: pngBlob,
        filename: "uploaded-ocr.png",
        mimeType: "image/png",
        width: target.width,
        height: target.height,
        originalWidth,
        originalHeight,
        resized: target.resized,
        encodedBytes: pngBlob.size,
      };
    }

    const { blob, choice } = await encodeCanvasSmart(canvas, "uploaded-ocr");

    // If image wasn't resized and the original file is already smaller (and in an allowed format),
    // keep the original bytes to avoid unnecessary re-compression.
    if (!target.resized && file.size > 0 && file.size <= blob.size) {
      return {
        blob: file,
        filename: file.name || choice.filename,
        mimeType: file.type || choice.mimeType,
        width: target.width,
        height: target.height,
        originalWidth,
        originalHeight,
        resized: false,
        encodedBytes: file.size,
      };
    }

    return {
      blob,
      filename: choice.filename,
      mimeType: choice.mimeType,
      width: target.width,
      height: target.height,
      originalWidth,
      originalHeight,
      resized: target.resized,
      encodedBytes: blob.size,
    };
  } finally {
    releaseTempCanvas(canvas);
    decoded.cleanup();
  }
}
