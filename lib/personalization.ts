import { ThemeMode } from "./types";

export const PERSONALIZATION_STORAGE_KEY = "kotoba.personalization.v1";
export const PERSONALIZATION_SCHEMA_VERSION = 1;

export type BackgroundMode = "picture" | "solid" | "slideshow";
export type BackgroundFit = "fill" | "fit" | "stretch" | "center";
export type SlideshowOrder = "sequential" | "random";
export type SlideshowIntervalMinutes = 1 | 5 | 10 | 30 | 60 | 360 | 720 | 1440;

export interface StoredImageMeta {
  id: string;
  name: string;
  mimeType: string;
  size: number;
  createdAt: number;
}

export interface PersonalizationSettings {
  version: number;
  backgroundMode: BackgroundMode;
  pictureId: string | null;
  pictureMeta: StoredImageMeta | null;
  backgroundFit: BackgroundFit;
  solidColor: string | null; // null = use Kotoba theme default paper color
  slideshowIds: string[];
  slideshowMetas: Record<string, StoredImageMeta>;
  slideshowIntervalMinutes: SlideshowIntervalMinutes;
  slideshowOrder: SlideshowOrder;
  slideshowPaused: boolean;
  slideshowCurrentIndex: number;
  overlayEnabled: boolean;
  overlayOpacity: number; // 0..80 (percentage)
  accentColor: string; // validated #RRGGBB
  transparencyEnabled: boolean;
}

export const DEFAULT_ACCENT_COLOR = "#2B4570"; // Kotoba Indigo (ai-600)
export const DEFAULT_OVERLAY_OPACITY = 40;
export const MIN_OVERLAY_OPACITY = 0;
export const MAX_OVERLAY_OPACITY = 80;

export const ALLOWED_IMAGE_MIME_TYPES = [
  "image/jpeg",
  "image/jpg",
  "image/png",
  "image/webp",
] as const;

export const ALLOWED_IMAGE_EXTENSIONS = [".jpg", ".jpeg", ".png", ".webp"] as const;
export const MAX_BACKGROUND_IMAGE_BYTES = 10 * 1024 * 1024; // 10 MB per image
export const MAX_SLIDESHOW_IMAGES = 24;

export const SLIDESHOW_INTERVAL_OPTIONS: ReadonlyArray<{
  value: SlideshowIntervalMinutes;
  label: string;
}> = [
  { value: 1, label: "1 minute" },
  { value: 5, label: "5 minutes" },
  { value: 10, label: "10 minutes" },
  { value: 30, label: "30 minutes" },
  { value: 60, label: "1 hour" },
  { value: 360, label: "6 hours" },
  { value: 720, label: "12 hours" },
  { value: 1440, label: "24 hours" },
];

export const BACKGROUND_FIT_OPTIONS: ReadonlyArray<{
  value: BackgroundFit;
  label: string;
}> = [
  { value: "fill", label: "Fill" },
  { value: "fit", label: "Fit" },
  { value: "stretch", label: "Stretch" },
  { value: "center", label: "Center" },
];

export interface ColorPreset {
  name: string;
  hex: string;
}

export const ACCENT_PRESETS: ReadonlyArray<ColorPreset> = [
  { name: "Kotoba Default", hex: DEFAULT_ACCENT_COLOR },
  { name: "Blue", hex: "#0078D4" },
  { name: "Purple", hex: "#8764B8" },
  { name: "Pink", hex: "#E3008C" },
  { name: "Red", hex: "#D13438" },
  { name: "Orange", hex: "#CA5010" },
  { name: "Yellow", hex: "#C19C00" },
  { name: "Green", hex: "#107C10" },
  { name: "Teal", hex: "#038387" },
  { name: "Cyan", hex: "#0099BC" },
];

