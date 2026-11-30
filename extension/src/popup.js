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
  validateLargeFileFeasibility,
  verifyAndroidPairingManifest
} from './bridge-engine.js';
import {
  buildRedactedDiagnosticReport,
  probeRuntimeCapabilities,
  sanitizeUrlForLogs
} from './diagnostics-engine.js';
import {
  CUSTOM_DEFAULTS,
  PROCESSING_MODES,
  PROCESSING_MODE_LABELS,
  buildFfmpegArguments,
  executeLocalProcessing,
  probeFfmpegAvailability,
  validateProcessingRequest
} from './ffmpeg-bridge.js';

const api = globalThis.browser ?? globalThis.chrome;
const $ = (id) => document.getElementById(id);

let currentFile = null;
let currentMeta = null;
let currentIntegrity = null;
let publishedMeta = null;
let currentSettings = { ...DEFAULT_SETTINGS };
let capabilities = null;
let ffmpegProbe = null;
let bgState = null;
let processingHistory = [];
let activeAbortController = null;
let resumeChunkIndex = 0;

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

function queryActiveTab() {
  return new Promise((resolve) => {
    if (!api?.tabs?.query) return resolve(null);
    try {
      const maybe = api.tabs.query({ active: true, currentWindow: true }, (tabs) => {
        if (api.runtime?.lastError) resolve(null);
        else resolve(tabs?.[0] || null);
      });
      if (maybe && typeof maybe.then === 'function') {
        maybe.then((tabs) => resolve(tabs?.[0] || null)).catch(() => resolve(null));
      }
    } catch {
      resolve(null);
    }
  });
}

