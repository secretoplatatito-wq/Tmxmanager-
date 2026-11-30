# Build & Packaging Guide — TMX TikTok HQ Bridge

From a single source directory (`extension/src/`), `node extension/build.mjs` builds all target distributions reproducibly with zero external npm dependencies:

## Build Command

```bash
node extension/build.mjs
```

## Generated Outputs (`dist/`)

| Output | Target | Background Architecture | Signing / Notes |
| --- | --- | --- | --- |
| `dist/lemur-chromium/` + `dist/tmx-tiktok-hq-bridge-lemur.zip` | **Lemur Browser (Android)** | Chromium MV3 `background.service_worker` (`type: "module"`) | Ready for unpacked folder loading or ZIP import in Lemur Developer Mode. |
| `dist/tmx-tiktok-hq-bridge-lemur.crx` | **Lemur Browser (Android)** | Same Chromium MV3 payload | **Self-signed local CRX3 archive** (for local sideloading testing; NOT Chrome Web Store signed). |
| `dist/chrome/` + `dist/tmx-tiktok-hq-bridge-chrome.zip` | Chrome / Edge / Brave Desktop | Chromium MV3 `background.service_worker` (`type: "module"`) | Contains zero Gecko/Firefox keys (`browser_specific_settings` excluded). |
| `dist/firefox/` + `dist/tmx-tiktok-hq-bridge.xpi` | Firefox Desktop 140+ & Android 142+ | Firefox MV3 `background.scripts` + `gecko.data_collection_permissions: ["none"]` | Also synced into `firefox-extension/` and `app/src/main/assets/`. |
| `dist/source/` | Source Archive | Shared `extension/src/` + build script + tests | Clean auditable source snapshot. |

## Optional Local FFmpeg WebAssembly Core (Offline Only)

Lightweight release builds omit `ffmpeg-core.wasm` (~30 MB) to keep extension downloads clean and stay below Android browser WASM heap bottlenecks for large files.
If you wish to bundle local FFmpeg WASM into `dist/` for small (<256 MB) Mode 2/3/4 local transcodes:
1. Obtain verified `@ffmpeg/core` artifacts (`ffmpeg-core.js`, `ffmpeg-core.wasm`) locally during build time.
2. Place them under `extension/src/vendor/ffmpeg/`.
3. Re-run `node extension/build.mjs`. Note: Multi-threaded WASM requires `SharedArrayBuffer` / cross-origin isolation, which most mobile browser extension popups do not grant; single-thread WASM or **Mode 1 Original Preservation** remains recommended on Android.

## Verification

Run unit, manifest, CRX3 header, media parser, FFmpeg guardrail, and DOM sandbox tests:

```bash
node --test extension/tests/extension.test.mjs
node --test firefox-extension/tests/extension.test.mjs
```
