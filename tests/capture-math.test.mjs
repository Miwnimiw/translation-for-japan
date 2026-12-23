import test from "node:test";
import assert from "node:assert/strict";
import zlib from "node:zlib";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const {
  computeCropRect,
  selectDisplaySource,
  computeClampedDimensions,
  computeContentBoundingBox,
  computeWindowsOcrDimensions,
  chooseCropEncoding,
  CROP_MAX_LONGEST_EDGE_PX,
  CROP_LOSSLESS_PNG_MAX_BYTES,
} = require("../electron/dist/capture-math.js");

test("computeCropRect: 100%, 125%, 150%, and 200% scale factors", () => {
  const scales = [
    { scale: 1.0, disp: { width: 1920, height: 1080 }, img: { width: 1920, height: 1080 } },
    { scale: 1.25, disp: { width: 1536, height: 864 }, img: { width: 1920, height: 1080 } },
    { scale: 1.5, disp: { width: 1280, height: 720 }, img: { width: 1920, height: 1080 } },
    { scale: 2.0, disp: { width: 1920, height: 1080 }, img: { width: 3840, height: 2160 } },
  ];

  for (const { scale, disp, img } of scales) {
    const rect = computeCropRect({ x: 100, y: 80, width: 200, height: 120 }, disp, img);
    assert.equal(rect.x, Math.floor(100 * scale));
    assert.equal(rect.y, Math.floor(80 * scale));
    assert.equal(rect.width, Math.ceil(300 * scale) - Math.floor(100 * scale));
    assert.equal(rect.height, Math.ceil(200 * scale) - Math.floor(80 * scale));
    assert.ok(Number.isInteger(rect.x) && Number.isInteger(rect.y));
    assert.ok(Number.isInteger(rect.width) && Number.isInteger(rect.height));
  }
});

test("computeCropRect: non-integer and independent X/Y scale ratios use floor/ceil safely", () => {
  // e.g. 1366x768 DIP mapped to 1920x1080 image (scaleX ~= 1.40556, scaleY = 1.40625)
  const rect = computeCropRect(
    { x: 11.3, y: 20.7, width: 55.4, height: 33.2 },
    { width: 1366, height: 768 },
    { width: 1920, height: 1080 }
  );
  const scaleX = 1920 / 1366;
  const scaleY = 1080 / 768;
  assert.equal(rect.x, Math.floor(11.3 * scaleX));
  assert.equal(rect.y, Math.floor(20.7 * scaleY));
  assert.equal(rect.x + rect.width, Math.ceil((11.3 + 55.4) * scaleX));
  assert.equal(rect.y + rect.height, Math.ceil((20.7 + 33.2) * scaleY));
});

test("computeCropRect: selection touching each edge (top, left, right, bottom)", () => {
  const disp = { width: 1280, height: 720 };
  const img = { width: 1920, height: 1080 };

  const topLeft = computeCropRect({ x: 0, y: 0, width: 100, height: 50 }, disp, img);
  assert.deepEqual(topLeft, { x: 0, y: 0, width: 150, height: 75 });

  const bottomRight = computeCropRect({ x: 1180, y: 670, width: 100, height: 50 }, disp, img);
  assert.deepEqual(bottomRight, { x: 1770, y: 1005, width: 150, height: 75 });
  assert.equal(bottomRight.x + bottomRight.width, img.width);
  assert.equal(bottomRight.y + bottomRight.height, img.height);
});

test("computeCropRect: oversize and negative selections clamp strictly inside image bounds", () => {
  const rect = computeCropRect(
    { x: -50, y: -30, width: 5000, height: 4000 },
    { width: 1280, height: 720 },
    { width: 1920, height: 1080 }
  );
  assert.deepEqual(rect, { x: 0, y: 0, width: 1920, height: 1080 });
});

test("computeCropRect: enforces 1 px minimum width and height even at extreme far edge", () => {
  const rect = computeCropRect(
    { x: 1280, y: 720, width: 0, height: 0 },
    { width: 1280, height: 720 },
    { width: 1920, height: 1080 }
  );
  assert.deepEqual(rect, { x: 1919, y: 1079, width: 1, height: 1 });
});

