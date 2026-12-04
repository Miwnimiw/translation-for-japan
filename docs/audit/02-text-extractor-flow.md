# 02 — Text Extractor (`Ctrl+Shift+E`) End-to-End Flow

- **Commit:** `d89b99661c8683ab11ecb665efddfe40c50a4989` (`d89b996`)
- **Working tree (pre-audit):** clean (`git status --short` empty before creating `docs/audit/`)
- **Date:** `2026-12-02`
- **Package:** `kotoba-japanese-english-translator@1.0.1`

This document traces the entire **Electron Desktop** `Ctrl+Shift+E` capture flow (primary focus) plus notes where the **Browser fallback** differs. Every factual statement is `OBSERVED` unless explicitly labeled `INFERRED` or `UNVERIFIED`.

---

## 1. Hotkey Registration & Trigger Entry Points

- **Default accelerator:** `"CommandOrControl+Shift+E"` (`electron/main.ts:131-135`). Legacy `"CommandOrControl+Shift+T"` saved in `settings.json` is migrated on load to `"CommandOrControl+Shift+E"` (`electron/main.ts:142-143`).
- **Registration (`registerShortcut`, `electron/main.ts:489-511`):**
  - Invoked at startup inside `app.whenReady()` (`electron/main.ts:812`) and whenever `save-settings` updates `shortcut` (`electron/main.ts:701`).
  - Unregisters prior `registeredShortcut` if present (`L493`), then calls `globalShortcut.register(shortcut, () => triggerScreenCapture())` inside `try/catch` (`L496-503`).
  - **Conflict/failure handling:** Sets `shortcutRegistered = false`, logs a warning, and updates tray tooltip to `Kotoba Translator — shortcut ${shortcut} unavailable` (`L507-510`). Exposed to UI via `getDesktopStatus()` (`L649-650`) and rendered as a conflict badge in `components/SettingsPanel.tsx:300-314`.
  - Cleanup: `globalShortcut.unregisterAll()` runs on both `before-quit` (`L863`) and `will-quit` (`L869`).
- **Other trigger paths:**
  - System tray menu item `"จับข้อความจากหน้าจอ (Ctrl+Shift+E)"` → `triggerScreenCapture()` (`electron/main.ts:476-479`).
  - `/ocr` page button `"Capture Screen Text"` → `startScreenCapture()` → `window.electronAPI.triggerCapture()` → IPC `"trigger-capture"` → `triggerScreenCapture()` (`app/ocr/page.tsx:169-175,742-756`; `electron/main.ts:716-719`).
  - `/ocr` page `window.addEventListener("keydown")` listens for `(ctrlKey || metaKey) && shiftKey && (E|e)` outside `INPUT`/`TEXTAREA`/contentEditable (`app/ocr/page.tsx:352-372`). In Electron, if `globalShortcut` succeeded, OS intercepts first; if `globalShortcut` conflicted, this in-page listener still fires `triggerCapture()`.
- **No other global shortcuts exist** in `electron/main.ts`. (`overlay.html:285-292` handles local `Escape` and `Enter`; `app/translation/page.tsx:320-329` handles IME-safe `Enter`; `components/SettingsPopover.tsx:73-84` handles `Escape`.)

---

## 2. Main-Window Hide & Fixed Delay

Inside `triggerScreenCapture()` (`electron/main.ts:528-542`):
1. Re-entrancy guard: `if (captureInProgress) { overlayWindow?.focus(); return; }` (`L529-532`). Sets `captureInProgress = true` (`L533`).
2. `hiddenForCapture = false` (`L537`).
3. Condition: `if (mainWindow && mainWindow.isVisible() && !mainWindow.isMinimized())` (`L538`):
   - Sets `hiddenForCapture = true` (`L539`).
   - Calls `mainWindow.hide()` (`L540`).
   - Executes **fixed synchronous wait:** `await new Promise((r) => setTimeout(r, 250))` (`L541`).
4. **Condition notes:** If `mainWindow` is already hidden in tray (`!isVisible()`) or minimized (`isMinimized()`), the 250 ms sleep is **skipped**. If `mainWindow` is visible on another monitor or behind another app (still `isVisible() === true`), it hides and pays the full 250 ms sleep (`OBSERVED`).

---

## 3. Screen Capture & Encoding (Main Process)

