# TMX TikTok HQ Bridge — Lemur Mobile & MV3 Companion

**TMX TikTok HQ Bridge** is the local-first companion browser extension for **TMXManager** targeting **Lemur Browser for Android** (Chromium Manifest V3), Desktop Chromium/Chrome, and Firefox MV3 (Desktop 140+ / Android 142+).

## Key Capabilities

1. **Exact-Route TikTok Studio Integration (`/tiktokstudio/upload`)**
   - Strictly scopes the Black & Purple Liquid Glass theme and Shadow DOM HUD to `https://www.tiktok.com/tiktokstudio/upload` and `https://tiktok.com/tiktokstudio/upload`.
   - Watches SPA transitions (`pushState`, `replaceState`, `popstate`) and tears down page customization immediately upon leaving `/tiktokstudio/upload`.
   - Recursively scans `document`, open Shadow DOM roots, and same-origin `iframe`s for `<input type="file">`.
   - Attaches unmodified `File` handles directly via `DataTransfer` (R1 pass-through).

2. **Deep Local Media Inspector (`File.slice()` Bounded Memory)**
   - Extracts container boxes (`ftyp`, `mvhd`, `mdhd`, `tkhd` rotation matrix, `stts` FPS & VFR detection, `stss` GOP/keyframes, `stsd`, `avcC`, `hvcC`, `av1C`, `dvcC`, `colr`, `clli`, `mdcv`, `btrt`) and EBML headers.
   - Reports File, Video (codec, profile, pixel format, color primaries/transfer/matrix, HDR10/ST.2086/MaxCLL/MaxFALL, Dolby Vision, aspect ratio, rotation), Audio, and Integrity without fabricating missing fields.
   - Computes full streaming SHA-256 in 4 MB `File.slice()` windows, safe for multi-GB media up to the 20 GB local streaming architecture target.

3. **Local Processing Modes (1–4) & Honest Guardrails**
   - **Mode 1 — Original Preservation (Default):** Zero recompression, exact original bytes & SHA-256 preserved.
   - **Mode 2 — High Quality SDR:** BT.709 H.264 High 16 Mbps profile (when local `vendor/ffmpeg/` core is bundled).
   - **Mode 3 — Genuine HDR10:** 10-bit HEVC Main10 BT.2020 + ST 2084 PQ; strictly refuses to fake HDR10 on 8-bit SDR sources.
   - **Mode 4 — Custom Local FFmpeg:** Resolution, genuine frame-rate filter (`minterpolate` / `fps=120`), optional 30 Mbps bitrate, codec, and container.
   - Never fetches executable code from external CDNs. Falls back transparently to Mode 1 if local `vendor/ffmpeg/` core is absent or file size exceeds safe browser WASM RAM limits (~256–512 MB).

4. **Resumable Chunked Upload & Honest TikTok Reality**
   - Sequential chunk planner (`5–64 MB`, trailing absorb up to `128 MB`, capped at `<= 1000` chunks up to 20 GB) with `201`/`206`/`308`/`416` resync and `403`/`410`/`5xx` handling.
   - **Important:** TikTok's Content Posting API documents a **4 GB upload limit**, and TikTok performs server-side transcoding after upload. This extension preserves exact bytes locally and during transfer; it does **not** claim to disable TikTok server-side compression or guarantee >4 GB web acceptance.

## Permissions Rationale

- `storage`: Persist user settings, active jobs, diagnostic ledgers, and service worker recovery checkpoints locally (`storage.local`).
- `activeTab`: Inspect active TikTok Studio upload tab state and `<video>` playback dimensions on explicit user action.
- Host permissions (`https://www.tiktok.com/*`, `https://tiktok.com/*`): Required for exact-route upload attachment, SPA detection, and Studio DOM status observation. No `<all_urls>`, no `cookies`, no telemetry.
