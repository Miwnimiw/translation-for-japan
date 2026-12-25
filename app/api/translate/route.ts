import { NextRequest, NextResponse } from "next/server";
import {
  classifyGeminiError,
  logGeminiError,
  recordRequestValidationFailure,
  translateCore,
  translateText,
} from "@/lib/gemini";
import {
  TranslationErrorResponse,
  TranslationRequestSchema,
  TranslationSuccessResponse,
} from "@/lib/schemas";

import { classifyLocalLlmError, translateCoreLocal, translateVocabularyLocal } from "@/lib/local-llm";
import {
  classifyCloudLlmError,
  translateCoreCloud,
  translateVocabularyCloud,
} from "@/lib/cloud-llm";
import { buildIpRateLimitHeaders, checkIpRateLimit } from "@/lib/ip-rate-limiter";

export const runtime = "nodejs";

type TranslateRouteErrorBody = TranslationErrorResponse & {
  retryAfterSeconds?: number;
  error: TranslationErrorResponse["error"] & {
    retryAfterSeconds?: number;
  };
};

export async function POST(req: NextRequest) {
  const ipRateLimit = checkIpRateLimit(req, "translate");
  if (!ipRateLimit.allowed) {
    const errorResponse: TranslateRouteErrorBody = {
      success: false,
      error: {
        code: ipRateLimit.code,
        message: ipRateLimit.message,
        retryAfterSeconds: ipRateLimit.retryAfterSeconds,
      },
      retryAfterSeconds: ipRateLimit.retryAfterSeconds,
    };
    return NextResponse.json(errorResponse, {
      status: 429,
      headers: buildIpRateLimitHeaders(ipRateLimit),
    });
  }

  let body: unknown;
  try {
    body = await req.json();
  } catch {
    recordRequestValidationFailure("translation", 400, "invalid_json");
    const errorResponse: TranslationErrorResponse = {
      success: false,
      error: {
        code: "INVALID_JSON",
        message: "คำขอไม่ถูกต้อง (Invalid JSON Body)",
      },
    };
    return NextResponse.json(errorResponse, { status: 400 });
  }

  // Validate with Zod
  const parseResult = TranslationRequestSchema.safeParse(body);
  if (!parseResult.success) {
    recordRequestValidationFailure("translation", 400, "validation_error");
    const firstIssue = parseResult.error.issues[0];
    const errorResponse: TranslationErrorResponse = {
      success: false,
      error: {
        code: "VALIDATION_ERROR",
        message: firstIssue?.message || "ข้อมูลคำขอไม่ถูกต้อง",
      },
    };
    return NextResponse.json(errorResponse, { status: 400 });
  }

  const { text, sourceLanguage, targetLanguage, task, context, provider, localConfig, cloudConfig } =
    parseResult.data;

  if (provider === "cloud") {
    if (!cloudConfig) {
      const errorResponse: TranslationErrorResponse = {
        success: false,
        error: {
          code: "VALIDATION_ERROR",
          message: "กรุณาระบุการตั้งค่าผู้ให้บริการ Cloud AI",
        },
      };
      return NextResponse.json(errorResponse, { status: 400 });
    }
    try {
      if (task === "vocabulary") {
        const vocabResult = await translateVocabularyCloud(text, sourceLanguage, cloudConfig, {
          signal: req.signal,
        });
        const successResponse: TranslationSuccessResponse = {
          success: true,
          provider: "cloud",
          cloudPreset: cloudConfig.preset,
          modelUsed: cloudConfig.model,
          data: {
            originalText: vocabResult.word || text,
            reading: vocabResult.reading ?? null,
            translatedText: vocabResult.meaning.join(", "),
            sourceLanguage: vocabResult.sourceLanguage,
            targetLanguage,
            vocabularyDetails: vocabResult,
          },
          result: vocabResult,
        };
        return NextResponse.json(successResponse);
      }

      const translationOutput = await translateCoreCloud(
        text,
        sourceLanguage,
        targetLanguage,
        cloudConfig,
        { signal: req.signal, context }
      );
      const successResponse: TranslationSuccessResponse = {
        success: true,
        provider: "cloud",
        cloudPreset: cloudConfig.preset,
        modelUsed: cloudConfig.model,
        data: {
          originalText: translationOutput.originalText,
          reading: translationOutput.reading ?? null,
          translatedText: translationOutput.translatedText,
          sourceLanguage: translationOutput.sourceLanguage,
          targetLanguage: translationOutput.targetLanguage,
        },
        result: {
          sourceLanguage: translationOutput.sourceLanguage,
          word: translationOutput.originalText,
          reading: translationOutput.reading ?? null,
          meaning: [translationOutput.translatedText],
          explanation: "",
          examples: [],
          relatedWords: [],
        },
      };
      return NextResponse.json(successResponse);
    } catch (err) {
      const failure = classifyCloudLlmError(err);
      const errorResponse: TranslationErrorResponse = {
        success: false,
        error: {
          code: req.signal.aborted ? "CLOUD_AI_ABORTED" : failure.code,
          message: req.signal.aborted ? "คำขอถูกยกเลิกแล้ว" : failure.userMessage,
        },
      };
      return NextResponse.json(errorResponse, {
        status: req.signal.aborted ? 499 : failure.httpStatus,
      });
    }
  }

  if (provider === "local") {
    if (!localConfig) {
      const errorResponse: TranslationErrorResponse = {
        success: false,
        error: {
          code: "VALIDATION_ERROR",
          message: "กรุณาระบุการตั้งค่า Local AI",
        },
      };
      return NextResponse.json(errorResponse, { status: 400 });
    }
    try {
      if (task === "vocabulary") {
        const vocabResult = await translateVocabularyLocal(text, sourceLanguage, localConfig, {
          signal: req.signal,
        });
        const successResponse: TranslationSuccessResponse = {
          success: true,
          provider: "local",
          modelUsed: localConfig.model,
          data: {
            originalText: vocabResult.word || text,
            reading: vocabResult.reading ?? null,
            translatedText: vocabResult.meaning.join(", "),
            sourceLanguage: vocabResult.sourceLanguage,
            targetLanguage,
            vocabularyDetails: vocabResult,
          },
          result: vocabResult,
        };
        return NextResponse.json(successResponse);
      }
      const translationOutput = await translateCoreLocal(
        text,
        sourceLanguage,
        targetLanguage,
        localConfig,
        { signal: req.signal, context }
      );
      const successResponse: TranslationSuccessResponse = {
        success: true,
        provider: "local",
        modelUsed: localConfig.model,
        data: {
          originalText: translationOutput.originalText,
          reading: translationOutput.reading ?? null,
          translatedText: translationOutput.translatedText,
          sourceLanguage: translationOutput.sourceLanguage,
          targetLanguage: translationOutput.targetLanguage,
        },
        result: {
          sourceLanguage: translationOutput.sourceLanguage,
          word: translationOutput.originalText,
          reading: translationOutput.reading ?? null,
          meaning: [translationOutput.translatedText],
          explanation: "",
          examples: [],
          relatedWords: [],
        },
      };
      return NextResponse.json(successResponse);
    } catch (err) {
      const failure = classifyLocalLlmError(err);
      const errorResponse: TranslationErrorResponse = {
        success: false,
        error: {
          code: req.signal.aborted ? "LOCAL_AI_ABORTED" : failure.code,
          message: req.signal.aborted ? "คำขอถูกยกเลิกแล้ว" : failure.userMessage,
        },
      };
      return NextResponse.json(errorResponse, {
        status: req.signal.aborted ? 499 : failure.httpStatus,
      });
    }
  }

  try {
    if (task === "vocabulary") {
      // Phase 2: Detailed vocabulary & teacher explanation
      const vocabResult = await translateText(text, sourceLanguage, {
        signal: req.signal,
      });
      const successResponse: TranslationSuccessResponse = {
        success: true,
        data: {
          originalText: vocabResult.word || text,
          reading: vocabResult.reading ?? null,
          translatedText: vocabResult.meaning.join(", "),
          sourceLanguage: vocabResult.sourceLanguage,
          targetLanguage: "Thai",
          vocabularyDetails: vocabResult,
        },
        result: vocabResult,
      };
      return NextResponse.json(successResponse);
    }

    // Phase 1: Pure Translation Core
    const translationOutput = await translateCore(text, sourceLanguage, targetLanguage, {
      signal: req.signal,
      context,
    });
    const successResponse: TranslationSuccessResponse = {
      success: true,
      data: {
        originalText: translationOutput.originalText,
        reading: translationOutput.reading ?? null,
        translatedText: translationOutput.translatedText,
        sourceLanguage: translationOutput.sourceLanguage,
        targetLanguage: translationOutput.targetLanguage,
      },
      // Backward-compatible result field for legacy components
      result: {
        sourceLanguage: translationOutput.sourceLanguage,
        word: translationOutput.originalText,
        reading: translationOutput.reading ?? null,
        meaning: [translationOutput.translatedText],
        explanation: "",
        examples: [],
        relatedWords: [],
      },
    };
    return NextResponse.json(successResponse);
  } catch (err) {
    if (req.signal.aborted) {
      const errorResponse: TranslateRouteErrorBody = {
        success: false,
        error: {
          code: "REQUEST_ABORTED",
          message: "คำขอถูกยกเลิกแล้ว",
        },
      };
      return NextResponse.json(errorResponse, { status: 499 });
    }

    const classification = classifyGeminiError(err);

    if (classification.category !== "ABORTED") {
      logGeminiError({
        task: task === "vocabulary" ? "vocabulary" : "translation",
        classification,
      });
    }

    const retryAfterSeconds = classification.retryAfterSeconds;
    const errorResponse: TranslateRouteErrorBody = {
      success: false,
      error: {
        code: classification.code,
        message: classification.userMessage,
        ...(retryAfterSeconds !== undefined ? { retryAfterSeconds } : {}),
      },
      ...(retryAfterSeconds !== undefined ? { retryAfterSeconds } : {}),
    };

    const headers: Record<string, string> = {};
    if (retryAfterSeconds !== undefined) {
      headers["Retry-After"] = String(retryAfterSeconds);
    }

    return NextResponse.json(errorResponse, {
      status: classification.httpStatus,
      ...(Object.keys(headers).length > 0 ? { headers } : {}),
    });
  }
}