Inside `triggerScreenCapture()` (`electron/main.ts:544-560`):
- **Target display selection:** `const display = screen.getDisplayNearestPoint(screen.getCursorScreenPoint());` (`L545`).
- **Scale calculation:** `const scale = display.scaleFactor || 1;` (`L546`).
- **Exact `desktopCapturer.getSources` options (`L547-553`):**
  ```ts
  const sources = await desktopCapturer.getSources({
    types: ["screen"],
    thumbnailSize: {
      width: Math.round(display.size.width * scale),
      height: Math.round(display.size.height * scale),
    },
  });
  ```
  - Captures **all** connected `"screen"` sources using a single `thumbnailSize` derived from the cursor display's physical resolution (`display.size * scale`).
- **Source selection (`L556`):** `const source = sources.find((s) => s.display_id === String(display.id)) ?? sources[0];`.
  - Checks `!sources.length` (`L554`) and `source.thumbnail.isEmpty()` (`L557-559`).
- **Encoding (`L560`):** `const imageDataURL = source.thumbnail.toDataURL();`.
  - Runs **synchronously on the Electron main thread** (`NativeImage.toDataURL()` encodes the full physical-resolution bitmap to lossless PNG + Base64 data URL; `OBSERVED`).
- **Multi-monitor & mixed-DPI behavior (`L545-592`, `overlay.html:133-138,304-326`):**
  - Target monitor bounds use DIPs (`const { x, y, width, height } = display.bounds;`, `L567`), applied in both `new BrowserWindow({ x, y, width, height })` (`L568-572`) and `overlayWindow.setBounds({ x, y, width, height })` (`L592`).
  - `display.size` (DIPs) × `display.scaleFactor` produces physical pixels for `thumbnailSize`, so `source.thumbnail` matches physical resolution on the cursor display **provided `source.display_id === String(display.id)` matches**.
  - **Defect (F-011):** If `display_id` fails to match, fallback `sources[0]` (primary display) is silently stretched onto the secondary display's `overlayWindow` bounds. Also `desktopCapturer` applies the cursor display's `thumbnailSize` to every enumerated monitor.

---

## 4. Overlay `BrowserWindow` Lifecycle & Preload

- **Creation policy:** **Recreated from scratch on every trigger** (`electron/main.ts:562-596`) and **destroyed on every completion/cancel/error** (`L563,604,662,673`). Never reused.
- **Every `BrowserWindow` option (`electron/main.ts:568-589`):**
  - Geometry: `x`, `y`, `width`, `height` (from `display.bounds`)
  - Window chrome/behavior: `frame: false`, `transparent: true`, `alwaysOnTop: true`, `skipTaskbar: true`, `resizable: false`, `movable: false`, `fullscreen: false`, `hasShadow: false`, `enableLargerThanScreen: true`, `show: false`
  - `webPreferences`: `contextIsolation: true`, `nodeIntegration: false`, `sandbox: true`, `preload: path.join(__dirname, "overlay-preload.js")`
- **Post-create sequence (`electron/main.ts:591-601`):**
  1. `overlayWindow.setAlwaysOnTop(true, "screen-saver")` (`L591`)
  2. `overlayWindow.setBounds({ x, y, width, height })` (`L592`)
  3. `await overlayWindow.loadFile(OVERLAY_HTML)` (`L593`, loads `electron/overlay.html`)
  4. `overlayWindow.webContents.send("screenshot-ready", imageDataURL)` (`L594`)
  5. `overlayWindow.show()` (`L595`) & `overlayWindow.focus()` (`L596`) — **note:** called immediately without waiting for `overlay.html` to decode `imageDataURL` (F-010).
  6. `overlayWindow.on("closed", () => { overlayWindow = null; captureInProgress = false; })` (`L598-601`).
- **Preload API surface (`electron/overlay-preload.ts:4-22`):** Exposes `window.overlayAPI`:
  - `sendRegion(croppedDataURL: string)` → `ipcRenderer.send("region-selected", croppedDataURL)` (`L6-8`)
  - `cancel()` → `ipcRenderer.send("overlay-cancel")` (`L11-13`)
  - `onScreenshotReady(cb)` → `ipcRenderer.once("screenshot-ready", ...)` (`L16-21`, single-shot `once`!)
