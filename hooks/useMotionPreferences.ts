"use client";

import { useMotionContext, MotionContextValue } from "@/components/MotionProvider";

export function useMotionPreferences(): MotionContextValue {
  return useMotionContext();
}
