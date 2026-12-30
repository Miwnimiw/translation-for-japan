import { NextRequest, NextResponse } from "next/server";
import { execFile } from "node:child_process";
import * as crypto from "node:crypto";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { z } from "zod";
import {
  listVoicevoxSpeakers,
  synthesizeVoicevoxWav,
  TtsEngineError,
} from "@/lib/tts-engine";

export const runtime = "nodejs";

const TtsRequestSchema = z.discriminatedUnion("action", [
  z.object({
    action: z.literal("speakers"),
    engine: z.enum(["voicevox", "windows-sapi"]),
    voicevoxUrl: z.string().trim().max(256).optional(),
  }),
  z.object({
    action: z.literal("synthesize"),
    engine: z.enum(["voicevox", "windows-sapi"]),
    text: z.string().trim().min(1, "ไม่มีข้อความสำหรับอ่าน").max(600, "ข้อความยาวเกิน 600 ตัวอักษร"),
    lang: z.enum(["Japanese", "English"]).default("Japanese"),
    rate: z.number().min(0.5).max(2.0).default(1.0),
    voicevoxUrl: z.string().trim().max(256).optional(),
    voicevoxSpeakerId: z.number().int().min(0).max(10000).default(1),
    sapiVoiceName: z.string().max(200).optional(),
  }),
]);

function runHiddenPowerShell(script: string, timeoutMs = 10_000): Promise<string> {
  return new Promise((resolve, reject) => {
    const encoded = Buffer.from(script, "utf16le").toString("base64");
    execFile(
      "powershell.exe",
      [
        "-NoProfile",
        "-NonInteractive",
        "-WindowStyle",
        "Hidden",
        "-ExecutionPolicy",
        "Bypass",
        "-EncodedCommand",
        encoded,
      ],
      { timeout: timeoutMs, windowsHide: true, maxBuffer: 4 * 1024 * 1024 },
      (err, stdout) => {
        if (err) {
          reject(err);
          return;
        }
        resolve(stdout.trim());
      }
    );
  });
}

async function listWindowsSapiVoices(): Promise<string[]> {
  if (process.platform !== "win32") return [];
  const ps = `
$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
[Console]::OutputEncoding = [System.Text.Encoding]::UTF8
Add-Type -AssemblyName System.Speech
$synth = New-Object System.Speech.Synthesis.SpeechSynthesizer
$voices = @()
foreach ($v in $synth.GetInstalledVoices()) {
  if ($v.Enabled) { $voices += $v.VoiceInfo.Name }
}
$synth.Dispose()
ConvertTo-Json -InputObject $voices -Compress
`;
  const out = await runHiddenPowerShell(ps, 6_000);
  if (!out) return [];
  const parsed: unknown = JSON.parse(out);
  return Array.isArray(parsed)
    ? parsed.filter((x): x is string => typeof x === "string")
    : [];
}

async function synthesizeWindowsSapiWav(params: {
  text: string;
  lang: "Japanese" | "English";
  rate: number;
  voiceName?: string;
}): Promise<Buffer> {
  if (process.platform !== "win32") {
    throw new TtsEngineError("SAPI_UNSUPPORTED", "Windows SAPI5 รองรับเฉพาะบน Windows เท่านั้น", 400);
  }
  const tmpFile = path.join(os.tmpdir(), `kotoba-sapi-${crypto.randomUUID()}.wav`);
  const textB64 = Buffer.from(params.text, "utf-8").toString("base64");
  const voiceB64 = Buffer.from(params.voiceName ?? "", "utf-8").toString("base64");
  const outB64 = Buffer.from(tmpFile, "utf-8").toString("base64");
  // Map 0.5..2.0 multiplier cleanly into SAPI Rate (-6..+6)
  const sapiRate = Math.max(-6, Math.min(6, Math.round((params.rate - 1.0) * 6)));
  const culturePrefix = params.lang === "English" ? "en" : "ja";

  const ps = `
$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
Add-Type -AssemblyName System.Speech
$utf8 = [System.Text.Encoding]::UTF8
$text = $utf8.GetString([Convert]::FromBase64String('${textB64}'))
$wantVoice = $utf8.GetString([Convert]::FromBase64String('${voiceB64}'))
$outPath = $utf8.GetString([Convert]::FromBase64String('${outB64}'))
$synth = New-Object System.Speech.Synthesis.SpeechSynthesizer
try {
  $synth.Rate = ${sapiRate}
  $selected = $false
  if ($wantVoice) {
    try { $synth.SelectVoice($wantVoice); $selected = $true } catch { }
  }
  if (-not $selected) {
    foreach ($v in $synth.GetInstalledVoices()) {
      if ($v.Enabled -and $v.VoiceInfo.Culture.Name.ToLower().StartsWith('${culturePrefix}')) {
        $synth.SelectVoice($v.VoiceInfo.Name)
        break
      }
    }
  }
  $synth.SetOutputToWaveFile($outPath)
  $synth.Speak($text)
} finally {
  $synth.SetOutputToNull()
  $synth.Dispose()
}
`;
  try {
    await runHiddenPowerShell(ps, 12_000);
    if (!fs.existsSync(tmpFile)) {
      throw new TtsEngineError("SAPI_SYNTH_FAILED", "สร้างไฟล์เสียง Windows SAPI ไม่สำเร็จ", 502);
    }
    return fs.readFileSync(tmpFile);
  } finally {
    try {
      fs.rmSync(tmpFile, { force: true });
    } catch {
      /* ignore */
    }
  }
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

  const parsed = TtsRequestSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json(
      {
        success: false,
        error: {
          code: "VALIDATION_ERROR",
          message: parsed.error.issues[0]?.message || "ข้อมูลคำขอ TTS ไม่ถูกต้อง",
        },
      },
      { status: 400 }
    );
  }

  const data = parsed.data;

  try {
    if (data.action === "speakers") {
      if (data.engine === "voicevox") {
        const speakers = await listVoicevoxSpeakers(
          data.voicevoxUrl || "http://127.0.0.1:50021",
          { signal: req.signal }
        );
        return NextResponse.json({ success: true, engine: "voicevox", speakers });
      }
      const voices = await listWindowsSapiVoices();
      return NextResponse.json({ success: true, engine: "windows-sapi", voices });
    }

    if (data.engine === "voicevox") {
      const wavBytes = await synthesizeVoicevoxWav({
        baseUrl: data.voicevoxUrl || "http://127.0.0.1:50021",
        text: data.text,
        speakerId: data.voicevoxSpeakerId,
        rate: data.rate,
        signal: req.signal,
      });
      return NextResponse.json({
        success: true,
        engine: "voicevox",
        mimeType: "audio/wav",
        audioBase64: Buffer.from(wavBytes).toString("base64"),
      });
    }

    const wavBuffer = await synthesizeWindowsSapiWav({
      text: data.text,
      lang: data.lang,
      rate: data.rate,
      voiceName: data.sapiVoiceName,
    });
    return NextResponse.json({
      success: true,
      engine: "windows-sapi",
      mimeType: "audio/wav",
      audioBase64: wavBuffer.toString("base64"),
    });
  } catch (err) {
    if (err instanceof TtsEngineError) {
      return NextResponse.json(
        { success: false, error: { code: err.code, message: err.message } },
        { status: err.httpStatus }
      );
    }
    return NextResponse.json(
      {
        success: false,
        error: {
          code: "TTS_ERROR",
          message: err instanceof Error ? err.message : "ไม่สามารถสร้างเสียง TTS ได้",
        },
      },
      { status: 502 }
    );
  }
}
