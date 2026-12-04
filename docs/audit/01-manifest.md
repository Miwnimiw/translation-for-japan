# 01 — Repository Manifest & 100% Coverage Proof

- **Commit:** `d89b99661c8683ab11ecb665efddfe40c50a4989` (`d89b996`)
- **Working tree (pre-audit):** clean (`git status --short` empty before creating `docs/audit/`)
- **Date:** `2026-12-02`
- **Package:** `kotoba-japanese-english-translator@1.0.1`
- **Source of inventory:** `git ls-files -co --exclude-standard` (80 total entries; all tracked in git).

## Complete File Manifest (80 Files)

| # | Path | Class | LOC | Role | Key Exports / Symbols | Internal Imports | Read |
|---:|---|---|---:|---|---|---|---|
| 1 | `.env.local.example` | OTHER | — | Env template file (excluded per Hard Rule 2) | — | — | SKIPPED(hard rule 2: .env* excluded) |
| 2 | `.eslintrc.json` | CONFIG | 4 | ESLint config extending `next/core-web-vitals` | `extends` | — | FULL |
| 3 | `.gitignore` | CONFIG | 40 | Git ignore rules for deps, builds, partial `.env*`, profile data | Ignore globs | — | FULL |
| 4 | `README.md` | DOCS | 163 | Pre-Electron project setup, API overview, manual test checklist | Docs §1-6 | — | FULL |
| 5 | `app/api/ocr/route.ts` | SOURCE | 151 | `POST /api/ocr` multipart validation, Base64 conversion, Gemini OCR | `runtime`, `POST` | `@/lib/gemini` | FULL |
| 6 | `app/api/status/route.ts` | SOURCE | 48 | `GET /api/status` connectivity probe (cached/forced) | `runtime`, `dynamic`, `GET` | `@/lib/gemini` | FULL |
| 7 | `app/api/translate/route.ts` | SOURCE | 146 | `POST /api/translate` Zod validation + translation/vocabulary dispatch | `runtime`, `POST` | `@/lib/gemini`, `@/lib/schemas` | FULL |
| 8 | `app/flashcards/page.tsx` | SOURCE | 211 | Flashcard deck review UI (filter, shuffle, flip, furigana, known) | default `FlashcardsPage` | `@/components/FlashcardView`, `@/lib/types`, `@/lib/storage` | FULL |
| 9 | `app/globals.css` | SOURCE | 157 | Tailwind directives, `--kotoba-*` theme/wallpaper/blur tokens, animations | `--kotoba-*`, `.focus-ring`, `.kotoba-*-surface`, `.animate-flip` | — | FULL |
| 10 | `app/layout.tsx` | SOURCE | 89 | Root App Router layout, Google fonts, pre-paint bootstrap script, shell | `metadata`, default `RootLayout`, `themeBootstrapScript` | `./globals.css`, `@/components/Sidebar`, `@/components/ElectronNavigator`, `@/components/SettingsPopover`, `@/components/PersonalizationProvider`, `@/components/GlobalWallpaperLayer` | FULL |
| 11 | `app/ocr/page.tsx` | SOURCE | 1109 | Text Extractor / OCR page (Electron capture, browser capture, upload, direct translate) | default `OcrPage`, `LanguagesIcon` | `@/components/ScreenRegionSelector`, `@/components/OcrResultModal`, `@/components/ResultCard`, `@/lib/types`, `@/lib/storage`, `@/lib/id`, `@/lib/schemas` | FULL |
| 12 | `app/page.tsx` | SOURCE | 118 | Home dashboard (vocab/flashcard stats, quick links, recent 5 entries) | default `DashboardPage`, `StatCard` | `@/lib/types`, `@/lib/storage` | FULL |
| 13 | `app/saved/page.tsx` | SOURCE | 626 | Saved translations archive (search, filter, edit, delete, deep analysis modal) | default `SavedTextPage` | `@/components/ResultCard`, `@/lib/types`, `@/lib/storage`, `@/lib/id` | FULL |
| 14 | `app/settings/page.tsx` | SOURCE | 11 | Standalone `/settings` wrapper around `SettingsPanel` (`mode="page"`) | default `SettingsPage` | `@/components/SettingsPanel` | FULL |
| 15 | `app/translation/page.tsx` | SOURCE | 863 | Two-phase JP/EN→Thai translation, 3-sentence context, deep vocab, save/cards | default `TranslationPage` | `@/components/ResultCard`, `@/components/SaveModal`, `@/lib/types`, `@/lib/storage`, `@/lib/id`, `@/lib/schemas` | FULL |
| 16 | `components/ElectronNavigator.tsx` | SOURCE | 29 | Subscribes to `electronAPI.onNavigateTo` and calls `router.push` | default `ElectronNavigator` | — | FULL |
| 17 | `components/FlashcardView.tsx` | SOURCE | 75 | Interactive flippable flashcard display with optional Japanese furigana | default `FlashcardView` | `@/lib/types` | FULL |
| 18 | `components/GlobalWallpaperLayer.tsx` | SOURCE | 150 | Fixed `z-0` full-viewport wallpaper (dual-slot crossfade, solid, dark overlay) | default `GlobalWallpaperLayer` | `@/hooks/usePersonalization`, `@/lib/personalization` | FULL |
| 19 | `components/OcrResultModal.tsx` | SOURCE | 127 | Editable post-OCR modal (copy, capture again, cancel, confirm→translate) | default `OcrResultModal` | — | FULL |
| 20 | `components/PersonalizationProvider.tsx` | SOURCE | 524 | Global personalization & theme context, IDB blob loader, URL revoker, slideshow timer | `ActiveWallpaperAsset`, `PersonalizationContextValue`, `PersonalizationProvider`, `usePersonalizationContext` | `@/lib/types`, `@/lib/storage`, `@/lib/personalization`, `@/lib/personalization-storage` | FULL |
| 21 | `components/ResultCard.tsx` | SOURCE | 252 | Vocabulary/grammar/kanji breakdown display with copy & save actions | default `ResultCard` | `@/lib/types` | FULL |
| 22 | `components/SaveModal.tsx` | SOURCE | 62 | Unreachable post-translation modal (Save Text / Flashcard / Reject) | default `SaveModal` | — | FULL |
| 23 | `components/ScreenRegionSelector.tsx` | SOURCE | 369 | Browser-path fullscreen canvas crop selector (`getDisplayMedia` capture) | default `ScreenRegionSelector` | — | FULL |
| 24 | `components/SettingsPanel.tsx` | SOURCE | 403 | Shared Settings body: language, personalization, API status/DPAPI key, desktop info, clear | default `SettingsPanel` | `@/lib/types`, `@/lib/storage`, `./settings/PersonalizationPanel` | FULL |
| 25 | `components/SettingsPopover.tsx` | SOURCE | 198 | Global top-right gear button & animated floating dialog for `SettingsPanel` | default `SettingsPopover` | `./SettingsPanel` | FULL |
| 26 | `components/Sidebar.tsx` | SOURCE | 83 | Fixed desktop left sidebar & mobile bottom nav for 5 core routes | default `Sidebar` | — | FULL |
| 27 | `components/settings/BackgroundSettings.tsx` | SOURCE | 596 | Background personalization tab (live preview, picture, solid, slideshow, fit, overlay) | default `BackgroundSettings` | `@/hooks/usePersonalization`, `@/lib/personalization`, `@/lib/personalization-storage`, `./ColorPicker` | FULL |
| 28 | `components/settings/ColorPicker.tsx` | SOURCE | 221 | Reusable swatch + native color + HEX + RGB picker with Reset | default `ColorPicker` | `@/lib/personalization` | FULL |
| 29 | `components/settings/ColorSettings.tsx` | SOURCE | 99 | Colors tab (Light/Dark/System, Transparency switch, Accent `ColorPicker`) | default `ColorSettings` | `@/lib/types`, `@/hooks/usePersonalization`, `@/lib/personalization`, `./ColorPicker` | FULL |
| 30 | `components/settings/PersonalizationPanel.tsx` | SOURCE | 133 | Tabbed Background/Colors personalization container + confirmed Reset | default `PersonalizationPanel` | `@/hooks/usePersonalization`, `./BackgroundSettings`, `./ColorSettings` | FULL |
| 31 | `electron-builder.json` | CONFIG | 98 | Packaging config: ASAR allowlist, standalone `extraResources`, NSIS/Portable/DMG | JSON config | — | FULL |
| 32 | `electron/dist/main.js` | GENERATED | — | Compiled JS from `electron/main.ts` (tracked in git) | — | — | SKIPPED(generated TS output) |
| 33 | `electron/dist/main.js.map` | GENERATED | — | Source map for `electron/dist/main.js` | — | — | SKIPPED(generated source map) |
| 34 | `electron/dist/overlay-preload.js` | GENERATED | — | Compiled JS from `electron/overlay-preload.ts` | — | — | SKIPPED(generated TS output) |
| 35 | `electron/dist/overlay-preload.js.map` | GENERATED | — | Source map for `electron/dist/overlay-preload.js` | — | — | SKIPPED(generated source map) |
| 36 | `electron/dist/preload.js` | GENERATED | — | Compiled JS from `electron/preload.ts` | — | — | SKIPPED(generated TS output) |
| 37 | `electron/dist/preload.js.map` | GENERATED | — | Source map for `electron/dist/preload.js` | — | — | SKIPPED(generated source map) |
| 38 | `electron/dist/user-data.js` | GENERATED | — | Compiled JS from `electron/user-data.ts` | — | — | SKIPPED(generated TS output) |
| 39 | `electron/dist/user-data.js.map` | GENERATED | — | Source map for `electron/dist/user-data.js` | — | — | SKIPPED(generated source map) |
| 40 | `electron/icons/icon.ico` | ASSET | — | Windows multi-size app/installer icon | — | — | SKIPPED(binary asset) |
| 41 | `electron/icons/icon.png` | ASSET | — | 256×256 PNG app & tray icon | — | — | SKIPPED(binary asset) |
| 42 | `electron/main.ts` | SOURCE | 874 | Electron main process: lifecycle, Next fork, tray, `Ctrl+Shift+E` overlay, IPC, DPAPI | `triggerScreenCapture`, `setupIPC`, `startNextServer`, `createMainWindow`, `registerShortcut` | `./user-data` | FULL |
| 43 | `electron/overlay-preload.ts` | SOURCE | 23 | Overlay preload exposing `window.overlayAPI` (`sendRegion`, `cancel`, `onScreenshotReady`) | `window.overlayAPI` | — | FULL |
| 44 | `electron/overlay.html` | SOURCE | 333 | Capture overlay UI: PNG decode, canvas draw, drag rect, confirm button/Enter, crop PNG | Inline `<script>` handlers | — | FULL |
| 45 | `electron/preload.ts` | SOURCE | 116 | Main renderer preload exposing 16 `window.electronAPI` IPC wrappers + `isElectron` | `window.electronAPI` | — | FULL |
| 46 | `electron/tsconfig.json` | CONFIG | 18 | Electron TS config (ES2020, CommonJS, `strict: true`, `outDir: "dist"`, `sourceMap: true`) | JSON config | — | FULL |
| 47 | `electron/user-data.ts` | SOURCE | 536 | Profile isolation resolver (`Dev`/`Preview`/`Prod`/`Portable`/`Smoke`) + verified migration | `resolveUserDataConfig`, `runSafeMigration`, `writeProfileMetadata`, `isWritableDirectory`, `isSafeTemporarySmokeProfilePath`, `ProfileConflictError` | — | FULL |
| 48 | `hooks/usePersonalization.ts` | SOURCE | 7 | Re-export hook wrapping `usePersonalizationContext()` | `usePersonalization` | `@/components/PersonalizationProvider` | FULL |
| 49 | `lib/gemini-rate-limiter.ts` | SOURCE | 1732 | Process-local RPM/TPM/RPD windows, adaptive cooldown, PNG/JPEG/WEBP parser, token estimator | `readQuotaConfig`, `resolveQuotaPartition`, `parseImageDimensions`, `estimateImageInputTokensFromDimensions`, `estimateTaskTokenBudget`, `tryReserveRateBudget`, `peekRateLimiterDiagnostics` | — | FULL |
| 50 | `lib/gemini.ts` | SOURCE | 4528 | Gemini SDK client, LRU caches, dedupe, FIFO queue, retries, error classifier, OCR/Translate/Status | `GEMINI_MODEL`, `extractTextFromImage`, `translateCore`, `translateText`, `checkGeminiStatus`, `classifyGeminiError`, `getGeminiModel`, `getReadOnlyGeminiTelemetry` | `./types`, `./schemas`, `./gemini-rate-limiter` | FULL |
| 51 | `lib/id.ts` | SOURCE | 8 | Prefixed ID generator (`crypto.randomUUID` + timestamp fallback) | `generateId` | — | FULL |
| 52 | `lib/personalization-storage.ts` | SOURCE | 185 | `localStorage` personalization settings + IndexedDB (`kotoba-personalization-db`) image blobs | `loadPersonalizationSettings`, `savePersonalizationSettings`, `clearPersonalizationStorageKey`, `saveImageBlob`, `getImageBlob`, `deleteImageBlob`, `deleteImageBlobs`, `clearAllPersonalizationImages` | `./personalization`, `./id` | FULL |
| 53 | `lib/personalization.ts` | SOURCE | 556 | Personalization schema, color/WCAG palette math, file/settings validators, DOM token applier | `PERSONALIZATION_STORAGE_KEY`, `DEFAULT_PERSONALIZATION_SETTINGS`, `normalizeHex`, `generateAccentPalette`, `validatePersonalizationSettings`, `validateImageFile`, `applyPersonalizationToDocument` | `./types` | FULL |
| 54 | `lib/schemas.ts` | SOURCE | 170 | Zod v4 request/response schemas & length/context constants for `/api/translate` | `TranslationRequestSchema`, `ModelTranslationOutputSchema`, `VocabularyResultSchema`, `TranslationDataSchema`, `MAX_*` | — | FULL |
| 55 | `lib/storage.ts` | SOURCE | 530 | `localStorage` CRUD, persistent LRU translation cache (`kotoba.translationCache.v1`), Saved Text fill-empty-only dedupe & Flashcard homograph dedupe *(Status: Implemented · Committed · Tested · Audited; legacy `findLocalTranslation` / `saveCachedTranslation` / `getCachedTranslations` removed in `cc63d04` & `fa1caa6`; see `docs/audit/duplicate-detection-progress.md`)* | `getCachedTranslation`, `setCachedTranslation`, `clearTranslationCache`, `findLocalDeepAnalysis`, `getVocabulary`, `saveVocabulary`, `getSavedTexts`, `saveSavedText`, `getFlashcards`, `addFlashcard`, `getSettings`, `saveSettings`, `clearAllData` | `./types`, `./translation-cache` | FULL |
| 56 | `lib/types.ts` | SOURCE | 92 | Core domain interfaces (`TranslationResult`, `VocabularyEntry`, `SavedTextEntry`, `FlashcardEntry`, `AppSettings`, `ThemeMode`) | All core domain types | — | FULL |
| 57 | `next.config.mjs` | CONFIG | 14 | Next.js config (`reactStrictMode: true`, `output: "standalone"`) | default `nextConfig` | — | FULL |
| 58 | `package-lock.json` | GENERATED | — | Root npm lockfile | — | — | SKIPPED(npm lockfile) |
| 59 | `package.json` | CONFIG | 42 | Manifest (`1.0.1`), dependencies, build/Electron/dist scripts | `scripts`, `dependencies`, `devDependencies` | — | FULL |
| 60 | `postcss.config.mjs` | CONFIG | 8 | PostCSS plugins (`tailwindcss`, `autoprefixer`) | default `config` | — | FULL |
| 61 | `scripts/collect-release.mjs` | SOURCE | 47 | Purges forbidden files from `release/` & copies `Kotoba-Setup.exe`/`Kotoba-Portable.exe` | CLI script | — | FULL |
| 62 | `scripts/launch-electron-sanitized.cjs` | SOURCE | 399 | Strips `ELECTRON_RUN_AS_NODE`, manages hardened temp smoke-profile lifecycle, spawns Electron | `isSmokeTestInvocation`, `createOwnedSmokeProfileDir`, `validateOwnedSmokeProfileDir`, `removeOwnedSmokeProfileDir` | — | FULL |
| 63 | `scripts/make-icon.ps1` | SOURCE | 107 | PowerShell/.NET icon generator for `electron/icons/icon.png` & `icon.ico` | `New-KotobaBitmap`, `Get-PngBytes`, `Get-DibBytes` | — | FULL |
| 64 | `scripts/prepare-standalone.mjs` | SOURCE | 70 | Copies `.next/static` & `public/` into `.next/standalone`, strips `.env*` & forbidden profile/key files | `copyDir`, `stripForbidden` | — | FULL |
| 65 | `tailwind.config.ts` | CONFIG | 53 | Tailwind theme tokens (`paper`, `ink`, CSS-var `ai.{50..700}`, `vermilion`, `line`, fonts) | default `config` | — | FULL |
| 66 | `tsconfig.json` | CONFIG | 21 | Root TS config (`strict: true`, `bundler`, `@/*`, excludes `vite-project`/`dist-electron`/`release`) | JSON config | — | FULL |
| 67 | `types/electron.d.ts` | SOURCE | 102 | Ambient TS declarations for `window.electronAPI`, `DesktopStatus`, `DesktopKeyResult` | `DesktopStatus`, `DesktopKeyResult`, `ElectronAPI` | — | FULL |
| 68 | `vite-project/.gitignore` | CONFIG | 24 | Default Vite template `.gitignore` | Ignore globs | — | FULL |
| 69 | `vite-project/index.html` | SOURCE | 13 | Default Vite template HTML shell | `#app` | `/src/main.ts`, `/favicon.svg` | FULL |
| 70 | `vite-project/package-lock.json` | GENERATED | — | Unused Vite sub-project lockfile | — | — | SKIPPED(npm lockfile) |
| 71 | `vite-project/package.json` | CONFIG | 15 | Unused Vite 8 / TS 7 starter manifest | `dev`, `build`, `preview` | — | FULL |
| 72 | `vite-project/public/favicon.svg` | ASSET | — | Default Vite favicon SVG | — | — | SKIPPED(SVG asset) |
| 73 | `vite-project/public/icons.svg` | ASSET | — | Default Vite icons sprite SVG | — | — | SKIPPED(SVG asset) |
| 74 | `vite-project/src/assets/hero.png` | ASSET | — | Default Vite hero PNG | — | — | SKIPPED(binary asset) |
| 75 | `vite-project/src/assets/typescript.svg` | ASSET | — | Default Vite TypeScript SVG | — | — | SKIPPED(SVG asset) |
| 76 | `vite-project/src/assets/vite.svg` | ASSET | — | Default Vite logo SVG | — | — | SKIPPED(SVG asset) |
| 77 | `vite-project/src/counter.ts` | SOURCE | 9 | Default Vite counter demo | `setupCounter` | — | FULL |
| 78 | `vite-project/src/main.ts` | SOURCE | 60 | Default Vite starter entry | — | `./style.css`, `./counter.ts`, `./assets/*` | FULL |
| 79 | `vite-project/src/style.css` | SOURCE | 296 | Default Vite starter CSS | — | — | FULL |
| 80 | `vite-project/tsconfig.json` | CONFIG | 24 | Default Vite TS config | JSON config | — | FULL |

