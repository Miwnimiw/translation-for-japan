# 00 — Context Card: Kotoba Full-Codebase Audit

- **Commit:** `d89b99661c8683ab11ecb665efddfe40c50a4989` (`d89b996`)
- **Working tree (pre-audit):** clean (`git status --short` empty before creating `docs/audit/`)
- **Date:** `2026-12-02`
- **Package:** `kotoba-japanese-english-translator@1.0.1` (`package.json:2-3`)

## What Kotoba Is & Installed Stack (`npm ls --depth=0`)
Desktop + web Japanese/English → Thai translator with screen-region Text Extractor/OCR, saved texts, flashcards, and Windows-style personalization (`app/layout.tsx:1-89`, `electron/main.ts:1-874`).
- **Desktop:** `electron@45.3.0`, `electron-builder@26.18.0`
- **Web/UI:** `next@14.2.15` (App Router, `output: "standalone"`), `react@18.3.1`, `react-dom@18.3.1`, `tailwindcss@3.4.19`, `lucide-react@0.454.0`
- **AI / Validation / Tooling:** `@google/generative-ai@0.21.0`, `zod@4.6.7`, `typescript@5.9.3`, `eslint@8.57.1`, `eslint-config-next@14.2.15`, `concurrently@10.0.7`, `cross-env@10.1.0`, `wait-on@9.5.1`
- **Tests:** None installed (`package.json:18-40`). Static checks: `tsc --noEmit` (0), `tsc -p electron/tsconfig.json --noEmit` (0), `npm run lint` (0).

## Runtime Topology
- **Processes:** (1) Electron Main (`electron/main.ts`), (2) Electron Renderer for `mainWindow` (`sandbox: true`, `contextIsolation: true`, preload `electron/dist/preload.js`), (3) On-demand `overlayWindow` Renderer (`transparent: true`, preload `electron/dist/overlay-preload.js`, destroyed after every capture), (4) Embedded Next.js server via `utilityProcess.fork()` in preview/packaged modes (`electron/main.ts:314-320`) or external `next dev -p 3399` in dev (`package.json:12`).
- **Origin & Port:** Pinned `http://localhost:3399` (bound to `127.0.0.1:3399`) so Chromium `localStorage` and `IndexedDB` survive restarts (`electron/main.ts:44-50,302-304`).
- **Startup Modes:**
  - `electron:dev`: `next dev -p 3399` + `launch-electron-sanitized.cjs` (`%APPDATA%\Kotoba-Dev`, reads `.env.local` fallback; `electron/main.ts:193-205,276-280`).
  - `electron:preview`: compiles Electron TS, forks `.next/standalone/server.js` (`%APPDATA%\Kotoba-Preview`; `electron/user-data.ts:181,195`).
  - Packaged NSIS (`Kotoba-Setup.exe`): forks `<resourcesPath>/app-server/server.js` (`%APPDATA%\Kotoba`; `electron/main.ts:233-237`, `electron/user-data.ts:193`).
  - Packaged Portable (`Kotoba-Portable.exe`): same fork, `<PORTABLE_EXECUTABLE_DIR>\Kotoba-Data` (`electron/user-data.ts:267-295`).
- **Communication:** Renderer ↔ Main via `ipcRenderer.invoke/on` (`window.electronAPI`); Overlay ↔ Main via `ipcRenderer.send/once` (`window.overlayAPI`); Renderer → Next API via HTTP `fetch("/api/ocr" | "/api/translate" | "/api/status")`; Main passes DPAPI-decrypted `GEMINI_API_KEY` into `utilityProcess.fork` env (`electron/main.ts:299-310`).

## Directory Map
- `app/` — Next.js App Router pages (`/`, `/translation`, `/ocr`, `/saved`, `/flashcards`, `/settings`) and API routes (`/api/ocr`, `/api/translate`, `/api/status`).
- `components/` — Shared React UI (Sidebar, SettingsPopover/Panel, PersonalizationProvider, GlobalWallpaperLayer, ElectronNavigator, OCR/Translation/Flashcard modals & cards).
- `components/settings/` — Windows-style Personalization sub-panels (`PersonalizationPanel`, `BackgroundSettings`, `ColorSettings`, `ColorPicker`).
- `electron/` — Electron main process, preloads, capture overlay HTML, isolated userData manager, icons, and git-tracked `dist/` output.
- `hooks/` — `usePersonalization` context hook.
- `lib/` — Gemini client/queue/cache (`gemini.ts`), rate limiter (`gemini-rate-limiter.ts`), Zod schemas, `localStorage`/IndexedDB persistence, personalization tokens, shared types.
- `scripts/` — Build/release/launcher utilities (`prepare-standalone.mjs`, `collect-release.mjs`, `launch-electron-sanitized.cjs`, `make-icon.ps1`).
- `types/` — Global `window.electronAPI` ambient declarations (`electron.d.ts`).
- `vite-project/` — Unused default Vite starter scaffold (excluded from builds; see 05 §vite-project).

