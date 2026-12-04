"use client";

import { useEffect, useState } from "react";
import { Check, RotateCcw } from "lucide-react";
import {
  ColorPreset,
  clampChannel,
  getContrastForeground,
  hexToRgb,
  normalizeHex,
  rgbToHex,
} from "@/lib/personalization";

interface ColorPickerProps {
  value: string; // validated #RRGGBB
  defaultValue: string;
  presets: ReadonlyArray<ColorPreset>;
  label: string;
  onChange: (hex: string) => void;
  onReset?: () => void;
}

export default function ColorPicker({
  value,
  defaultValue,
  presets,
  label,
  onChange,
  onReset,
}: ColorPickerProps) {
  const safeValue = normalizeHex(value) ?? defaultValue;
  const [hexDraft, setHexDraft] = useState(safeValue);
  const [hexError, setHexError] = useState<string | null>(null);

  useEffect(() => {
    setHexDraft(safeValue);
    setHexError(null);
  }, [safeValue]);

  const rgb = hexToRgb(safeValue);
  const previewFg = getContrastForeground(safeValue);

  function handleHexInputChange(raw: string) {
    setHexDraft(raw);
    const trimmed = raw.trim();
    if (!trimmed) {
      setHexError("กรุณากรอกรหัสสีรูปแบบ #RRGGBB");
      return;
    }
    const clean = trimmed.startsWith("#") ? trimmed.slice(1) : trimmed;
    if (/^[0-9a-fA-F]{6}$/.test(clean)) {
      const normalized = `#${clean.toUpperCase()}`;
      setHexError(null);
      onChange(normalized);
    } else if (/^[0-9a-fA-F]{0,6}$/.test(clean)) {
      setHexError("กรุณากรอกให้ครบ 6 หลัก เช่น #0078D4");
    } else {
      setHexError("รหัสสีไม่ถูกต้อง (ใช้ได้เฉพาะ 0–9 และ A–F ในรูปแบบ #RRGGBB)");
    }
  }

  function handleHexBlur() {
    const normalized = normalizeHex(hexDraft);
    if (normalized) {
      setHexDraft(normalized);
      setHexError(null);
      if (normalized !== safeValue) onChange(normalized);
    } else {
      setHexDraft(safeValue);
      setHexError(null);
    }
  }

  function handleRgbChannel(channel: "r" | "g" | "b", raw: string) {
    const parsed = raw === "" ? 0 : Number(raw);
    if (!Number.isFinite(parsed)) return;
    const clamped = clampChannel(parsed);
    const next = { ...rgb, [channel]: clamped };
    const nextHex = rgbToHex(next.r, next.g, next.b);
    setHexDraft(nextHex);
    setHexError(null);
    onChange(nextHex);
  }

  function handleReset() {
    setHexDraft(defaultValue);
    setHexError(null);
    if (onReset) onReset();
    else onChange(defaultValue);
  }

  return (
    <div className="space-y-3">
      {/* Preset Swatch Palette */}
      <div className="flex flex-wrap gap-2" role="radiogroup" aria-label={label}>
        {presets.map((preset) => {
          const presetHex = normalizeHex(preset.hex) ?? preset.hex;
          const active = safeValue === presetHex;
          const checkColor = getContrastForeground(presetHex);
          return (
            <button
              key={`${preset.name}-${presetHex}`}
              type="button"
              role="radio"
              aria-checked={active}
              title={`${preset.name} (${presetHex})`}
              aria-label={`${preset.name} ${presetHex}`}
              onClick={() => {
                setHexDraft(presetHex);
                setHexError(null);
                onChange(presetHex);
              }}
              className={`kotoba-btn focus-ring relative w-7 h-7 rounded-md border flex items-center justify-center ${
                active
                  ? "scale-105 ring-2 ring-offset-2 ring-ai-500 dark:ring-offset-paper-dark border-black/20 dark:border-white/30"
                  : "border-black/15 dark:border-white/20 hover:scale-105"
              }`}
              style={{ backgroundColor: presetHex }}
            >
              {active && <Check size={14} strokeWidth={2.5} className="kotoba-icon-success-pop" style={{ color: checkColor }} />}
            </button>
          );
        })}
      </div>

      {/* Custom Color Controls: Native Picker + Live Preview + HEX + RGB */}
      <div className="rounded-lg border border-line dark:border-line-dark p-3 space-y-2.5 bg-ink/[0.02] dark:bg-white/[0.02]">
        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-2.5 min-w-0">
            <label
              className="relative inline-flex items-center justify-center w-9 h-9 rounded-md border border-black/15 dark:border-white/20 overflow-hidden cursor-pointer shrink-0 shadow-sm"
              style={{ backgroundColor: safeValue }}
              title="เลือกสีแบบกำหนดเอง"
            >
              <input
                type="color"
                aria-label={`${label} custom color picker`}
                value={safeValue}
                onChange={(e) => {
                  const normalized = normalizeHex(e.target.value);
                  if (normalized) {
                    setHexDraft(normalized);
                    setHexError(null);
                    onChange(normalized);
                  }
                }}
                className="opacity-0 absolute inset-0 w-full h-full cursor-pointer"
              />
              <span className="text-[9px] font-mono font-semibold pointer-events-none" style={{ color: previewFg }}>
                PICK
              </span>
            </label>
            <div className="min-w-0">
              <div className="flex items-center gap-2">
                <span className="text-xs font-medium text-ink dark:text-ink-dark">Custom Color</span>
                <span
                  className="text-[10px] font-mono px-1.5 py-0.5 rounded border border-black/10 dark:border-white/15"
                  style={{ backgroundColor: safeValue, color: previewFg }}
                >
                  {safeValue}
                </span>
              </div>
              <p className="text-[11px] font-mono text-ink-soft dark:text-ink-dark/50 mt-0.5">
                RGB({rgb.r}, {rgb.g}, {rgb.b})
              </p>
            </div>
          </div>

          <button
            type="button"
            onClick={handleReset}
            disabled={safeValue === defaultValue && !onReset}
            className="kotoba-btn focus-ring inline-flex items-center gap-1 text-[11px] text-ink-soft dark:text-ink-dark/60 hover:text-ink dark:hover:text-ink-dark border border-line dark:border-line-dark rounded px-2 py-1 disabled:opacity-40 shrink-0"
            title={`รีเซ็ตเป็นค่าเริ่มต้น (${defaultValue})`}
          >
            <RotateCcw size={11} className="kotoba-icon-reset" /> Reset
          </button>
        </div>

        {/* HEX + R/G/B Inputs */}
        <div className="grid grid-cols-12 gap-2 items-end">
          <div className="col-span-6">
            <label className="block text-[10px] uppercase tracking-wide text-ink-soft dark:text-ink-dark/50 mb-1">
              HEX
            </label>
            <input
              type="text"
              value={hexDraft}
              onChange={(e) => handleHexInputChange(e.target.value)}
              onBlur={handleHexBlur}
              maxLength={7}
              spellCheck={false}
              autoComplete="off"
              aria-label={`${label} HEX value`}
              placeholder="#RRGGBB"
              className="focus-ring w-full text-xs font-mono bg-transparent border border-line dark:border-line-dark rounded px-2.5 py-1.5 text-ink dark:text-ink-dark"
            />
          </div>
          {(["r", "g", "b"] as const).map((ch) => (
            <div key={ch} className="col-span-2">
              <label className="block text-[10px] uppercase tracking-wide text-ink-soft dark:text-ink-dark/50 mb-1">
                {ch.toUpperCase()}
              </label>
              <input
                type="number"
                min={0}
                max={255}
                value={rgb[ch]}
                onChange={(e) => handleRgbChannel(ch, e.target.value)}
                aria-label={`${label} ${ch.toUpperCase()} channel`}
                className="focus-ring w-full text-xs font-mono bg-transparent border border-line dark:border-line-dark rounded px-1.5 py-1.5 text-ink dark:text-ink-dark text-center"
              />
            </div>
          ))}
        </div>

        {hexError && <p className="text-[11px] text-vermilion">{hexError}</p>}
      </div>
    </div>
  );
}