---

## Function-Level Maps for Files > 500 LOC (9 Files)

### 1. `lib/gemini.ts` (4,528 LOC) — see full breakdown in `03-ocr-gemini-pipeline.md §Function Map`
- `L1-105`: Imports, re-exports, core constants (`GEMINI_MODEL`, timeouts, concurrency/queue/retry ceilings).
- `L106-888`: Error classes, telemetry/diagnostics types, `BoundedDiagnosticEventBuffer` (`L809-862`), global state declarations.
- `L890-1448`: Initializers, `BoundedLruCache` (`L1196-1271`), `getRuntimeState()` + safe in-place HMR migration (`L1356-1422`), usage recording.
- `L1450-1965`: Read-only telemetry builders (`getReadOnlyGeminiTelemetry` `L1694-1885`, `getGeminiTelemetry` `L1887-1907`), `normalizeServerText`, `getApiKeyFingerprint`, `createDeterministicKey`, error predicates.
- `L1966-2685`: Google RPC `RetryInfo`/`ErrorInfo`/`QuotaFailure` parsers, `classifyGeminiError` (`L2338-2611`), `logGeminiError`, backoff math.
- `L2686-3360`: Concurrency slot queue (`drainWaitQueue`, `releaseSlot`, `enqueueRateAwareConcurrencyWaiter` `L2734-2914`), `acquireRateBudgetAndSlot` (`L3011-3140`), `runWithConcurrencyAndRetry` (`L3142-3360`).
- `L3362-3715`: `recordTerminalRequestOutcome`, `runInFlightDeduplicated` (`L3479-3639`), `executeSmartGeminiTask` (`L3641-3715`).
- `L3717-3834`: `getClient`, `getGeminiModel`, `withTimeout`, `resolveRequestOptions`, `normalizeContextList`.
- `L3835-3995`: Phase 1 translation prompt/schema & `translateCore` (`L3896-3995`).
- `L3997-4234`: Phase 2 vocabulary prompt/schema, `parseVocabModelJson`, `translateText` (`L4175-4234`).
- `L4236-4310`: Phase 3 OCR: `OCR_SYSTEM_PROMPT` (`L4240-4249`), `extractTextFromImage` (`L4251-4310`).
- `L4312-4528`: `classifyStatusFailure`, `checkGeminiStatus` (`L4377-4528`).

