"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { usePathname } from "next/navigation";
import { Settings, X } from "lucide-react";
import SettingsPanel from "./SettingsPanel";

const EXIT_DURATION_MS = 200;

export default function SettingsPopover() {
  const pathname = usePathname();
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
    // Double rAF guarantees initial opacity-0 / scale-95 frame paints before transitioning in.
    rafRef.current = requestAnimationFrame(() => {
      rafRef.current = null;
      rafInnerRef.current = requestAnimationFrame(() => {
        rafInnerRef.current = null;
        setIsVisible(true);
      });
    });
  }, [clearScheduledAnimations]);

  const close = useCallback(() => {
    clearScheduledAnimations();
    setIsOpen(false);
    setIsVisible(false);
    exitTimerRef.current = setTimeout(() => {
      exitTimerRef.current = null;
      setIsMounted(false);
    }, EXIT_DURATION_MS);
  }, [clearScheduledAnimations]);

  const toggle = useCallback(() => {
    if (isOpen) close();
    else open();
  }, [isOpen, open, close]);

  // Clean up any pending animation timers on unmount.
  useEffect(() => {
    return () => clearScheduledAnimations();
  }, [clearScheduledAnimations]);

  // Escape key handling while open.
  useEffect(() => {
    if (!isOpen) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        close();
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [isOpen, close]);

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
        className={`kotoba-trigger-surface focus-ring fixed top-3.5 right-4 sm:top-4 sm:right-5 inline-flex items-center justify-center w-9 h-9 rounded-lg border shadow-sm backdrop-blur-sm transition-all duration-150 ${
          isOpen
            ? "z-[60] bg-ai-50 dark:bg-ai-700/20 border-ai-300 dark:border-ai-500 text-ai-700 dark:text-ai-100"
            : "z-40 bg-paper/90 dark:bg-paper-dark/90 border-line dark:border-line-dark text-ink-soft dark:text-ink-dark/70 hover:text-ink dark:hover:text-ink-dark hover:border-ai-300 dark:hover:border-ai-500"
        }`}
      >
        <Settings
          size={18}
          strokeWidth={1.85}
          className={`transition-transform duration-200 ${isOpen ? "rotate-45" : "rotate-0"}`}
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
            className={`kotoba-popover-backdrop fixed inset-0 bg-ink/35 dark:bg-black/55 backdrop-blur-[1px] transition-opacity duration-200 ease-out ${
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
            className={`kotoba-popover-surface fixed top-14 right-3 sm:top-16 sm:right-5 z-[55] w-[calc(100vw-1.5rem)] sm:w-[32rem] max-w-[34rem] max-h-[calc(100vh-4.5rem)] sm:max-h-[calc(100vh-5rem)] flex flex-col bg-paper dark:bg-paper-dark border border-line dark:border-line-dark rounded-lg shadow-2xl overflow-hidden origin-top-right transition-all duration-200 ease-out ${
              isVisible
                ? "opacity-100 scale-100 translate-y-0"
                : "opacity-0 scale-95 -translate-y-2 pointer-events-none"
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
                className="focus-ring p-1 -mr-1 text-ink-soft hover:text-ink dark:text-ink-dark/60 dark:hover:text-ink-dark rounded transition-colors"
              >
                <X size={18} />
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
