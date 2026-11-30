import { formatBytes } from './bridge-engine.js';
import { buildRedactedDiagnosticReport, probeRuntimeCapabilities } from './diagnostics-engine.js';
import { probeFfmpegAvailability } from './ffmpeg-bridge.js';

const api = globalThis.browser ?? globalThis.chrome;
const $ = (id) => document.getElementById(id);

let latestReport = null;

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

async function runFullDiagnostics() {
  const [caps, bgState] = await Promise.all([
    probeRuntimeCapabilities({ api }),
    sendBg({ type: 'TMX_GET_SESSION' })
  ]);
  const ffmpeg = await probeFfmpegAvailability({ capabilities: caps });

  const env = caps.environment;
  $('envBrowser').textContent = env.browserName;
  $('envEngine').textContent = `${env.engine}${env.engineVersion ? ` ${env.engineVersion}` : ''}`;
  $('envPlatform').textContent = `${env.isAndroid ? 'Android' : 'Desktop'} • ${env.isDesktopUa ? 'Desktop UA' : 'Mobile UA'}`;
  $('envManifest').textContent = `MV${env.manifestVersion || '?'} • ${env.backgroundMode}`;
  $('envMemory').textContent = caps.deviceMemoryGb ? `~${caps.deviceMemoryGb} GB (navigator.deviceMemory)` : 'Unavailable';
  $('envStorage').textContent = caps.storageEstimate?.freeBytes != null
    ? formatBytes(caps.storageEstimate.freeBytes)
    : 'Unavailable';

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
    ['OPFS (storage.getDirectory)', caps.apis.opfs, 'Origin Private File System local temp workspace']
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

  const errList = $('diagErrorsList');
  errList.innerHTML = '';
  const errors = bgState?.errors || [];
  if (!errors.length) {
    const li = document.createElement('li');
    li.className = 'diag-ok';
    li.textContent = 'No structured errors recorded.';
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
  const acts = bgState?.activity || [];
  if (!acts.length) {
    const li = document.createElement('li');
    li.textContent = 'No recent activity logged.';
    actList.appendChild(li);
  } else {
    for (const a of acts.slice(0, 25)) {
      const li = document.createElement('li');
      li.textContent = `${a.timestamp?.slice(11, 19) || ''} [${a.component}] ${a.message}`;
      actList.appendChild(li);
    }
  }

  latestReport = buildRedactedDiagnosticReport({
    capabilities: caps,
    ffmpegStatus: ffmpeg,
    session: bgState?.session || null,
    jobs: bgState?.jobs || [],
    errors,
    metadata: bgState?.session?.lastInspection || null,
    integrity: bgState?.session?.lastIntegrity || null,
    readiness: bgState?.session?.readiness || null,
    pageDiagnostics: bgState?.session?.pageDiagnostics || null
  });

  $('diagRawJson').textContent = JSON.stringify(latestReport, null, 2);
}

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
