"use client";

import { useEffect } from "react";
import { usePathname, useRouter } from "next/navigation";
import {
  getKeybinds,
  isEditableEventTarget,
  isKeybindRecordingActive,
  matchesKeyboardEvent,
  subscribeKeybinds,
  type KeybindMap,
} from "@/lib/keybinds";

const NAV_ROUTES = [
  { id: "navTranslation" as const, path: "/translation" },
  { id: "navOcr" as const, path: "/ocr" },
  { id: "navSaved" as const, path: "/saved" },
  { id: "navFlashcards" as const, path: "/flashcards" },
];

/**
 * Listens for user-customizable in-app navigation shortcuts (`Alt+1..4` by default).
 * Safely ignores events while recording a new keybind, during IME composition,
 * or when typing bare keys inside an input/textarea.
 */
export default function GlobalKeybindHandler() {
  const router = useRouter();
  const pathname = usePathname();

  useEffect(() => {
    let binds: KeybindMap = getKeybinds();
    const unsub = subscribeKeybinds((next) => {
      binds = next;
    });

    const onKeyDown = (e: KeyboardEvent) => {
      if (isKeybindRecordingActive() || e.isComposing) return;
      const hasMod = e.ctrlKey || e.metaKey || e.altKey;
      if (!hasMod && isEditableEventTarget(e.target)) return;

      for (const route of NAV_ROUTES) {
        const acc = binds[route.id];
        if (!acc) continue;
        if (matchesKeyboardEvent(e, acc)) {
          e.preventDefault();
          if (pathname !== route.path) {
            router.push(route.path);
          }
          return;
        }
      }
    };

    window.addEventListener("keydown", onKeyDown);
    return () => {
      unsub();
      window.removeEventListener("keydown", onKeyDown);
    };
  }, [router, pathname]);

  return null;
}
