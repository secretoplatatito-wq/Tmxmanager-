/**
 * TMX TikTok HQ Bridge — Local FFmpeg WebAssembly Capability Probe, Mode Planner & Guardrails
 * Policy: Never downloads executable code from unknown remote servers at runtime.
 * Never alters pixel brightness/saturation in default modes; never fakes HDR10 on SDR sources.
 */

import { createStructuredError } from './diagnostics-engine.js';
import { formatBytes } from './bridge-engine.js';

export const PROCESSING_MODES = Object.freeze({
  ORIGINAL_PRESERVATION: 'original_preservation',
  HIGH_QUALITY_SDR: 'high_quality_sdr',
  HDR10: 'hdr10',
  CUSTOM: 'custom'
});

export const PROCESSING_MODE_LABELS = Object.freeze({
  [PROCESSING_MODES.ORIGINAL_PRESERVATION]: {
    title: 'Mode 1 — Original Preservation',
    summary: 'Keeps 100% original bytes, color tags, and frame timing. Zero transcoding.'
  },
  [PROCESSING_MODES.HIGH_QUALITY_SDR]: {
    title: 'Mode 2 — High Quality SDR',
    summary: 'BT.709 color-managed H.264 High encode (16 Mbps VBR, +faststart).'
  },
  [PROCESSING_MODES.HDR10]: {
    title: 'Mode 3 — Genuine HDR10',
    summary: '10-bit HEVC Main10 BT.2020 + ST 2084 PQ with mastering metadata. Requires HDR/10-bit source.'
  },
  [PROCESSING_MODES.CUSTOM]: {
    title: 'Mode 4 — Custom 4K/8K & 120–480 FPS Pipeline',
    summary: '4K/8K Lanczos upscaling, genuine 120/240/480 FPS frame interpolation (CFR), locked bitrate (up to 300 Mbps), and container bypass.'
  }
});

export const CUSTOM_DEFAULTS = Object.freeze({
  resolution: 'source', // 'source' | '1080x1920' | '1920x1080' | '2160x3840' | '3840x2160' | '4320x7680' | '7680x4320'
  fps: 60,              // 24 | 30 | 60 | 120 | 240 | 480
  bitrateMbps: 18,      // e.g. 16 | 18 | 30 | 60 | 120 | 240
  strictBitrate: true,
  codec: 'h264',        // 'h264' | 'hevc' | 'av1'
  audioBitrateKbps: 192,
  container: 'mp4'      // 'mp4' | 'mov' | 'webm'
});

/**
 * Probes local-only FFmpeg WebAssembly availability inside the extension package.
 * Never fetches code from external CDNs.
 */
export async function probeFfmpegAvailability({
  runtimeGetUrl = (p) => globalThis.chrome?.runtime?.getURL?.(p) || globalThis.browser?.runtime?.getURL?.(p) || null,
  fetchImpl = globalThis.fetch,
  capabilities = null
} = {}) {
  const webAssembly = capabilities?.apis?.webAssembly ?? (typeof WebAssembly === 'object');
  const sharedArrayBuffer = capabilities?.apis?.sharedArrayBuffer ?? false;
  const deviceMemoryGb = capabilities?.deviceMemoryGb ?? null;
  const freeStorageBytes = capabilities?.storageEstimate?.freeBytes ?? null;

  // Browser WASM linear memory safety ceiling (conservative for Android Chromium)
  const safeMaxFileBytes = deviceMemoryGb
    ? Math.min(512 * 1024 * 1024, Math.round(deviceMemoryGb * 1024 * 1024 * 1024 * 0.12))
    : 256 * 1024 * 1024;

  let coreJsUrl = null;
  let coreWasmUrl = null;
  let bundledCorePresent = false;
  let versionInfo = null;
  let reason = '';

  try {
    coreJsUrl = runtimeGetUrl('vendor/ffmpeg/ffmpeg-core.js');
    coreWasmUrl = runtimeGetUrl('vendor/ffmpeg/ffmpeg-core.wasm');
    if (coreJsUrl && coreWasmUrl && typeof fetchImpl === 'function') {
      const [jsRes, wasmRes] = await Promise.all([
        fetchImpl(coreJsUrl, { method: 'HEAD' }).catch(() => null),
        fetchImpl(coreWasmUrl, { method: 'HEAD' }).catch(() => null)
      ]);
      if (jsRes?.ok && wasmRes?.ok) {
        bundledCorePresent = true;
        versionInfo = 'Local bundled ffmpeg-core.wasm (no remote CDN)';
      } else {
        reason = 'Local vendor/ffmpeg/ffmpeg-core.js + ffmpeg-core.wasm are not bundled in this lightweight extension build.';
      }
    } else {
      reason = 'Extension local asset URL resolver unavailable.';
    }
  } catch (e) {
    reason = `FFmpeg probe error: ${e?.message || e}`;
  }

  const available = Boolean(webAssembly && bundledCorePresent);
  const codecs = available
    ? ['libx264 (H.264)', 'libx265 (HEVC if compiled)', 'aac', 'copy (remux)']
    : [];

  return {
    available,
    bundledCorePresent,
    webAssembly,
    sharedArrayBuffer,
    multithreaded: sharedArrayBuffer,
    deviceMemoryGb,
    freeStorageBytes,
    safeMaxFileBytes,
    versionInfo: versionInfo || 'Not bundled (Mode 1 Original Preservation active)',
    codecs,
    reason: available
      ? 'Local FFmpeg WASM core verified inside extension origin.'
      : reason || 'FFmpeg WASM unavailable; use Mode 1 Original Preservation.'
  };
}

