# Kotoba — Phase 2 OCR Duplicate Detection Measurements

- **Generated:** 2026-12-04T04:51:23.189Z
- **Runtime:** Electron 45.3.0 (real `nativeImage.resize(...).toBitmap()` BGRA path)
- **Code under test:** `electron/dist/image-hash.js` (`computeDHashFromPixels`, `hammingDistanceHex64`, `areDimensionsCompatible`)
- **Corpus:** 44 distinct Japanese sentences (6–30 chars, incl. small/full kana & 1-char diff pairs) × 12 groups (800×120, Yu Gothic / MS Gothic / Meiryo, 24px / 32px, light / dark) = **528 images**, **11352 different-sentence pairs**
- **Same-sentence perturbations:** **144 cases** (16 base images × 9 perturbations: shift 1/2/3px, 2×2px, crop ±2px, rescale 98%/102%, JPEG q80)
- **Blank guard corpus:** **20 cases** (12 must-ACCEPT, 8 must-REJECT)

## 1. Different-Sentence Pair Distances (Same Geometry, Font, Colors)

| Metric | Min (all 11,352 diff pairs) | Count ≤ 3 | Count ≤ 6 | Count ≤ 10 |
|---|---:|---:|---:|---:|
| Current 64-bit dHash (9×8) | **0** | **4116** | **7834** | **10399** |
| Candidate 256-bit dHash (17×16) | **0** | 201 | 650 | 2201 |
| Candidate 48×16 Grayscale MAD | **0.022** | 7239 | 11017 | 11352 |
| Candidate 64×16 Grayscale MAD | **0.044** | 6574 | 10751 | 11352 |
| Candidate 48×16 Max 8×8-Block MAD | **0.234** | 238 | 2691 | 8360 |

### 64-bit dHash Histogram (Different-Sentence Pairs, buckets 0..20 and >20)

`0: 668 | 1: 832 | 2: 1289 | 3: 1327 | 4: 1445 | 5: 1219 | 6: 1054 | 7: 928 | 8: 727 | 9: 529 | 10: 381 | 11: 325 | 12: 243 | 13: 141 | 14: 96 | 15: 45 | 16: 46 | 17: 33 | 18: 12 | 19: 7 | 20: 3 | >20: 2`

### 10 Closest Different-Sentence Pairs (by 64-bit dHash)

| # | Group | Sentence A | Sentence B | d64 | d256 | MAD 48×16 | MaxBlock 48×16 |
|---:|---|---|---|---:|---:|---:|---:|
| 1 | `800x120_YuGothic_24_light` | 駅の前で待っています。 | 家の前で待っています。 | 0 | 0 | 0.02 | 0.25 |
| 2 | `800x120_MSGothic_24_dark` | きょうは行く | きようは行く | 0 | 0 | 0.07 | 0.44 |
| 3 | `800x120_Meiryo_24_light` | まってください | まつてください | 0 | 0 | 0.07 | 0.77 |
| 4 | `800x120_YuGothic_24_dark` | その本を読んでください。 | この本を読んでください。 | 0 | 0 | 0.07 | 0.75 |
| 5 | `800x120_MSGothic_24_dark` | ひょうを見る | ひようを見る | 0 | 0 | 0.07 | 0.45 |
| 6 | `800x120_Meiryo_24_dark` | 新しい靴を買いました。 | 新しい服を買いました。 | 0 | 0 | 0.08 | 0.63 |
| 7 | `800x120_Meiryo_24_light` | 新しい靴を買いました。 | 新しい服を買いました。 | 0 | 0 | 0.08 | 0.63 |
| 8 | `800x120_MSGothic_24_light` | 駅の前で待っています。 | 家の前で待っています。 | 0 | 0 | 0.09 | 0.77 |
| 9 | `800x120_MSGothic_24_dark` | 駅の前で待っています。 | 家の前で待っています。 | 0 | 0 | 0.09 | 0.75 |
| 10 | `800x120_Meiryo_24_dark` | その本を読んでください。 | この本を読んでください。 | 0 | 0 | 0.09 | 0.92 |

### 10 Closest Different-Sentence Pairs (by 256-bit dHash)