### 2. `lib/gemini-rate-limiter.ts` (1,732 LOC)
- `L1-264`: Constants (`RPM/TPM/RPD_WINDOW_MS`, `GEMINI_IMAGE_TILE_TOKENS=258`, `GEMINI_SMALL_IMAGE_MAX_EDGE_PX=384`, `DEFAULT_OCR_FALLBACK_IMAGE_TOKENS=1548`), interfaces, `InvalidQuotaConfigError`.
- `L265-360`: Pacific timezone day-key & DST-safe midnight calculator (`getPacificDayKey`, `msUntilNextPacificMidnight`).
- `L362-604`: Counter/partition initializers, `createInitialRateLimiterStore`, `ensureRateLimiterStoreInPlace`.
- `L606-705`: Env config parsers (`readQuotaConfig`, `readQuotaConfigSafe`), `resolveQuotaPartition`.
- `L706-830`: Zero-dependency `parseImageDimensions` (PNG IHDR, WEBP VP8X/VP8L/VP8, JPEG SOF).
- `L832-958`: `estimateTextTokens`, `estimateImageInputTokensFromDimensions`, `estimateTaskTokenBudget`.
- `L960-1337`: Sliding-window pruning, idle partition eviction, `inspectRateLimitAvailability`, `tryReserveRateBudget` (atomic RPM/RPD/TPM reservation + reconciliation).
- `L1339-1480`: Wait/rejection recorders, `recordTransientRateLimitCooldownWithMeta`, `recordPartitionOutboundSuccess`.
- `L1482-1732`: Pure read-only diagnostics (`computePartitionMetricsReadOnly`, `peekRateLimiterDiagnostics`, `getRateLimiterTelemetrySnapshot`).