- **Sender validation (`electron/main.ts:634-636`):** `fromOverlay(event)` checks `!!overlayWindow && event.sender === overlayWindow.webContents`. Enforced on both `"region-selected"` (`L660`) and `"overlay-cancel"` (`L672`).

---

## 5. Overlay Renderer (`electron/overlay.html`, 333 LOC)

- **Canvas sizing (`L133-141`):** `canvas.width = window.innerWidth; canvas.height = window.innerHeight;` (CSS/DIP pixels, ignoring `window.devicePixelRatio`).
- **Image decode (`L144-158`):** `window.overlayAPI.onScreenshotReady` sets `img.src = dataURL` on `new Image()` and calls `draw()` inside `img.onload`.
- **Drawing (`L161-235`):** On every `mousedown`/`mousemove`/`mouseup`/`resize`, clears full canvas, draws full `screenshotImg`, paints `rgba(0, 0, 0, 0.45)` dim mask, re-draws clear cropped slice of `screenshotImg` inside selection rect (`L179-190`), strokes `#3b82f6` 2px border + 4 corner handles, positions `#size-badge`, and when `hasSelection` is true displays `#confirm-btn` (`✓ จับข้อความ`, `L89,222-234`).
- **Selection logic (`L247-275`):**
  - `mousedown`: sets `isDragging = true`, hides `#confirm-btn`, stores `startX/Y`.
  - `mousemove`: updates `endX/Y`, calls `draw()` synchronously on every mouse event (no `requestAnimationFrame` throttle).
  - `mouseup`: sets `isDragging = false`; if `rect.w > 10 && rect.h > 10` sets `hasSelection = true` and draws `#confirm-btn`. **Does NOT send the capture on `mouseup`.**
- **Confirm step (`L289-295,297-329`):** Triggered ONLY by clicking `#confirm-btn` (`L295`) or pressing `Enter` while `hasSelection === true` (`L289-291`).
- **Crop implementation (`L303-328`):**
  - Computes `scaleX = screenshotImg.width / canvas.width`, `scaleY = screenshotImg.height / canvas.height` (`L304-305`).
  - Creates offscreen `<canvas>` sized to `Math.max(1, Math.round(rect.w * scaleX))` × `Math.max(1, Math.round(rect.h * scaleY))` (full physical crop resolution; **no max-dimension clamp**).
  - Draws cropped region from `screenshotImg`, encodes via `offscreen.toDataURL("image/png")` (**lossless PNG, no quality option**, `L326`), releases both canvases + image (`L327`), and calls `window.overlayAPI.sendRegion(croppedDataURL)` (`L328`).
- **Cancel paths:**
  - `Escape` key → `cancelCapture()` → `releaseOverlayResources(null)` → `window.overlayAPI.cancel()` (`L278-288`).
  - **Absent:** No `window.blur` handler, no right-click (`contextmenu`) cancel handler (`OBSERVED`, `L246-293`).

---

## 6. Handoff Chain: Overlay → Main → Main Window → `/ocr` → `/api/ocr`

| Hop | Channel / Mechanism | File:Line | Payload Type & Size Characteristics | Encode / Decode Conversions |
|---:|---|---|---|---|
| 1 | `desktopCapturer` → Main | `electron/main.ts:547-560` | `NativeImage` → PNG Base64 `string` (~4–12 MB full-screen; `INFERRED` from lossless full-screen PNG) | **#1:** Raw bitmap → lossless PNG + Base64 (`toDataURL()`) |
| 2 | Main → Overlay IPC `screenshot-ready` | `electron/main.ts:594` → `overlay-preload.ts:17` → `overlay.html:144-157` | Multi-MB Base64 PNG string over Chromium IPC | **#2:** Base64 PNG → RGBA bitmap (`new Image().src = dataURL`) |
| 3 | Overlay crop → Main IPC `region-selected` | `overlay.html:326-328` → `overlay-preload.ts:7` → `main.ts:659-667` | Cropped physical-res PNG Base64 string (tens of KB to ~2 MB) | **#3:** Offscreen canvas RGBA → lossless PNG + Base64 (`toDataURL("image/png")`) |
| 4 | Main → Main Window IPC `ocr-image-ready` OR `navigate-to` | `electron/main.ts:612-626` → `ElectronNavigator.tsx:20-22` / `app/ocr/page.tsx:333-336` | Empty signal or string `"/ocr"` (`pendingOcrImage` held in Main variable `L122,666`) | None (waits for `showMainWindow()` + Next.js client route push & `/ocr` mount) |
| 5 | `/ocr` → Main IPC `consume-pending-ocr-image` | `app/ocr/page.tsx:276` → `preload.ts:70-71` → `main.ts:679-684` | Returns `pendingOcrImage` (cropped PNG Base64 string), clears main var | One-shot IPC transfer of cropped Base64 PNG |
| 6 | `/ocr` → `POST /api/ocr` | `app/ocr/page.tsx:288-299` | `multipart/form-data` with field `image` (`electron-screen-capture.png`) | **#4:** Base64 `dataURL` → `fetch(dataURL)` → `res.blob()` → `FormData` |
| 7 | `/api/ocr` → `extractTextFromImage` | `app/api/ocr/route.ts:78-84` | `Buffer` + `base64Data: string` + `mimeType` | **#5:** `file.arrayBuffer()` → `Buffer.from()` → `.toString("base64")` |

