/**
 * TMX TikTok HQ Bridge — Compatibility Detection & Structured Diagnostics Engine
 * Strictly local; redacts URLs, query signatures, tokens, and cookies from all exports.
 */

export const ERROR_CATALOG = Object.freeze({
  LEMUR_API_UNAVAILABLE: {
    recoverable: true,
    cause: 'Lemur or Android Chromium fork does not expose the requested optional extension API.',
    solution: 'Use the built-in fallback flow shown in Diagnostics or verify browser version in lemur://version.'
  },
  MANIFEST_INCOMPATIBLE: {
    recoverable: false,
    cause: 'Loaded manifest structure or background worker type is unsupported by this browser build.',
    solution: 'Install the matching dist/lemur-chromium (MV3) or dist/firefox bundle from the release package.'
  },
  SERVICE_WORKER_INTERRUPTED: {
    recoverable: true,
    cause: 'Chromium suspended or terminated the Manifest V3 background service worker mid-operation.',
    solution: 'Re-open the extension popup or click Resume; persisted checkpoints in storage.local remain intact.'
  },
  TIKTOK_ROUTE_NOT_DETECTED: {
    recoverable: true,
    cause: 'Current tab pathname is not /tiktokstudio/upload on tiktok.com.',
    solution: 'Navigate directly to https://www.tiktok.com/tiktokstudio/upload (Desktop site recommended on Android).'
  },
  UPLOAD_INPUT_NOT_FOUND: {
    recoverable: true,
    cause: 'TikTok Studio file <input type="file"> is not mounted yet or sits inside a closed container.',
    solution: 'Wait for Studio UI to finish mounting, enable Desktop site, or trigger file selection manually in the page.'
  },
  FFMPEG_NOT_AVAILABLE: {
    recoverable: true,
    cause: 'Local FFmpeg WebAssembly core (vendor/ffmpeg/ffmpeg-core.wasm) is not bundled or WebAssembly is blocked.',
    solution: 'Use Mode 1 (Original Preservation) for lossless pass-through, or bundle local FFmpeg core per BUILD.md.'
  },
  INSUFFICIENT_MEMORY: {
    recoverable: true,
    cause: 'File size exceeds safe browser/Android WASM heap ceiling (~256-512 MB limit for full WASM transcode).',
    solution: 'Switch to Mode 1 (Original Preservation) which streams File.slice() in ~4 MB RAM windows up to 20 GB.'
  },
  INSUFFICIENT_STORAGE: {
    recoverable: true,
    cause: 'Browser storage estimate shows insufficient free space for temporary processed output.',
    solution: 'Free device/browser storage or use Mode 1 (Original Preservation) without creating a duplicate copy.'
  },
  UNSUPPORTED_CODEC: {
    recoverable: true,
    cause: 'Requested codec/profile (e.g., 10-bit HDR10 on SDR input or missing HEVC/AV1 encoder) cannot be produced honestly.',
    solution: 'Select a compatible mode/codec or keep Original Preservation to avoid corrupting color or bit depth.'
  },
  INVALID_MEDIA_CONTAINER: {
    recoverable: false,
    cause: 'File header does not match a valid MP4/ISOBMFF or WebM/MKV container signature.',
    solution: 'Verify the file is not corrupted or truncated on device storage.'
  },
  INTEGRITY_MISMATCH: {
    recoverable: false,
    cause: 'Computed SHA-256 digest or byte length differs from expected Android/original manifest.',
    solution: 'Re-export or re-select the original unmodified video file before uploading.'
  },
  FILE_SIZE_LIMIT: {
    recoverable: true,
    cause: 'File exceeds TikTok documented Content Posting API 4 GB cap (or browser transfer limit).',
    solution: 'Use TikTok Studio web upload via Mode 1 if supported, or split/compress locally below 4 GB.'
  },
  UPLOAD_INTERRUPTED: {
    recoverable: true,
    cause: 'Sequential chunk transfer was paused or dropped before completion.',
    solution: 'Tap Resume to continue from the last confirmed chunk index without re-sending earlier chunks.'
  },
  NETWORK_ERROR: {
    recoverable: true,
    cause: 'Network request failed or timed out while communicating with the upload endpoint.',
    solution: 'Check mobile/Wi-Fi connection and retry the remaining chunk.'
  },
  TIKTOK_UPLOAD_REJECTED: {
    recoverable: false,
    cause: 'TikTok upload session or webpage rejected the file (HTTP 400/401/403/410 or page error notice).',
    solution: 'Obtain a fresh upload session or inspect codec, duration, and 4 GB limits in Inspector.'
  },
  WEBCODECS_UNSUPPORTED_PROFILE: {
    recoverable: true,
    cause: 'Device browser WebCodecs VideoEncoder rejected this resolution/FPS/bitrate level (e.g. 8K or 480 FPS exceeds phone hardware MediaCodec limits).',
    solution: 'Pick a supported WebCodecs tier in the Hardware Matrix or run the Local Python FFmpeg Companion for unrestricted 8K/480 FPS encoding.'
  },
  POST_ENCODE_SPEC_MISMATCH: {
    recoverable: true,
    cause: 'Binary header verification detected that output resolution, FPS, or byte rate deviated from the requested target.',
    solution: 'Enable Strict Bitrate Lock, switch codec to HEVC/H.264 Level 6.2, or re-run via Python FFmpeg Companion.'
  },
  UNSUPPORTED_CONTAINER_REQUIRES_REMUX: {
    recoverable: true,
    cause: 'Source container (e.g., MKV/AVI/FLV/TS) is blocked by TikTok Studio input filters.',
    solution: 'Use Universal Bypass & Convert (WebCodecs or Python FFmpeg Companion) to wrap/transcode into +faststart MP4 before DataTransfer attachment.'
  },
  PYTHON_BRIDGE_OFFLINE: {
    recoverable: true,
    cause: 'Local Python FFmpeg Companion server (http://127.0.0.1:8765) is not running.',
    solution: 'Download tmx_ffmpeg_bridge.py from Process/Diagnostics and run "python3 tmx_ffmpeg_bridge.py serve".'
  }
});