## 15 Most Important Files
| File | Role |
|---|---|
| `electron/main.ts` | Main lifecycle, tray, `Ctrl+Shift+E` capture, overlay creation, IPC hub, Next server fork, DPAPI key storage. |
| `electron/overlay.html` | Fullscreen capture canvas: decodes full-screen PNG, selection drag, confirm button/Enter, offscreen PNG crop. |
| `electron/overlay-preload.ts` | Exposes `window.overlayAPI` (`sendRegion`, `cancel`, `onScreenshotReady`). |
| `electron/preload.ts` | Exposes `window.electronAPI` (16 IPC methods + `isElectron`). |
| `electron/user-data.ts` | Isolated profile resolution (`Dev`/`Preview`/`Production`/`Portable`/`Smoke`) + verified legacy migration. |
| `app/ocr/page.tsx` | `/ocr` UI: Electron pending-image pickup, browser `getDisplayMedia`, file upload, `/api/ocr` POST, modal handoff. |
| `app/api/ocr/route.ts` | `POST /api/ocr`: multipart validation (≤8 MB), Buffer→Base64, calls `extractTextFromImage()`. |
| `lib/gemini.ts` | Gemini SDK wrapper, LRU caches, in-flight dedupe, concurrency queue, retries, error classifier, OCR/Translate/Status. |
| `lib/gemini-rate-limiter.ts` | Process-local RPM/TPM/RPD sliding windows, PNG/JPEG/WEBP header parser, 258-token image tile estimator, cooldown. |
| `components/ElectronNavigator.tsx` | Listens to `onNavigateTo` IPC and triggers Next.js `router.push()`. |
| `components/OcrResultModal.tsx` | Post-OCR review/edit modal; hands off text to `/translation` via `sessionStorage`. |
| `components/SettingsPanel.tsx` | Settings UI (Language, Personalization, Gemini status/DPAPI key, shortcut info, Clear All Data). |
| `app/layout.tsx` | Root shell, pre-paint theme/accent bootstrap script, mounts `PersonalizationProvider`, `GlobalWallpaperLayer`, `SettingsPopover`. |
| `electron-builder.json` | ASAR + `extraResources` standalone server packaging for Windows NSIS/Portable and macOS DMG. |
| `scripts/prepare-standalone.mjs` | Copies `.next/static` into `.next/standalone` and strips `.env*` + profile/key files. |

## Text Extractor Flow (`Ctrl+Shift+E` → Result)
1. `globalShortcut` (`CommandOrControl+Shift+E`) fires `triggerScreenCapture()` (`electron/main.ts:491-499,528`).
2. If `mainWindow` is visible and not minimized, hides it and sleeps **250 ms** (`electron/main.ts:538-542`).
3. Calls `desktopCapturer.getSources({ types: ["screen"], thumbnailSize: physical cursor display })` (`electron/main.ts:545-553`).
4. Encodes full-screen `source.thumbnail.toDataURL()` (PNG+Base64) on main thread (`electron/main.ts:560`).
5. Spawns new transparent `BrowserWindow`, runs `await loadFile(OVERLAY_HTML)`, sends `screenshot-ready`, calls `show()` (`electron/main.ts:568-596`).
6. `overlay.html` decodes PNG via `new Image()`, draws dim canvas, tracks drag (`electron/overlay.html:144-275`).
7. User clicks `✓ จับข้อความ` or presses `Enter` → crops offscreen canvas → `offscreen.toDataURL("image/png")` → IPC `region-selected` (`electron/overlay.html:295-329`).
8. Main destroys overlay, stores `pendingOcrImage`, focuses `mainWindow`, sends `ocr-image-ready` or `navigate-to: "/ocr"` (`electron/main.ts:612-626,659-668`).
9. `/ocr` calls `consumePendingOcrImage()` → `fetch(dataURL)` → `Blob` → `FormData` → `POST /api/ocr` (`app/ocr/page.tsx:273-300`).
10. Result populates textarea and opens `<OcrResultModal />`; Confirm writes `sessionStorage["kotoba.pendingTranslateText"]` and pushes `/translation` (`app/ocr/page.tsx:315-316,444-453`).

## OCR Pipeline (`/api/ocr` → Gemini)
1. `app/api/ocr/route.ts:14-84` parses multipart `image`, checks MIME (`jpeg/jpg/png/webp`) & size (`≤8 MB`), converts `File → ArrayBuffer → Buffer → Base64`.
2. Calls `extractTextFromImage(base64Data, mimeType, { signal: req.signal, imageBuffer })` (`lib/gemini.ts:4251-4310`).
3. Computes SHA-256 of raw `imageBuffer` → cache key (`scm4-v1|keyFp|ocr|model|mime|hash`) → checks `ocrCache` (50 entries, 30m TTL) & `inFlightRequests` dedupe (`lib/gemini.ts:1348,1925-1935,3641-3715`).
4. Estimates image input tokens via header parser (`parseImageDimensions`, 258 tokens/tile) and enters FIFO concurrency queue (`MAX_CONCURRENT_REQUESTS=2`, `MAX_QUEUE_SIZE=20`, wait `15s`) + optional local RPM/TPM/RPD limiter (`lib/gemini.ts:98-99,3011-3140`; `lib/gemini-rate-limiter.ts:710-887`).
5. Dispatches `model.generateContent([{ text: OCR_SYSTEM_PROMPT }, { inlineData }])` on `GEMINI_MODEL` (`gemini-flash-lite-latest`) with **no `generationConfig`** and timeout `25s`, `maxRetries=2` (`lib/gemini.ts:88-103,4288-4303`).

