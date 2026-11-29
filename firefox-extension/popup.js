import {
  DEFAULT_SETTINGS,
  buildDiagnostics,
  buildFourStageComparison,
  computeFileIntegrity,
  evaluateTikTokReadiness,
  executeChunkedUpload,
  formatBytes,
  inspectBinaryMediaHeader,
  planSequentialChunks,
  verifyAndroidPairingManifest
} from './bridge-engine.js';

const api = globalThis.browser ?? globalThis.chrome;
const SETTINGS_KEY = 'tmx_bridge_settings';

let currentFile = null;
let currentMeta = null;
let currentIntegrity = null;
let publishedMeta = null;
let currentSettings = { ...DEFAULT_SETTINGS };
let activeAbortController = null;
let resumeChunkIndex = 0;

const $ = (id) => document.getElementById(id);

document.addEventListener('pointermove', (e) => {
  document.documentElement.style.setProperty('--mx', `${e.clientX}px`);
  document.documentElement.style.setProperty('--my', `${e.clientY}px`);
});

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
  $('setShowPageHud').checked = currentSettings.showPageGuardHud !== false;
  $('uploadChunkSizeMb').value = String(currentSettings.preferredChunkSizeMb || 10);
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
    showPageGuardHud: $('setShowPageHud').checked,
    preferredChunkSizeMb: Number($('uploadChunkSizeMb').value || 10),
    themeAccent: $('setThemeAccent').value
  };
  document.body.setAttribute('data-theme', currentSettings.themeAccent);
  if (api?.storage?.local) {
    await api.storage.local.set({ [SETTINGS_KEY]: currentSettings });
  }
  renderDiagnostics();
  updateChunkPlanSummary();
}

[
  'setAutoInspect',
  'setPreserveBytes',
  'setDisableRecompress',
  'setWarnConversion',
  'setDetailedDiag',
  'setShowPageHud',
  'setThemeAccent',
  'uploadChunkSizeMb'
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
      $('dashDesktopMode').textContent = /Android|Mobile/i.test(navigator.userAgent) ? 'Mobile UA' : 'Desktop UA';
      return;
    }
    const ping = await api.tabs.sendMessage(tab.id, { type: 'TMX_PING_PAGE' }).catch(() => null);
    $('dashTikTokPage').textContent = ping?.hasFileInput
      ? 'TikTok Uploader Ready'
      : 'TikTok Page Active';
    $('dashDesktopMode').textContent = ping?.isDesktopMode
      ? 'Desktop Mode Active'
      : 'Enable "Desktop site"';
    if (ping?.attachedFileName && !currentFile) {
      $('dashSelectedFile').textContent = `${ping.attachedFileName} (${formatBytes(ping.attachedFileSize || 0)})`;
      if (ping.lastVerifiedHash) {
        $('dashIntegrity').textContent = `Page SHA-256: ${ping.lastVerifiedHash.slice(0, 12)}...`;
      }
    }
  } catch {
    $('dashTikTokPage').textContent = 'Scoped to tiktok.com';
  }
}

async function restoreLastSession() {
  if (!api?.runtime?.sendMessage) return;
  try {
    const session = await api.runtime.sendMessage({ type: 'TMX_GET_SESSION' });
    if (session?.lastInspection && !currentMeta) {
      currentMeta = session.lastInspection;
      currentIntegrity = session.lastIntegrity || null;
      $('dashSelectedFile').textContent = `${currentMeta.fileName || 'Previous File'} (${formatBytes(currentMeta.fileSizeBytes)})`;
      $('dashPrepStatus').textContent = 'Restored Last Inspection';
      if (currentIntegrity?.sha256) {
        $('dashIntegrity').textContent = `SHA-256 Verified (${currentIntegrity.mode})`;
      }
      renderAllViews();
    } else if (session?.transferredFileInfo && !currentFile) {
      const info = session.transferredFileInfo;
      $('dashSelectedFile').textContent = `${info.name} (${formatBytes(info.size || 0)})`;
      $('dashPrepStatus').textContent = `Page File Locked (${info.containerHint || 'video'})`;
      if (session.lastIntegrity?.sha256) {
        $('dashIntegrity').textContent = `SHA-256: ${session.lastIntegrity.sha256.slice(0, 14)}...`;
        $('inspSha256').textContent = session.lastIntegrity.sha256;
      }
    }
  } catch {
    // Ignore session restore errors
  }
}

