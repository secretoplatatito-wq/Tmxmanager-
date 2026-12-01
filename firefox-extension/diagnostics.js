import { formatBytes } from './bridge-engine.js';
import { buildRedactedDiagnosticReport, probeRuntimeCapabilities } from './diagnostics-engine.js';
import { probeFfmpegAvailability } from './ffmpeg-bridge.js';
import { probePythonCompanion } from './python-bridge.js';
import { probeWebCodecsCapabilityMatrix } from './webcodecs-engine.js';
import { ANDROID_BRIDGE_URL_STORAGE_KEY, probeAndroidBridge } from './android-bridge-client.js';

const api = globalThis.browser ?? globalThis.chrome;
const $ = (id) => document.getElementById(id);

let latestReport = null;
let cachedErrors = [];
let cachedActivity = [];

function sendBg(message) {
  return new Promise((resolve) => {
    if (!api?.runtime?.sendMessage) return resolve(null);
    try {
      const maybe = api.runtime.sendMessage(message, (res) => {
        if (api.runtime?.lastError) resolve(null);
        else resolve(res ?? null);
      });
      if (maybe && typeof maybe.then === 'function') {
        maybe.then((res) => resolve(res ?? null)).catch(() => resolve(null));
      }
    } catch {
      resolve(null);
    }
  });
}

async function loadSavedBridgeUrl() {
  if (!api?.storage?.local) return '';
  try {
    const data = await new Promise((resolve) => {
      const maybe = api.storage.local.get(ANDROID_BRIDGE_URL_STORAGE_KEY, (r) => resolve(r || {}));
      if (maybe && typeof maybe.then === 'function') maybe.then((r) => resolve(r || {})).catch(() => resolve({}));
    });
    return data?.[ANDROID_BRIDGE_URL_STORAGE_KEY] || '';
  } catch {
    return '';
  }
}

async function countOpfsEntries() {
  if (!navigator?.storage?.getDirectory) return { available: false, count: 0 };
  try {
    const root = await navigator.storage.getDirectory();
    let count = 0;
    for await (const _ of root.values()) count += 1;
    return { available: true, count };
  } catch {
    return { available: false, count: 0 };
  }
}

function renderFilteredLedgers() {
  const query = ($('diagFilterInput')?.value || '').trim().toLowerCase();

  const errList = $('diagErrorsList');
  errList.innerHTML = '';
  const errors = cachedErrors.filter((e) =>
    !query || JSON.stringify(e).toLowerCase().includes(query)
  );
  if (!errors.length) {
    const li = document.createElement('li');
    li.className = 'diag-ok';
    li.textContent = query ? 'No matching errors.' : 'No structured errors recorded.';
    errList.appendChild(li);
  } else {
    for (const err of errors.slice(0, 20)) {
      const li = document.createElement('li');
      li.className = 'diag-error';
      li.textContent = `[${err.code}] (${err.component}) ${err.detail || err.cause} → ${err.solution}`;
      errList.appendChild(li);
    }
  }

  const actList = $('diagActivityList');
  actList.innerHTML = '';
  const acts = cachedActivity.filter((a) =>
    !query || `${a.component} ${a.message}`.toLowerCase().includes(query)
  );
  if (!acts.length) {
    const li = document.createElement('li');
    li.textContent = query ? 'No matching activity logs.' : 'No recent activity logged.';
    actList.appendChild(li);
  } else {
    for (const a of acts.slice(0, 25)) {
      const li = document.createElement('li');
      li.textContent = `${a.timestamp?.slice(11, 19) || ''} [${a.component}] ${a.message}`;
      actList.appendChild(li);
    }
  }
}