### 3. `app/ocr/page.tsx` (1,109 LOC)
- `L29-72`: State (`mode`, `text`, `screenCanvas`, `isCapturingScreen`, `isOcrLoading`, `ocrError`, `modalText`, upload & direct-translate states) & Electron detection.
- `L77-163`: Canvas resource cleanup (`releaseCanvasResource`, `clearScreenCanvas`), unmount abort guard, `beginOcrRequest`/`isCurrentOcrRequest`/`cancelActiveOcrRequest`.
- `L165-261`: `startScreenCapture` (Electron `triggerCapture()` vs browser `getDisplayMedia` video-frame grab).
- `L269-346`: Electron IPC `useEffect` (`processPendingCapture` → `consumePendingOcrImage` → `fetch(dataURL)` → `Blob` → `FormData` → `/api/ocr`, `onOcrImageReady`, `onCaptureError`).
- `L352-372`: Window `keydown` listener for `Ctrl+Shift+E`.
- `L378-438`: `handleRegionSelected` (browser `ScreenRegionSelector` cropped canvas → PNG blob → `/api/ocr`).
- `L444-462`: `OcrResultModal` handlers (`handleModalConfirm` → `sessionStorage` + `/translation`, `handleModalCaptureAgain`, `handleModalCancel`).
- `L468-547`: Image upload validation (`<=8 MB`, MIME), object-URL preview lifecycle, `handleExtractFromUploadedImage`.
- `L553-703`: Direct translate on `/ocr` (`runDirectTranslate`), `handleCopy`, `handleSaveText`, `handleAddFlashcard`.
- `L705-1109`: JSX UI (capture banner, mode tabs, guide/upload views, loading/error banners, editable textarea, direct translation result, `ScreenRegionSelector`, `OcrResultModal`, `LanguagesIcon`).

