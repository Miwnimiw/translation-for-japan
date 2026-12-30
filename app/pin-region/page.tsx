"use client";

import { useEffect, useState } from "react";
import { Camera, EyeOff, X } from "lucide-react";

export default function PinRegionFramePage() {
  const [regionId, setRegionId] = useState("");
  const [label, setLabel] = useState("กรอบ OCR");

  useEffect(() => {
    document.documentElement.style.background = "transparent";
    document.body.style.background = "transparent";

    const params = new URLSearchParams(window.location.search);
    setRegionId(params.get("id") || "");
    setLabel(params.get("label") || "กรอบ OCR");
  }, []);

  return (
    <div
      title={`${label} — ลากพื้นที่ด้านในเพื่อย้าย · ลากขอบเพื่อปรับขนาด`}
      className="group relative h-screen w-screen bg-transparent hover:bg-sky-400/[0.04] border border-slate-900/75 hover:border-sky-400 select-none overflow-hidden transition-colors cursor-move"
      style={{
        boxShadow: "inset 0 0 0 1px rgba(255, 255, 255, 0.45)",
        WebkitAppRegion: "drag",
      } as React.CSSProperties}
    >
      {/* Hover-only micro controls (zero clutter when reading/playing) */}
      <div
        className="absolute top-0.5 right-0.5 flex items-center gap-0.5 rounded bg-slate-950/75 border border-white/15 px-0.5 py-0.5 opacity-0 group-hover:opacity-100 transition-opacity"
        style={{ WebkitAppRegion: "no-drag" } as React.CSSProperties}
      >
        <button
          type="button"
          onClick={() => void window.electronAPI?.scanScreenOcrNow?.()}
          title="สแกนกรอบนี้ทันที"
          className="p-0.5 rounded hover:bg-sky-400/25 text-sky-200 hover:text-white"
        >
          <Camera size={11} />
        </button>
        <button
          type="button"
          onClick={() => void window.electronAPI?.setScreenOcrFramesVisible?.(false)}
          title="ซ่อนเส้นกรอบ (Auto-OCR ยังทำงานต่อ)"
          className="p-0.5 rounded hover:bg-sky-400/25 text-sky-200 hover:text-white"
        >
          <EyeOff size={11} />
        </button>
        {regionId && (
          <button
            type="button"
            onClick={() => void window.electronAPI?.removeScreenOcrRegion?.(regionId)}
            title="ลบกรอบ OCR นี้"
            className="p-0.5 rounded hover:bg-rose-500/40 text-sky-200 hover:text-white"
          >
            <X size={11} />
          </button>
        )}
      </div>
    </div>
  );
}
