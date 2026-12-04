# 03 — OCR & Gemini Pipeline

- **Commit:** `d89b99661c8683ab11ecb665efddfe40c50a4989` (`d89b996`)
- **Working tree (pre-audit):** clean (`git status --short` empty before creating `docs/audit/`)
- **Date:** `2026-12-02`
- **Package:** `kotoba-japanese-english-translator@1.0.1`

---

## 1. Function Map of `lib/gemini.ts` (4,528 LOC)

| Line Range | Symbols / Functions | OCR-Related? |
|---|---|---|
| `L1-105` | Imports, re-exports from `./gemini-rate-limiter`, constants (`GEMINI_MODEL`, `DEFAULT_TIMEOUT_MS=25000`, `DEFAULT_STATUS_TIMEOUT_MS=10000`, `MAX_QUEUE_WAIT_MS=15000`, `STATUS_CACHE_TTL_MS=300000`, `SCHEMA_CACHE_VERSION="scm4-v1"`, `MAX_CONCURRENT_REQUESTS=2`, `MAX_QUEUE_SIZE=20`, `MAX_RETRIES=2`, `RETRY_BASE_DELAY_MS=1000`, `RETRY_JITTER_MS=400`, `MAX_BACKOFF_MS=10000`) | Shared (used by OCR) |
| `L106-229` | Error types & classes (`GeminiConfigError`, `GeminiTimeoutError`, `GeminiTranslationError`, `GeminiRateLimitError`, `GeminiProviderError`, `GeminiQueueTimeoutError`, `GeminiQueueOverflowError`, `GeminiLocalRateLimitError`, `GeminiAbortError`) | Shared |
| `L230-888` | Task/option/telemetry interfaces, `BoundedDiagnosticEventBuffer` (`L809-862`), `KotobaGeminiRuntimeState` (`L871-883`), `globalThis.__kotobaGeminiState` | Shared |
| `L890-1448` | Initializers, `recordRequestValidationFailure` (`L1137-1159`), `BoundedLruCache<T>` (`L1196-1271`), `createFreshRuntimeState` (`L1340-1354`, allocates `ocrCache`), `getRuntimeState` (`L1356-1422`), `recordUsageMetadata` (`L1424-1433`) | Shared (owns `ocrCache`) |
| `L1450-1965` | `getReadOnlyGeminiTelemetry` (`L1694-1885`), `getGeminiTelemetry` (`L1887-1907`), `normalizeServerText` (`L1909-1917`), `getApiKeyFingerprint` (`L1919-1923`), `createDeterministicKey` (`L1925-1935`), error predicates (`L1937-1964`) | Shared |
| `L1966-2685` | Google RPC `RetryInfo`/`ErrorInfo`/`QuotaFailure` parsers (`L1976-2265`), `classifyGeminiError` (`L2338-2611`), `logGeminiError` (`L2623-2652`), `toSanitizedGeminiError` (`L2654-2674`), `computeRetryDelayMs` (`L2676-2684`) | Shared |
| `L2686-3360` | Concurrency queue (`drainWaitQueue`, `releaseSlot`, `enqueueRateAwareConcurrencyWaiter` `L2734-2914`), `acquireRateBudgetAndSlot` (`L3011-3140`), `runWithConcurrencyAndRetry` (`L3142-3360`) | Shared |
| `L3362-3715` | `recordTerminalRequestOutcome` (`L3362-3473`), `runInFlightDeduplicated` (`L3479-3639`), `executeSmartGeminiTask` (`L3641-3715`) | Shared |
| `L3717-3834` | `getClient` (`L3717-3725`), `getGeminiModel` (`L3727-3738`), `withTimeout` (`L3743-3795`), `resolveRequestOptions` (`L3797-3816`), `normalizeContextList` (`L3818-3833`) | Shared |
| `L3835-3995` | `TRANSLATION_SYSTEM_INSTRUCTION`, `translationResponseSchema`, `buildTranslationPrompt`, `translateCore` | Translation only |
| `L3997-4234` | `VOCAB_SYSTEM_INSTRUCTION`, `vocabResponseSchema`, `buildVocabPrompt`, `parseVocabModelJson`, `translateText` | Vocabulary only |
| `L4236-4310` | **`OCR_SYSTEM_PROMPT` (`L4240-4249`), `extractTextFromImage` (`L4251-4310`)** | **OCR core** |
| `L4312-4528` | `classifyStatusFailure` (`L4316-4375`), `checkGeminiStatus` (`L4377-4528`) | Status probe only |

---

## 2. OCR Call Path (`/api/ocr` → SDK)

