# Kotoba — Duplicate Detection Master Progress Ledger

> Authoritative status vocabulary: **Implemented**, **Committed**, **Tested**, **Audited**, **Verified** (no completion percentages).

## Stage 0 — Baseline
- **Baseline Commit:** `cc63d04` (local tag: `dd-baseline-cc63d04`)
- **Working Tree:** Clean (`git status --short` empty)
- **Baseline Gate Results:** `tsc` app PASS, `tsc` electron PASS, `lint` PASS, `test:unit` 39/39 PASS, `build` PASS.
- **Status:** Verified

---

## Stage Summary Table

| Stage | Commit | Status | Tests (pass/total) | Key Decisions / Raw Numbers |
|---|---|---|---|---|
| Stage 0 — Baseline | `cc63d04` (`dd-baseline-cc63d04`) | Verified | 39 / 39 | Clean baseline tag created; full gate PASS |
| Stage 1 — Close Phase 1 gaps | `fa1caa6` | Implemented · Committed · Tested · Audited | 42 / 42 | Added pure `resolveCacheWriteParams`, removed `findLocalTranslation`, added 3 unit tests, hardened cross-path OCR `isOcrLoading` guard |
| Stage 2 — Measurement harness | `5ef2a5b` | Implemented · Committed · Tested · Audited | 42 / 42 | 11,352 diff pairs on Electron 45.3.0: d64 min=0 (4,116 ≤3, 668 ==0), d256 min=0 (201 ≤3), MAD48 min=0.02 vs same max=2.24; 9×8 blank guard had 3 false rejects + 2 false accepts |
| Stage 3 — OCR image cache hardening | `0307017` | Implemented · Committed · Tested · Audited | 49 / 49 | Perceptual matching disabled (exact SHA-256 only); post false matches 4,116 → 0; original-pixel blank guard 0 false rejects / 0 false accepts (20/20); v2 composite key (`sha256`+`engine`+`language`+`route`+`modelVersion`), atomic serialized write, BGRA/RGBA parity test |
| Stage 4 — OCR cache UI & clear | `0001d5b` | Implemented · Committed · Tested · Audited | 50 / 50 | Added narrow `clearOcrCache` IPC (no args/paths), Electron-only "ล้างแคชภาพ OCR" row in Settings with confirm step & isolation, cleared modal cache badge on new job / reread start |
| Stage 5 — Browser/upload OCR cache audit | *(no code change)* | Audited · Verified | 50 / 50 | Persistent browser/upload cache disabled (removed in `0307017`); server in-RAM `ocrCache` (`lib/gemini.ts:1348,4261-4286`) verified safe (50 entries, 30m TTL, exact SHA-256 + `SCHEMA_CACHE_VERSION` + `apiKeyFingerprint` + `"ocr"` + `"ocr-v3"` + `effectiveModel` + `mimeType`) |
| Stage 6 — Phase 3 traceability & docs | *(see git log HEAD)* | Implemented · Committed · Tested · Audited | 52 / 52 | Added E2E `OcrJobManager`+`PersistentOcrCache` reread failure/overwrite test + LRU 200 rapid write test; full traceability table + `docs/audit/*` status vocabulary aligned |
| Stage 7 — Final report & QA handoff | — | Pending Manual QA | 52 / 52 | All automated stages Committed + Tested; sole remaining item is human Manual QA |

---

## Stage 1 — Cross-Path OCR Race Review (`0da3a10` audit, `app/ocr/page.tsx`)

| Scenario | Mechanism (`app/ocr/page.tsx`) | Cancels wanted job? | Can leave `isOcrLoading` / `translating` stuck? | Verdict / Fix |
|---|---|---|---|---|
| **Electron capture (`Ctrl+Shift+E`)** | `applyJobSnapshot` (`L366-419`): on `"running"` & `"done"` increments `ocrRequestIdRef`, aborts `ocrAbortControllerRef`; on `"done"` calls `resetDirectTranslationState()`. | No — only cancels superseded browser upload OCR or old translation when user triggers a new capture. | Unrelated Electron `"error"`/`onCaptureError` previously called `setIsOcrLoading(false)` even while browser upload OCR was running. | **Fixed** (`fa1caa6`): guard `wasActiveElectronJob \|\| !ocrAbortControllerRef.current`. |
| **Browser screen capture** | `handleRegionSelected` calls `beginOcrRequest()` and `resetDirectTranslationState()` on result. | No — only cancels superseded OCR on explicit confirm. | No — `finally` guards `ocrRequestIdRef.current === requestId`. | **PASS** |
| **Image file upload OCR** | `handleExtractFromUploadedImage` uses `beginOcrRequest()`, `isCurrentOcrRequest()`, button disabled while `isOcrLoading`. | No — disabled during OCR; global shortcut supersedes only on user trigger. | No — aborted upload `finally` cannot clobber Electron's `isOcrLoading`. | **PASS** |
| **Clear button** | `Clear` calls `resetDirectTranslationState()`, does NOT cancel active OCR. | No. | No — sets `translating(false)` and aborts `directTranslateAbortControllerRef`. | **PASS** |
| **New OCR during in-flight translate** | All 5 OCR arrival paths call `resetDirectTranslationState()` before `setText`. | No — prevents stale translation overwriting card for new OCR text. | No — `directTranslateRequestIdRef` bumped & `translating(false)`. | **PASS** |

