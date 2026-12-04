"use client";

import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useState,
} from "react";
import {
  DEFAULT_MOTION_PREFERENCES,
  MotionIntensity,
  MotionPreferences,
  MotionSpeed,
  ResolvedMotionState,
  applyMotionStateToDocument,
  loadMotionPreferences,
  resolveMotionState,
  saveMotionPreferences,
  validateMotionPreferences,
} from "@/lib/motion";

export interface MotionContextValue extends ResolvedMotionState {
  hydrated: boolean;
  setAnimationsEnabled: (enabled: boolean) => void;
  setSpeed: (speed: MotionSpeed) => void;
  setIntensity: (intensity: MotionIntensity) => void;
  setReduceMotion: (value: boolean | null) => void;
  resetMotionPreferences: () => void;
}

const MotionContext = createContext<MotionContextValue | null>(null);

function readOsReducedMotion(): boolean {
  if (typeof window === "undefined" || !window.matchMedia) return false;
  return window.matchMedia("(prefers-reduced-motion: reduce)").matches;
}

export function MotionProvider({ children }: { children: React.ReactNode }) {
  const [preferences, setPreferences] = useState<MotionPreferences>(DEFAULT_MOTION_PREFERENCES);
  const [osPrefersReducedMotion, setOsPrefersReducedMotion] = useState(false);
  const [hydrated, setHydrated] = useState(false);

  // Hydrate once on mount from localStorage + OS media query.
  useEffect(() => {
    setPreferences(loadMotionPreferences());
    setOsPrefersReducedMotion(readOsReducedMotion());
    setHydrated(true);

    if (typeof window === "undefined" || !window.matchMedia) return;
    const mq = window.matchMedia("(prefers-reduced-motion: reduce)");
    const handleChange = (e: MediaQueryListEvent) => {
      setOsPrefersReducedMotion(e.matches);
    };
    mq.addEventListener("change", handleChange);
    return () => mq.removeEventListener("change", handleChange);
  }, []);

  const resolved = useMemo(
    () => resolveMotionState(preferences, osPrefersReducedMotion),
    [preferences, osPrefersReducedMotion]
  );

  // Synchronize DOM data attributes & CSS custom properties immediately on change.
  useEffect(() => {
    if (!hydrated) return;
    applyMotionStateToDocument(resolved);
  }, [resolved, hydrated]);

  const updatePreferences = useCallback(
    (patch: Partial<MotionPreferences>) => {
      setPreferences((prev) => {
        const next = validateMotionPreferences({ ...prev, ...patch });
        saveMotionPreferences(next);
        return next;
      });
    },
    []
  );

  const setAnimationsEnabled = useCallback(
    (animationsEnabled: boolean) =>
      updatePreferences({ animationsEnabled, reduceMotion: null }),
    [updatePreferences]
  );

  const setSpeed = useCallback(
    (speed: MotionSpeed) => updatePreferences({ speed }),
    [updatePreferences]
  );

  const setIntensity = useCallback(
    (intensity: MotionIntensity) => updatePreferences({ intensity }),
    [updatePreferences]
  );

  const setReduceMotion = useCallback(
    (reduceMotion: boolean | null) => updatePreferences({ reduceMotion }),
    [updatePreferences]
  );

  const resetMotionPreferences = useCallback(() => {
    const defaults = { ...DEFAULT_MOTION_PREFERENCES };
    saveMotionPreferences(defaults);
    setPreferences(defaults);
  }, []);

  const value = useMemo<MotionContextValue>(
    () => ({
      ...resolved,
      hydrated,
      setAnimationsEnabled,
      setSpeed,
      setIntensity,
      setReduceMotion,
      resetMotionPreferences,
    }),
    [
      resolved,
      hydrated,
      setAnimationsEnabled,
      setSpeed,
      setIntensity,
      setReduceMotion,
      resetMotionPreferences,
    ]
  );

  return <MotionContext.Provider value={value}>{children}</MotionContext.Provider>;
}

export function useMotionContext(): MotionContextValue {
  const ctx = useContext(MotionContext);
  if (!ctx) {
    throw new Error("useMotionPreferences must be used within MotionProvider");
  }
  return ctx;
}
