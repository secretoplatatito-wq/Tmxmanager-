# PHASE 2 — Extension that works in Lemur and Firefox

Read `02_CODEBASE_AUDIT.md` (section B) and `04_EXTENSION_SPEC.md`.

**Tasks**
1. Restructure to `extension/src` + `build.mjs` producing `dist/chromium-mv3`, `dist/chromium-mv2`, `dist/firefox`. Generate manifests from templates; Chromium manifests contain no Firefox-only keys. Keep existing features (SHA-256 stream, header inspector, readiness audit).
2. Rewrite detection per §2: `all_frames`, `document_start`, recursive shadow-DOM and iframe scan, SPA navigation hooks, MAIN-world hooks for file input click / `showOpenFilePicker` / drops. Fix the one-shot `findUploadFileInput`.
3. Build `diagnostics.html` per §3 with a Copy-report button.
4. Implement R1 "attach file to the page input" per §4 using a local test file chosen in the popup for now (the app link comes in Phase 3). Fire the page's `input`/`change` events correctly.
5. Mobile-first popup; touch-friendly page HUD that can be hidden.
6. Packaging: zip, unsigned crx, xpi. Update the app's Services screen to export the right package and show Lemur install steps (mark UNVERIFIED).
7. Tests: T9 in `07_ACCEPTANCE_TESTS.md`, manifest-generation tests, existing Node tests updated and green. Update the GitHub Actions workflow to run them and package all builds.

**Finish with:** how I install it in Lemur step by step, what the Diagnostics page should show on success, what I should send you if something fails (the copied report), known gaps.
