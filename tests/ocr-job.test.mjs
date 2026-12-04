import test from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const {
  createOcrJobManager,
  dispatchOcrToLocalServer,
} = require("../electron/dist/ocr-job.js");

function makeCrop(label = "sample", mimeType = "image/jpeg") {
  return {
    buffer: Buffer.from(`fake-image-bytes-${label}`),
    mimeType,
    filename: mimeType === "image/jpeg" ? "electron-screen-capture.jpg" : "electron-screen-capture.png",
    width: 320,
    height: 80,
    capturedAt: 1000,
  };
}

test("OcrJobManager: start -> done lifecycle, detached snapshots never leak image bytes, double-attach idempotent", async () => {
  const updates = [];
  const marks = [];
  const manager = createOcrJobManager({
    dispatch: async (_crop, signal) => {
      assert.equal(signal.aborted, false);
      await new Promise((r) => setTimeout(r, 10));
      return { text: "  日本語テスト  ", httpStatus: 200 };
    },
    onUpdate: (snap) => updates.push(snap),
    onPerfMark: (name) => marks.push(name),
  });

  const started = manager.startJob(makeCrop("one"));
  assert.equal(started.status, "running");
  assert.equal(started.engine, "gemini");
  assert.equal("buffer" in started, false);

  // Simulate React Strict Mode double-attach while running
  const attach1 = manager.getCurrentSnapshot();
  const attach2 = manager.getCurrentSnapshot();
  assert.deepEqual(attach1, attach2);
  assert.notEqual(attach1, attach2); // detached clone

  await new Promise((r) => setTimeout(r, 40));

  const done = manager.getCurrentSnapshot();
  assert.equal(done?.status, "done");
  assert.equal(done?.result, "日本語テスト");
  assert.equal("buffer" in done, false);
  assert.deepEqual(
    updates.map((u) => u.status),
    ["running", "done"]
  );
  assert.deepEqual(marks, ["job_start", "server_response"]);
  assert.ok(manager.getRetainedCrop()?.buffer.length);

  manager.clearRetainedCrop();
  assert.equal(manager.getRetainedCrop(), null);
});

test("OcrJobManager: supersede cancels previous job, aborts its signal, and ignores stale completion", async () => {
  const updates = [];
  const signals = [];
  let resolveFirst;
  let callIndex = 0;

  const manager = createOcrJobManager({
    dispatch: (_crop, signal) => {
      signals.push(signal);
      const idx = ++callIndex;
      if (idx === 1) {
        return new Promise((resolve) => {
          resolveFirst = resolve;
        });
      }
      return Promise.resolve({ text: "second result", httpStatus: 200 });
    },
    onUpdate: (snap) => updates.push(snap),
  });

  const first = manager.startJob(makeCrop("first"));
  const second = manager.startJob(makeCrop("second"));

  assert.equal(signals[0].aborted, true, "First job AbortSignal must be aborted on supersede");
  assert.equal(signals[1].aborted, false);
  assert.notEqual(first.id, second.id);

  // Late resolution from superseded first job must be ignored
  resolveFirst({ text: "stale first result", httpStatus: 200 });
  await new Promise((r) => setTimeout(r, 20));

  const latest = manager.getCurrentSnapshot();
  assert.equal(latest?.id, second.id);
  assert.equal(latest?.status, "done");
  assert.equal(latest?.result, "second result");
  assert.equal(manager.getRetainedCrop()?.buffer.toString(), "fake-image-bytes-second");
  assert.deepEqual(
    updates.map((u) => `${u.id === first.id ? "1" : "2"}:${u.status}`),
    ["1:running", "1:cancelled", "2:running", "2:done"]
  );
});

test("OcrJobManager: explicit cancel aborts in-flight dispatch and flushes perf", async () => {
  const flushes = [];
  let observedSignal;

  const manager = createOcrJobManager({
    dispatch: (_crop, signal) => {
      observedSignal = signal;
      return new Promise((_resolve, reject) => {
        signal.addEventListener("abort", () => {
          const err = new Error("Aborted");
          err.name = "AbortError";
          reject(err);
        });
      });
    },
    onUpdate: () => {},
    onPerfFlush: (label) => flushes.push(label),
  });

  manager.startJob(makeCrop("cancel-me"));
  const cancelled = manager.cancelCurrentJob();
  assert.equal(cancelled?.status, "cancelled");
  assert.equal(observedSignal?.aborted, true);
  assert.deepEqual(flushes, ["ocr_cancelled"]);

  await new Promise((r) => setTimeout(r, 15));
  assert.equal(manager.getCurrentSnapshot()?.status, "cancelled");

  manager.dispose();
  assert.equal(manager.getRetainedCrop(), null);
});

test("dispatchOcrToLocalServer: sends multipart binary bytes to local stub server and supports mid-flight abort", async () => {
  let receivedContentType = "";
  let receivedBody = Buffer.alloc(0);
  let abortObservedByServer = false;

  const server = http.createServer((req, res) => {
    if (req.url === "/api/ocr-slow") {
      req.on("close", () => {
        if (!res.writableEnded) {
          abortObservedByServer = true;
        }
      });
      return; // hold open until client aborts
    }

    receivedContentType = String(req.headers["content-type"] || "");
    const chunks = [];
    req.on("data", (chunk) => chunks.push(chunk));
    req.on("end", () => {
      receivedBody = Buffer.concat(chunks);
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ success: true, text: "Stub OCR OK" }));
    });
  });

  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  assert.ok(address && typeof address === "object");
  const baseUrl = `http://127.0.0.1:${address.port}`;

  try {
    const crop = makeCrop("binary-payload", "image/jpeg");
    const controller = new AbortController();
    const res = await dispatchOcrToLocalServer(`${baseUrl}/api/ocr`, crop, controller.signal);

    assert.equal(res.httpStatus, 200);
    assert.equal(res.text, "Stub OCR OK");
    assert.ok(receivedContentType.includes("multipart/form-data"));
    assert.ok(receivedBody.includes(crop.buffer), "Raw image bytes must appear intact in multipart body");
    assert.ok(receivedBody.includes(Buffer.from("Content-Type: image/jpeg")));

    // Verify mid-flight abort closes the HTTP request
    const abortController = new AbortController();
    const slowPromise = dispatchOcrToLocalServer(`${baseUrl}/api/ocr-slow`, crop, abortController.signal);
    setTimeout(() => abortController.abort(), 25);
    await assert.rejects(slowPromise, (err) => err && err.name === "AbortError");
    await new Promise((r) => setTimeout(r, 25));
    assert.equal(abortObservedByServer, true);
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
});
