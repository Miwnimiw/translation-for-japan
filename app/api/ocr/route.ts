import { NextRequest, NextResponse } from "next/server";
import {
  classifyGeminiError,
  extractTextFromImage,
  logGeminiError,
  recordRequestValidationFailure,
} from "@/lib/gemini";
import { buildIpRateLimitHeaders, checkIpRateLimit } from "@/lib/ip-rate-limiter";

export const runtime = "nodejs";

const ALLOWED_TYPES = ["image/jpeg", "image/jpg", "image/png", "image/webp"];
const MAX_FILE_BYTES = 8 * 1024 * 1024; // 8MB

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
        message: ipRateLimit.message,
        retryAfterSeconds: ipRateLimit.retryAfterSeconds,
      },
      {
        status: 429,
        headers: buildIpRateLimitHeaders(ipRateLimit),
      }
    );
  }

  let formData: FormData;
  try {
    formData = await req.formData();
  } catch {
    recordRequestValidationFailure("ocr", 400, "invalid_request");
    return NextResponse.json(
      {
        success: false,
        error: {
          code: "INVALID_REQUEST",
          message: "คำขอไม่ถูกต้อง (ต้องส่งข้อมูลเป็น multipart/form-data)",
        },
        message: "คำขอไม่ถูกต้อง",
      },
      { status: 400 }
    );
  }

  const file = formData.get("image");

  if (!(file instanceof File)) {
    recordRequestValidationFailure("ocr", 400, "missing_image");
    return NextResponse.json(
      {
        success: false,
        error: { code: "MISSING_IMAGE", message: "กรุณาอัปโหลดหรือเลือกรูปภาพ" },
        message: "กรุณาอัปโหลดหรือเลือกรูปภาพ",
      },
      { status: 400 }
    );
  }

  if (!ALLOWED_TYPES.includes(file.type)) {
    recordRequestValidationFailure("ocr", 400, "unsupported_type");
    return NextResponse.json(
      {
        success: false,
        error: {
          code: "UNSUPPORTED_TYPE",
          message: "รองรับเฉพาะไฟล์รูปภาพ JPG, JPEG, PNG และ WEBP เท่านั้น",
        },
        message: "รองรับเฉพาะไฟล์รูปภาพ JPG, JPEG, PNG และ WEBP เท่านั้น",
      },
      { status: 400 }
    );
  }

  if (file.size > MAX_FILE_BYTES) {
    recordRequestValidationFailure("ocr", 400, "file_too_large");
    return NextResponse.json(
      {
        success: false,
        error: {
          code: "FILE_TOO_LARGE",
          message: "ไฟล์รูปภาพมีขนาดใหญ่เกินไป (สูงสุด 8MB)",
        },
        message: "ไฟล์รูปภาพมีขนาดใหญ่เกินไป (สูงสุด 8MB)",
      },
      { status: 400 }
    );
  }

  try {
    const arrayBuffer = await file.arrayBuffer();
    const imageBuffer = Buffer.from(arrayBuffer);
    const base64Data = imageBuffer.toString("base64");
    const text = await extractTextFromImage(base64Data, file.type, {
      signal: req.signal,
      imageBuffer,
    });

    if (!text || text.trim().length === 0) {
      return NextResponse.json(
        {
          success: false,
          error: {
            code: "NO_TEXT_FOUND",
            message: "ไม่พบข้อความที่อ่านได้ในพื้นที่นี้ ข้อความอาจไม่ชัดเจนหรือไม่มีตัวหนังสือ",
          },
          message: "ไม่พบข้อความที่อ่านได้ในพื้นที่นี้",
        },
        { status: 422 }
      );
    }

    return NextResponse.json({
      success: true,
      text: text.trim(),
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
          message: "คำขอถูกยกเลิกแล้ว",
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
        message: classification.userMessage,
        ...(retryAfterSeconds !== undefined ? { retryAfterSeconds } : {}),
      },
      {
        status: classification.httpStatus,
        ...(Object.keys(headers).length > 0 ? { headers } : {}),
      }
    );
  }
}
