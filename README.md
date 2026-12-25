# 言葉 Kotoba — Japanese & English → Thai Desktop & Web Translator

**Kotoba** (`v1.0.1`) is an offline-first **Windows Desktop (Electron)** and **Web (Next.js)** application for translating Japanese and English into natural Thai, learning vocabulary & grammar, capturing screen text via hybrid OCR, and reviewing saved words with flashcards.

---

## 1. Key Features

### Zero-Token Offline Stack (Runs Before Cloud AI)
- **Local Offline Dictionary (IndexedDB + Deinflection):**
  - Ships with a curated **Starter Pack (572 words)** pre-seeded automatically.
  - Includes **5 bundled, zero-duplicate JMdict Japanese–Thai packs (`227,829` words)** compressed to `~13.4 MB` total inside the app — installable in 1 click via **Settings → พจนานุกรมในเครื่อง → `ดาวน์โหลด Pack`** (no internet required), bringing total offline lookup coverage to **228,401 unique entries** (`0` duplicates).
  - Supports Japanese verb/adjective deinflection, English lemmatization, per-pack enable/disable, custom `.json` pack import (up to `50,000` entries / `25 MB` per pack), and an offline test lookup tool.
- **Persistent Translation Cache (IndexedDB v2):** Configurable LRU cap & TTL, hit telemetry, inspector modal, and JSON export/import.
- **Local AI Mode (Ollama / LM Studio):** Connect to a local LLM on `localhost` for 0-token sentence translation and vocabulary analysis with optional cloud fallback.

### Translation & Language Learning
- **Multi-Provider Cloud AI:** Switch seamlessly between **Google Gemini** (`@google/genai`, default `gemini-flash-lite-latest` on `v1beta`), **OpenAI**, **OpenRouter**, **Groq**, **DeepSeek**, **Claude (Anthropic)**, and **Custom OpenAI-Compatible HTTPS** endpoints.
- **Session Context Mode:** Optional 3-sentence rolling context for consistent pronouns, register, and dialogue continuity.
- **Deep Vocabulary & Grammar Breakdown:** Contextual hiragana readings, kanji breakdown, grammar points, usage/register notes, related words, and native example sentences.
- **Saved Text & Flashcards:** Save translations/vocabulary intentionally, search & filter, and study with flip flashcards (furigana toggle, shuffle, known tracking).

### Desktop App, Hybrid OCR & Customization
- **Windows Desktop App (`Kotoba-Setup.exe`):** Electron 45 shell bundling a loopback-only Next.js standalone server (`http://127.0.0.1:3399`), system tray integration, and isolated user data profiles (`%APPDATA%\Kotoba`).
- **Native Screen-Region Capture & Hybrid OCR:**
  - Press `Ctrl+Shift+E` (customizable) anywhere on Windows to capture a screen region.
  - Default **`Auto (Hybrid)`** engine tries **Windows WinRT OCR** (offline, 0 quota) first and automatically falls back to **Gemini AI Vision** when needed, with 1-click **"อ่านใหม่ด้วย Gemini AI"**.
  - Client & Electron image preprocessing (`≤1280px` clamp, auto-trim whitespace, lossless PNG ≤120 KB / JPEG q=0.90) + persistent OCR image cache.
- **Minecraft-Style Custom Keybinds:** Rebind both OS-wide global shortcuts (Screen Capture, Show/Hide Window) and in-app shortcuts (navigation, OCR, flashcards, Settings) from **Settings → Desktop App**.
- **Personalization & Built-In User Guide:** Theme & motion controls plus a searchable in-app User Guide.

---

## 2. Tech Stack

- **Frontend / App:** Next.js 14 (App Router, `output: "standalone"`), React 18, TypeScript 5, Tailwind CSS, Lucide Icons
- **Desktop Runtime:** Electron 45, `electron-builder` (Windows NSIS installer & Portable)
- **AI & Validation:** `@google/genai` (default `gemini-flash-lite-latest`, `v1beta`), native HTTPS clients for OpenAI-compatible & Anthropic APIs, Zod v4
- **Offline Storage:** IndexedDB (Local Dictionary, Translation Cache v2, Web OCR Cache) + `localStorage` (Saved Text, Flashcards, UI settings)
- **Windows OCR:** Native WinRT OCR PowerShell worker (`electron/resources/win-ocr-worker.ps1`)
- **Testing:** Built-in Node.js test runner (`node:test`) with cross-platform test discovery (`scripts/run-unit-tests.mjs`)

---

