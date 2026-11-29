# TikTok Delivery Spec

## 1. Facts (from TikTok's developer docs, page dated Aug 4 2026) — re-verify at build time
Source: developers.tiktok.com → Content Posting API → Media Transfer Guide, Upload Video, Direct Post. Limits change; the model must re-check the live docs and put the numbers in one config file, not scattered in code.
- Transfer with `source=FILE_UPLOAD`: init returns an `upload_url`; send bytes by HTTP `PUT` with `Content-Type`, `Content-Length`, `Content-Range: bytes FIRST-LAST/TOTAL`.
- Chunks: each at least 5 MB and at most 64 MB (the final chunk may be up to 128 MB to absorb trailing bytes). Files under 5 MB go in one request; files over 64 MB must be chunked. 1 to 1000 chunks. **Sequential only.**
- Responses: `206` chunk accepted, more needed; `201` all parts received; `400` malformed/size mismatch; `403` upload_url expired; `404` unknown upload; `416` Content-Range doesn't match server's progress; `5xx` retry the chunk.
- Max file size 4 GB. Formats MP4 (recommended), WebM, MOV. Codecs H.264 (recommended), H.265, VP8, VP9. Frame rate 23–60 fps. Videos sent through the Upload endpoint: up to 10 minutes.
- Access tokens need `video.upload` / `video.publish` scopes. **Unaudited API clients get restricted visibility** (content is private) until the client passes TikTok's audit. The Upload endpoint allows at most 5 pending shares per creator per 24 h.
- `PULL_FROM_URL` needs verified URL ownership; do not use it for this project.

## 2. What cannot be done (state this in the docs and UI)
- TikTok transcodes every upload on its servers. Nothing in a browser extension turns that off.
- The claims in the tutorials you read (a mobile User-Agent "unlocks" a higher server bitrate cap; spoofed upload limits; "tricking" TikTok into skipping compression) are **unverified**. Treat them as hypotheses to test with the measurement harness (section 6), not as features to advertise.
- Do not build: forged size/bitrate/duration values in requests; use of undocumented TikTok upload hosts or request signing; cookie/credential extraction; multi-account automation; rate-limit evasion.

## 3. Delivery routes (user picks; defaults to R1)
**R1 — Page-uploader injection (default).** The extension attaches the prepared file to TikTok Studio's own file input (`04_EXTENSION_SPEC.md` §4). TikTok's own page uploads it. Works without a developer account. Whether the page re-processes video client-side is measured, not assumed.

**R2 — Official Content Posting API.** For users who register their own TikTok developer app. OAuth in the extension or app; tokens stored locally only, never logged. Flow: query creator info → show the creator the required options and get consent (follow TikTok's Direct Post UX rules from the docs) → `init` with `FILE_UPLOAD` and correct `chunk_size` / `total_chunk_count` → sequential chunk PUTs with resume → poll status. Expect private-only posting until the app is audited; the UI must say so. Respect the 5-pending/24 h limit and `spam_risk_*` errors.

**R3 — Experimental device profile (OFF by default, clearly labelled UNVERIFIED).** Optional `declarativeNetRequest` `modifyHeaders` rule, scoped to `https://*.tiktok.com/*`, that sets the User-Agent to a user-chosen profile (e.g. a recent iPhone or Android Chrome UA kept in an editable JSON list). Notes: the browser's own "Desktop site"/UA setting does the same thing, so offer a link to that as the simple alternative; the layout may change or break; it may have zero effect on quality. It only changes headers the browser would normally send. Log every use in the Experiments table.

## 4. Spec-matched output profiles (`tiktok-profiles.json`, versioned, editable)
These are **starting points to be tuned by measurement**, not guarantees. The numbers below come from third-party claims and my own estimates, not from TikTok docs.

| Profile | Resolution | Codec / bit depth | Rate | Notes |
|---|---|---|---|---|
| Safe 1080p | 1080×1920 | H.264 High, 8-bit SDR, BT.709 | source fps (23–60), CFR, ~12–20 Mbps VBR | most compatible |
| Safe HEVC | 1080×1920 | HEVC Main, 8-bit SDR | same, ~10–16 Mbps | smaller |
| HDR attempt | 1080×1920 | HEVC Main10, BT.2020 PQ + static metadata | ~16–24 Mbps | UNVERIFIED that TikTok's web path keeps HDR |
| Detail test 4K | 2160×3840 | HEVC Main10 or Main | ~35–50 Mbps | tests whether TikTok keeps more detail from a larger frame |
| Master archive | any | any | any | local only, never uploaded |

Rules for every upload profile:
- 9:16 portrait with no letterbox bars; correct rotation (bake it in or set one consistent rotation flag).
- Constant frame rate that equals the source's rate; keyframe at least every 2 s; closed GOP.
- **Fast-start MP4:** `moov` before `mdat`. Android's `MediaMuxer` writes `moov` at the end, so add a lossless post-pass that rewrites box order (no re-encode), using the existing ISOBMFF parser. Verify in tests.
- Audio AAC-LC 48 kHz stereo, 192–256 kbps, passthrough when the source already fits.
- Colour tags always match the pixels (see `03_APP_SPEC.md`).

## 5. Private → Public flow (assist, don't auto-publish)
After the upload, the extension can: set visibility to Private where the Studio form allows it, wait while TikTok finishes processing (watch for the page's "processing complete" state, notify the user), then prompt the user to switch to Public. The user always performs the final Post/visibility change. Selectors for TikTok's page are fragile: keep them in one config file, feature-flag the automation, and fall back to clear manual instructions when the page doesn't match.

## 6. Measurement harness (this is how you find the best method)
- **Experiments table** in the app: each row = route (R1/R2/R3), profile, UA profile, chunk size, source stats, result stats, timestamps, notes.
- **Return-Trip Analyzer:** after a private upload, the user saves their own post from TikTok (their own content only) and imports it into the app. The app compares original vs returned: resolution, fps, codec, bitrate, color tags, HDR present?, frame count, PSNR/SSIM on sampled frames, and a plain-language verdict ("TikTok kept X, reduced Y").
- Page-side stats via the existing `TMX_INSPECT_PUBLISHED_VIDEO` (videoWidth/Height, dropped frames, HDR display support) shown in the HUD.
- A summary screen ranks routes/profiles by *measured* result for this user's phone and account. This replaces guessing about what "bypasses" anything.