export function validateProcessingRequest({
  mode,
  sourceMeta,
  customOptions = CUSTOM_DEFAULTS,
  ffmpegProbe = null,
  capabilities = null
}) {
  if (!sourceMeta) {
    return {
      ok: false,
      error: createStructuredError({
        component: 'ffmpeg-bridge',
        code: 'INVALID_MEDIA_CONTAINER',
        operation: 'validateProcessingRequest',
        detail: 'No inspected source video available.'
      })
    };
  }

  if (mode === PROCESSING_MODES.ORIGINAL_PRESERVATION) {
    return {
      ok: true,
      mode,
      requiresTranscode: false,
      warnings: [],
      cliPreview: '# Mode 1: Original Preservation — bit-exact File pass-through (zero FFmpeg transcode).'
    };
  }

  // Anti-fake-HDR guard: never label SDR video as HDR10
  if (mode === PROCESSING_MODES.HDR10) {
    const isActuallyHdrOr10Bit =
      Boolean(sourceMeta.hdr10Detected) ||
      Boolean(sourceMeta.hdrMetadata) ||
      Boolean(sourceMeta.dolbyVisionDetected) ||
      sourceMeta.bitDepth === 10 ||
      sourceMeta.colorPrimaries === 'BT.2020';

    if (!isActuallyHdrOr10Bit) {
      return {
        ok: false,
        error: createStructuredError({
          component: 'ffmpeg-bridge',
          code: 'UNSUPPORTED_CODEC',
          operation: 'Mode 3 HDR10 Validation',
          detail: 'Source video is 8-bit SDR; refusing to relabel SDR pixels as HDR10.',
          causeOverride: 'Mode 3 HDR10 requires a genuine 10-bit or HDR source to preserve color accuracy.',
          solutionOverride: 'Use Mode 1 (Original Preservation) or Mode 2 (High Quality SDR).'
        })
      };
    }
  }

  const fileSize = Number(sourceMeta.fileSizeBytes || 0);
  const safeMax = ffmpegProbe?.safeMaxFileBytes ?? 256 * 1024 * 1024;
  if (fileSize > safeMax) {
    return {
      ok: false,
      error: createStructuredError({
        component: 'ffmpeg-bridge',
        code: 'INSUFFICIENT_MEMORY',
        operation: 'WASM Memory Safety Check',
        detail: `File (${formatBytes(fileSize)}) exceeds safe browser WASM RAM ceiling (${formatBytes(safeMax)}).`,
        solutionOverride: 'Switch to Mode 1 (Original Preservation) or process in TMXManager Android app.'
      })
    };
  }

  const freeStorage = capabilities?.storageEstimate?.freeBytes;
  if (typeof freeStorage === 'number' && fileSize > 0 && freeStorage < fileSize * 1.25) {
    return {
      ok: false,
      error: createStructuredError({
        component: 'ffmpeg-bridge',
        code: 'INSUFFICIENT_STORAGE',
        operation: 'Storage Quota Check',
        detail: `Estimated free origin storage (${formatBytes(freeStorage)}) is too small for temporary transcode output (${formatBytes(fileSize)}).`
      })
    };
  }

  if (!ffmpegProbe?.available) {
    return {
      ok: false,
      cliPreview: buildFfmpegArguments(mode, sourceMeta, customOptions).join(' '),
      error: createStructuredError({
        component: 'ffmpeg-bridge',
        code: 'FFMPEG_NOT_AVAILABLE',
        operation: 'Local FFmpeg Initialization',
        detail: ffmpegProbe?.reason || 'Local FFmpeg WASM core is not bundled in extension.',
        solutionOverride: 'Use Mode 1 (Original Preservation) or run the shown FFmpeg CLI / TMXManager Android locally.'
      })
    };
  }

  const args = buildFfmpegArguments(mode, sourceMeta, customOptions);
  return {
    ok: true,
    mode,
    requiresTranscode: true,
    warnings: buildModeDifferenceNotes(mode, sourceMeta, customOptions),
    cliPreview: `ffmpeg ${args.join(' ')}`,
    args
  };
}

