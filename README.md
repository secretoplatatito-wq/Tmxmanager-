# TMXManager 2.0 & TMX TikTok HQ Bridge

Local Android HDR10 / Dolby Vision media processing workstation (`MediaCodec` + `MediaExtractor`/`MediaMuxer` + `EGL14`/GLES20 + ISOBMFF/EBML Atom Inspector), streaming cryptographic integrity engine, Image Lab, Developer Terminal, and companion Firefox WebExtension (`TMX TikTok HQ Bridge`).

## Core Architecture & Engineering Principles
- **Real Implementation Over Visual Claims**: Hardware acceleration, bitrate, FPS, HDR signaling, and SHA-256 checksums are measured directly from Android APIs and binary containers. Unavailable unprivileged metrics (e.g., per-core CPU MHz, GPU load %, NPU utilization %) are explicitly marked `UNAVAILABLE`.
- **Immutable Original Media**: Processing writes new files to scoped app storage or SAF destinations; source files are never mutated.
- **Honest HDR & Platform Boundaries**:
  - Lossless Stream Copy (Remux) copies bitstreams directly when codecs and containers align without lossy re-encoding.
  - Standard Android `EGL14` RGBA8888 surfaces run 8-bit color; synthetic Dolby Vision RPU layers are never fabricated.
  - TikTok server-side transcoding runs remotely after upload; TMXManager and Firefox Bridge preserve exact local and transferred bytes (`SHA-256` verified) without false server-bypass claims.
  - `Instagram Reels` and `YouTube Shorts` profiles mark unverified mobile ingestion limits as unverified.

## Workstation Modules (Android)
1. **Home / Main**: Simple Mode & Advanced Mode toggle, preset selector, planned-change summary, lossless remux preference, live `EnginePipelineVisualizer`.
2. **Custom HQ Export**: Manual bitrate (`Mbps`/`Kbps`, supports custom inputs such as `10000`), FPS, HDR10/HLG/Dolby Vision compatibility metadata, `Peak Nits`/`MaxFALL`, resolution targets, and live FFmpeg CLI preview.
3. **Media Laboratory**: Bounded ISOBMFF (`ftyp`, `mvhd`, `tkhd`, `stts`, `stss`, `stsd`, `hvcC`, `avcC`, `av1C`, `dvcC`, `colr`, `clli`, `mdcv`, `btrt`) and EBML inspection, streaming full SHA-256, and platform compatibility reports.
4. **TikTok Bridge & Handoff**: Authorized HTTPS sequential chunked transfer (`Content-Range` / `Content-Length`), 4-stage A→D report, `tmx-handoff-v2` pairing JSON generator, and bundled `.xpi`/`.zip` exporter.
5. **Hardware Intelligence & Codec Lab**: Measured SoC, cores, ABIs, GLES version, RAM, storage, battery, thermal status, and searchable `MediaCodecList` encoder/decoder profiles and color formats.
6. **HDR Laboratory**: Source vs output colorimetry comparison with explicit HDR-to-SDR warning.
7. **Image Processing Lab**: `ExifInterface` metadata & color profile inspector, PNG (Lossless), WebP (Lossless), WebP (Lossy), JPEG export, optional resize, and SHA-256 output verification.
8. **Processing Queue, File Manager, Diagnostics & Terminal**: Job prioritization/cancellation, scoped workspace output management, automated NIST SHA-256 & asset integrity self-tests, structured error ledger (`TMX-001`..`TMX-012`), and `tmx ...` shell console.

## TMX TikTok HQ Bridge (Firefox Extension)
- Pure-JS incremental `Sha256Stream` (`4 MB` chunk reads) computes full-file SHA-256 with live percentage progress and cancellation without loading large videos into RAM.
- Deep binary header & atom tree inspection (`inspectBinaryMediaHeader`), TikTok readiness audit, sequential resumable `PUT` chunked transfer (`5 MB`–`64 MB`), and Android→Firefox JSON handoff verifier (`tmx-handoff-v2`).

## GitHub Actions & Direct Releases
Every push to `main`/`master`, tag push, GitHub Release creation, or `workflow_dispatch` run runs extension tests, packages `.xpi`/`.zip`, runs Android unit/Robolectric tests, builds `TMXManager-Beta-debug.apk`, generates `SHA256SUMS.txt`, and publishes to GitHub **Releases** (`latest-beta` or matching tag).

## Local Build & Test Commands
- **Firefox Extension Tests**: `node --test firefox-extension/tests/extension.test.mjs`
- **Android Unit & Robolectric Tests**: `gradle :app:testDebugUnitTest`
- **Android Debug APK**: `gradle :app:assembleDebug`