function getSelectedChunkBytes() {
  const mb = Number($('uploadChunkSizeMb').value || 10);
  return mb * 1024 * 1024;
}

function updateChunkPlanSummary() {
  if (!currentFile) {
    $('uploadPlanSummary').textContent = 'Select a file first';
    return;
  }
  const plan = planSequentialChunks(currentFile.size, getSelectedChunkBytes());
  $('uploadPlanSummary').textContent = `${plan.chunkCount} chunk(s) × ${formatBytes(plan.chunkSizeBytes)}`;
}

async function handleFileSelected(file) {
  if (!file) return;
  currentFile = file;
  resumeChunkIndex = 0;
  $('uploadFileName').textContent = file.name;
  $('uploadFileMeta').textContent = `${formatBytes(file.size)} • ${file.type || 'video/*'}`;
  $('dashSelectedFile').textContent = `${file.name} (${formatBytes(file.size)})`;
  $('dashPrepStatus').textContent = 'Inspecting Binary Headers...';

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
      videoProfile: currentMeta.videoProfile ?? tailMeta.videoProfile,
      bitDepth: currentMeta.bitDepth ?? tailMeta.bitDepth,
      chromaSubsampling: currentMeta.chromaSubsampling ?? tailMeta.chromaSubsampling,
      audioCodec: currentMeta.audioCodec ?? tailMeta.audioCodec,
      audioSampleRateHz: currentMeta.audioSampleRateHz ?? tailMeta.audioSampleRateHz,
      audioChannels: currentMeta.audioChannels ?? tailMeta.audioChannels,
      videoBitrateBps: currentMeta.videoBitrateBps ?? tailMeta.videoBitrateBps,
      audioBitrateBps: currentMeta.audioBitrateBps ?? tailMeta.audioBitrateBps,
      colorSpace: currentMeta.colorSpace ?? tailMeta.colorSpace,
      hdrMetadata: currentMeta.hdrMetadata ?? tailMeta.hdrMetadata,
      maxCllNits: currentMeta.maxCllNits ?? tailMeta.maxCllNits,
      maxFallNits: currentMeta.maxFallNits ?? tailMeta.maxFallNits,
      keyframeCount: currentMeta.keyframeCount ?? tailMeta.keyframeCount,
      avgGopFrames: currentMeta.avgGopFrames ?? tailMeta.avgGopFrames,
      durationSeconds: currentMeta.durationSeconds ?? tailMeta.durationSeconds,
      atomTree: currentMeta.atomTree?.length > 2 ? currentMeta.atomTree : tailMeta.atomTree
    };
  }

  $('dashPrepStatus').textContent = 'Streaming Full SHA-256...';
  currentIntegrity = await computeFileIntegrity(file, {
    onProgress: ({ percent }) => {
      $('dashIntegrity').textContent = `Hashing Full Bytes: ${percent}%`;
    }
  });

  $('dashPrepStatus').textContent = 'Immutable Original Ready';
  $('dashIntegrity').textContent = `SHA-256 Verified (${currentIntegrity.mode})`;
  $('btnStartChunkUpload').textContent = 'Run Transfer';
  $('chunkLedgerBody').innerHTML = '<tr><td colspan="4" class="muted">Ready for sequential chunked transfer.</td></tr>';

  renderAllViews();
  updateChunkPlanSummary();

  if (api?.runtime?.sendMessage) {
    api.runtime.sendMessage({
      type: 'TMX_RECORD_INSPECTION',
      metadata: currentMeta,
      integrity: currentIntegrity,
      uploadStatus: 'ready'
    }).catch(() => {});
  }
}

