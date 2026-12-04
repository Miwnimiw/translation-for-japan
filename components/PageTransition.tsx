"use client";

import { useEffect, useRef } from "react";
import { usePathname } from "next/navigation";
import { useMotionPreferences } from "@/hooks/useMotionPreferences";

/**
 * Lightweight Next.js App Router page transition wrapper.
 * - Keeps global layout chrome (Sidebar, Wallpaper, Providers, SettingsPopover) mounted persistently.
 * - Never triggers an entrance animation on initial SSR/hydration paint (no boot flash).
 * - Preserves browser back/forward and Electron IPC `router.push()` navigation cleanly.
 * - Completely bypassed when `animationsEnabled` is OFF.
 */
export default function PageTransition({ children }: { children: React.ReactNode }) {
  const pathname = usePathname();
  const { shouldAnimate } = useMotionPreferences();
  const containerRef = useRef<HTMLDivElement | null>(null);
  const prevPathnameRef = useRef<string>(pathname);

  useEffect(() => {
    const prevPath = prevPathnameRef.current;
    if (prevPath === pathname) return;
    prevPathnameRef.current = pathname;

    const el = containerRef.current;
    if (!el) return;

    el.classList.remove("kotoba-page-enter");
    if (!shouldAnimate) return;

    // Force single layout flush so consecutive route transitions replay cleanly.
    void el.offsetWidth;
    el.classList.add("kotoba-page-enter");

    const onEnd = () => {
      el.classList.remove("kotoba-page-enter");
    };
    el.addEventListener("animationend", onEnd, { once: true });

    return () => {
      el.removeEventListener("animationend", onEnd);
      el.classList.remove("kotoba-page-enter");
    };
  }, [pathname, shouldAnimate]);

  return (
    <div ref={containerRef} className="min-h-full">
      {children}
    </div>
  );
}
