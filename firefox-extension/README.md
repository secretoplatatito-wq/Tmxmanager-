# TMX TikTok HQ Bridge — Firefox Extension

Companion WebExtension for **TMXManager Beta** designed to preserve original video bytes during local preparation, inspect ISOBMFF/EBML headers (resolution, FPS, HDR10/Dolby Vision atoms), verify SHA-256 byte-for-byte integrity, and manage sequential chunked uploads cleanly.

## Important Transparency Note
- This bridge prevents unnecessary **browser-side** recompression, silent downscaling, and HDR-to-SDR stripping before upload.
- TikTok performs server-side transcoding after receiving uploads; no client extension can disable server-side re-encoding on TikTok's backend.

## Desktop Firefox Installation
1. Export `tmx-tiktok-hq-bridge.zip` or `tmx-tiktok-hq-bridge.xpi` from **TMXManager Beta -> SERVICES**.
2. Extract the archive (or use the `.xpi` directly in Firefox Developer Edition / `xpinstall.signatures.required = false`).
3. Open `about:debugging#/runtime/this-firefox`.
4. Click **Load Temporary Add-on...** and select `manifest.json`.
5. Navigate to `https://www.tiktok.com/tiktokstudio/upload` or `https://www.tiktok.com/upload` and click the **TMX TikTok HQ Bridge** toolbar icon.

## Firefox for Android Installation
1. Export `tmx-tiktok-hq-bridge.xpi` from **TMXManager Beta -> SERVICES**.
2. In **Firefox Nightly** or **Fennec F-Droid**, open **Settings -> About Firefox Nightly** and tap the logo 5 times to enable Developer options, or enable **Install add-on from file** in Settings.
3. Select the exported `.xpi` file (for unsigned local testing, Firefox Nightly/Beta/Fennec or an AMO-signed release is required; standard Google Play Firefox Release blocks unsigned `.xpi` sideloading).
4. Open TikTok Studio in Desktop Mode in Firefox and tap the extension menu to open **TMX TikTok HQ Bridge**.
