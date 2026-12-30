"use client";

import { useEffect, useState } from "react";
import { Camera, EyeOff, GripHorizontal, X } from "lucide-react";

export default function PinRegionFramePage() {
  const [regionId, setRegionId] = useState("");
  const [label, setLabel] = useState("กรอบ OCR");
  const [dims, setDims] = useState<{ w: number; h: number }>({ w: 0, h: 0 });

  useEffect(() => {
    document.documentElement.style.background = "transparent";
    document.body.style.background = "transparent";

    const params = new URLSearchParams(window.location.search);
    setRegionId(params.get("id") || "");
    setLabel(params.get("label") || "กรอบ OCR");

    const updateSize = () => {
      setDims({ w: window.innerWidth, h: window.innerHeight });
    };
    updateSize();
    window.addEventListener("resize", updateSize);
    return () => window.removeEventListener("resize", updateSize);
  }, []);

  return (
    <div className="relative h-screen w-screen bg-sky-500/[0.06] border-2 border-dashed border-sky-400 rounded-md overflow-hidden select-none">
      {/* Top draggable control strip */}
      <div
        className="flex items-center justify-between gap-2 px-2 py-0.5 bg-slate-950/80 text-sky-100 text-[11px] border-b border-sky-400/50"
        style={{ WebkitAppRegion: "drag" } as React.CSSProperties}
      >
        <div className="flex items-center gap-1.5 min-w-0">
          <GripHorizontal size={12} className="text-sky-300 shrink-0" />
          <span className="font-medium truncate">{label}</span>
          {dims.w > 0 && (
            <span className="font-mono text-[10px] text-sky-300/80 shrink-0">
              {dims.w}×{dims.h}
            </span>
          )}
        </div>
        <div
          className="flex items-center gap-0.5 shrink-0"
          style={{ WebkitAppRegion: "no-drag" } as React.CSSProperties}
        >
          <button
            type="button"
            onClick={() => void window.electronAPI?.scanScreenOcrNow?.()}
            title="สแกนกรอบนี้ทันที"
            className="p-0.5 rounded hover:bg-sky-400/25 text-sky-200 hover:text-white"
          >
            <Camera size={12} />
          </button>
          <button
            type="button"
            onClick={() => void window.electronAPI?.setScreenOcrFramesVisible?.(false)}
            title="ซ่อนเส้นกรอบ (Auto-OCR ยังทำงานต่อ)"
            className="p-0.5 rounded hover:bg-sky-400/25 text-sky-200 hover:text-white"
          >
            <EyeOff size={12} />
          </button>
          {regionId && (
            <button
              type="button"
              onClick={() => void window.electronAPI?.removeScreenOcrRegion?.(regionId)}
              title="ลบกรอบ OCR นี้"
              className="p-0.5 rounded hover:bg-rose-500/40 text-sky-200 hover:text-white"
            >
              <X size={12} />
            </button>
          )}
        </div>
      </div>

      {/* Subtle corner markers */}
      <span className="pointer-events-none absolute bottom-1 left-1 h-2.5 w-2.5 border-b-2 border-l-2 border-sky-300" />
      <span className="pointer-events-none absolute bottom-1 right-1 h-2.5 w-2.5 border-b-2 border-r-2 border-sky-300" />
    </div>
  );
}
