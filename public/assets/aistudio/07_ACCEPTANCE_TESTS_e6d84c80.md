# Acceptance Tests (every phase must pass its tests before moving on)

Automated where possible (JVM/Robolectric, Node, Playwright); the rest as step-by-step manual checks in `TESTING_ON_DEVICE.md`.

| # | Test | Pass condition |
|---|---|---|
| T1 | **Color identity (SDR)** — run a no-change job on a test clip | Remux path: output SHA-256 of the video stream equals source. Re-encode path at master bitrate: on 10 sampled frames mean ΔE2000 < 1.0, PSNR ≥ 45 dB, mean luma and mean saturation each within 0.5% of source. |
| T2 | **HDR10 integrity** | Output reports BT.2020 primaries, ST2084 transfer, BT.2020nc matrix, limited range, 10-bit HEVC Main10; mastering display + MaxCLL/MaxFALL present and equal to the source's (or labelled default if source had none). |
| T3 | **FPS & frames** | Frame count equals source; PTS gap deviation ≤ 1 frame period; stream is CFR. |
| T4 | **AI 2x** | Output is exactly 2× each dimension. Downscale the output back to source size: PSNR ≥ 38 dB and mean luma/saturation within 0.5% (proves no color/brightness drift). No-reference sharpness (Laplacian variance) higher than a Lanczos 2x baseline. No tile seams (seam-energy check). |
| T5 | **Resume** | Kill the service at ~50% of AI stage; restart; completed segments are skipped; final file passes T1–T4; SHA of reassembled file verifies. |
| T6 | **Watchdog** | Injected stall → stage restarts from checkpoint; thermal ≥ MODERATE → pauses then resumes; low storage → clean stop with a clear message; retries capped. |
| T7 | **Server security** | From a normal web page, `fetch('http://127.0.0.1:port/v1/hello')` is blocked/rejected; wrong/missing token → 401; bad Host → 400; `..` in IDs → 400; not reachable from another device on the LAN; pairing code expires and locks out after 5 failures. |
| T8 | **Chunk integrity** | Concatenated chunks equal file SHA-256; resume from arbitrary byte N works; connection killed mid-chunk resumes without duplicate or missing bytes; chunk sizes obey the documented limits (5–64 MB, last ≤128 MB, ≤1000 chunks). |
| T9 | **Detection** | Test pages with a file input in the top frame, in an iframe, in a shadow root, created after 5 s, after SPA navigation, and via `showOpenFilePicker` are all detected; attach-by-extension fires the page's `change` handler. |
| T10 | **Lemur manual** | Install each Chromium build; run Diagnostics; load TikTok Studio upload page; HUD shows `uploader-found`; pair with app; transfer a 200 MB test file; resume after toggling airplane mode. Record results in `TESTING_ON_DEVICE.md`. |
| T11 | **Fast-start** | `moov` atom precedes `mdat` in the final MP4; stream bytes unchanged by the rewrite. |
| T12 | **Speed estimates** | The pre-job benchmark's estimated time is within ±25% of actual on the test device for Fast/Balanced/Max. |
| T13 | **Return-Trip Analyzer** | Given original + a re-encoded copy, reports correct resolution/fps/codec/bitrate/HDR flags and PSNR/SSIM. |
| T14 | **Honesty lint (CI)** | CI fails if UI strings, README or docs contain claims like "bypass TikTok compression", "disable compression", "defeat", "fool TikTok", or unverified-feature text without an `UNVERIFIED` label. |
| T15 | **Regression** | Existing tests, Image Lab, Terminal, Diagnostics, Media Lab still pass/work. |
