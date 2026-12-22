import fs from "node:fs/promises";
import path from "node:path";
import { NextResponse } from "next/server";
import { resolveSettingsGifFileName } from "@/lib/settings-categories";

export const runtime = "nodejs";

export async function GET(
  _req: Request,
  context: { params: { key: string } }
) {
  const fileName = resolveSettingsGifFileName(context.params.key);
  if (!fileName) {
    return NextResponse.json({ error: "Not found" }, { status: 404 });
  }

  const gifPath = path.join(process.cwd(), "gif-refs", fileName);
  try {
    const data = await fs.readFile(gifPath);
    return new NextResponse(new Uint8Array(data), {
      status: 200,
      headers: {
        "Content-Type": "image/gif",
        "Cache-Control": "public, max-age=31536000, immutable",
      },
    });
  } catch {
    return NextResponse.json({ error: "Asset unavailable" }, { status: 404 });
  }
}