export const SOLID_COLOR_PRESETS: ReadonlyArray<ColorPreset> = [
  { name: "Warm Paper", hex: "#FAFAF9" },
  { name: "Soft Mist", hex: "#EEF2F8" },
  { name: "Warm Sand", hex: "#F5EFE6" },
  { name: "Sage Mist", hex: "#EBF3EE" },
  { name: "Dusty Rose", hex: "#F5ECEE" },
  { name: "Slate Dark", hex: "#15161A" },
  { name: "Midnight Indigo", hex: "#0F172A" },
  { name: "Ocean Slate", hex: "#132638" },
  { name: "Deep Forest", hex: "#0F241D" },
  { name: "Plum Dusk", hex: "#1F1629" },
  { name: "Charcoal", hex: "#1E1E22" },
  { name: "Espresso", hex: "#221B18" },
];

export const DEFAULT_PERSONALIZATION_SETTINGS: PersonalizationSettings = {
  version: PERSONALIZATION_SCHEMA_VERSION,
  backgroundMode: "picture",
  pictureId: null,
  pictureMeta: null,
  backgroundFit: "fill",
  solidColor: null,
  slideshowIds: [],
  slideshowMetas: {},
  slideshowIntervalMinutes: 10,
  slideshowOrder: "sequential",
  slideshowPaused: false,
  slideshowCurrentIndex: 0,
  overlayEnabled: true,
  overlayOpacity: DEFAULT_OVERLAY_OPACITY,
  accentColor: DEFAULT_ACCENT_COLOR,
  transparencyEnabled: false,
};

const VALID_BACKGROUND_MODES = new Set<BackgroundMode>(["picture", "solid", "slideshow"]);
const VALID_BACKGROUND_FITS = new Set<BackgroundFit>(["fill", "fit", "stretch", "center"]);
const VALID_SLIDESHOW_ORDERS = new Set<SlideshowOrder>(["sequential", "random"]);
const VALID_INTERVALS = new Set<number>(SLIDESHOW_INTERVAL_OPTIONS.map((o) => o.value));
const VALID_THEMES = new Set<ThemeMode>(["light", "dark", "system"]);

export interface RgbColor {
  r: number;
  g: number;
  b: number;
}

/**
 * Strictly validates and normalizes a HEX color string to uppercase #RRGGBB.
 * Rejects arbitrary CSS or malformed strings.
 */
export function normalizeHex(raw: unknown): string | null {
  if (typeof raw !== "string") return null;
  const trimmed = raw.trim();
  const withoutHash = trimmed.startsWith("#") ? trimmed.slice(1) : trimmed;
  if (/^[0-9a-fA-F]{6}$/.test(withoutHash)) {
    return `#${withoutHash.toUpperCase()}`;
  }
  if (/^[0-9a-fA-F]{3}$/.test(withoutHash)) {
    const expanded = withoutHash
      .split("")
      .map((ch) => ch + ch)
      .join("");
    return `#${expanded.toUpperCase()}`;
  }
  return null;
}

export function hexToRgb(hex: string): RgbColor {
  const normalized = normalizeHex(hex) ?? DEFAULT_ACCENT_COLOR;
  const num = parseInt(normalized.slice(1), 16);
  return {
    r: (num >> 16) & 255,
    g: (num >> 8) & 255,
    b: num & 255,
  };
}

export function clampChannel(val: number): number {
  if (!Number.isFinite(val)) return 0;
  return Math.max(0, Math.min(255, Math.round(val)));
}

export function rgbToHex(r: number, g: number, b: number): string {
  const toHex = (n: number) => clampChannel(n).toString(16).padStart(2, "0").toUpperCase();
  return `#${toHex(r)}${toHex(g)}${toHex(b)}`;
}

function mixRgb(a: RgbColor, b: RgbColor, weightB: number): RgbColor {
  const w = Math.max(0, Math.min(1, weightB));
  return {
    r: clampChannel(a.r * (1 - w) + b.r * w),
    g: clampChannel(a.g * (1 - w) + b.g * w),
    b: clampChannel(a.b * (1 - w) + b.b * w),
  };
}

