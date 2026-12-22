"use client";

import { useEffect, useState } from "react";

const staticFrameCache = new Map<string, string>();
const inflightCaptures = new Map<string, Promise<string | null>>();

function captureFirstGifFrame(src: string): Promise<string | null> {
  const cached = staticFrameCache.get(src);
  if (cached) return Promise.resolve(cached);

  const existing = inflightCaptures.get(src);
  if (existing) return existing;

  if (typeof window === "undefined" || typeof document === "undefined") {
    return Promise.resolve(null);
  }

  const promise = new Promise<string | null>((resolve) => {
    const img = new window.Image();
    img.decoding = "async";
    img.onload = () => {
      try {
        const width = img.naturalWidth || img.width;
        const height = img.naturalHeight || img.height;
        if (width <= 0 || height <= 0) {
          resolve(null);
          return;
        }
        const canvas = document.createElement("canvas");
        canvas.width = width;
        canvas.height = height;
        const ctx = canvas.getContext("2d");
        if (!ctx) {
          resolve(null);
          return;
        }
        ctx.drawImage(img, 0, 0, width, height);
        const dataUrl = canvas.toDataURL("image/png");
        staticFrameCache.set(src, dataUrl);
        resolve(dataUrl);
      } catch {
        resolve(null);
      }
    };
    img.onerror = () => resolve(null);
    img.src = src;
  }).finally(() => {
    inflightCaptures.delete(src);
  });

  inflightCaptures.set(src, promise);
  return promise;
}

interface SettingsCategoryIconProps {
  src: string;
  alt: string;
  animated: boolean;
  ariaHidden?: boolean;
  className?: string;
}

/**
 * Renders a Settings category GIF icon from `gif-refs/`:
 * - `animated === true`: plays the original animated GIF natively.
 * - `animated === false`: freezes cleanly on frame 0 via a cached static PNG snapshot
 *   so disabling "Enable Animations" stops all Settings icon movement immediately.
 */
export default function SettingsCategoryIcon({
  src,
  alt,
  animated,
  ariaHidden,
  className = "w-full h-full object-cover",
}: SettingsCategoryIconProps) {
  const [staticSrc, setStaticSrc] = useState<string | null>(
    () => staticFrameCache.get(src) ?? null
  );

  useEffect(() => {
    if (animated) return;
    const cached = staticFrameCache.get(src) ?? null;
    setStaticSrc(cached);
    if (cached) return;

    let cancelled = false;
    void captureFirstGifFrame(src).then((dataUrl) => {
      if (!cancelled && dataUrl) {
        setStaticSrc(dataUrl);
      }
    });

    return () => {
      cancelled = true;
    };
  }, [src, animated]);

  if (animated) {
    return (
      /* eslint-disable-next-line @next/next/no-img-element */
      <img
        src={src}
        alt={alt}
        aria-hidden={ariaHidden}
        data-animated="true"
        className={className}
      />
    );
  }

  if (!staticSrc) {
    return <span aria-hidden="true" data-animated="false" className={className} />;
  }

  return (
    /* eslint-disable-next-line @next/next/no-img-element */
    <img
      src={staticSrc}
      alt={alt}
      aria-hidden={ariaHidden}
      data-animated="false"
      className={className}
    />
  );
}