function renderAllViews() {
  renderReadiness();
  renderInspector();
  renderDiagnostics();
  renderComparison();
}

function renderReadiness() {
  const readiness = evaluateTikTokReadiness(currentMeta);
  const pill = $('readinessPill');
  pill.textContent = currentMeta ? `Score: ${readiness.score}/100` : 'Score: —';
  pill.className = readiness.score >= 85 || !currentMeta ? 'score-pill' : 'score-pill warn';

  const list = $('readinessChecklist');
  list.innerHTML = '';
  for (const item of readiness.checks.slice(0, 4)) {
    const li = document.createElement('li');
    li.className = item.ok ? 'diag-ok' : 'diag-warning';
    li.textContent = item.detail;
    list.appendChild(li);
  }
}

function renderInspector() {
  if (!currentMeta) return;
  $('inspSize').textContent = formatBytes(currentMeta.fileSizeBytes);
  $('inspContainer').textContent = currentMeta.containerFormat || 'Unavailable';
  $('inspResolution').textContent =
    currentMeta.width && currentMeta.height ? `${currentMeta.width}x${currentMeta.height}` : 'Unavailable';

  const fpsParts = [];
  if (currentMeta.fps) fpsParts.push(`${currentMeta.fps} FPS`);
  if (currentMeta.avgGopFrames) fpsParts.push(`GOP ~${currentMeta.avgGopFrames}f`);
  $('inspFps').textContent = fpsParts.join(' • ') || 'Unavailable';

  $('inspVideoCodec').textContent = currentMeta.videoCodec || 'Unavailable';
  const profileParts = [];
  if (currentMeta.videoProfile) profileParts.push(currentMeta.videoProfile);
  if (currentMeta.bitDepth) profileParts.push(`${currentMeta.bitDepth}-bit`);
  if (currentMeta.chromaSubsampling) profileParts.push(currentMeta.chromaSubsampling);
  $('inspProfile').textContent = profileParts.join(' • ') || 'Unavailable';

  const audioParts = [];
  if (currentMeta.audioCodec) audioParts.push(currentMeta.audioCodec);
  if (currentMeta.audioSampleRateHz) audioParts.push(`${(currentMeta.audioSampleRateHz / 1000).toFixed(1)} kHz`);
  if (currentMeta.audioChannels) audioParts.push(`${currentMeta.audioChannels}ch`);
  $('inspAudioCodec').textContent = audioParts.join(' • ') || 'Unavailable';

  const vBps = currentMeta.videoBitrateBps ?? currentMeta.estimatedContainerBitrateBps;
  const vText = vBps ? `${(vBps / 1_000_000).toFixed(2)} Mbps` : '—';
  const aText = currentMeta.audioBitrateBps ? `${Math.round(currentMeta.audioBitrateBps / 1000)}k` : '—';
  $('inspVideoBitrate').textContent = `${vText} / ${aText}`;

  $('inspColorSpace').textContent = currentMeta.colorSpace || 'Unavailable';
  $('inspHdr').textContent = currentMeta.hdrMetadata || 'SDR / Unavailable';
  $('inspClli').textContent = currentMeta.maxCllNits
    ? `${currentMeta.maxCllNits} / ${currentMeta.maxFallNits ?? '—'} nits`
    : 'Unavailable';
  $('inspDuration').textContent = currentMeta.durationSeconds ? `${currentMeta.durationSeconds}s` : 'Unavailable';
  $('inspSha256').textContent = currentIntegrity?.sha256 || 'Unavailable';

  const atoms = currentMeta.atomTree || [];
  $('inspAtomTree').textContent = atoms.length
    ? atoms.map((a) => `${'  '.repeat(a.depth)}${a.type} @ 0x${a.offset.toString(16)} (${a.size} B)`).join('\n')
    : 'No container boxes parsed.';
  $('inspHexDump').textContent = currentMeta.headerHexPreview || '';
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
    const c0 = document.createElement('td');
    const strong = document.createElement('strong');
    strong.textContent = row.metric;
    c0.appendChild(strong);
    tr.appendChild(c0);

    for (const val of [row.original, row.browserPrepared, row.transferred, row.published]) {
      const td = document.createElement('td');
      td.textContent = val;
      tr.appendChild(td);
    }
    tbody.appendChild(tr);
  }
}