## 3. Setup & Development

### Requirements
- **Node.js 20+** (tested on Node 20, 22, and 26; Windows 10/11 required for Electron packaging and Windows WinRT OCR)
- Optional: a Gemini API key from [Google AI Studio](https://aistudio.google.com/apikey) or an API key from OpenAI / OpenRouter / Groq / DeepSeek / Anthropic (or Ollama / LM Studio for 100% local offline use)

### Install & Configure

```bash
npm install
cp .env.local.example .env.local
```

Edit `.env.local` (for web/dev mode):

```env
GEMINI_API_KEY=your_gemini_api_key_here
GEMINI_MODEL=gemini-flash-lite-latest
```

Optional non-Gemini provider environment variables for web/dev mode: `OPENAI_API_KEY`, `OPENROUTER_API_KEY`, `GROQ_API_KEY`, `DEEPSEEK_API_KEY`, `ANTHROPIC_API_KEY`, `CUSTOM_AI_API_KEY`.

### Common Commands

| Command | Description |
| --- | --- |
| `npm run dev` | Start Next.js web dev server at `http://localhost:3000` |
| `npm run electron:dev` | Run Next.js (`localhost:3399`) + Electron desktop app in development mode (`%APPDATA%\Kotoba-Dev`) |
| `npm run electron:preview` | Run Electron against the local production build (`npm run build` first) |
| `npm run build` | Build Next.js production bundle and prepare `.next/standalone` |
| `npm run dist:win` | Build Windows NSIS installer → `release/Kotoba-Setup.exe` |
| `npm run dist:portable` | Build Windows portable executable → `release/Kotoba-Portable.exe` |
| `npm run test:unit` | Compile Electron TypeScript and run all `tests/*.test.mjs` unit tests (cross-platform) |
| `npx tsc --noEmit` | Run full TypeScript typecheck |
| `npm run lint` | Run ESLint (`next lint`) |

---

## 4. API Key Security & Deployment Notes

- **Desktop App (Recommended):** API keys entered in **Settings → AI & API Key** are encrypted with **Windows DPAPI (`safeStorage`)** inside `%APPDATA%\Kotoba` (`gemini-key.bin`, `cloud-ai-keys.bin`), injected only into the loopback-bound local Next.js process (`127.0.0.1:3399`), and never returned to the renderer.
- **Web / Development Mode:** Keys are read strictly server-side from `.env.local` / `process.env` inside `app/api/*` and `lib/gemini.ts` / `lib/cloud-llm.ts` (never prefixed with `NEXT_PUBLIC_`).
- **Public Web Deployment Protection (Optional):** API routes are unlocked by default for zero-friction Desktop/local use. When deploying to a public web server, set `KOTOBA_WEB_ACCESS_TOKEN` in your server environment:
  - `middleware.ts` enforces constant-time token verification (`x-kotoba-access-token`, `Authorization: Bearer <token>`, or `kotoba_access_token` cookie) across protected `/api/*` routes.
  - Per-IP sliding-window rate limiting (`lib/ip-rate-limiter.ts`) activates automatically on `/api/translate`, `/api/ocr`, and `/api/status` (or standalone via `KOTOBA_IP_RATE_LIMIT_ENABLED=true`), with configurable limits (`KOTOBA_IP_RATE_LIMIT_WINDOW_MS`, `KOTOBA_IP_RATE_LIMIT_TRANSLATE_MAX`, `KOTOBA_IP_RATE_LIMIT_OCR_MAX`, `KOTOBA_IP_RATE_LIMIT_STATUS_MAX`). See `.env.local.example`.

---

## 5. Project Structure

```text
app/
  layout.tsx                        Root shell, sidebar, global keybind handler, settings popover
  page.tsx                          Dashboard
  translation/page.tsx              Translation & vocabulary deep-dive UI
  ocr/page.tsx                      Text Extractor & Hybrid OCR UI
  saved/page.tsx                    Saved Text manager
  flashcards/page.tsx               Flashcard study UI
  settings/page.tsx                 Standalone Settings route
  api/
    translate/route.ts              POST translation & vocabulary (Gemini / Cloud AI / Local AI)
    ocr/route.ts                    POST Gemini Vision OCR
    status/route.ts                 GET Gemini connectivity check
    cloud-llm/test/route.ts         GET key statuses / POST Cloud AI connection & model list
    local-llm/status/route.ts       POST Ollama / LM Studio probe
    dictionary-packs/[id]/route.ts  GET decompressed bundled JMdict Thai dictionary packs
    settings-icon/[key]/route.ts    GET Settings category icons from gif-refs/

components/
  SettingsPanel.tsx                 Settings UI (Language, Personalization, AI & API Key, Local/Cache, Desktop, Data, Guide)
  DictionaryManagerModal.tsx        Installed packs manager + 1-click Download Pack catalog + offline test lookup
  settings/
    CloudAiProviderSettings.tsx     Multi-provider Cloud AI selector & DPAPI key manager
    KeybindSettings.tsx             Minecraft-style custom shortcut recorder
    PersonalizationPanel.tsx        Theme & appearance settings
    MotionSettings.tsx              Animation speed & intensity preferences
  translation/
    TranslationInputBox.tsx         Language controls, context bar & input box
    TranslationOutputCard.tsx       Phase 1 translation card, badges & quick actions
  ocr/
    OcrCaptureBanner.tsx            Screen capture hero banner & mode switcher
    OcrSourcePanels.tsx             Capture guide & image drag-and-drop uploader
    OcrExtractedTextBox.tsx         Extracted text editor, engine badge & AI re-read
    OcrTranslationResultCard.tsx    Inline OCR translation result & save actions

hooks/
  useTranslationFlow.ts             Translation/vocabulary state, lookup, caching & actions
  useOcrFlow.ts                     Screen/upload OCR, Electron IPC jobs & direct translation

electron/
  main.ts                           Main process, loopback server lifecycle, DPAPI keys, global shortcuts, OCR jobs
  preload.ts                        Context-isolated IPC bridge (`window.electronAPI`)
  capture-math.ts                   DPI-safe crop math, <=1280px clamping, auto-trim bounding box
  win-ocr.ts / ocr-job.ts           Windows WinRT OCR worker & hybrid OCR job orchestrator
  ocr-cache.ts / user-data.ts       Persistent disk OCR cache & isolated runtime profiles

lib/
  gemini.ts                         Backward-compatible facade re-exporting `lib/gemini/*`
  gemini/
    errors.ts                       Gemini error classes, RetryInfo/QuotaFailure & `classifyGeminiError`
    runtime.ts                      Concurrency queue, in-flight dedup, LRU cache & telemetry
    client.ts                       `getClient`, `getGeminiModel`, `withTimeout` & `checkGeminiStatus`
    tasks.ts                        `translateCore`, `translateText`, `parseVocabModelJson` & `extractTextFromImage`
  gemini-rate-limiter.ts            Process-local RPM / TPM / RPD & Pacific-day quota guard
  web-access-guard.ts               Edge-safe optional Access Token verifier used by `middleware.ts`
  ip-rate-limiter.ts                Optional Per-IP sliding-window rate limiter for public web deployments
  cloud-llm.ts / local-llm.ts       Multi-provider HTTPS Cloud AI & localhost Ollama/LM Studio clients
  dictionary-core.ts                Dictionary pack validator, lookup ranking, POS guard (`50k` / `25 MB` per pack)
  dictionary-db.ts                  IndexedDB store (`kotoba-dictionary-db`) with B-tree indexed lookups
  dictionary-catalog.ts             Registry for the 5 bundled downloadable JMdict Thai packs
  jp-deinflect.ts / en-lemmatize.ts Japanese morphology deinflection & English lemmatization
  keybinds.ts                       Custom keybind schema, conflict detection & persistence

public/dictionaries/
  kotoba-starter-v1.json            Built-in 572-word curated Starter Pack
  packs/*.json.gz                   5 gzipped JMdict Thai packs (227,829 entries, ~13.4 MB total)

scripts/
  run-unit-tests.mjs                Cross-platform `node:test` runner (Node 20/22/26+)
  prepare-standalone.mjs            Packages `.next/standalone` cleanly for Electron
  collect-release.mjs               Copies built installers into `release/`
  build-dictionary-catalog.mjs      Validates & compresses JMdict packs into `public/dictionaries/packs/`
  pipeline/                         JMdict extraction, V3 Thai validation, merge & audit scripts

tests/                              Unit test suites covering Gemini core, rate limiter, API routes, OCR, Cloud/Local AI & dictionaries (`npm run test:unit`)
```

---

## 6. Dictionary Data Attribution

The bundled offline Japanese–Thai dictionary packs (`v16` & `v17`) are derived from **JMdict** (Electronic Dictionary Research and Development Group, **EDRDG**) under **CC BY-SA 4.0**, with machine-generated and partially reviewed Thai glosses.
