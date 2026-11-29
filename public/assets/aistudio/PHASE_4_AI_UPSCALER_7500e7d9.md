# PHASE 4 — On-device AI upscale (RealSR-NCNN family)

Read `03_APP_SPEC.md` §5–6 and `07_ACCEPTANCE_TESTS.md` T4, T5, T12.

**Tasks**
1. Decide and document (in `DECISIONS.md`) how native code is built. If AI Studio can't build NDK/CMake, add the NDK build to the GitHub Actions workflow (ncnn with Vulkan + JNI wrapper) and have the app load the resulting `.so` files; keep the app compiling without them (feature shows "AI module not installed").
2. JNI wrapper that upscales an in-memory bitmap/`AHardwareBuffer` with ncnn Vulkan (CPU fallback). Tiling with overlap and feathered blending; tile size auto-chosen from free memory and Vulkan limits.
3. Model manager: bundled small model + optional downloads with checksum; model picker (general / RealSR DF2K / anime). Add license attributions to About.
4. Video plumbing: decode → (optional denoise) → AI 2x → encode, keeping PTS. Segment the work (GOP-aligned 2–4 s), checkpoint each segment with its hash, assemble losslessly. Resume skips finished segments.
5. Modes per §5: "HDR Preserve" (no neural net on pixel values), "AI Detail (SDR)" (explicit warning + correct HDR→SDR tone mapping, never clamp), and the experimental "AI Detail + HDR" only if it passes the color-identity test (otherwise leave it disabled and explain).
6. 3-second benchmark → estimated time per tier (Fast / Balanced / Max). Thermal and battery governor, "only while charging" option, pause/resume.
7. Before/after single-frame preview and a "compare 5 sample frames" report before a long job.
8. Tests: T4, T5 (AI), T12.

**Finish with:** measured speed on my phone (ask me for the SoC if you need it), what was verified vs UNVERIFIED, known gaps.