---

## Stage 5 — Browser / Upload OCR Cache Audit (Read-Only)

- **Decision (final):** NO persistent cache for the browser/upload path. Unsafe 9×8 perceptual `localStorage` cache (`kotoba.browserOcrCache.v1`) was removed in Stage 3 (`0307017`); browser/upload keeps only the hardened original-pixel blank guard (`lib/image-hash.ts`) + server in-RAM exact cache.
- **Server in-RAM `ocrCache` Audit (`lib/gemini.ts` & `app/api/ocr/route.ts`):**
  - **Store & Limits:** `lib/gemini.ts:1348,1411` — `BoundedLruCache<string>(50, 30 * 60 * 1000)` (max 50 entries, 30-minute TTL, in-RAM only).
  - **Key Fields:** `lib/gemini.ts:1925-1935,4261-4270` — SHA-256 of `SCHEMA_CACHE_VERSION | apiKeyFingerprint | "ocr" | OCR_PIPELINE_VERSION ("ocr-v3") | effectiveModel | mimeType | sha256(imageBuffer ?? base64Data)`.
  - **Engine Isolation:** `extractTextFromImage` is strictly Gemini Vision; Windows OCR never accesses `getRuntimeState().ocrCache`.
  - **Language Isolation:** `app/api/ocr/route.ts:33-85` and `lib/gemini.ts:4244-4251` use a single language-agnostic verbatim transcription prompt (Japanese/English/Thai); no language parameter alters the output.
  - **Empty/Error Safety:** `shouldCache: (text) => typeof text === "string" && text.trim().length > 0` (`lib/gemini.ts:4286`); errors and aborts throw before caching.
  - **Verdict:** **PASS** — key cannot return a wrong-engine, wrong-model, or wrong-language result. Zero edits to `lib/gemini.ts` required.
  - **Minor Note (documented in Remaining Risks):** If Electron `rereadWithGemini` runs within 30 minutes on the exact same encoded `crop.buffer` previously sent to `/api/ocr`, server in-RAM `ocrCache` will serve the cached Gemini response rather than making a second Gemini API call (still same engine/model/bytes; never a wrong-engine result).

---

## Stage 6 — End-to-End Traceability Table

