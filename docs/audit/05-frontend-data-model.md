# 05 — Frontend, Client Data Model & Tooling

- **Commit:** `d89b99661c8683ab11ecb665efddfe40c50a4989` (`d89b996`)
- **Working tree (pre-audit):** clean (`git status --short` empty before creating `docs/audit/`)
- **Date:** `2026-12-02`
- **Package:** `kotoba-japanese-english-translator@1.0.1`

---

## 1. Route & Page Map (`app/**`)

| Route | File (LOC) | Purpose | Key Components & State | Coupling to OCR / Text Extractor |
|---|---|---|---|---|
| Root Layout | `app/layout.tsx` (89) | Fonts (`Inter`, `Noto Sans JP`, `Noto Serif JP`), inline pre-paint `themeBootstrapScript` (`L28-68`), global shell | `PersonalizationProvider`, `GlobalWallpaperLayer`, `Sidebar`, `ElectronNavigator`, `SettingsPopover` | Mounts `ElectronNavigator` (routes Electron captures to `/ocr`, `L81`) and `SettingsPopover` (auto-closes on route change to `/ocr`). |
| `/` | `app/page.tsx` (118) | Home dashboard: vocab/flashcard stat cards, quick action links, latest 5 vocab items | Internal `StatCard`; state `vocab`, `cards` (`L10-16`) | None beyond global shell. |
| `/translation` | `app/translation/page.tsx` (863) | Phase 1 fast JP/EN→Thai translation + 3-sentence context buffer + Phase 2 deep vocabulary/grammar analysis + Save/Flashcards | `ResultCard`, unreachable `SaveModal`; state `text`, `language`, `sessionContext`, `contextMode` (default `true`), `translation`, `vocabResult`, abort refs (`L50-80`) | Consumes & deletes `sessionStorage["kotoba.pendingTranslateText"]` on mount (`L125-129`) written by `/ocr` `handleModalConfirm`. |
| `/ocr` | `app/ocr/page.tsx` (1,109) | Text Extractor / OCR workspace (Electron capture, browser `getDisplayMedia`, file upload, manual edit, direct JP/EN translation) | `ScreenRegionSelector`, `OcrResultModal`, unused `ResultCard` import (`L21`); state `mode`, `text`, `screenCanvas`, `isOcrLoading`, `ocrError`, `modalText`, `imageFile` | Core OCR UI (see `02-text-extractor-flow.md §7`). |
| `/saved` | `app/saved/page.tsx` (626) | Searchable/filterable archive of `SavedTextEntry`, inline edit, delete confirm, flashcard creation, detail modal with deep analysis | `ResultCard`; state `entries`, `query`, `langFilter`, `openId`, `editingId`, deep-analysis state & abort refs (`L24-41`) | None directly (shares `ResultCard` & `lib/storage.ts`). |
| `/flashcards` | `app/flashcards/page.tsx` (211) | Flashcard review deck with language filter, Fisher-Yates shuffle, progress bar, flip/furigana/known/delete | `FlashcardView`; state `all`, `order`, `category`, `index`, `flipped`, `showFurigana` (`L30-35`) | None directly. |
| `/settings` | `app/settings/page.tsx` (11) | Standalone settings page route | `SettingsPanel` (`mode="page"`, `L8`) | Displays Electron `Text Extractor Shortcut` + conflict badge (`SettingsPanel.tsx:300-314`). |

---

## 2. Components Catalog (`components/**`)

| Component | File | Props | Used By |
|---|---|---|---|
| `ElectronNavigator` | `components/ElectronNavigator.tsx:14` | None | `app/layout.tsx:81` |
| `FlashcardView` | `components/FlashcardView.tsx:12` | `card: FlashcardEntry`, `flipped: boolean`, `showFurigana: boolean`, `onFlip: () => void` | `app/flashcards/page.tsx:146-151` |
| `GlobalWallpaperLayer` | `components/GlobalWallpaperLayer.tsx:22` | None | `app/layout.tsx:78` |
| `OcrResultModal` | `components/OcrResultModal.tsx:13` | `initialText: string`, `onConfirm(finalText)`, `onCaptureAgain()`, `onCancel()` | `app/ocr/page.tsx:1077-1082` |
| `PersonalizationProvider` | `components/PersonalizationProvider.tsx:68` | `children: React.ReactNode` | `app/layout.tsx:77-85` (hook via `hooks/usePersonalization.ts:6`) |
| `ResultCard` | `components/ResultCard.tsx:60` | `result: TranslationResult`, optional `onSaveVocabulary`, `onAddFlashcard`, `savedVocabulary`, `savedFlashcard` | `app/translation/page.tsx:843-849`, `app/saved/page.tsx:566-588` |
| `SaveModal` | `components/SaveModal.tsx:12` | `word: string`, `onSaveText()`, `onAddFlashcard()`, `onReject()` | `app/translation/page.tsx:853-860` (unreachable dead code) |
| `ScreenRegionSelector` | `components/ScreenRegionSelector.tsx:19` | `sourceCanvas: HTMLCanvasElement`, `onConfirm(croppedCanvas)`, `onCancel()` | `app/ocr/page.tsx:1068-1072` |
| `SettingsPanel` | `components/SettingsPanel.tsx:38` | `mode?: "page" \| "popup"` | `app/settings/page.tsx:8`, `components/SettingsPopover.tsx:191` |
| `SettingsPopover` | `components/SettingsPopover.tsx:10` | None | `app/layout.tsx:82` |
| `Sidebar` | `components/Sidebar.tsx:21` | None | `app/layout.tsx:80` |
| `BackgroundSettings` | `components/settings/BackgroundSettings.tsx:34` | None | `components/settings/PersonalizationPanel.tsx:83` |
| `ColorPicker` | `components/settings/ColorPicker.tsx:23` | `value`, `defaultValue`, `presets`, `label`, `onChange(hex)`, `onReset?()` | `BackgroundSettings.tsx:410-417`, `ColorSettings.tsx:88-95` |
| `ColorSettings` | `components/settings/ColorSettings.tsx:9` | None | `components/settings/PersonalizationPanel.tsx:83` |
| `PersonalizationPanel` | `components/settings/PersonalizationPanel.tsx:11` | None | `components/SettingsPanel.tsx:188` |

