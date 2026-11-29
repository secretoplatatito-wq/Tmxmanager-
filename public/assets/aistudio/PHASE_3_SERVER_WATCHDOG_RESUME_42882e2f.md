# PHASE 3 — Bridge server, foreground service, job store, watchdog, resume

Read `03_APP_SPEC.md` §2–4, `05_BRIDGE_PROTOCOL.md`, and `04_EXTENSION_SPEC.md` §4–6.

**Tasks**
1. Foreground service with notification, proper permissions in the manifest, battery-optimization prompt, wake lock only during jobs.
2. Loopback HTTP server implementing every endpoint in `05_BRIDGE_PROTOCOL.md`, including `Range`, `HEAD`, ETag, SSE (or long-poll fallback), pairing code + token, Host/Origin checks, rate limiting. Port auto-selection and display.
3. Persistent job store with stage machine `INSPECT → ENCODE → VERIFY → CHUNK → SERVE → DELIVERED` (AI stage slot reserved for Phase 4), atomic writes, segment checkpoints, delivery state (`nextByte`).
4. Watchdog per §4: stall detection, server restart, thermal/storage/battery handling, retry caps, `NEEDS_ATTENTION` with error codes. Add the hidden crash-test toggle.
5. "Bridge" tab in the app: status, port, pairing code/QR, connected extension, jobs with stage bars, pause/resume/cancel, self-test.
6. Extension side: pairing UI, `/health` heartbeat, job list, pull chunks with SHA-256 verification, assemble a `File` (OPFS preferred), hand it to the R1 attach code from Phase 2, report `/delivery` state, resume after worker restart or airplane-mode toggle.
7. Replace the old copy-paste `tmx-handoff-v2` flow (keep it as a fallback import).
8. Tests: T5 (non-AI part), T6, T7, T8 in `07_ACCEPTANCE_TESTS.md`.

**Finish with:** step-by-step phone test (pair, run a job, kill the app mid-job, resume, transfer to the browser), results, known gaps.
