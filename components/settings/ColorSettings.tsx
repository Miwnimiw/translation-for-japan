"use client";

import { Sun, Moon, Laptop } from "lucide-react";
import { ThemeMode } from "@/lib/types";
import { usePersonalization } from "@/hooks/usePersonalization";
import { ACCENT_PRESETS, DEFAULT_ACCENT_COLOR } from "@/lib/personalization";
import ColorPicker from "./ColorPicker";

export default function ColorSettings() {
  const { personalization, themeMode, resolvedTheme, setThemeMode, updatePersonalization } =
    usePersonalization();

  const themeOptions: ReadonlyArray<{ id: ThemeMode; label: string; icon: typeof Sun }> = [
    { id: "light", label: "Light", icon: Sun },
    { id: "dark", label: "Dark", icon: Moon },
    { id: "system", label: "System", icon: Laptop },
  ];

  return (
    <div className="space-y-4">
      {/* Color Theme (Light / Dark / System) */}
      <div>
        <div className="flex items-center justify-between mb-2">
          <p className="text-xs font-medium text-ink dark:text-ink-dark">Choose your mode</p>
          {themeMode === "system" && (
            <span className="text-[11px] text-ink-soft dark:text-ink-dark/50">
              System: {resolvedTheme === "dark" ? "Dark" : "Light"}
            </span>
          )}
        </div>
        <div className="grid grid-cols-3 gap-1.5">
          {themeOptions.map(({ id, label, icon: Icon }) => {
            const active = themeMode === id;
            const iconMotionClass =
              id === "light"
                ? "kotoba-icon-sun"
                : id === "dark"
                  ? "kotoba-icon-moon"
                  : "kotoba-icon-lift";
            return (
              <button
                key={id}
                type="button"
                onClick={() => setThemeMode(id)}
                className={`kotoba-btn focus-ring inline-flex items-center justify-center gap-1.5 text-xs font-medium rounded-md px-3 py-2 border ${
                  active
                    ? "bg-ai-600 border-ai-600 text-white"
                    : "border-line dark:border-line-dark text-ink-soft dark:text-ink-dark/60 hover:border-ai-300"
                }`}
              >
                <Icon size={13} className={iconMotionClass} />
                {label}
              </button>
            );
          })}
        </div>
      </div>

      {/* Transparency Effects */}
      <div className="rounded-lg border border-line dark:border-line-dark p-3 flex items-center justify-between gap-3">
        <div>
          <p className="text-xs font-medium text-ink dark:text-ink-dark">Transparency effects</p>
          <p className="text-[11px] text-ink-soft dark:text-ink-dark/50 mt-0.5">
            เปิดพื้นผิวโปร่งแสงพร้อมเบลอฉากหลังอย่างนุ่มนวลสำหรับ Sidebar และหน้าต่างลอย
          </p>
        </div>
        <button
          type="button"
          role="switch"
          aria-checked={personalization.transparencyEnabled}
          aria-label="Toggle transparency effects"
          onClick={() =>
            updatePersonalization({
              transparencyEnabled: !personalization.transparencyEnabled,
            })
          }
          className={`kotoba-switch focus-ring relative inline-flex h-5 w-9 shrink-0 items-center rounded-full border ${
            personalization.transparencyEnabled
              ? "bg-ai-600 border-ai-600"
              : "bg-slate-300 border-slate-400/80 dark:bg-slate-600/80 dark:border-slate-500"
          }`}
        >
          <span
            className={`kotoba-switch-thumb inline-block h-3.5 w-3.5 rounded-full bg-white shadow-sm ring-1 ring-black/10 ${
              personalization.transparencyEnabled ? "translate-x-[17px]" : "translate-x-[2px]"
            }`}
          />
        </button>
      </div>

      {/* Accent Color + Custom Color Picker */}
      <div>
        <p className="text-xs font-medium text-ink dark:text-ink-dark mb-2">Accent color</p>
        <ColorPicker
          label="Accent color"
          value={personalization.accentColor}
          defaultValue={DEFAULT_ACCENT_COLOR}
          presets={ACCENT_PRESETS}
          onChange={(hex) => updatePersonalization({ accentColor: hex })}
          onReset={() => updatePersonalization({ accentColor: DEFAULT_ACCENT_COLOR })}
        />
      </div>
    </div>
  );
}