export function createStructuredError({
  component = 'bridge',
  code = 'NETWORK_ERROR',
  operation = 'unknown',
  detail = '',
  causeOverride = null,
  solutionOverride = null,
  recoverableOverride = null
}) {
  const entry = ERROR_CATALOG[code] || {
    recoverable: true,
    cause: 'Unexpected operation failure.',
    solution: 'Inspect diagnostics and retry.'
  };
  return {
    id: `err_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
    timestamp: new Date().toISOString(),
    component,
    code,
    operation,
    detail: sanitizeTextForLogs(String(detail || '')),
    cause: causeOverride || entry.cause,
    recoverable: recoverableOverride !== null ? Boolean(recoverableOverride) : entry.recoverable,
    solution: solutionOverride || entry.solution
  };
}

export function sanitizeUrlForLogs(rawUrl) {
  if (!rawUrl || typeof rawUrl !== 'string') return '';
  try {
    const u = new URL(rawUrl);
    if (u.search || u.hash) {
      return `${u.origin}${u.pathname}?[REDACTED]`;
    }
    return `${u.origin}${u.pathname}`;
  } catch {
    return rawUrl.replace(/([?&](token|auth|sig|signature|key|secret|upload_id|code|cookie)=)[^&\s]+/gi, '$1[REDACTED]');
  }
}

export function sanitizeTextForLogs(text) {
  if (!text || typeof text !== 'string') return '';
  return text
    .replace(/https?:\/\/[^\s"'`]+/gi, (match) => sanitizeUrlForLogs(match))
    .replace(/(Bearer\s+)[A-Za-z0-9._\-+/=]+/gi, '$1[REDACTED]')
    .replace(/(Cookie:\s*)[^\r\n]+/gi, '$1[REDACTED]');
}

const REDACTED_KEYS = new Set([
  'uploadUrl',
  'upload_url',
  'accessToken',
  'access_token',
  'refreshToken',
  'refresh_token',
  'authorization',
  'cookie',
  'cookies',
  'token',
  'secret'
]);

