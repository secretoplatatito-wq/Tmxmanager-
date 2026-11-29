# Bridge Protocol `tmx-bridge-v3` (app ⇄ extension)

Base URL: `http://127.0.0.1:<port>/v1` (loopback only). Content type JSON unless noted. Header `X-TMX-Protocol: 3` on every response.

## Pairing and auth
- App shows a one-time **pairing code** (8 digits, expires in 2 minutes, 5 attempts then lockout) and a QR containing `tmx://pair?port=<port>&code=<code>`.
- `POST /pair` `{ "code": "12345678", "client": "chromium-mv3 1.0" }` → `{ "token": "<random 256-bit, base64url>" }`
- All other endpoints (except `/hello`) need `Authorization: Bearer <token>`. Token is stored in the extension's `storage.local`, can be rotated or revoked in the app.

## Endpoints
| Method | Path | Purpose |
|---|---|---|
| GET | `/hello` | no auth. `{app, version, protocol:3, pairingRequired}` |
| GET | `/health` | heartbeat. `{ok, uptimeMs, activeJobs, thermal, batteryPct, charging, freeBytes}` |
| GET | `/jobs` | list job summaries |
| GET | `/jobs/{id}` | full manifest (below) |
| GET | `/jobs/{id}/events` | Server-Sent Events: `stage`, `progress`, `eta`, `warning`, `thermal`, `done` |
| GET | `/jobs/{id}/file` | whole output file, supports `Range`, `HEAD`, `ETag: "<sha256>"`, `Accept-Ranges: bytes` |
| GET | `/jobs/{id}/chunks/{i}` | exact bytes of chunk *i*, header `X-TMX-Chunk-SHA256` |
| POST | `/jobs/{id}/delivery` | extension reports `{route, state, nextByte, publishId?, uploadId?, note?}`; app persists it |
| POST | `/jobs/{id}/control` | `{action: "pause"|"resume"|"cancel"}` |

Jobs are **created in the app** (it owns the source file via Android's file access). The extension cannot send file paths or create jobs from paths.

## Job manifest
```json
{
  "id": "j_8f3a",
  "stage": "SERVE",
  "progress": {"stage": 1.0, "overall": 1.0, "etaSeconds": 0},
  "source": {"name": "a.mp4", "width":1080, "height":1920, "fps":59.94, "hdr":"HDR10"},
  "output": {
    "fileName": "a_tmx.mp4", "size": 48213011, "sha256": "…", "mime": "video/mp4",
    "width": 2160, "height": 3840, "fps": 59.94, "frameCount": 3597,
    "codec": "hevc", "profile": "Main10", "color": {"primaries":"bt2020","transfer":"st2084","matrix":"bt2020nc","range":"limited"},
    "hdrStatic": {"maxCll": 1000, "maxFall": 400, "mastering": "…"},
    "bitrateBps": 18000000, "faststart": true
  },
  "chunkPlan": {"chunkSize": 10000000, "count": 5, "chunks": [{"i":0,"start":0,"end":9999999,"sha256":"…"}]},
  "delivery": {"route":"R1","state":"idle","nextByte":0},
  "warnings": []
}
```

## Errors
`{ "code": "TMX-0xx", "message": "…", "retryable": true }` using the existing error ledger; add new codes for pairing, auth, range, stage, thermal, storage.

## Security rules (enforced + tested)
- Listen on `127.0.0.1` only. Verify the socket's local address.
- Reject `Host` not in {`127.0.0.1:<port>`, `localhost:<port>`} (DNS-rebinding defense).
- Reject any request whose `Origin` is `http:`/`https:` (web pages must never call this). Allow no Origin or `chrome-extension://`/`moz-extension://`.
- Constant-time token compare; rate-limit failures; no tokens in logs or URLs.
- Serve only files the app produced, looked up by job ID. No client-supplied paths.
- All traffic from the extension goes through its background/extension page, never from page scripts (mixed-content and Private Network Access rules would block it, and it would expose the token to the website).
