# Changelog — TMX TikTok HQ Bridge

## v2.0.0 — Lemur Mobile Ultimate & MV3 Unification
- **Manifest V3 Repair:** Separated Chromium MV3 (`background.service_worker`, `'wasm-unsafe-eval'`, zero Gecko keys) from Firefox MV3 (`background.scripts`, `data_collection_permissions: ["none"]`).
- **Event-Driven Background Worker:** Persisted `tmx_bridge_jobs`, `tmx_bridge_session`, `tmx_bridge_activity`, and `tmx_bridge_errors` in `storage.local` with `SERVICE_WORKER_INTERRUPTED` startup recovery and keepalive ports.
- **Exact-Route TikTok Studio Content Script:** Activated Liquid Glass theme & Shadow DOM HUD strictly on `/tiktokstudio/upload`, added SPA navigation teardown, recursive Shadow DOM + same-origin iframe input scanner, R1 `DataTransfer` attachment, DOM upload progress observer, and collapsible live console.
- **Expanded Media Inspector:** Added `tkhd` rotation matrix decoding, VFR/CFR detection in `stts`, `pixelFormat`, separated color primaries/transfer/matrix, ST.2086 mastering luminance, aspect ratio, `audioPresent`, and bounded 4 MB `File.slice()` SHA-256 up to 20 GB target.
- **4 Processing Modes + Local FFmpeg Guardrails:** Added Mode 1 (Original), Mode 2 (HQ SDR), Mode 3 (HDR10 w/ strict SDR refusal), and Mode 4 (Custom incl. 120 FPS filter & 30 Mbps), with Mode 1 safe fallback.
- **Diagnostics & Build System:** Added standalone `diagnostics.html`, Lemur/masked-Chrome detection, redacted JSON export, Clear Data button, pure-Node `.zip` / `.xpi` / self-signed `.crx` builder.

## v1.1.0 — Initial Firefox MV3 Release
- Added `data_collection_permissions`, ISOBMFF/EBML inspection, `tmx-handoff-v2` verification, and sequential chunked upload planner.
