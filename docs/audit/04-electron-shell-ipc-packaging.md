# 04 — Electron Shell, IPC Catalog & Packaging

- **Commit:** `d89b99661c8683ab11ecb665efddfe40c50a4989` (`d89b996`)
- **Working tree (pre-audit):** clean (`git status --short` empty before creating `docs/audit/`)
- **Date:** `2026-12-02`
- **Package:** `kotoba-japanese-english-translator@1.0.1`

---

## 1. `electron/main.ts` Structure (874 LOC) & App Lifecycle

| Lines | Section / Functions |
|---|---|
| `L1-105` | Imports, `NEXT_PORT=3399` (`L48`), `NEXT_URL="http://localhost:3399"` (`L49`), `SERVER_HOST="127.0.0.1"` (`L50`), `resolveUserDataConfig` + `runSafeMigration` + `app.setPath("userData" / "sessionData", USER_DATA)` (`L55-100`). |
| `L106-123` | Single-instance lock (`app.requestSingleInstanceLock`, quits if false `L107-110`); module globals (`mainWindow`, `overlayWindow`, `tray`, `serverProc`, `captureInProgress`, `hiddenForCapture`, `pendingOcrImage`). |
| `L124-155` | Desktop settings (`settings.json`: `shortcut`, `startWithWindows`, `minimizeToTray`), legacy `CommandOrControl+Shift+T` → `CommandOrControl+Shift+E` migration (`L143`). |
| `L157-230` | `readSavedApiKey` / `writeSavedApiKey` (Windows DPAPI `safeStorage`), `readEnvFileKey` (dev-only), `resolveApiKey`, `logServer` (appends `<userData>/logs/next-server.log`). |
| `L232-352` | `getServerEntry`, `isPortFree`, `probe`, `waitForUrl`, `startNextServer`, `stopNextServer`, `restartNextServer`. |
| `L354-463` | `LOADING_HTML`, `isAppUrl`, `createMainWindow` (`L365-414`), `showMainWindow` (`L416-425`), `bootApp` retry loop (`L427-463`). |
| `L465-511` | `createTray` (`L466-486`), `registerShortcut` (`L491-511`). |
| `L513-626` | `restoreAfterCapture`, `notifyCaptureError`, `triggerScreenCapture` (`L528-609`), `deliverPendingOcrImage` (`L612-626`). |
| `L628-764` | `fromApp` (`L629-632`), `fromOverlay` (`L634-636`), `getDesktopStatus` (`L638-655`), `setupIPC` (`L657-764`). |
| `L766-874` | `cleanupSmokeProfile`, `quitApp`, `app.whenReady` (`L805-849`), `window-all-closed` (`L851-854`), `before-quit` (`L856-866`, flushes Chromium storage, unregisters shortcuts, kills `serverProc`), `will-quit` (`L868-873`, destroys tray, smoke cleanup). |

### BrowserWindows & Security Guards
| Window | Created At | `webPreferences` | Navigation / Permission Guards & CSP |
|---|---|---|---|
| `mainWindow` | `electron/main.ts:365-414` (`1280×820`, min `900×600`, `show: false`, `backgroundColor: "#0f172a"`) | `contextIsolation: true`, `nodeIntegration: false`, `sandbox: true`, `preload: preload.js` (`L373-378`) | `setWindowOpenHandler` denies all popups & opens external `http(s)://` in default browser (`L391-394`); `will-navigate` blocks non-`NEXT_URL` navigation (`L395-400`). **No explicit CSP header/meta** (`OBSERVED`, F-014); **no `setPermissionRequestHandler`** (`OBSERVED`). |
| `overlayWindow` | `electron/main.ts:568-596` (`display.bounds`, `frame: false`, `transparent: true`, `alwaysOnTop: true` + `"screen-saver"`, `skipTaskbar: true`, `fullscreen: false`, `enableLargerThanScreen: true`) | `contextIsolation: true`, `nodeIntegration: false`, `sandbox: true`, `preload: overlay-preload.js` (`L583-588`) | Loads local `electron/overlay.html` via `loadFile`. No `will-navigate`/`setWindowOpenHandler` or CSP set (`OBSERVED`). |

---

## 2. Complete IPC Catalog (19 Channels + Preload Surfaces)