test("selectDisplaySource: exact match, single-source, all-empty fallback, and strict multi-monitor guard", () => {
  const multi = [
    { id: "screen:0:0", display_id: "101" },
    { id: "screen:1:0", display_id: "202" },
  ];
  assert.equal(selectDisplaySource(multi, 202, [101, 202])?.id, "screen:1:0");

  // Multi-monitor ID mismatch must NEVER silently pick sources[0]
  assert.equal(selectDisplaySource(multi, 999, [101, 202, 999]), null);

  // Single monitor fallback is allowed
  assert.equal(selectDisplaySource([{ id: "screen:0:0", display_id: "other" }], 999)?.id, "screen:0:0");

  // Index fallback ONLY when EVERY source has empty display_id
  const emptyIds = [
    { id: "screen:0:0", display_id: "" },
    { id: "screen:1:0", display_id: "" },
  ];
  assert.equal(selectDisplaySource(emptyIds, 202, [101, 202])?.id, "screen:1:0");

  // Mixed (one empty, one non-empty) must NOT fall back by index
  const mixedIds = [
    { id: "screen:0:0", display_id: "101" },
    { id: "screen:1:0", display_id: "" },
  ];
  assert.equal(selectDisplaySource(mixedIds, 202, [101, 202]), null);
});

test("computeClampedDimensions: never upscales and proportionally clamps only when longest edge > 1280", () => {
  assert.equal(CROP_MAX_LONGEST_EDGE_PX, 1280);
  assert.deepEqual(computeClampedDimensions(400, 120), { width: 400, height: 120, resized: false });
  assert.deepEqual(computeClampedDimensions(1280, 720), { width: 1280, height: 720, resized: false });
  assert.deepEqual(computeClampedDimensions(2560, 1280, CROP_MAX_LONGEST_EDGE_PX), {
    width: 1280,
    height: 640,
    resized: true,
  });
  assert.deepEqual(computeClampedDimensions(960, 2560, CROP_MAX_LONGEST_EDGE_PX), {
    width: 480,
    height: 1280,
    resized: true,
  });
});

test("computeContentBoundingBox: conservatively trims uniform margins with padding and skips busy/small savings", () => {
  // 400x200 white canvas with a 120x40 dark text block centered at (140..260, 80..120)
  const w = 400;
  const h = 200;
  const bgra = Buffer.alloc(w * h * 4, 255);
  for (let y = 80; y < 120; y++) {
    for (let x = 140; x < 260; x++) {
      const idx = (y * w + x) * 4;
      bgra[idx] = 20;
      bgra[idx + 1] = 20;
      bgra[idx + 2] = 20;
      bgra[idx + 3] = 255;
    }
  }
  const box = computeContentBoundingBox(bgra, "bgra", w, h);
  assert.equal(box.trimmed, true);
  assert.equal(box.x, 130); // 140 - 10px padding
  assert.equal(box.y, 70);  // 80 - 10px padding
  assert.equal(box.width, 140); // 120 + 20px padding
  assert.equal(box.height, 60); // 40 + 20px padding
  assert.ok(box.savedAreaRatio > 0.8);

  // RGBA parity check on dark background with bright red text (asymmetric R vs B)
  const rgba = Buffer.alloc(w * h * 4);
  for (let i = 0; i < w * h; i++) {
    rgba[i * 4] = 18;
    rgba[i * 4 + 1] = 18;
    rgba[i * 4 + 2] = 24;
    rgba[i * 4 + 3] = 255;
  }
  for (let y = 90; y < 110; y++) {
    for (let x = 160; x < 240; x++) {
      const idx = (y * w + x) * 4;
      rgba[idx] = 240; // R
      rgba[idx + 1] = 30;
      rgba[idx + 2] = 30;
      rgba[idx + 3] = 255;
    }
  }
  const darkBox = computeContentBoundingBox(rgba, "rgba", w, h);
  assert.equal(darkBox.trimmed, true);
  assert.equal(darkBox.x, 150);
  assert.equal(darkBox.y, 80);
  assert.equal(darkBox.width, 100);
  assert.equal(darkBox.height, 40);

  // Busy multi-color border (photo/artwork) must NEVER trim
  const busy = Buffer.alloc(200 * 100 * 4);
  for (let y = 0; y < 100; y++) {
    for (let x = 0; x < 200; x++) {
      const idx = (y * 200 + x) * 4;
      busy[idx] = (x * 7) % 256;
      busy[idx + 1] = (y * 11) % 256;
      busy[idx + 2] = ((x + y) * 5) % 256;
      busy[idx + 3] = 255;
    }
  }
  const busyBox = computeContentBoundingBox(busy, "bgra", 200, 100);
  assert.equal(busyBox.trimmed, false);

  // Tiny area saving (< 15%) skips unnecessary crop
  const tight = Buffer.alloc(200 * 100 * 4, 255);
  for (let y = 4; y < 96; y++) {
    for (let x = 4; x < 196; x++) {
      const idx = (y * 200 + x) * 4;
      tight[idx] = 0;
      tight[idx + 1] = 0;
      tight[idx + 2] = 0;
    }
  }
  const tightBox = computeContentBoundingBox(tight, "bgra", 200, 100);
  assert.equal(tightBox.trimmed, false);
});

