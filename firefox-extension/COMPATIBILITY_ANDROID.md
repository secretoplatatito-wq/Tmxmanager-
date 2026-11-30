# Android Browser Compatibility & Lemur Verification Plan — TMX TikTok HQ Bridge

## 1. Lemur Browser (Primary Android Target)

- **Distribution Package:** `dist/lemur-chromium/` (unpacked), `tmx-tiktok-hq-bridge-lemur.zip`, or `tmx-tiktok-hq-bridge-lemur.crx` (self-signed local CRX3).
- **Manifest Architecture:** Standard Chromium Manifest V3 with `background.service_worker: "background.js"` (`"type": "module"`), `"storage"`, `"activeTab"`, zero `browser_specific_settings`.
- **Installing in Lemur Browser (Android):**
  1. Open Lemur Browser -> Extensions -> Enable **Developer mode**.
  2. Choose **+ (from .zip / .crx / folder)** and select `tmx-tiktok-hq-bridge-lemur.zip` or `tmx-tiktok-hq-bridge-lemur.crx` exported from TMXManager Android.
  3. Navigate to `https://www.tiktok.com/tiktokstudio/upload` (enable **Desktop site** in Lemur if TikTok redirects to mobile web).
- **Known Android Chromium Constraints:**
  - `navigator.userAgent` on Lemur often masks itself as stock Mobile Chrome; TMX Diagnostics explicitly labels masked Android Chromium builds honestly rather than guessing brand names.
  - `chrome.offscreen` and `SharedArrayBuffer` (cross-origin isolation) are typically unavailable inside Android extension popups; hashing, inspection, and optional FFmpeg checks therefore avoid offscreen workers and use 4 MB `File.slice()` streaming.
  - Background service workers are suspended by Android Chromium aggressively when popups close; TMX stores all job checkpoints and errors in `chrome.storage.local` and flags interrupted jobs with `SERVICE_WORKER_INTERRUPTED` for Resume.

## 2. Firefox for Android 142+ (Secondary Target)

- **Distribution Package:** `tmx-tiktok-hq-bridge.xpi` / `dist/firefox/`.
- Requires **Firefox Nightly**, **Fennec**, or Mozilla AMO signing (Play Store Firefox Release blocks unsigned `.xpi` sideloading).

## 3. Lemur Android Real-Device Verification Matrix

Physical on-device Lemur Browser testing cannot be executed in headless build containers and is marked **`UNVERIFIED` until manually tested on device**:

| # | Check | Status |
| --- | --- | --- |
| 1 | Lemur installs `.zip` / self-signed `.crx` without manifest error | `UNVERIFIED` (Automated Node test verifies MV3 schema & CRX3 header) |
| 2 | `background.service_worker` starts & persists `TMX_GET_SESSION` | `UNVERIFIED` |
| 3 | Popup responsive at Android screen width (no clipped buttons) | `UNVERIFIED` |
| 4 | Diagnostics detects Android Chromium / masked UA honestly | `UNVERIFIED` |
| 5 | `/tiktokstudio/upload` activates Liquid Glass theme + HUD | `UNVERIFIED` |
| 6 | TikTok homepage (`tiktok.com/`) leaves native UI untouched | `UNVERIFIED` |
| 7 | SPA navigation in/out of `/tiktokstudio/upload` toggles HUD | `UNVERIFIED` |
| 8 | Recursive scan finds `<input type="file">` (DOM / Shadow / Iframe) | `UNVERIFIED` |
| 9 | R1 `DataTransfer` attaches real MP4/MOV to TikTok uploader | `UNVERIFIED` |
| 10 | Full Inspector shows Codec, FPS, Rotation, Color, Audio, SHA-256 | `UNVERIFIED` |
| 11 | Mode 1 Original Preservation matches source SHA-256 | `UNVERIFIED` |
| 12 | Mode 3 HDR10 rejects SDR input cleanly without fake tagging | `UNVERIFIED` |
| 13 | Unbundled FFmpeg / oversized file falls back cleanly to Mode 1 | `UNVERIFIED` |
| 14 | 1 GB+ `File.slice()` streaming hash completes without OOM | `UNVERIFIED` |
| 15 | 4 GB+ file shows TikTok API cap vs 20 GB local streaming banner | `UNVERIFIED` |
| 16 | Chunk upload ledger + Pause/Resume recovers from SW sleep | `UNVERIFIED` |
| 17 | Redacted diagnostic export omits tokens & upload URL queries | `UNVERIFIED` |
| 18 | Clear Local Data wipes sessions, jobs, and errors cleanly | `UNVERIFIED` |
| 19 | Permissions stay strictly scoped (`storage`, `activeTab`, TikTok) | `VERIFIED` (Static manifest assertion) |