export function sanitizeForDiagnostics(value) {
  if (value === null || value === undefined) return value;
  if (typeof value === 'string') return sanitizeTextForLogs(value);
  if (typeof value !== 'object') return value;
  if (Array.isArray(value)) return value.map((item) => sanitizeForDiagnostics(item));
  const out = {};
  for (const [k, v] of Object.entries(value)) {
    if (REDACTED_KEYS.has(k)) {
      out[k] = typeof v === 'string' && v.startsWith('http') ? sanitizeUrlForLogs(v) : '[REDACTED]';
    } else {
      out[k] = sanitizeForDiagnostics(v);
    }
  }
  return out;
}

export function detectBrowserEnvironment(nav = globalThis.navigator, manifest = null) {
  const ua = nav?.userAgent || '';
  const brands = Array.isArray(nav?.userAgentData?.brands) ? nav.userAgentData.brands : [];
  const brandJoined = brands.map((b) => `${b.brand}/${b.version}`).join(' ');
  const combined = `${ua} ${brandJoined}`.trim();

  let browserName = 'Unknown Browser';
  let exactBrandMasked = false;
  if (/Lemur/i.test(combined)) {
    browserName = 'Lemur Browser';
  } else if (/Kiwi/i.test(combined)) {
    browserName = 'Kiwi Browser';
  } else if (/Firefox|Fenix/i.test(combined)) {
    browserName = 'Firefox';
  } else if (/EdgA?\//i.test(combined)) {
    browserName = 'Microsoft Edge';
  } else if (/Brave/i.test(combined)) {
    browserName = 'Brave';
  } else if (/Chrome\/\d+/i.test(combined)) {
    browserName = /Android/i.test(ua)
      ? 'Chromium Mobile (Lemur masks UA as Chrome)'
      : 'Chromium / Chrome';
    exactBrandMasked = /Android/i.test(ua);
  }

  const chromeMatch = ua.match(/Chrome\/([\d.]+)/i);
  const firefoxMatch = ua.match(/Firefox\/([\d.]+)/i);
  const isAndroid = /Android/i.test(ua) || nav?.userAgentData?.platform === 'Android';

  return {
    browserName,
    exactBrandMasked,
    engine: firefoxMatch ? 'Gecko' : chromeMatch ? 'Blink / Chromium' : 'Unknown',
    engineVersion: chromeMatch?.[1] || firefoxMatch?.[1] || null,
    isAndroid,
    isDesktopUa: !/Android|Mobile|Tablet/i.test(ua),
    manifestVersion: manifest?.manifest_version ?? null,
    backgroundMode: manifest?.background?.service_worker
      ? 'service_worker (MV3)'
      : manifest?.background?.scripts
      ? 'event_scripts (MV3 Firefox)'
      : 'unavailable',
    userAgent: ua || 'Unavailable'
  };
}

