"use client";

import { usePersonalizationContext } from "@/components/PersonalizationProvider";

export function usePersonalization() {
  return usePersonalizationContext();
}