| # | Group | Sentence A | Sentence B | d256 | d64 | MAD 48×16 | MaxBlock 48×16 |
|---:|---|---|---|---:|---:|---:|---:|
| 1 | `800x120_YuGothic_24_dark` | 駅の前で待っています。 | 家の前で待っています。 | 0 | 2 | 0.02 | 0.23 |
| 2 | `800x120_YuGothic_24_light` | 駅の前で待っています。 | 家の前で待っています。 | 0 | 0 | 0.02 | 0.25 |
| 3 | `800x120_Meiryo_24_dark` | 駅の前で待っています。 | 家の前で待っています。 | 0 | 1 | 0.07 | 0.59 |
| 4 | `800x120_MSGothic_24_dark` | きょうは行く | きようは行く | 0 | 0 | 0.07 | 0.44 |
| 5 | `800x120_Meiryo_24_light` | まってください | まつてください | 0 | 0 | 0.07 | 0.77 |
| 6 | `800x120_YuGothic_24_dark` | その本を読んでください。 | この本を読んでください。 | 0 | 0 | 0.07 | 0.75 |
| 7 | `800x120_MSGothic_24_dark` | ひょうを見る | ひようを見る | 0 | 0 | 0.07 | 0.45 |
| 8 | `800x120_Meiryo_24_dark` | 新しい靴を買いました。 | 新しい服を買いました。 | 0 | 0 | 0.08 | 0.63 |
| 9 | `800x120_Meiryo_24_light` | 新しい靴を買いました。 | 新しい服を買いました。 | 0 | 0 | 0.08 | 0.63 |
| 10 | `800x120_MSGothic_24_light` | 駅の前で待っています。 | 家の前で待っています。 | 0 | 0 | 0.09 | 0.77 |

### 10 Closest Different-Sentence Pairs (by 48×16 MAD)

| # | Group | Sentence A | Sentence B | MAD 48×16 | MaxBlock 48×16 | d64 | d256 |
|---:|---|---|---|---:|---:|---:|---:|
| 1 | `800x120_YuGothic_24_dark` | 駅の前で待っています。 | 家の前で待っています。 | 0.02 | 0.23 | 2 | 0 |
| 2 | `800x120_YuGothic_24_light` | 駅の前で待っています。 | 家の前で待っています。 | 0.02 | 0.25 | 0 | 0 |
| 3 | `800x120_Meiryo_24_dark` | きょうは行く | きようは行く | 0.05 | 0.34 | 0 | 1 |
| 4 | `800x120_Meiryo_24_dark` | ひょうを見る | ひようを見る | 0.05 | 0.36 | 0 | 1 |
| 5 | `800x120_YuGothic_24_dark` | きょうは行く | きようは行く | 0.05 | 0.48 | 0 | 1 |
| 6 | `800x120_YuGothic_24_dark` | ひょうを見る | ひようを見る | 0.05 | 0.48 | 0 | 1 |
| 7 | `800x120_YuGothic_24_light` | きょうは行く | きようは行く | 0.05 | 0.48 | 0 | 2 |
| 8 | `800x120_YuGothic_24_light` | ひょうを見る | ひようを見る | 0.05 | 0.48 | 0 | 2 |
| 9 | `800x120_Meiryo_24_light` | ひょうを見る | ひようを見る | 0.05 | 0.38 | 0 | 3 |
| 10 | `800x120_Meiryo_24_light` | きょうは行く | きようは行く | 0.05 | 0.38 | 0 | 2 |

## 2. Same-Sentence Perturbations (144 Cases)

