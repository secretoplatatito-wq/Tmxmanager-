# Desktop Firefox Compatibility Report — TMX TikTok HQ Bridge

- **Target Runtime**: Desktop Firefox 121.0+ (`gecko.strict_min_version: "121.0"`) on Linux, macOS, and Windows.
- **Manifest Version**: Manifest V3 (`manifest_version: 3`) with ESM `background.js` (`"type": "module"`).
- **API Verification**:
  - `browser.action` popup (`372px–520px` responsive layout): Supported natively.
  - `browser.storage.local`: Persists user preservation toggles and theme preferences across restarts.
  - `content_scripts` on `https://*.tiktok.com/*`: Scoped strictly to TikTok domains; no `<all_urls>`, no `cookies`, no `webRequestBlocking`.
  - `fetch()` sequential chunked `PUT` with `Content-Length` & `Content-Range`: Supported for official TikTok Content Posting API HTTPS upload URLs.
- **Loading Options**:
  - Temporary loading via `about:debugging#/runtime/this-firefox` -> `manifest.json`.
  - Permanent `.xpi` installation in Developer Edition / Nightly or after AMO signing.
