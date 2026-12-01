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
  executeContainerBypassRemuxPipeline,
  executeLocalProcessing,
  forgeMp4ContainerInBrowser,
  probeFfmpegAvailability,
  validateProcessingRequest
} from './ffmpeg-bridge.js';
import {
  probeWebCodecsCapabilityMatrix,
  resolveTargetDimensions,
  transcodeVideoWithWebCodecs
} from './webcodecs-engine.js';
import {
  buildPythonCliSnippet,
  probePythonCompanion,
  remuxViaPythonCompanion,
  transcodeViaPythonCompanion
} from './python-bridge.js';
import {
  inspectIsobmffFastStartAndConsistency
} from './mp4-muxer.js';
import {
  ANDROID_BRIDGE_URL_STORAGE_KEY,
  fetchAndroidBridgeQueue,
  fetchAndroidDeviceTelemetry,
  parseAndroidBridgeUrl,
  postFeedbackToAndroidBridge,
  probeAndroidBridge,
  pullVideoFromAndroidBridge,
  sanitizeBridgeUrlForDisplay
} from './android-bridge-client.js';

const api = globalThis.browser ?? globalThis.chrome;
const $ = (id) => document.getElementById(id);

let currentFile = null;
let preparedFile = null;
let currentMeta = null;
let preparedMeta = null;
let preparedHash = null;
let currentIntegrity = null;
let transferredMeta = null;
let publishedMeta = null;
let currentSettings = { ...DEFAULT_SETTINGS };
let capabilities = null;
let ffmpegProbe = null;
let pythonProbe = null;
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
  if (currentSettings.mobileLiteMode) return;
  document.documentElement.style.setProperty('--mx', `${e.clientX}px`);
  document.documentElement.style.setProperty('--my', `${e.clientY}px`);
}, { passive: true });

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
  const exactBitrate = Number($('customBitrateExact')?.value || 0);
  const presetBitrate = Number($('customBitrateMbps')?.value || CUSTOM_DEFAULTS.bitrateMbps);
  const bitrateMbps = exactBitrate >= 1 && exactBitrate <= 300 ? exactBitrate : presetBitrate;
  return {
    resolution: $('customResolution')?.value || CUSTOM_DEFAULTS.resolution,
    fps: Number($('customFps')?.value || CUSTOM_DEFAULTS.fps),
    bitrateMbps,
    strictBitrate: $('setStrictBitrateLock')?.checked !== false,
    codec: $('customCodec')?.value || CUSTOM_DEFAULTS.codec,
    audioBitrateKbps: CUSTOM_DEFAULTS.audioBitrateKbps,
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
  if ($('setAutoBypassAccept')) $('setAutoBypassAccept').checked = currentSettings.autoBypassAccept !== false;
  if ($('setStrictBitrateLock')) $('setStrictBitrateLock').checked = currentSettings.strictBitrateLock !== false;
  if ($('setTmxStudioShell')) $('setTmxStudioShell').checked = currentSettings.tmxStudioShellEnabled !== false;
  $('setDisableRecompress').checked = currentSettings.disableUnnecessaryRecompression !== false;
  $('setWarnConversion').checked = currentSettings.warnBeforeConversion !== false;
  $('setDetailedDiag').checked = currentSettings.detailedDiagnostics !== false;
  $('setShowPageHud').checked = currentSettings.showPageGuardHud !== false;
  if ($('setMobileLiteMode')) $('setMobileLiteMode').checked = Boolean(currentSettings.mobileLiteMode);
  $('uploadChunkSizeMb').value = String(currentSettings.preferredChunkSizeMb || 10);
  $('processingModeSelect').value = currentSettings.processingMode || PROCESSING_MODES.ORIGINAL_PRESERVATION;
  $('setThemeAccent').value = currentSettings.themeAccent || 'obsidian-violet';
  document.body.setAttribute('data-theme', currentSettings.themeAccent || 'obsidian-violet');
  document.body.classList.toggle('lite-mode', Boolean(currentSettings.mobileLiteMode));
  updateProcessingModeUi();
}

async function saveSettings() {
  currentSettings = {
    ...currentSettings,
    autoInspect: $('setAutoInspect').checked,
    preserveOriginalBytes: $('setPreserveBytes').checked,
    autoBypassAccept: $('setAutoBypassAccept')?.checked !== false,
    strictBitrateLock: $('setStrictBitrateLock')?.checked !== false,
    tmxStudioShellEnabled: $('setTmxStudioShell')?.checked !== false,
    disableUnnecessaryRecompression: $('setDisableRecompress').checked,
    warnBeforeConversion: $('setWarnConversion').checked,
    detailedDiagnostics: $('setDetailedDiag').checked,
    showPageGuardHud: $('setShowPageHud').checked,
    mobileLiteMode: Boolean($('setMobileLiteMode')?.checked),
    preferredChunkSizeMb: Number($('uploadChunkSizeMb').value || 10),
    processingMode: $('processingModeSelect').value || PROCESSING_MODES.ORIGINAL_PRESERVATION,
    themeAccent: $('setThemeAccent').value || 'obsidian-violet'
  };
  document.body.setAttribute('data-theme', currentSettings.themeAccent);
  document.body.classList.toggle('lite-mode', Boolean(currentSettings.mobileLiteMode));
  await sendBg({ type: 'TMX_UPDATE_SETTINGS', settings: currentSettings });
  updateProcessingModeUi();
  renderDiagnostics();
  updateChunkPlanSummary();
}

[
  'setAutoInspect',
  'setPreserveBytes',
  'setAutoBypassAccept',
  'setStrictBitrateLock',
  'setTmxStudioShell',
  'setDisableRecompress',
  'setWarnConversion',
  'setDetailedDiag',
  'setShowPageHud',
  'setMobileLiteMode',
  'setThemeAccent',
  'uploadChunkSizeMb',
  'processingModeSelect'
].forEach((id) => $(id)?.addEventListener('change', saveSettings));

$('customBitrateMbps')?.addEventListener('change', () => {
  if ($('customBitrateExact')) $('customBitrateExact').value = $('customBitrateMbps').value;
  updateProcessingModeUi();
});

['customResolution', 'customFps', 'customBitrateExact', 'customCodec', 'customContainer']
  .forEach((id) => $(id)?.addEventListener('change', updateProcessingModeUi));