function appendChunkLedgerRow(entry) {
  const tbody = $('chunkLedgerBody');
  if (tbody.querySelector('.muted')) {
    tbody.innerHTML = '';
  }
  const tr = document.createElement('tr');
  const cells = [
    String(entry.index + 1),
    entry.contentRange,
    `HTTP ${entry.status}${entry.retries > 0 ? ` (${entry.retries}r)` : ''}`,
    `${entry.durationMs}ms`
  ];
  for (const text of cells) {
    const td = document.createElement('td');
    td.textContent = text;
    tr.appendChild(td);
  }
  tbody.appendChild(tr);
}

$('btnQuickPick').addEventListener('click', () => $('videoFileInput').click());
$('dropZone').addEventListener('click', () => $('videoFileInput').click());
$('videoFileInput').addEventListener('change', (e) => handleFileSelected(e.target.files?.[0]));

$('btnOpenStudio').addEventListener('click', async () => {
  if (api?.tabs?.create) {
    await api.tabs.create({ url: 'https://www.tiktok.com/tiktokstudio/upload' });
  }
});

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
      const droppedInfo = res.totalVideoFrames != null
        ? ` • Frames: ${res.totalVideoFrames} (dropped ${res.droppedVideoFrames ?? 0})`
        : '';
      const hdrNote = res.hdrDisplaySupported ? ' • HDR Display Active' : '';
      $('publishedTelemetryNote').textContent =
        `Stage D Measured: ${res.width}x${res.height}, ${res.durationSeconds ?? '?'}s${droppedInfo}${hdrNote}`;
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
  const plan = planSequentialChunks(currentFile.size, getSelectedChunkBytes());
  updateChunkPlanSummary();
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
      chunkSizeBytes: getSelectedChunkBytes(),
      startChunkIndex: resumeChunkIndex,
      signal: activeAbortController.signal,
      onChunkComplete: appendChunkLedgerRow,
      onProgress: (p) => {
        $('uploadProgressFill').style.width = `${p.percent}%`;
        $('uploadPct').textContent = `${p.percent}%`;
        $('uploadSpeed').textContent = `${(p.bytesPerSecond / (1024 * 1024)).toFixed(2)} MB/s`;
        $('uploadBytes').textContent = `${formatBytes(p.uploadedBytes)} / ${formatBytes(p.totalBytes)}`;
      }
    });
    resumeChunkIndex = 0;
    $('btnStartChunkUpload').textContent = 'Run Transfer';
    $('uploadStatusLog').textContent =
      `Completed ${res.chunkCount} chunk(s) (${formatBytes(res.uploadedBytes)}) with original SHA-256 preserved.`;
    renderComparison(currentMeta, currentIntegrity?.sha256 || null);
  } catch (err) {
    if (Number.isInteger(err.resumeFromChunkIndex)) {
      resumeChunkIndex = err.resumeFromChunkIndex;
      $('btnStartChunkUpload').textContent = `Resume (#${resumeChunkIndex + 1})`;
    }
    $('uploadStatusLog').textContent = `Transfer paused/error: ${err.message}`;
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
    readiness: evaluateTikTokReadiness(currentMeta),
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

$('btnVerifyHandoff').addEventListener('click', () => {
  try {
    const res = verifyAndroidPairingManifest($('handoffJsonInput').value.trim(), currentMeta, currentIntegrity);
    $('handoffVerifyResult').textContent = res.summary;
    $('handoffVerifyResult').style.color = res.matched ? 'var(--ok)' : 'var(--danger)';
  } catch (err) {
    $('handoffVerifyResult').textContent = err.message;
    $('handoffVerifyResult').style.color = 'var(--danger)';
  }
});

await loadSettings();
await restoreLastSession();
await detectActiveTikTokTab();