test("chooseCropEncoding: keeps lossless PNG for compact text crops (<= 120 KB) and uses JPEG only on larger crops when smaller", () => {
  // Compact text crop (<= 120 KB PNG): keeps lossless PNG even if JPEG is slightly smaller
  const compactPng = Buffer.alloc(32 * 1024, 0xaa);
  const compactJpeg = Buffer.alloc(12 * 1024, 0xbb);
  const compactChoice = chooseCropEncoding(compactPng, compactJpeg);
  assert.equal(compactChoice.mimeType, "image/png");
  assert.equal(compactChoice.ext, "png");
  assert.equal(compactChoice.chosenBytes, compactPng.length);

  // Empty JPEG buffer (skipped encode for compact PNG) cleanly keeps PNG
  assert.equal(chooseCropEncoding(compactPng, Buffer.alloc(0)).mimeType, "image/png");

  // Large photo/manga crop (> 120 KB PNG) where JPEG is much smaller -> chooses JPEG
  const largePng = Buffer.alloc(CROP_LOSSLESS_PNG_MAX_BYTES + 80 * 1024, 0xcc);
  const largeJpeg = Buffer.alloc(45 * 1024, 0xdd);
  const largeChoice = chooseCropEncoding(largePng, largeJpeg);
  assert.equal(largeChoice.mimeType, "image/jpeg");
  assert.equal(largeChoice.ext, "jpg");
  assert.equal(largeChoice.chosenBytes, largeJpeg.length);

  // Large crop tie (equal byte sizes) keeps PNG
  const tieA = Buffer.alloc(CROP_LOSSLESS_PNG_MAX_BYTES + 1024, 1);
  const tieB = Buffer.alloc(CROP_LOSSLESS_PNG_MAX_BYTES + 1024, 2);
  assert.equal(chooseCropEncoding(tieA, tieB).mimeType, "image/png");

  // Synthetic flat UI crop (compresses dramatically in PNG/deflate -> smaller PNG)
  const flatRaw = Buffer.alloc(400 * 80 * 4, 255);
  const flatPngSim = zlib.deflateSync(flatRaw);
  const flatJpegSim = Buffer.alloc(flatPngSim.length + 1200, 0xab);
  assert.equal(chooseCropEncoding(flatPngSim, flatJpegSim).mimeType, "image/png");
});

test("computeWindowsOcrDimensions: upscales small crops 2x, upscales thin subtitle strips, and caps at 2400px", () => {
  // Small card (exact size from real capture: 366x109) -> 2x lossless PNG
  assert.deepEqual(computeWindowsOcrDimensions(366, 109), {
    width: 732,
    height: 218,
    resized: true,
    upscaled: true,
  });

  // Boundary at 1200 -> 2x -> 2400
  assert.deepEqual(computeWindowsOcrDimensions(1200, 400), {
    width: 2400,
    height: 800,
    resized: true,
    upscaled: true,
  });

  // Wide thin subtitle strip (1500x80) -> proportionally upscaled up to 2400x128
  assert.deepEqual(computeWindowsOcrDimensions(1500, 80), {
    width: 2400,
    height: 128,
    resized: true,
    upscaled: true,
  });

  // Already large high-res area -> keep 1x
  assert.deepEqual(computeWindowsOcrDimensions(1600, 900), {
    width: 1600,
    height: 900,
    resized: false,
    upscaled: false,
  });

  // Oversized 4K capture -> safely capped at 2400 (well below WinRT MaxImageDimension=4096)
  assert.deepEqual(computeWindowsOcrDimensions(3840, 2160), {
    width: 2400,
    height: 1350,
    resized: true,
    upscaled: false,
  });
});
