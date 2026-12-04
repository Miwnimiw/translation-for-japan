"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.WIN_OCR_MAX_DIMENSION_PX = exports.WIN_OCR_THIN_STRIP_HEIGHT_PX = exports.WIN_OCR_UPSCALE_THRESHOLD_PX = exports.CROP_LOSSLESS_PNG_MAX_BYTES = exports.CROP_JPEG_QUALITY = exports.CROP_MAX_LONGEST_EDGE_PX = void 0;
exports.computeCropRect = computeCropRect;
exports.selectDisplaySource = selectDisplaySource;
exports.computeClampedDimensions = computeClampedDimensions;
exports.chooseCropEncoding = chooseCropEncoding;
exports.computeWindowsOcrDimensions = computeWindowsOcrDimensions;
exports.CROP_MAX_LONGEST_EDGE_PX = 1600;
exports.CROP_JPEG_QUALITY = 90;
exports.CROP_LOSSLESS_PNG_MAX_BYTES = 120 * 1024; // Keep lossless PNG <= 120 KB for razor-sharp small kana (っ/つ, ょ/よ)
exports.WIN_OCR_UPSCALE_THRESHOLD_PX = 1200;
exports.WIN_OCR_THIN_STRIP_HEIGHT_PX = 350;
exports.WIN_OCR_MAX_DIMENSION_PX = 2400;
/**
 * Converts a selection rectangle in overlay DIP coordinates into an integer pixel
 * rectangle suitable for `NativeImage.crop()`, using independent X and Y scale factors,
 * floor/ceil rounding, bounds clamping, and a 1 px minimum size.
 */
function computeCropRect(selectionDip, displayBoundsDip, imageSizePx) {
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
    if (!Number.isFinite(selectionDip.x) ||
        !Number.isFinite(selectionDip.y) ||
        !Number.isFinite(selectionDip.width) ||
        !Number.isFinite(selectionDip.height)) {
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
function selectDisplaySource(sources, targetDisplayId, allDisplayIds = []) {
    if (!sources.length)
        return null;
    const targetStr = String(targetDisplayId);
    const exact = sources.find((s) => s.display_id === targetStr);
    if (exact)
        return exact;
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
 * Computes proportionally clamped dimensions when the longest edge exceeds `maxEdge`.
 * Never upscales images whose longest edge is already <= `maxEdge`.
 */
function computeClampedDimensions(width, height, maxEdge = exports.CROP_MAX_LONGEST_EDGE_PX) {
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
function chooseCropEncoding(pngBuffer, jpegBuffer, pngKeepMaxBytes = exports.CROP_LOSSLESS_PNG_MAX_BYTES) {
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
function computeWindowsOcrDimensions(width, height, maxDimension = exports.WIN_OCR_MAX_DIMENSION_PX) {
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
    if (longest <= exports.WIN_OCR_UPSCALE_THRESHOLD_PX) {
        const scale = Math.min(2, maxDimension / longest);
        if (scale > 1) {
            return {
                width: Math.max(1, Math.round(safeW * scale)),
                height: Math.max(1, Math.round(safeH * scale)),
                resized: true,
                upscaled: true,
            };
        }
    }
    else if (safeH < exports.WIN_OCR_THIN_STRIP_HEIGHT_PX && longest < maxDimension) {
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
//# sourceMappingURL=capture-math.js.map