async function runFullDiagnostics() {
  const [caps, bgState, savedBridgeUrl, opfsInfo] = await Promise.all([
    probeRuntimeCapabilities({ api }),
    sendBg({ type: 'TMX_GET_SESSION' }),
    loadSavedBridgeUrl(),
    countOpfsEntries()
  ]);

  if (bgState?.settings) {
    document.body.setAttribute('data-theme', bgState.settings.themeAccent || 'obsidian-violet');
    document.body.classList.toggle('lite-mode', Boolean(bgState.settings.mobileLiteMode));
  }

  const [ffmpeg, pyStatus, wcReport, androidProbe] = await Promise.all([
    probeFfmpegAvailability({ capabilities: caps }),
    probePythonCompanion().catch(() => ({ available: false, reason: 'Offline' })),
    probeWebCodecsCapabilityMatrix().catch(() => ({ available: false, matrix: [], maxSupportedTier: 'Unavailable' })),
    savedBridgeUrl ? probeAndroidBridge({ rawUrl: savedBridgeUrl }).catch(() => null) : Promise.resolve(null)
  ]);
  const wcMatrix = Array.isArray(wcReport?.matrix) ? wcReport.matrix : [];

  const env = caps.environment;
  $('envBrowser').textContent = env.browserName;
  $('envEngine').textContent = `${env.engine}${env.engineVersion ? ` ${env.engineVersion}` : ''}`;
  $('envPlatform').textContent = `${env.isAndroid ? 'Android' : 'Desktop'} • ${env.isDesktopUa ? 'Desktop UA' : 'Mobile UA'}`;
  $('envManifest').textContent = `MV${env.manifestVersion || '?'} • ${env.backgroundMode}`;
  $('envMemory').textContent = caps.deviceMemoryGb ? `~${caps.deviceMemoryGb} GB (navigator.deviceMemory)` : 'Unavailable';
  $('envStorage').textContent = caps.storageEstimate?.freeBytes != null
    ? formatBytes(caps.storageEstimate.freeBytes)
    : 'Unavailable';

  if ($('diagPyBridgeDetail')) {
    $('diagPyBridgeDetail').textContent = pyStatus.available
      ? `ONLINE v${pyStatus.version || '2.0'} (${pyStatus.cpuCount || '?'} threads)`
      : 'Offline (127.0.0.1:8765)';
  }
  if ($('diagPyHw')) {
    const prefs = pyStatus.preferredEncoders || {};
    $('diagPyHw').textContent = pyStatus.available
      ? `H264: ${prefs.h264 || 'libx264'} • HEVC: ${prefs.hevc || 'libx265'}`
      : 'Unavailable';
  }
  if ($('diagAndroidDetail')) {
    $('diagAndroidDetail').textContent = androidProbe?.ok
      ? `CONNECTED :${androidProbe.connection.port} (${androidProbe.manifest?.fileName || 'No file'})`
      : savedBridgeUrl ? 'Saved URL unreachable' : 'Not paired';
  }
  if ($('diagOpfsCount')) {
    $('diagOpfsCount').textContent = opfsInfo.available ? `${opfsInfo.count} entry(s)` : 'OPFS Unavailable';
  }

  const matrixRows = [
    ['storage.local', caps.apis.storageLocal, 'Persists settings, jobs, checkpoints, and error ledger'],
    ['runtime.sendMessage', caps.apis.runtimeSendMessage, 'Popup <-> Content Script <-> Service Worker bridge'],
    ['tabs.query / sendMessage', caps.apis.tabsQuery && caps.apis.tabsSendMessage, 'Active TikTok Studio tab inspection & rescan'],
    ['DataTransfer + File Attach', caps.apis.dataTransferAttach, 'R1 original File attachment onto <input type="file">'],
    ['File.slice() Streaming', caps.apis.fileSlice, '4 MB RAM windows for files up to 20 GB'],
    ['Web Crypto SHA-256', caps.apis.webCryptoSha256, 'Byte-integrity digest verification'],
    ['WebAssembly (WASM)', caps.apis.webAssembly, 'Required for optional local FFmpeg core'],
    ['Local FFmpeg Core Bundled', ffmpeg.available, ffmpeg.reason],
    ['SharedArrayBuffer (COI)', caps.apis.sharedArrayBuffer, 'Multi-threaded FFmpeg pthreads (usually off in popup)'],
    ['window.showOpenFilePicker', caps.apis.showOpenFilePicker, 'Optional File System Access picker hook'],
    ['chrome.offscreen', caps.apis.offscreen, 'Desktop Chromium worker helper (usually absent on Lemur Android)'],
    ['OPFS (storage.getDirectory)', caps.apis.opfs, 'Origin Private File System local temp workspace'],
    ['WebCodecs (VideoEncoder/Decoder)', Boolean(wcReport?.available), `Max verified tier: ${wcReport?.maxSupportedTier || 'Unavailable'}`],
    ['WebGL2 GPU Upscaler', (() => { try { return Boolean(document.createElement('canvas').getContext('webgl2')); } catch { return false; } })(), 'Shader Lanczos/Unsharp 4K/8K spatial & frame blending'],
    ['Python + FFmpeg Bridge (:8765)', pyStatus.available, pyStatus.reason]
  ];

  const tbody = $('apiMatrixBody');
  tbody.innerHTML = '';
  for (const [label, ok, note] of matrixRows) {
    const tr = document.createElement('tr');
    const c1 = document.createElement('td');
    c1.textContent = label;
    const c2 = document.createElement('td');
    c2.textContent = ok ? 'SUPPORTED' : 'UNAVAILABLE';
    c2.style.color = ok ? 'var(--ok)' : 'var(--warn)';
    c2.style.fontWeight = '700';
    const c3 = document.createElement('td');
    c3.textContent = note;
    tr.append(c1, c2, c3);
    tbody.appendChild(tr);
  }

  const limList = $('envLimitations');
  limList.innerHTML = '';
  if (!caps.limitations.length) {
    const li = document.createElement('li');
    li.className = 'diag-ok';
    li.textContent = 'No blocking browser API limitations detected for Mode 1 Original Preservation.';
    limList.appendChild(li);
  } else {
    for (const lim of caps.limitations) {
      const li = document.createElement('li');
      li.className = 'diag-warning';
      li.textContent = lim;
      limList.appendChild(li);
    }
  }

  const pySummary = $('pythonDiagSummary');
  if (pySummary) {
    pySummary.textContent = pyStatus.available
      ? `Python Companion ONLINE (${pyStatus.cpuCount || '?'} threads) • Max WebCodecs tier: ${wcReport?.maxSupportedTier || 'None'}`
      : `${pyStatus.reason} • Max WebCodecs tier: ${wcReport?.maxSupportedTier || 'None'}`;
  }
  const wcBody = $('webCodecsDiagBody');
  if (wcBody) {
    wcBody.innerHTML = '';
    if (!wcMatrix.length) {
      const tr = document.createElement('tr');
      const td = document.createElement('td');
      td.colSpan = 4;
      td.textContent = 'WebCodecs VideoEncoder unavailable in this runtime.';
      tr.appendChild(td);
      wcBody.appendChild(tr);
    } else {
      for (const row of wcMatrix) {
        const supportedCodecs = [
          row.h264 ? 'H.264' : null,
          row.hevc ? 'HEVC' : null,
          row.vp9 ? 'VP9' : null,
          row.av1 ? 'AV1' : null
        ].filter(Boolean);
        const supported = supportedCodecs.length > 0;
        const tr = document.createElement('tr');
        const c1 = document.createElement('td');
        c1.textContent = row.label;
        const c2 = document.createElement('td');
        c2.textContent = supported ? supportedCodecs.join(' / ') : 'H.264 / HEVC / VP9';
        const c3 = document.createElement('td');
        c3.textContent = `${row.bitrateMbps} Mbps`;
        const c4 = document.createElement('td');
        c4.textContent = supported
          ? `READY (${row.accel})`
          : 'PYTHON / FFMPEG REQUIRED';
        c4.style.color = supported ? 'var(--ok)' : 'var(--warn)';
        c4.style.fontWeight = '700';
        tr.append(c1, c2, c3, c4);
        wcBody.appendChild(tr);
      }
    }
  }

  cachedErrors = bgState?.errors || [];
  cachedActivity = bgState?.activity || [];
  renderFilteredLedgers();

  latestReport = buildRedactedDiagnosticReport({
    capabilities: caps,
    ffmpegStatus: ffmpeg,
    session: bgState?.session || null,
    jobs: bgState?.jobs || [],
    errors: cachedErrors,
    metadata: bgState?.session?.lastInspection || null,
    integrity: bgState?.session?.lastIntegrity || null,
    readiness: bgState?.session?.readiness || null,
    pageDiagnostics: {
      ...(bgState?.session?.pageDiagnostics || {}),
      pythonCompanion: pyStatus,
      androidBridgeOnline: Boolean(androidProbe?.ok),
      opfsEntryCount: opfsInfo.count,
      webCodecsSupportedCount: wcMatrix.filter((r) => r.h264 || r.hevc || r.vp9).length,
      transferredMeta: bgState?.session?.transferredMeta || null
    }
  });

  $('diagRawJson').textContent = JSON.stringify(latestReport, null, 2);
}