function updateProcessingModeUi() {
  const mode = $('processingModeSelect').value || PROCESSING_MODES.ORIGINAL_PRESERVATION;
  const info = PROCESSING_MODE_LABELS[mode] || PROCESSING_MODE_LABELS[PROCESSING_MODES.ORIGINAL_PRESERVATION];
  $('modeDescriptionNote').textContent = info.summary;
  $('dashActiveMode').textContent = info.title.split('—')[0].trim();
  $('customFfmpegControls').classList.toggle('hidden', mode !== PROCESSING_MODES.CUSTOM);

  const opts = getCustomOptions();
  const args = buildFfmpegArguments(mode, currentMeta, opts);
  $('ffmpegCliPreview').textContent = mode === PROCESSING_MODES.ORIGINAL_PRESERVATION
    ? '# Mode 1: Original Preservation — bit-exact File pass-through (zero transcode).'
    : `ffmpeg ${args.join(' ')}`;

  if ($('pythonCliSnippet')) {
    let pyResStr = opts.resolution;
    if (pyResStr === 'source') {
      const dims = resolveTargetDimensions('auto_4k', currentMeta?.width, currentMeta?.height);
      pyResStr = `${dims.width}x${dims.height}`;
    } else if (/^auto_/i.test(pyResStr)) {
      const dims = resolveTargetDimensions(pyResStr, currentMeta?.width, currentMeta?.height);
      pyResStr = `${dims.width}x${dims.height}`;
    }
    $('pythonCliSnippet').textContent = buildPythonCliSnippet({
      fileName: currentMeta?.fileName || 'input.mkv',
      resolution: pyResStr,
      fps: opts.fps,
      bitrateMbps: opts.bitrateMbps,
      codec: opts.codec,
      hdrMode: $('pythonHdrMode')?.value || 'auto',
      hwAccel: $('pythonHwAccel')?.value || 'auto'
    });
  }

  const showFallback = mode !== PROCESSING_MODES.ORIGINAL_PRESERVATION && !ffmpegProbe?.available && !capabilities?.apis?.webCodecs;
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
  const isContentUrl = /^https:\/\/(www\.)?tiktok\.com\/tiktokstudio\/content(\/.*)?(\?.*)?$/i.test(tab.url);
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
  } else if (ping?.isContentRoute || isContentUrl) {
    $('dashTikTokPage').textContent = '/tiktokstudio/content (Inspector)';
    $('connectionPill').textContent = 'INSPECTOR';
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

  const telEl = $('dashTunnelTelemetry');
  if (telEl) {
    const snap = ping?.hookSnapshot;
    if (snap) {
      const activeHooks = Object.values(snap.hooksActive || {}).filter(Boolean).length;
      const totalHooks = Object.keys(snap.hooksActive || {}).length || 9;
      const pct = snap.coverage?.overallPct ?? 0;
      telEl.textContent = `${snap.verified ? 'Handshake OK' : 'Pending'} • Hooks ${activeHooks}/${totalHooks} • Swaps ${snap.swappedPayloads || 0} • Wire ${pct}%`;
    } else if (ping?.isUploadRoute) {
      telEl.textContent = ping.mainWorldHookActive ? 'Main-World Guard Armed' : 'Isolated Guard Only';
    } else {
      telEl.textContent = 'Open /tiktokstudio/upload to arm';
    }
  }
}

