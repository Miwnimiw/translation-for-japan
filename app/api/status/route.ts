import { NextRequest, NextResponse } from "next/server";
import {
  GEMINI_MODEL,
  GeminiAbortError,
  checkGeminiStatus,
  getGeminiTelemetry,
  isGeminiAbortError,
} from "@/lib/gemini";
import { buildIpRateLimitHeaders, checkIpRateLimit } from "@/lib/ip-rate-limiter";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

// Returns only a boolean connectivity status and active model name — never the key itself.
export async function GET(req: NextRequest) {
  const ipRateLimit = checkIpRateLimit(req, "status");
  if (!ipRateLimit.allowed) {
    return NextResponse.json(
      {
        success: false,
        connected: false,
        reason: "rate_limited",
        model: GEMINI_MODEL,
        message: ipRateLimit.message,
        cached: false,
        retryAfterSeconds: ipRateLimit.retryAfterSeconds,
        error: {
          code: ipRateLimit.code,
          message: ipRateLimit.message,
          retryAfterSeconds: ipRateLimit.retryAfterSeconds,
        },
        telemetry: getGeminiTelemetry(),
      },
      {
        status: 429,
        headers: buildIpRateLimitHeaders(ipRateLimit),
      }
    );
  }

  const forceParam = req.nextUrl?.searchParams?.get("force");
  const forceRefresh = forceParam === "1" || forceParam === "true";

  try {
    const statusResult = await checkGeminiStatus({
      forceRefresh,
      signal: req.signal,
    });
    return NextResponse.json(statusResult);
  } catch (err) {
    if (req.signal.aborted || err instanceof GeminiAbortError || isGeminiAbortError(err)) {
      return NextResponse.json(
        {
          connected: false,
          reason: "aborted",
          model: GEMINI_MODEL,
          message: "คำขอถูกยกเลิกแล้ว",
          cached: false,
          telemetry: getGeminiTelemetry(),
        },
        { status: 499 }
      );
    }

    return NextResponse.json({
      connected: false,
      reason: "unreachable",
      model: GEMINI_MODEL,
      message: "ไม่สามารถเชื่อมต่อ Gemini API ได้ชั่วคราว",
      cached: false,
      telemetry: getGeminiTelemetry(),
    });
  }
}
