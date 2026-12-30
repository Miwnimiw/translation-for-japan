import { NextRequest, NextResponse } from "next/server";
import { FreeWebTranslateRequestSchema } from "@/lib/schemas";
import {
  FreeWebTranslateError,
  translateFreeWeb,
} from "@/lib/free-web-translator";
import { buildIpRateLimitHeaders, checkIpRateLimit } from "@/lib/ip-rate-limiter";

export const runtime = "nodejs";

export async function POST(req: NextRequest) {
  const ipRateLimit = checkIpRateLimit(req, "translate");
  if (!ipRateLimit.allowed) {
    return NextResponse.json(
      {
        success: false,
        error: {
          code: ipRateLimit.code,
          message: ipRateLimit.message,
          retryAfterSeconds: ipRateLimit.retryAfterSeconds,
        },
      },
      {
        status: 429,
        headers: buildIpRateLimitHeaders(ipRateLimit),
      }
    );
  }

  let body: unknown;
  try {
    body = await req.json();
  } catch {
    return NextResponse.json(
      {
        success: false,
        error: { code: "INVALID_JSON", message: "คำขอไม่ถูกต้อง (Invalid JSON Body)" },
      },
      { status: 400 }
    );
  }

  const parsed = FreeWebTranslateRequestSchema.safeParse(body);
  if (!parsed.success) {
    const firstIssue = parsed.error.issues[0];
    return NextResponse.json(
      {
        success: false,
        error: {
          code: "VALIDATION_ERROR",
          message: firstIssue?.message || "ข้อมูลคำขอไม่ถูกต้อง",
        },
      },
      { status: 400 }
    );
  }

  const { text, engine, sourceLanguage, glossary } = parsed.data;

  try {
    const result = await translateFreeWeb(engine, text, sourceLanguage, {
      signal: req.signal,
      glossary,
    });
    return NextResponse.json({
      success: true,
      engine: result.engine,
      translatedText: result.translatedText,
      sourceLanguage: result.detectedLanguage,
    });
  } catch (err) {
    if (req.signal.aborted) {
      return NextResponse.json(
        {
          success: false,
          error: { code: "ABORTED", message: "คำขอแปลถูกยกเลิกแล้ว" },
        },
        { status: 499 }
      );
    }

    if (err instanceof FreeWebTranslateError) {
      return NextResponse.json(
        {
          success: false,
          error: { code: err.code, message: err.message },
        },
        { status: err.httpStatus }
      );
    }

    return NextResponse.json(
      {
        success: false,
        error: {
          code: "FREE_TRANSLATE_ERROR",
          message: err instanceof Error ? err.message : "แปลข้อความด้วยบริการฟรีไม่สำเร็จ",
        },
      },
      { status: 502 }
    );
  }
}