**Key observation:** OCR does **not** begin until Hop 6 completes (after overlay closes, `mainWindow` shows/focuses, `/ocr` mounts, and 5 conversions occur; `OBSERVED`).

---

## 7. `/ocr` Page (`app/ocr/page.tsx`, 1,109 LOC) & Result Flow

- **Modes (`L27,31`):** `"screen"` (default), `"upload"`, `"extractor"` (manual textarea).
- **State machine (`L33-66`):** `isCapturingScreen`, `screenCanvas` (browser path only), `isOcrLoading`, `ocrError`, `text`, `modalText`, `imageFile`/`imagePreview` (upload path), plus direct translation state (`translating`, `translationData`, `translateError`). Concurrency safety uses monotonic `ocrRequestIdRef` + `ocrAbortControllerRef` (`L43-44,123-155`).
- **Pending-image pickup (`L269-346`):** Mount `useEffect` calls `processPendingCapture()` immediately (handling arrival via `navigate-to: "/ocr"`) AND subscribes to `api.onOcrImageReady` (handling captures triggered while already on `/ocr`). Comment at `L274-275` deliberately avoids a `disposed` guard so React Strict Mode's double mount doesn't lose the one-shot `consumePendingOcrImage()`.
- **Browser capture path (`L177-260,378-438`):** Uses `navigator.mediaDevices.getDisplayMedia({ video: { displaySurface: "monitor" } })`, plays video, sleeps `120 ms` (`L216`), draws frame onto `<canvas>`, stops tracks, opens `<ScreenRegionSelector />` (`components/ScreenRegionSelector.tsx:19-369`), converts cropped canvas via `croppedCanvas.toBlob(..., "image/png")` (`L390`), releases both canvases (`L380,393`), and POSTs `/api/ocr`.
- **Upload path (`L468-547`):** Accepts `JPG/JPEG/PNG/WEBP` `≤ 8 MB`, creates object URL preview (revoked in `useEffect` cleanup `L485-487`), POSTs `FormData` to `/api/ocr`, and calls `clearUploadedImage()` upon success (`L533`).
- **Error & cancel handling:** Loading banner renders a `"ยกเลิก"` button calling `cancelActiveOcrRequest(true)` (`L930-944`), aborting the active `fetch("/api/ocr")` and incrementing `ocrRequestIdRef`. Unmount cleanup (`L104-120`) releases `screenCanvasRef` and microtask-aborts in-flight OCR.
- **Memory retention:** Electron `dataURL`/`blob` are local to `processPendingCapture` (`L276-289`, GC'd when done); browser canvases are zeroed (`width=0; height=0`) right after `toBlob` (`L77-85,380,393`); upload `imageFile` is cleared on success (`L533`). **No cropped image is retained after OCR succeeds** (F-013).
- **Result display & edit flow:**
  - On OCR success (`L315-316,423-424,531-532`): sets both `text` (main editable textarea `L966-972`) and `modalText` (opens `<OcrResultModal />` `L1076-1083`).
  - Inside `OcrResultModal` (`components/OcrResultModal.tsx:13-127`): user edits text, copies (`navigator.clipboard.writeText`), clicks **Capture Again** (`handleModalCaptureAgain` → closes modal + `startScreenCapture()`), **Cancel** (closes modal, text stays in `/ocr` textarea for direct JP/EN translation `L975-991`), or **Confirm & Translate** (`handleModalConfirm` `app/ocr/page.tsx:444-453` → writes `sessionStorage.setItem("kotoba.pendingTranslateText", finalText)` + `router.push("/translation")`).
  - `/translation` reads & deletes `kotoba.pendingTranslateText` on mount (`app/translation/page.tsx:125-129`) and populates its input textarea (user still triggers translate).

---

## 8. Sequence Diagram

```mermaid
sequenceDiagram
    autonumber
    participant User
    participant Main as Electron Main (electron/main.ts)
    participant Overlay as Overlay Renderer (electron/overlay.html)
    participant Win as Main Window (/ocr + ElectronNavigator)
    participant API as Next API (app/api/ocr/route.ts)
    participant Gem as Gemini Engine (lib/gemini.ts)

    User->>Main: Press Ctrl+Shift+E (main.ts:497)
    opt mainWindow visible & not minimized
        Main->>Win: mainWindow.hide() (main.ts:540)
        Note over Main: Fixed 250ms sleep (main.ts:541)
    end
    Main->>Main: desktopCapturer.getSources all screens (main.ts:547-553)
    Main->>Main: source.thumbnail.toDataURL() PNG+Base64 (main.ts:560)
    Main->>Overlay: new BrowserWindow + loadFile(overlay.html) (main.ts:568-593)
    Main->>Overlay: IPC screenshot-ready(dataURL) + show() (main.ts:594-596)
    Overlay->>Overlay: new Image() PNG decode + draw() (overlay.html:148-157)
    User->>Overlay: Drag selection + mouseup (overlay.html:247-275)
    User->>Overlay: Click confirm-btn or press Enter (overlay.html:289-295)
    Overlay->>Overlay: Offscreen crop + toDataURL("image/png") (overlay.html:304-326)
    Overlay->>Main: IPC region-selected(croppedDataURL) (overlay.html:328)
    Main->>Overlay: overlayWindow.destroy() (main.ts:662)
    Main->>Win: showMainWindow() + navigate-to "/ocr" or ocr-image-ready (main.ts:612-625)
    Win->>Main: IPC invoke consume-pending-ocr-image (ocr/page.tsx:276)
    Main-->>Win: croppedDataURL (main.ts:679-684)
    Win->>Win: fetch(dataURL) -> Blob -> FormData (ocr/page.tsx:288-294)
    Win->>API: POST /api/ocr multipart (ocr/page.tsx:295-299)
    API->>API: arrayBuffer -> Buffer -> base64 (api/ocr/route.ts:78-80)
    API->>Gem: extractTextFromImage(base64, mime, {imageBuffer}) (api/ocr/route.ts:81-84)
    Gem->>Gem: SHA-256 cache/dedupe -> queue -> Gemini generateContent (gemini.ts:4259-4303)
    Gem-->>API: Raw transcribed text (gemini.ts:4307)
    API-->>Win: JSON {success:true, text} (api/ocr/route.ts:100-103)
    Win->>User: Populate textarea + open OcrResultModal (ocr/page.tsx:315-316)
```

---

## 9. Latent Time Sinks Table

*(All timings are **UNVERIFIED / needs measurement** — no runtime profiling was executed per audit rules.)*

| # | Step | File:Line | Why It Costs Time | Type | Measurable By Mark |
|---:|---|---|---|---|---|
| 1 | Hide main window + sleep | `electron/main.ts:538-542` | Hard 250 ms wait whenever `mainWindow` is visible | Fixed sleep | `t_hide_start` → `t_hide_done` |
| 2 | Full-screen multi-display capture | `electron/main.ts:547-553` | Captures all monitors at cursor display's full physical resolution via Chromium GPU→CPU readback | CPU / GPU / OS IPC | `t_capture_start` → `t_capture_done` |
| 3 | Full-screen PNG + Base64 encode | `electron/main.ts:560` | Synchronous zlib PNG compression + Base64 of full physical screen on main thread | CPU (main thread) | `t_encode_start` → `t_encode_done` |
| 4 | Cold `BrowserWindow` + `loadFile` | `electron/main.ts:568-593` | Spawns new sandboxed Chromium renderer process, preload, HTML/CSS/JS parse, compositor init every press | Process spawn / I/O | `t_win_create` → `t_load_done` |
| 5 | Full-screen IPC + PNG decode | `electron/main.ts:594`; `overlay.html:144-158` | Copies multi-MB string across IPC, then decodes full-screen PNG in renderer | IPC / CPU | `t_ipc_send` → `t_img_onload` |
| 6 | Mandatory confirm step | `electron/overlay.html:265-275,295-297` | Forces user to locate/click `#confirm-btn` or press `Enter` after `mouseup` | User interaction | `t_mouseup` → `t_confirm` |
| 7 | Crop PNG encode + destroy + route mount | `overlay.html:326`; `main.ts:612-668`; `ocr/page.tsx:273-295` | Re-encodes crop to PNG Base64, destroys overlay, wakes main window, routes to `/ocr`, converts Base64→Blob→FormData before firing OCR | CPU / IPC / UI navigation | `t_confirm` → `t_ocr_fetch_start` |
| 8 | Lossless PNG upload + server re-encode | `overlay.html:326`; `api/ocr/route.ts:78-80` | Unclamped HiDPI PNG increases multipart/HTTP bytes, Base64 re-encode, and Gemini image tile count | CPU / Network | `t_ocr_fetch_start` → `t_gemini_dispatch` |
| 9 | Cloud Gemini multimodal inference | `lib/gemini.ts:4288-4303` | Internet RTT + vision tokenization + generation with no OCR `generationConfig` (and no local OCR engine) | Network / Cloud inference | `t_gemini_dispatch` → `t_gemini_response` |

---

## 10. Observed Edge Cases

| Edge Case | Observed Behavior | Evidence |
|---|---|---|
| **Re-entrancy (double `Ctrl+Shift+E`)** | Guarded by `captureInProgress`; second press calls `overlayWindow?.focus()` and returns cleanly. | `electron/main.ts:529-533` |
| **Capture while overlay already exists** | Blocked by `captureInProgress`; if somehow bypassed, `L562-565` destroys existing `overlayWindow` first. | `electron/main.ts:529-532,562-565` |
| **Main window minimized or in tray** | Skips `mainWindow.hide()` and the 250 ms sleep; `hiddenForCapture` stays `false`; on completion `showMainWindow()` restores & focuses. | `electron/main.ts:416-425,538-542` |
| **Main window still booting (`LOADING_HTML`)** | `deliverPendingOcrImage()` checks `if (!isAppUrl(current)) return;` — drops navigation to `/ocr`; `pendingOcrImage` sits unconsumed until user visits `/ocr`. | `electron/main.ts:619-625` (F-012) |
| **Overlay closed externally (`Alt+F4`)** | `overlayWindow.on("closed")` resets `overlayWindow = null; captureInProgress = false;` but **does not call `restoreAfterCapture()`**, leaving `mainWindow` hidden if `hiddenForCapture` was `true`. | `electron/main.ts:598-601` (F-012) |
| **Overlay `blur` / right-click** | Ignored; only `Escape` cancels. | `electron/overlay.html:285-292` (F-012) |
| **Fullscreen exclusive apps** | Uses `fullscreen: false`, `alwaysOnTop: true`, `setAlwaysOnTop(true, "screen-saver")`; behavior over exclusive D3D fullscreen apps is **UNVERIFIED** (needs runtime test). | `electron/main.ts:575,579,591` |
| **Mixed-DPI multi-monitor** | Cursor display's `scaleFactor` sizes `thumbnailSize` for all screens; `display_id` mismatch falls back silently to `sources[0]`; overlay canvas draws at 1x CSS resolution (`innerWidth`) while crop maps via `screenshotImg.width / canvas.width`. | `electron/main.ts:545-556,567-592`; `electron/overlay.html:133-138,304-326` (F-011) |
| **`Esc` during `desktopCapturer` / before `overlay.html` loads** | `Escape` is only bound inside `overlay.html:285-288` — pressing `Esc` during the 250 ms sleep or `desktopCapturer` cannot abort capture. | `electron/main.ts:540-593`; `electron/overlay.html:285-288` |
| **`Esc` after `confirmCapture()`** | Guarded by `isFinalized = true` (`overlay.html:279,301`), preventing double IPC messages. | `electron/overlay.html:278-301` |
