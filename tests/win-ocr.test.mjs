import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const {
  VERTICAL_ASPECT_RATIO_THRESHOLD,
  OCR_TEMP_FILE_PREFIX,
  encodeLengthPrefixedFrame,
  createLengthPrefixedFrameDecoder,
  isTallNarrowCrop,
  buildWindowsOcrLanguageStatus,
  pickWindowsOcrLanguage,
  decideOcrRoute,
  postProcessWindowsOcrText,
  sweepStaleOcrTempFiles,
} = require("../electron/dist/win-ocr-protocol.js");
const { createOcrJobManager } = require("../electron/dist/ocr-job.js");

test("decideOcrRoute: platform, user mode, language pack, and vertical fallback routing", () => {
  // Non-Windows always routes to Gemini
  assert.deepEqual(
    decideOcrRoute({
      platform: "darwin",
      ocrEngine: "auto",
      defaultLanguage: "Japanese",
      cropWidth: 600,
      cropHeight: 120,
      availableLanguages: ["ja", "en-US"],
      workerAvailable: true,
    }),
    { action: "run-gemini", reason: "non_windows_platform" }
  );

  // Explicit Gemini mode
  assert.deepEqual(
    decideOcrRoute({
      platform: "win32",
      ocrEngine: "gemini",
      defaultLanguage: "Japanese",
      cropWidth: 600,
      cropHeight: 120,
      availableLanguages: ["ja", "en-US"],
      workerAvailable: true,
    }),
    { action: "run-gemini", reason: "user_selected_gemini" }
  );

  // Auto mode with Japanese pack installed -> Windows primary + Gemini fallback allowed
  assert.deepEqual(
    decideOcrRoute({
      platform: "win32",
      ocrEngine: "auto",
      defaultLanguage: "Japanese",
      cropWidth: 600,
      cropHeight: 120,
      availableLanguages: ["en-US", "ja"],
      workerAvailable: true,
    }),
    {
      action: "run-windows",
      langTag: "ja",
      allowGeminiFallback: true,
      reason: "auto_windows_primary",
    }
  );

  // Auto mode with English default picks en-US
  assert.deepEqual(
    decideOcrRoute({
      platform: "win32",
      ocrEngine: "auto",
      defaultLanguage: "English",
      cropWidth: 600,
      cropHeight: 120,
      availableLanguages: ["en-US", "ja"],
      workerAvailable: true,
    }),
    {
      action: "run-windows",
      langTag: "en-US",
      allowGeminiFallback: true,
      reason: "auto_windows_primary",
    }
  );

  // Auto mode with missing Japanese pack -> falls back to Gemini
  assert.deepEqual(
    decideOcrRoute({
      platform: "win32",
      ocrEngine: "auto",
      defaultLanguage: "Japanese",
      cropWidth: 600,
      cropHeight: 120,
      availableLanguages: ["en-US"],
      workerAvailable: true,
    }),
    { action: "run-gemini", reason: "missing_ja_language_pack" }
  );

  // Auto mode with tall/narrow vertical crop -> falls back to Gemini
  assert.deepEqual(
    decideOcrRoute({
      platform: "win32",
      ocrEngine: "auto",
      defaultLanguage: "Japanese",
      cropWidth: 120,
      cropHeight: 400,
      availableLanguages: ["ja", "en-US"],
      workerAvailable: true,
    }),
    { action: "run-gemini", reason: "tall_narrow_vertical_crop" }
  );

  // Strict Windows-only mode with missing Japanese pack -> clear Thai error
  const winOnlyMissingJa = decideOcrRoute({
    platform: "win32",
    ocrEngine: "windows",
    defaultLanguage: "Japanese",
    cropWidth: 600,
    cropHeight: 120,
    availableLanguages: ["en-US"],
    workerAvailable: true,
  });
  assert.equal(winOnlyMissingJa.action, "error");
  assert.equal(winOnlyMissingJa.reason, "missing_ja_language_pack");
  assert.ok(winOnlyMissingJa.message.includes("Windows Settings"));

  // Strict Windows-only mode with ja pack -> local only (allowGeminiFallback = false)
  assert.deepEqual(
    decideOcrRoute({
      platform: "win32",
      ocrEngine: "windows",
      defaultLanguage: "Japanese",
      cropWidth: 120,
      cropHeight: 400,
      availableLanguages: ["ja"],
      workerAvailable: true,
    }),
    {
      action: "run-windows",
      langTag: "ja",
      allowGeminiFallback: false,
      reason: "windows_only",
    }
  );
});

test("isTallNarrowCrop: exact boundary around VERTICAL_ASPECT_RATIO_THRESHOLD (2.5)", () => {
  assert.equal(VERTICAL_ASPECT_RATIO_THRESHOLD, 2.5);
  assert.equal(isTallNarrowCrop(100, 250), false); // exactly 2.5
  assert.equal(isTallNarrowCrop(100, 251), true); // 2.51 > 2.5
  assert.equal(isTallNarrowCrop(600, 120), false);
  assert.equal(isTallNarrowCrop(0, 400), false);
  assert.equal(isTallNarrowCrop(-10, 400), false);
});

