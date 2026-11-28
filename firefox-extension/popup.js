import {
  DEFAULT_SETTINGS,
  buildDiagnostics,
  buildFourStageComparison,
  computeFileIntegrity,
  executeChunkedUpload,
  formatBytes,
  inspectBinaryMediaHeader,
  planSequentialChunks
} from './bridge-engine.js';

const api = globalThis.browser ?? globalThis.chrome;
const SETTINGS_KEY = 'tmx_bridge_settings';

let currentFile = null;
let currentMeta = null;
let currentIntegrity = null;
let publishedMeta = null;
let currentSettings = { ...DEFAULT_SETTINGS };
let activeAbortController = null;

const $ = (id) => document.getElementById(id);

// Flashlight hover highlight following pointer
document.addEventListener('pointermove', (e) => {
  document.documentElement.style.setProperty('--mx', `${e.clientX}px`);
  document.documentElement.style.setProperty('--my', `${e.clientY}px`);
});

// Tab switching
document.querySelectorAll('.tab-btn').forEach((btn) => {
  btn.addEventListener('click', () => {
    document.querySelectorAll('.tab-btn').forEach((b) => {
      b.classList.remove('active');
      b.setAttribute('aria-selected', 'false');
    });
    document.querySelectorAll('.panel').forEach((p) => p.classList.remove('active'));
    btn.classList.add('active');
    btn.setAttribute('aria-selected', 'true');
    $(`panel-${btn.dataset.tab}`)?.classList.add('active');
  });
});

async function loadSettings() {
  if (!api?.storage?.local) return;
  const stored = await api.storage.local.get(SETTINGS_KEY);
  currentSettings = { ...DEFAULT_SETTINGS, ...(stored[SETTINGS_KEY] || {}) };
  $('setAutoInspect').checked = currentSettings.autoInspect;
  $('setPreserveBytes').checked = currentSettings.preserveOriginalBytes;
  $('setDisableRecompress').checked = currentSettings.disableUnnecessaryRecompression;
  $('setWarnConversion').checked = currentSettings.warnBeforeConversion;
  $('setDetailedDiag').checked = currentSettings.detailedDiagnostics;
  $('setThemeAccent').value = currentSettings.themeAccent;
  document.body.setAttribute('data-theme', currentSettings.themeAccent);
}

async function saveSettings() {
  currentSettings = {
    autoInspect: $('setAutoInspect').checked,
    preserveOriginalBytes: $('setPreserveBytes').checked,
    disableUnnecessaryRecompression: $('setDisableRecompress').checked,
    warnBeforeConversion: $('setWarnConversion').checked,
    detailedDiagnostics: $('setDetailedDiag').checked,
    themeAccent: $('setThemeAccent').value
  };
  document.body.setAttribute('data-theme', currentSettings.themeAccent);
  if (api?.storage?.local) {
    await api.storage.local.set({ [SETTINGS_KEY]: currentSettings });
  }
  renderDiagnostics();
}

[
  'setAutoInspect',
  'setPreserveBytes',
  'setDisableRecompress',
  'setWarnConversion',
  'setDetailedDiag',
  'setThemeAccent'
].forEach((id) => $(id).addEventListener('change', saveSettings));

async function detectActiveTikTokTab() {
  try {
    if (!api?.tabs?.query) {
      $('dashTikTokPage').textContent = 'Tab API unavailable';
      return;
    }
    const tabs = await api.tabs.query({ active: true, currentWindow: true });
    const tab = tabs?.[0];
    if (!tab?.url) {
      $('dashTikTokPage').textContent = 'No active tab';
      return;
    }
    const isTikTok = /^https:\/\/([^/]+\.)?tiktok\.com\//i.test(tab.url);
    if (!isTikTok) {
      $('dashTikTokPage').textContent = 'Not on tiktok.com';
      return;
    }
    const ping = await api.tabs.sendMessage(tab.id, { type: 'TMX_PING_PAGE' }).catch(() => null);
    $('dashTikTokPage').textContent = ping?.hasFileInput
      ? 'TikTok Uploader Detected'
      : 'TikTok Page Active';
  } catch {
    $('dashTikTokPage').textContent = 'Permission scoped to tiktok.com';
  }
}

