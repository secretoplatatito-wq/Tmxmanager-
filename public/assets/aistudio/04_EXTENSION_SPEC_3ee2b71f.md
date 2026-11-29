# Extension Spec — the "Sender"

## 1. One codebase, three outputs
```
extension/
  src/            shared code (background, content, injected, popup, transfer, diagnostics)
  build.mjs       generates the 3 builds below + runs tests
  dist/chromium-mv3/   Lemur, Chrome, Edge, Brave, Kiwi (service_worker)
  dist/chromium-mv2/   fallback for Chromium forks with weak/no MV3 support
  dist/firefox/        Firefox / Fennec (background.scripts + gecko settings)
```
- Use a tiny shim: `const api = globalThis.browser ?? globalThis.chrome;` and promisify callbacks where needed.
- Chromium manifests must NOT contain `browser_specific_settings`. Firefox manifest keeps it. Generate each manifest from a template.
- I could not confirm how much Manifest V3 Lemur supports. So ship both Chromium builds and make the diagnostics page say which one works.
- Permissions: `storage`, `activeTab`, host permissions `https://*.tiktok.com/*`, `http://127.0.0.1/*`, `http://localhost/*`. `declarativeNetRequest` only as an optional permission, requested at runtime if the user enables the experimental device profile.
- Packaging: unpacked folders, `.zip`, and an unsigned `.crx` for the Chromium builds; `.xpi` for Firefox. The app's Services screen exports whichever the user picks, with install steps for Lemur (open `lemur://extensions`, turn on Developer mode, install the package; mark these steps UNVERIFIED until tested on a real device).

## 2. Detection engine (fixes Audit B2–B3)
Content script: `all_frames: true`, `match_about_blank: true`, `run_at: document_start`.
- **Find inputs everywhere:** query top document, every same-origin iframe, and every open shadow root (recursive walk). Re-scan on `MutationObserver` events, on `history.pushState/replaceState/popstate` (SPA navigation), and on a 1 s timer for the first 30 s.
- **Main-world helper** (use `world: "MAIN"` where supported, else inject a `<script>`): wrap `HTMLInputElement.prototype.click` for file inputs, `window.showOpenFilePicker`, and `DataTransfer`-based drops, so we learn what the page asked for and which file it received.
- **Signals to the HUD/popup:** `uploader-found`, `file-selected`, `file-attached-by-tmx`, `app-connected`, `chunks-ready`, `tiktok-processing`, with timestamps. Show them in an on-page HUD that is touch-friendly on Android and can be hidden.
- Keep the existing file inspection (ISOBMFF header, SHA-256) but run hashing in a Worker so the page doesn't freeze.

## 3. Diagnostics page (`diagnostics.html`)
One tap runs and prints PASS/FAIL/UNSUPPORTED with a "Copy report" button:
- Browser/engine/version, UA, manifest version loaded, service worker alive.
- API support: `storage`, `runtime.sendMessage`, `declarativeNetRequest`, `showOpenFilePicker`, `DataTransfer`/`File` constructors, OPFS (`navigator.storage.getDirectory`), `Blob.stream`, `offscreen`.
- Can it reach `http://127.0.0.1:<port>/v1/hello`? Is the token accepted?
- On the active TikTok tab: top-frame inputs, iframe inputs, shadow-root inputs, `showOpenFilePicker` hook installed.
This replaces guessing. When something fails in Lemur, the report says exactly what.

## 4. Getting the prepared video into TikTok's uploader (the "bullet")
Route R1 (default). In the extension, not in the page:
1. Background/transfer page requests the finished file from the app in Range chunks (`05_BRIDGE_PROTOCOL.md`), verifying each chunk's SHA-256 and the final file SHA-256.
2. Assemble into a `File`: prefer OPFS (`FileSystemWritableFileStream`) for big files; fall back to a `Blob` made of the chunk parts; warn if memory looks tight.
3. In the page: `const dt = new DataTransfer(); dt.items.add(file); input.files = dt.files;` then dispatch bubbling `input` and `change` events. TikTok's own uploader then does its own upload with the real bytes.
4. If the page uses `showOpenFilePicker`, offer a one-time "Use TMX file for next pick" that returns a handle-like object whose `getFile()` returns the prepared file.
5. Report `file-attached-by-tmx` with name, size, SHA-256.

## 5. Chunk sender (route R2, official API)
Sequential PUT with `Content-Range` / `Content-Length` per TikTok's documented rules (see `06`). Persist `nextByte` after each 2xx so a restart continues at the right place. Handle `206` (more to send), `201` (done), `416` (resync to server's progress), `403` (upload_url expired → re-init), `5xx`/network (retry with exponential backoff + jitter). Report every state change to the app via `POST /v1/jobs/{id}/delivery`.

## 6. Keeping long transfers alive
MV3 service workers get suspended. Run transfers in an extension page (`transfer.html`, opened in its own tab or as an offscreen document where supported) with a keep-alive port and a heartbeat to the app. If the worker dies, state is rebuilt from `storage.local` + the app's `/delivery` record. MV2 build can keep a persistent-ish background page.

## 7. Popup / UI
Mobile-first, one column, big touch targets. Sections: Connection (app reachable? pair), Current job (stage bar, ETA, thermal), Delivery (route picker R1/R2, start/pause/resume), Page status (uploader found? file attached?), Diagnostics, Experiments log.

## 8. Tests
Keep the Node tests. Add jsdom/Playwright tests for: input in top frame, in an iframe, in a shadow root, created after 5 s, SPA navigation, `showOpenFilePicker`; manifest generation for all three builds (no Firefox keys in Chromium); chunk sender state machine against a mock server (206/201/416/403/5xx/timeout); resume after worker restart.