test("length-prefixed frame codec: fragmented chunks, coalesced frames, multibyte UTF-8, invalid length", () => {
  const received = [];
  const errors = [];
  const decoder = createLengthPrefixedFrameDecoder(
    (msg) => received.push(msg),
    (err) => errors.push(err),
    1024
  );

  const f1 = encodeLengthPrefixedFrame({ id: 1, text: "今日は東京駅へ行きます。" });
  const f2 = encodeLengthPrefixedFrame({ id: 2, text: "ทดสอบภาษาไทย + English" });
  const combined = Buffer.concat([f1, f2]);

  // Feed 3-byte fragmented slices (splits both headers and UTF-8 bodies)
  for (let i = 0; i < combined.length; i += 3) {
    decoder.push(combined.subarray(i, Math.min(combined.length, i + 3)));
  }

  assert.equal(errors.length, 0);
  assert.deepEqual(received, [
    { id: 1, text: "今日は東京駅へ行きます。" },
    { id: 2, text: "ทดสอบภาษาไทย + English" },
  ]);

  // Oversized frame triggers protocol error and resets cleanly
  const badHeader = Buffer.alloc(4);
  badHeader.writeInt32LE(2048, 0);
  decoder.push(badHeader);
  assert.equal(errors.length, 1);

  // Decoder recovers after reset
  decoder.push(encodeLengthPrefixedFrame({ id: 3, ok: true }));
  assert.deepEqual(received[2], { id: 3, ok: true });
});

test("postProcessWindowsOcrText: collapses spurious CJK spaces while preserving newlines & Latin spaces", () => {
  // Exact raw output captured in Part 1 spike
  assert.equal(
    postProcessWindowsOcrText("今 日 は 東 京 駅 へ 行 き ま す 。", "ja"),
    "今日は東京駅へ行きます。"
  );

  const mixedRaw =
    "日 本 語 の テ キ ス ト 抽 出 テ ス ト\r\nKotoba v1.0.1 Fast OCR Engine\r\n漢 字 と ひ ら が な と カ タ カ ナ";
  assert.equal(
    postProcessWindowsOcrText(mixedRaw, "ja"),
    "日本語のテキスト抽出テスト\nKotoba v1.0.1 Fast OCR Engine\n漢字とひらがなとカタカナ"
  );

  // English recognizer does not collapse spaces
  assert.equal(
    postProcessWindowsOcrText("Quick brown fox jumps 123", "en-US"),
    "Quick brown fox jumps 123"
  );
});

test("buildWindowsOcrLanguageStatus & pickWindowsOcrLanguage handle ja and ja-JP tags", () => {
  const status = buildWindowsOcrLanguageStatus(["en-US", "ja"]);
  assert.equal(status.hasJapanese, true);
  assert.equal(status.hasEnglish, true);
  assert.equal(status.hasThai, false);
  assert.equal(status.tags.ja, "ja");
  assert.equal(pickWindowsOcrLanguage(["en-US", "ja"], "Japanese"), "ja");
  assert.equal(pickWindowsOcrLanguage(["en-US", "ja"], "English"), "en-US");
  assert.equal(pickWindowsOcrLanguage(["ja-JP"], "English"), "ja-JP");
});

test("sweepStaleOcrTempFiles: removes only kotoba-ocr-* temp files and preserves unrelated files", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "kotoba-ocr-sweep-test-"));
  try {
    const stale1 = path.join(dir, `${OCR_TEMP_FILE_PREFIX}aaa.png`);
    const stale2 = path.join(dir, `${OCR_TEMP_FILE_PREFIX}bbb.jpg`);
    const keepFile = path.join(dir, "unrelated.txt");
    fs.writeFileSync(stale1, "x");
    fs.writeFileSync(stale2, "y");
    fs.writeFileSync(keepFile, "keep");

    const removed = sweepStaleOcrTempFiles(dir);
    assert.equal(removed, 2);
    assert.equal(fs.existsSync(stale1), false);
    assert.equal(fs.existsSync(stale2), false);
    assert.equal(fs.existsSync(keepFile), true);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("OcrJobManager.rereadWithGemini: passes localPngBuffer only to initial Windows pass, and re-runs retained crop on Gemini", async () => {
  const seenCalls = [];
  const manager = createOcrJobManager({
    dispatch: async (crop, _signal, options) => {
      seenCalls.push({
        bytes: crop.buffer.toString(),
        localPng: options?.localPngBuffer ? options.localPngBuffer.toString() : null,
        forceEngine: options?.forceEngine ?? null,
      });
      return options?.forceEngine === "gemini"
        ? { text: "Gemini accurate text", httpStatus: 200, engine: "gemini" }
        : { text: "Windows fast text", httpStatus: 200, engine: "windows" };
    },
    onUpdate: () => {},
  });

  const started = manager.startJob(
    {
      buffer: Buffer.from("crop-bytes-v1"),
      mimeType: "image/jpeg",
      filename: "electron-screen-capture.jpg",
      width: 400,
      height: 100,
      capturedAt: 1000,
    },
    "windows",
    { localPngBuffer: Buffer.from("lossless-2x-png-bytes") }
  );
  assert.equal("localPngBuffer" in started, false);
  await new Promise((r) => setTimeout(r, 20));
  assert.equal(manager.getCurrentSnapshot()?.engine, "windows");
  assert.equal(manager.getCurrentSnapshot()?.result, "Windows fast text");
  assert.equal(manager.getCurrentSnapshot()?.hasRetainedCrop, true);

  const rereadSnap = manager.rereadWithGemini();
  assert.ok(rereadSnap);
  assert.equal(rereadSnap.engine, "gemini");
  await new Promise((r) => setTimeout(r, 20));
  assert.equal(manager.getCurrentSnapshot()?.result, "Gemini accurate text");
  assert.deepEqual(seenCalls, [
    { bytes: "crop-bytes-v1", localPng: "lossless-2x-png-bytes", forceEngine: null },
    { bytes: "crop-bytes-v1", localPng: null, forceEngine: "gemini" },
  ]);

  manager.clearRetainedCrop();
  assert.equal(manager.rereadWithGemini(), null);
});