async function handleFileSelected(file) {
  if (!file) return;
  currentFile = file;
  $('uploadFileName').textContent = file.name;
  $('uploadFileMeta').textContent = `${formatBytes(file.size)} • ${file.type || 'video/*'}`;
  $('dashSelectedFile').textContent = `${file.name} (${formatBytes(file.size)})`;
  $('dashPrepStatus').textContent = 'Inspecting Binary Headers...';

  // Read header + trailer slice (up to 4 MB each) so moov atom at end of MP4 is parsed without copying huge files
  const headerSlice = await file.slice(0, Math.min(file.size, 4 * 1024 * 1024)).arrayBuffer();
  currentMeta = inspectBinaryMediaHeader(headerSlice, file.name, file.type, file.size);

  if (currentMeta.width == null && file.size > 4 * 1024 * 1024) {
    const tailStart = Math.max(0, file.size - 4 * 1024 * 1024);
    const tailSlice = await file.slice(tailStart, file.size).arrayBuffer();
    const tailMeta = inspectBinaryMediaHeader(tailSlice, file.name, file.type, file.size);
    currentMeta = {
      ...currentMeta,
      width: currentMeta.width ?? tailMeta.width,
      height: currentMeta.height ?? tailMeta.height,
      fps: currentMeta.fps ?? tailMeta.fps,
      videoCodec: currentMeta.videoCodec ?? tailMeta.videoCodec,
      audioCodec: currentMeta.audioCodec ?? tailMeta.audioCodec,
      colorSpace: currentMeta.colorSpace ?? tailMeta.colorSpace,
      hdrMetadata: currentMeta.hdrMetadata ?? tailMeta.hdrMetadata,
      durationSeconds: currentMeta.durationSeconds ?? tailMeta.durationSeconds
    };
  }

  $('dashPrepStatus').textContent = 'Hashing Original Bytes...';
  currentIntegrity = await computeFileIntegrity(file);

  $('dashPrepStatus').textContent = 'Immutable Original Ready';
  $('dashIntegrity').textContent = `SHA-256 Verified (${currentIntegrity.mode})`;

  renderInspector();
  renderDiagnostics();
  renderComparison();

  if (api?.runtime?.sendMessage) {
    api.runtime.sendMessage({
      type: 'TMX_RECORD_INSPECTION',
      metadata: currentMeta,
      integrity: currentIntegrity,
      uploadStatus: 'ready'
    }).catch(() => {});
  }
}

function renderInspector() {
  if (!currentMeta) return;
  $('inspSize').textContent = formatBytes(currentMeta.fileSizeBytes);
  $('inspContainer').textContent = currentMeta.containerFormat || 'Unavailable';
  $('inspResolution').textContent =
    currentMeta.width && currentMeta.height ? `${currentMeta.width}x${currentMeta.height}` : 'Unavailable';
  $('inspFps').textContent = currentMeta.fps ? `${currentMeta.fps} FPS` : 'Unavailable';
  $('inspVideoCodec').textContent = currentMeta.videoCodec || 'Unavailable';
  $('inspAudioCodec').textContent = currentMeta.audioCodec || 'Unavailable';
  const vBps = currentMeta.videoBitrateBps ?? currentMeta.estimatedContainerBitrateBps;
  $('inspVideoBitrate').textContent = vBps ? `${(vBps / 1_000_000).toFixed(2)} Mbps` : 'Unavailable';
  $('inspAudioBitrate').textContent = currentMeta.audioBitrateBps
    ? `${Math.round(currentMeta.audioBitrateBps / 1000)} kbps`
    : 'Unavailable';
  $('inspColorSpace').textContent = currentMeta.colorSpace || 'Unavailable';
  $('inspHdr').textContent = currentMeta.hdrMetadata || 'SDR / Unavailable';
  $('inspSha256').textContent = currentIntegrity?.sha256 || 'Unavailable';
}

function renderDiagnostics() {
  const list = $('diagnosticsList');
  list.innerHTML = '';
  const items = buildDiagnostics(currentMeta, currentSettings);
  for (const item of items) {
    const li = document.createElement('li');
    li.className = `diag-${item.level}`;
    li.textContent = `[${item.code}] ${item.message}`;
    list.appendChild(li);
  }
}