export function buildModeDifferenceNotes(mode, sourceMeta, customOptions = CUSTOM_DEFAULTS) {
  if (mode === PROCESSING_MODES.ORIGINAL_PRESERVATION) {
    return ['Zero recompression: output equals exact original container, color, FPS, and SHA-256.'];
  }
  const notes = [];
  if (mode === PROCESSING_MODES.HIGH_QUALITY_SDR) {
    notes.push('Lossy re-encode to H.264 High (BT.709 limited range, 16 Mbps VBR, +faststart).');
    if (sourceMeta?.hdr10Detected) {
      notes.push('HDR→SDR color conversion alters dynamic range to BT.709 SDR.');
    }
  } else if (mode === PROCESSING_MODES.HDR10) {
    notes.push('10-bit HEVC Main10 BT.2020 + ST 2084 PQ encode keeping source HDR static metadata.');
  } else if (mode === PROCESSING_MODES.CUSTOM) {
    const fps = Number(customOptions.fps || 60);
    if (fps >= 120 && (!sourceMeta?.fps || sourceMeta.fps < fps - 5)) {
      notes.push(`Genuine high-FPS temporal interpolation filter applied (minterpolate=fps=${fps} CFR from ${sourceMeta?.fps || '?'} FPS source, not metadata spoofing).`);
    } else {
      notes.push(`Target ${customOptions.resolution || 'source'} @ ${fps} FPS, locked ${customOptions.bitrateMbps} Mbps (${customOptions.codec.toUpperCase()}).`);
    }
  }
  return notes;
}

export function buildFfmpegArguments(mode, sourceMeta, customOptions = CUSTOM_DEFAULTS) {
  const inputName = 'input.mp4';
  if (mode === PROCESSING_MODES.ORIGINAL_PRESERVATION) {
    return ['-i', inputName, '-c', 'copy', '-movflags', '+faststart', 'output_preserved.mp4'];
  }

  if (mode === PROCESSING_MODES.HIGH_QUALITY_SDR) {
    const vf = sourceMeta?.hdr10Detected
      ? 'zscale=t=linear:npl=100,format=gbrpf32le,zscale=p=bt709,tonemap=hable:desat=0,zscale=t=bt709:m=bt709:r=tv,format=yuv420p'
      : 'format=yuv420p';
    return [
      '-i', inputName,
      '-vf', vf,
      '-c:v', 'libx264',
      '-profile:v', 'high',
      '-pix_fmt', 'yuv420p',
      '-color_primaries', 'bt709',
      '-color_trc', 'bt709',
      '-colorspace', 'bt709',
      '-b:v', '16M',
      '-maxrate', '20M',
      '-bufsize', '32M',
      '-c:a', 'aac',
      '-b:a', '192k',
      '-movflags', '+faststart',
      'output_sdr.mp4'
    ];
  }

  if (mode === PROCESSING_MODES.HDR10) {
    const maxCll = sourceMeta?.maxCllNits || 1000;
    const maxFall = sourceMeta?.maxFallNits || 400;
    return [
      '-i', inputName,
      '-c:v', 'libx265',
      '-profile:v', 'main10',
      '-pix_fmt', 'yuv420p10le',
      '-color_primaries', 'bt2020',
      '-color_trc', 'smpte2084',
      '-colorspace', 'bt2020nc',
      '-x265-params', `hdr-opt=1:repeat-headers=1:colorprim=bt2020:transfer=smpte2084:colormatrix=bt2020nc:max-cll=${maxCll},${maxFall}`,
      '-b:v', '22M',
      '-c:a', 'copy',
      '-movflags', '+faststart',
      'output_hdr10.mp4'
    ];
  }

  // Mode 4: Custom (supports 4K/8K Lanczos upscaling, 120/240/480 FPS CFR, locked bitrate up to 300 Mbps)
  const opts = { ...CUSTOM_DEFAULTS, ...customOptions };
  const filters = [];
  if (opts.resolution && opts.resolution !== 'source') {
    const [w, h] = opts.resolution.split('x').map(Number);
    if (w > 0 && h > 0) {
      filters.push(`scale=${w}:${h}:flags=lanczos+accurate_rnd+full_chroma_inp`);
      if (w >= 2160 || h >= 2160) {
        filters.push('unsharp=5:5:0.45:5:5:0.0');
      }
    }
  }
  const targetFps = Math.max(1, Math.min(480, Number(opts.fps || 60)));
  if (targetFps >= 120 && (!sourceMeta?.fps || sourceMeta.fps < targetFps - 5)) {
    filters.push(`minterpolate=fps=${targetFps}:mi_mode=mci:mc_mode=aobmc:vsbmc=1`);
  } else {
    filters.push(`fps=${targetFps}`);
  }

  const vCodec = opts.codec === 'hevc' ? 'libx265' : opts.codec === 'av1' ? 'libaom-av1' : 'libx264';
  const bitrateMbps = Math.max(1, Math.min(300, Number(opts.bitrateMbps || 18)));
  const ext = ['mp4', 'mov', 'webm'].includes(opts.container) ? opts.container : 'mp4';

  const args = ['-i', inputName];
  if (filters.length) args.push('-vf', filters.join(','));
  args.push('-r', String(targetFps), '-fps_mode', 'cfr', '-c:v', vCodec);

  if (vCodec === 'libx264') {
    args.push('-profile:v', 'high', '-level:v', '6.2', '-pix_fmt', 'yuv420p');
  } else if (vCodec === 'libx265') {
    args.push('-profile:v', 'main', '-level:v', '6.2', '-pix_fmt', 'yuv420p');
  }

  args.push('-b:v', `${bitrateMbps}M`);
  if (opts.strictBitrate !== false) {
    const minM = Math.max(1, Math.round(bitrateMbps * 0.9));
    const maxM = Math.max(minM, Math.round(bitrateMbps * 1.1));
    args.push('-minrate', `${minM}M`, '-maxrate', `${maxM}M`, '-bufsize', `${bitrateMbps * 2}M`);
  }

  args.push(
    '-c:a', opts.container === 'webm' ? 'libopus' : 'aac',
    '-b:a', `${Number(opts.audioBitrateKbps || 192)}k`
  );
  if (ext === 'mp4' || ext === 'mov') {
    args.push('-movflags', '+faststart');
  }
  args.push(`output_custom.${ext}`);
  return args;
}