## Top 10 Findings by Impact (see `06-findings-and-plan-verification.md`)
1. **F-001 (H/High):** Cold `BrowserWindow` + `loadFile` per hotkey and `destroy()` on close (`electron/main.ts:568-601,662,673`).
2. **F-002 (H/High):** Full-screen lossless PNG `toDataURL()` on main thread + multi-MB IPC + `new Image()` decode (`electron/main.ts:560,594`; `electron/overlay.html:144-158`).
3. **F-003 (H/High):** Full-physical-res `desktopCapturer.getSources` across all screens before showing overlay (`electron/main.ts:547-553`).
4. **F-004 (H/High):** Mandatory post-drag confirm button/`Enter` step instead of instant `mouseup` capture (`electron/overlay.html:265-275,295-329`).
5. **F-005 (H/High):** 100% cloud Gemini OCR; zero local Windows WinRT OCR fast path (`lib/gemini.ts:4251-4310`).
6. **F-006 (H/High):** OCR waits for `mainWindow` + `/ocr` mount and repeats Base64↔Blob↔FormData↔Buffer↔Base64 conversions (`electron/main.ts:612-684`; `app/ocr/page.tsx:273-300`; `app/api/ocr/route.ts:78-80`).
7. **F-008 (M/High):** Cropped capture sent as uncompressed lossless PNG with no max-edge clamp (`electron/overlay.html:326`).
8. **F-009 (M/Med):** `extractTextFromImage` omits `generationConfig`; `@google/generative-ai@0.21.0` lacks `thinkingConfig` types (`lib/gemini.ts:4288-4299`; SDK `requests.d.ts:74-113`).
9. **F-007 (M/Med):** Fixed `250 ms` sleep after `mainWindow.hide()` (`electron/main.ts:538-542`).
10. **F-016 (H/Med):** Zero test runner or automated test suite installed (`package.json:6-41`).

## Coverage Statement
- **80** tracked files (`git ls-files -co --exclude-standard`; 0 untracked non-ignored files): **62** read 100% line-for-line (all SOURCE, CONFIG, DOCS), **18** skipped (1 `.env.local.example` per Hard Rule 2; 8 compiled `electron/dist/*`; 2 npm lockfiles; 7 binary/SVG assets). Reconciles `62 + 18 = 80` (see `01-manifest.md`).

## สรุปผู้บริหาร (ภาษาไทย)
- **สถานะโค้ด:** ตรวจสอบครบ 100% (อ่านโค้ด/คอนฟิกครบ 62 ไฟล์ ข้าม 18 ไฟล์ตามกฎ); `tsc`, `electron tsc` และ `eslint` ผ่าน 0 error แต่ยังไม่มีระบบ automated test
- **สาเหตุที่ `Ctrl+Shift+E` เปิดช้า:** ทุกครั้งที่กดมีการหน่วง `250 ms` หลังซ่อนหน้าต่าง, จับภาพความละเอียดเต็มทุกจอ, บีบอัด PNG+Base64 เต็มจอบน Main Thread, สร้าง `BrowserWindow`/Renderer ใหม่ทุกครั้งแล้วทำลายทิ้ง, และต้องกดปุ่มยืนยันหลังลากกรอบอีกรอบ (F-001–F-004, F-007)
- **สาเหตุที่ OCR อ่านช้า:** ต้องรอเปิดหน้าต่างหลักและโหลดหน้า `/ocr` ก่อนเริ่มยิง API, แปลงภาพซ้ำหลายรอบ, ส่ง PNG ไม่บีบอัด/ไม่จำกัดขนาด, ใช้ Gemini Cloud 100% โดยไม่ตั้ง `generationConfig` เฉพาะ OCR และ SDK `@google/generative-ai@0.21.0` ไม่มีชนิด `thinkingConfig` (F-005, F-006, F-008, F-009)
- **ความปลอดภัยและการแพ็กเกจ:** API key เข้ารหัสด้วย Windows DPAPI (`safeStorage`) และ `.env.local` ถูกตัดออกจาก standalone/installer อย่างถูกต้อง แต่ `electron/dist/*` (รวม `.js.map`) ยังถูก track ใน git และติดเข้าไปใน `app.asar` (F-014, F-015)
- **ความพร้อมสำหรับแผนเพิ่มความเร็ว:** Phase 1 (Pre-warm overlay + native crop + instant mouseup), Phase 2 (parallel dispatch + JPEG clamp + tuned Gemini config) และ Phase 3 (Hybrid Windows WinRT OCR sidecar) มีจุดแทรกชัดเจนใน `electron/main.ts`, `electron/overlay.html`, `app/ocr/page.tsx` และ `lib/gemini.ts` โดยไม่กระทบระบบแปล/Rate Limiter/Personalization
