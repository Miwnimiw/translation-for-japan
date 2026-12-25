import fs from "node:fs";
import path from "node:path";
import zlib from "node:zlib";
import { NextResponse } from "next/server";
import { getDownloadablePackBySlug } from "@/lib/dictionary-catalog";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(
  _req: Request,
  context: { params: { id?: string } }
) {
  const entry = getDownloadablePackBySlug(context.params?.id);
  if (!entry) {
    return NextResponse.json(
      { ok: false, error: "ไม่พบชุดพจนานุกรมที่ร้องขอ" },
      { status: 404 }
    );
  }

  const gzPath = path.join(
    process.cwd(),
    "public",
    "dictionaries",
    "packs",
    entry.gzFileName
  );

  if (!fs.existsSync(gzPath)) {
    return NextResponse.json(
      { ok: false, error: "ไม่พบไฟล์ชุดพจนานุกรมในระบบ" },
      { status: 404 }
    );
  }

  try {
    const gzBuffer = fs.readFileSync(gzPath);
    const jsonBuffer = zlib.gunzipSync(gzBuffer);
    return new NextResponse(jsonBuffer, {
      status: 200,
      headers: {
        "Content-Type": "application/json; charset=utf-8",
        "Cache-Control": "public, max-age=3600",
        "X-Kotoba-Pack-Id": entry.packId,
      },
    });
  } catch {
    return NextResponse.json(
      { ok: false, error: "ไม่สามารถแตกไฟล์ชุดพจนานุกรมได้" },
      { status: 500 }
    );
  }
}
