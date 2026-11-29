# MASTER PROMPT — TMXManager 3.0 "Pure Quality"

You are a senior Android engineer (Kotlin, Jetpack Compose, MediaCodec, OpenGL ES/Vulkan, NDK) and WebExtension engineer. You are upgrading an app I already built in AI Studio: **TMXManager Beta** (`com.aistudio.tmxmanager.xqrkpm`) and its browser extension **TMX TikTok HQ Bridge**. The source is already in this project. Before writing code, read every file in this prompt pack, especially `02_CODEBASE_AUDIT.md`.

## What I want, in priority order
1. **Pure color. No oversaturation, no brightness change.** Today videos come out too saturated/bright. Output must match the source's color and brightness exactly. HDR10 sources stay HDR10 (BT.2020 + PQ, 10-bit, correct static metadata). Frame rate, resolution and detail are kept unless I ask otherwise.
2. **A working extension that runs in Lemur Browser (Chromium on Android) as well as Firefox.** It must reliably detect TikTok's upload page and the video file, and talk to the app.
3. **The app is the "maker", the extension is the "sender".** The app runs a local server in the background (foreground service), does all heavy processing, and saves progress so every job can pause, survive crashes, and resume. A watchdog restarts anything that stalls. The extension pulls finished chunks from the app and delivers them to TikTok.
4. **On-device AI upscaling** using the RealSR-NCNN-Android family (https://github.com/tumuyan/RealSR-NCNN-Android) so the phone's own GPU/CPU makes the video sharper, 2x, restoring fine detail, without altering color, brightness, or frame rate.
5. **Best-possible TikTok delivery:** output matched to TikTok's supported spec, delivered by the safest high-quality route, with measurement so we know what really happened.
6. More features and fixes from `08_ROADMAP.md`.

## Hard rules (never break these)
**Quality**
- Default brightness/gain is exactly 1.0. Remove the "GL Highlight Gain / superbright" feature from the default path (keep nothing that alters pixel values unless I explicitly turn on a clearly-labelled creative option, default OFF).
- If no pixel change is required, do not touch pixels: remux, or MediaCodec surface-to-surface with no color shader.
- Never convert HDR→SDR silently. If the device cannot keep HDR, stop and tell me why before processing.
- Every output is verified: measured fps, resolution, color tags, HDR metadata, bitrate, and SHA-256. Use `07_ACCEPTANCE_TESTS.md`.

**Honesty**
- No UI text, README line or log may claim TikTok's server compression is "bypassed" or "disabled". Describe what is actually done: "delivers a spec-matched file via X", and show measured results.
- Anything not verified on a real device is labelled `UNVERIFIED` in the UI/docs.
- Do NOT implement: forged file size/bitrate/duration fields in requests; calls to undocumented TikTok upload hosts or signed-request reverse engineering; credential or cookie harvesting. See `06_TIKTOK_DELIVERY_SPEC.md` for what to build instead.

**Security (the local server)**
- Bind to `127.0.0.1` only. Never `0.0.0.0`.
- Pairing via a random token shown in the app and entered once in the extension; every request needs it. Validate `Origin`/`Host`; reject unknown origins.
- No file path ever comes from the client; jobs are referenced by ID. Reject path traversal. Serve only files the app itself produced.

**Project**
- Do not remove or change the `signingConfigs` or their assignments in `app/build.gradle.kts` (AI Studio needs them).
- Keep minSdk 24 working (use API checks and graceful fallback for newer features).
- Keep unit tests green and add tests for new logic.
- AI Studio may not be able to compile NDK/CMake code. If so, do the native build in the existing GitHub Actions workflow (`.github/workflows/build.yml`), commit the resulting `.so` files or fetch them in CI, and say clearly which parts compile where.

## How to work
- Work in the phases in `prompts/`. At the start of each phase, restate the plan in a few lines, then implement it fully. At the end, give: files changed, exactly how I test it on my phone, and known gaps.
- If something is blocked, make the best reasonable decision, record it in `DECISIONS.md` with the reason, and continue. Ask me at most one question, only if it truly blocks everything.
- Prefer small, correct, tested changes over giant rewrites. Do not delete working features (Image Lab, Terminal, Diagnostics, Media Lab) without telling me.
- No placeholder or fake implementations. If a piece can't be finished, say so and leave a clearly marked, working fallback.

## Deliverables
- Updated Android app (with working local server, foreground service, job store, watchdog, upscaler module).
- Two extension builds from one codebase: `extension/chromium` (Lemur/Chrome/Edge/Kiwi/Brave) and `extension/firefox`, plus a diagnostics page.
- Updated CI that tests and packages both extensions and builds the APK.
- `README.md`, `CHANGELOG.md`, `DECISIONS.md`, and a `TESTING_ON_DEVICE.md` with step-by-step phone tests.

Start with Phase 0: read the pack and the code, then reply with (a) a confirmation of the audit findings, noting anything you disagree with and why, and (b) your implementation plan. Then wait for Phase 1.