1. `app/api/ocr/route.ts:14-75`: Parses `await req.formData()`, extracts `formData.get("image")`, validates `file instanceof File`, `ALLOWED_TYPES` (`["image/jpeg", "image/jpg", "image/png", "image/webp"]`), and `file.size <= 8 * 1024 * 1024` (8 MB).
2. `app/api/ocr/route.ts:78-80`: Reads `arrayBuffer = await file.arrayBuffer()`, builds `imageBuffer = Buffer.from(arrayBuffer)`, encodes `base64Data = imageBuffer.toString("base64")`.
3. `app/api/ocr/route.ts:81-84`: Invokes `extractTextFromImage(base64Data, file.type, { signal: req.signal, imageBuffer })`.
4. `lib/gemini.ts:4256-4267`: Resolves options, computes `imagePayloadHash = sha256(imageBuffer ?? base64Data)` (uses raw `imageBuffer` bytes when passed), constructs `cacheKey = createDeterministicKey(["ocr", effectiveModel, mimeType, imagePayloadHash])`.
5. `lib/gemini.ts:4268-4275`: Estimates input tokens via `estimateTaskTokenBudget({ task: "ocr", promptText: OCR_SYSTEM_PROMPT, imageBuffer, base64Data, ocrFallbackInputTokens })` (`lib/gemini-rate-limiter.ts:889-948`).
6. `lib/gemini.ts:4277-4309`: Enters `executeSmartGeminiTask`: checks `ocrCache` (`L3685`) → joins or creates `inFlightRequests` entry (`L3509-3556`) → loops retries in `runWithConcurrencyAndRetry` (`L3173-3358`) → acquires FIFO slot + rate reservation in `acquireRateBudgetAndSlot` (`L3185-3194`) → instantiates `getGeminiModel({ modelName: effectiveModel })` (`L4288`) → calls `model.generateContent([...], { signal: attemptSignal })` inside `withTimeout(..., 25000, ...)` (`L4291-4303`) → reconciles `usageMetadata` (`L4305-4306`) → returns `result.response.text().trim()` (`L4307`).
7. `app/api/ocr/route.ts:86-103`: Rejects empty trimmed text with HTTP `422` (`code: "NO_TEXT_FOUND"`), else returns HTTP `200` `{ success: true, text: text.trim() }`.

---

## 3. Model, SDK, Generation Config, Safety, Thinking Types & Verbatim Prompt

- **Exact model constant (`lib/gemini.ts:88`):** `export const GEMINI_MODEL = process.env.GEMINI_MODEL || "gemini-flash-lite-latest";` — uses the floating alias `"-latest"` unless `GEMINI_MODEL` env var overrides it.
- **Installed SDK:** `@google/generative-ai@0.21.0` (`package.json:19`, confirmed via `npm ls --depth=0`).
- **Client instantiation (`lib/gemini.ts:3717-3738`):** `getClient()` constructs `new GoogleGenerativeAI(key)` on each call (no cached client singleton); `getGeminiModel()` calls `genAI.getGenerativeModel({ model, systemInstruction, generationConfig })`.
- **Exact SDK call in OCR (`lib/gemini.ts:4288-4299`):**
  - `getGeminiModel({ modelName: effectiveModel })` — **passes NO `systemInstruction`, NO `generationConfig`, and NO `safetySettings`** (unlike `translateCore` at `L3939-3948` and `translateText` at `L4210-4219`, which both set `systemInstruction` and `generationConfig`).
  - `model.generateContent([{ text: OCR_SYSTEM_PROMPT }, { inlineData: { data: base64Data, mimeType } }], { signal: attemptSignal })`.
- **SDK Thinking Types Check (`node_modules/@google/generative-ai/dist/types/`):**
  - Inspected `requests.d.ts:1-223`, `responses.d.ts:1-216`, `content.d.ts:1-230`, `index.d.ts:1-22`.
  - `GenerationConfig` (`requests.d.ts:74-113`) exposes **only**: `candidateCount`, `stopSequences`, `maxOutputTokens`, `temperature`, `topP`, `topK`, `responseMimeType`, `responseSchema`, `presencePenalty`, `frequencyPenalty`, `responseLogprobs`, `logprobs`.
  - `UsageMetadata` (`responses.d.ts:115-124`) exposes **only**: `promptTokenCount`, `candidatesTokenCount`, `totalTokenCount`, `cachedContentTokenCount`.
  - **Verdict:** `@google/generative-ai@0.21.0` exposes **NO** `thinkingConfig`, `thinkingBudget`, or `thoughtsTokenCount` TypeScript types (`OBSERVED`). Note that `getGeminiModel` types its wrapper parameter as `generationConfig?: Record<string, unknown>` (`lib/gemini.ts:3730`), so passing an untyped field compiles, but whether `0.21.0`'s serializer or the target v1beta endpoint honors it is **UNVERIFIED** (needs runtime test or SDK migration to `@google/genai`).

