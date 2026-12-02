"use client";

import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { ThemeMode } from "@/lib/types";
import { getSettings, saveSettings } from "@/lib/storage";
import {
  DEFAULT_PERSONALIZATION_SETTINGS,
  MAX_SLIDESHOW_IMAGES,
  PersonalizationSettings,
  StoredImageMeta,
  applyPersonalizationToDocument,
  resolveTheme,
  validateImageFile,
  validatePersonalizationSettings,
  validateThemeMode,
} from "@/lib/personalization";
import {
  clearAllPersonalizationImages,
  clearPersonalizationStorageKey,
  deleteImageBlob,
  getImageBlob,
  loadPersonalizationSettings,
  saveImageBlob,
  savePersonalizationSettings,
} from "@/lib/personalization-storage";

export interface ActiveWallpaperAsset {
  id: string;
  url: string;
}

export interface PersonalizationContextValue {
  personalization: PersonalizationSettings;
  themeMode: ThemeMode;
  resolvedTheme: "light" | "dark";
  activeWallpaper: ActiveWallpaperAsset | null;
  wallpaperMissingError: string | null;
  hydrated: boolean;
  setThemeMode: (mode: ThemeMode) => void;
  updatePersonalization: (
    patch:
      | Partial<PersonalizationSettings>
      | ((prev: PersonalizationSettings) => PersonalizationSettings)
  ) => void;
  uploadPicture: (file: File) => Promise<{ ok: true; meta: StoredImageMeta } | { ok: false; error: string }>;
  removePicture: () => Promise<void>;
  addSlideshowImages: (
    files: File[]
  ) => Promise<{ added: number; errors: string[] }>;
  removeSlideshowImage: (id: string) => Promise<void>;
  nextSlide: () => void;
  selectSlide: (index: number) => void;
  resetPersonalization: () => Promise<void>;
}

const PersonalizationContext = createContext<PersonalizationContextValue | null>(null);

const REVOKE_DELAY_MS = 900; // slightly longer than 700ms crossfade so outgoing image never flashes

