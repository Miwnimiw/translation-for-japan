"use client";

import { useEffect, useRef, useState } from "react";
import {
  Image as ImageIcon,
  PaintBucket,
  Images,
  Upload,
  Trash2,
  Play,
  Pause,
  SkipForward,
  Shuffle,
  ListOrdered,
  X,
  AlertCircle,
} from "lucide-react";
import { usePersonalization } from "@/hooks/usePersonalization";
import {
  BACKGROUND_FIT_OPTIONS,
  BackgroundFit,
  BackgroundMode,
  MAX_OVERLAY_OPACITY,
  MAX_SLIDESHOW_IMAGES,
  MIN_OVERLAY_OPACITY,
  SLIDESHOW_INTERVAL_OPTIONS,
  SOLID_COLOR_PRESETS,
  SlideshowIntervalMinutes,
  getBackgroundCssFit,
} from "@/lib/personalization";
import { getImageBlob } from "@/lib/personalization-storage";
import ColorPicker from "./ColorPicker";

export default function BackgroundSettings() {
  const {
    personalization,
    resolvedTheme,
    activeWallpaper,
    wallpaperMissingError,
    updatePersonalization,
    uploadPicture,
    removePicture,
    addSlideshowImages,
    removeSlideshowImage,
    nextSlide,
    selectSlide,
  } = usePersonalization();

  const pictureInputRef = useRef<HTMLInputElement | null>(null);
  const slideshowInputRef = useRef<HTMLInputElement | null>(null);

  const [busy, setBusy] = useState(false);
  const [feedbackError, setFeedbackError] = useState<string | null>(null);

  // Slideshow thumbnails loaded ONLY while Slideshow tab is open; revoked cleanly on unmount.
  const [thumbUrls, setThumbUrls] = useState<Record<string, string>>({});
  const thumbUrlsRef = useRef<Record<string, string>>({});

  useEffect(() => {
    if (personalization.backgroundMode !== "slideshow") {
      // Release thumbnail URLs immediately when switching away from Slideshow mode.
      for (const url of Object.values(thumbUrlsRef.current)) {
        URL.revokeObjectURL(url);
      }
      thumbUrlsRef.current = {};
      setThumbUrls({});
      return;
    }

    let cancelled = false;
    const neededIds = personalization.slideshowIds;
    const neededSet = new Set(neededIds);

    // Revoke thumbnails for any removed slides.
    let pruned = false;
    const nextMap: Record<string, string> = {};
    for (const [id, url] of Object.entries(thumbUrlsRef.current)) {
      if (neededSet.has(id)) {
        nextMap[id] = url;
      } else {
        URL.revokeObjectURL(url);
        pruned = true;
      }
    }
    if (pruned) {
      thumbUrlsRef.current = nextMap;
      setThumbUrls({ ...nextMap });
    }

    const missingIds = neededIds.filter((id) => !nextMap[id]);
    if (missingIds.length === 0) return;

    (async () => {
      for (const id of missingIds) {
        if (cancelled) return;
        const blob = await getImageBlob(id);
        if (cancelled || !blob) continue;
        const url = URL.createObjectURL(blob);
        thumbUrlsRef.current = { ...thumbUrlsRef.current, [id]: url };
        setThumbUrls((prev) => ({ ...prev, [id]: url }));
      }
    })();

    return () => {
      cancelled = true;
    };
  }, [personalization.backgroundMode, personalization.slideshowIds]);

  // Ensure all thumbnail object URLs are revoked when BackgroundSettings unmounts.
  useEffect(() => {
    return () => {
      for (const url of Object.values(thumbUrlsRef.current)) {
        URL.revokeObjectURL(url);
      }
      thumbUrlsRef.current = {};
    };
  }, []);

  async function handlePictureFile(e: React.ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    e.target.value = "";
    if (!file) return;
    setBusy(true);
    setFeedbackError(null);
    const res = await uploadPicture(file);
    setBusy(false);
    if (!res.ok) setFeedbackError(res.error);
  }

  async function handleSlideshowFiles(e: React.ChangeEvent<HTMLInputElement>) {
    const files = e.target.files ? Array.from(e.target.files) : [];
    e.target.value = "";
    if (!files.length) return;
    setBusy(true);
    setFeedbackError(null);
    const res = await addSlideshowImages(files);
    setBusy(false);
    if (res.errors.length > 0) {
      setFeedbackError(res.errors[0]);
    }
  }

  const fitStyle = getBackgroundCssFit(personalization.backgroundFit);
  const defaultSolidHex = resolvedTheme === "dark" ? "#15161A" : "#FAFAF9";
  const effectiveSolidHex = personalization.solidColor ?? defaultSolidHex;
  const overlayAlpha = personalization.overlayEnabled ? personalization.overlayOpacity / 100 : 0;

  const modes: ReadonlyArray<{ id: BackgroundMode; label: string; icon: typeof ImageIcon }> = [
    { id: "picture", label: "Picture", icon: ImageIcon },
    { id: "solid", label: "Solid Color", icon: PaintBucket },
    { id: "slideshow", label: "Slideshow", icon: Images },
  ];

  const renderOverlayControls = () => (
    <div className="rounded-lg border border-line dark:border-line-dark p-3 space-y-2.5">
      <div className="flex items-center justify-between gap-2">
        <div>
          <p className="text-xs font-medium text-ink dark:text-ink-dark">Dark Overlay</p>
          <p className="text-[11px] text-ink-soft dark:text-ink-dark/50">
            ช่วยให้ข้อความอ่านง่ายขึ้นเหนือภาพพื้นหลัง ({personalization.overlayOpacity}%)
          </p>
        </div>
        <button
          type="button"
          role="switch"
          aria-checked={personalization.overlayEnabled}
          aria-label="Toggle dark overlay"
          onClick={() =>
            updatePersonalization({ overlayEnabled: !personalization.overlayEnabled })
          }
          className={`kotoba-switch focus-ring relative inline-flex h-5 w-9 shrink-0 items-center rounded-full border ${
            personalization.overlayEnabled
              ? "bg-ai-600 border-ai-600"
              : "bg-slate-300 border-slate-400/80 dark:bg-slate-600/80 dark:border-slate-500"
          }`}
        >
          <span
            className={`kotoba-switch-thumb inline-block h-3.5 w-3.5 rounded-full bg-white shadow-sm ring-1 ring-black/10 ${
              personalization.overlayEnabled ? "translate-x-[17px]" : "translate-x-[2px]"
            }`}
          />
        </button>
      </div>

      {personalization.overlayEnabled && (
        <div className="space-y-1">
          <div className="flex items-center justify-between text-[11px] text-ink-soft dark:text-ink-dark/60">
            <span>Overlay Opacity</span>
            <span className="font-mono">{personalization.overlayOpacity}%</span>
          </div>
          <input
            type="range"
            min={MIN_OVERLAY_OPACITY}
            max={MAX_OVERLAY_OPACITY}
            step={5}
            value={personalization.overlayOpacity}
            onChange={(e) =>
              updatePersonalization({ overlayOpacity: Number(e.target.value) })
            }
            aria-label="Dark overlay opacity"
            className="kotoba-range w-full accent-[var(--kotoba-accent)] cursor-pointer"
          />
          <div className="flex justify-between text-[10px] text-ink-soft/70 dark:text-ink-dark/40 font-mono">
            <span>0%</span>
            <span>40%</span>
            <span>80%</span>
          </div>
        </div>
      )}
    </div>
  );

  const renderFitControls = () => (
    <div>
      <p className="text-xs font-medium text-ink dark:text-ink-dark mb-2">
        Choose a fit for your background
      </p>
      <div className="grid grid-cols-4 gap-1.5">
        {BACKGROUND_FIT_OPTIONS.map((opt) => {
          const active = personalization.backgroundFit === opt.value;
          return (
            <button
              key={opt.value}
              type="button"
              onClick={() => updatePersonalization({ backgroundFit: opt.value as BackgroundFit })}
              className={`focus-ring text-xs font-medium rounded px-2.5 py-1.5 border transition-colors ${
                active
                  ? "bg-ai-600 border-ai-600 text-white"
                  : "border-line dark:border-line-dark text-ink-soft dark:text-ink-dark/60 hover:border-ai-300"
              }`}
            >
              {opt.label}
            </button>
          );
        })}
      </div>
    </div>
  );

  return (
    <div className="space-y-4">
      {/* Live Mini Desktop Preview */}
      <div
        className="relative h-28 w-full rounded-lg border border-line dark:border-line-dark overflow-hidden"
        style={{
          backgroundColor:
            personalization.backgroundMode === "solid"
              ? effectiveSolidHex
              : resolvedTheme === "dark"
                ? "#15161A"
                : "#FAFAF9",
        }}
      >
        {activeWallpaper && personalization.backgroundMode !== "solid" && (
          <>
            <div
              className="absolute inset-0 transition-all duration-300"
              style={{
                backgroundImage: `url("${activeWallpaper.url}")`,
                ...fitStyle,
              }}
            />
            {overlayAlpha > 0 && (
              <div
                className="absolute inset-0"
                style={{ backgroundColor: `rgba(0, 0, 0, ${overlayAlpha})` }}
              />
            )}
          </>
        )}
        {/* Mini Kotoba UI chrome preview */}
        <div className="relative z-10 flex h-full">
          <div
            className="w-16 h-full border-r border-line/60 dark:border-line-dark/70 p-2 flex flex-col gap-1.5"
            style={{ backgroundColor: "var(--kotoba-sidebar-surface)" }}
          >
            <div className="h-2 w-8 rounded-sm bg-ai-600/80" />
            <div className="h-1.5 w-10 rounded-sm bg-ai-600/35" />
            <div className="h-1.5 w-9 rounded-sm bg-ink/15 dark:bg-white/15" />
            <div className="h-1.5 w-8 rounded-sm bg-ink/15 dark:bg-white/15" />
          </div>
          <div className="flex-1 p-3 flex flex-col justify-between">
            <div className="flex items-center justify-between">
              <div className="h-2.5 w-20 rounded-sm bg-ink/25 dark:bg-white/30" />
              <div className="h-4 w-4 rounded bg-paper/80 dark:bg-paper-dark/80 border border-line/60 dark:border-line-dark/60" />
            </div>
            <div
              className="h-11 rounded border border-line/70 dark:border-line-dark/70 p-2 flex items-center justify-between"
              style={{ backgroundColor: "var(--kotoba-surface)" }}
            >
              <div className="space-y-1">
                <div className="h-1.5 w-20 rounded-sm bg-ink/25 dark:bg-white/25" />
                <div className="h-1.5 w-14 rounded-sm bg-ink/15 dark:bg-white/15" />
              </div>
              <div className="h-4 w-10 rounded bg-ai-600" />
            </div>
          </div>
        </div>
      </div>

      {/* Mode Selector */}
      <div>
        <p className="text-xs font-medium text-ink dark:text-ink-dark mb-2">
          Personalize your background
        </p>
        <div className="grid grid-cols-3 gap-1.5">
          {modes.map(({ id, label, icon: Icon }) => {
            const active = personalization.backgroundMode === id;
            return (
              <button
                key={id}
                type="button"
                onClick={() => {
                  setFeedbackError(null);
                  updatePersonalization({ backgroundMode: id });
                }}
                className={`kotoba-btn focus-ring inline-flex items-center justify-center gap-1.5 text-xs font-medium rounded-md px-2.5 py-2 border ${
                  active
                    ? "bg-ai-600 border-ai-600 text-white"
                    : "border-line dark:border-line-dark text-ink-soft dark:text-ink-dark/60 hover:border-ai-300"
                }`}
              >
                <Icon size={13} className="kotoba-icon-lift" />
                {label}
              </button>
            );
          })}
        </div>
      </div>

      {(feedbackError || wallpaperMissingError) && (
        <div className="flex items-start gap-2 rounded-md border border-vermilion/40 bg-vermilion/10 px-3 py-2 text-xs text-vermilion">
          <AlertCircle size={14} className="shrink-0 mt-0.5" />
          <span>{feedbackError || wallpaperMissingError}</span>
        </div>
      )}

      {/* ─── Picture Mode ─────────────────────────────────────────────────────── */}
      {personalization.backgroundMode === "picture" && (
        <div className="space-y-3.5">
          <input
            ref={pictureInputRef}
            type="file"
            accept="image/jpeg,image/jpg,image/png,image/webp"
            onChange={handlePictureFile}
            className="hidden"
          />

          <div className="flex items-center justify-between gap-2 rounded-lg border border-line dark:border-line-dark p-3">
            <div className="min-w-0">
              <p className="text-xs font-medium text-ink dark:text-ink-dark truncate">
                {personalization.pictureMeta?.name ?? "ยังไม่ได้เลือกรูปพื้นหลัง"}
              </p>
              <p className="text-[11px] text-ink-soft dark:text-ink-dark/50">
                {personalization.pictureMeta
                  ? `${(personalization.pictureMeta.size / 1024).toFixed(0)} KB · JPG, PNG, WEBP`
                  : "รองรับ JPG, JPEG, PNG, WEBP (สูงสุด 10 MB)"}
              </p>
            </div>
            <div className="flex items-center gap-1.5 shrink-0">
              <button
                type="button"
                disabled={busy}
                onClick={() => pictureInputRef.current?.click()}
                className="kotoba-btn focus-ring inline-flex items-center gap-1.5 text-xs font-medium bg-ai-600 hover:bg-ai-700 text-white rounded px-3 py-1.5 disabled:opacity-50"
              >
                <Upload size={12} className="kotoba-icon-upload" />
                {personalization.pictureId ? "Change" : "Upload"}
              </button>
              {personalization.pictureId && (
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => void removePicture()}
                  className="kotoba-btn focus-ring inline-flex items-center gap-1 text-xs text-vermilion border border-vermilion/40 rounded px-2.5 py-1.5 hover:bg-vermilion/10 disabled:opacity-50"
                  aria-label="Remove background image"
                >
                  <Trash2 size={12} className="kotoba-icon-trash" /> Remove
                </button>
              )}
            </div>
          </div>

          {renderFitControls()}
          {renderOverlayControls()}
        </div>
      )}

      {/* ─── Solid Color Mode ─────────────────────────────────────────────────── */}
      {personalization.backgroundMode === "solid" && (
        <div className="space-y-3">
          <div className="flex items-center justify-between text-xs">
            <span className="text-ink-soft dark:text-ink-dark/60">
              Current background:{" "}
              <code className="font-mono text-ink dark:text-ink-dark">
                {personalization.solidColor ?? `${defaultSolidHex} (Theme Default)`}
              </code>
            </span>
            {personalization.solidColor !== null && (
              <button
                type="button"
                onClick={() => updatePersonalization({ solidColor: null })}
                className="focus-ring text-[11px] text-ai-700 dark:text-ai-200 hover:underline"
              >
                Use Theme Default
              </button>
            )}
          </div>

          <ColorPicker
            label="Solid background color"
            value={effectiveSolidHex}
            defaultValue={defaultSolidHex}
            presets={SOLID_COLOR_PRESETS}
            onChange={(hex) => updatePersonalization({ solidColor: hex })}
            onReset={() => updatePersonalization({ solidColor: null })}
          />
        </div>
      )}

      {/* ─── Slideshow Mode ───────────────────────────────────────────────────── */}
      {personalization.backgroundMode === "slideshow" && (
        <div className="space-y-3.5">
          <input
            ref={slideshowInputRef}
            type="file"
            multiple
            accept="image/jpeg,image/jpg,image/png,image/webp"
            onChange={handleSlideshowFiles}
            className="hidden"
          />

          <div className="flex items-center justify-between gap-2">
            <div>
              <p className="text-xs font-medium text-ink dark:text-ink-dark">
                Slideshow Images ({personalization.slideshowIds.length} / {MAX_SLIDESHOW_IMAGES})
              </p>
              <p className="text-[11px] text-ink-soft dark:text-ink-dark/50">
                รองรับหลายรูป (JPG, PNG, WEBP สูงสุด 10 MB/รูป)
              </p>
            </div>
            <button
              type="button"
              disabled={busy || personalization.slideshowIds.length >= MAX_SLIDESHOW_IMAGES}
              onClick={() => slideshowInputRef.current?.click()}
              className="kotoba-btn focus-ring inline-flex items-center gap-1.5 text-xs font-medium bg-ai-600 hover:bg-ai-700 text-white rounded px-3 py-1.5 disabled:opacity-50 shrink-0"
            >
              <Upload size={12} className="kotoba-icon-upload" /> Add Images
            </button>
          </div>

          {/* Playback controls */}
          {personalization.slideshowIds.length > 0 && (
            <div className="flex flex-wrap items-center gap-2 rounded-lg border border-line dark:border-line-dark p-2.5">
              <button
                type="button"
                onClick={() =>
                  updatePersonalization({ slideshowPaused: !personalization.slideshowPaused })
                }
                className="kotoba-btn focus-ring inline-flex items-center gap-1.5 text-xs font-medium border border-line dark:border-line-dark rounded px-2.5 py-1.5 text-ink dark:text-ink-dark hover:border-ai-300"
              >
                {personalization.slideshowPaused ? (
                  <Play size={12} className="kotoba-icon-lift" />
                ) : (
                  <Pause size={12} className="kotoba-icon-lift" />
                )}
                {personalization.slideshowPaused ? "Resume" : "Pause"}
              </button>

              {personalization.slideshowIds.length > 1 && (
                <button
                  type="button"
                  onClick={nextSlide}
                  className="kotoba-btn focus-ring inline-flex items-center gap-1.5 text-xs font-medium border border-line dark:border-line-dark rounded px-2.5 py-1.5 text-ink dark:text-ink-dark hover:border-ai-300"
                >
                  <SkipForward size={12} className="kotoba-arrow-nudge" /> Next
                </button>
              )}

              <span className="ml-auto text-[11px] font-mono text-ink-soft dark:text-ink-dark/50">
                Slide {personalization.slideshowCurrentIndex + 1} /{" "}
                {personalization.slideshowIds.length}
              </span>
            </div>
          )}

          {/* Thumbnails */}
          {personalization.slideshowIds.length > 0 ? (
            <div className="grid grid-cols-4 gap-2">
              {personalization.slideshowIds.map((id, idx) => {
                const isCurrent = idx === personalization.slideshowCurrentIndex;
                const url = thumbUrls[id];
                const meta = personalization.slideshowMetas[id];
                return (
                  <div
                    key={id}
                    className={`group relative aspect-video rounded-md overflow-hidden border transition-all ${
                      isCurrent
                        ? "border-ai-600 ring-2 ring-ai-500/40"
                        : "border-line dark:border-line-dark"
                    }`}
                  >
                    <button
                      type="button"
                      onClick={() => selectSlide(idx)}
                      title={meta?.name ?? `Image ${idx + 1}`}
                      className="focus-ring w-full h-full block bg-ink/5 dark:bg-white/5"
                    >
                      {url && (
                        // eslint-disable-next-line @next/next/no-img-element
                        <img
                          src={url}
                          alt={meta?.name ?? `Slideshow image ${idx + 1}`}
                          className="w-full h-full object-cover"
                        />
                      )}
                    </button>
                    <button
                      type="button"
                      onClick={() => void removeSlideshowImage(id)}
                      aria-label={`Remove ${meta?.name ?? `image ${idx + 1}`}`}
                      className="kotoba-btn focus-ring absolute top-1 right-1 w-5 h-5 rounded-full bg-black/65 text-white flex items-center justify-center opacity-85 hover:opacity-100 hover:bg-vermilion"
                    >
                      <X size={11} className="kotoba-icon-close" />
                    </button>
                  </div>
                );
              })}
            </div>
          ) : (
            <div className="rounded-lg border border-dashed border-line dark:border-line-dark p-4 text-center text-xs text-ink-soft dark:text-ink-dark/50">
              ยังไม่มีรูปในสไลด์โชว์ กด &ldquo;Add Images&rdquo; เพื่อเพิ่มรูปภาพ
            </div>
          )}

          {/* Interval + Playback Order */}
          <div className="grid grid-cols-2 gap-2.5">
            <div>
              <label
                htmlFor="kotoba-slideshow-interval"
                className="block text-xs font-medium text-ink dark:text-ink-dark mb-1.5"
              >
                Change picture every
              </label>
              <select
                id="kotoba-slideshow-interval"
                value={personalization.slideshowIntervalMinutes}
                onChange={(e) =>
                  updatePersonalization({
                    slideshowIntervalMinutes: Number(e.target.value) as SlideshowIntervalMinutes,
                  })
                }
                className="focus-ring w-full text-xs rounded border border-line dark:border-line-dark bg-paper dark:bg-paper-dark text-ink dark:text-ink-dark px-2.5 py-1.5"
              >
                {SLIDESHOW_INTERVAL_OPTIONS.map((opt) => (
                  <option key={opt.value} value={opt.value}>
                    {opt.label}
                  </option>
                ))}
              </select>
            </div>

            <div>
              <span className="block text-xs font-medium text-ink dark:text-ink-dark mb-1.5">
                Playback order
              </span>
              <div className="grid grid-cols-2 gap-1">
                <button
                  type="button"
                  onClick={() => updatePersonalization({ slideshowOrder: "sequential" })}
                  className={`kotoba-btn focus-ring inline-flex items-center justify-center gap-1 text-xs font-medium rounded px-2 py-1.5 border ${
                    personalization.slideshowOrder === "sequential"
                      ? "bg-ai-600 border-ai-600 text-white"
                      : "border-line dark:border-line-dark text-ink-soft dark:text-ink-dark/60 hover:border-ai-300"
                  }`}
                >
                  <ListOrdered size={12} className="kotoba-icon-lift" /> Order
                </button>
                <button
                  type="button"
                  onClick={() => updatePersonalization({ slideshowOrder: "random" })}
                  className={`kotoba-btn focus-ring inline-flex items-center justify-center gap-1 text-xs font-medium rounded px-2 py-1.5 border ${
                    personalization.slideshowOrder === "random"
                      ? "bg-ai-600 border-ai-600 text-white"
                      : "border-line dark:border-line-dark text-ink-soft dark:text-ink-dark/60 hover:border-ai-300"
                  }`}
                >
                  <Shuffle size={12} className="kotoba-icon-shuffle" /> Shuffle
                </button>
              </div>
            </div>
          </div>

          {renderFitControls()}
          {renderOverlayControls()}
        </div>
      )}
    </div>
  );
}