function rgbTriplet(c: RgbColor): string {
  return `${c.r} ${c.g} ${c.b}`;
}

/**
 * WCAG 2.1 relative luminance for choosing readable foreground text over custom colors.
 */
export function getRelativeLuminance(hex: string): number {
  const { r, g, b } = hexToRgb(hex);
  const linear = [r, g, b].map((channel) => {
    const s = channel / 255;
    return s <= 0.03928 ? s / 12.92 : Math.pow((s + 0.055) / 1.055, 2.4);
  });
  return 0.2126 * linear[0] + 0.7152 * linear[1] + 0.0722 * linear[2];
}

export function getContrastForeground(hex: string): "#FFFFFF" | "#1C1D21" {
  // Threshold ~0.42 ensures white text on standard Windows Blue/Green/Teal/Red/Purple/Orange
  // and dark text on bright Yellow/Lime/Pastel custom accents.
  return getRelativeLuminance(hex) > 0.42 ? "#1C1D21" : "#FFFFFF";
}

export interface AccentPaletteTokens {
  accent: string;
  accentHover: string;
  accentForeground: "#FFFFFF" | "#1C1D21";
  ai50: string;
  ai100: string;
  ai200: string;
  ai300: string;
  ai500: string;
  ai600: string;
  ai700: string;
}

const WHITE: RgbColor = { r: 255, g: 255, b: 255 };
const BLACK: RgbColor = { r: 0, g: 0, b: 0 };

/**
 * Generates Kotoba's accent scale from any validated #RRGGBB color.
 * Preserves the exact original Kotoba Indigo palette when DEFAULT_ACCENT_COLOR is active.
 */
export function generateAccentPalette(hex: string): AccentPaletteTokens {
  const normalized = normalizeHex(hex) ?? DEFAULT_ACCENT_COLOR;
  if (normalized === DEFAULT_ACCENT_COLOR) {
    return {
      accent: "#2B4570",
      accentHover: "#1F3353",
      accentForeground: "#FFFFFF",
      ai50: "238 242 248",
      ai100: "215 224 238",
      ai200: "179 197 222",
      ai300: "126 151 189",
      ai500: "60 90 138",
      ai600: "43 69 112",
      ai700: "31 51 83",
    };
  }

  const base = hexToRgb(normalized);
  const c50 = mixRgb(base, WHITE, 0.9);
  const c100 = mixRgb(base, WHITE, 0.78);
  const c200 = mixRgb(base, WHITE, 0.58);
  const c300 = mixRgb(base, WHITE, 0.36);
  const c500 = mixRgb(base, WHITE, 0.14);
  const c600 = base;
  const c700 = mixRgb(base, BLACK, 0.22);

  return {
    accent: normalized,
    accentHover: rgbToHex(c700.r, c700.g, c700.b),
    accentForeground: getContrastForeground(normalized),
    ai50: rgbTriplet(c50),
    ai100: rgbTriplet(c100),
    ai200: rgbTriplet(c200),
    ai300: rgbTriplet(c300),
    ai500: rgbTriplet(c500),
    ai600: rgbTriplet(c600),
    ai700: rgbTriplet(c700),
  };
}

export function validateThemeMode(raw: unknown): ThemeMode {
  if (typeof raw === "string" && VALID_THEMES.has(raw as ThemeMode)) {
    return raw as ThemeMode;
  }
  return "light";
}

function validateImageMeta(raw: unknown): StoredImageMeta | null {
  if (!raw || typeof raw !== "object") return null;
  const r = raw as Record<string, unknown>;
  if (typeof r.id !== "string" || !r.id.trim() || r.id.length > 128) return null;
  if (typeof r.name !== "string" || !r.name.trim()) return null;
  if (typeof r.mimeType !== "string") return null;
  const size = typeof r.size === "number" && Number.isFinite(r.size) && r.size >= 0 ? r.size : 0;
  const createdAt =
    typeof r.createdAt === "number" && Number.isFinite(r.createdAt) ? r.createdAt : Date.now();
  return {
    id: r.id,
    name: r.name.slice(0, 160),
    mimeType: r.mimeType.slice(0, 64),
    size,
    createdAt,
  };
}

