import { NextRequest, NextResponse } from "next/server";
import {
  classifyGeminiError,
  logGeminiError,
  proofreadOcrText,
  recordRequestValidationFailure,
} from "@/lib/gemini";
import { OcrCleanRequestSchema } from "@/lib/schemas";
import { classifyLocalLlmError, proofreadOcrTextLocal } from "@/lib/local-llm";
import { classifyCloudLlmError, proofreadOcrTextCloud } from "@/lib/cloud-llm";
import { buildIpRateLimitHeaders, checkIpRateLimit } from "@/lib/ip-rate-limiter";
import { cleanOcrText } from "@/lib/ocr-text-cleaner";

export const runtime = "nodejs";

export async function POST(req: NextRequest) {
  const ipRateLimit = checkIpRateLimit(req, "ocr");
  if (!ipRateLimit.allowed) {
    return NextResponse.json(
      {
        success: false,
        error: {
          code: ipRateLimit.code,
          message: ipRateLimit.message,
          retryAfterSeconds: ipRateLimit.retryAfterSeconds,
        },
        retryAfterSeconds: ipRateLimit.retryAfterSeconds,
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
    recordRequestValidationFailure("ocr", 400, "invalid_json");
    return NextResponse.json(
      {
        success: false,
        error: {
          code: "INVALID_JSON",
          message: "คำขอไม่ถูกต้อง (Invalid JSON Body)",
        },
      },
      { status: 400 }
    );
  }

  const parsed = OcrCleanRequestSchema.safeParse(body);
  if (!parsed.success) {
    recordRequestValidationFailure("ocr", 400, "validation_error");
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

  const { text, provider, localConfig, cloudConfig } = parsed.data;

  // Deterministic 0-token pre-pass strips stray foreign scripts (e.g. "はいจิ" -> "はい")
  // and UI artifacts before AI proofreading so the model never transliterates garbage into Katakana.
  const preClean = cleanOcrText(text);
  const aiInputText = preClean.cleanedText || text;

  const mergeSummaries = (aiSummary: string | null | undefined, finalCleaned: string): string | null => {
    if (finalCleaned === text) return null;
    const parts: string[] = [];
    if (preClean.changed && preClean.summaryLabel) parts.push(preClean.summaryLabel);
    if (aiSummary && aiSummary.trim() && finalCleaned !== aiInputText) {
      parts.push(aiSummary.trim());
    }
    return parts.length > 0 ? parts.join(" · ") : null;
  };

  if (provider === "cloud") {
    if (!cloudConfig) {
      return NextResponse.json(
        {
          success: false,
          error: {
            code: "VALIDATION_ERROR",
            message: "กรุณาระบุการตั้งค่าผู้ให้บริการ Cloud AI",
          },
        },
        { status: 400 }
      );
    }
    try {
      const result = await proofreadOcrTextCloud(aiInputText, cloudConfig, { signal: req.signal });
      const changed = result.cleanedText !== text;
      return NextResponse.json({
        success: true,
        provider: "cloud",
        cloudPreset: cloudConfig.preset,
        modelUsed: cloudConfig.model,
        cleanedText: result.cleanedText,
        changed,
        changesSummary: mergeSummaries(result.changesSummary, result.cleanedText),
      });
    } catch (err) {
      const failure = classifyCloudLlmError(err);
      return NextResponse.json(
        {
          success: false,
          error: {
            code: req.signal.aborted ? "CLOUD_AI_ABORTED" : failure.code,
            message: req.signal.aborted ? "คำขอถูกยกเลิกแล้ว" : failure.userMessage,
          },
        },
        { status: req.signal.aborted ? 499 : failure.httpStatus }
      );
    }
  }

  if (provider === "local") {
    if (!localConfig) {
      return NextResponse.json(
        {
          success: false,
          error: {
            code: "VALIDATION_ERROR",
            message: "กรุณาระบุการตั้งค่า Local AI",
          },
        },
        { status: 400 }
      );
    }
    try {
      const result = await proofreadOcrTextLocal(aiInputText, localConfig, { signal: req.signal });
      const changed = result.cleanedText !== text;
      return NextResponse.json({
        success: true,
        provider: "local",
        modelUsed: localConfig.model,
        cleanedText: result.cleanedText,
        changed,
        changesSummary: mergeSummaries(result.changesSummary, result.cleanedText),
      });
    } catch (err) {
      const failure = classifyLocalLlmError(err);
      return NextResponse.json(
        {
          success: false,
          error: {
            code: req.signal.aborted ? "LOCAL_AI_ABORTED" : failure.code,
            message: req.signal.aborted ? "คำขอถูกยกเลิกแล้ว" : failure.userMessage,
          },
        },
        { status: req.signal.aborted ? 499 : failure.httpStatus }
      );
    }
  }

  try {
    const result = await proofreadOcrText(aiInputText, { signal: req.signal });
    const changed = result.cleanedText !== text;
    return NextResponse.json({
      success: true,
      provider: "gemini",
      cleanedText: result.cleanedText,
      changed,
      changesSummary: mergeSummaries(result.changesSummary, result.cleanedText),
    });
  } catch (err) {
    if (req.signal.aborted) {
      return NextResponse.json(
        {
          success: false,
          error: {
            code: "REQUEST_ABORTED",
            message: "คำขอถูกยกเลิกแล้ว",
          },
        },
        { status: 499 }
      );
    }

    const classification = classifyGeminiError(err);
    if (classification.category !== "ABORTED") {
      logGeminiError({
        task: "ocr",
        classification,
      });
    }

    const retryAfterSeconds = classification.retryAfterSeconds;
    const headers: Record<string, string> = {};
    if (retryAfterSeconds !== undefined) {
      headers["Retry-After"] = String(retryAfterSeconds);
    }

    return NextResponse.json(
      {
        success: false,
        error: {
          code: classification.code,
          message: classification.userMessage,
          ...(retryAfterSeconds !== undefined ? { retryAfterSeconds } : {}),
        },
        ...(retryAfterSeconds !== undefined ? { retryAfterSeconds } : {}),
      },
      {
        status: classification.httpStatus,
        ...(Object.keys(headers).length > 0 ? { headers } : {}),
      }
    );
  }
}