export async function probeRuntimeCapabilities({
  api = globalThis.browser ?? globalThis.chrome,
  nav = globalThis.navigator,
  win = globalThis.window,
  manifest = null
} = {}) {
  const env = detectBrowserEnvironment(nav, manifest || api?.runtime?.getManifest?.() || null);

  let dataTransferFileSupported = false;
  let dataTransferNote = 'DataTransfer unavailable in this context.';
  if (typeof win?.DataTransfer === 'function' && typeof win?.File === 'function') {
    try {
      const dt = new win.DataTransfer();
      const testFile = new win.File([new Uint8Array([1, 2, 3])], 'probe.mp4', { type: 'video/mp4' });
      dt.items.add(testFile);
      dataTransferFileSupported = dt.files?.length === 1 && dt.files[0]?.name === 'probe.mp4';
      dataTransferNote = dataTransferFileSupported
        ? 'DataTransfer + File constructor active for R1 page input attachment.'
        : 'DataTransfer constructed but did not retain File item.';
    } catch (e) {
      dataTransferNote = `DataTransfer probe threw: ${e?.message || e}`;
    }
  }

  let storageEstimate = null;
  if (typeof nav?.storage?.estimate === 'function') {
    try {
      const est = await nav.storage.estimate();
      storageEstimate = {
        quotaBytes: est.quota ?? null,
        usageBytes: est.usage ?? null,
        freeBytes: est.quota != null && est.usage != null ? Math.max(0, est.quota - est.usage) : null
      };
    } catch {
      storageEstimate = null;
    }
  }

  let opfsSupported = false;
  if (typeof nav?.storage?.getDirectory === 'function') {
    try {
      await nav.storage.getDirectory();
      opfsSupported = true;
    } catch {
      opfsSupported = false;
    }
  }

  const apis = {
    storageLocal: Boolean(api?.storage?.local),
    storageSession: Boolean(api?.storage?.session),
    runtimeSendMessage: Boolean(api?.runtime?.sendMessage),
    tabsQuery: Boolean(api?.tabs?.query),
    tabsSendMessage: Boolean(api?.tabs?.sendMessage),
    scripting: Boolean(api?.scripting?.executeScript),
    offscreen: Boolean(api?.offscreen?.createDocument),
    declarativeNetRequest: Boolean(api?.declarativeNetRequest),
    notifications: Boolean(api?.notifications),
    webCryptoSha256: Boolean(globalThis.crypto?.subtle?.digest),
    fileSlice: typeof Blob !== 'undefined' && typeof Blob.prototype.slice === 'function',
    blobStream: typeof Blob !== 'undefined' && typeof Blob.prototype.stream === 'function',
    dataTransferAttach: dataTransferFileSupported,
    showOpenFilePicker: typeof win?.showOpenFilePicker === 'function',
    opfs: opfsSupported,
    webAssembly: typeof WebAssembly === 'object',
    sharedArrayBuffer: typeof SharedArrayBuffer === 'function' && Boolean(globalThis.crossOriginIsolated),
    webCodecs: typeof globalThis.VideoDecoder === 'function' && typeof globalThis.VideoEncoder === 'function',
    playbackQuality: typeof HTMLVideoElement !== 'undefined' && typeof HTMLVideoElement.prototype.getVideoPlaybackQuality === 'function'
  };

  const limitations = [];
  if (!apis.offscreen) {
    limitations.push('chrome.offscreen is unavailable (common on Android Chromium/Lemur); transfers run in popup/page context.');
  }
  if (!apis.sharedArrayBuffer) {
    limitations.push('crossOriginIsolated / SharedArrayBuffer unavailable; multi-threaded FFmpeg pthreads cannot run.');
  }
  if (!apis.showOpenFilePicker) {
    limitations.push('window.showOpenFilePicker unavailable; extension relies on <input type="file"> & DataTransfer hooks.');
  }
  if (env.isAndroid && env.isDesktopUa === false) {
    limitations.push('Browser UA is Mobile; enable Lemur/Firefox "Desktop site" if TikTok Studio serves mobile redirect.');
  }

  const deviceMemoryGb = typeof nav?.deviceMemory === 'number' ? nav.deviceMemory : null;

  return {
    checkedAt: new Date().toISOString(),
    environment: env,
    apis,
    dataTransferNote,
    deviceMemoryGb,
    storageEstimate,
    limitations
  };
}

export function buildRedactedDiagnosticReport({
  capabilities = null,
  ffmpegStatus = null,
  session = null,
  jobs = [],
  errors = [],
  metadata = null,
  integrity = null,
  readiness = null,
  pageDiagnostics = null
} = {}) {
  return sanitizeForDiagnostics({
    schema: 'tmx-diagnostics-v2',
    generatedAt: new Date().toISOString(),
    privacyGuarantee: 'Local-only report. Cookies, tokens, and upload URL query signatures are redacted.',
    capabilities,
    ffmpegStatus,
    sessionSummary: session
      ? {
          connected: session.connected,
          isUploadRoute: session.isUploadRoute,
          isDesktopMode: session.isDesktopMode,
          uploadInputDetected: session.uploadInputDetected,
          uploadStatus: session.uploadStatus,
          activeTabUrl: session.activeTabUrl ? sanitizeUrlForLogs(session.activeTabUrl) : null
        }
      : null,
    jobs: (jobs || []).slice(0, 10),
    errors: (errors || []).slice(0, 30),
    currentInspection: metadata,
    currentIntegrity: integrity,
    readiness,
    pageDiagnostics
  });
}