$('diagFilterInput')?.addEventListener('input', renderFilteredLedgers);

$('btnClearOpfs')?.addEventListener('click', async () => {
  if (!navigator?.storage?.getDirectory) return;
  try {
    const root = await navigator.storage.getDirectory();
    let removed = 0;
    for await (const name of root.keys()) {
      await root.removeEntry(name, { recursive: true });
      removed += 1;
    }
    $('diagFullStatus').textContent = `Purged ${removed} OPFS workspace entry(s).`;
    await runFullDiagnostics();
  } catch (err) {
    $('diagFullStatus').textContent = `OPFS cleanup error: ${err?.message || err}`;
  }
});

$('btnRefreshDiag').addEventListener('click', runFullDiagnostics);

$('btnCopyFullReport').addEventListener('click', async () => {
  if (!latestReport) await runFullDiagnostics();
  const text = JSON.stringify(latestReport, null, 2);
  try {
    await navigator.clipboard.writeText(text);
    $('diagFullStatus').textContent = 'Copied redacted diagnostic report to clipboard.';
  } catch {
    $('diagFullStatus').textContent = 'Clipboard denied by browser; use Export Redacted JSON instead.';
  }
});

$('btnDownloadFullReport').addEventListener('click', async () => {
  if (!latestReport) await runFullDiagnostics();
  const blob = new Blob([JSON.stringify(latestReport, null, 2)], { type: 'application/json' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = `tmx-bridge-diagnostics-${Date.now()}.json`;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
  $('diagFullStatus').textContent = 'Downloaded redacted diagnostic JSON.';
});

$('btnWipeAllData').addEventListener('click', async () => {
  await sendBg({ type: 'TMX_CLEAR_DATA', resetSettings: false });
  $('diagFullStatus').textContent = 'Cleared all persisted jobs, sessions, errors, and activity logs.';
  await runFullDiagnostics();
});

runFullDiagnostics();