### Verbatim `OCR_SYSTEM_PROMPT` (`lib/gemini.ts:4240-4249`)
```text
You are a precision Optical Character Recognition (OCR) engine.
Your task is to transcribe all visible text from the image region with maximum fidelity.

Rules:
1. Accurately transcribe Japanese (Kanji, Hiragana, Katakana), English, and Thai characters.
2. Preserve original line breaks, paragraph structure, spacing, and punctuation marks exactly as they appear.
3. DO NOT translate the text into Thai or any other language.
4. DO NOT summarize, correct, rephrase, or add any notes, headers, or markdown formatting fences.
5. If the image contains no readable text or is unclear, respond with an empty string. Never guess, invent, or hallucinate words.
6. Output ONLY the raw transcribed text.
```

---

## 4. Cache, Dedupe, Queue, Rate Limiter, Retries, Timeouts, Abort & Errors

- **Cache (`lib/gemini.ts:1196-1271,1346-1349,1925-1935,4259-4281`):**
  - Storage: In-memory `BoundedLruCache` on `globalThis.__kotobaGeminiState` (process-local to Next.js server).
  - `ocrCache`: max **50 entries**, TTL **30 min** (`30 * 60 * 1000`), LRU promotion on hit (`L1221-1222`), prunes expired entries before evicting oldest key (`L1230-1239`). `translationCache` & `vocabularyCache`: 200 entries, 60 min TTL (`L1346-1347`). `statusCache`: single entry, 5 min TTL (`L92,4475-4479`).
  - OCR Key: `sha256("scm4-v1" | getApiKeyFingerprint() | "ocr" | effectiveModel | mimeType | sha256(imageBuffer ?? base64Data))`. **Note:** `OCR_SYSTEM_PROMPT` is **not** part of the hash (versioned only via `SCHEMA_CACHE_VERSION = "scm4-v1"`).
  - `shouldCache`: caches only non-empty trimmed strings (`L4281`).
- **In-flight Deduplication (`runInFlightDeduplicated`, `lib/gemini.ts:3479-3639`):**
  - Keyed by `cacheKey` in `state.inFlightRequests` `Map`. Reference-counted via `Set<symbol>` `subscribers` (`L3519,3560`).
  - Aborting one caller removes only its subscriber; the upstream `sharedController.abort()` fires **only** when `subscribers.size === 0` (`L3575-3583`).
- **Concurrency Queue (`lib/gemini.ts:91,98-99,2690-2914`):**
  - `MAX_CONCURRENT_REQUESTS = 2`, `MAX_QUEUE_SIZE = 20`, `MAX_QUEUE_WAIT_MS = 15000` (15 s).
  - FIFO waiters atomically commit both rate budget and concurrency slot inside `releaseSlot() → drainWaitQueue() → waiter.grant()` (`L2865-2896`) to eliminate TOCTOU races.
- **Process-Local Rate Limiter (`lib/gemini-rate-limiter.ts:6-22,657-668,710-948,1136-1337`):**
  - Windows: `RPM_WINDOW_MS = 60_000`, `TPM_WINDOW_MS = 60_000`, `RPD` aligned to `America/Los_Angeles` calendar midnight with DST handling (`L338-360`).
  - Env vars (`readQuotaConfig`, `L657-668`): `GEMINI_MAX_RPM`, `GEMINI_MAX_TPM`, `GEMINI_MAX_RPD`, `GEMINI_MAX_RETRIES` (0–5), `GEMINI_QUOTA_PARTITION_ID`, `GEMINI_OCR_ESTIMATED_INPUT_TOKENS`. **All limits default to `null` (disabled)** when unset; adaptive cooldown still activates on provider transient 429 (`ADAPTIVE_COOLDOWN_BASE_MS = 2000`, exponential up to `MAX_ADAPTIVE_COOLDOWN_MS = 60_000`, `L12-13,1436-1440`).
  - **Image token estimation (`L710-887`):** Parses raw PNG (`IHDR`), WEBP (`VP8X`/`VP8L`/`VP8`), or JPEG (`SOF`) header dimensions (or decodes up to 96 KB prefix of Base64 if no `Buffer`). Rule: `w <= 384 && h <= 384` → `258` tokens (`GEMINI_IMAGE_TILE_TOKENS`); larger → `crop_unit = max(1, floor(min(w,h)/1.5))`, `tiles = min(64, ceil(w/crop_unit)*ceil(h/crop_unit))`, `tiles * 258`. Fallback when dimensions unavailable: `DEFAULT_OCR_FALLBACK_IMAGE_TOKENS = 6 * 258 = 1548`. Reconciled against `usageMetadata.promptTokenCount` on completion (`L1263-1292`).