export function validatePersonalizationSettings(raw: unknown): PersonalizationSettings {
  if (!raw || typeof raw !== "object") {
    return { ...DEFAULT_PERSONALIZATION_SETTINGS };
  }
  const r = raw as Record<string, unknown>;

  const backgroundMode: BackgroundMode =
    typeof r.backgroundMode === "string" &&
    VALID_BACKGROUND_MODES.has(r.backgroundMode as BackgroundMode)
      ? (r.backgroundMode as BackgroundMode)
      : DEFAULT_PERSONALIZATION_SETTINGS.backgroundMode;

  const backgroundFit: BackgroundFit =
    typeof r.backgroundFit === "string" &&
    VALID_BACKGROUND_FITS.has(r.backgroundFit as BackgroundFit)
      ? (r.backgroundFit as BackgroundFit)
      : DEFAULT_PERSONALIZATION_SETTINGS.backgroundFit;

  const pictureId =
    typeof r.pictureId === "string" && r.pictureId.trim().length > 0 && r.pictureId.length <= 128
      ? r.pictureId
      : null;

  const pictureMeta = pictureId ? validateImageMeta(r.pictureMeta) : null;

  const solidColor = r.solidColor === null ? null : normalizeHex(r.solidColor);

  const rawIds = Array.isArray(r.slideshowIds) ? r.slideshowIds : [];
  const slideshowIds = Array.from(
    new Set(
      rawIds
        .filter((id): id is string => typeof id === "string" && id.trim().length > 0 && id.length <= 128)
        .slice(0, MAX_SLIDESHOW_IMAGES)
    )
  );

  const slideshowMetas: Record<string, StoredImageMeta> = {};
  if (r.slideshowMetas && typeof r.slideshowMetas === "object") {
    const rawMetas = r.slideshowMetas as Record<string, unknown>;
    for (const id of slideshowIds) {
      const m = validateImageMeta(rawMetas[id]);
      if (m) slideshowMetas[id] = m;
    }
  }

  const slideshowIntervalMinutes: SlideshowIntervalMinutes =
    typeof r.slideshowIntervalMinutes === "number" &&
    VALID_INTERVALS.has(r.slideshowIntervalMinutes)
      ? (r.slideshowIntervalMinutes as SlideshowIntervalMinutes)
      : DEFAULT_PERSONALIZATION_SETTINGS.slideshowIntervalMinutes;

  const slideshowOrder: SlideshowOrder =
    typeof r.slideshowOrder === "string" &&
    VALID_SLIDESHOW_ORDERS.has(r.slideshowOrder as SlideshowOrder)
      ? (r.slideshowOrder as SlideshowOrder)
      : DEFAULT_PERSONALIZATION_SETTINGS.slideshowOrder;

  const slideshowPaused =
    typeof r.slideshowPaused === "boolean"
      ? r.slideshowPaused
      : DEFAULT_PERSONALIZATION_SETTINGS.slideshowPaused;

  const rawIndex =
    typeof r.slideshowCurrentIndex === "number" && Number.isInteger(r.slideshowCurrentIndex)
      ? r.slideshowCurrentIndex
      : 0;
  const slideshowCurrentIndex =
    slideshowIds.length > 0 ? Math.max(0, Math.min(rawIndex, slideshowIds.length - 1)) : 0;

  const overlayEnabled =
    typeof r.overlayEnabled === "boolean"
      ? r.overlayEnabled
      : DEFAULT_PERSONALIZATION_SETTINGS.overlayEnabled;

  const overlayOpacity =
    typeof r.overlayOpacity === "number" && Number.isFinite(r.overlayOpacity)
      ? Math.max(MIN_OVERLAY_OPACITY, Math.min(MAX_OVERLAY_OPACITY, Math.round(r.overlayOpacity)))
      : DEFAULT_OVERLAY_OPACITY;

  const accentColor = normalizeHex(r.accentColor) ?? DEFAULT_ACCENT_COLOR;

  const transparencyEnabled =
    typeof r.transparencyEnabled === "boolean"
      ? r.transparencyEnabled
      : DEFAULT_PERSONALIZATION_SETTINGS.transparencyEnabled;

  return {
    version: PERSONALIZATION_SCHEMA_VERSION,
    backgroundMode,
    pictureId,
    pictureMeta,
    backgroundFit,
    solidColor,
    slideshowIds,
    slideshowMetas,
    slideshowIntervalMinutes,
    slideshowOrder,
    slideshowPaused,
    slideshowCurrentIndex,
    overlayEnabled,
    overlayOpacity,
    accentColor,
    transparencyEnabled,
  };
}

