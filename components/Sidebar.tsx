"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import {
  Home,
  Languages,
  ScanText,
  BookMarked,
  Layers,
  MonitorPlay,
} from "lucide-react";
import KotobaBrand from "@/components/KotobaBrand";

const NAV_ITEMS = [
  { href: "/", label: "Home", icon: Home, iconClass: "kotoba-icon-home" },
  { href: "/translation", label: "Translation", icon: Languages, iconClass: "kotoba-icon-translate" },
  { href: "/ocr", label: "Text Extractor", icon: ScanText, iconClass: "kotoba-icon-scan" },
  { href: "/saved", label: "Saved Text", icon: BookMarked, iconClass: "kotoba-icon-bookmark" },
  { href: "/flashcards", label: "Flashcards", icon: Layers, iconClass: "kotoba-icon-layers" },
  {
    href: "/screen-translator",
    label: "ScreenTranslator",
    icon: MonitorPlay,
    iconClass: "kotoba-icon-scan",
  },
] as const;

export default function Sidebar() {
  const pathname = usePathname();

  return (
    <>
      {/* Desktop rail */}
      <aside className="kotoba-sidebar-surface hidden md:flex md:fixed md:inset-y-0 md:left-0 md:w-64 md:flex-col border-r border-line dark:border-line-dark bg-paper dark:bg-paper-dark">
        <div className="px-6 pt-7 pb-6">
          <KotobaBrand />
        </div>
        <nav className="flex-1 px-3 space-y-0.5">
          {NAV_ITEMS.map(({ href, label, icon: Icon, iconClass }) => {
            const active = pathname === href;
            return (
              <Link
                key={href}
                href={href}
                className={`kotoba-nav-item focus-ring flex items-center gap-3 rounded px-3 py-2.5 text-sm ${
                  active
                    ? "bg-ai-50 text-ai-700 dark:bg-ai-700/20 dark:text-ai-100 font-medium"
                    : "text-ink-soft hover:bg-ink/5 dark:text-ink-dark/70 dark:hover:bg-white/5"
                }`}
              >
                <span
                  aria-hidden="true"
                  className={`kotoba-nav-indicator absolute left-0 top-1/2 -translate-y-1/2 w-[3px] h-4 rounded-full bg-ai-600 dark:bg-ai-300 ${
                    active ? "opacity-100 scale-y-100" : "opacity-0 scale-y-50"
                  }`}
                />
                <Icon
                  size={18}
                  strokeWidth={active ? 2.25 : 1.75}
                  className={`kotoba-nav-icon ${iconClass} shrink-0`}
                />
                {label}
              </Link>
            );
          })}
        </nav>
        <div className="px-6 py-5 text-xs text-ink-soft dark:text-ink-dark/40 border-t border-line dark:border-line-dark">
          Powered by Gemini
        </div>
      </aside>

      {/* Mobile bottom bar */}
      <nav className="kotoba-sidebar-surface md:hidden fixed bottom-0 inset-x-0 z-40 bg-paper dark:bg-paper-dark border-t border-line dark:border-line-dark flex justify-around py-1.5">
        {NAV_ITEMS.map(({ href, label, icon: Icon, iconClass }) => {
          const active = pathname === href;
          return (
            <Link
              key={href}
              href={href}
              className={`kotoba-nav-item focus-ring flex flex-col items-center gap-0.5 px-2 py-1.5 rounded text-[10px] ${
                active ? "text-ai-600 dark:text-ai-300 font-medium" : "text-ink-soft dark:text-ink-dark/60"
              }`}
            >
              <Icon
                size={18}
                strokeWidth={active ? 2.25 : 1.75}
                className={`kotoba-nav-icon ${iconClass}`}
              />
              {label}
            </Link>
          );
        })}
      </nav>
    </>
  );
}
