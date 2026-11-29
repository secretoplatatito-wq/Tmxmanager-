# PHASE 1 — Fix color, encoder correctness, fast-start

Read `01_MASTER_PROMPT.md`, `02_CODEBASE_AUDIT.md` (section A) and `03_APP_SPEC.md` §1 again, then do the following.

**Tasks**
1. Remove the brightness/gain multiplier from the default pipeline (Audit A1–A4). Default gain = 1.0 everywhere. Delete the SUPERBRIGHT preset or move it to Labs, OFF, labelled "alters pixel values". Remove the "GL Highlight Gain" slider from the main Custom screen.
2. Add pipeline selection: Remux → surface-to-surface (no shader) → GL only when pixels must change. Log which path ran and why.
3. For the GL path: 10-bit EGL config (RGB10_A2 / FP16 where available), `highp`, matching colorspace extension if present. If the device can't do HDR in GL, refuse HDR processing with a clear message (never silently convert to SDR).
4. Encoder: copy color tags from the source; write `KEY_HDR_STATIC_INFO` from the source's mastering display / MaxCLL / MaxFALL; set `KEY_BITRATE_MODE`, `KEY_PRIORITY=1`; preserve PTS and frame count; HEVC Main10 HDR10 profile when HDR.
5. Lower default preset bitrates to the values in `06_TIKTOK_DELIVERY_SPEC.md` §4 (keep a "Master archive" preset).
6. Implement the lossless **fast-start** post-pass (`moov` before `mdat`) with the existing ISOBMFF parser.
7. Add a **Color Identity self-test** screen and unit tests for T1, T2, T3, T11 in `07_ACCEPTANCE_TESTS.md`. Use small synthetic clips generated in the test (gradient + saturated color bars) so tests run without large assets.
8. Update README/CHANGELOG. Remove any text that implies TikTok's server compression is bypassed.

**Finish with:** files changed, how I test it on my phone (record a short HDR and a short SDR clip, process, compare), results of each test, known gaps.
