import { NextRequest, NextResponse } from "next/server";
import { classifyLocalLlmError, listLocalModels, validateLocalEndpointUrl } from "@/lib/local-llm";

export const runtime = "nodejs";

export async function POST(req: NextRequest) {
  let body: unknown;
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ ok: false, error: { code: "INVALID_JSON", message: "คำขอไม่ถูกต้อง" } }, { status: 400 });
  }
  if (!body || typeof body !== "object" || typeof (body as { baseUrl?: unknown }).baseUrl !== "string") {
    return NextResponse.json({ ok: false, error: { code: "LOCAL_AI_INVALID_URL", message: "กรุณาระบุ URL ของ Local AI" } }, { status: 400 });
  }
  try {
    const baseUrl = validateLocalEndpointUrl((body as { baseUrl: string }).baseUrl);
    const models = await listLocalModels(baseUrl, { signal: req.signal, timeoutMs: 4000 });
    return NextResponse.json({ ok: true, baseUrl, models });
  } catch (err) {
    const failure = classifyLocalLlmError(err);
    return NextResponse.json({ ok: false, error: { code: failure.code, message: failure.userMessage } }, { status: failure.httpStatus });
  }
}
