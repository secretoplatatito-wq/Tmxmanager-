# Desktop Compatibility Report — TMX TikTok HQ Bridge

## Chromium Desktop (Chrome, Edge, Brave — `dist/chrome/`)
- **Manifest Version:** Manifest V3 (`background.service_worker: "background.js"`, `"type": "module"`).
- **Loading:** Extract `tmx-tiktok-hq-bridge-chrome.zip` (or load `dist/chrome/`) at `chrome://extensions` with Developer Mode enabled, or load `tmx-tiktok-hq-bridge-lemur.crx` for local CRX3 validation.
- **Features Verified:**
  - Exact-route `/tiktokstudio/upload` Shadow DOM HUD + R1 `DataTransfer` file attachment.
  - `File.slice()` bounded-memory binary inspection & streaming SHA-256.
  - Optional TikTok Content Posting API sequential chunked `PUT` (`5–64 MB`, up to `1000` chunks, `206`/`308`/`416` resync).
  - Full standalone diagnostics page (`diagnostics.html`) and redacted JSON export.

## Firefox Desktop 140+ (`dist/firefox/`)
- **Manifest Version:** Manifest V3 using `background.scripts` (`"type": "module"`) + `browser_specific_settings.gecko` with `data_collection_permissions.required: ["none"]`.
- **Loading:** Open `about:debugging#/runtime/this-firefox` and select `dist/firefox/manifest.json` (or `firefox-extension/manifest.json`).