export function validateImageFile(file: File): { ok: true } | { ok: false; error: string } {
  const lowerName = (file.name || "").toLowerCase();
  const hasAllowedMime = (ALLOWED_IMAGE_MIME_TYPES as readonly string[]).includes(file.type);
  const hasAllowedExt = ALLOWED_IMAGE_EXTENSIONS.some((ext) => lowerName.endsWith(ext));

  if (!hasAllowedMime && !hasAllowedExt) {
    return {
      ok: false,
      error: `ไฟล์ "${file.name}" ไม่รองรับ (รองรับเฉพาะ JPG, JPEG, PNG และ WEBP)`,
    };
  }
  if (file.size <= 0) {
    return {
      ok: false,
      error: `ไฟล์ "${file.name}" ว่างเปล่าหรือไม่สามารถอ่านได้`,
    };
  }
  if (file.size > MAX_BACKGROUND_IMAGE_BYTES) {
    const mb = (file.size / (1024 * 1024)).toFixed(1);
    return {
      ok: false,
      error: `ไฟล์ "${file.name}" มีขนาดใหญ่เกินไป (${mb} MB — สูงสุด 10 MB)`,
    };
  }
  return { ok: true };
}

export function resolveTheme(mode: ThemeMode): "light" | "dark" {
  if (mode === "dark") return "dark";
  if (mode === "light") return "light";
  if (typeof window !== "undefined" && typeof window.matchMedia === "function") {
    return window.matchMedia("(prefers-color-scheme: dark)").matches ? "dark" : "light";
  }
  return "light";
}

export function getBackgroundCssFit(fit: BackgroundFit): {
  backgroundSize: string;
  backgroundPosition: string;
  backgroundRepeat: string;
} {
  switch (fit) {
    case "fit":
      return { backgroundSize: "contain", backgroundPosition: "center", backgroundRepeat: "no-repeat" };
    case "stretch":
      return { backgroundSize: "100% 100%", backgroundPosition: "center", backgroundRepeat: "no-repeat" };
    case "center":
      return { backgroundSize: "auto", backgroundPosition: "center", backgroundRepeat: "no-repeat" };
    case "fill":
    default:
      return { backgroundSize: "cover", backgroundPosition: "center", backgroundRepeat: "no-repeat" };
  }
}

/**
 * Applies validated Personalization CSS custom properties and DOM data attributes
 * to document.documentElement without injecting arbitrary CSS.
 */