export function PersonalizationProvider({ children }: { children: React.ReactNode }) {
  const [personalization, setPersonalization] = useState<PersonalizationSettings>(
    DEFAULT_PERSONALIZATION_SETTINGS
  );
  const [themeMode, setThemeModeState] = useState<ThemeMode>("light");
  const [resolvedTheme, setResolvedTheme] = useState<"light" | "dark">("light");
  const [activeWallpaper, setActiveWallpaper] = useState<ActiveWallpaperAsset | null>(null);
  const [wallpaperMissingError, setWallpaperMissingError] = useState<string | null>(null);
  const [hydrated, setHydrated] = useState(false);

  const liveObjectUrlsRef = useRef<Set<string>>(new Set());
  const revokeTimersRef = useRef<Set<ReturnType<typeof setTimeout>>>(new Set());
  const loadedImageIdRef = useRef<string | null>(null);
  const currentUrlRef = useRef<string | null>(null);

  const scheduleRevokeUrl = useCallback((url: string | null) => {
    if (!url) return;
    const timer = setTimeout(() => {
      revokeTimersRef.current.delete(timer);
      if (liveObjectUrlsRef.current.has(url)) {
        URL.revokeObjectURL(url);
        liveObjectUrlsRef.current.delete(url);
      }
    }, REVOKE_DELAY_MS);
    revokeTimersRef.current.add(timer);
  }, []);

  // Cleanup all object URLs and timers on provider unmount.
  useEffect(() => {
    const timers = revokeTimersRef.current;
    const urls = liveObjectUrlsRef.current;
    return () => {
      timers.forEach((t) => clearTimeout(t));
      timers.clear();
      urls.forEach((u) => URL.revokeObjectURL(u));
      urls.clear();
    };
  }, []);

  // Hydrate once on mount from localStorage (zero repeated localStorage reads).
  useEffect(() => {
    const storedAppSettings = getSettings();
    const validTheme = validateThemeMode(storedAppSettings.theme);
    const storedPersonalization = loadPersonalizationSettings();

    setThemeModeState(validTheme);
    setResolvedTheme(resolveTheme(validTheme));
    setPersonalization(storedPersonalization);
    setHydrated(true);
  }, []);

  // Listen to OS prefers-color-scheme ONLY while themeMode === "system".
  useEffect(() => {
    if (!hydrated) return;
    setResolvedTheme(resolveTheme(themeMode));

    if (themeMode !== "system" || typeof window === "undefined" || !window.matchMedia) {
      return;
    }
    const mq = window.matchMedia("(prefers-color-scheme: dark)");
    const onChange = (e: MediaQueryListEvent) => {
      setResolvedTheme(e.matches ? "dark" : "light");
    };
    mq.addEventListener("change", onChange);
    return () => mq.removeEventListener("change", onChange);
  }, [themeMode, hydrated]);

  // Determine the single active image ID to load from IndexedDB.
  const activeImageId = useMemo<string | null>(() => {
    if (!hydrated) return null;
    if (personalization.backgroundMode === "picture") {
      return personalization.pictureId;
    }
    if (personalization.backgroundMode === "slideshow") {
      if (personalization.slideshowIds.length === 0) return null;
      const safeIdx = Math.max(
        0,
        Math.min(personalization.slideshowCurrentIndex, personalization.slideshowIds.length - 1)
      );
      return personalization.slideshowIds[safeIdx] ?? null;
    }
    return null;
  }, [
    hydrated,
    personalization.backgroundMode,
    personalization.pictureId,
    personalization.slideshowIds,
    personalization.slideshowCurrentIndex,
  ]);

  // Load ONLY the active image Blob from IndexedDB when activeImageId changes.
  useEffect(() => {
    if (!hydrated) return;

    if (!activeImageId) {
      loadedImageIdRef.current = null;
      if (currentUrlRef.current) {
        scheduleRevokeUrl(currentUrlRef.current);
        currentUrlRef.current = null;
      }
      setActiveWallpaper(null);
      setWallpaperMissingError(null);
      return;
    }

    if (loadedImageIdRef.current === activeImageId && currentUrlRef.current) {
      return;
    }

    let cancelled = false;
    setWallpaperMissingError(null);

    getImageBlob(activeImageId).then((blob) => {
      if (cancelled) return;
      if (!blob) {
        loadedImageIdRef.current = null;
        if (currentUrlRef.current) {
          scheduleRevokeUrl(currentUrlRef.current);
          currentUrlRef.current = null;
        }
        setActiveWallpaper(null);
        setWallpaperMissingError(
          "ไม่พบไฟล์รูปพื้นหลังที่บันทึกไว้ในเครื่อง (อาจถูกลบหรือเสียหาย) กรุณาอัปโหลดใหม่"
        );
        return;
      }

      const nextUrl = URL.createObjectURL(blob);
      liveObjectUrlsRef.current.add(nextUrl);

      const prevUrl = currentUrlRef.current;
      currentUrlRef.current = nextUrl;
      loadedImageIdRef.current = activeImageId;
      setActiveWallpaper({ id: activeImageId, url: nextUrl });

      if (prevUrl && prevUrl !== nextUrl) {
        scheduleRevokeUrl(prevUrl);
      }
    });

    return () => {
      cancelled = true;
    };
  }, [activeImageId, hydrated, scheduleRevokeUrl]);

  // Apply CSS custom properties & DOM attributes reactively.
  useEffect(() => {
    if (!hydrated) return;
    applyPersonalizationToDocument(personalization, resolvedTheme, Boolean(activeWallpaper));
  }, [personalization, resolvedTheme, activeWallpaper, hydrated]);

  // Helper to update and persist personalization atomically.
  const updatePersonalization = useCallback(
    (
      patch:
        | Partial<PersonalizationSettings>
        | ((prev: PersonalizationSettings) => PersonalizationSettings)
    ) => {
      setPersonalization((prev) => {
        const rawNext = typeof patch === "function" ? patch(prev) : { ...prev, ...patch };
        const validated = validatePersonalizationSettings(rawNext);
        savePersonalizationSettings(validated);
        return validated;
      });
    },
    []
  );

  // Persist theme mode into kotoba.settings.v1 without overwriting defaultLanguage.
  const setThemeMode = useCallback((mode: ThemeMode) => {
    const valid = validateThemeMode(mode);
    setThemeModeState(valid);
    setResolvedTheme(resolveTheme(valid));
    const current = getSettings();
    saveSettings({ ...current, theme: valid });
  }, []);

  // Advance to next slide (sequential or non-repeating random).
  const nextSlide = useCallback(() => {
    updatePersonalization((prev) => {
      const len = prev.slideshowIds.length;
      if (len <= 1) return prev;
      let nextIndex = (prev.slideshowCurrentIndex + 1) % len;
      if (prev.slideshowOrder === "random") {
        let candidate = prev.slideshowCurrentIndex;
        for (let tries = 0; tries < 6 && candidate === prev.slideshowCurrentIndex; tries++) {
          candidate = Math.floor(Math.random() * len);
        }
        if (candidate === prev.slideshowCurrentIndex) {
          candidate = (prev.slideshowCurrentIndex + 1) % len;
        }
        nextIndex = candidate;
      }
      return { ...prev, slideshowCurrentIndex: nextIndex };
    });
  }, [updatePersonalization]);

  const selectSlide = useCallback(
    (index: number) => {
      updatePersonalization((prev) => {
        if (prev.slideshowIds.length === 0) return prev;
        const clamped = Math.max(0, Math.min(index, prev.slideshowIds.length - 1));
        return { ...prev, slideshowCurrentIndex: clamped };
      });
    },
    [updatePersonalization]
  );

  // Slideshow playback timer — active ONLY in slideshow mode with >1 image and not paused.
  useEffect(() => {
    if (
      !hydrated ||
      personalization.backgroundMode !== "slideshow" ||
      personalization.slideshowPaused ||
      personalization.slideshowIds.length <= 1
    ) {
      return;
    }

    const intervalMs = personalization.slideshowIntervalMinutes * 60 * 1000;
    const timer = setInterval(() => {
      nextSlide();
    }, intervalMs);

    return () => clearInterval(timer);
  }, [
    hydrated,
    personalization.backgroundMode,
    personalization.slideshowPaused,
    personalization.slideshowIds.length,
    personalization.slideshowIntervalMinutes,
    nextSlide,
  ]);

  const uploadPicture = useCallback(
    async (
      file: File
    ): Promise<{ ok: true; meta: StoredImageMeta } | { ok: false; error: string }> => {
      const check = validateImageFile(file);
      if (!check.ok) return check;

      try {
        const meta = await saveImageBlob(file);
        let previousPictureId: string | null = null;
        updatePersonalization((prev) => {
          previousPictureId = prev.pictureId;
          return {
            ...prev,
            backgroundMode: "picture",
            pictureId: meta.id,
            pictureMeta: meta,
          };
        });
        // Delete superseded picture blob if it is not also referenced in slideshowIds.
        if (previousPictureId && previousPictureId !== meta.id) {
          const oldId = previousPictureId;
          setPersonalization((cur) => {
            if (!cur.slideshowIds.includes(oldId)) {
              void deleteImageBlob(oldId);
            }
            return cur;
          });
        }
        return { ok: true, meta };
      } catch {
        return {
          ok: false,
          error: "ไม่สามารถบันทึกรูปพื้นหลังลง IndexedDB ได้ กรุณาลองใหม่อีกครั้ง",
        };
      }
    },
    [updatePersonalization]
  );

  const removePicture = useCallback(async () => {
    let idToDelete: string | null = null;
    let shouldDeleteBlob = false;
    updatePersonalization((prev) => {
      idToDelete = prev.pictureId;
      shouldDeleteBlob = Boolean(idToDelete && !prev.slideshowIds.includes(idToDelete));
      return {
        ...prev,
        pictureId: null,
        pictureMeta: null,
      };
    });
    if (idToDelete && shouldDeleteBlob) {
      await deleteImageBlob(idToDelete);
    }
  }, [updatePersonalization]);

  const addSlideshowImages = useCallback(
    async (files: File[]): Promise<{ added: number; errors: string[] }> => {
      const errors: string[] = [];
      const savedMetas: StoredImageMeta[] = [];

      const remainingSlots = Math.max(0, MAX_SLIDESHOW_IMAGES - personalization.slideshowIds.length);
      if (remainingSlots === 0) {
        return {
          added: 0,
          errors: [`สไลด์โชว์รองรับสูงสุด ${MAX_SLIDESHOW_IMAGES} รูป กรุณาลบรูปเก่าออกก่อน`],
        };
      }

      const filesToProcess = files.slice(0, remainingSlots);
      if (files.length > remainingSlots) {
        errors.push(`เลือกเกินจำนวนสูงสุด (${MAX_SLIDESHOW_IMAGES} รูป) — บันทึกเฉพาะ ${remainingSlots} รูปแรก`);
      }

      for (const file of filesToProcess) {
        const check = validateImageFile(file);
        if (!check.ok) {
          errors.push(check.error);
          continue;
        }
        try {
          const meta = await saveImageBlob(file);
          savedMetas.push(meta);
        } catch {
          errors.push(`ไม่สามารถบันทึกรูป "${file.name}" ได้`);
        }
      }

      if (savedMetas.length > 0) {
        updatePersonalization((prev) => {
          const nextIds = [...prev.slideshowIds];
          const nextMetas = { ...prev.slideshowMetas };
          for (const m of savedMetas) {
            if (nextIds.length >= MAX_SLIDESHOW_IMAGES) break;
            nextIds.push(m.id);
            nextMetas[m.id] = m;
          }
          return {
            ...prev,
            backgroundMode: "slideshow",
            slideshowIds: nextIds,
            slideshowMetas: nextMetas,
            slideshowCurrentIndex:
              prev.slideshowIds.length === 0 ? 0 : prev.slideshowCurrentIndex,
          };
        });
      }

      return { added: savedMetas.length, errors };
    },
    [personalization.slideshowIds.length, updatePersonalization]
  );

  const removeSlideshowImage = useCallback(
    async (id: string) => {
      let shouldDeleteBlob = false;
      updatePersonalization((prev) => {
        const removeIdx = prev.slideshowIds.indexOf(id);
        if (removeIdx === -1) return prev;
        shouldDeleteBlob = prev.pictureId !== id;
        const nextIds = prev.slideshowIds.filter((item) => item !== id);
        const nextMetas = { ...prev.slideshowMetas };
        delete nextMetas[id];

        let nextIndex = prev.slideshowCurrentIndex;
        if (nextIds.length === 0) {
          nextIndex = 0;
        } else if (removeIdx < prev.slideshowCurrentIndex) {
          nextIndex = Math.max(0, prev.slideshowCurrentIndex - 1);
        } else if (nextIndex >= nextIds.length) {
          nextIndex = nextIds.length - 1;
        }

        return {
          ...prev,
          slideshowIds: nextIds,
          slideshowMetas: nextMetas,
          slideshowCurrentIndex: nextIndex,
        };
      });

      if (shouldDeleteBlob) {
        await deleteImageBlob(id);
      }
    },
    [updatePersonalization]
  );

  /**
   * Resets ONLY Personalization settings & personalization IndexedDB images.
   * Preserves vocabulary, saved texts, flashcards, defaultLanguage, and Gemini API keys.
   */
  const resetPersonalization = useCallback(async () => {
    clearPersonalizationStorageKey();
    await clearAllPersonalizationImages();
    loadedImageIdRef.current = null;
    if (currentUrlRef.current) {
      scheduleRevokeUrl(currentUrlRef.current);
      currentUrlRef.current = null;
    }
    setActiveWallpaper(null);
    setWallpaperMissingError(null);
    setPersonalization({ ...DEFAULT_PERSONALIZATION_SETTINGS });

    // Restore theme to default "light" while preserving defaultLanguage in kotoba.settings.v1.
    const existingAppSettings = getSettings();
    saveSettings({ ...existingAppSettings, theme: "light" });
    setThemeModeState("light");
    setResolvedTheme("light");
  }, [scheduleRevokeUrl]);

  const value = useMemo<PersonalizationContextValue>(
    () => ({
      personalization,
      themeMode,
      resolvedTheme,
      activeWallpaper,
      wallpaperMissingError,
      hydrated,
      setThemeMode,
      updatePersonalization,
      uploadPicture,
      removePicture,
      addSlideshowImages,
      removeSlideshowImage,
      nextSlide,
      selectSlide,
      resetPersonalization,
    }),
    [
      personalization,
      themeMode,
      resolvedTheme,
      activeWallpaper,
      wallpaperMissingError,
      hydrated,
      setThemeMode,
      updatePersonalization,
      uploadPicture,
      removePicture,
      addSlideshowImages,
      removeSlideshowImage,
      nextSlide,
      selectSlide,
      resetPersonalization,
    ]
  );

  return (
    <PersonalizationContext.Provider value={value}>
      {children}
    </PersonalizationContext.Provider>
  );
}

export function usePersonalizationContext(): PersonalizationContextValue {
  const ctx = useContext(PersonalizationContext);
  if (!ctx) {
    throw new Error("usePersonalization must be used within PersonalizationProvider");
  }
  return ctx;
}
