export const MOTION_STORAGE_KEY = "kotoba.motion.v1";
export const MOTION_SCHEMA_VERSION = 1;

export type MotionSpeed = "fast" | "normal" | "slow";
export type MotionIntensity = "subtle" | "balanced" | "expressive";

export interface MotionPreferences {
  version: number;
  /** Master control for all non-essential animations across Kotoba. */
  animationsEnabled: boolean;
  /** Duration preset controlling all motion timing tokens. */
  speed: MotionSpeed;
  /** Movement & scaling amplitude preset. */
  intensity: MotionIntensity;
  /**
   * Dedicated reduce-motion control:
   * - `null`: automatically follows OS `prefers-reduced-motion: reduce`
   * - `true`: user explicitly enabled reduced motion
   * - `false`: user explicitly disabled reduced motion
   */
  reduceMotion: boolean | null;
}

export const DEFAULT_MOTION_PREFERENCES: MotionPreferences = {
  version: MOTION_SCHEMA_VERSION,
  animationsEnabled: true,
  speed: "normal",
  intensity: "balanced",
  reduceMotion: null,
};

export interface MotionDurationTokens {
  baseMs: number;
  enterMs: number;
  exitMs: number;
  microMs: number;
  flipMs: number;
  wallpaperMs: number;
  progressMs: number;
}

export const MOTION_SPEED_PRESETS: Record<MotionSpeed, MotionDurationTokens> = {
  fast: {
    baseMs: 120,
    enterMs: 120,
    exitMs: 90,
    microMs: 90,
    flipMs: 260,
    wallpaperMs: 360,
    progressMs: 160,
  },
  normal: {
    baseMs: 200,
    enterMs: 200,
    exitMs: 150,
    microMs: 140,
    flipMs: 420,
    wallpaperMs: 600,
    progressMs: 260,
  },
  slow: {
    baseMs: 320,
    enterMs: 320,
    exitMs: 240,
    microMs: 210,
    flipMs: 600,
    wallpaperMs: 840,
    progressMs: 400,
  },
};

export interface MotionIntensityTokens {
  pageOffsetPx: number;
  modalOffsetPx: number;
  modalScale: number;
  cardLiftPx: number;
  pressScale: number;
  cardSlidePx: number;
  iconNudgePx: number;
}

export const MOTION_INTENSITY_PRESETS: Record<MotionIntensity, MotionIntensityTokens> = {
  subtle: {
    pageOffsetPx: 6,
    modalOffsetPx: 8,
    modalScale: 0.98,
    cardLiftPx: -1.5,
    pressScale: 0.988,
    cardSlidePx: 16,
    iconNudgePx: 2.5,
  },
  balanced: {
    pageOffsetPx: 12,
    modalOffsetPx: 14,
    modalScale: 0.955,
    cardLiftPx: -3,
    pressScale: 0.97,
    cardSlidePx: 28,
    iconNudgePx: 4,
  },
  expressive: {
    pageOffsetPx: 18,
    modalOffsetPx: 20,
    modalScale: 0.93,
    cardLiftPx: -4,
    pressScale: 0.95,
    cardSlidePx: 40,
    iconNudgePx: 5.5,
  },
};

/** Windows 11 Fluent Design & subtle Apple-inspired cubic-bezier curves. */
export const MOTION_EASINGS = {
  standard: "cubic-bezier(0.2, 0, 0, 1)",
  enter: "cubic-bezier(0, 0, 0, 1)",
  exit: "cubic-bezier(0.3, 0, 1, 1)",
  spring: "cubic-bezier(0.22, 1, 0.36, 1)",
} as const;

export interface ResolvedMotionState {
  preferences: MotionPreferences;
  osPrefersReducedMotion: boolean;
  effectiveReducedMotion: boolean;
  isFollowingOsReducedMotion: boolean;
  /** True only when master toggle is ON. */
  shouldAnimate: boolean;
  /** True when non-essential directional movement / scale transitions are permitted. */
  shouldUseTransformMotion: boolean;
  /** True when 3D flashcard rotation is permitted (disabled when OFF or reduced motion). */
  shouldUse3DFlip: boolean;
  /** True when dual-slot wallpaper crossfade should animate (disabled when OFF). */
  shouldCrossfadeWallpaper: boolean;
  durations: MotionDurationTokens;
  intensity: MotionIntensityTokens;
  cssVars: Record<string, string>;
}

const VALID_SPEEDS: ReadonlySet<string> = new Set(["fast", "normal", "slow"]);
const VALID_INTENSITIES: ReadonlySet<string> = new Set(["subtle", "balanced", "expressive"]);

export function validateMotionPreferences(raw: unknown): MotionPreferences {
  if (!raw || typeof raw !== "object") {
    return { ...DEFAULT_MOTION_PREFERENCES };
  }
  const obj = raw as Record<string, unknown>;
  const animationsEnabled =
    typeof obj.animationsEnabled === "boolean"
      ? obj.animationsEnabled
      : DEFAULT_MOTION_PREFERENCES.animationsEnabled;
  const speed: MotionSpeed =
    typeof obj.speed === "string" && VALID_SPEEDS.has(obj.speed)
      ? (obj.speed as MotionSpeed)
      : DEFAULT_MOTION_PREFERENCES.speed;
  const intensity: MotionIntensity =
    typeof obj.intensity === "string" && VALID_INTENSITIES.has(obj.intensity)
      ? (obj.intensity as MotionIntensity)
      : DEFAULT_MOTION_PREFERENCES.intensity;
  const reduceMotion: boolean | null =
    typeof obj.reduceMotion === "boolean" ? obj.reduceMotion : null;

  return {
    version: MOTION_SCHEMA_VERSION,
    animationsEnabled,
    speed,
    intensity,
    reduceMotion,
  };
}