export function applyPersonalizationToDocument(
  settings: PersonalizationSettings,
  resolvedTheme: "light" | "dark",
  hasActiveWallpaperImage: boolean
): void {
  if (typeof document === "undefined") return;
  const root = document.documentElement;
  const isDark = resolvedTheme === "dark";

  root.classList.toggle("dark", isDark);

  const palette = generateAccentPalette(settings.accentColor);
  root.style.setProperty("--kotoba-accent", palette.accent);
  root.style.setProperty("--kotoba-accent-hover", palette.accentHover);
  root.style.setProperty("--kotoba-accent-foreground", palette.accentForeground);
  root.style.setProperty("--kotoba-ai-50", palette.ai50);
  root.style.setProperty("--kotoba-ai-100", palette.ai100);
  root.style.setProperty("--kotoba-ai-200", palette.ai200);
  root.style.setProperty("--kotoba-ai-300", palette.ai300);
  root.style.setProperty("--kotoba-ai-500", palette.ai500);
  root.style.setProperty("--kotoba-ai-600", palette.ai600);
  root.style.setProperty("--kotoba-ai-700", palette.ai700);

  const hasSolidBackground =
    settings.backgroundMode === "solid" && settings.solidColor !== null;

  const wallpaperKind = hasActiveWallpaperImage
    ? "image"
    : hasSolidBackground
      ? "solid"
      : "none";

  root.dataset.wallpaper = wallpaperKind;
  root.dataset.transparency = settings.transparencyEnabled ? "on" : "off";

  const effectiveOverlayOpacity =
    hasActiveWallpaperImage && settings.overlayEnabled ? settings.overlayOpacity / 100 : 0;
  root.style.setProperty("--kotoba-overlay-opacity", String(effectiveOverlayOpacity));
  root.style.setProperty("--kotoba-transparency", settings.transparencyEnabled ? "1" : "0");

  // Track whether the bare background behind <main> headers is dark (for crisp contrast in Light theme)
  const darkBackgroundSurface =
    (hasActiveWallpaperImage && settings.overlayEnabled && settings.overlayOpacity >= 25) ||
    (hasSolidBackground &&
      settings.solidColor !== null &&
      getRelativeLuminance(settings.solidColor) < 0.28);
  root.dataset.wallpaperDarkSurface = darkBackgroundSurface ? "true" : "false";

  const bgValue = hasSolidBackground && settings.solidColor
    ? settings.solidColor
    : isDark
      ? "#15161A"
      : "#FAFAF9";
  root.style.setProperty("--kotoba-background", bgValue);

  // Surface tokens for cards, sidebar, and popovers
  if (hasActiveWallpaperImage) {
    root.style.setProperty(
      "--kotoba-surface",
      isDark ? "rgba(21, 22, 26, 0.76)" : "rgba(250, 250, 249, 0.86)"
    );
    root.style.setProperty(
      "--kotoba-sidebar-surface",
      isDark ? "rgba(21, 22, 26, 0.68)" : "rgba(250, 250, 249, 0.78)"
    );
    root.style.setProperty(
      "--kotoba-popover-surface",
      settings.transparencyEnabled
        ? isDark
          ? "rgba(21, 22, 26, 0.86)"
          : "rgba(250, 250, 249, 0.90)"
        : isDark
          ? "#15161A"
          : "#FAFAF9"
    );
  } else if (settings.transparencyEnabled) {
    root.style.setProperty(
      "--kotoba-surface",
      isDark ? "rgba(21, 22, 26, 0.82)" : "rgba(250, 250, 249, 0.84)"
    );
    root.style.setProperty(
      "--kotoba-sidebar-surface",
      isDark ? "rgba(21, 22, 26, 0.80)" : "rgba(250, 250, 249, 0.82)"
    );
    root.style.setProperty(
      "--kotoba-popover-surface",
      isDark ? "rgba(21, 22, 26, 0.88)" : "rgba(250, 250, 249, 0.90)"
    );
  } else {
    root.style.setProperty("--kotoba-surface", isDark ? "#15161A" : "#FAFAF9");
    root.style.setProperty("--kotoba-sidebar-surface", isDark ? "#15161A" : "#FAFAF9");
    root.style.setProperty("--kotoba-popover-surface", isDark ? "#15161A" : "#FAFAF9");
  }
}
