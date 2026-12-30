import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import vm from "node:vm";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const ts = require("typescript");

function loadTsModule(relPath, moduleOverrides = {}, contextExtras = {}) {
  const fullPath = path.resolve(relPath);
  const cache = new Map();

  function compileAndRun(absPath) {
    if (cache.has(absPath)) return cache.get(absPath).exports;
    const source = fs.readFileSync(absPath, "utf-8");
    const transpiled = ts.transpileModule(source, {
      compilerOptions: {
        module: ts.ModuleKind.CommonJS,
        target: ts.ScriptTarget.ES2020,
        esModuleInterop: true,
      },
    });
    const mod = { exports: {} };
    cache.set(absPath, mod);

    const localRequire = (specifier) => {
      if (Object.prototype.hasOwnProperty.call(moduleOverrides, specifier)) {
        return moduleOverrides[specifier];
      }
      if (specifier.startsWith("@/")) {
        const base = path.resolve(specifier.slice(2));
        const tsCandidate = base.endsWith(".ts") ? base : `${base}.ts`;
        if (fs.existsSync(tsCandidate)) return compileAndRun(tsCandidate);
      }
      if (specifier.startsWith(".")) {
        const base = path.resolve(path.dirname(absPath), specifier);
        const tsCandidate = base.endsWith(".ts") ? base : `${base}.ts`;
        if (fs.existsSync(tsCandidate)) return compileAndRun(tsCandidate);
      }
      return require(specifier);
    };

    const sandbox = {
      exports: mod.exports,
      require: localRequire,
      module: mod,
      console,
      Date,
      Promise,
      URL,
      TextEncoder,
      TextDecoder,
      ReadableStream,
      Response,
      AbortController,
      setTimeout,
      clearTimeout,
      ...contextExtras,
    };
    vm.runInNewContext(transpiled.outputText, sandbox);
    return mod.exports;
  }

  return compileAndRun(fullPath);
}

const ollamaMod = loadTsModule("lib/ollama-models.ts");
const localLlmMod = loadTsModule("lib/local-llm.ts");

test("OLLAMA_MODEL_CATALOG provides neutral models with PC hardware specs and no auto-recommendation", () => {
  assert.equal(typeof ollamaMod.getRecommendedOllamaModelId, "undefined");
  assert.ok(Array.isArray(ollamaMod.OLLAMA_MODEL_CATALOG));
  assert.deepEqual(
    Array.from(ollamaMod.OLLAMA_MODEL_CATALOG, (m) => m.id),
    ["qwen2.5:3b", "gemma3:4b", "qwen2.5:7b", "gemma3:12b"]
  );
  for (const model of ollamaMod.OLLAMA_MODEL_CATALOG) {
    assert.ok(typeof model.id === "string" && model.id.length > 0);
    assert.ok(typeof model.label === "string" && model.label.length > 0);
    assert.ok(typeof model.sizeLabel === "string" && model.sizeLabel.length > 0);
    assert.ok(
      typeof model.specLabel === "string" && model.specLabel.includes("RAM"),
      `Expected specLabel mentioning RAM for ${model.id}`
    );
    assert.ok(typeof model.description === "string" && model.description.length > 0);
  }
});

test("validateOllamaModelName accepts safe tags and rejects unsafe inputs", () => {
  assert.equal(ollamaMod.validateOllamaModelName("qwen2.5:7b"), "qwen2.5:7b");
  assert.equal(ollamaMod.validateOllamaModelName("  gemma3:4b "), "gemma3:4b");
  assert.equal(
    ollamaMod.validateOllamaModelName("library/qwen2.5:3b"),
    "library/qwen2.5:3b"
  );

  for (const bad of [
    "",
    "   ",
    null,
    123,
    "qwen2.5:7b; rm -rf /",
    "qwen2.5:7b && calc",
    "qwen2.5:7b|whoami",
    "../secret",
    "a//b",
    "has space:7b",
    "-leading-dash",
  ]) {
    assert.throws(
      () => ollamaMod.validateOllamaModelName(bad),
      (err) => typeof err?.message === "string" && err.message.length > 0
    );
  }
});