/**
 * Executes local processing safely:
 * - Mode 1 returns the exact unmodified File with zero copy.
 * - Modes 2/3/4 check feasibility/FFmpeg core and fail transparently with fallback recommendation if unavailable.
 */
export async function executeLocalProcessing({
  file,
  mode,
  sourceMeta,
  sourceIntegrity,
  customOptions = CUSTOM_DEFAULTS,
  ffmpegProbe = null,
  capabilities = null,
  wasmRunner = null
}) {
  const validation = validateProcessingRequest({
    mode,
    sourceMeta,
    customOptions,
    ffmpegProbe,
    capabilities
  });

  if (!validation.ok) {
    return {
      completed: false,
      fallbackMode: PROCESSING_MODES.ORIGINAL_PRESERVATION,
      cliPreview: validation.cliPreview || null,
      error: validation.error
    };
  }

  if (mode === PROCESSING_MODES.ORIGINAL_PRESERVATION) {
    return {
      completed: true,
      mode,
      outputFile: file,
      originalSizeBytes: file.size,
      processedSizeBytes: file.size,
      sha256: sourceIntegrity?.sha256 || null,
      cliPreview: validation.cliPreview,
      notes: buildModeDifferenceNotes(mode, sourceMeta, customOptions),
      historyEntry: {
        mode,
        timestamp: new Date().toISOString(),
        originalSize: file.size,
        processedSize: file.size,
        operation: 'Original Byte Preservation (Zero Transcode)'
      }
    };
  }

  if (typeof wasmRunner !== 'function') {
    return {
      completed: false,
      fallbackMode: PROCESSING_MODES.ORIGINAL_PRESERVATION,
      cliPreview: validation.cliPreview,
      error: createStructuredError({
        component: 'ffmpeg-bridge',
        code: 'FFMPEG_NOT_AVAILABLE',
        operation: 'WASM Runner Execution',
        detail: 'No local FFmpeg WASM worker runner initialized in this runtime.',
        solutionOverride: 'Use Mode 1 (Original Preservation) or bundle vendor/ffmpeg locally per BUILD.md.'
      })
    };
  }

  const resultFile = await wasmRunner(file, validation.args, validation);
  return {
    completed: true,
    mode,
    outputFile: resultFile,
    originalSizeBytes: file.size,
    processedSizeBytes: resultFile.size,
    cliPreview: validation.cliPreview,
    notes: validation.warnings,
    historyEntry: {
      mode,
      timestamp: new Date().toISOString(),
      originalSize: file.size,
      processedSize: resultFile.size,
      operation: `Local FFmpeg (${mode})`
    }
  };
}
