# TMXManager Beta & TMX TikTok HQ Bridge

Local Android HDR10 / Dolby Vision media processing engine (`MediaCodec` + `EGL14`/GLES), device hardware/thermal profiler, Kotlin/FFprobe console, and companion Firefox WebExtension (`TMX TikTok HQ Bridge`).

## GitHub Actions & Direct APK Releases

Every push to `main`/`master`, tag push, GitHub Release creation, or manual `workflow_dispatch` run builds and publishes:
- `TMXManager-Beta-debug.apk` (installable Android APK)
- `tmx-tiktok-hq-bridge.xpi` and `tmx-tiktok-hq-bridge.zip` (Firefox extension)
- `TMXManager-Beta-release.apk` and `.aab` (when optional signing secrets are configured)

**Where to download the `.apk` on GitHub:**
- Open **Releases** in your repository: pushing to `main` automatically updates the `latest-beta` pre-release with `TMXManager-Beta-debug.apk` attached directly as an `.apk` file, and creating any tag or GitHub Release attaches the `.apk` directly to that release.
- Note that GitHub's **Actions -> Artifacts** section always wraps workflow files inside a `.zip` archive (`tmxmanager-beta-outputs.zip`), whereas **Releases** gives you the direct `.apk` file.

### Optional Signed Release Builds on GitHub
Add these repository secrets under **Settings -> Secrets and variables -> Actions** to also produce signed Release APKs and App Bundles (`.aab`):
- `UPLOAD_KEYSTORE_BASE64`: Base64-encoded `.jks` keystore (`base64 -w0 my-upload-key.jks`)
- `STORE_PASSWORD`: Keystore password
- `KEY_PASSWORD`: Key password for alias `upload`

## Local Build Commands
- **Firefox Extension Tests**: `node --test firefox-extension/tests/extension.test.mjs`
- **Android Unit & Robolectric Tests**: `gradle :app:testDebugUnitTest`
- **Android Debug APK**: `gradle :app:assembleDebug`