### Main ↔ Renderer (`electron/preload.ts` → `window.electronAPI`, `electron/main.ts:657-764`)
| Channel | Direction | Registered At | Sender Validation | Payload | Handler Summary |
|---|---|---|---|---|---|
| `consume-pending-ocr-image` | Renderer → Main (`invoke`) | `main.ts:679-684` | `fromApp(event)` ✓ | none → `string \| null` | Returns & clears `pendingOcrImage` (one-shot PNG data URL). |
| `copy-to-clipboard` | Renderer → Main (`invoke`) | `main.ts:686-690` | `fromApp(event)` ✓ | `text: string` → `boolean` | Writes string to OS clipboard (`clipboard.writeText`). |
| `get-settings` | Renderer → Main (`invoke`) | `main.ts:692` | **None** ✗ (F-014) | none → `AppSettings` | Returns `loadSettings()` (`shortcut`, `startWithWindows`, `minimizeToTray`). |
| `save-settings` | Renderer → Main (`invoke`) | `main.ts:694-709` | `fromApp(event)` ✓ | `Partial<AppSettings>` → `boolean` | Persists desktop `settings.json`, re-registers shortcut, updates Windows login item. |
| `open-external` | Renderer → Main (`invoke`) | `main.ts:711-714` | `fromApp(event)` ✓ | `url: string` (`/^https?:\/\//`) | Opens external URL via `shell.openExternal`. |
| `trigger-capture` | Renderer → Main (`invoke`) | `main.ts:716-719` | `fromApp(event)` ✓ | none | Invokes `triggerScreenCapture()`. |
| `get-platform` | Renderer → Main (`invoke`) | `main.ts:721` | **None** ✗ (F-014) | none → `string` | Returns `process.platform`. |
| `get-app-version` | Renderer → Main (`invoke`) | `main.ts:723` | **None** ✗ (F-014) | none → `string` | Returns `app.getVersion()`. |
| `navigate-to` | Renderer → Main (`invoke`) | `main.ts:725-729` | `fromApp(event)` ✓ | `routePath: string` (leading `/` only) | Echoes `"navigate-to"` back to `mainWindow.webContents`. |
| `get-desktop-status` | Renderer → Main (`invoke`) | `main.ts:732` | `fromApp(event)` ✓ | none → `DesktopStatus \| null` | Returns version, mode, userDataPath, migrationStatus, shortcut, API key source/encryption status (never key value). |
| `set-gemini-api-key` | Renderer → Main (`invoke`) | `main.ts:734-747` | `fromApp(event)` ✓ | `key: string` (trimmed, `<=256`, no whitespace) → `KeyResult` | Encrypts via DPAPI (`safeStorage`), writes `gemini-key.bin`, restarts Next.js server. |
| `clear-gemini-api-key` | Renderer → Main (`invoke`) | `main.ts:749-758` | `fromApp(event)` ✓ | none → `KeyResult` | Deletes `gemini-key.bin`, restarts Next.js server. |
| `open-user-data-folder` | Renderer → Main (`invoke`) | `main.ts:760-763` | `fromApp(event)` ✓ | none | Opens `USER_DATA` in OS file explorer (`shell.openPath`). |
| `ocr-image-ready` | Main → Renderer (`send`) | `main.ts:622`, `preload.ts:63-67` | Main-originated | none | Notifies `/ocr` page that `pendingOcrImage` is ready to consume. |
| `ocr-capture-error` | Main → Renderer (`send`) | `main.ts:522`, `preload.ts:74-78` | Main-originated | `message: string` | Delivers capture failure message to `/ocr`. |
| `navigate-to` (push) | Main → Renderer (`send`) | `main.ts:624,728`, `preload.ts:91-96` | Main-originated | `routePath: string` | Consumed by `ElectronNavigator.tsx:20-22` → `router.push(routePath)`. |

### Main ↔ Overlay (`electron/overlay-preload.ts` → `window.overlayAPI`)
| Channel | Direction | Registered At | Sender Validation | Payload | Handler Summary |
|---|---|---|---|---|---|
| `screenshot-ready` | Main → Overlay (`send`/`once`) | `main.ts:594`, `overlay-preload.ts:16-21` | Main-originated | `imageDataURL: string` | Delivers full-screen PNG data URL to `overlay.html:144-158`. |
| `region-selected` | Overlay → Main (`send`) | `main.ts:659-668`, `overlay-preload.ts:6-8` | `fromOverlay(event)` ✓ + `data:image/` check | `croppedDataURL: string` | Destroys overlay, clears capture flags, stores `pendingOcrImage`, calls `deliverPendingOcrImage()`. |
| `overlay-cancel` | Overlay → Main (`send`) | `main.ts:671-676`, `overlay-preload.ts:11-13` | `fromOverlay(event)` ✓ | none | Destroys overlay, calls `restoreAfterCapture()`. |

