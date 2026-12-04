# Kotoba — Duplicate Detection Master Progress Ledger

> Authoritative status vocabulary: **Implemented**, **Committed**, **Tested**, **Audited**, **Verified** (no completion percentages).

## Stage 0 — Baseline
- **Baseline Commit:** `cc63d04` (local tag: `dd-baseline-cc63d04`)
- **Working Tree:** Clean (`git status --short` empty)
- **Baseline Gate Results:**
  - `npx tsc --noEmit`: **PASS** (exit 0)
  - `npx tsc -p electron/tsconfig.json --noEmit`: **PASS** (exit 0)
  - `npm run lint`: **PASS** (`✔ No ESLint warnings or errors`)
  - `npm run test:unit`: **PASS** (`39` total, `39` pass, `0` fail)
  - `npm run build`: **PASS** (`✓ Compiled successfully`, `11/11` static pages, `[prepare-standalone] done`)
- **Status:** Verified

---

## Stage Summary Table

| Stage | Commit | Status | Tests (pass/total) | Key Decisions / Numbers |
|---|---|---|---|---|
| Stage 0 — Baseline | `cc63d04` (`dd-baseline-cc63d04`) | Verified | 39 / 39 | Clean baseline tag created; full gate PASS |
| Stage 1 — Close Phase 1 gaps | `fa1caa6` | Implemented · Committed · Tested · Audited | 42 / 42 | Added pure `resolveCacheWriteParams`, removed `findLocalTranslation`, added 3 new test cases, audited & hardened cross-path OCR loading state |
| Stage 2 — Measurement harness | `5ef2a5b` | Implemented · Committed · Tested · Audited | 42 / 42 | 11,352 diff pairs measured on Electron 45.3.0: d64 min=0 (4,116 ≤3), d256 min=0, MAD48 min=0.02 vs same max=2.24; 9×8 blank guard had 3 false rejects + 2 false accepts |
| Stage 3 — OCR image cache hardening | `0307017` | Implemented · Committed · Tested · Audited | 49 / 49 | Perceptual matching disabled (exact SHA-256 only); post false matches 4,116 → 0; original-pixel blank guard 0 false rejects / 0 false accepts (20/20); v2 composite key (`sha256`+`engine`+`language`+`route`+`modelVersion`), atomic serialized write, BGRA/RGBA parity test |
| Stage 4 — OCR cache UI & clear | *(pending commit)* | Implemented · Tested · Audited | 50 / 50 | Added narrow `clearOcrCache` IPC (no paths/args), Electron-only "ล้างแคชภาพ OCR" row in Settings with confirm step & isolation, cleared modal cache badge on new job / reread start |
| Stage 5 — Browser/upload OCR cache audit | — | — | — | — |
| Stage 6 — Phase 3 traceability & docs | — | — | — | — |
| Stage 7 — Final report & QA handoff | — | — | — | — |

---

## Stage 1 — Close Phase 1 Gaps

### Changes
1. Added pure helper `resolveCacheWriteParams(params, response)` in `lib/translation-lookup.ts:33-52` (no storage/window imports; resolves `"auto"` → `response.sourceLanguage`; preserves explicit `"Japanese"`/`"English"`; returns shallow copy without mutating input). Wired at all 3 cache-write sites:
   - `app/translation/page.tsx:339` (`runTranslate`)
   - `app/translation/page.tsx:540` (`runDeepVocabularyExplanation`)
   - `app/ocr/page.tsx:839` (`runDirectTranslate`)
   - Verified `app/saved/page.tsx:211`: `entry.sourceLanguage` is always `SourceLanguage` (`"Japanese" | "English"`), never `"auto"`.
2. Removed dead `findLocalTranslation` and its unused `TranslationData` import from `lib/storage.ts`. Verified 0 callers in `app/` and `components/`.
3. Added dedicated unit test cases in `tests/duplicate-detection.test.mjs` (`resolveCacheWriteParams`, probe order `Japanese -> English -> auto`, resolved-language beats legacy `"auto"`, legacy `"auto"` last-resort fallback, kana pairs `きよう/きょう`, `つ/っ`, `ひよう/ひょう`, and `findLocalTranslation === undefined`). Test count increased `39 → 42`.

### Cross-Path OCR Race Review (`0da3a10` audit, `app/ocr/page.tsx`)

| Scenario | Mechanism (`app/ocr/page.tsx`) | Cancels wanted job? | Can leave `isOcrLoading` / `translating` stuck? | Verdict / Fix |
|---|---|---|---|---|
| **Electron capture (`Ctrl+Shift+E`)** | `applyJobSnapshot` (`L366-419`): on `"running"` & `"done"` increments `ocrRequestIdRef`, aborts `ocrAbortControllerRef`, clears `activeElectronJobIdRef`; on `"done"` calls `resetDirectTranslationState()`. | No — only cancels superseded browser upload OCR or old translation when user triggers a new capture. | Found edge case: unrelated Electron `"error"`/`onCaptureError` previously called `setIsOcrLoading(false)` unconditionally even if a browser upload OCR was active (`L392, L440`). | **Fixed** (`L393-398, L446-448`): only clear `isOcrLoading` on non-`done` Electron events if `wasActiveElectronJob \|\| !ocrAbortControllerRef.current`. |
| **Browser screen capture** | `handleRegionSelected` (`L479-568`) calls `beginOcrRequest()` (aborts prior browser OCR & cancels active Electron job if any) and `resetDirectTranslationState()` when text arrives. | No — only cancels superseded OCR when user explicitly confirms a new region. | No — `finally` clears `isOcrLoading` iff `ocrRequestIdRef.current === requestId` (`L560-566`). | **PASS** |
| **Image file upload OCR** | `handleExtractFromUploadedImage` (`L653-726`) uses `beginOcrRequest()`, `isCurrentOcrRequest()`, and `resetDirectTranslationState()` when text arrives; button disabled while `isOcrLoading` (`L1232`). | No — button disabled while OCR runs; global `Ctrl+Shift+E` supersedes upload only when user triggers it. | No — `finally` guards `ocrRequestIdRef.current === requestId`; aborted upload cannot clear Electron's `isOcrLoading`. | **PASS** |
| **Clear button** | `Clear` (`L1357-1369`) calls `resetDirectTranslationState()`, clears `text` & `lastElectronJobMeta`; does NOT touch `ocrAbortControllerRef` or `isOcrLoading`. | No — never cancels an active OCR job. | No — `resetDirectTranslationState()` aborts `directTranslateAbortControllerRef`, bumps `directTranslateRequestIdRef`, and sets `translating(false)`. | **PASS** |
| **New OCR during in-flight translate** | All 5 OCR arrival paths (`L409, L515, L563, L688, L719`) call `resetDirectTranslationState()` before `setText`. | No — old translation belonged to previous text; aborting prevents stale translation overwriting the card for new OCR text. | No — `resetDirectTranslationState()` sets `translating(false)` and bumps `directTranslateRequestIdRef`, so stale `runDirectTranslate` `finally` cannot clobber state. | **PASS** |
