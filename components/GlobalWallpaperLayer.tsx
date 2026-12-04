"use client";

import { useEffect, useRef, useState } from "react";
import { usePersonalization } from "@/hooks/usePersonalization";
import { useMotionPreferences } from "@/hooks/useMotionPreferences";
import { getBackgroundCssFit } from "@/lib/personalization";

interface WallpaperSlot {
  id: string;
  url: string;
}

/**
 * Single shared full-viewport background layer mounted once in app/layout.tsx.
 *
 * Layering:
 *   1. Fixed full-viewport wallpaper / solid color (`z-0`, `pointer-events-none`)
 *      - Dual-slot crossfade (preloads & decodes next image before flipping opacity)
 *        preventing flashes or white frames during slideshow transitions.
 *   2. Independent configurable dark overlay above image (`z-0`, `pointer-events-none`)
 *   3. Application UI (`z-10`) sits above this layer; modals & Settings popup (`z-50+`) sit highest.
 */
export default function GlobalWallpaperLayer() {
  const { personalization, activeWallpaper, resolvedTheme } = usePersonalization();
  const { shouldAnimate, shouldCrossfadeWallpaper } = useMotionPreferences();
  const [slotA, setSlotA] = useState<WallpaperSlot | null>(null);
  const [slotB, setSlotB] = useState<WallpaperSlot | null>(null);
  const [activeSlot, setActiveSlot] = useState<"A" | "B">("A");
  const activeSlotRef = useRef<"A" | "B">("A");
  const hasSlotMountedRef = useRef(false);
  const currentShownUrlRef = useRef<string | null>(null);
  const crossfadeRef = useRef(shouldCrossfadeWallpaper);
  crossfadeRef.current = shouldCrossfadeWallpaper;

  useEffect(() => {
    if (!activeWallpaper) {
      currentShownUrlRef.current = null;
      hasSlotMountedRef.current = false;
      setSlotA(null);
      setSlotB(null);
      return;
    }

    if (currentShownUrlRef.current === activeWallpaper.url) {
      return;
    }

    let cancelled = false;
    let rafId: number | null = null;
    const img = new Image();
    img.src = activeWallpaper.url;

    const commitSwap = () => {
      if (cancelled) return;
      currentShownUrlRef.current = activeWallpaper.url;

      // When Animations are OFF or Reduced Motion is ON: immediate swap with zero crossfade.
      if (!crossfadeRef.current || !hasSlotMountedRef.current) {
        hasSlotMountedRef.current = true;
        activeSlotRef.current = "A";
        setSlotA(activeWallpaper);
        setSlotB(null);
        setActiveSlot("A");
        return;
      }

      if (activeSlotRef.current === "A") {
        setSlotB(activeWallpaper);
        rafId = requestAnimationFrame(() => {
          rafId = null;
          if (cancelled) return;
          activeSlotRef.current = "B";
          setActiveSlot("B");
        });
      } else {
        setSlotA(activeWallpaper);
        rafId = requestAnimationFrame(() => {
          rafId = null;
          if (cancelled) return;
          activeSlotRef.current = "A";
          setActiveSlot("A");
        });
      }
    };

    if (typeof img.decode === "function") {
      img.decode().then(commitSwap).catch(commitSwap);
    } else {
      img.onload = commitSwap;
      img.onerror = commitSwap;
    }

    return () => {
      cancelled = true;
      if (rafId !== null) cancelAnimationFrame(rafId);
    };
    // Intentionally track activeWallpaper only so slot swaps occur strictly on image change.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activeWallpaper]);

  const isSolidActive =
    personalization.backgroundMode === "solid" && personalization.solidColor !== null;
  const isImageActive = Boolean(activeWallpaper && (slotA || slotB));

  if (!isSolidActive && !isImageActive) {
    return null;
  }

  const fitStyle = getBackgroundCssFit(personalization.backgroundFit);
  const baseBackdropColor = resolvedTheme === "dark" ? "#15161A" : "#FAFAF9";
  const overlayAlpha =
    isImageActive && personalization.overlayEnabled
      ? Math.max(0, Math.min(0.8, personalization.overlayOpacity / 100))
      : 0;

  const wallpaperTransition = shouldCrossfadeWallpaper
    ? "opacity var(--motion-duration-wallpaper) var(--motion-ease-standard)"
    : "none";
  const colorTransition = shouldAnimate
    ? "background-color var(--motion-duration-base) var(--motion-ease-standard)"
    : "none";

  return (
    <div
      aria-hidden="true"
      className="fixed inset-0 z-0 w-full h-full pointer-events-none select-none overflow-hidden"
      style={{
        backgroundColor: isSolidActive
          ? personalization.solidColor ?? baseBackdropColor
          : baseBackdropColor,
        transition: colorTransition,
      }}
    >
      {isImageActive && slotA && (
        <div
          className={`absolute inset-0 w-full h-full ${
            activeSlot === "A" ? "opacity-100" : "opacity-0"
          }`}
          style={{
            backgroundImage: `url("${slotA.url}")`,
            transition: wallpaperTransition,
            ...fitStyle,
          }}
        />
      )}

      {isImageActive && slotB && (
        <div
          className={`absolute inset-0 w-full h-full ${
            activeSlot === "B" ? "opacity-100" : "opacity-0"
          }`}
          style={{
            backgroundImage: `url("${slotB.url}")`,
            transition: wallpaperTransition,
            ...fitStyle,
          }}
        />
      )}

      {isImageActive && overlayAlpha > 0 && (
        <div
          className="absolute inset-0 w-full h-full"
          style={{
            backgroundColor: `rgba(0, 0, 0, ${overlayAlpha})`,
            transition: colorTransition,
          }}
        />
      )}
    </div>
  );
}