### 4. `electron/main.ts` (874 LOC) — see full map in `04-electron-shell-ipc-packaging.md §electron/main.ts`
- `L1-155`: Env/profile resolution, single-instance lock, state vars, desktop `settings.json` load/save.
- `L157-230`: DPAPI key read/write (`safeStorage`), dev-only `.env.local` reader, `resolveApiKey`, server file logger.
- `L232-352`: Next.js standalone server fork (`utilityProcess.fork`), port probe, `waitForUrl`, `startNextServer`/`stopNextServer`/`restartNextServer`.
- `L354-463`: `createMainWindow`, `showMainWindow`, `bootApp` retry loop.
- `L465-511`: `createTray`, `registerShortcut`.
- `L513-626`: `restoreAfterCapture`, `notifyCaptureError`, `triggerScreenCapture`, `deliverPendingOcrImage`.
- `L628-764`: `fromApp`, `fromOverlay`, `getDesktopStatus`, `setupIPC` (all 17 IPC channels).
- `L766-874`: `cleanupSmokeProfile`, `quitApp`, `app.whenReady` + smoke-test runner + quit handlers.

### 5. `app/translation/page.tsx` (863 LOC)
- `L49-131`: State/refs, unmount abort, hydration (`defaultLanguage`, `kotoba.sessionContext.v1`, `kotoba.pendingTranslateText`).
- `L133-195`: Session context append/clear, request cancellation helpers, selection helper.
- `L197-329`: `runTranslate` (local cache check when no active context else `POST /api/translate`), JP/EN button handlers, IME-safe `Enter` handler.
- `L331-437`: Saved-text backfill & `runDeepVocabularyExplanation` (`task: "vocabulary"`).
- `L439-613`: Clear, copy, `handleSaveText`, `handleAddFlashcardFromTranslation`, `handleSaveVocabResult`, `handleAddFlashcardFromVocabResult`.
- `L615-863`: JSX workspace, Phase 1 output card, Phase 2 `ResultCard`, unreachable `SaveModal`.

