# Privacy Policy — TMX TikTok HQ Bridge

1. **Zero Telemetry & Zero Analytics:** TMX TikTok HQ Bridge does not collect, sell, transmit, or share personal information, browsing history, usage telemetry, crash analytics, or TikTok account identifiers.
2. **100% Local Processing:** Binary video header parsing (`ftyp`, `mvhd`, `tkhd`, `stts`, `hvcC`, `colr`, `clli`, `mdcv`), SHA-256 integrity hashing, and optional local FFmpeg planning run strictly inside your browser's local memory and storage (`storage.local`).
3. **Zero Remote Executable Code:** The extension never downloads remote scripts, remote WebAssembly binaries, or third-party AI/analytics payloads at runtime (`wasm-unsafe-eval` applies strictly to extension-origin files if bundled locally).
4. **Scoped Access:** Content scripts activate only on `https://www.tiktok.com/*` and `https://tiktok.com/*`, and Studio UI/HUD customization applies strictly when `location.pathname` is `/tiktokstudio/upload`.
5. **Diagnostic Redaction & User Control:** Diagnostic exports (`Copy Report` / `Export JSON`) automatically redact query strings, authentication headers, cookies, tokens, and signed upload URLs (`?[REDACTED]`). Users can wipe all persisted session records, jobs, activity logs, and error logs anytime via **Clear Local Data** in Diagnostics & Settings.
6. **Firefox Declaration:** Declares `browser_specific_settings.gecko.data_collection_permissions.required: ["none"]`.