export function resolveMotionState(
  rawPreferences: MotionPreferences,
  osPrefersReducedMotion: boolean
): ResolvedMotionState {
  const preferences = validateMotionPreferences(rawPreferences);
  // Single master switch model:
  // When Kotoba's Enable Animations is ON (`animationsEnabled: true`), play animations unless
  // the user explicitly chose Reduce Motion (`reduceMotion: true`). Otherwise Windows custom
  // visual effects (SPI_GETCLIENTAREAANIMATION=False) would silently mute all in-app UI motion.
  const effectiveReducedMotion =
    !preferences.animationsEnabled || preferences.reduceMotion === true;
  const isFollowingOsReducedMotion = preferences.reduceMotion === null;

  const shouldAnimate = preferences.animationsEnabled;
  const shouldUseTransformMotion = shouldAnimate && !effectiveReducedMotion;
  const shouldUse3DFlip = shouldUseTransformMotion;
  const shouldCrossfadeWallpaper = shouldAnimate && !effectiveReducedMotion;

  const speedPreset = MOTION_SPEED_PRESETS[preferences.speed];
  const intensityPreset = MOTION_INTENSITY_PRESETS[preferences.intensity];

  let durations: MotionDurationTokens;
  let intensity: MotionIntensityTokens;

  if (!shouldAnimate) {
    durations = {
      baseMs: 0,
      enterMs: 0,
      exitMs: 0,
      microMs: 0,
      flipMs: 0,
      wallpaperMs: 0,
      progressMs: 0,
    };
    intensity = {
      pageOffsetPx: 0,
      modalOffsetPx: 0,
      modalScale: 1,
      cardLiftPx: 0,
      pressScale: 1,
      cardSlidePx: 0,
      iconNudgePx: 0,
    };
  } else if (effectiveReducedMotion) {
    // Reduced Motion: disable large movement/3D/scale, keep gentle brief opacity feedback.
    const quietMs = Math.min(speedPreset.baseMs, 140);
    durations = {
      baseMs: quietMs,
      enterMs: quietMs,
      exitMs: Math.min(speedPreset.exitMs, 100),
      microMs: Math.min(speedPreset.microMs, 100),
      flipMs: 0,
      wallpaperMs: 0,
      progressMs: Math.min(speedPreset.progressMs, 140),
    };
    intensity = {
      pageOffsetPx: 0,
      modalOffsetPx: 0,
      modalScale: 1,
      cardLiftPx: 0,
      pressScale: 1,
      cardSlidePx: 0,
      iconNudgePx: 0,
    };
  } else {
    durations = { ...speedPreset };
    intensity = { ...intensityPreset };
  }

  const cssVars: Record<string, string> = {
    "--motion-duration-base": `${durations.baseMs}ms`,
    "--motion-duration-enter": `${durations.enterMs}ms`,
    "--motion-duration-exit": `${durations.exitMs}ms`,
    "--motion-duration-micro": `${durations.microMs}ms`,
    "--motion-duration-flip": `${durations.flipMs}ms`,
    "--motion-duration-wallpaper": `${durations.wallpaperMs}ms`,
    "--motion-duration-progress": `${durations.progressMs}ms`,
    "--motion-ease-standard": MOTION_EASINGS.standard,
    "--motion-ease-enter": MOTION_EASINGS.enter,
    "--motion-ease-exit": MOTION_EASINGS.exit,
    "--motion-ease-spring": MOTION_EASINGS.spring,
    "--motion-page-offset": `${intensity.pageOffsetPx}px`,
    "--motion-modal-offset": `${intensity.modalOffsetPx}px`,
    "--motion-modal-scale": String(intensity.modalScale),
    "--motion-card-lift": `${intensity.cardLiftPx}px`,
    "--motion-press-scale": String(intensity.pressScale),
    "--motion-card-slide": `${intensity.cardSlidePx}px`,
    "--motion-icon-nudge": `${intensity.iconNudgePx}px`,
  };

  return {
    preferences,
    osPrefersReducedMotion,
    effectiveReducedMotion,
    isFollowingOsReducedMotion,
    shouldAnimate,
    shouldUseTransformMotion,
    shouldUse3DFlip,
    shouldCrossfadeWallpaper,
    durations,
    intensity,
    cssVars,
  };
}

export function loadMotionPreferences(): MotionPreferences {
  if (typeof window === "undefined") {
    return { ...DEFAULT_MOTION_PREFERENCES };
  }
  try {
    const raw = window.localStorage.getItem(MOTION_STORAGE_KEY);
    if (!raw) return { ...DEFAULT_MOTION_PREFERENCES };
    return validateMotionPreferences(JSON.parse(raw));
  } catch {
    return { ...DEFAULT_MOTION_PREFERENCES };
  }
}

export function saveMotionPreferences(prefs: MotionPreferences): void {
  if (typeof window === "undefined") return;
  try {
    window.localStorage.setItem(
      MOTION_STORAGE_KEY,
      JSON.stringify(validateMotionPreferences(prefs))
    );
  } catch {
    // Ignore storage quota/privacy failures so UI never crashes
  }
}

export function applyMotionStateToDocument(resolved: ResolvedMotionState): void {
  if (typeof document === "undefined") return;
  const root = document.documentElement;
  root.dataset.motion = resolved.shouldAnimate ? "on" : "off";
  root.dataset.motionSpeed = resolved.preferences.speed;
  root.dataset.motionIntensity = resolved.preferences.intensity;
  root.dataset.reducedMotion = resolved.effectiveReducedMotion ? "on" : "off";

  for (const [key, value] of Object.entries(resolved.cssVars)) {
    root.style.setProperty(key, value);
  }
}