---

## 3. Settings, Secret Storage, `userData` Layout & Migration

- **Desktop files under `USER_DATA` (`electron/main.ts:102-104`, `electron/user-data.ts:324-331,508`):**
  - `settings.json`: `{ shortcut, startWithWindows, minimizeToTray }` (`electron/main.ts:125-155`).
  - `gemini-key.bin`: Raw Windows DPAPI ciphertext from `safeStorage.encryptString(key)` (`electron/main.ts:183-191`). Refuses to store unencrypted keys or read legacy `"b64:"` payloads (`L169-172,184-188`).
  - `profile-meta.json`: `{ appId, mode, version, createdAt, updatedAt }` (`electron/user-data.ts:501-536`).
  - `migration.json`: Written after verified copy-and-verify production migration (`electron/user-data.ts:470-483`).
  - `logs/next-server.log`: Appended stdout/stderr from forked Next.js server (`electron/main.ts:224-229`).
  - Chromium `Local Storage/leveldb` & `IndexedDB/`: Holds renderer `kotoba.*.v1` keys and wallpaper blobs (`app.setPath("userData" / "sessionData", USER_DATA)`, `L96-97`).
- **Profile Isolation (`electron/user-data.ts:170-317`):**
  - Explicit `KOTOBA_USER_DATA_DIR` (blocks Dev/Preview dirs in packaged modes, `L200-226`)
  - Smoke test (`--smoke-test` / `KOTOBA_SMOKE_TEST=1`): isolated `kotoba-smoke-*` under `os.tmpdir()`, validated by `isSafeTemporarySmokeProfilePath` (`L94-146,229-264`)
  - Portable (`PORTABLE_EXECUTABLE_DIR` / `_FILE`): `<PORTABLE_EXECUTABLE_DIR>\Kotoba-Data` (refuses temp dirs & Dev/Preview dirs, `L267-295`)
  - Installed production: `%APPDATA%\Kotoba`; Dev: `%APPDATA%\Kotoba-Dev`; Preview: `%APPDATA%\Kotoba-Preview` (`L192-197,298-304`).
- **Migration (`runSafeMigration`, `electron/user-data.ts:395-499`):** Runs **only** in standard `production` mode when `%APPDATA%\Kotoba` has no existing data; requires explicit `legacyProductionVerified: true` inside `%APPDATA%\kotoba-japanese-english-translator\profile-meta.json`, otherwise stops with `stopped-ambiguous-source` leaving legacy data untouched (`L425-433`).

---

## 4. Next.js Server Startup Across Modes

| Mode | Trigger Command (`package.json:6-16`) | Server Mechanism (`electron/main.ts:233-346`) | Port & Health Check |
|---|---|---|---|
| Web dev | `npm run dev` | External `next dev` (port 3000) | N/A (no Electron) |
| Electron dev | `npm run electron:dev` | `concurrently`: `next dev -p 3399` + `wait-on http://localhost:3399` + `launch-electron-sanitized.cjs` (`NODE_ENV=development`) | `startNextServer()` skips fork, runs `waitForUrl("http://localhost:3399", 120_000)` (`L276-280`) |
| Electron preview | `npm run electron:preview` | Compiles Electron TS, launches Electron → `utilityProcess.fork(".next/standalone/server.js")` (`L236,314`) | Checks `isPortFree(3399)` (`L292`), forks with `PORT=3399`, `HOSTNAME=127.0.0.1`, `NODE_ENV=production`, `NEXT_TELEMETRY_DISABLED=1`, `delete ELECTRON_RUN_AS_NODE`, injects `GEMINI_API_KEY`; polls `http://127.0.0.1:3399/` every 300 ms up to 60 s (`L263-271,333`) |
| Packaged Setup / Portable | `Kotoba-Setup.exe` / `Kotoba-Portable.exe` | Same `utilityProcess.fork`, entry resolved via `path.join(process.resourcesPath, "app-server", "server.js")` (`L234-235`) | Same port-3399 check & 60 s poll. Failure shows Thai/EN error dialog with `Retry` / `Quit` & last 15 lines of `next-server.log` (`L443-460`). `restartNextServer()` stops & re-forks on API key change (`L348-352`). |

---

## 5. Packaging (`electron-builder.json` & `scripts/`)