| Requirement (Verification Plan / Master Task) | Verdict | Proof (`test name` or `file:line`) |
|---|---|---|
| `normalizeLookupText` unchanged (NFKC, whitespace, Latin case preserved, kana `きよう/きょう`, `つ/っ`, `ひよう/ひょう` distinct) | **PASS** | `tests/duplicate-detection.test.mjs`: `normalizeLookupText characterization...`; `git diff b376d05 HEAD -- lib/translation-cache.ts` (empty) |
| Persistent translation cache LRU 500, >2000 char guard, corrupt JSON / old-shape drop, quota shrink, structured vocabulary preserved | **PASS** | `tests/duplicate-detection.test.mjs`: `buildTranslationCacheKey...`, `lruInsert & lruTouch...`, `Translation cache localStorage robustness...` |
| Saved Text dedupe: fill-empty-only merge, never overwrites existing `originalText`/`translatedSummary`/complete deep analysis, sets `updatedAt` | **PASS** | `tests/duplicate-detection.test.mjs`: `saveSavedText: fill-empty-only merge...`; `app/translation/page.tsx:616-663`; `app/ocr/page.tsx:874-920` |
| Flashcard dedupe: no mutation, `allowDuplicate`, homograph readings (`今日: きょう` vs `こんにち`), empty-reading rule | **PASS** | `tests/duplicate-detection.test.mjs`: `addFlashcard: dedupe without mutation...`; UI 5 call sites → Manual QA |
| Pure `resolveCacheWriteParams(params, response)` resolves `"auto"` → detected language, preserves explicit, never mutates input | **PASS** | `lib/translation-lookup.ts:33-52`; wired at `app/translation/page.tsx:339,540` & `app/ocr/page.tsx:839`; `tests/duplicate-detection.test.mjs`: `resolveCacheWriteParams...` |
| Auto probe ordering `Japanese → English → auto`; resolved entry beats legacy `"auto"`; legacy `"auto"` fallback as last resort; kana distinct | **PASS** | `lib/translation-lookup.ts:95-100`; `tests/duplicate-detection.test.mjs`: 4 dedicated `resolveLocalTranslationLookup` tests |
| Legacy wrappers (`saveCachedTranslation`, `getCachedTranslations`, `findLocalTranslation`) removed with 0 app callers | **PASS** | Commits `cc63d04` & `fa1caa6`; `tests/duplicate-detection.test.mjs:420-422` (`=== undefined`) |
| Cross-path OCR race review & `/ocr` Clear abort + card reset on new OCR text | **PASS** | `app/ocr/page.tsx:176-190,322-345,366-419,1357-1369`; Stage 1 scenario table above; live Slow 3G / Clear → Manual QA |
| Stage 2 measurement harness on real Electron `nativeImage.resize` (≥40 JP sentences, 11,352 diff pairs, 144 perturbations, 20 blank-guard cases) | **PASS** | `scripts/dd-audit/*`; `docs/audit/duplicate-detection-phase2-measurements.md`; `docs/audit/dd-phase2-vectors.json` |
| Perceptual matching decision applied literally: disabled (`PERCEPTUAL_MATCHING_ENABLED = false`), exact SHA-256 only, 0 false matches post-hardening | **PASS** | `electron/image-hash.ts:18`; `electron/ocr-cache.ts:14,242-255`; post-hardening Electron re-run: `0` false matches across 11,352 pairs; `tests/duplicate-detection.test.mjs`: `Stage 3 regression...` (2 tests) |
| Original-pixel blank guard accepts all 12 must-ACCEPT cases & rejects all 8 must-REJECT cases (0 false rejects, 0 false accepts) | **PASS** | `electron/image-hash.ts:62-158`; `lib/image-hash.ts:66-162`; post-hardening Electron re-run: `0` accept fails, `0` reject fails; `tests/duplicate-detection.test.mjs`: `Stage 3 blank guard...` |
| OCR cache key includes `engine`, `language`, `route` (`normal`/`vertical`), `modelVersion`, schema `version: 2` (v1 silently dropped) | **PASS** | `electron/ocr-cache.ts:14-42,84-94,209-214`; `electron/main.ts:643-797`; `tests/duplicate-detection.test.mjs`: `Stage 3 cache key isolation...` |
| `rereadWithGemini` bypasses cache, overwrites rejected entry on success, keeps old entry untouched on failure | **PASS** | `electron/ocr-job.ts:214-217`; `electron/main.ts:703-709`; `tests/duplicate-detection.test.mjs`: `OcrJobManager.rereadWithGemini...`, `Stage 3 rereadWithGemini overwrite...`, `Stage 6 E2E OcrJobManager + PersistentOcrCache...` |
| Persistence safety: atomic unique-tmp rename, serialized writes, corrupt JSON → empty, LRU 200 / TTL 7d, max text 4000, never stores image bytes | **PASS** | `electron/ocr-cache.ts:141-207,264-308`; `tests/duplicate-detection.test.mjs`: `Stage 3 persistence safety...`, `Stage 6 PersistentOcrCache LRU 200 cap...` |
| Explicit channel order (`bgra` vs `rgba`) & `electron/image-hash.ts` ↔ `lib/image-hash.ts` parity proven via asymmetric Red/Blue pattern | **PASS** | `electron/image-hash.ts:49-56`; `lib/image-hash.ts:53-60`; `tests/duplicate-detection.test.mjs`: `Stage 3 channel order & parity...` |
| Narrow IPC `clearOcrCache` (no args/paths, deletes only `ocr-cache.json`) + Electron-only Settings row + OcrResultModal badge clears on new job/reread | **PASS** | `electron/main.ts:1343-1352`; `electron/preload.ts:107-109`; `types/electron.d.ts:101-102`; `components/SettingsPanel.tsx:524-576`; `components/OcrResultModal.tsx:97`; `app/ocr/page.tsx:376-378`; `tests/duplicate-detection.test.mjs`: `Stage 4 clearOcrCache isolation...`; UI interaction → Manual QA |
| Browser/upload path: NO persistent cache; server in-RAM `ocrCache` audited safe | **PASS** | `lib/image-hash.ts`; `lib/gemini.ts:1348,1925-1935,4261-4286`; `app/api/ocr/route.ts:33-103`; Stage 5 section above |
| Non-automatable UI behaviors (badges, inline duplicate flashcard notices, Slow 3G Clear, Offline `"แปลใหม่"`/`"วิเคราะห์ใหม่"`, live screen capture overlay, Settings UI clicks) | **MANUAL QA** | Covered in Stage 7 Manual QA Checklist |
