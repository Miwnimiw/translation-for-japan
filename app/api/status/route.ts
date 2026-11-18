import { NextRequest, NextResponse } from "next/server";
import {
  GEMINI_MODEL,
  getApiKeyFingerprint,
  getGeminiModel,
  getGeminiTelemetry,
  recordStatusCheckTelemetry,
} from "@/lib/gemini";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const STATUS_CACHE_TTL_MS = 5 * 60 * 1000; // 5 minutes

interface CachedStatusEntry {
  keyFingerprint: string;
  model: string;
  expiresAt: number;
}

let cachedConnectedStatus: CachedStatusEntry | null = null;
let inFlightStatusCheck: {
  keyFingerprint: string;
  model: string;
  promise: Promise<{ connected: boolean; model: string; reason?: string; message?: string }>;
} | null = null;

// Returns only a boolean connectivity status and active model name — never the key itself.
export async function GET(req: NextRequest) {
  const apiKey = process.env.GEMINI_API_KEY;

  if (!apiKey) {
    cachedConnectedStatus = null;
    return NextResponse.json({
      connected: false,
      reason: "missing_key",
      message: "ยังไม่ได้ระบุ GEMINI_API_KEY ใน .env.local",
      cached: false,
      telemetry: getGeminiTelemetry(),
    });
  }

  const forceParam = req.nextUrl?.searchParams?.get("force");
  const forceRefresh = forceParam === "1" || forceParam === "true";
  const keyFingerprint = getApiKeyFingerprint();
  const now = Date.now();

  if (
    !forceRefresh &&
    cachedConnectedStatus &&
    cachedConnectedStatus.keyFingerprint === keyFingerprint &&
    cachedConnectedStatus.model === GEMINI_MODEL &&
    now <= cachedConnectedStatus.expiresAt
  ) {
    recordStatusCheckTelemetry({ cached: true });
    return NextResponse.json({
      connected: true,
      model: GEMINI_MODEL,
      cached: true,
      telemetry: getGeminiTelemetry(),
    });
  }

  if (
    inFlightStatusCheck &&
    inFlightStatusCheck.keyFingerprint === keyFingerprint &&
    inFlightStatusCheck.model === GEMINI_MODEL
  ) {
    const sharedResult = await inFlightStatusCheck.promise;
    return NextResponse.json({
      ...sharedResult,
      cached: false,
      telemetry: getGeminiTelemetry(),
    });
  }

  const checkPromise = (async () => {
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 10000);

    try {
      const model = getGeminiModel();
      const result = await model.generateContent("ping", {
        signal: controller.signal,
      });
      recordStatusCheckTelemetry({
        cached: false,
        usage: result.response.usageMetadata,
      });

      cachedConnectedStatus = {
        keyFingerprint,
        model: GEMINI_MODEL,
        expiresAt: Date.now() + STATUS_CACHE_TTL_MS,
      };

      return {
        connected: true,
        model: GEMINI_MODEL,
      };
    } catch (err) {
      cachedConnectedStatus = null;
      recordStatusCheckTelemetry({ cached: false });
      console.error("Gemini status check failed:", err);
      const message = err instanceof Error ? err.message : "การเชื่อมต่อล้มเหลว";
      return {
        connected: false,
        reason: "unreachable",
        model: GEMINI_MODEL,
        message,
      };
    } finally {
      clearTimeout(timeout);
      inFlightStatusCheck = null;
    }
  })();

  inFlightStatusCheck = {
    keyFingerprint,
    model: GEMINI_MODEL,
    promise: checkPromise,
  };

  const statusResult = await checkPromise;
  return NextResponse.json({
    ...statusResult,
    cached: false,
    telemetry: getGeminiTelemetry(),
  });
}