---

## 3. Client Storage Catalog (`localStorage`, `IndexedDB`, `sessionStorage`)

| Store | Key / DB / Store | Schema (TS Type) | Versioning & Migration | Size Growth Risks | Evidence |
|---|---|---|---|---|---|
| `localStorage` | `kotoba.vocabulary.v1` | `StoredVocabularyEntry[]` (`VocabularyEntry & { kanjiBreakdown? }`) | `.v1` suffix only; no migration, unvalidated `JSON.parse` | Unbounded; deduped by `(normalizeLookupText(word), sourceLanguage)`; `QuotaExceededError` silently caught | `lib/storage.ts:12-17,32-51,172-252` |
| `localStorage` | `kotoba.savedText.v1` | `SavedTextEntry[]` | `.v1` suffix only; no migration or validation | **High/unbounded:** no dedupe or cap; each stores up to 4,000-char text + full `TranslationResult` | `lib/storage.ts:18,256-277`, `lib/types.ts:62-70` |
| `localStorage` | `kotoba.flashcards.v1` | `FlashcardEntry[]` | `.v1` suffix only; vocab deletion detaches `vocabularyId: null` | Unbounded; no dedupe or cap | `lib/storage.ts:19,248-251,281-302`, `lib/types.ts:74-85` |
| `localStorage` | `kotoba.settings.v1` | `AppSettings` (`{ defaultLanguage, theme }`) | `.v1` suffix; preserved by `clearAllData()`; unvalidated in `getSettings()` | Negligible (~60 B) | `lib/storage.ts:20,306-322`, `app/layout.tsx:32-35` |
| `localStorage` | `kotoba.personalization.v1` | `PersonalizationSettings` (`version: 1`) | Explicit `version: 1`; validated on every read/write via `validatePersonalizationSettings()` | Bounded (metadata only; max 24 slideshow metas, no base64 blobs) | `lib/personalization.ts:3-36,299-403`, `lib/personalization-storage.ts:26-54` |
| `IndexedDB` | DB `kotoba-personalization-db` (v1) → store `images` (`keyPath: "id"`) | `StoredImageMeta & { blob: Blob }` | `IDB_VERSION = 1`; `onupgradeneeded` creates store | **Up to ~250 MB** (25 raw images × 10 MB cap) + orphan blob leak risk (F-018, F-019) | `lib/personalization-storage.ts:10-16,58-185`, `lib/personalization.ts:51-52` |
| `sessionStorage` | `kotoba.sessionContext.v1` | `string[]` | `.v1` suffix; normalized/filtered on load | Bounded: max 3 × 300 chars (`MAX_CONTEXT_SENTENCES=3`) | `app/translation/page.tsx:47,109-123,146` |
| `sessionStorage` | `kotoba.pendingTranslateText` | `string` (raw) | One-shot handoff; deleted immediately on read | Minimal (single transient string) | `app/ocr/page.tsx:450`, `app/translation/page.tsx:125-129` |
| Desktop file | `<userData>/settings.json` | `{ shortcut, startWithWindows, minimizeToTray }` | Migrates legacy `CommandOrControl+Shift+T` → `E` on read | Negligible | `electron/main.ts:125-155` |

---

## 4. Module-Level Summaries & OCR Coupling