### 6. `app/saved/page.tsx` (626 LOC)
- `L23-108`: State/refs, unmount abort, `filtered` memo, `handleDelete`, `startEdit`/`saveEdit`, `handleCopy`.
- `L110-254`: `handleAddFlashcard`, `openEntry` derived state, `handleDeepAnalysis` (`POST /api/translate` `task: "vocabulary"`).
- `L256-311`: `handleDeepAnalysisSaveVocab`, `handleDeepAnalysisAddFlashcard`.
- `L313-626`: Search/filter UI, list + inline edit, detail modal, delete confirmation dialog.

### 7. `components/settings/BackgroundSettings.tsx` (596 LOC)
- `L34-141`: State/refs, slideshow thumbnail IndexedDB loader & unmount revoker, picture/slideshow file input handlers.
- `L143-238`: Derived preview values, `renderOverlayControls`, `renderFitControls`.
- `L240-595`: Live mini preview, mode switcher, Picture/Solid/Slideshow panels.

### 8. `lib/personalization.ts` (556 LOC)
- `L3-128`: Schema/types, defaults, upload caps (`10 MB`, `24` slides), presets.
- `L136-272`: Hex/RGB conversion, WCAG luminance/contrast, `generateAccentPalette`.
- `L274-457`: `validateThemeMode`, `validatePersonalizationSettings`, `validateImageFile`, `resolveTheme`, `getBackgroundCssFit`.
- `L463-556`: `applyPersonalizationToDocument` (DOM custom properties + `data-*` attributes).