- **Retry / Backoff / Timeouts (`lib/gemini.ts:89-103,2676-2684,3168-3358,3743-3795`):**
  - `DEFAULT_MAX_RETRIES = 2` (for OCR/translate/vocab; `status` forces `maxRetries: 0` at `L4468`).
  - Retries ONLY when `classified.retryable === true` (`RATE_LIMIT_TRANSIENT` with verified RPC `QuotaFailure`/`RetryInfo`, `SERVICE_UNAVAILABLE` 502/503/504 or verified transient network errors). Unknown/daily 429 fails fast (`L2565-2577`).
  - Delay: `providerRetryAfterMs` (from Google RPC `google.rpc.RetryInfo.retryDelay`, `L2047-2060`) or `1000 * 2^attempt + rand(0..399)`, capped at `MAX_BACKOFF_MS = 10000`. If required wait > `10000 ms`, fails fast without sleeping (`L3335-3337`).
  - Per-attempt timeout: `DEFAULT_TIMEOUT_MS = 25000` (`withTimeout` races `Promise.race` and aborts `controller` passed to `generateContent(..., { signal })`). Note SDK caveat (`requests.d.ts:202-204`): `AbortSignal` is client-side only and does not stop server billing.
- **End-to-End `AbortController` Wiring:**
  - Client `app/ocr/page.tsx:129,298` (`controller.signal`) → HTTP connection abort → Next.js `req.signal` (`app/api/ocr/route.ts:82,105`) → `executeSmartGeminiTask` (`callerSignal`) → `runInFlightDeduplicated` subscriber cleanup (`L3571-3591`) → `sharedController.abort()` when 0 subscribers → `acquireRateBudgetAndSlot` / `sleepWithSignal` / `withTimeout` → `model.generateContent(..., { signal: attemptSignal })`.
- **Error Classification Enum & UI Mapping (`lib/gemini.ts:106-119,2338-2611`; `app/api/ocr/route.ts:119-149`):**

| `GeminiErrorCategory` | `code` | HTTP | Retryable | UI Message Summary (Thai) |
|---|---|---:|:---:|---|
| `ABORTED` | `REQUEST_ABORTED` | 499 | No | Request cancelled (`app/ocr/page.tsx:318` swallows silently) |
| `QUEUE_OVERLOADED` | `QUEUE_OVERLOADED` | 503 | No | Too many queued requests |
| `QUEUE_TIMEOUT` | `QUEUE_TIMEOUT` | 504 | No | Waited in queue too long |
| `REQUEST_TIMEOUT` | `TIMEOUT` | 504 | No | Gemini API timed out (25 s) |
| `AUTH_ERROR` | `CONFIG_ERROR` / `INVALID_API_KEY` / `PERMISSION_DENIED` | 500 / 401 / 403 | No | Missing key / invalid key / forbidden |
| `MODEL_NOT_FOUND` | `MODEL_NOT_FOUND` | 404 | No | Configured `GEMINI_MODEL` not found |
| `INVALID_REQUEST` | `INVALID_REQUEST` | 400 / 422 | No | Malformed or unsupported request |
| `CONTENT_BLOCKED` | `CONTENT_BLOCKED` | 422 | No | Blocked by Gemini safety policy |
| `QUOTA_LIMIT_ZERO` | `QUOTA_EXHAUSTED` / `PERMISSION_DENIED` | 429 / 403 | No | Billing disabled or limit=0 |
| `QUOTA_EXHAUSTED_DAILY` | `QUOTA_EXHAUSTED` | 429 | No | Daily/unknown quota exhausted |
| `RATE_LIMIT_TRANSIENT` | `RATE_LIMITED` | 429 | Yes | Transient RPM/TPM/BURST/cooldown (`Retry-After` header emitted) |
| `SERVICE_UNAVAILABLE` | `SERVICE_UNAVAILABLE` | 503 | Yes | Upstream 502/503/504 or transient socket error |
| `UNKNOWN_ERROR` | `UPSTREAM_ERROR` / `TRANSLATION_FAILED` | 502 | No | Unclassified upstream/parse failure |

---

## 5. API Route Validation Summary

