import { NextRequest, NextResponse } from "next/server";
import { TranslationRequestSchema } from "@/lib/schemas";
import { buildIpRateLimitHeaders, checkIpRateLimit } from "@/lib/ip-rate-limiter";
import {
  classifyGeminiError,
  getClient,
  getGeminiModel,
  isUnsupportedThinkingConfigError,
  modelsWithoutThinkingConfig,
  resolveOcrThinkingConfig,
} from "@/lib/gemini";
import { classifyLocalLlmError, LocalLlmError, validateLocalEndpointUrl } from "@/lib/local-llm";
import {
  ANTHROPIC_API_VERSION,
  classifyCloudLlmError,
  CloudLlmError,
  resolveCloudApiKeyFromEnv,
  resolveCloudBaseUrl,
} from "@/lib/cloud-llm";
import {
  buildStreamTranslatePrompt,
  createSseEventParser,
  createThinkTagFilter,
  detectStreamSourceLanguage,
  type StreamTranslateSseEvent,
} from "@/lib/screen-translator-stream";

export const runtime = "nodejs";

function encodeSseEvent(event: StreamTranslateSseEvent): Uint8Array {
  return new TextEncoder().encode(`data: ${JSON.stringify(event)}\n\n`);
}

async function pipeOpenAiCompatibleStream(params: {
  url: string;
  headers: Record<string, string>;
  body: Record<string, unknown>;
  signal: AbortSignal;
  isAnthropic?: boolean;
  onDelta: (text: string) => void;
}): Promise<string> {
  const res = await fetch(params.url, {
    method: "POST",
    headers: params.headers,
    body: JSON.stringify(params.body),
    signal: params.signal,
    redirect: "error",
  });

  if (!res.ok || !res.body) {
    const err = new Error(`Upstream HTTP ${res.status}`) as Error & { status?: number };
    err.status = res.status;
    throw err;
  }

  const reader = res.body.getReader();
  const decoder = new TextDecoder("utf-8");
  const thinkFilter = createThinkTagFilter();
  let accumulated = "";

  const parser = createSseEventParser((rawData) => {
    if (rawData === "[DONE]") return;
    try {
      const json = JSON.parse(rawData) as Record<string, unknown>;
      let rawDelta = "";
      if (params.isAnthropic) {
        if (
          json.type === "content_block_delta" &&
          json.delta &&
          typeof json.delta === "object" &&
          (json.delta as { type?: unknown }).type === "text_delta" &&
          typeof (json.delta as { text?: unknown }).text === "string"
        ) {
          rawDelta = (json.delta as { text: string }).text;
        }
      } else {
        const choices = Array.isArray(json.choices) ? json.choices : [];
        const first = choices[0] as { delta?: { content?: unknown } } | undefined;
        if (typeof first?.delta?.content === "string") {
          rawDelta = first.delta.content;
        }
      }
      if (rawDelta) {
        const clean = thinkFilter.push(rawDelta);
        if (clean) {
          accumulated += clean;
          params.onDelta(clean);
        }
      }
    } catch {
      /* ignore malformed SSE frames */
    }
  });

  try {
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      if (value) {
        parser.push(decoder.decode(value, { stream: true }));
      }
    }
    parser.push(decoder.decode());
    parser.flush();
    const tail = thinkFilter.flush();
    if (tail) {
      accumulated += tail;
      params.onDelta(tail);
    }
  } finally {
    reader.releaseLock();
  }

  return accumulated.trim();
}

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
      { status: 429, headers: buildIpRateLimitHeaders(ipRateLimit) }
    );
  }

  let body: unknown;
  try {
    body = await req.json();
  } catch {
    return NextResponse.json(
      { success: false, error: { code: "INVALID_JSON", message: "คำขอไม่ถูกต้อง" } },
      { status: 400 }
    );
  }

  const parsed = TranslationRequestSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json(
      {
        success: false,
        error: {
          code: "VALIDATION_ERROR",
          message: parsed.error.issues[0]?.message || "ข้อมูลคำขอไม่ถูกต้อง",
        },
      },
      { status: 400 }
    );
  }

  const { text, sourceLanguage, context, provider, localConfig, cloudConfig } = parsed.data;
  const resolvedLang = detectStreamSourceLanguage(text, sourceLanguage);
  const { systemInstruction, userPrompt } = buildStreamTranslatePrompt({
    text,
    sourceLanguage,
    context,
  });

  const stream = new ReadableStream<Uint8Array>({
    async start(controller) {
      const send = (ev: StreamTranslateSseEvent) => {
        if (req.signal.aborted) return;
        try {
          controller.enqueue(encodeSseEvent(ev));
        } catch {
          /* stream already closed */
        }
      };

      try {
        if (provider === "local") {
          if (!localConfig) {
            throw new LocalLlmError("LOCAL_AI_INVALID_URL");
          }
          const baseUrl = validateLocalEndpointUrl(localConfig.baseUrl);
          let accumulated = "";
          try {
            accumulated = await pipeOpenAiCompatibleStream({
              url: `${baseUrl}/v1/chat/completions`,
              headers: { "Content-Type": "application/json" },
              body: {
                model: localConfig.model,
                stream: true,
                temperature: 0.2,
                max_tokens: 256,
                messages: [
                  { role: "system", content: systemInstruction },
                  { role: "user", content: userPrompt },
                ],
              },
              signal: req.signal,
              onDelta: (chunk) => send({ type: "delta", text: chunk }),
            });
          } catch (err) {
            const status = (err as { status?: number })?.status;
            if (status === 404) throw new LocalLlmError("LOCAL_AI_MODEL_NOT_FOUND", err);
            throw err;
          }

          if (!accumulated) {
            throw new LocalLlmError("LOCAL_AI_INVALID_JSON");
          }
          send({
            type: "done",
            translatedText: accumulated,
            sourceLanguage: resolvedLang,
            provider: "local",
            modelUsed: localConfig.model,
          });
          return;
        }

        if (provider === "cloud") {
          if (!cloudConfig) {
            throw new CloudLlmError("CLOUD_AI_INVALID_URL");
          }
          const baseUrl = resolveCloudBaseUrl(cloudConfig.preset, cloudConfig.baseUrl);
          const apiKey = resolveCloudApiKeyFromEnv(cloudConfig.preset).key;
          if (!apiKey) {
            throw new CloudLlmError("CLOUD_AI_MISSING_KEY");
          }

          const isAnthropic = cloudConfig.preset === "anthropic";
          const endpoint = isAnthropic ? `${baseUrl}/messages` : `${baseUrl}/chat/completions`;
          const headers: Record<string, string> = isAnthropic
            ? {
                "Content-Type": "application/json",
                "x-api-key": apiKey,
                "anthropic-version": ANTHROPIC_API_VERSION,
              }
            : {
                "Content-Type": "application/json",
                Authorization: `Bearer ${apiKey}`,
              };
          const payload: Record<string, unknown> = isAnthropic
            ? {
                model: cloudConfig.model,
                max_tokens: 512,
                temperature: 0.2,
                stream: true,
                system: systemInstruction,
                messages: [{ role: "user", content: userPrompt }],
              }
            : {
                model: cloudConfig.model,
                temperature: 0.2,
                stream: true,
                messages: [
                  { role: "system", content: systemInstruction },
                  { role: "user", content: userPrompt },
                ],
              };

          let accumulated = "";
          try {
            accumulated = await pipeOpenAiCompatibleStream({
              url: endpoint,
              headers,
              body: payload,
              signal: req.signal,
              isAnthropic,
              onDelta: (chunk) => send({ type: "delta", text: chunk }),
            });
          } catch (err) {
            const status = (err as { status?: number })?.status;
            if (status === 401 || status === 403) throw new CloudLlmError("CLOUD_AI_INVALID_KEY", err);
            if (status === 429) throw new CloudLlmError("CLOUD_AI_QUOTA_EXCEEDED", err);
            if (status === 404) throw new CloudLlmError("CLOUD_AI_MODEL_NOT_FOUND", err);
            throw new CloudLlmError("CLOUD_AI_UPSTREAM_ERROR", err);
          }

          if (!accumulated) {
            throw new CloudLlmError("CLOUD_AI_INVALID_JSON");
          }
          send({
            type: "done",
            translatedText: accumulated,
            sourceLanguage: resolvedLang,
            provider: "cloud",
            modelUsed: cloudConfig.model,
            cloudPreset: cloudConfig.preset,
          });
          return;
        }

        // Default: Gemini AI Streaming via `@google/genai` generateContentStream
        const ai = getClient();
        const model = getGeminiModel().model;
        const runGeminiStream = async (useThinkingConfig: boolean): Promise<string> => {
          const thinkingConfig = useThinkingConfig ? resolveOcrThinkingConfig(model) : undefined;
          const responseStream = await ai.models.generateContentStream({
            model,
            contents: userPrompt,
            config: {
              systemInstruction,
              temperature: 0.2,
              ...(thinkingConfig ? { thinkingConfig } : {}),
            },
          });

          let accumulated = "";
          for await (const chunk of responseStream) {
            if (req.signal.aborted) break;
            const part = typeof chunk.text === "string" ? chunk.text : "";
            if (part) {
              accumulated += part;
              send({ type: "delta", text: part });
            }
          }
          return accumulated.trim();
        };

        let accumulated = "";
        try {
          accumulated = await runGeminiStream(true);
        } catch (err) {
          if (!req.signal.aborted && isUnsupportedThinkingConfigError(err)) {
            modelsWithoutThinkingConfig.add(model.toLowerCase());
            accumulated = await runGeminiStream(false);
          } else {
            throw err;
          }
        }

        if (!req.signal.aborted) {
          if (!accumulated) {
            send({
              type: "error",
              code: "EMPTY_STREAM",
              message: "โมเดลไม่ส่งคำแปลกลับมา กรุณาลองใหม่อีกครั้ง",
            });
          } else {
            send({
              type: "done",
              translatedText: accumulated,
              sourceLanguage: resolvedLang,
              provider: "gemini",
              modelUsed: model,
            });
          }
        }
      } catch (err) {
        if (req.signal.aborted) return;
        if (provider === "local") {
          const info = classifyLocalLlmError(err);
          send({ type: "error", code: info.code, message: info.userMessage });
        } else if (provider === "cloud") {
          const info = classifyCloudLlmError(err);
          send({ type: "error", code: info.code, message: info.userMessage });
        } else {
          const info = classifyGeminiError(err);
          send({ type: "error", code: info.code, message: info.userMessage });
        }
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
