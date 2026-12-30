import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import {
  AnkiConnectError,
  buildAnkiNoteFields,
  invokeAnkiConnect,
} from "@/lib/anki-connect";

export const runtime = "nodejs";

const AnkiFieldMappingSchema = z.object({
  word: z.string().max(120).default("Front"),
  reading: z.string().max(120).default(""),
  meaning: z.string().max(120).default("Back"),
  sentence: z.string().max(120).default("Back"),
  sentenceTranslation: z.string().max(120).default("Back"),
  picture: z.string().max(120).default("Back"),
  audio: z.string().max(120).default("Back"),
});

const AnkiRouteSchema = z.discriminatedUnion("action", [
  z.object({
    action: z.literal("meta"),
    endpointUrl: z.string().trim().max(256).default("http://127.0.0.1:8765"),
    modelName: z.string().trim().max(200).optional(),
  }),
  z.object({
    action: z.literal("addNote"),
    endpointUrl: z.string().trim().max(256).default("http://127.0.0.1:8765"),
    deckName: z.string().trim().min(1, "กรุณาระบุชื่อ Deck").max(200),
    modelName: z.string().trim().min(1, "กรุณาระบุ Note Type").max(200),
    tags: z.array(z.string().trim().min(1).max(60)).max(20).default(["kotoba"]),
    allowDuplicate: z.boolean().default(false),
    fields: AnkiFieldMappingSchema,
    card: z.object({
      word: z.string().trim().min(1, "ไม่มีคำศัพท์").max(300),
      reading: z.string().max(300).nullable().optional(),
      meaning: z.string().trim().min(1, "ไม่มีความหมาย").max(1000),
      sentence: z.string().max(1000).optional(),
      sentenceTranslation: z.string().max(1000).optional(),
      screenshotBase64: z.string().max(4 * 1024 * 1024).nullable().optional(),
      screenshotFilename: z.string().max(120).nullable().optional(),
      audioBase64: z.string().max(4 * 1024 * 1024).nullable().optional(),
      audioFilename: z.string().max(120).nullable().optional(),
    }),
  }),
]);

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

  const parsed = AnkiRouteSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json(
      {
        success: false,
        error: {
          code: "VALIDATION_ERROR",
          message: parsed.error.issues[0]?.message || "ข้อมูลคำขอ AnkiConnect ไม่ถูกต้อง",
        },
      },
      { status: 400 }
    );
  }

  const data = parsed.data;

  try {
    if (data.action === "meta") {
      const version = await invokeAnkiConnect<number>(data.endpointUrl, "version", {}, { signal: req.signal });
      const [deckNames, modelNames] = await Promise.all([
        invokeAnkiConnect<string[]>(data.endpointUrl, "deckNames", {}, { signal: req.signal }),
        invokeAnkiConnect<string[]>(data.endpointUrl, "modelNames", {}, { signal: req.signal }),
      ]);
      const targetModel =
        data.modelName && modelNames.includes(data.modelName)
          ? data.modelName
          : modelNames[0] ?? "";
      const fieldNames = targetModel
        ? await invokeAnkiConnect<string[]>(
            data.endpointUrl,
            "modelFieldNames",
            { modelName: targetModel },
            { signal: req.signal }
          )
        : [];
      return NextResponse.json({
        success: true,
        version,
        deckNames,
        modelNames,
        selectedModel: targetModel,
        fieldNames,
      });
    }

    // Store optional screenshot and audio media in Anki's collection.media first
    let storedPicName: string | null = null;
    let storedAudioName: string | null = null;

    if (data.card.screenshotBase64 && data.fields.picture.trim()) {
      const picName =
        data.card.screenshotFilename?.replace(/[^A-Za-z0-9._-]/g, "") ||
        `kotoba_pic_${Date.now()}.png`;
      await invokeAnkiConnect(
        data.endpointUrl,
        "storeMediaFile",
        { filename: picName, data: data.card.screenshotBase64 },
        { signal: req.signal }
      );
      storedPicName = picName;
    }

    if (data.card.audioBase64 && data.fields.audio.trim()) {
      const audioName =
        data.card.audioFilename?.replace(/[^A-Za-z0-9._-]/g, "") ||
        `kotoba_audio_${Date.now()}.wav`;
      await invokeAnkiConnect(
        data.endpointUrl,
        "storeMediaFile",
        { filename: audioName, data: data.card.audioBase64 },
        { signal: req.signal }
      );
      storedAudioName = audioName;
    }

    const mappedFields = buildAnkiNoteFields(data.card, data.fields, {
      pictureFilename: storedPicName,
      audioFilename: storedAudioName,
    });

    const noteId = await invokeAnkiConnect<number>(
      data.endpointUrl,
      "addNote",
      {
        note: {
          deckName: data.deckName,
          modelName: data.modelName,
          fields: mappedFields,
          options: {
            allowDuplicate: data.allowDuplicate,
            duplicateScope: "deck",
          },
          tags: data.tags,
        },
      },
      { signal: req.signal }
    );

    return NextResponse.json({
      success: true,
      noteId,
      attachedPicture: Boolean(storedPicName),
      attachedAudio: Boolean(storedAudioName),
    });
  } catch (err) {
    if (err instanceof AnkiConnectError) {
      return NextResponse.json(
        { success: false, error: { code: err.code, message: err.message } },
        { status: err.httpStatus }
      );
    }
    return NextResponse.json(
      {
        success: false,
        error: {
          code: "ANKI_ERROR",
          message: err instanceof Error ? err.message : "ส่งการ์ดเข้า Anki ไม่สำเร็จ",
        },
      },
      { status: 502 }
    );
  }
}