async function refreshBackgroundSession() {
  bgState = await sendBg({ type: 'TMX_GET_SESSION' });
  if (!bgState?.ok) return;
  applySettingsToUi(bgState.settings);

  const s = bgState.session;
  if (s?.transferredMeta) {
    transferredMeta = s.transferredMeta;
  }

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

async function checkPythonBridgeStatus() {
  pythonProbe = await probePythonCompanion();
  const pill = $('pythonBridgePill');
  const st = $('pythonBridgeStatus');
  if (pill) {
    pill.textContent = pythonProbe.available ? 'ONLINE :8765' : 'OFFLINE';
    pill.className = pythonProbe.available ? 'score-pill' : 'score-pill warn';
  }
  if (st) st.textContent = pythonProbe.reason;
}

async function runCapabilityAndFfmpegProbe() {
  capabilities = await probeRuntimeCapabilities({ api });
  ffmpegProbe = await probeFfmpegAvailability({ capabilities });

  $('dashBrowserEnv').textContent = capabilities.environment.browserName;
  $('diagBrowserName').textContent = `${capabilities.environment.browserName} (${capabilities.environment.engine})`;
  $('diagBgMode').textContent = `MV${capabilities.environment.manifestVersion || '?'} • ${capabilities.environment.backgroundMode}`;
  $('diagDataTransfer').textContent = capabilities.apis.dataTransferAttach ? 'Supported (R1)' : 'Unavailable';
  $('diagSliceCrypto').textContent = `${capabilities.apis.fileSlice ? 'Slice' : 'No'} / ${capabilities.apis.webCryptoSha256 ? 'SHA-256' : 'Fallback'}`;
  $('diagWasmSab').textContent = `${capabilities.apis.webCodecs ? 'WebCodecs' : 'No WC'} / ${capabilities.apis.webAssembly ? 'WASM' : 'No'}`;
  $('diagStorageQuota').textContent = capabilities.storageEstimate?.freeBytes != null
    ? formatBytes(capabilities.storageEstimate.freeBytes)
    : 'Unavailable';

  const limList = $('compatLimitationsList');
  limList.innerHTML = '';
  if (!capabilities.limitations.length) {
    const li = document.createElement('li');
    li.className = 'diag-ok';
    li.textContent = 'All core Mode 1 preservation, WebCodecs & File.slice() APIs are supported.';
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
  if (ffmpegProbe.available) {
    ffPill.textContent = 'WASM Ready';
    ffPill.className = 'score-pill';
  } else if (capabilities.apis.webCodecs) {
    ffPill.textContent = 'WebCodecs HW';
    ffPill.className = 'score-pill';
  } else {
    ffPill.textContent = 'Mode 1 Only';
    ffPill.className = 'score-pill warn';
  }
  $('processingStatusLog').textContent = capabilities.apis.webCodecs
    ? 'Hardware WebCodecs + WebGL2 + Mp4Muxer active (supports up to 4K/8K & 120–480 FPS where GPU permits).'
    : `${ffmpegProbe.reason} Safe WASM RAM ceiling: ${formatBytes(ffmpegProbe.safeMaxFileBytes)}.`;

  checkPythonBridgeStatus().catch(() => {});
  updateProcessingModeUi();
}

function updateChunkPlanSummary() {
  const target = preparedFile || currentFile;
  if (!target) {
    $('uploadPlanSummary').textContent = 'Select a file first';
    return;
  }
  const plan = planSequentialChunks(target.size, getSelectedChunkBytes());
  $('uploadPlanSummary').textContent = `${plan.chunkCount} chunk(s) × ${formatBytes(plan.chunkSizeBytes)}`;
}

async function handleFileSelected(file) {
  if (!file) return;
  currentFile = file;
  preparedFile = null;
  preparedMeta = null;
  preparedHash = null;
  transferredMeta = null;
  resumeChunkIndex = 0;
  $('btnDownloadTranscoded')?.classList.add('hidden');
  if ($('webcodecsAuditResult')) $('webcodecsAuditResult').textContent = '';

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
        estimatedContainerBitrateBps: currentMeta.estimatedContainerBitrateBps ?? tailMeta.estimatedContainerBitrateBps,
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
  renderComparison(transferredMeta, currentIntegrity?.sha256 || null);
  renderActivityFeed();
  renderErrorLedger();
}

function renderReadiness() {
  const activeMeta = preparedMeta || currentMeta;
  const readiness = evaluateTikTokReadiness(activeMeta);
  const pill = $('readinessPill');
  pill.textContent = activeMeta ? `Score: ${readiness.score}/100` : 'Score: —';
  pill.className = readiness.score >= 85 || !activeMeta ? 'score-pill tabular' : 'score-pill warn tabular';

  const barFill = $('readinessBarFill');
  if (barFill) {
    barFill.style.width = activeMeta ? `${Math.max(0, Math.min(100, readiness.score))}%` : '0%';
  }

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
  const m = preparedMeta || currentMeta;
  if (!m) return;
  $('inspFileName').textContent = m.fileName || 'Unavailable';
  $('inspSize').textContent = `${formatBytes(m.fileSizeBytes)} (${m.fileSizeBytes} B)`;
  $('inspContainer').textContent = m.containerFormat || 'Unavailable';
  $('inspMime').textContent = m.mimeType || 'Unavailable';

  const resStr = m.width && m.height ? `${m.width}×${m.height}` : 'Unavailable';
  $('inspResolution').textContent = m.aspectRatio ? `${resStr} • ${m.aspectRatio}` : resStr;
  $('inspRotation').textContent = m.rotationDegrees != null ? `${m.rotationDegrees}°` : 'Unavailable';

  const fpsParts = [];
  if (m.fps) fpsParts.push(`${m.fps} FPS`);
  if (m.isVfr === true) fpsParts.push('VFR');
  else if (m.isVfr === false) fpsParts.push('CFR');
  if (m.avgGopFrames) fpsParts.push(`GOP ~${m.avgGopFrames}f`);
  $('inspFps').textContent = fpsParts.join(' • ') || 'Unavailable';
  $('inspDuration').textContent = m.durationSeconds ? `${m.durationSeconds}s` : 'Unavailable';

  $('inspVideoCodec').textContent = m.videoCodec || 'Unavailable';
  const profileParts = [];
  if (m.videoProfile) profileParts.push(m.videoProfile);
  if (m.bitDepth) profileParts.push(`${m.bitDepth}-bit`);
  if (m.chromaSubsampling) profileParts.push(m.chromaSubsampling);
  $('inspProfile').textContent = profileParts.join(' • ') || 'Unavailable';
  $('inspPixelFormat').textContent = m.pixelFormat || 'Unavailable';

  const vBps = m.videoBitrateBps ?? m.estimatedContainerBitrateBps;
  const vText = vBps ? `${(vBps / 1_000_000).toFixed(2)} Mbps` : 'Unavailable';
  const aText = m.audioBitrateBps ? `${Math.round(m.audioBitrateBps / 1000)}k` : '—';
  $('inspVideoBitrate').textContent = `${vText} / ${aText}`;

  const byteRateBps = m.durationSeconds && m.durationSeconds > 0 && m.fileSizeBytes > 0
    ? m.fileSizeBytes / m.durationSeconds
    : vBps ? vBps / 8 : null;
  if ($('inspByteRate')) {
    $('inspByteRate').textContent = byteRateBps
      ? `${formatBytes(byteRateBps)}/s (${Math.round(byteRateBps)} B/s)`
      : 'Unavailable';
  }

  $('inspColorPrimaries').textContent = m.colorPrimaries || 'Unavailable';
  const tmParts = [m.transferCharacteristics, m.matrixCoefficients].filter(Boolean);
  $('inspTransferMatrix').textContent = tmParts.length ? tmParts.join(' / ') : 'Unavailable';
  $('inspHdr').textContent = m.hdrMetadata || (m.hdr10Detected ? 'HDR10' : 'SDR / Unavailable');

  const clliParts = [];
  if (m.maxCllNits) clliParts.push(`${m.maxCllNits}/${m.maxFallNits ?? '—'} nits`);
  if (m.masteringDisplayLuminance) clliParts.push(m.masteringDisplayLuminance);
  $('inspClli').textContent = clliParts.join(' • ') || 'Unavailable';

  if (m.audioPresent) {
    const audioParts = [];
    if (m.audioCodec) audioParts.push(m.audioCodec);
    if (m.audioSampleRateHz) audioParts.push(`${(m.audioSampleRateHz / 1000).toFixed(1)} kHz`);
    if (m.audioChannels) audioParts.push(`${m.audioChannels}ch`);
    $('inspAudioCodec').textContent = audioParts.join(' • ') || 'Audio track present';
  } else {
    $('inspAudioCodec').textContent = 'No audio track detected';
  }

  if (currentMeta && preparedMeta) {
    $('inspSizeDelta').textContent = `${formatBytes(currentMeta.fileSizeBytes)} → ${formatBytes(preparedMeta.fileSizeBytes)}`;
  } else {
    $('inspSizeDelta').textContent = `${formatBytes(m.fileSizeBytes)} → ${formatBytes(m.fileSizeBytes)} (0 B delta)`;
  }
  $('inspSha256').textContent = preparedHash || currentIntegrity?.sha256 || 'Unavailable';

  $('inspHistoryPre').textContent = processingHistory.length
    ? processingHistory.map((h) => `${h.timestamp} • ${h.operation} (${formatBytes(h.originalSize)} → ${formatBytes(h.processedSize)})`).join('\n')
    : 'No processing history yet.';

  const atoms = m.atomTree || [];
  $('inspAtomTree').textContent = atoms.length
    ? atoms.map((a) => `${'  '.repeat(a.depth)}${a.type} @ 0x${a.offset.toString(16)} (${a.size} B)`).join('\n')
    : 'No container boxes parsed.';
  $('inspHexDump').textContent = m.headerHexPreview || '';
}

function renderDiagnostics() {
  const list = $('diagnosticsList');
  list.innerHTML = '';
  const items = buildDiagnostics(preparedMeta || currentMeta, currentSettings);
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

function renderComparison(sentMeta = transferredMeta, sentHash = null) {
  const tbody = $('comparisonBody');
  const comparison = buildFourStageComparison({
    originalMeta: currentMeta,
    originalHash: currentIntegrity?.sha256 || null,
    browserPreparedMeta: preparedMeta || currentMeta,
    browserPreparedHash: preparedHash || currentIntegrity?.sha256 || null,
    transferredMeta: sentMeta,
    transferredHash: sentHash,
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

$('btnFlushStudio')?.addEventListener('click', async () => {
  const tab = await queryActiveTab();
  if (!tab?.id) {
    $('publishedTelemetryNote').textContent = 'Open TikTok Studio (/tiktokstudio/upload) to flush page caches & compression workers.';
    return;
  }
  const res = await sendTabMessage(tab.id, { type: 'TMX_FLUSH_STUDIO' });
  $('publishedTelemetryNote').textContent = res?.flushed
    ? 'Dispatched [FLUSH]: cleared upload caches, revoked preview blobs & terminated compression workers on active TikTok Studio tab.'
    : 'Active tab is not /tiktokstudio/upload; open TikTok Studio Upload first.';
  await refreshBackgroundSession();
});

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
    const minEdge = Math.min(Number(res.width || 0), Number(res.height || 0));
    const qualityTag = minEdge > 0 && minEdge < 1080 ? ' • BELOW 1080p' : minEdge >= 1080 ? ' • 1080p+ OK' : '';
    const droppedInfo = res.totalVideoFrames != null
      ? ` • Frames: ${res.totalVideoFrames} (dropped ${res.droppedVideoFrames ?? 0})`
      : '';
    const hdrNote = res.hdrDisplaySupported ? ' • HDR Display Active' : '';
    $('publishedTelemetryNote').textContent =
      `Stage D Measured: ${res.width}x${res.height}${qualityTag}, ${res.durationSeconds ?? '?'}s${droppedInfo}${hdrNote}`;
    renderComparison();

    const bridgeUrl = $('androidBridgeUrlInput')?.value?.trim();
    if (bridgeUrl) {
      const below = minEdge > 0 && minEdge < 1080;
      postFeedbackToAndroidBridge({
        rawUrl: bridgeUrl,
        feedback: {
          route: tab.url ? sanitizeUrlForLogs(tab.url) : '/tiktokstudio/content',
          eventType: below ? 'STAGE_D_BELOW_1080P' : 'STAGE_D_INSPECTED',
          statusLabel: below ? 'BELOW_1080P' : 'HD_1080P_OK',
          width: res.width,
          height: res.height,
          fps: res.estimatedFps || null,
          byteLength: res.resourceBytes || null,
          message: `Stage D playback: ${res.width}x${res.height} (${res.orientation || 'auto'})${qualityTag}`,
          below1080p: below,
          durationSeconds: res.durationSeconds,
          totalVideoFrames: res.totalVideoFrames,
          droppedVideoFrames: res.droppedVideoFrames,
          hdrDisplaySupported: res.hdrDisplaySupported,
          timestampMs: Date.now()
        }
      }).catch(() => {});
    }
  } else {
    $('publishedTelemetryNote').textContent = 'No active <video> element found on current TikTok tab.';
  }
});

$('btnRunWebCodecs')?.addEventListener('click', async () => {
  if (!currentFile) {
    $('processingStatusLog').textContent = 'Select a video file first before running WebCodecs 4K/8K or FPS encoding.';
    return;
  }
  const opts = getCustomOptions();
  $('processingModeSelect').value = PROCESSING_MODES.CUSTOM;
  updateProcessingModeUi();
  $('webcodecsProgressWrap')?.classList.remove('hidden');
  $('btnRunWebCodecs').disabled = true;

  try {
    const res = await transcodeVideoWithWebCodecs({
      file: currentFile,
      resolution: opts.resolution === 'source' ? 'source' : opts.resolution,
      fps: opts.fps,
      bitrateMbps: opts.bitrateMbps,
      codec: opts.codec,
      strictBitrate: opts.strictBitrate,
      sourceMeta: currentMeta,
      onProgress: ({ percent, frame, totalFrames, width, height, fps }) => {
        if ($('webcodecsProgressFill')) $('webcodecsProgressFill').style.width = `${percent}%`;
        if ($('webcodecsProgressText')) $('webcodecsProgressText').textContent = `${percent}% (frame ${frame}/${totalFrames})`;
        if ($('webcodecsTargetText')) $('webcodecsTargetText').textContent = `${width}x${height} @ ${fps}fps`;
      }
    });

    preparedFile = res.outputFile;
    preparedMeta = res.actualMeta;
    const integrity = await computeFileIntegrity(preparedFile);
    preparedHash = integrity.sha256;

    processingHistory.unshift({
      mode: PROCESSING_MODES.CUSTOM,
      timestamp: new Date().toISOString(),
      originalSize: currentFile.size,
      processedSize: preparedFile.size,
      operation: `WebCodecs ${preparedMeta.width}x${preparedMeta.height} @ ${preparedMeta.fps}fps (${opts.bitrateMbps}M)`
    });

    $('btnDownloadTranscoded')?.classList.remove('hidden');
    $('processingStatusLog').textContent = `Encoded & Verified: ${preparedFile.name} (${formatBytes(preparedFile.size)}) via ${res.encoderInfo.hardwareAcceleration}.`;
    if ($('webcodecsAuditResult')) {
      $('webcodecsAuditResult').textContent = `${res.audit.passed ? 'BINARY AUDIT PASS' : 'AUDIT WARNING'}: ${res.audit.summary}`;
      $('webcodecsAuditResult').style.color = res.audit.passed ? 'var(--ok)' : 'var(--warn)';
    }

    renderAllViews();
    updateChunkPlanSummary();
  } catch (err) {
    $('processingStatusLog').textContent = `WebCodecs error: ${err.message}`;
    if ($('webcodecsAuditResult')) {
      $('webcodecsAuditResult').textContent = 'Hardware encoder rejected profile or decoder unsupported. Use Python FFmpeg Companion below for unrestricted 8K / 480 FPS / AVI / FLV.';
      $('webcodecsAuditResult').style.color = 'var(--danger)';
    }
    await sendBg({
      type: 'TMX_RECORD_ERROR',
      error: {
        component: 'webcodecs-engine',
        code: err.errorCode || 'WEBCODECS_UNSUPPORTED_PROFILE',
        operation: 'transcodeVideoWithWebCodecs',
        detail: err.message
      }
    });
    await refreshBackgroundSession();
  } finally {
    $('btnRunWebCodecs').disabled = false;
  }
});

$('btnBypassRemux')?.addEventListener('click', async () => {
  if (!currentFile) {
    $('processingStatusLog').textContent = 'Select a source MKV/FLV/TS/AVI/MP4/MOV file first to bypass-remux to +faststart MP4.';
    return;
  }
  const opts = getCustomOptions();
  $('btnBypassRemux').disabled = true;
  $('processingStatusLog').textContent = 'Running pure-JS container demux + +faststart MP4 remux (zero re-encoding)...';
  try {
    const remuxed = await executeContainerBypassRemuxPipeline({
      file: currentFile,
      sourceMeta: currentMeta,
      targetBitrateMbps: opts.bitrateMbps,
      preserveHdr10Atoms: $('processingModeSelect').value === PROCESSING_MODES.HDR10
    });
    preparedFile = remuxed.outputFile;
    preparedMeta = remuxed.actualMeta;
    const integrity = await computeFileIntegrity(preparedFile);
    preparedHash = integrity.sha256;
    processingHistory.unshift(remuxed.historyEntry);
    $('btnDownloadTranscoded')?.classList.remove('hidden');
    $('processingStatusLog').textContent = `Bypass Remux Ready: ${preparedFile.name} (${formatBytes(preparedFile.size)}) • ${remuxed.mutations.join(', ')}`;
    if ($('webcodecsAuditResult')) {
      const m = preparedMeta;
      $('webcodecsAuditResult').textContent = `PASS (${remuxed.demuxer || 'isobmff'}): ${m.videoCodec || 'Video'} ${m.width || '?'}x${m.height || '?'} @ ${m.fps || '?'}fps • +faststart MP4`;
      $('webcodecsAuditResult').style.color = 'var(--ok)';
    }
    renderAllViews();
    updateChunkPlanSummary();
  } catch (err) {
    $('processingStatusLog').textContent = `Bypass Remux failed: ${err.message}`;
    if ($('webcodecsAuditResult')) {
      $('webcodecsAuditResult').textContent = err.message;
      $('webcodecsAuditResult').style.color = 'var(--warn)';
    }
  } finally {
    $('btnBypassRemux').disabled = false;
  }
});

$('btnForgeIsobmff')?.addEventListener('click', async () => {
  if (!currentFile) {
    $('processingStatusLog').textContent = 'Select a source MP4/MOV file first to forge ISOBMFF atoms.';
    return;
  }
  const opts = getCustomOptions();
  $('btnForgeIsobmff').disabled = true;
  try {
    const forged = await forgeMp4ContainerInBrowser({
      file: currentFile,
      sourceMeta: currentMeta,
      fastStart: true,
      targetBitrateMbps: opts.bitrateMbps,
      preserveHdr10Atoms: $('processingModeSelect').value === PROCESSING_MODES.HDR10
    });
    preparedFile = forged.outputFile;
    preparedMeta = forged.actualMeta;
    const integrity = await computeFileIntegrity(preparedFile);
    preparedHash = integrity.sha256;
    processingHistory.unshift(forged.historyEntry);
    $('btnDownloadTranscoded')?.classList.remove('hidden');
    $('processingStatusLog').textContent = `Forged +faststart MP4 (${forged.mutations.join(', ')}) — zero lossy recompression!`;
    if ($('webcodecsAuditResult')) {
      $('webcodecsAuditResult').textContent = `moov relocated (${formatBytes(forged.moovBytes)}), stco/co64 offset delta ${forged.offsetDelta >= 0 ? '+' : ''}${forged.offsetDelta} B.`;
      $('webcodecsAuditResult').style.color = 'var(--ok)';
    }
    renderAllViews();
    updateChunkPlanSummary();
  } catch (err) {
    $('processingStatusLog').textContent = `ISOBMFF Forge error: ${err.message}`;
  } finally {
    $('btnForgeIsobmff').disabled = false;
  }
});

$('btnDownloadTranscoded')?.addEventListener('click', () => {
  if (!preparedFile) return;
  const url = URL.createObjectURL(preparedFile);
  const a = document.createElement('a');
  a.href = url;
  a.download = preparedFile.name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 1500);
});

$('btnAuditIsobmff')?.addEventListener('click', async () => {
  const target = preparedFile || currentFile;
  if (!target) {
    $('processingStatusLog').textContent = 'Select or process an MP4/MOV file first to audit ISOBMFF +faststart atoms.';
    return;
  }
  try {
    const audit = await inspectIsobmffFastStartAndConsistency(target);
    const fsLabel = audit.fastStart ? '+faststart ACTIVE (moov before mdat)' : 'WARNING: moov trails mdat';
    const smp = audit.sampleSummary
      ? ` • ${audit.sampleSummary.sampleCount} samples (${audit.sampleSummary.width}x${audit.sampleSummary.height} ${audit.sampleSummary.codecEntry || ''})`
      : '';
    $('processingStatusLog').textContent = `ISOBMFF Audit: ${fsLabel}${smp}`;
    if ($('webcodecsAuditResult')) {
      $('webcodecsAuditResult').textContent = audit.issues.length
        ? `Issues (${audit.issues.length}): ${audit.issues.join(' ')}`
        : `Container Clean: ${audit.topBoxes.length} top-level boxes verified, zero out-of-range offsets.`;
      $('webcodecsAuditResult').style.color = audit.issues.length ? 'var(--warn)' : 'var(--ok)';
    }
  } catch (err) {
    $('processingStatusLog').textContent = `ISOBMFF Audit error: ${err.message}`;
  }
});

document.querySelectorAll('.preset-pill-btn').forEach((btn) => {
  btn.addEventListener('click', () => {
    const preset = btn.dataset.preset;
    $('processingModeSelect').value = PROCESSING_MODES.CUSTOM;
    if (preset === 'anti720p') {
      $('customResolution').value = 'auto_4k';
      $('customFps').value = '120';
      $('customBitrateMbps').value = '100';
      $('customBitrateExact').value = '80';
      $('customCodec').value = 'h264';
      if ($('pythonHdrMode')) $('pythonHdrMode').value = 'auto';
    } else if (preset === 'safe1080') {
      $('customResolution').value = 'auto_1080p';
      $('customFps').value = '60';
      $('customBitrateMbps').value = '35';
      $('customBitrateExact').value = '28';
      $('customCodec').value = 'h264';
      if ($('pythonHdrMode')) $('pythonHdrMode').value = 'sdr';
    } else if (preset === 'hdr10_4k') {
      $('customResolution').value = 'auto_4k';
      $('customFps').value = '60';
      $('customBitrateMbps').value = '60';
      $('customBitrateExact').value = '65';
      $('customCodec').value = 'hevc';
      if ($('pythonHdrMode')) $('pythonHdrMode').value = 'hdr10';
    } else if (preset === 'extreme8k') {
      $('customResolution').value = 'auto_8k';
      $('customFps').value = '240';
      $('customBitrateMbps').value = '160';
      $('customBitrateExact').value = '160';
      $('customCodec').value = 'hevc';
      if ($('pythonHdrMode')) $('pythonHdrMode').value = 'auto';
    }
    updateProcessingModeUi();
    saveSettings().catch(() => {});
  });
});

$('pythonHwAccel')?.addEventListener('change', () => updateProcessingModeUi());
$('pythonHdrMode')?.addEventListener('change', () => updateProcessingModeUi());

$('btnProbePython')?.addEventListener('click', checkPythonBridgeStatus);

$('btnRunPythonEncode')?.addEventListener('click', async () => {
  if (!currentFile) {
    $('pythonBridgeStatus').textContent = 'Select a video file first.';
    return;
  }
  const opts = getCustomOptions();
  $('btnRunPythonEncode').disabled = true;
  $('pythonProgressWrap')?.classList.remove('hidden');
  if ($('pythonProgressFill')) $('pythonProgressFill').style.width = '2%';
  if ($('pythonProgressText')) $('pythonProgressText').textContent = '2%';
  if ($('pythonProgressMeta')) $('pythonProgressMeta').textContent = 'Uploading to local 127.0.0.1:8765...';
  $('pythonBridgeStatus').textContent = 'Sending job to local Python FFmpeg worker (127.0.0.1:8765)...';
  try {
    let pyResStr = opts.resolution;
    if (pyResStr === 'source' || /^auto_/i.test(pyResStr)) {
      const dims = resolveTargetDimensions(pyResStr === 'source' ? 'auto_4k' : pyResStr, currentMeta?.width, currentMeta?.height);
      pyResStr = `${dims.width}x${dims.height}`;
    }
    const res = await transcodeViaPythonCompanion({
      file: currentFile,
      resolution: pyResStr,
      fps: opts.fps,
      bitrateMbps: opts.bitrateMbps,
      codec: opts.codec,
      hdrMode: $('pythonHdrMode')?.value || 'auto',
      hwAccel: $('pythonHwAccel')?.value || 'auto',
      onProgress: (prog) => {
        const pct = Math.max(0, Math.min(100, Math.round(Number(prog.percent || 0))));
        if ($('pythonProgressFill')) $('pythonProgressFill').style.width = `${pct}%`;
        if ($('pythonProgressText')) $('pythonProgressText').textContent = `${pct}%`;
        if ($('pythonProgressMeta')) {
          $('pythonProgressMeta').textContent = `${prog.status || 'running'} • ${prog.fps ? `${prog.fps}fps` : ''} ${prog.speed || ''}`.trim();
        }
      }
    });
    preparedFile = res.outputFile;
    preparedMeta = res.actualMeta;
    const integrity = await computeFileIntegrity(preparedFile);
    preparedHash = integrity.sha256;
    processingHistory.unshift({
      mode: 'python_ffmpeg_companion',
      timestamp: new Date().toISOString(),
      originalSize: currentFile.size,
      processedSize: preparedFile.size,
      operation: `Python FFmpeg ${preparedMeta.width}x${preparedMeta.height} @ ${preparedMeta.fps}fps`
    });
    $('btnDownloadTranscoded')?.classList.remove('hidden');
    $('pythonBridgeStatus').textContent = `Python FFmpeg Complete (${res.audit.passed ? 'PASS' : 'CHECK'}): ${res.audit.summary}`;
    renderAllViews();
    updateChunkPlanSummary();
  } catch (err) {
    $('pythonBridgeStatus').textContent = `Python Bridge failed: ${err.message}`;
  } finally {
    $('btnRunPythonEncode').disabled = false;
  }
});

$('btnRunPythonRemux')?.addEventListener('click', async () => {
  if (!currentFile) {
    $('pythonBridgeStatus').textContent = 'Select a video file first to run Python FFmpeg lossless remux.';
    return;
  }
  $('btnRunPythonRemux').disabled = true;
  $('pythonBridgeStatus').textContent = 'Running FFmpeg lossless -c copy -movflags +faststart remux on :8765...';
  try {
    const res = await remuxViaPythonCompanion({ file: currentFile });
    preparedFile = res.outputFile;
    preparedMeta = res.actualMeta;
    const integrity = await computeFileIntegrity(preparedFile);
    preparedHash = integrity.sha256;
    processingHistory.unshift({
      mode: 'python_lossless_remux',
      timestamp: new Date().toISOString(),
      originalSize: currentFile.size,
      processedSize: preparedFile.size,
      operation: 'Python FFmpeg Lossless Stream Copy (+faststart MP4)'
    });
    $('btnDownloadTranscoded')?.classList.remove('hidden');
    $('pythonBridgeStatus').textContent = `Python Lossless Remux ready: ${preparedFile.name} (${formatBytes(preparedFile.size)}).`;
    renderAllViews();
    updateChunkPlanSummary();
  } catch (err) {
    $('pythonBridgeStatus').textContent = `Python Remux failed: ${err.message}`;
  } finally {
    $('btnRunPythonRemux').disabled = false;
  }
});

$('btnDownloadPythonScript')?.addEventListener('click', async () => {
  try {
    const pyUrl = api?.runtime?.getURL ? api.runtime.getURL('companion/tmx_ffmpeg_bridge.py') : 'companion/tmx_ffmpeg_bridge.py';
    const res = await fetch(pyUrl);
    const text = await res.text();
    const blob = new Blob([text], { type: 'text/x-python' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = 'tmx_ffmpeg_bridge.py';
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
    $('pythonBridgeStatus').textContent = 'Downloaded tmx_ffmpeg_bridge.py. Run: python3 tmx_ffmpeg_bridge.py serve';
  } catch {
    $('pythonBridgeStatus').textContent = 'Could not read companion/tmx_ffmpeg_bridge.py from bundle.';
  }
});

$('btnProbeWebCodecsMatrix')?.addEventListener('click', async () => {
  const tbody = $('webcodecsMatrixBody');
  if (!tbody) return;
  tbody.innerHTML = '<tr><td colspan="5" class="muted">Probing device MediaCodec profiles (1080p → 8K @ 480 FPS)...</td></tr>';
  const matrix = await probeWebCodecsCapabilityMatrix();
  tbody.innerHTML = '';
  if (!matrix.available) {
    tbody.innerHTML = '<tr><td colspan="5" class="muted">WebCodecs VideoEncoder unavailable in this browser.</td></tr>';
    return;
  }
  for (const row of matrix.matrix) {
    const tr = document.createElement('tr');
    const mk = (txt, ok) => {
      const td = document.createElement('td');
      td.textContent = txt;
      if (ok === true) td.style.color = 'var(--ok)';
      if (ok === false) td.style.color = 'var(--text-muted)';
      return td;
    };
    tr.append(
      mk(row.label),
      mk(row.h264 ? 'YES' : 'NO', row.h264),
      mk(row.hevc ? 'YES' : 'NO', row.hevc),
      mk(row.vp9 ? 'YES' : 'NO', row.vp9),
      mk(row.accel)
    );
    tbody.appendChild(tr);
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
  const target = preparedFile || currentFile;
  if (!target) {
    $('uploadStatusLog').textContent = 'Select a video file first to compute sequential chunk ranges.';
    return;
  }
  const plan = planSequentialChunks(target.size, getSelectedChunkBytes());
  updateChunkPlanSummary();
  $('uploadStatusLog').textContent =
    `Verified ${plan.chunkCount} chunk(s) × ${formatBytes(plan.chunkSizeBytes)} • First Content-Range: ${plan.chunks[0].contentRange}`;
});

$('btnStartChunkUpload').addEventListener('click', async () => {
  const targetFile = preparedFile || currentFile;
  if (!targetFile) {
    $('uploadStatusLog').textContent = 'Select an original video file before starting transfer.';
    return;
  }
  const endpoint = $('uploadEndpointInput').value.trim();
  if (!endpoint) {
    $('uploadStatusLog').textContent =
      'Enter an official TikTok Content Posting API HTTPS upload URL to send chunks, or use the in-page HUD on /tiktokstudio/upload to attach your verified original file.';
    return;
  }

  const plan = planSequentialChunks(targetFile.size, getSelectedChunkBytes());
  const jobId = `up_${targetFile.name}_${targetFile.size}`;
  activeAbortController = new AbortController();
  $('btnCancelUpload').disabled = false;
  $('btnStartChunkUpload').disabled = true;
  const keepalive = api?.runtime?.connect ? api.runtime.connect({ name: 'tmx-keepalive' }) : null;

  await sendBg({
    type: 'TMX_UPSERT_JOB',
    job: {
      id: jobId,
      fileName: targetFile.name,
      byteLength: targetFile.size,
      sha256: preparedHash || currentIntegrity?.sha256 || null,
      mode: currentSettings.processingMode,
      status: 'uploading',
      chunkCount: plan.chunkCount,
      nextChunkIndex: resumeChunkIndex,
      endpointLabel: sanitizeUrlForLogs(endpoint)
    }
  });

  try {
    const res = await executeChunkedUpload({
      file: targetFile,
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
      `Completed ${res.chunkCount} chunk(s) (${formatBytes(res.uploadedBytes)}) with SHA-256 preserved.`;
    await sendBg({
      type: 'TMX_UPSERT_JOB',
      job: { id: jobId, status: 'completed', nextChunkIndex: res.chunkCount, chunkCount: res.chunkCount }
    });
    transferredMeta = preparedMeta || currentMeta;
    renderComparison(transferredMeta, preparedHash || currentIntegrity?.sha256 || null);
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
    metadata: preparedMeta || currentMeta,
    integrity: currentIntegrity,
    readiness: evaluateTikTokReadiness(preparedMeta || currentMeta),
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
  preparedFile = null;
  currentMeta = null;
  preparedMeta = null;
  preparedHash = null;
  transferredMeta = null;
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

$('btnCopySha256')?.addEventListener('click', async () => {
  const sha = preparedHash || currentIntegrity?.sha256 || $('inspSha256')?.textContent || '';
  if (!sha || sha.includes('Not computed')) return;
  const btn = $('btnCopySha256');
  try {
    await navigator.clipboard.writeText(sha);
    if (btn) {
      btn.textContent = 'Copied ✓';
      setTimeout(() => { btn.textContent = 'Copy SHA'; }, 1400);
    }
  } catch {
    if (btn) btn.textContent = 'Denied';
  }
});

$('btnFillHandoffSample')?.addEventListener('click', () => {
  const m = preparedMeta || currentMeta;
  const template = {
    bridgeProtocol: 'tmx-handoff-v2',
    fileName: m?.fileName || 'master_clip.mp4',
    byteLength: m?.fileSizeBytes || 0,
    sha256: preparedHash || currentIntegrity?.sha256 || '<64-char-sha256-hex>',
    hdrSummary: m?.hdrMetadata || 'SDR',
    generatedAtMs: Date.now()
  };
  $('handoffJsonInput').value = JSON.stringify(template, null, 2);
  $('handoffVerifyResult').textContent = 'Template generated from current file telemetry. Tap Verify Android Manifest to test.';
  $('handoffVerifyResult').style.color = 'var(--text-muted)';
});

$('btnVerifyHandoff').addEventListener('click', async () => {
  try {
    const res = verifyAndroidPairingManifest(
      $('handoffJsonInput').value.trim(),
      preparedMeta || currentMeta,
      preparedHash ? { sha256: preparedHash, byteLength: preparedFile?.size } : currentIntegrity
    );
    $('handoffVerifyResult').textContent = res.summary;
    $('handoffVerifyResult').style.color = res.matched ? 'var(--ok)' : 'var(--danger)';
  } catch (err) {
    $('handoffVerifyResult').textContent = err.message;
    $('handoffVerifyResult').style.color = 'var(--danger)';
  }
});

async function saveAndroidBridgeUrl(rawUrl) {
  if (!api?.storage?.local) return;
  try {
    await new Promise((resolve) => {
      const maybe = api.storage.local.set({ [ANDROID_BRIDGE_URL_STORAGE_KEY]: rawUrl }, () => resolve());
      if (maybe && typeof maybe.then === 'function') maybe.then(resolve).catch(resolve);
    });
  } catch {
    // Ignore storage write error
  }
}

async function loadAndroidBridgeUrl() {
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

async function connectToAndroidBridge(silent = false) {
  const rawUrl = $('androidBridgeUrlInput')?.value?.trim() || '';
  const pill = $('androidBridgePill');
  const statusEl = $('androidBridgeStatus');
  if (!rawUrl) {
    if (pill) {
      pill.textContent = 'DISCONNECTED';
      pill.className = 'score-pill warn';
    }
    if (!silent && statusEl) {
      statusEl.textContent = 'Paste the Localhost Bridge URL copied from TMXManager first.';
    }
    return null;
  }

  try {
    const [probe, devTel, queueRes] = await Promise.all([
      probeAndroidBridge({ rawUrl }),
      fetchAndroidDeviceTelemetry({ rawUrl }).catch(() => null),
      fetchAndroidBridgeQueue({ rawUrl }).catch(() => ({ items: [] }))
    ]);
    await saveAndroidBridgeUrl(rawUrl);
    if (pill) {
      pill.textContent = `CONNECTED :${probe.connection.port}`;
      pill.className = 'score-pill';
    }
    if ($('androidDeviceRow')) {
      $('androidDeviceRow').classList.remove('hidden');
    }
    if ($('androidDeviceTelemetry')) {
      $('androidDeviceTelemetry').textContent = devTel?.ok
        ? `${devTel.socModel || 'Android'} • Thermal ${devTel.thermalStatus || 'NONE'} • HW Enc ${devTel.hardwareEncodersCount ?? '?'}`
        : `Android Loopback :${probe.connection.port}`;
    }
    const qSel = $('androidQueueSelect');
    if (qSel) {
      const items = Array.isArray(queueRes?.items) ? queueRes.items : [];
      qSel.innerHTML = '<option value="">Active Selected / Master</option>';
      for (const item of items) {
        const opt = document.createElement('option');
        opt.value = item.id;
        opt.textContent = `${item.fileName} (${formatBytes(item.byteLength || 0)})`;
        qSel.appendChild(opt);
      }
    }

    const m = probe.manifest;
    if (statusEl) {
      if (m?.hasMedia) {
        const resInfo = m.width && m.height ? `${m.width}x${m.height} (${m.orientation || 'auto'})` : 'Ready';
        const shaShort = m.sha256 ? `${m.sha256.slice(0, 12)}...` : 'unhashed';
        statusEl.textContent = `Paired with TMXManager: ${m.fileName} (${formatBytes(m.byteLength || 0)}) • ${resInfo} • SHA ${shaShort}`;
      } else {
        statusEl.textContent = `Connected to TMXManager (${sanitizeBridgeUrlForDisplay(rawUrl)}), waiting for video selection.`;
      }
    }
    if (m?.hasMedia && $('handoffJsonInput')) {
      $('handoffJsonInput').value = JSON.stringify(m, null, 2);
    }
    return probe;
  } catch (err) {
    if (pill) {
      pill.textContent = 'OFFLINE';
      pill.className = 'score-pill error';
    }
    if (!silent && statusEl) {
      statusEl.textContent = err.message || 'Could not reach Android Localhost Bridge.';
    }
    return null;
  }
}

$('btnConnectAndroidBridge')?.addEventListener('click', () => {
  connectToAndroidBridge(false);
});

$('btnPullAndroidVideo')?.addEventListener('click', async () => {
  const rawUrl = $('androidBridgeUrlInput')?.value?.trim() || '';
  const itemId = $('androidQueueSelect')?.value || null;
  const statusEl = $('androidBridgeStatus');
  const progWrap = $('androidPullProgressWrap');
  const progFill = $('androidPullProgressFill');
  const progText = $('androidPullProgressText');
  const progBytes = $('androidPullBytesText');
  if (!rawUrl) {
    if (statusEl) statusEl.textContent = 'Paste the Localhost Bridge URL from TMXManager first.';
    return;
  }

  try {
    parseAndroidBridgeUrl(rawUrl);
    await saveAndroidBridgeUrl(rawUrl);
    $('btnPullAndroidVideo').disabled = true;
    progWrap?.classList.remove('hidden');
    if (statusEl) statusEl.textContent = 'Streaming prepared master from Android app over 127.0.0.1...';

    const pulled = await pullVideoFromAndroidBridge({
      rawUrl,
      itemId,
      onProgress: ({ loadedBytes, totalBytes, percent, bytesPerSecond }) => {
        if (progFill) progFill.style.width = `${percent}%`;
        if (progText) progText.textContent = `${percent}%`;
        const speedStr = bytesPerSecond ? ` • ${(bytesPerSecond / (1024 * 1024)).toFixed(1)} MB/s` : '';
        if (progBytes) progBytes.textContent = `${formatBytes(loadedBytes)} / ${formatBytes(totalBytes)}${speedStr}`;
      }
    });

    await handleFileSelected(pulled.file);
    if (statusEl) {
      statusEl.textContent = `Pulled & SHA-256 Verified: ${pulled.file.name} (${formatBytes(pulled.file.size)}). Ready to push to TikTok Studio.`;
    }
    if ($('androidBridgePill')) {
      $('androidBridgePill').textContent = 'PULLED OK';
      $('androidBridgePill').className = 'score-pill';
    }
  } catch (err) {
    if (statusEl) statusEl.textContent = `Pull failed: ${err.message || err}`;
  } finally {
    $('btnPullAndroidVideo').disabled = false;
  }
});

$('btnAttachPulledToStudio')?.addEventListener('click', async () => {
  const rawUrl = $('androidBridgeUrlInput')?.value?.trim() || '';
  const statusEl = $('androidBridgeStatus');
  if (!rawUrl) {
    if (statusEl) statusEl.textContent = 'Connect the Android Localhost Bridge URL first.';
    return;
  }
  await saveAndroidBridgeUrl(rawUrl);
  const tab = await queryActiveTab();
  const isUploadTab = tab?.url && /^https:\/\/(www\.)?tiktok\.com\/tiktokstudio\/upload\/?(\?.*)?$/i.test(tab.url);
  if (!isUploadTab || tab?.id == null) {
    if (statusEl) statusEl.textContent = 'Open TikTok Studio (/tiktokstudio/upload) tab first, then tap Push to Studio Tab.';
    return;
  }
  if (statusEl) statusEl.textContent = 'Instructing TikTok Studio tab to pull & lock master bytes into Raw Tunnel...';
  const res = await sendTabMessage(tab.id, { type: 'TMX_PULL_FROM_ANDROID', bridgeUrl: rawUrl });
  if (res?.ok) {
    if (statusEl) statusEl.textContent = `Attached ${res.fileName || 'master'} (${formatBytes(res.byteLength || 0)}) directly on /tiktokstudio/upload.`;
  } else {
    if (statusEl) statusEl.textContent = res?.error || 'Could not pull inside TikTok Studio tab. Try Pull Video in the page HUD.';
  }
});

await runCapabilityAndFfmpegProbe();
await refreshBackgroundSession();
await detectActiveTikTokTab(false);
const savedBridgeUrl = await loadAndroidBridgeUrl();
if (savedBridgeUrl && $('androidBridgeUrlInput')) {
  $('androidBridgeUrlInput').value = savedBridgeUrl;
  connectToAndroidBridge(true).catch(() => {});
}
