# App Spec — the "Maker"

## 1. Color-correct pipeline (fixes Audit A1–A8)
Pipeline selection, in this order, per job:
1. **Remux (no re-encode)** if the source already meets the delivery target. Zero quality loss.
2. **Surface-to-surface transcode with no GL color math** (decoder → encoder input Surface) when only bitrate/container changes. No shader, no gain.
3. **GL path only when pixels must change** (scaling, AI output, crop). Requirements:
   - 10-bit EGL config (RGB10_A2, or FP16 where `EGL_EXT_pixel_format_float` exists) for HDR/10-bit sources; `highp` precision.
   - Request the matching colorspace (`EGL_EXT_gl_colorspace_bt2020_pq` / HLG) when available; otherwise refuse HDR processing on that device and explain, instead of degrading silently.
   - Scaling in the same transfer domain it was encoded in; no gamma/saturation/brightness operations anywhere.
4. Encoder settings: HEVC Main10 for HDR10 (`HEVCProfileMain10HDR10`), BT.2020 + ST2084 + limited range (copy tags from the source), **`KEY_HDR_STATIC_INFO` copied from the source's mastering/MaxCLL/MaxFALL** (or a clearly labelled default only if the source has none), `KEY_BITRATE_MODE` VBR (or CQ if supported), `KEY_PRIORITY = 1` for offline jobs, frame rate and PTS preserved exactly (no frame drops/duplication; verify frame count).
5. Remove "GL Highlight Gain" and "SUPERBRIGHT" from presets. Defaults: gain 1.0. If kept at all, put under Labs, off, labelled "alters pixel values".
6. Sane preset bitrates. Default HQ presets at TikTok-appropriate values (see `06`), not 100 Mbps. Keep a "Master archive" preset for local-only use.

## 2. Local server ("Bridge Server")
- Android **foreground service** (type `dataSync`/`mediaProcessing` as allowed by target SDK) with persistent notification, `WAKE_LOCK` only while a job runs, request battery-optimization exemption with a clear explanation.
- Embedded HTTP server on `127.0.0.1:<port>` (choose a free port, show it in-app). Use a small, dependency-light server (e.g. NanoHTTPD, or a minimal `ServerSocket` implementation if dependencies are a problem). Support `GET`, `POST`, `HEAD`, `Range` requests, CORS limited to the extension's origin, and server-sent events (or long-poll) for progress.
- API in `05_BRIDGE_PROTOCOL.md`.
- Pairing token generated on first run, rotatable, shown as text and QR.

## 3. Job store + resume
- Persist every job to disk (Room, or JSON files if Room can't build): `jobId`, source URI (persisted SAF permission), settings snapshot, stage, per-stage progress, output files, hashes, timestamps, last error.
- **Stages:** `INSPECT → (AI_UPSCALE) → ENCODE → VERIFY → CHUNK → SERVE → DELIVERED`.
- **Checkpoints:**
  - AI upscale/encode is split into *segments* (GOP-aligned, e.g. 2–4 s). Each finished segment is written to disk with its hash. On restart, completed segments are skipped.
  - Final file is assembled by lossless concatenation of segments (no re-encode), then verified.
  - Chunk delivery tracks `nextByte` per job so the extension can resume at the exact byte.
- All writes atomic (write temp, fsync, rename).

## 4. Watchdog
- A supervisor coroutine plus `WorkManager`/`AlarmManager` heartbeat.
- Detects: no progress for N seconds, encoder/decoder stall (the code already has 1 s frame waits), server socket dead, service killed, thermal throttling (`PowerManager.getCurrentThermalStatus`), low storage, low battery.
- Actions: restart the stage from the last checkpoint, restart the server on the same port if possible, lower AI tile size or pause when thermal ≥ `THERMAL_STATUS_MODERATE`, resume automatically when cool, notify the user. Cap retries; after the cap, mark the job `NEEDS_ATTENTION` with a precise reason code from the error ledger.
- Crash test mode: a hidden toggle that kills the service mid-job to prove resume works.

## 5. On-device AI upscaler (RealSR-NCNN family)
**Reality:** RealSR-NCNN-Android is an image-in/image-out project (CLI binaries plus a GUI shell) built on ncnn + Vulkan. It has no video support, so this app must supply the video plumbing.

Requirements:
- Integrate ncnn (Vulkan) through a **JNI library** that takes a bitmap/`AHardwareBuffer` and returns the upscaled one in memory. Avoid spawning ELF binaries and avoid writing every frame to disk as PNG; both are slow and fragile on modern Android. Check each model's license and add attributions in the About screen.
- Models (offer a picker): a fast general model (e.g. Real-ESRGAN general x4 v3 or an x2 variant), RealSR DF2K, Real-CUGAN/waifu2x for anime/graphics. For 4x-only models, upscale then downscale to 2x with a high-quality filter.
- **Tiling** with overlap + feathered blending so there are no seams; tile size auto-chosen from free memory and Vulkan limits; fall back to CPU if Vulkan fails.
- **Frame pipeline:** decode frame → (optional: temporal denoise/stabilize) → AI SR → encode. Keep timestamps (PTS) from the source so fps and sync are unchanged.
- **Quality tiers** (honest speed estimates measured on the device by a 3-second benchmark before the job starts, shown as "estimated time"):
  - *Fast:* GPU Lanczos/AVIR resize + light sharpening (real-time-ish).
  - *Balanced:* small AI model on every frame.
  - *Max:* larger model, TTA off (TTA doubles+ the time).
- **HDR vs AI (decide and tell the user):**
  - *Mode "HDR Preserve":* no neural net on pixel values; high-quality GPU resize in the source's own 10-bit domain; HDR10 metadata kept.
  - *Mode "AI Detail (SDR)":* AI runs on 8-bit SDR. If the source is HDR, show an explicit warning and do a proper, color-accurate HDR→SDR conversion (BT.2020 PQ → BT.709, ITU-R BT.2408 / BT.2390 style tone mapping), never a plain clamp.
  - *Experimental "AI Detail + HDR":* run AI on the luma detail only and re-inject the added high-frequency detail into the 10-bit signal. Mark UNVERIFIED; ship only if it passes the color-identity test in `07`.
- Never alter fps, brightness or saturation. Add a "before/after" split-view preview on a single frame, and a "compare 5 sample frames" report before committing to a long job.
- Thermal/battery governor: pause/resume, run only while charging (option), cap GPU duty cycle.

## 6. Stabilization (optional module, off by default)
- Offer motion stabilization as a separate stage with strength control. Must not crop more than a user-set percent and must not change fps/color. If done on-device, use a lightweight feature-tracking + smoothing approach on downscaled luma, then apply the transform in the same GL path as the upscale (single resample, not two).

## 7. UI additions
- "Bridge" tab: server status, port, pairing token/QR, connected extension, active jobs, per-job stage bars, pause/resume/cancel, "Run self-test".
- Per-job report: measured source vs output (resolution, fps, bitrate, color tags, HDR metadata, SHA-256, frame count).
- Setup checklist: battery exemption, notification permission, storage free, thermal state.
