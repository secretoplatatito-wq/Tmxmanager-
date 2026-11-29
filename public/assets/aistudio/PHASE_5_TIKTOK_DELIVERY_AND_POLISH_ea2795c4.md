# PHASE 5 — TikTok delivery, measurement, polish

Read `06_TIKTOK_DELIVERY_SPEC.md`, `08_ROADMAP.md`, and `07_ACCEPTANCE_TESTS.md` T10, T13, T14, T15.

**Tasks**
1. Re-verify TikTok's limits against the live docs at developers.tiktok.com; put them in one config file. Note anything that changed since `06` was written.
2. `tiktok-profiles.json` with the profiles in §4, selectable in the app; auto-picker recommends one and explains why.
3. Route R1 polished (one-tap "Use TMX file", HUD progress, notifications). Route R2 (official API) end to end with OAuth, creator-info/consent UI as TikTok's docs require, sequential resumable chunk PUTs, status polling, private-only warning, 5-pending/24 h handling. Route R3 experimental UA profile behind a runtime permission, default OFF, labelled UNVERIFIED.
4. Private→Public assist flow (§5) with selectors in one config file, feature-flagged, manual fallback. The user always does the final publish.
5. Experiments table + Return-Trip Analyzer + results ranking (§6).
6. Pick and build as many roadmap items as fit, in this order: 19 setup wizard/self-test, 8 batch queue, 9 share-sheet, 20 model manager, 21 storage manager, 23 release automation, then others. List what you skipped.
7. CI: honesty lint (T14), all tests, package both extensions, build APK, publish checksums.
8. Final docs: README, CHANGELOG, `TESTING_ON_DEVICE.md` (including the Lemur checklist T10), `DECISIONS.md`.

**Finish with:** a final report table: each requirement from the master prompt → implemented / partially / not done, evidence (test or measurement), and everything marked UNVERIFIED.