| Perturbation | Count | d64 (min / p50 / max) | d256 (min / p50 / max) | MAD 48×16 (min / p50 / max) | MaxBlock 48×16 (max) | DimCompat |
|---|---:|---|---|---|---|---|
| `shift_1px` | 16 | 0 / 0 / 1 | 0 / 1 / 3 | 0.05 / 0.17 / 0.36 | 0.84 | 16/16 |
| `shift_2px` | 16 | 0 / 0 / 1 | 0 / 1 / 3 | 0.09 / 0.34 / 0.75 | 1.75 | 16/16 |
| `shift_3px` | 16 | 0 / 0 / 3 | 0 / 1 / 4 | 0.13 / 0.52 / 1.14 | 2.67 | 16/16 |
| `shift_2x2` | 16 | 0 / 1 / 3 | 0 / 4 / 6 | 0.24 / 0.80 / 2.24 | 4.06 | 16/16 |
| `crop_in_2px` | 16 | 0 / 0 / 1 | 0 / 1 / 4 | 0.09 / 0.26 / 0.56 | 1.66 | 16/16 |
| `crop_out_2px` | 16 | 0 / 0 / 1 | 0 / 1 / 2 | 0.08 / 0.28 / 0.52 | 1.63 | 16/16 |
| `rescale_98pct` | 16 | 8 / 9 / 10 | 16 / 18 / 19 | 0.23 / 0.39 / 0.46 | 0.91 | 16/16 |
| `rescale_102pct` | 16 | 8 / 9 / 10 | 16 / 18 / 20 | 0.23 / 0.39 / 0.46 | 0.91 | 16/16 |
| `jpeg_q80` | 16 | 0 / 1 / 3 | 0 / 3 / 10 | 0.04 / 0.14 / 0.25 | 0.86 | 16/16 |
| **ALL** | **144** | **0 / 0 / 10** | **0 / 2 / 20** | **0.04 / 0.34 / 2.24** | **4.06** | 144/144 |

## 3. Candidate Scheme Separation Summary (Decision Table Inputs)

| Scheme | Max Same-Sentence Distance | Min Different-Sentence Distance | Separation Gap | Satisfies Stage 3 Decision Rule? |
|---|---:|---:|---:|---|
| Current 64-bit dHash (9×8) | 10 bits | 0 bits (4116 pairs ≤ 3) | -10 bits | NO (overlap) |
| Candidate 256-bit dHash (17×16) | 20 bits | 0 bits | -20 bits | NO (overlap) |
| Candidate 64-bit (≤10) + 48×16 MAD | 2.24 | 0.02 (global min 0.02) | -2.21 (global -2.21) | NO (overlap) |

## 4. Blank Guard Measurements (Current 9×8 Grid vs. Original Full-Resolution Pixels)

Note: Current `luminanceVariance` is computed on the **9×8 downscaled grid** (`electron/image-hash.ts:18-73`). Candidate metrics (`devFrac*`, `edgeFrac*`, `maxGrad`) are computed on **original full-resolution interior pixels** (excluding 2 px outer frame).

| Case ID | Expected | 9×8 Var (`<4.0`=blank) | Current Verdict | Orig `devFrac16` | Orig `edgeFrac16` | Orig `edgeCount16` | Orig `maxGrad` |
|---|---|---:|---|---:|---:|---:|---:|
| `accept_thin_12px` | ACCEPT | 11.925 | ACCEPT (OK) | 1.020% | 1.535% | 787 | 175 |
| `accept_thin_14px` | ACCEPT | 31.222 | ACCEPT (OK) | 1.537% | 2.454% | 1258 | 229 |
| `accept_lightgray_b0` | ACCEPT | 5.528 | ACCEPT (OK) | 1.656% | 2.540% | 1302 | 79 |
| `accept_lightgray_c8` | ACCEPT | 2.179 | REJECT (**FAIL**) | 0.648% | 1.135% | 582 | 55 |
| `accept_single_char_wide` | ACCEPT | 4.830 | ACCEPT (OK) | 0.190% | 0.274% | 253 | 235 |
| `accept_single_kanji` | ACCEPT | 28.749 | ACCEPT (OK) | 0.536% | 0.764% | 351 | 235 |
| `accept_subtitle_strip` | ACCEPT | 147.906 | ACCEPT (OK) | 3.381% | 5.202% | 2051 | 225 |
| `accept_dark_thin_14px` | ACCEPT | 26.289 | ACCEPT (OK) | 2.269% | 3.455% | 1771 | 182 |
| `accept_aa_small_12px` | ACCEPT | 48.430 | ACCEPT (OK) | 1.237% | 2.035% | 1043 | 210 |
| `accept_short_corner` | ACCEPT | 2.111 | REJECT (**FAIL**) | 0.143% | 0.246% | 170 | 225 |
| `accept_dark_low_contrast` | ACCEPT | 0.607 | REJECT (**FAIL**) | 0.484% | 0.897% | 460 | 67 |
| `accept_tiny_kana_punct` | ACCEPT | 8.222 | ACCEPT (OK) | 0.441% | 0.745% | 382 | 223 |
| `reject_pure_white` | REJECT | 0.000 | REJECT (OK) | 0.000% | 0.000% | 0 | 0 |
| `reject_pure_black` | REJECT | 0.000 | REJECT (OK) | 0.000% | 0.000% | 0 | 0 |
| `reject_solid_gray` | REJECT | 0.000 | REJECT (OK) | 0.000% | 0.000% | 0 | 0 |
| `reject_solid_blue` | REJECT | 0.000 | REJECT (OK) | 0.000% | 0.000% | 0 | 0 |
| `reject_soft_grad_light` | REJECT | 29.287 | ACCEPT (**FAIL**) | 0.000% | 0.000% | 0 | 1 |
| `reject_soft_grad_dark` | REJECT | 47.027 | ACCEPT (**FAIL**) | 0.000% | 0.000% | 0 | 1 |
| `reject_flat_jpeg_q70` | REJECT | 0.000 | REJECT (OK) | 0.000% | 0.000% | 0 | 0 |
| `reject_border_1px` | REJECT | 1.860 | REJECT (OK) | 0.000% | 0.000% | 0 | 0 |

