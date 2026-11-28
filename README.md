# TMXManager Beta & TMX TikTok HQ Bridge

Local Android HDR10 / Dolby Vision media processing engine (`MediaCodec` + `EGL14`/GLES), device hardware/thermal profiler, Kotlin/FFprobe console, and companion Firefox WebExtension (`TMX TikTok HQ Bridge`).

## GitHub Actions Builds

Pushing to `main`/`master`, opening a pull request, or manually triggering the workflow in **Actions -> Build TMXManager Beta & Firefox Extension** runs:
1. Firefox extension tests (`node --test firefox-extension/tests/extension.test.mjs`) and bundles `.xpi` / `.zip` into `app/src/main/assets/`.
2. Android JVM & Robolectric UI tests (`gradle :app:testDebugUnitTest`).
3. Android Debug APK build (`gradle :app:assembleDebug`) uploaded as a downloadable workflow artifact (`tmxmanager-beta-debug-apk`) alongside `tmx-tiktok-hq-bridge-firefox-extension`.

### Optional Signed Release Builds on GitHub
Add these repository secrets under **Settings -> Secrets and variables -> Actions** to also produce signed Release APKs and App Bundles (`.aab`):
- `UPLOAD_KEYSTORE_BASE64`: Base64-encoded `.jks` keystore (`base64 -w0 my-upload-key.jks`)
- `STORE_PASSWORD`: Keystore password
- `KEY_PASSWORD`: Key password for alias `upload`

Tagging a commit with `v*` (for example `v1.0.0-beta`) automatically creates a GitHub Release with the built APK, AAB, `.xpi`, and `.zip` attached.

## Local Build Commands
- **Firefox Extension Tests**: `node --test firefox-extension/tests/extension.test.mjs`
- **Android Unit & Robolectric Tests**: `gradle :app:testDebugUnitTest`
- **Android Debug APK**: `gradle :app:assembleDebug`
