import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import {
  NON_GEMINI_CLOUD_PROVIDERS,
  type NonGeminiCloudProviderId,
} from "@/lib/cloud-ai-settings";
import {
  classifyCloudLlmError,
  listCloudModels,
  resolveCloudApiKeyFromEnv,
  testCloudConnection,
} from "@/lib/cloud-llm";
import { CloudProviderPresetEnum } from "@/lib/schemas";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const CloudTestRequestSchema = z.object({
  action: z.enum(["test", "models"]).default("test"),
  preset: CloudProviderPresetEnum,
  model: z.string().trim().max(200).optional(),
  baseUrl: z.string().trim().max(512).optional(),
});

/**
 * Returns only boolean key-configuration status for each Cloud provider — NEVER any key value.
 */
export async function GET() {
  const providers = {} as Record<
    NonGeminiCloudProviderId,
    { configured: boolean; source: "saved" | "environment" | "none" }
  >;

  for (const id of NON_GEMINI_CLOUD_PROVIDERS) {
    const resolved = resolveCloudApiKeyFromEnv(id);
    providers[id] = {
      configured: Boolean(resolved.key),
      source: resolved.source,
    };
  }

  return NextResponse.json({
    success: true,
    providers,
  });
}

/**
 * Tests connectivity or lists available models for a configured non-Gemini Cloud AI provider.
 * Uses only server-side DPAPI/environment API keys — never accepts secrets in request bodies.
 */
export async function POST(req: NextRequest) {
  let body: unknown;
  try {
    body = await req.json();
  } catch {
    return NextResponse.json(
      {
        success: false,
        connected: false,
        error: { code: "INVALID_JSON", message: "คำขอไม่ถูกต้อง (Invalid JSON Body)" },
      },
      { status: 400 }
    );
  }

  const parsed = CloudTestRequestSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json(
      {
        success: false,
        connected: false,
        error: {
          code: "VALIDATION_ERROR",
          message: parsed.error.issues[0]?.message || "ข้อมูลการตั้งค่า Cloud AI ไม่ถูกต้อง",
        },
      },
      { status: 400 }
    );
  }

  const { action, preset, model, baseUrl } = parsed.data;

  try {
    if (action === "models") {
      const models = await listCloudModels({ preset, baseUrl }, { signal: req.signal });
      return NextResponse.json({
        success: true,
        connected: true,
        provider: preset,
        models,
        message: `โหลดรายชื่อโมเดลสำเร็จ (${models.length} โมเดล)`,
      });
    }

    const result = await testCloudConnection(
      { preset, model: model ?? "", baseUrl },
      { signal: req.signal }
    );
    return NextResponse.json({
      success: true,
      ...result,
    });
  } catch (err) {
    const failure = classifyCloudLlmError(err);
    const aborted = req.signal.aborted;
    return NextResponse.json(
      {
        success: false,
        connected: false,
        error: {
          code: aborted ? "CLOUD_AI_ABORTED" : failure.code,
          message: aborted ? "คำขอถูกยกเลิกแล้ว" : failure.userMessage,
        },
      },
      { status: aborted ? 499 : failure.httpStatus }
    );
  }
}
