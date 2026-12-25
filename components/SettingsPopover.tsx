"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { usePathname } from "next/navigation";
import { Settings, X } from "lucide-react";
import SettingsPanel from "./SettingsPanel";
import { useMotionPreferences } from "@/hooks/useMotionPreferences";
import {
  getKeybinds,
  isEditableEventTarget,
  isKeybindRecordingActive,
  matchesKeyboardEvent,
  subscribeKeybinds,
} from "@/lib/keybinds";

export default function SettingsPopover() {
  const pathname = usePathname();
  const { shouldAnimate, shouldUseTransformMotion, durations } = useMotionPreferences();
  const [isOpen, setIsOpen] = useState(false);
  const [isMounted, setIsMounted] = useState(false);
  const [isVisible, setIsVisible] = useState(false);

  const triggerRef = useRef<HTMLButtonElement | null>(null);
  const closeButtonRef = useRef<HTMLButtonElement | null>(null);
  const exitTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const rafRef = useRef<number | null>(null);
  const rafInnerRef = useRef<number | null>(null);
  const prevPathnameRef = useRef(pathname);
  const wasOpenRef = useRef(false);

  const clearScheduledAnimations = useCallback(() => {
    if (exitTimerRef.current !== null) {
      clearTimeout(exitTimerRef.current);
      exitTimerRef.current = null;
    }
    if (rafRef.current !== null) {
      cancelAnimationFrame(rafRef.current);
      rafRef.current = null;
    }
    if (rafInnerRef.current !== null) {
      cancelAnimationFrame(rafInnerRef.current);
      rafInnerRef.current = null;
    }
  }, []);

  const open = useCallback(() => {
    clearScheduledAnimations();
    setIsOpen(true);
    setIsMounted(true);
    if (!shouldAnimate) {
      setIsVisible(true);
      return;
    }
    // Double rAF guarantees initial opacity-0 / scale frame paints before transitioning in.
    rafRef.current = requestAnimationFrame(() => {
      rafRef.current = null;
      rafInnerRef.current = requestAnimationFrame(() => {
        rafInnerRef.current = null;
        setIsVisible(true);
      });
    });
  }, [clearScheduledAnimations, shouldAnimate]);

  const close = useCallback(() => {
    clearScheduledAnimations();
    setIsOpen(false);
    setIsVisible(false);
    if (!shouldAnimate || durations.exitMs <= 0) {
      setIsMounted(false);
      return;
    }
    exitTimerRef.current = setTimeout(() => {
      exitTimerRef.current = null;
      setIsMounted(false);
    }, durations.exitMs);
  }, [clearScheduledAnimations, shouldAnimate, durations.exitMs]);

  const toggle = useCallback(() => {
    if (isOpen) close();
    else open();
  }, [isOpen, open, close]);

  // Clean up any pending animation timers on unmount.
  useEffect(() => {
    return () => clearScheduledAnimations();
  }, [clearScheduledAnimations]);

  // Escape key handling while open (never closes while recording a custom keybind).
  useEffect(() => {
    if (!isOpen) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (isKeybindRecordingActive()) return;
      if (e.key === "Escape") {
        e.preventDefault();
        close();
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [isOpen, close]);

  // Custom keybind toggle for Settings popup (default: Ctrl + ,)
  useEffect(() => {
    if (pathname === "/settings") return;
    let openSettingsAcc = getKeybinds().openSettings;
    const unsub = subscribeKeybinds((next) => {
      openSettingsAcc = next.openSettings;
    });
    const onKeyDown = (e: KeyboardEvent) => {
      if (isKeybindRecordingActive()) return;
      if (!openSettingsAcc) return;
      if (e.isComposing) return;
      // Allow Ctrl/Alt combos even inside inputs, but block bare single keys inside inputs
      const hasMod = e.ctrlKey || e.metaKey || e.altKey;
      if (!hasMod && isEditableEventTarget(e.target)) return;
      if (matchesKeyboardEvent(e, openSettingsAcc)) {
        e.preventDefault();
        toggle();
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => {
      unsub();
      window.removeEventListener("keydown", onKeyDown);
    };
  }, [pathname, toggle]);

  // Prevent background scrolling while popup is mounted.
  useEffect(() => {
    if (!isMounted) return;
    const previousOverflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    return () => {
      document.body.style.overflow = previousOverflow;
    };
  }, [isMounted]);

  // Manage focus cleanly between trigger button and popup close button.
  useEffect(() => {
    if (isVisible) {
      wasOpenRef.current = true;
      closeButtonRef.current?.focus({ preventScroll: true });
    } else if (!isOpen && !isMounted && wasOpenRef.current) {
      wasOpenRef.current = false;
      triggerRef.current?.focus({ preventScroll: true });
    }
  }, [isVisible, isOpen, isMounted]);

  // Automatically close popup on route change (e.g., Electron shortcut navigating to /ocr).
  useEffect(() => {
    if (prevPathnameRef.current !== pathname) {
      prevPathnameRef.current = pathname;
      if (isOpen || isMounted) {
        close();
      }
    }
  }, [pathname, isOpen, isMounted, close]);

  // Hide floating popup trigger if user visits the legacy /settings route directly.
  if (pathname === "/settings") return null;

  return (
    <>
      <button
        ref={triggerRef}
        type="button"
        onClick={toggle}
        aria-label="Settings"
        title="Settings"
        aria-haspopup="dialog"
        aria-expanded={isOpen}
        aria-controls="kotoba-settings-popup"
        data-open={isOpen ? "true" : "false"}
        className={`kotoba-trigger-surface kotoba-btn focus-ring fixed top-3.5 right-4 sm:top-4 sm:right-5 inline-flex items-center justify-center w-9 h-9 rounded-lg border shadow-sm backdrop-blur-sm ${
          isOpen
            ? "z-[60] bg-ai-50 dark:bg-ai-700/20 border-ai-300 dark:border-ai-500 text-ai-700 dark:text-ai-100"
            : "z-40 bg-paper/90 dark:bg-paper-dark/90 border-line dark:border-line-dark text-ink-soft dark:text-ink-dark/70 hover:text-ink dark:hover:text-ink-dark hover:border-ai-300 dark:hover:border-ai-500"
        }`}
      >
        <Settings
          size={18}
          strokeWidth={1.85}
          className="kotoba-icon-settings"
        />
      </button>

      {isMounted && (
        <div
          className="fixed inset-0 z-50"
          role="presentation"
        >
          {/* Backdrop: blocks background interaction and closes on outside click */}
          <div
            aria-hidden="true"
            onClick={close}
            style={{
              transition: shouldAnimate
                ? `opacity ${isVisible ? "var(--motion-duration-enter)" : "var(--motion-duration-exit)"} var(--motion-ease-standard)`
                : "none",
            }}
            className={`kotoba-popover-backdrop fixed inset-0 bg-ink/35 dark:bg-black/55 backdrop-blur-[1px] ${
              isVisible ? "opacity-100" : "opacity-0"
            }`}
          />

          {/* Floating Settings panel anchored below top-right icon */}
          <div
            id="kotoba-settings-popup"
            role="dialog"
            aria-modal="true"
            aria-labelledby="kotoba-settings-popup-title"
            onClick={(e) => e.stopPropagation()}
            style={{
              transition: shouldAnimate
                ? isVisible
                  ? "opacity var(--motion-duration-enter) var(--motion-ease-enter), transform var(--motion-duration-enter) var(--motion-ease-spring)"
                  : "opacity var(--motion-duration-exit) var(--motion-ease-exit), transform var(--motion-duration-exit) var(--motion-ease-exit)"
                : "none",
              transform: isVisible
                ? "translate3d(0, 0, 0) scale(1)"
                : shouldUseTransformMotion
                  ? "translate3d(0, calc(var(--motion-modal-offset) * -0.8), 0) scale(var(--motion-modal-scale))"
                  : "translate3d(0, 0, 0) scale(1)",
            }}
            className={`kotoba-popover-surface fixed top-14 right-3 sm:top-16 sm:right-5 z-[55] w-[calc(100vw-1.5rem)] sm:w-[32rem] max-w-[34rem] max-h-[calc(100vh-4.5rem)] sm:max-h-[calc(100vh-5rem)] flex flex-col bg-paper dark:bg-paper-dark border border-line dark:border-line-dark rounded-lg shadow-2xl overflow-hidden origin-top-right ${
              isVisible ? "opacity-100" : "opacity-0 pointer-events-none"
            }`}
          >
            <div className="flex items-center justify-between px-5 py-3.5 border-b border-line dark:border-line-dark shrink-0">
              <h2
                id="kotoba-settings-popup-title"
                className="font-display text-lg text-ink dark:text-ink-dark"
              >
                Settings
              </h2>
              <button
                ref={closeButtonRef}
                type="button"
                onClick={close}
                aria-label="ปิดการตั้งค่า"
                title="Close (Esc)"
                className="kotoba-btn focus-ring p-1 -mr-1 text-ink-soft hover:text-ink dark:text-ink-dark/60 dark:hover:text-ink-dark rounded"
              >
                <X size={18} className="kotoba-icon-close" />
              </button>
            </div>

            <div className="overflow-y-auto px-5 py-5 flex-1 min-h-0">
              <SettingsPanel mode="popup" />
            </div>
          </div>
        </div>
      )}
    </>
  );
}