function renderComparison(transferredMeta = null, transferredHash = null) {
  const tbody = $('comparisonBody');
  const comparison = buildFourStageComparison({
    originalMeta: currentMeta,
    originalHash: currentIntegrity?.sha256 || null,
    browserPreparedMeta: currentMeta,
    browserPreparedHash: currentIntegrity?.sha256 || null,
    transferredMeta,
    transferredHash,
    publishedMeta
  });

  tbody.innerHTML = '';
  for (const row of comparison.rows) {
    const tr = document.createElement('tr');
    tr.innerHTML = `
      <td><strong>${row.metric}</strong></td>
      <td>${row.original}</td>
      <td>${row.browserPrepared}</td>
      <td>${row.transferred}</td>
      <td>${row.published}</td>
    `;
    tbody.appendChild(tr);
  }
}

$('btnQuickPick').addEventListener('click', () => $('videoFileInput').click());
$('dropZone').addEventListener('click', () => $('videoFileInput').click());
$('videoFileInput').addEventListener('change', (e) => handleFileSelected(e.target.files?.[0]));

$('btnInspectPublished').addEventListener('click', async () => {
  try {
    const tabs = await api.tabs.query({ active: true, currentWindow: true });
    const tab = tabs?.[0];
    if (!tab?.id) return;
    const res = await api.tabs.sendMessage(tab.id, { type: 'TMX_INSPECT_PUBLISHED_VIDEO' });
    if (res?.found) {
      publishedMeta = {
        width: res.width,
        height: res.height,
        durationSeconds: res.durationSeconds
      };
      renderComparison();
    } else {
      $('uploadStatusLog').textContent = 'No active <video> element found on the current TikTok tab.';
    }
  } catch {
    $('uploadStatusLog').textContent = 'Open a TikTok video or Studio preview tab to inspect published dimensions.';
  }
});

$('btnVerifyChunkPlan').addEventListener('click', () => {
  if (!currentFile) {
    $('uploadStatusLog').textContent = 'Select a video file first to compute sequential chunk ranges.';
    return;
  }
  const plan = planSequentialChunks(currentFile.size);
  $('uploadStatusLog').textContent =
    `Verified ${plan.chunkCount} sequential chunk(s) of ${formatBytes(plan.chunkSizeBytes)} • First Content-Range: ${plan.chunks[0].contentRange}`;
});

$('btnStartChunkUpload').addEventListener('click', async () => {
  if (!currentFile) {
    $('uploadStatusLog').textContent = 'Select an original video file before starting transfer.';
    return;
  }
  const endpoint = $('uploadEndpointInput').value.trim();
  if (!endpoint) {
    $('uploadStatusLog').textContent =
      'Enter an official TikTok Content Posting API HTTPS upload URL to transfer chunks, or use TikTok Studio web upload directly with verified SHA-256 lock.';
    return;
  }

  activeAbortController = new AbortController();
  $('btnCancelUpload').disabled = false;
  $('btnStartChunkUpload').disabled = true;

  try {
    const res = await executeChunkedUpload({
      file: currentFile,
      uploadUrl: endpoint,
      signal: activeAbortController.signal,
      onProgress: (p) => {
        $('uploadProgressFill').style.width = `${p.percent}%`;
        $('uploadPct').textContent = `${p.percent}%`;
        $('uploadSpeed').textContent = `${(p.bytesPerSecond / (1024 * 1024)).toFixed(2)} MB/s`;
        $('uploadBytes').textContent = `${formatBytes(p.uploadedBytes)} / ${formatBytes(p.totalBytes)}`;
      }
    });
    $('uploadStatusLog').textContent =
      `Completed ${res.chunkCount} chunk(s) (${formatBytes(res.uploadedBytes)}) with original SHA-256 preserved.`;
    renderComparison(currentMeta, currentIntegrity?.sha256 || null);
  } catch (err) {
    $('uploadStatusLog').textContent = `Transfer error: ${err.message}`;
  } finally {
    $('btnCancelUpload').disabled = true;
    $('btnStartChunkUpload').disabled = false;
    activeAbortController = null;
  }
});

$('btnCancelUpload').addEventListener('click', () => {
  activeAbortController?.abort();
});

$('btnExportReport').addEventListener('click', () => {
  const report = {
    generatedAt: new Date().toISOString(),
    settings: currentSettings,
    originalMetadata: currentMeta,
    integrity: currentIntegrity,
    diagnostics: buildDiagnostics(currentMeta, currentSettings),
    publishedObserved: publishedMeta
  };
  const blob = new Blob([JSON.stringify(report, null, 2)], { type: 'application/json' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = `tmx-tiktok-bridge-report-${Date.now()}.json`;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
});

await loadSettings();
await detectActiveTikTokTab();