### 9. `electron/user-data.ts` (536 LOC)
- `L1-158`: Profile types, `ProfileConflictError`, path normalization, `isSafeTemporarySmokeProfilePath`, `isWritableDirectory`.
- `L170-317`: `resolveUserDataConfig` (explicit override → smoke → portable → production/dev/preview).
- `L322-536`: `hasExistingProfileData`, `hasVerifiedLegacyProductionMetadata`, `verifyCopiedDirectory`, `runSafeMigration`, `writeProfileMetadata`.

### 10. `components/PersonalizationProvider.tsx` (524 LOC)
- `L35-133`: Context types, URL revocation timer management, hydration, `prefers-color-scheme` listener.
- `L135-217`: `activeImageId` memo, IndexedDB active blob loader, DOM applier effect.
- `L219-472`: Settings/theme updaters, slideshow timer/controls, `uploadPicture`, `removePicture`, `addSlideshowImages`, `removeSlideshowImage`, `resetPersonalization`.
- `L474-524`: Memoized context value + `usePersonalizationContext`.

*(Note: 10 files exceed 500 LOC; all 10 are mapped above.)*

---

## Coverage Reconciliation

| Category | Count |
|---|---:|
| Total files (`git ls-files -co --exclude-standard`) | **80** |
| Read `FULL` (SOURCE: 46, CONFIG: 15, DOCS: 1) | **62** |
| `SKIPPED` — Hard Rule 2 (`.env.local.example`) | **1** |
| `SKIPPED` — GENERATED (`electron/dist/*`: 8, lockfiles: 2) | **10** |
| `SKIPPED` — ASSET (`electron/icons/*`: 2, `vite-project` SVG/PNG: 5) | **7** |
| **Total reconciled (`62 + 1 + 10 + 7`)** | **80** ✓ |
