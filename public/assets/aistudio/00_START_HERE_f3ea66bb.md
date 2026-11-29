# TMXManager 3.0 Prompt Pack — START HERE

## How to use it in Google AI Studio
1. Open your TMXManager project in AI Studio Build mode (it was built there: `com.aistudio.tmxmanager.xqrkpm`). If you start a fresh project instead, upload your two source zips too.
2. Upload every file in this folder as context.
3. Paste the contents of `01_MASTER_PROMPT.md` as your first message.
4. Then paste the files in `prompts/` ONE AT A TIME, in order (PHASE_1 → PHASE_5). Build and test on your phone after each phase before sending the next. Do not paste them all at once; a long single task is where models cut corners.
5. Keep `02_CODEBASE_AUDIT.md` attached the whole time. It lists the real bugs found in your code, with file and line numbers.

I couldn't verify what "Model: 4 Hydrogen" is, so every prompt is written to work with any strong coding model. If it struggles, use smaller phases.

## What was checked, and what wasn't
- Read: all source in `Tmxmanager--main` and the extension in `tmx-tiktok-hq-bridge` (the extension copy inside the repo is identical apart from the `tests` folder).
- NOT done: I could not open your GitHub Releases page (no internet from my sandbox) and I did not decompile the APK. If your latest release differs from the zip, tell the model.

## Honest limits (the prompts are built around these)
1. **TikTok always re-encodes on its servers.** No extension can switch that off. The pack's goal is to hand TikTok a file already inside its supported spec, so its re-encode is as gentle as possible, and then to MEASURE the result instead of assuming.
2. **Left out on purpose:** faking file size / bitrate / metadata in requests, and calling TikTok's private upload hosts. Faked sizes break the upload, private endpoints change without notice, and neither can be verified. Included instead: driving TikTok's own web uploader with your file, the official Content Posting API path, an optional experimental device-header profile, and an A/B measurement tool.
3. **AI 2x upscaling on a phone is slow.** RealSR-NCNN works one frame at a time. A 30 s, 30 fps clip is 900 frames. Expect long runs, heat, and the need for pause/resume. The AI models also work in 8-bit SDR, which conflicts with true 10-bit HDR10. The pack gives you two clear modes instead of pretending both work at once.
4. **Lemur:** it is Chromium-based. Your current extension uses a Firefox-style manifest, which is the likely reason it doesn't load or work. I could not confirm how much of Manifest V3 Lemur supports, so the prompt requires a build that works either way plus a diagnostics page.

## Files
- `01_MASTER_PROMPT.md` — the main prompt
- `02_CODEBASE_AUDIT.md` — verified bugs and gaps in your code
- `03_APP_SPEC.md` — color-correct pipeline, local server, watchdog, AI upscaler
- `04_EXTENSION_SPEC.md` — Lemur/Chromium + Firefox extension
- `05_BRIDGE_PROTOCOL.md` — app ↔ extension API
- `06_TIKTOK_DELIVERY_SPEC.md` — spec matching, chunking, private→public, API path
- `07_ACCEPTANCE_TESTS.md` — measurable pass/fail tests
- `08_ROADMAP.md` — more features and updates
- `prompts/PHASE_1..5` — step-by-step prompts