- **`electron-builder.json` (`L1-98`):**
  - `appId: "com.kotoba.translator"`, `productName: "Kotoba"`, `asar: true`, `directories: { output: "dist-electron", buildResources: "electron/icons" }` (`L2-9`).
  - **`files` (into `app.asar`, `L10-31`):** Includes `electron/dist/**`, `electron/overlay.html`, `electron/icons/**`, `package.json`. Explicitly excludes `!node_modules/**`, `!.env*`, `!**/.env*`, `!**/Kotoba-Data/**`, `!**/Kotoba-Dev/**`, `!**/Kotoba-Preview/**`, `!**/Local Storage/**`, `!**/IndexedDB/**`, `!**/gemini-key.bin`, `!**/settings.json`, `!**/migration.json`, `!**/profile-meta.json`, `!**/smoke-test.json`. *(Note: `electron/dist/**` DOES include `.js.map` source maps — F-015.)*
  - **`extraResources` (`L32-64`):** Copies `.next/standalone` → `resources/app-server` (filtering out `.env*`, profile dirs, `gemini-key.bin`, etc.) AND `.next/standalone/node_modules` → `resources/app-server/node_modules` (filtering `!.env*`, `!**/.env*`).
  - **Windows targets (`L65-92`):** x64 `nsis` (`Kotoba-Setup.exe`, `oneClick: false`, `perMachine: false`, `allowToChangeInstallationDirectory: true`, `deleteAppDataOnUninstall: false`, Desktop + Start Menu shortcuts) and x64 `portable` (`Kotoba-Portable.exe`), icon `electron/icons/icon.ico`.
  - **macOS target (`L93-97`):** `dmg`, references `electron/icons/icon.icns` (**file does not exist in repo** — F-015).
- **Would any `.env*` be bundled in packaged builds?** **NO** (`OBSERVED`):
  1. `scripts/prepare-standalone.mjs:51-68` strips every `.env*` file (plus `gemini-key.bin`, `settings.json`, profile dirs) from `.next/standalone` after `next build`.
  2. `electron-builder.json:16-17,38-39,60-61` explicitly filters `!.env*` and `!**/.env*` from `files`, `extraResources[0]`, and `extraResources[1]`.
  3. `scripts/collect-release.mjs:10-31` purges profile/key artifacts from `release/` before copying `Kotoba-Setup.exe` & `Kotoba-Portable.exe`.
- **`package.json` scripts (`L6-17`):** `dev`, `build` (`next build && node scripts/prepare-standalone.mjs`), `start`, `lint`, `electron:compile` (`tsc -p electron/tsconfig.json`), `electron:dev`, `electron:build` (`build && electron:compile && electron-builder && collect-release.mjs`), `electron:preview`, `dist:win` (NSIS only), `dist:portable` (Portable only).
- **`scripts/` summary:**
  - `prepare-standalone.mjs` (70 LOC): copies `.next/static` & `public/`, strips `.env*` and forbidden profile/key files (`L20-68`).
  - `collect-release.mjs` (47 LOC): cleans `release/` forbidden items, copies `Kotoba-Setup.exe` / `Kotoba-Portable.exe` (`L10-42`).
  - `launch-electron-sanitized.cjs` (399 LOC): deletes `ELECTRON_RUN_AS_NODE`, manages ownership-verified temp smoke profiles with Windows `EBUSY/EPERM` retry cleanup (`L63-388`).
  - `make-icon.ps1` (107 LOC): Windows PowerShell/.NET icon generator (`icon.png`, `icon.ico`).

---

## 6. Platform Guards & Desktop Features Presence

- **Platform checks:** `process.platform === "win32"` path case normalization (`electron/user-data.ts:62,68`), `process.platform !== "darwin"` in `window-all-closed` (`electron/main.ts:853`), Windows `app.setAppUserModelId("com.kotoba.translator")` (`electron/main.ts:806`), Windows DPAPI `safeStorage` (`electron/main.ts:163,184`), PowerShell `make-icon.ps1`.
- **Feature presence:**
  - **System Tray:** **Present** (`createTray`, `electron/main.ts:466-486`, double-click opens window, context menu has Open / Capture / Quit; `close` minimizes to tray when `minimizeToTray` is true `L402-407`).
  - **Autostart (`startWithWindows`):** **Present in backend** (`app.setLoginItemSettings` via `save-settings` IPC `electron/main.ts:702-707`), **absent in Settings UI** (`components/SettingsPanel.tsx` does not expose a toggle; `OBSERVED`).
  - **Single-instance lock:** **Present** (`app.requestSingleInstanceLock`, focuses existing window on `second-instance`, `electron/main.ts:107-110,802-803`).
  - **Auto-updater (`electron-updater` / `autoUpdater`):** **Absent** (`package.json:18-40`, `electron/main.ts`).