- **Current 9×8 blank guard failures:** 3 false REJECTs (must-ACCEPT rejected!), 2 false ACCEPTs (must-REJECT accepted).

---

## 5. Post-Hardening Re-Measurement (Stage 3 Verification)

- **Measured At:** 2026-12-04T04:59:48.808Z
- **Perceptual Matching Enabled:** `false`
- **Different-sentence false matches (11,352 pairs across 12 groups):** **0** (target: 0)
- **Same-sentence perturbation hits:** 0/144 (exact: 0, perceptual: 0)

### Post-Hardening Blank Guard Results (Original-Pixel Detector)

| Case ID | Expected | Post Verdict | Match? | Interior `edgeCount` | Interior `devFrac` | `maxGrad` |
|---|---|---|---|---:|---:|---:|
| `accept_thin_12px` | ACCEPT | ACCEPT | PASS | 809 | 1.020% | 175 |
| `accept_thin_14px` | ACCEPT | ACCEPT | PASS | 1264 | 1.537% | 229 |
| `accept_lightgray_b0` | ACCEPT | ACCEPT | PASS | 1412 | 1.771% | 79 |
| `accept_lightgray_c8` | ACCEPT | ACCEPT | PASS | 638 | 0.697% | 55 |
| `accept_single_char_wide` | ACCEPT | ACCEPT | PASS | 253 | 0.190% | 235 |
| `accept_single_kanji` | ACCEPT | ACCEPT | PASS | 354 | 0.536% | 235 |
| `accept_subtitle_strip` | ACCEPT | ACCEPT | PASS | 2051 | 3.381% | 225 |
| `accept_dark_thin_14px` | ACCEPT | ACCEPT | PASS | 1772 | 2.269% | 182 |
| `accept_aa_small_12px` | ACCEPT | ACCEPT | PASS | 1043 | 1.237% | 210 |
| `accept_short_corner` | ACCEPT | ACCEPT | PASS | 170 | 0.143% | 225 |
| `accept_dark_low_contrast` | ACCEPT | ACCEPT | PASS | 490 | 0.527% | 67 |
| `accept_tiny_kana_punct` | ACCEPT | ACCEPT | PASS | 382 | 0.441% | 223 |
| `reject_pure_white` | REJECT | REJECT | PASS | 0 | 0.000% | 0 |
| `reject_pure_black` | REJECT | REJECT | PASS | 0 | 0.000% | 0 |
| `reject_solid_gray` | REJECT | REJECT | PASS | 0 | 0.000% | 0 |
| `reject_solid_blue` | REJECT | REJECT | PASS | 0 | 0.000% | 0 |
| `reject_soft_grad_light` | REJECT | REJECT | PASS | 0 | 0.000% | 1 |
| `reject_soft_grad_dark` | REJECT | REJECT | PASS | 0 | 4.027% | 1 |
| `reject_flat_jpeg_q70` | REJECT | REJECT | PASS | 0 | 0.000% | 0 |
| `reject_border_1px` | REJECT | REJECT | PASS | 0 | 0.000% | 0 |

- **Post-hardening blank guard errors:** **0** false REJECTs, **0** false ACCEPTs.