function sendTabMessage(tabId, message) {
  return new Promise((resolve) => {
    if (!api?.tabs?.sendMessage || tabId == null) return resolve(null);
    try {
      const maybe = api.tabs.sendMessage(tabId, message, (res) => {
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

function getCustomOptions() {
  return {
    resolution: $('customResolution')?.value || CUSTOM_DEFAULTS.resolution,
    fps: Number($('customFps')?.value || CUSTOM_DEFAULTS.fps),
    bitrateMbps: Number($('customBitrateMbps')?.value || CUSTOM_DEFAULTS.bitrateMbps),
    codec: $('customCodec')?.value || CUSTOM_DEFAULTS.codec,
    audioBitrateKbps: Number($('customAudioKbps')?.value || CUSTOM_DEFAULTS.audioBitrateKbps),
    container: $('customContainer')?.value || CUSTOM_DEFAULTS.container
  };
}

function getSelectedChunkBytes() {
  const mb = Number($('uploadChunkSizeMb')?.value || 10);
  return mb * 1024 * 1024;
}

function applySettingsToUi(settings) {
  currentSettings = { ...DEFAULT_SETTINGS, ...(settings || {}) };
  $('setAutoInspect').checked = currentSettings.autoInspect !== false;
  $('setPreserveBytes').checked = currentSettings.preserveOriginalBytes !== false;
  $('setDisableRecompress').checked = currentSettings.disableUnnecessaryRecompression !== false;
  $('setWarnConversion').checked = currentSettings.warnBeforeConversion !== false;
  $('setDetailedDiag').checked = currentSettings.detailedDiagnostics !== false;
  $('setShowPageHud').checked = currentSettings.showPageGuardHud !== false;
  $('uploadChunkSizeMb').value = String(currentSettings.preferredChunkSizeMb || 10);
  $('processingModeSelect').value = currentSettings.processingMode || PROCESSING_MODES.ORIGINAL_PRESERVATION;
  $('setThemeAccent').value = currentSettings.themeAccent || 'obsidian-violet';
  document.body.setAttribute('data-theme', currentSettings.themeAccent || 'obsidian-violet');
  updateProcessingModeUi();
}

async function saveSettings() {
  currentSettings = {
    ...currentSettings,
    autoInspect: $('setAutoInspect').checked,
    preserveOriginalBytes: $('setPreserveBytes').checked,
    disableUnnecessaryRecompression: $('setDisableRecompress').checked,
    warnBeforeConversion: $('setWarnConversion').checked,
    detailedDiagnostics: $('setDetailedDiag').checked,
    showPageGuardHud: $('setShowPageHud').checked,
    preferredChunkSizeMb: Number($('uploadChunkSizeMb').value || 10),
    processingMode: $('processingModeSelect').value || PROCESSING_MODES.ORIGINAL_PRESERVATION,
    themeAccent: $('setThemeAccent').value || 'obsidian-violet'
  };
  document.body.setAttribute('data-theme', currentSettings.themeAccent);
  await sendBg({ type: 'TMX_UPDATE_SETTINGS', settings: currentSettings });
  updateProcessingModeUi();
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
  'uploadChunkSizeMb',
  'processingModeSelect'
].forEach((id) => $(id)?.addEventListener('change', saveSettings));

['customResolution', 'customFps', 'customBitrateMbps', 'customCodec', 'customAudioKbps', 'customContainer']
  .forEach((id) => $(id)?.addEventListener('change', updateProcessingModeUi));

function updateProcessingModeUi() {
  const mode = $('processingModeSelect').value || PROCESSING_MODES.ORIGINAL_PRESERVATION;
  const info = PROCESSING_MODE_LABELS[mode] || PROCESSING_MODE_LABELS[PROCESSING_MODES.ORIGINAL_PRESERVATION];
  $('modeDescriptionNote').textContent = info.summary;
  $('dashActiveMode').textContent = info.title.split('—')[0].trim();
  $('customFfmpegControls').classList.toggle('hidden', mode !== PROCESSING_MODES.CUSTOM);

  const args = buildFfmpegArguments(mode, currentMeta, getCustomOptions());
  $('ffmpegCliPreview').textContent = mode === PROCESSING_MODES.ORIGINAL_PRESERVATION
    ? '# Mode 1: Original Preservation — bit-exact File pass-through (zero transcode).'
    : `ffmpeg ${args.join(' ')}`;

  const showFallback = mode !== PROCESSING_MODES.ORIGINAL_PRESERVATION && !ffmpegProbe?.available;
  $('btnFallbackMode1').classList.toggle('hidden', !showFallback);
}

async function detectActiveTikTokTab(manualRescan = false) {
  const tab = await queryActiveTab();
  if (!tab?.url) {
    $('dashTikTokPage').textContent = 'No active tab';
    $('connectionPill').textContent = 'STANDBY';
    $('connectionPill').className = 'status-pill warn';
    return;
  }

  const isExactRoute = /^https:\/\/(www\.)?tiktok\.com\/tiktokstudio\/upload\/?(\?.*)?$/i.test(tab.url);
  const isTikTokDomain = /^https:\/\/([^/]+\.)?tiktok\.com\//i.test(tab.url);

  if (!isTikTokDomain) {
    $('dashTikTokPage').textContent = 'Not on TikTok';
    $('dashDesktopMode').textContent = capabilities?.environment?.isDesktopUa ? 'Desktop UA' : 'Mobile UA';
    $('connectionPill').textContent = 'IDLE';
    $('connectionPill').className = 'status-pill warn';
    return;
  }

  const ping = await sendTabMessage(tab.id, {
    type: manualRescan ? 'TMX_RESCAN_UPLOADER' : 'TMX_PING_PAGE'
  });

  if (ping?.isUploadRoute || isExactRoute) {
    $('dashTikTokPage').textContent = ping?.hasFileInput
      ? `/tiktokstudio/upload (${ping.inputCount || 1} input)`
      : '/tiktokstudio/upload (scanning)';
    $('connectionPill').textContent = ping?.hasFileInput ? 'BRIDGE READY' : 'STUDIO TAB';
    $('connectionPill').className = 'status-pill';
  } else {
    $('dashTikTokPage').textContent = 'tiktok.com (non-upload route)';
    $('connectionPill').textContent = 'INACTIVE ROUTE';
    $('connectionPill').className = 'status-pill warn';
  }

  $('dashDesktopMode').textContent = ping?.isDesktopMode
    ? 'Desktop UA Active'
    : 'Mobile UA (Enable Desktop site)';

  if (ping?.attachedFileName && !currentFile) {
    $('dashSelectedFile').textContent = `${ping.attachedFileName} (${formatBytes(ping.attachedFileSize || 0)})`;
    if (ping.lastVerifiedHash) {
      $('dashIntegrity').textContent = `Page SHA-256: ${ping.lastVerifiedHash.slice(0, 12)}...`;
    }
  }
}

async function refreshBackgroundSession() {
  bgState = await sendBg({ type: 'TMX_GET_SESSION' });
  if (!bgState?.ok) return;
  applySettingsToUi(bgState.settings);

  const s = bgState.session;
  if (s?.lastInspection && !currentMeta) {
    currentMeta = s.lastInspection;
    currentIntegrity = s.lastIntegrity || null;
    $('dashSelectedFile').textContent = `${currentMeta.fileName || 'Previous File'} (${formatBytes(currentMeta.fileSizeBytes)})`;
    if (currentIntegrity?.sha256) {
      $('dashIntegrity').textContent = `SHA-256 Verified (${currentIntegrity.mode})`;
    }
    renderAllViews();
  } else if (s?.transferredFileInfo && !currentFile) {
    const info = s.transferredFileInfo;
    $('dashSelectedFile').textContent = `${info.name} (${formatBytes(info.size || 0)})`;
    if (s.lastIntegrity?.sha256) {
      $('dashIntegrity').textContent = `Page SHA-256: ${s.lastIntegrity.sha256.slice(0, 12)}...`;
      $('inspSha256').textContent = s.lastIntegrity.sha256;
    }
  }

  // Resume check from interrupted jobs
  const interrupted = (bgState.jobs || []).find((j) => j.status === 'interrupted');
  if (interrupted && interrupted.nextChunkIndex > 0) {
    resumeChunkIndex = interrupted.nextChunkIndex;
    $('btnStartChunkUpload').textContent = `Resume (#${resumeChunkIndex + 1})`;
    $('uploadStatusLog').textContent =
      `Recovered interrupted job for ${interrupted.fileName} at chunk #${resumeChunkIndex + 1}. Re-select the same file and tap Resume.`;
  }

  renderActivityFeed();
  renderErrorLedger();
}

async function runCapabilityAndFfmpegProbe() {
  capabilities = await probeRuntimeCapabilities({ api });
  ffmpegProbe = await probeFfmpegAvailability({ capabilities });

  $('dashBrowserEnv').textContent = capabilities.environment.browserName;
  $('diagBrowserName').textContent = `${capabilities.environment.browserName} (${capabilities.environment.engine})`;
  $('diagBgMode').textContent = `MV${capabilities.environment.manifestVersion || '?'} • ${capabilities.environment.backgroundMode}`;
  $('diagDataTransfer').textContent = capabilities.apis.dataTransferAttach ? 'Supported (R1)' : 'Unavailable';
  $('diagSliceCrypto').textContent = `${capabilities.apis.fileSlice ? 'Slice' : 'No'} / ${capabilities.apis.webCryptoSha256 ? 'SHA-256' : 'Fallback'}`;
  $('diagWasmSab').textContent = `${capabilities.apis.webAssembly ? 'WASM' : 'No'} / ${capabilities.apis.sharedArrayBuffer ? 'SAB' : 'No COI'}`;
  $('diagStorageQuota').textContent = capabilities.storageEstimate?.freeBytes != null
    ? formatBytes(capabilities.storageEstimate.freeBytes)
    : 'Unavailable';

  const limList = $('compatLimitationsList');
  limList.innerHTML = '';
  if (!capabilities.limitations.length) {
    const li = document.createElement('li');
    li.className = 'diag-ok';
    li.textContent = 'All core Mode 1 preservation & File.slice() APIs are supported.';
    limList.appendChild(li);
  } else {
    for (const lim of capabilities.limitations) {
      const li = document.createElement('li');
      li.className = 'diag-warning';
      li.textContent = lim;
      limList.appendChild(li);
    }
  }

  const ffPill = $('ffmpegStatusPill');
  ffPill.textContent = ffmpegProbe.available ? 'Local WASM Ready' : 'Not Bundled (Mode 1)';
  ffPill.className = ffmpegProbe.available ? 'score-pill' : 'score-pill warn';
  $('processingStatusLog').textContent = `${ffmpegProbe.reason} Safe WASM RAM ceiling: ${formatBytes(ffmpegProbe.safeMaxFileBytes)}.`;
  updateProcessingModeUi();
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
  $('dashIntegrity').textContent = 'Inspecting Binary Atoms...';

  const keepalive = api?.runtime?.connect ? api.runtime.connect({ name: 'tmx-keepalive' }) : null;
  try {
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
        aspectRatio: currentMeta.aspectRatio ?? tailMeta.aspectRatio,
        rotationDegrees: currentMeta.rotationDegrees ?? tailMeta.rotationDegrees,
        fps: currentMeta.fps ?? tailMeta.fps,
        isVfr: currentMeta.isVfr ?? tailMeta.isVfr,
        videoCodec: currentMeta.videoCodec ?? tailMeta.videoCodec,
        videoProfile: currentMeta.videoProfile ?? tailMeta.videoProfile,
        bitDepth: currentMeta.bitDepth ?? tailMeta.bitDepth,
        chromaSubsampling: currentMeta.chromaSubsampling ?? tailMeta.chromaSubsampling,
        pixelFormat: currentMeta.pixelFormat ?? tailMeta.pixelFormat,
        audioPresent: currentMeta.audioPresent || tailMeta.audioPresent,
        audioCodec: currentMeta.audioCodec ?? tailMeta.audioCodec,
        audioSampleRateHz: currentMeta.audioSampleRateHz ?? tailMeta.audioSampleRateHz,
        audioChannels: currentMeta.audioChannels ?? tailMeta.audioChannels,
        videoBitrateBps: currentMeta.videoBitrateBps ?? tailMeta.videoBitrateBps,
        audioBitrateBps: currentMeta.audioBitrateBps ?? tailMeta.audioBitrateBps,
        colorPrimaries: currentMeta.colorPrimaries ?? tailMeta.colorPrimaries,
        transferCharacteristics: currentMeta.transferCharacteristics ?? tailMeta.transferCharacteristics,
        matrixCoefficients: currentMeta.matrixCoefficients ?? tailMeta.matrixCoefficients,
        colorSpace: currentMeta.colorSpace ?? tailMeta.colorSpace,
        hdr10Detected: currentMeta.hdr10Detected || tailMeta.hdr10Detected,
        hdrMetadata: currentMeta.hdrMetadata ?? tailMeta.hdrMetadata,
        masteringDisplayLuminance: currentMeta.masteringDisplayLuminance ?? tailMeta.masteringDisplayLuminance,
        dolbyVisionDetected: currentMeta.dolbyVisionDetected || tailMeta.dolbyVisionDetected,
        dolbyVisionProfile: currentMeta.dolbyVisionProfile ?? tailMeta.dolbyVisionProfile,
        maxCllNits: currentMeta.maxCllNits ?? tailMeta.maxCllNits,
        maxFallNits: currentMeta.maxFallNits ?? tailMeta.maxFallNits,
        keyframeCount: currentMeta.keyframeCount ?? tailMeta.keyframeCount,
        avgGopFrames: currentMeta.avgGopFrames ?? tailMeta.avgGopFrames,
        durationSeconds: currentMeta.durationSeconds ?? tailMeta.durationSeconds,
        atomTree: currentMeta.atomTree?.length > 2 ? currentMeta.atomTree : tailMeta.atomTree
      };
    }

    currentIntegrity = await computeFileIntegrity(file, {
      onProgress: ({ percent }) => {
        $('dashIntegrity').textContent = `Hashing (4 MB Slice): ${percent}%`;
      }
    });

    $('dashIntegrity').textContent = `SHA-256 Verified (${currentIntegrity.mode})`;
    $('btnStartChunkUpload').textContent = 'Run Transfer';
    $('chunkLedgerBody').innerHTML = '<tr><td colspan="4" class="muted">Ready for sequential chunked transfer.</td></tr>';

    processingHistory.unshift({
      mode: currentSettings.processingMode || PROCESSING_MODES.ORIGINAL_PRESERVATION,
      timestamp: new Date().toISOString(),
      originalSize: file.size,
      processedSize: file.size,
      operation: 'Original Inspection & Hash Lock'
    });

    const readiness = evaluateTikTokReadiness(currentMeta);
    const feasibility = validateLargeFileFeasibility(file.size, capabilities, ffmpegProbe);
    $('largeFileBanner').textContent = feasibility.blockers[0]
      || feasibility.warnings[0]
      || `Ready: ${formatBytes(file.size)} within 4 GB TikTok API cap & 20 GB File.slice() streaming target.`;

    renderAllViews();
    updateChunkPlanSummary();
    updateProcessingModeUi();

    await sendBg({
      type: 'TMX_RECORD_INSPECTION',
      metadata: currentMeta,
      integrity: currentIntegrity,
      readiness,
      mode: currentSettings.processingMode,
      uploadStatus: 'ready'
    });
    await refreshBackgroundSession();
  } finally {
    try { keepalive?.disconnect(); } catch { /* ignore */ }
  }
}

function renderAllViews() {
  renderReadiness();
  renderInspector();
  renderDiagnostics();
  renderComparison();
  renderActivityFeed();
  renderErrorLedger();
}

function renderReadiness() {
  const readiness = evaluateTikTokReadiness(currentMeta);
  const pill = $('readinessPill');
  pill.textContent = currentMeta ? `Score: ${readiness.score}/100` : 'Score: —';
  pill.className = readiness.score >= 85 || !currentMeta ? 'score-pill' : 'score-pill warn';

  const list = $('readinessChecklist');
  list.innerHTML = '';
  for (const item of readiness.checks.slice(0, 5)) {
    const li = document.createElement('li');
    li.className = item.ok ? 'diag-ok' : 'diag-warning';
    li.textContent = item.detail;
    list.appendChild(li);
  }
}

function renderInspector() {
  if (!currentMeta) return;
  $('inspFileName').textContent = currentMeta.fileName || 'Unavailable';
  $('inspSize').textContent = `${formatBytes(currentMeta.fileSizeBytes)} (${currentMeta.fileSizeBytes} B)`;
  $('inspContainer').textContent = currentMeta.containerFormat || 'Unavailable';
  $('inspMime').textContent = currentMeta.mimeType || 'Unavailable';

  const resStr = currentMeta.width && currentMeta.height ? `${currentMeta.width}×${currentMeta.height}` : 'Unavailable';
  $('inspResolution').textContent = currentMeta.aspectRatio ? `${resStr} • ${currentMeta.aspectRatio}` : resStr;
  $('inspRotation').textContent = currentMeta.rotationDegrees != null ? `${currentMeta.rotationDegrees}°` : 'Unavailable';

  const fpsParts = [];
  if (currentMeta.fps) fpsParts.push(`${currentMeta.fps} FPS`);
  if (currentMeta.isVfr === true) fpsParts.push('VFR');
  else if (currentMeta.isVfr === false) fpsParts.push('CFR');
  if (currentMeta.avgGopFrames) fpsParts.push(`GOP ~${currentMeta.avgGopFrames}f`);
  $('inspFps').textContent = fpsParts.join(' • ') || 'Unavailable';
  $('inspDuration').textContent = currentMeta.durationSeconds ? `${currentMeta.durationSeconds}s` : 'Unavailable';

  $('inspVideoCodec').textContent = currentMeta.videoCodec || 'Unavailable';
  const profileParts = [];
  if (currentMeta.videoProfile) profileParts.push(currentMeta.videoProfile);
  if (currentMeta.bitDepth) profileParts.push(`${currentMeta.bitDepth}-bit`);
  if (currentMeta.chromaSubsampling) profileParts.push(currentMeta.chromaSubsampling);
  $('inspProfile').textContent = profileParts.join(' • ') || 'Unavailable';
  $('inspPixelFormat').textContent = currentMeta.pixelFormat || 'Unavailable';

  const vBps = currentMeta.videoBitrateBps ?? currentMeta.estimatedContainerBitrateBps;
  const vText = vBps ? `${(vBps / 1_000_000).toFixed(2)} Mbps` : 'Unavailable';
  const aText = currentMeta.audioBitrateBps ? `${Math.round(currentMeta.audioBitrateBps / 1000)}k` : '—';
  $('inspVideoBitrate').textContent = `${vText} / ${aText}`;

  $('inspColorPrimaries').textContent = currentMeta.colorPrimaries || 'Unavailable';
  const tmParts = [currentMeta.transferCharacteristics, currentMeta.matrixCoefficients].filter(Boolean);
  $('inspTransferMatrix').textContent = tmParts.length ? tmParts.join(' / ') : 'Unavailable';
  $('inspHdr').textContent = currentMeta.hdrMetadata || (currentMeta.hdr10Detected ? 'HDR10' : 'SDR / Unavailable');

  const clliParts = [];
  if (currentMeta.maxCllNits) clliParts.push(`${currentMeta.maxCllNits}/${currentMeta.maxFallNits ?? '—'} nits`);
  if (currentMeta.masteringDisplayLuminance) clliParts.push(currentMeta.masteringDisplayLuminance);
  $('inspClli').textContent = clliParts.join(' • ') || 'Unavailable';

  if (currentMeta.audioPresent) {
    const audioParts = [];
    if (currentMeta.audioCodec) audioParts.push(currentMeta.audioCodec);
    if (currentMeta.audioSampleRateHz) audioParts.push(`${(currentMeta.audioSampleRateHz / 1000).toFixed(1)} kHz`);
    if (currentMeta.audioChannels) audioParts.push(`${currentMeta.audioChannels}ch`);
    $('inspAudioCodec').textContent = audioParts.join(' • ') || 'Audio track present';
  } else {
    $('inspAudioCodec').textContent = 'No audio track detected';
  }

  $('inspSizeDelta').textContent = `${formatBytes(currentMeta.fileSizeBytes)} → ${formatBytes(currentMeta.fileSizeBytes)} (0 B delta)`;
  $('inspSha256').textContent = currentIntegrity?.sha256 || 'Unavailable';

  $('inspHistoryPre').textContent = processingHistory.length
    ? processingHistory.map((h) => `${h.timestamp} • ${h.operation} (${formatBytes(h.originalSize)} → ${formatBytes(h.processedSize)})`).join('\n')
    : 'No processing history yet.';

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

function renderActivityFeed() {
  const list = $('dashActivityList');
  if (!list) return;
  const acts = bgState?.activity || [];
  list.innerHTML = '';
  if (!acts.length) {
    const li = document.createElement('li');
    li.className = 'muted';
    li.textContent = 'No activity recorded yet.';
    list.appendChild(li);
    return;
  }
  for (const a of acts.slice(0, 6)) {
    const li = document.createElement('li');
    li.className = a.level === 'error' ? 'diag-error' : a.level === 'warning' ? 'diag-warning' : '';
    li.textContent = `${a.timestamp?.slice(11, 19) || ''} [${a.component}] ${a.message}`;
    list.appendChild(li);
  }
}

function renderErrorLedger() {
  const list = $('structuredErrorList');
  if (!list) return;
  const errors = bgState?.errors || [];
  list.innerHTML = '';
  if (!errors.length) {
    const li = document.createElement('li');
    li.className = 'diag-ok';
    li.textContent = 'No recorded runtime errors.';
    list.appendChild(li);
    return;
  }
  for (const err of errors.slice(0, 12)) {
    const li = document.createElement('li');
    li.className = 'diag-error';
    li.textContent = `[${err.code}] (${err.component}) ${err.detail || err.cause} → ${err.solution}`;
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
$('dropZone').addEventListener('keydown', (e) => {
  if (e.key === 'Enter' || e.key === ' ') $('videoFileInput').click();
});
$('videoFileInput').addEventListener('change', (e) => handleFileSelected(e.target.files?.[0]));

$('btnOpenStudio').addEventListener('click', () => {
  if (api?.tabs?.create) api.tabs.create({ url: 'https://www.tiktok.com/tiktokstudio/upload' });
});

$('btnRescanTab').addEventListener('click', () => detectActiveTikTokTab(true));

const openDiagPage = () => {
  const url = api?.runtime?.getURL ? api.runtime.getURL('diagnostics.html') : 'diagnostics.html';
  if (api?.tabs?.create) api.tabs.create({ url });
  else window.open(url, '_blank');
};
$('btnOpenDiagFromDash').addEventListener('click', openDiagPage);
$('btnOpenFullDiagnostics').addEventListener('click', openDiagPage);

$('btnInspectPublished').addEventListener('click', async () => {
  const tab = await queryActiveTab();
  if (!tab?.id) return;
  const res = await sendTabMessage(tab.id, { type: 'TMX_INSPECT_PUBLISHED_VIDEO' });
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
    $('publishedTelemetryNote').textContent = 'No active <video> element found on current TikTok tab.';
  }
});

$('btnValidateProcessing').addEventListener('click', async () => {
  const mode = $('processingModeSelect').value || PROCESSING_MODES.ORIGINAL_PRESERVATION;
  const validation = validateProcessingRequest({
    mode,
    sourceMeta: currentMeta,
    customOptions: getCustomOptions(),
    ffmpegProbe,
    capabilities
  });

  if (!validation.ok) {
    $('processingStatusLog').textContent = `[${validation.error.code}] ${validation.error.detail} ${validation.error.solution}`;
    $('btnFallbackMode1').classList.remove('hidden');
    await sendBg({ type: 'TMX_RECORD_ERROR', error: validation.error });
    await refreshBackgroundSession();
    return;
  }

  if (mode === PROCESSING_MODES.ORIGINAL_PRESERVATION && currentFile) {
    const res = await executeLocalProcessing({
      file: currentFile,
      mode,
      sourceMeta: currentMeta,
      sourceIntegrity: currentIntegrity,
      ffmpegProbe,
      capabilities
    });
    if (res.completed) {
      $('processingStatusLog').textContent = `Mode 1 verified: 100% original bytes (${formatBytes(res.processedSizeBytes)}).`;
    }
  } else {
    $('processingStatusLog').textContent = `Validation passed: ${validation.warnings[0] || 'Ready.'}`;
  }
});

$('btnFallbackMode1').addEventListener('click', async () => {
  $('processingModeSelect').value = PROCESSING_MODES.ORIGINAL_PRESERVATION;
  await saveSettings();
  $('processingStatusLog').textContent = 'Switched safely back to Mode 1 — Original Preservation.';
  $('btnFallbackMode1').classList.add('hidden');
});

$('btnVerifyChunkPlan').addEventListener('click', () => {
  if (!currentFile) {
    $('uploadStatusLog').textContent = 'Select a video file first to compute sequential chunk ranges.';
    return;
  }
  const plan = planSequentialChunks(currentFile.size, getSelectedChunkBytes());
  updateChunkPlanSummary();
  $('uploadStatusLog').textContent =
    `Verified ${plan.chunkCount} chunk(s) × ${formatBytes(plan.chunkSizeBytes)} • First Content-Range: ${plan.chunks[0].contentRange}`;
});

$('btnStartChunkUpload').addEventListener('click', async () => {
  if (!currentFile) {
    $('uploadStatusLog').textContent = 'Select an original video file before starting transfer.';
    return;
  }
  const endpoint = $('uploadEndpointInput').value.trim();
  if (!endpoint) {
    $('uploadStatusLog').textContent =
      'Enter an official TikTok Content Posting API HTTPS upload URL to send chunks, or use the in-page HUD on /tiktokstudio/upload to attach your verified original file.';
    return;
  }

  const plan = planSequentialChunks(currentFile.size, getSelectedChunkBytes());
  const jobId = `up_${currentFile.name}_${currentFile.size}`;
  activeAbortController = new AbortController();
  $('btnCancelUpload').disabled = false;
  $('btnStartChunkUpload').disabled = true;
  const keepalive = api?.runtime?.connect ? api.runtime.connect({ name: 'tmx-keepalive' }) : null;

  await sendBg({
    type: 'TMX_UPSERT_JOB',
    job: {
      id: jobId,
      fileName: currentFile.name,
      byteLength: currentFile.size,
      sha256: currentIntegrity?.sha256 || null,
      mode: currentSettings.processingMode,
      status: 'uploading',
      chunkCount: plan.chunkCount,
      nextChunkIndex: resumeChunkIndex,
      endpointLabel: sanitizeUrlForLogs(endpoint)
    }
  });

  try {
    const res = await executeChunkedUpload({
      file: currentFile,
      uploadUrl: endpoint,
      chunkSizeBytes: getSelectedChunkBytes(),
      startChunkIndex: resumeChunkIndex,
      signal: activeAbortController.signal,
      onChunkComplete: async (entry) => {
        appendChunkLedgerRow(entry);
        await sendBg({
          type: 'TMX_UPSERT_JOB',
          job: {
            id: jobId,
            status: 'uploading',
            nextChunkIndex: entry.index + 1,
            chunkCount: plan.chunkCount
          }
        });
      },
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
    await sendBg({
      type: 'TMX_UPSERT_JOB',
      job: { id: jobId, status: 'completed', nextChunkIndex: res.chunkCount, chunkCount: res.chunkCount }
    });
    renderComparison(currentMeta, currentIntegrity?.sha256 || null);
  } catch (err) {
    if (Number.isInteger(err.resumeFromChunkIndex)) {
      resumeChunkIndex = err.resumeFromChunkIndex;
      $('btnStartChunkUpload').textContent = `Resume (#${resumeChunkIndex + 1})`;
    }
    $('uploadStatusLog').textContent = `Transfer paused/error: ${err.message}`;
    await sendBg({
      type: 'TMX_UPSERT_JOB',
      job: {
        id: jobId,
        status: 'paused',
        nextChunkIndex: resumeChunkIndex,
        errorCode: err.errorCode || 'UPLOAD_INTERRUPTED'
      }
    });
    await sendBg({
      type: 'TMX_RECORD_ERROR',
      error: {
        component: 'upload',
        code: err.errorCode || 'UPLOAD_INTERRUPTED',
        operation: 'executeChunkedUpload',
        detail: err.message
      }
    });
  } finally {
    try { keepalive?.disconnect(); } catch { /* ignore */ }
    $('btnCancelUpload').disabled = true;
    $('btnStartChunkUpload').disabled = false;
    activeAbortController = null;
    await refreshBackgroundSession();
  }
});

$('btnCancelUpload').addEventListener('click', () => {
  activeAbortController?.abort();
});

function buildCurrentReport() {
  return buildRedactedDiagnosticReport({
    capabilities,
    ffmpegStatus: ffmpegProbe,
    session: bgState?.session || null,
    jobs: bgState?.jobs || [],
    errors: bgState?.errors || [],
    metadata: currentMeta,
    integrity: currentIntegrity,
    readiness: evaluateTikTokReadiness(currentMeta),
    pageDiagnostics: bgState?.session?.pageDiagnostics || null
  });
}

$('btnCopyReport').addEventListener('click', async () => {
  const report = buildCurrentReport();
  try {
    await navigator.clipboard.writeText(JSON.stringify(report, null, 2));
    $('diagActionFeedback').textContent = 'Copied redacted diagnostic JSON to clipboard.';
  } catch {
    $('diagActionFeedback').textContent = 'Clipboard denied by browser; use Export JSON instead.';
  }
});

$('btnExportReport').addEventListener('click', () => {
  const report = buildCurrentReport();
  const blob = new Blob([JSON.stringify(report, null, 2)], { type: 'application/json' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = `tmx-tiktok-bridge-report-${Date.now()}.json`;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
  $('diagActionFeedback').textContent = 'Exported redacted diagnostic JSON.';
});

$('btnClearData').addEventListener('click', async () => {
  await sendBg({ type: 'TMX_CLEAR_DATA', resetSettings: false });
  currentFile = null;
  currentMeta = null;
  currentIntegrity = null;
  publishedMeta = null;
  processingHistory = [];
  resumeChunkIndex = 0;
  $('dashSelectedFile').textContent = 'None';
  $('dashIntegrity').textContent = 'Unverified';
  $('inspSha256').textContent = 'Not computed yet';
  $('diagActionFeedback').textContent = 'Cleared all local inspection data, jobs, activity logs, and error records.';
  await refreshBackgroundSession();
  renderAllViews();
});

$('btnVerifyHandoff').addEventListener('click', async () => {
  try {
    const res = verifyAndroidPairingManifest($('handoffJsonInput').value.trim(), currentMeta, currentIntegrity);
    $('handoffVerifyResult').textContent = res.summary;
    $('handoffVerifyResult').style.color = res.matched ? 'var(--ok)' : 'var(--danger)';
  } catch (err) {
    $('handoffVerifyResult').textContent = err.message;
    $('handoffVerifyResult').style.color = 'var(--danger)';
  }
});

await runCapabilityAndFfmpegProbe();
await refreshBackgroundSession();
await detectActiveTikTokTab(false);