test("isOllamaModelInstalled normalizes case and implicit :latest tag", () => {
  const installed = ["Qwen2.5:7B", "llama3.2:latest", "gemma3:4b"];
  assert.equal(ollamaMod.isOllamaModelInstalled("qwen2.5:7b", installed), true);
  assert.equal(ollamaMod.isOllamaModelInstalled("llama3.2", installed), true);
  assert.equal(ollamaMod.isOllamaModelInstalled("llama3.2:latest", installed), true);
  assert.equal(ollamaMod.isOllamaModelInstalled("GEMMA3:4B", installed), true);
  assert.equal(ollamaMod.isOllamaModelInstalled("qwen2.5:3b", installed), false);
  assert.equal(ollamaMod.isOllamaModelInstalled("qwen2.5:14b", []), false);
});

test("parseOllamaPullLine & formatOllamaPullStatusThai handle all pull lifecycle states", () => {
  const manifest = ollamaMod.parseOllamaPullLine(
    JSON.stringify({ status: "pulling manifest" })
  );
  assert.equal(manifest.statusThai, "กำลังตรวจสอบข้อมูลโมเดล...");
  assert.equal(manifest.percent, null);
  assert.equal(manifest.done, false);
  assert.equal(manifest.error, null);

  const downloading = ollamaMod.parseOllamaPullLine(
    JSON.stringify({
      status: "pulling abc123",
      completed: 500,
      total: 1000,
    })
  );
  assert.equal(downloading.statusThai, "กำลังดาวน์โหลดไฟล์โมเดล...");
  assert.equal(downloading.percent, 50);
  assert.equal(downloading.completed, 500);
  assert.equal(downloading.total, 1000);
  assert.equal(downloading.done, false);

  const verifying = ollamaMod.parseOllamaPullLine(
    JSON.stringify({ status: "verifying sha256 digest" })
  );
  assert.equal(verifying.statusThai, "กำลังตรวจสอบความถูกต้องไฟล์...");

  const writing = ollamaMod.parseOllamaPullLine(
    JSON.stringify({ status: "writing manifest" })
  );
  assert.equal(writing.statusThai, "กำลังบันทึกข้อมูลโมเดล...");

  const removing = ollamaMod.parseOllamaPullLine(
    JSON.stringify({ status: "removing any unused layers" })
  );
  assert.equal(removing.statusThai, "กำลังทำความสะอาดไฟล์ชั่วคราว...");

  const done = ollamaMod.parseOllamaPullLine(JSON.stringify({ status: "success" }));
  assert.equal(done.statusThai, "ดาวน์โหลดเสร็จสมบูรณ์!");
  assert.equal(done.percent, 100);
  assert.equal(done.done, true);

  const errChunk = ollamaMod.parseOllamaPullLine(
    JSON.stringify({ error: "pull model manifest: file does not exist" })
  );
  assert.equal(errChunk.error, "pull model manifest: file does not exist");
  assert.equal(errChunk.done, false);

  assert.equal(ollamaMod.parseOllamaPullLine("   "), null);
  assert.equal(ollamaMod.parseOllamaPullLine("{not-json"), null);

  assert.equal(ollamaMod.formatOllamaPullBytes(0), "0 MB");
  assert.equal(ollamaMod.formatOllamaPullBytes(50 * 1024 * 1024), "50 MB");
  assert.equal(ollamaMod.formatOllamaPullBytes(2.5 * 1024 * 1024 * 1024), "2.50 GB");
});

