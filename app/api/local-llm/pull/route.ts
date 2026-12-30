import { NextRequest, NextResponse } from "next/server";
import { classifyLocalLlmError, validateLocalEndpointUrl } from "@/lib/local-llm";
import {
  parseOllamaPullLine,
  validateOllamaModelName,
  type OllamaPullSseEvent,
} from "@/lib/ollama-models";

export const runtime = "nodejs";

function encodeSse(ev: OllamaPullSseEvent): Uint8Array {
  return new TextEncoder().encode(`data: ${JSON.stringify(ev)}\n\n`);
}

export async function POST(req: NextRequest) {
  let body: unknown;
  try {
    body = await req.json();
  } catch {
    return NextResponse.json(
      { success: false, error: { code: "INVALID_JSON", message: "คำขอไม่ถูกต้อง" } },
      { status: 400 }
    );
  }

  const record = body && typeof body === "object" ? (body as Record<string, unknown>) : {};
  let canonicalBaseUrl: string;
  try {
    canonicalBaseUrl = validateLocalEndpointUrl(
      typeof record.baseUrl === "string" ? record.baseUrl : "http://127.0.0.1:11434"
    );
  } catch (err) {
    const info = classifyLocalLlmError(err);
    return NextResponse.json(
      { success: false, error: { code: info.code, message: info.userMessage } },
      { status: info.httpStatus }
    );
  }

  let model: string;
  try {
    model = validateOllamaModelName(record.model);
  } catch (err) {
    return NextResponse.json(
      {
        success: false,
        error: {
          code: "INVALID_MODEL",
          message: err instanceof Error ? err.message : "ชื่อโมเดล Ollama ไม่ถูกต้อง",
        },
      },
      { status: 400 }
    );
  }

  const stream = new ReadableStream<Uint8Array>({
    async start(controller) {
      const send = (ev: OllamaPullSseEvent) => {
        if (req.signal.aborted) return;
        try {
          controller.enqueue(encodeSse(ev));
        } catch {
          /* closed */
        }
      };

      try {
        const res = await fetch(`${canonicalBaseUrl}/api/pull`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ name: model, stream: true }),
          signal: req.signal,
          redirect: "error",
        });

        if (!res.ok || !res.body) {
          let errMsg = "ไม่สามารถเริ่มดาวน์โหลดโมเดลจาก Ollama ได้ กรุณาตรวจสอบว่าเปิด Ollama อยู่";
          try {
            const errJson = (await res.json()) as { error?: unknown };
            if (typeof errJson?.error === "string" && errJson.error.trim()) {
              errMsg = errJson.error.trim();
            }
          } catch {
            /* ignore */
          }
          send({ type: "error", message: errMsg });
          return;
        }

        const reader = res.body.getReader();
        const decoder = new TextDecoder("utf-8");
        let buffer = "";
        let sawDone = false;

        const handleLine = (line: string) => {
          const parsed = parseOllamaPullLine(line);
          if (!parsed) return;
          if (parsed.error) {
            send({ type: "error", message: parsed.error });
            return;
          }
          send({
            type: "progress",
            status: parsed.status,
            statusThai: parsed.statusThai,
            completed: parsed.completed,
            total: parsed.total,
            percent: parsed.percent,
          });
          if (parsed.done) {
            sawDone = true;
            send({ type: "done", model });
          }
        };

        try {
          while (true) {
            const { value, done } = await reader.read();
            if (done) break;
            if (value) {
              buffer += decoder.decode(value, { stream: true });
              const lines = buffer.split("\n");
              buffer = lines.pop() ?? "";
              for (const line of lines) {
                handleLine(line);
              }
            }
          }
          buffer += decoder.decode();
          if (buffer.trim()) {
            for (const line of buffer.split("\n")) {
              handleLine(line);
            }
          }
        } finally {
          reader.releaseLock();
        }

        if (!sawDone && !req.signal.aborted) {
          send({ type: "done", model });
        }
      } catch (err) {
        if (req.signal.aborted) return;
        const info = classifyLocalLlmError(err);
        send({
          type: "error",
          message:
            info.code === "LOCAL_AI_OFFLINE"
              ? "ไม่พบเซิร์ฟเวอร์ Ollama ในเครื่อง (กรุณาติดตั้งและเปิดโปรแกรม Ollama ก่อนกดดาวน์โหลด)"
              : info.userMessage,
        });
      } finally {
        try {
          controller.close();
        } catch {
          /* ignore */
        }
      }
    },
  });

  return new Response(stream, {
    status: 200,
    headers: {
      "Content-Type": "text/event-stream; charset=utf-8",
      "Cache-Control": "no-cache, no-transform",
      Connection: "keep-alive",
      "X-Accel-Buffering": "no",
    },
  });
}
