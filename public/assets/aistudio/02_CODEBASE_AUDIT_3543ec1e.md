# Codebase Audit (verified by reading the source)

Paths are relative to `app/src/main/java/com/example/` unless noted. Line numbers are from the uploaded `Tmxmanager--main` zip.

## A. Why videos look oversaturated / too bright

| # | Finding | Where |
|---|---|---|
| A1 | Every frame goes through a GL shader that multiplies RGB by a gain and clamps: `clamp(c.rgb * uGain, 0.0, 1.0)`. | `engine/EglTranscodeSurface.kt` lines ~125 and ~138 |
| A2 | The gain defaults to **1.15**, presets set **1.05** (normal) or **1.30** (SUPERBRIGHT). So even "normal" output is brightened. | `model/TmxModels.kt:169`, `:196` |
| A3 | The gain is applied in HDR10 and Dolby Vision modes, exactly where it hurts most. It multiplies PQ-encoded (non-linear) values, which shifts brightness and saturation and clips highlights. | `engine/LocalTranscodeEngine.kt:367-368` (image→video) and `:526-528` (video→video) |
| A4 | The slider lets the user push gain from 0.8x to 1.8x. | `ui/TmxViewModel.kt:246`, `ui/screens/CustomScreen.kt:313-318` |
| A5 | The GL surface is **8-bit RGBA8888** with `mediump` shader precision and no color management. A 10-bit HDR source is flattened to 8-bit, then re-tagged as BT.2020/PQ by the encoder format. Tag and pixels no longer agree, which looks washed or over-saturated. | `engine/EglTranscodeSurface.kt:73-78`, `:119`, `:132` |
| A6 | The encoder is told BT.2020 + ST2084 but **no HDR static metadata** (mastering display / MaxCLL / MaxFALL) is written. `peakNits` and `maxFallNits` exist in config but no `KEY_HDR_STATIC_INFO` is set. | `engine/LocalTranscodeEngine.kt:888-921` |
| A7 | Presets default to **100 Mbps** (`bitrateMbps = 100.0`). That is far above what TikTok keeps and can trigger heavier server handling. | `model/TmxModels.kt:23`, `:79` |
| A8 | No encoder rate-control or latency settings (no `KEY_BITRATE_MODE`, `KEY_PRIORITY`, `KEY_MAX_B_FRAMES`, `KEY_OPERATING_RATE`). | `engine/LocalTranscodeEngine.kt:886-923` |

**Required fix direction:** remove gain from the default path; skip GL entirely when no pixel change is needed; where GL is unavoidable, use a 10-bit EGL surface (RGB10_A2 or FP16) with the matching colorspace extension (e.g. `EGL_EXT_gl_colorspace_bt2020_pq`) and `highp`; write `KEY_HDR_STATIC_INFO` copied from the source; add a "color identity" self-test that proves round-trip fidelity.

## B. Why the extension fails in Lemur and can't see the video

| # | Finding | Where |
|---|---|---|
| B1 | The manifest is Firefox-flavored MV3: `background.scripts` with `type: "module"` and `browser_specific_settings`. Chromium browsers expect `background.service_worker` (MV3) or a classic `scripts` array (MV2) and reject or ignore the rest. This is the most likely reason it won't load or run in Lemur. | `firefox-extension/manifest.json:26-30, 41-` |
| B2 | Content script runs only in the top frame (`all_frames` not set) and only at `document_idle`. TikTok Studio's uploader can live in iframes and mounts its `<input type=file>` late. | `manifest.json:38` |
| B3 | Detection only reacts to a `change` event on a file input and a `drop` event. It does not handle `showOpenFilePicker`, inputs created after load, inputs in shadow DOM, or inputs inside iframes. `findUploadFileInput()` is a one-shot query. | `content-tiktok.js:17, 255, 266` |
| B4 | The extension can only *inspect* a file you pick by hand. It has no way to receive a processed file from the app and put it into TikTok's uploader. | whole extension |
| B5 | Only `https://*.tiktok.com/*` host permission. No permission to reach the app's local server. | `manifest.json` |
| B6 | Chunked upload code (`executeChunkedUpload`) only works with an official Content Posting API `upload_url` pasted in by hand. | `bridge-engine.js:834`, `popup.js:428` |
| B7 | Android↔extension "communication" is a copy-pasted JSON file (`tmx-handoff-v2`). There is no live link. | `ui/TmxViewModel.kt:526`, `popup.js` |

## C. What the app is missing for the new design

| # | Finding |
|---|---|
| C1 | No server of any kind. Only permission is `INTERNET`; no `FOREGROUND_SERVICE`, `WAKE_LOCK`, `POST_NOTIFICATIONS`. Work stops when the app leaves the screen. |
| C2 | No job persistence. Processing runs inside a ViewModel coroutine, so process death loses everything. |
| C3 | No watchdog, no resumable pipeline stages. |
| C4 | No AI upscaler. `build.gradle.kts` has no NDK/CMake setup and no ncnn. |
| C5 | `UploadManagerEngine` uses `HttpURLConnection` and reads whole chunks into RAM (`ByteArray(chunk.length)`), which is risky with 64 MB chunks on low-memory phones. |
| C6 | Remux path exists (`remuxStreamCopy`, `LocalTranscodeEngine.kt:664`) and is correct to keep; make it the first choice whenever the target already matches. |

## D. Good things to keep
- Honest UX philosophy in the README ("no false server-bypass claims"). Keep it.
- SHA-256 streaming integrity, ISOBMFF/EBML inspector, error ledger (`TMX-001..012`), Diagnostics, Image Lab, Terminal.
- Chunk planning that respects TikTok's documented limits (5–64 MB chunks, final chunk up to 128 MB, max 1000 chunks, sequential upload).
- CI that already builds the APK and packages the extension.