- **Settings Popup (`SettingsPopover.tsx`, `SettingsPanel.tsx`):** Top-right floating dialog (hidden on `/settings`) with two-phase mount animation, `Escape`/backdrop close, and auto-close on route changes (e.g. Electron shortcut opening `/ocr`, `SettingsPopover.tsx:107-115`). Unmounts when closed, re-triggering `GET /api/status` and Electron IPC on each open (`SettingsPanel.tsx:76-89`, F-017). **Phase 3 insertion point** for OCR engine selector.
- **Personalization (`PersonalizationProvider.tsx`, `GlobalWallpaperLayer.tsx`, `components/settings/*`):** Manages Light/Dark/System themes, dynamic RGB accent tokens (`--kotoba-ai-*`), selective frosted translucency, and global `fixed inset-0 z-0` Picture/Solid/Slideshow wallpaper with independent `0–80%` dark overlay. Decoupled from OCR/Text Extractor (overlay runs in a separate `BrowserWindow`).
- **Translation (`app/translation/page.tsx`):** Two-phase JP/EN→Thai translation + 3-sentence context + deep vocabulary analysis. Coupled to OCR exclusively via `sessionStorage["kotoba.pendingTranslateText"]`. *(Updated in `a69bf31`, `0da3a10`, `fa1caa6` — Implemented · Committed · Tested · Audited: now uses pure `resolveLocalTranslationLookup` + `resolveCacheWriteParams` from `lib/translation-lookup.ts`, which queries Saved Text when `context` is empty and queries persistent `kotoba.translationCache.v1` WITH `context` when context is active, addressing the F-017 cache-bypass part.)*
- **Saved Text (`app/saved/page.tsx`) & Flashcards (`app/flashcards/page.tsx`):** Pure `localStorage` CRUD & review views; zero direct coupling to Electron capture (OCR page writes to their `localStorage` keys only when user triggers direct translate + Save/Add Flashcard at `app/ocr/page.tsx:652-703`).

---

## 5. Shared Types Summary

- `lib/types.ts` (92 LOC): `SourceLanguage`, `KanjiBreakdown`, `ExampleSentence`, `RelatedWord`, `GrammarPoint`, `TranslationResult`, `VocabularyEntry` (omits `kanjiBreakdown`, extended by `StoredVocabularyEntry` in `lib/storage.ts:12-14`), `SavedTextEntry`, `ReviewStatus`, `FlashcardEntry`, `ThemeMode`, `AppSettings`.
- `lib/schemas.ts` (170 LOC): Zod v4 request/response contracts (`TranslationRequestSchema`, `ModelTranslationOutputSchema`, `VocabularyResultSchema`, `TranslationApiResponseSchema`) + length limits (`MAX_TRANSLATION_TEXT_LENGTH=4000`, `MAX_VOCABULARY_TEXT_LENGTH=1200`, `MAX_CONTEXT_SENTENCES=3`, `MAX_CONTEXT_SENTENCE_LENGTH=300`). Minor nullability drift vs `lib/types.ts` (`schemas.ts:115-129` vs `types.ts:32-45`).
- `types/electron.d.ts` (102 LOC): Ambient `Window.electronAPI` (exact 1:1 match with `electron/preload.ts`), `DesktopStatus`, `DesktopKeyResult`. **Missing:** `window.overlayAPI` (only defined in `electron/overlay-preload.ts:4-22`, F-020).

---

## 6. Build, Tooling & Test Runner Status

- **Root `tsconfig.json` (`L1-21`):** `strict: true`, `target: "ES2017"`, `module: "esnext"`, `moduleResolution: "bundler"`, `noEmit: true`, `@/*` alias; excludes `node_modules`, `vite-project`, `dist-electron`, `release` (does **not** exclude `electron/`, F-020).
- **`electron/tsconfig.json` (`L1-18`):** `strict: true`, `target: "ES2020"`, `module: "commonjs"`, `outDir: "dist"`, `sourceMap: true`, `types: ["node", "electron"]`, includes `main.ts`, `user-data.ts`, `preload.ts`, `overlay-preload.ts`.
- **`.eslintrc.json` (`L1-4`):** `{ "extends": "next/core-web-vitals" }` only.
- **`next.config.mjs` (`L1-14`):** `reactStrictMode: true`, `output: "standalone"`.
- **`tailwind.config.ts` (`L1-53`):** `darkMode: "class"`, scans `./app/**` and `./components/**`, backs `ai.{50..700}` with CSS vars `--kotoba-ai-*`.
- **Test runner:** **NONE installed** (`package.json:6-41` has no Jest, Vitest, Playwright, Mocha, or `test` script; zero `*.test.*`/`*.spec.*` files in repository; F-016).

---

## 7. `vite-project/` Analysis

- **Purpose:** Unmodified default `npm create vite@latest` vanilla TypeScript starter (`vite@^8.3.6`, `typescript@~7.0.2`, `vite-project/package.json:11-14`; boilerplate counter demo in `src/main.ts`, `src/counter.ts`, `src/style.css`, `index.html`). Contains **zero** Kotoba logic.
- **Imported anywhere?** **No** — only referenced by `tsconfig.json:20` (`exclude: [..., "vite-project", ...]`).
- **Ships in builds?** **No** — excluded from Next.js `output: "standalone"` tracing and omitted from `electron-builder.json` allowlisted `files` (`L10-31`) & `extraResources` (`L32-64`). Tracked in git (13 files including `vite-project/package-lock.json`, F-015).