test("POST /api/local-llm/pull blocks non-loopback URLs / invalid models and streams SSE progress + done", async () => {
  class MockNextResponse {
    constructor(body, init = {}) {
      this.body = body;
      this.status = init.status ?? 200;
      this.headers = init.headers ?? {};
    }
    static json(body, init) {
      return new MockNextResponse(body, init);
    }
  }

  let capturedFetchUrl = null;
  let capturedFetchBody = null;
  let capturedRedirect = null;

  const mockFetch = async (url, init) => {
    capturedFetchUrl = String(url);
    capturedFetchBody = init?.body ? JSON.parse(init.body) : null;
    capturedRedirect = init?.redirect ?? null;

    const enc = new TextEncoder();
    const lines = [
      JSON.stringify({ status: "pulling manifest" }),
      JSON.stringify({ status: "pulling layer1", completed: 250, total: 1000 }),
      JSON.stringify({ status: "pulling layer1", completed: 1000, total: 1000 }),
      JSON.stringify({ status: "success" }),
    ].join("\n") + "\n";

    const ndjsonStream = new ReadableStream({
      start(controller) {
        controller.enqueue(enc.encode(lines.slice(0, 40)));
        controller.enqueue(enc.encode(lines.slice(40)));
        controller.close();
      },
    });
    return new Response(ndjsonStream, {
      status: 200,
      headers: { "Content-Type": "application/x-ndjson" },
    });
  };

  const routeMod = loadTsModule(
    "app/api/local-llm/pull/route.ts",
    {
      "next/server": { NextRequest: class {}, NextResponse: MockNextResponse },
      "@/lib/local-llm": localLlmMod,
      "@/lib/ollama-models": ollamaMod,
    },
    { fetch: mockFetch }
  );

  const makeReq = (body) => ({
    signal: new AbortController().signal,
    json: async () => body,
  });

  // Reject non-loopback URL
  const badUrlRes = await routeMod.POST(
    makeReq({ baseUrl: "http://evil.example.com:11434", model: "qwen2.5:7b" })
  );
  assert.equal(badUrlRes.status, 400);
  assert.equal(badUrlRes.body.error.code, "LOCAL_AI_INVALID_URL");

  // Reject invalid model name
  const badModelRes = await routeMod.POST(
    makeReq({ baseUrl: "http://127.0.0.1:11434", model: "qwen2.5:7b; whoami" })
  );
  assert.equal(badModelRes.status, 400);
  assert.equal(badModelRes.body.error.code, "INVALID_MODEL");

  // Valid loopback pull streams SSE events
  const okRes = await routeMod.POST(
    makeReq({ baseUrl: "http://localhost:11434", model: "qwen2.5:7b" })
  );
  assert.equal(okRes.status, 200);
  assert.equal(okRes.headers.get("Content-Type"), "text/event-stream; charset=utf-8");
  assert.equal(capturedFetchUrl, "http://localhost:11434/api/pull");
  assert.deepEqual(capturedFetchBody, { name: "qwen2.5:7b", stream: true });
  assert.equal(capturedRedirect, "error");

  const text = await okRes.text();
  const events = text
    .split("\n\n")
    .map((block) => block.trim())
    .filter((block) => block.startsWith("data:"))
    .map((block) => JSON.parse(block.slice(5).trim()));

  assert.ok(events.some((e) => e.type === "progress" && e.percent === 25));
  assert.ok(events.some((e) => e.type === "progress" && e.percent === 100));
  assert.ok(events.some((e) => e.type === "done" && e.model === "qwen2.5:7b"));
});

test("Static wiring checks verify SettingsPanel mounts OllamaModelDownloader safely", () => {
  const panelSrc = fs.readFileSync(path.resolve("components/SettingsPanel.tsx"), "utf-8");
  const dlSrc = fs.readFileSync(
    path.resolve("components/settings/OllamaModelDownloader.tsx"),
    "utf-8"
  );

  assert.ok(panelSrc.includes('import OllamaModelDownloader from "./settings/OllamaModelDownloader"'));
  assert.ok(panelSrc.includes("<OllamaModelDownloader"));
  assert.ok(panelSrc.includes("hardwareInfo={systemHardwareInfo}"));
  assert.ok(panelSrc.includes("onModelInstalled="));
  assert.ok(panelSrc.includes("onSelectModel="));

  assert.ok(dlSrc.includes("/api/local-llm/pull"));
  assert.ok(dlSrc.includes("openGuideExternalUrl"));
  assert.ok(dlSrc.includes("createSseEventParser"));
  assert.ok(dlSrc.includes("model.specLabel"));
  assert.ok(!dlSrc.includes("แนะนำสำหรับเครื่องนี้"));
  assert.ok(!dlSrc.includes("แนะนำรุ่น"));
});