| Route | Runtime | Accepted Input & Limits | Parsing / Error Codes |
|---|---|---|---|
| `POST /api/ocr` (`app/api/ocr/route.ts:9-151`) | `nodejs` | `multipart/form-data`, field `"image"` (`File`), MIME in `image/jpeg`, `image/jpg`, `image/png`, `image/webp`, `size <= 8 MB` (`L11-12,35-75`) | 400: `INVALID_REQUEST`, `MISSING_IMAGE`, `UNSUPPORTED_TYPE`, `FILE_TOO_LARGE`; 422: `NO_TEXT_FOUND`; 499: `REQUEST_ABORTED`; else `classifyGeminiError` status |
| `POST /api/translate` (`app/api/translate/route.ts:15-146`) | `nodejs` | JSON validated by `TranslationRequestSchema` (`lib/schemas.ts:27-65`): `text` 1..4000 chars (`<=1200` for `task: "vocabulary"`), `sourceLanguage` (`Japanese`/`English`/`auto`), `targetLanguage` (`"Thai"`), `task` (`"translation"`/`"vocabulary"`), `context` (≤3 strings × 300 chars) | 400: `INVALID_JSON`, `VALIDATION_ERROR`; 499: `REQUEST_ABORTED`; else `classifyGeminiError` status |
| `GET /api/status` (`app/api/status/route.ts:10-48`) | `nodejs`, `force-dynamic` | Query `?force=1` or `?force=true` (`L15-16`) | Always 200 JSON `{ connected, model, reason?, message?, cached, telemetry }` except 499 on abort (`L25-37`). Uncached probe sends `"ping"` (`maxOutputTokens: 16`, `maxRetries: 0`) to Gemini (`lib/gemini.ts:4463-4499`). |

---

## 6. Runtime API Key Resolution & Missing/Invalid Behavior

- **Where read (values never inspected/quoted):**
  - Electron Main (`electron/main.ts:160-214`): `resolveApiKey()` checks in order:
    1. DPAPI-encrypted `<userData>/gemini-key.bin` via `safeStorage.decryptString()` (`L160-181`, refuses legacy `"b64:"` prefix `L169-172`).
    2. `process.env.GEMINI_API_KEY` (`L210`).
    3. Project `.env.local` **ONLY when `!app.isPackaged && IS_DEV`** (`L193-205`).
  - Passed into forked Next.js standalone server via `env.GEMINI_API_KEY` (`electron/main.ts:299-310`); when user saves/clears key in Settings, Main writes/deletes `gemini-key.bin` and calls `restartNextServer()` (`electron/main.ts:734-758`).
  - Next.js server (`lib/gemini.ts:1920,3718,4381`): reads `process.env.GEMINI_API_KEY`. In `next dev` (non-Electron), Next.js loads `.env.local` into `process.env`.
- **Missing/Invalid behavior:**
  - Missing key: `checkGeminiStatus` returns `{ connected: false, reason: "missing_key" }` without calling Gemini (`lib/gemini.ts:4383-4392`); `extractTextFromImage`/`translateCore`/`translateText` throw `GeminiConfigError` → HTTP `500` `CONFIG_ERROR` (`lib/gemini.ts:2398-2415,3719-3722`).
  - Invalid key: Gemini returns HTTP 400/401/403 with `API_KEY_INVALID` → classified as `AUTH_ERROR`, `retryable: false`, HTTP `401` `INVALID_API_KEY` (`lib/gemini.ts:2455-2469`).

---

## 7. Shared vs OCR-Specific Boundary (Safe Insertion Guide for Phase 2)

- **Shared with Translation/Vocabulary (DO NOT break):** `getRuntimeState`, `BoundedLruCache`, `executeSmartGeminiTask`, `runInFlightDeduplicated`, `runWithConcurrencyAndRetry`, `acquireRateBudgetAndSlot`, `classifyGeminiError`, `lib/gemini-rate-limiter.ts`, `getGeminiModel`, `withTimeout`, `getReadOnlyGeminiTelemetry`.
- **OCR-Isolated (safe to tune in Phase 2 without touching translation):**
  - `OCR_SYSTEM_PROMPT` (`lib/gemini.ts:4240-4249`)
  - `extractTextFromImage` (`lib/gemini.ts:4251-4310`) — specifically `getGeminiModel({ modelName, systemInstruction, generationConfig })` at `L4288` and cache key inclusion of prompt/config version (`L4262-4267`)
  - `app/api/ocr/route.ts` (`L14-151`)
  - `electron/main.ts` + `app/ocr/page.tsx` OCR handoff & crop encoding.
