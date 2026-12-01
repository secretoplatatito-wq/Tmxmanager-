/**
 * TMX TikTok HQ Bridge — Local FFmpeg WebAssembly Capability Probe, Mode Planner & Guardrails
 * Policy: Never downloads executable code from unknown remote servers at runtime.
 * Never alters pixel brightness/saturation in default modes; never fakes HDR10 on SDR sources.
 */

import { createStructuredError } from './diagnostics-engine.js';
import { formatBytes, inspectBinaryMediaHeader } from './bridge-engine.js';
import {
  Mp4Muxer,
  buildAudioSpecificConfig,
  forgeIsobmffStream,
  parseAvcSps,
  parseHevcSps
} from './mp4-muxer.js';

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
  let resolvedRes = opts.resolution;
  if (resolvedRes && /^auto_(1080p|4k|8k)$/i.test(resolvedRes)) {
    const shortEdge = resolvedRes === 'auto_8k' ? 4320 : resolvedRes === 'auto_4k' ? 2160 : 1080;
    const rawW = Number(sourceMeta?.width || 1080);
    const rawH = Number(sourceMeta?.height || 1920);
    const rot = ((Number(sourceMeta?.rotationDegrees || 0) % 360) + 360) % 360;
    const swap = (rot === 90 || rot === 270) && rawW > rawH;
    const srcW = swap ? rawH : rawW;
    const srcH = swap ? rawW : rawH;
    if (srcW > srcH) {
      const targetW = Math.round(shortEdge * (srcW / Math.max(1, srcH)));
      resolvedRes = `${targetW - (targetW % 2)}x${shortEdge}`;
    } else if (srcH === srcW) {
      resolvedRes = `${shortEdge}x${shortEdge}`;
    } else {
      const targetH = Math.round(shortEdge * (srcH / Math.max(1, srcW)));
      resolvedRes = `${shortEdge}x${targetH - (targetH % 2)}`;
    }
  }
  if (resolvedRes && resolvedRes !== 'source') {
    const [w, h] = resolvedRes.split('x').map(Number);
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

/**
 * [FORGE & INJECT] Self-contained cross-device (Android + Desktop) zero-reencode MP4 atom forge.
 * Streams mdat chunks via Blob.slice(), places moov before mdat (+faststart), injects
 * tkhd rotation/dimensions, colr/clli/mdcv color tags (only when valid HDR/target specified),
 * btrt bitrate atom, and recalculates every stco/co64 chunk offset cleanly.
 */
export async function forgeMp4ContainerInBrowser({
  file,
  sourceMeta = null,
  fastStart = true,
  rotationDegrees = null,
  displayWidth = null,
  displayHeight = null,
  targetBitrateMbps = null,
  targetFpsOverride = null,
  preserveHdr10Atoms = false
} = {}) {
  if (!file) throw new Error('No video file provided for ISOBMFF atom forging.');
  const isActuallyHdr =
    Boolean(sourceMeta?.hdr10Detected) ||
    sourceMeta?.bitDepth === 10 ||
    sourceMeta?.colorPrimaries === 'BT.2020';

  const hdrColorSpec = preserveHdr10Atoms && isActuallyHdr
    ? {
        colorPrimaries: 9,
        transferCharacteristics: 16,
        matrixCoefficients: 9,
        fullRange: false,
        maxCllNits: sourceMeta?.maxCllNits || 1000,
        maxFallNits: sourceMeta?.maxFallNits || 400
      }
    : null;

  const forged = await forgeIsobmffStream({
    file,
    fastStart,
    rotationDegrees,
    displayWidth,
    displayHeight,
    hdrColorSpec,
    targetBitrateBps: targetBitrateMbps ? Math.round(targetBitrateMbps * 1_000_000) : null,
    targetFpsOverride
  });

  const sliceLen = Math.min(forged.outputFile.size, 4 * 1024 * 1024);
  const headBuf = await forged.outputFile.slice(0, sliceLen).arrayBuffer();
  const actualMeta = inspectBinaryMediaHeader(
    headBuf,
    forged.outputFile.name,
    'video/mp4',
    forged.outputFile.size
  );

  return {
    ...forged,
    actualMeta,
    historyEntry: {
      mode: 'isobmff_forge',
      timestamp: new Date().toISOString(),
      originalSize: file.size,
      processedSize: forged.outputFile.size,
      operation: `ISOBMFF Atom Forge (${forged.mutations.join('; ')})`
    }
  };
}

// ---------------------------------------------------------------------------
// Cross-Device Pure-JS Multi-Container Demuxers -> Zero-Reencode MP4 Bypass
// Runs 100% natively in browser sandbox (Android Kiwi/Lemur/Mises/Firefox & Desktop)
// ---------------------------------------------------------------------------

const ADTS_SAMPLE_RATES = [
  96000, 88200, 64000, 48000, 44100, 32000,
  24000, 22050, 16000, 12000, 11025, 8000, 7350
];

/**
 * Splits an ADTS AAC elementary byte stream into raw AAC frames (headers stripped)
 * plus a compliant 2-byte MPEG-4 AudioSpecificConfig for `mp4a` `esds`.
 */
export function splitAdtsAacFrames(adtsBytes) {
  const bytes = adtsBytes instanceof Uint8Array ? adtsBytes : new Uint8Array(adtsBytes);
  const frames = [];
  let sampleRate = 48000;
  let channels = 2;
  let profile = 2; // AAC-LC default
  let i = 0;

  while (i + 7 <= bytes.length) {
    if (bytes[i] !== 0xff || (bytes[i + 1] & 0xf0) !== 0xf0) {
      i += 1;
      continue;
    }
    const protectionAbsent = bytes[i + 1] & 0x01;
    profile = ((bytes[i + 2] >>> 6) & 0x03) + 1;
    const freqIdx = (bytes[i + 2] >>> 2) & 0x0f;
    const chCfg = ((bytes[i + 2] & 0x01) << 2) | ((bytes[i + 3] >>> 6) & 0x03);
    const frameLength =
      ((bytes[i + 3] & 0x03) << 11) |
      (bytes[i + 4] << 3) |
      ((bytes[i + 5] >>> 5) & 0x07);

    const headerLen = protectionAbsent ? 7 : 9;
    if (frameLength <= headerLen || i + frameLength > bytes.length) {
      break;
    }
    sampleRate = ADTS_SAMPLE_RATES[freqIdx] || 48000;
    channels = chCfg || 2;
    frames.push(bytes.subarray(i + headerLen, i + frameLength));
    i += frameLength;
  }

  return {
    frames,
    sampleRate,
    channels,
    audioSpecificConfig: buildAudioSpecificConfig({ audioObjectType: profile, sampleRate, channels })
  };
}

function readU24BE(bytes, off) {
  return ((bytes[off] << 16) | (bytes[off + 1] << 8) | bytes[off + 2]) >>> 0;
}

function readI24BE(bytes, off) {
  const val = readU24BE(bytes, off);
  return val & 0x800000 ? val | ~0xffffff : val;
}

async function readBoundedBytesForDemux(file, maxBytes = 256 * 1024 * 1024) {
  if (!file || typeof file.slice !== 'function') {
    throw new Error('Demuxer requires a valid File or Blob.');
  }
  if (file.size > maxBytes) {
    throw new Error(`Pure-JS container demux safety ceiling is ${formatBytes(maxBytes)} on mobile browsers.`);
  }
  const buf = await file.arrayBuffer();
  return new Uint8Array(buf);
}

/**
 * Pure-JS FLV (Flash Video) Demuxer -> Zero-Reencode +faststart MP4 Remuxer.
 * Supports H.264/AVC (CodecID 7), Enhanced FLV HEVC (`hvc1`), and AAC audio.
 */
export async function demuxFlvToMp4(file, { targetBitrateMbps = null, fallbackWidth = 1080, fallbackHeight = 1920, fallbackFps = 60 } = {}) {
  const bytes = await readBoundedBytesForDemux(file);
  if (bytes.length < 13 || bytes[0] !== 0x46 || bytes[1] !== 0x4c || bytes[2] !== 0x56) {
    throw new Error('Input file does not contain a valid FLV header.');
  }

  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const dataOffset = view.getUint32(5, false);
  let cursor = Math.max(9, dataOffset) + 4; // skip Header + PreviousTagSize0

  let videoCodec = 'h264';
  let avcConfigDesc = null;
  let audioConfigDesc = null;
  const videoChunks = [];
  const audioChunks = [];

  while (cursor + 11 <= bytes.length) {
    const tagType = bytes[cursor] & 0x1f;
    const dataSize = readU24BE(bytes, cursor + 1);
    const tsLower = readU24BE(bytes, cursor + 4);
    const tsUpper = bytes[cursor + 7];
    const timestampMs = ((tsUpper << 24) | tsLower) >>> 0;
    const payloadStart = cursor + 11;
    const payloadEnd = payloadStart + dataSize;
    if (payloadEnd > bytes.length) break;

    if (tagType === 9 && dataSize >= 5) {
      const b0 = bytes[payloadStart];
      const isExHeader = (b0 & 0x80) !== 0;
      const frameType = (b0 >>> 4) & (isExHeader ? 0x07 : 0x0f);
      const isKey = frameType === 1;

      if (isExHeader && dataSize >= 5) {
        const packetType = b0 & 0x0f;
        const fourCc = String.fromCharCode(
          bytes[payloadStart + 1],
          bytes[payloadStart + 2],
          bytes[payloadStart + 3],
          bytes[payloadStart + 4]
        );
        if (fourCc === 'hvc1') videoCodec = 'hevc';
        if (packetType === 0) {
          avcConfigDesc = bytes.slice(payloadStart + 5, payloadEnd);
        } else if (packetType === 1 || packetType === 3) {
          const ctsMs = packetType === 1 && dataSize >= 8 ? readI24BE(bytes, payloadStart + 5) : 0;
          const sampleOff = packetType === 1 ? payloadStart + 8 : payloadStart + 5;
          if (sampleOff < payloadEnd) {
            videoChunks.push({ data: bytes.subarray(sampleOff, payloadEnd), dtsMs: timestampMs, ctsMs, isKey });
          }
        }
      } else {
        const codecId = b0 & 0x0f;
        if (codecId === 7) {
          videoCodec = 'h264';
          const pktType = bytes[payloadStart + 1];
          const ctsMs = readI24BE(bytes, payloadStart + 2);
          if (pktType === 0) {
            avcConfigDesc = bytes.slice(payloadStart + 5, payloadEnd);
          } else if (pktType === 1 && payloadStart + 5 < payloadEnd) {
            videoChunks.push({ data: bytes.subarray(payloadStart + 5, payloadEnd), dtsMs: timestampMs, ctsMs, isKey });
          }
        }
      }
    } else if (tagType === 8 && dataSize >= 2) {
      const soundFormat = (bytes[payloadStart] >>> 4) & 0x0f;
      if (soundFormat === 10) {
        const aacPktType = bytes[payloadStart + 1];
        if (aacPktType === 0) {
          audioConfigDesc = bytes.slice(payloadStart + 2, payloadEnd);
        } else if (aacPktType === 1 && payloadStart + 2 < payloadEnd) {
          audioChunks.push({ data: bytes.subarray(payloadStart + 2, payloadEnd), dtsMs: timestampMs });
        }
      }
    }

    cursor = payloadEnd + 4; // + PreviousTagSizeN
  }

  if (!videoChunks.length) {
    throw new Error('No H.264 or HEVC video frames found inside FLV stream.');
  }

  let width = fallbackWidth;
  let height = fallbackHeight;
  if (avcConfigDesc && videoCodec === 'h264' && avcConfigDesc.length >= 10) {
    const spsLen = (avcConfigDesc[6] << 8) | avcConfigDesc[7];
    if (8 + spsLen <= avcConfigDesc.length) {
      const sps = parseAvcSps(avcConfigDesc.subarray(8, 8 + spsLen));
      if (sps?.width && sps?.height) {
        width = sps.width;
        height = sps.height;
      }
    }
  }

  const avgDeltaMs = videoChunks.length > 1
    ? Math.max(2, (videoChunks[videoChunks.length - 1].dtsMs - videoChunks[0].dtsMs) / (videoChunks.length - 1))
    : 1000 / fallbackFps;
  const estFps = Math.max(1, Math.min(480, Math.round(1000 / avgDeltaMs)));

  const muxer = new Mp4Muxer({
    width,
    height,
    fps: estFps,
    codec: videoCodec,
    hasAudio: audioChunks.length > 0,
    targetVideoBitrateBps: targetBitrateMbps ? Math.round(targetBitrateMbps * 1_000_000) : null
  });

  for (let i = 0; i < videoChunks.length; i++) {
    const cur = videoChunks[i];
    const nextDts = i + 1 < videoChunks.length ? videoChunks[i + 1].dtsMs : cur.dtsMs + avgDeltaMs;
    const durUs = Math.max(1000, Math.round((nextDts - cur.dtsMs) * 1000));
    muxer.addVideoChunk(cur.data, {
      isKey: cur.isKey,
      decoderConfig: i === 0 && avcConfigDesc ? { description: avcConfigDesc } : null,
      durationUs: durUs,
      ctsOffsetUs: Math.round(cur.ctsMs * 1000),
      isAnnexB: false
    });
  }

  for (let i = 0; i < audioChunks.length; i++) {
    const cur = audioChunks[i];
    const nextDts = i + 1 < audioChunks.length ? audioChunks[i + 1].dtsMs : cur.dtsMs + 21.333;
    muxer.addAudioChunk(cur.data, {
      decoderConfig: i === 0 && audioConfigDesc ? { description: audioConfigDesc } : null,
      durationUs: Math.max(1000, Math.round((nextDts - cur.dtsMs) * 1000))
    });
  }

  const muxed = muxer.finalizeToBlobParts();
  const outName = `${(file.name || 'clip').replace(/\.[^.]+$/, '')}_tmx_remux.mp4`;
  return {
    outputFile: new File(muxed.parts, outName, { type: 'video/mp4', lastModified: Date.now() }),
    muxStats: muxed,
    demuxer: 'pure-js-flv-remux'
  };
}

function parsePesTimestamp90kHz(bytes, off) {
  const b0 = bytes[off];
  const b1 = bytes[off + 1];
  const b2 = bytes[off + 2];
  const b3 = bytes[off + 3];
  const b4 = bytes[off + 4];
  const p32_30 = (b0 & 0x0e) >>> 1;
  const p29_15 = ((b1 << 7) | (b2 >>> 1)) & 0x7fff;
  const p14_0 = ((b3 << 7) | (b4 >>> 1)) & 0x7fff;
  return Number((BigInt(p32_30) << 30n) | (BigInt(p29_15) << 15n) | BigInt(p14_0));
}

function splitPesAccessUnitsByAnnexBStart(esBytes) {
  const nals = [];
  let i = 0;
  let start = -1;
  while (i < esBytes.length - 3) {
    let sc = 0;
    if (esBytes[i] === 0 && esBytes[i + 1] === 0) {
      if (esBytes[i + 2] === 1) sc = 3;
      else if (esBytes[i + 2] === 0 && esBytes[i + 3] === 1) sc = 4;
    }
    if (sc > 0) {
      if (start >= 0) nals.push(esBytes.subarray(start, i));
      start = i;
      i += sc;
      continue;
    }
    i += 1;
  }
  if (start >= 0) nals.push(esBytes.subarray(start));
  return nals;
}

/**
 * Pure-JS MPEG-TS (188-byte Transport Stream) Demuxer -> Zero-Reencode +faststart MP4 Remuxer.
 * Parses PAT -> PMT, identifies H.264 (0x1B) / HEVC (0x24) & ADTS AAC (0x0F), extracts PTS timestamps.
 */
export async function demuxMpegTsToMp4(file, { targetBitrateMbps = null, fallbackWidth = 1080, fallbackHeight = 1920, fallbackFps = 60 } = {}) {
  const bytes = await readBoundedBytesForDemux(file);
  if (bytes.length < 376 || bytes[0] !== 0x47 || bytes[188] !== 0x47) {
    throw new Error('Input file does not start with valid 188-byte MPEG-TS 0x47 sync packets.');
  }

  let pmtPid = null;
  let videoPid = null;
  let videoCodec = 'h264';
  let audioPid = null;

  const videoPesPayloads = [];
  const audioRawBuffers = [];
  let currentVideoPes = null;

  const flushCurrentVideoPes = () => {
    if (currentVideoPes && currentVideoPes.chunks.length) {
      const len = currentVideoPes.chunks.reduce((s, c) => s + c.length, 0);
      const merged = new Uint8Array(len);
      let off = 0;
      for (const c of currentVideoPes.chunks) {
        merged.set(c, off);
        off += c.length;
      }
      videoPesPayloads.push({ data: merged, pts90: currentVideoPes.pts90 });
    }
    currentVideoPes = null;
  };

  for (let off = 0; off + 188 <= bytes.length; off += 188) {
    if (bytes[off] !== 0x47) continue;
    const pusi = (bytes[off + 1] & 0x40) !== 0;
    const pid = ((bytes[off + 1] & 0x1f) << 8) | bytes[off + 2];
    const afc = (bytes[off + 3] >>> 4) & 0x03;

    let pOff = off + 4;
    if (afc === 2) continue; // adaptation only
    if (afc === 3) {
      const adaptLen = bytes[pOff];
      pOff += 1 + adaptLen;
    }
    if (pOff >= off + 188) continue;

    if (pid === 0x0000 && pusi) {
      const ptr = bytes[pOff];
      const sec = pOff + 1 + ptr;
      if (sec + 12 <= off + 188 && bytes[sec] === 0x00) {
        const secLen = ((bytes[sec + 1] & 0x0f) << 8) | bytes[sec + 2];
        const patEnd = Math.min(off + 188, sec + 3 + secLen - 4);
        for (let j = sec + 8; j + 4 <= patEnd; j += 4) {
          const progNum = (bytes[j] << 8) | bytes[j + 1];
          const p = ((bytes[j + 2] & 0x1f) << 8) | bytes[j + 3];
          if (progNum !== 0 && pmtPid === null) {
            pmtPid = p;
            break;
          }
        }
      }
      continue;
    }

    if (pmtPid !== null && pid === pmtPid && pusi) {
      const ptr = bytes[pOff];
      const sec = pOff + 1 + ptr;
      if (sec + 12 <= off + 188 && bytes[sec] === 0x02) {
        const secLen = ((bytes[sec + 1] & 0x0f) << 8) | bytes[sec + 2];
        const progInfoLen = ((bytes[sec + 10] & 0x0f) << 8) | bytes[sec + 11];
        const pmtEnd = Math.min(off + 188, sec + 3 + secLen - 4);
        let j = sec + 12 + progInfoLen;
        while (j + 5 <= pmtEnd) {
          const streamType = bytes[j];
          const ePid = ((bytes[j + 1] & 0x1f) << 8) | bytes[j + 2];
          const esInfoLen = ((bytes[j + 3] & 0x0f) << 8) | bytes[j + 4];
          if (streamType === 0x1b && videoPid === null) { videoPid = ePid; videoCodec = 'h264'; }
          else if (streamType === 0x24 && videoPid === null) { videoPid = ePid; videoCodec = 'hevc'; }
          else if (streamType === 0x0f && audioPid === null) { audioPid = ePid; }
          j += 5 + esInfoLen;
        }
      }
      continue;
    }

    if (videoPid !== null && pid === videoPid) {
      if (pusi && bytes[pOff] === 0 && bytes[pOff + 1] === 0 && bytes[pOff + 2] === 1) {
        flushCurrentVideoPes();
        const ptsFlags = (bytes[pOff + 7] >>> 6) & 0x03;
        const pesHeaderLen = bytes[pOff + 8];
        let pts90 = null;
        if ((ptsFlags & 0x02) && pOff + 14 <= off + 188) {
          pts90 = parsePesTimestamp90kHz(bytes, pOff + 9);
        }
        const esStart = pOff + 9 + pesHeaderLen;
        currentVideoPes = { pts90, chunks: esStart < off + 188 ? [bytes.subarray(esStart, off + 188)] : [] };
      } else if (currentVideoPes) {
        currentVideoPes.chunks.push(bytes.subarray(pOff, off + 188));
      }
      continue;
    }

    if (audioPid !== null && pid === audioPid) {
      if (pusi && bytes[pOff] === 0 && bytes[pOff + 1] === 0 && bytes[pOff + 2] === 1) {
        const pesHeaderLen = bytes[pOff + 8];
        const esStart = pOff + 9 + pesHeaderLen;
        if (esStart < off + 188) audioRawBuffers.push(bytes.subarray(esStart, off + 188));
      } else {
        audioRawBuffers.push(bytes.subarray(pOff, off + 188));
      }
    }
  }
  flushCurrentVideoPes();

  if (!videoPesPayloads.length) {
    throw new Error('No H.264 or HEVC elementary video PID detected in MPEG-TS stream.');
  }

  let width = fallbackWidth;
  let height = fallbackHeight;
  const firstNals = splitPesAccessUnitsByAnnexBStart(videoPesPayloads[0].data);
  for (const n of firstNals) {
    const startOffset = n[2] === 1 ? 3 : 4;
    const rawNal = n.subarray(startOffset);
    if (videoCodec === 'h264' && (rawNal[0] & 0x1f) === 7) {
      const sps = parseAvcSps(rawNal);
      if (sps?.width) { width = sps.width; height = sps.height; break; }
    } else if (videoCodec === 'hevc' && ((rawNal[0] >>> 1) & 0x3f) === 33) {
      const sps = parseHevcSps(rawNal);
      if (sps?.width) { width = sps.width; height = sps.height; break; }
    }
  }

  let adtsResult = { frames: [], sampleRate: 48000, channels: 2, audioSpecificConfig: null };
  if (audioRawBuffers.length) {
    const aLen = audioRawBuffers.reduce((s, c) => s + c.length, 0);
    const mergedAudio = new Uint8Array(aLen);
    let aOff = 0;
    for (const c of audioRawBuffers) { mergedAudio.set(c, aOff); aOff += c.length; }
    adtsResult = splitAdtsAacFrames(mergedAudio);
  }

  const ptsSamples = videoPesPayloads.filter((p) => p.pts90 != null);
  const avgTicks90 = ptsSamples.length > 1
    ? Math.max(150, (ptsSamples[ptsSamples.length - 1].pts90 - ptsSamples[0].pts90) / (ptsSamples.length - 1))
    : Math.round(90000 / fallbackFps);
  const estFps = Math.max(1, Math.min(480, Math.round(90000 / avgTicks90)));

  const muxer = new Mp4Muxer({
    width,
    height,
    fps: estFps,
    codec: videoCodec,
    hasAudio: adtsResult.frames.length > 0,
    audioSampleRate: adtsResult.sampleRate,
    audioChannels: adtsResult.channels,
    targetVideoBitrateBps: targetBitrateMbps ? Math.round(targetBitrateMbps * 1_000_000) : null
  });

  for (let i = 0; i < videoPesPayloads.length; i++) {
    const cur = videoPesPayloads[i];
    const next = videoPesPayloads[i + 1];
    const ticks = cur.pts90 != null && next?.pts90 != null && next.pts90 > cur.pts90
      ? next.pts90 - cur.pts90
      : avgTicks90;
    const durationUs = Math.max(1000, Math.round((ticks / 90000) * 1_000_000));
    muxer.addVideoChunk(cur.data, { durationUs, isAnnexB: true });
  }

  const audioFrameUs = Math.round((1024 / adtsResult.sampleRate) * 1_000_000);
  for (let i = 0; i < adtsResult.frames.length; i++) {
    muxer.addAudioChunk(adtsResult.frames[i], {
      decoderConfig: i === 0 ? { description: adtsResult.audioSpecificConfig } : null,
      durationUs: audioFrameUs
    });
  }

  const muxed = muxer.finalizeToBlobParts();
  const outName = `${(file.name || 'stream').replace(/\.[^.]+$/, '')}_tmx_remux.mp4`;
  return {
    outputFile: new File(muxed.parts, outName, { type: 'video/mp4', lastModified: Date.now() }),
    muxStats: muxed,
    demuxer: 'pure-js-mpegts-remux'
  };
}

function readEbmlVint(bytes, offset, keepMarkerBit = false) {
  if (offset >= bytes.length) return null;
  const first = bytes[offset];
  if (first === 0) return null;
  let len = 1;
  let mask = 0x80;
  while (len <= 8 && (first & mask) === 0) {
    mask >>>= 1;
    len += 1;
  }
  if (len > 8 || offset + len > bytes.length) return null;
  let val = BigInt(keepMarkerBit ? first : (first & (mask - 1)));
  for (let i = 1; i < len; i++) {
    val = (val << 8n) | BigInt(bytes[offset + i]);
  }
  const allOnes = !keepMarkerBit && val === (1n << BigInt(len * 7)) - 1n;
  return { value: allOnes ? -1 : Number(val), rawValue: Number(val), length: len };
}

function readEbmlUint(bytes, start, len) {
  let v = 0;
  for (let i = 0; i < len && start + i < bytes.length; i++) {
    v = v * 256 + bytes[start + i];
  }
  return v;
}

/**
 * Pure-JS EBML / Matroska (.mkv) Demuxer -> Zero-Reencode +faststart MP4 Remuxer.
 * Supports V_MPEG4/ISO/AVC (avcC CodecPrivate), V_MPEGH/ISO/HEVC (hvcC CodecPrivate), and A_AAC.
 */
export async function demuxEbmlToMp4(file, { targetBitrateMbps = null, fallbackFps = 60 } = {}) {
  const bytes = await readBoundedBytesForDemux(file);
  if (bytes.length < 16 || bytes[0] !== 0x1a || bytes[1] !== 0x45 || bytes[2] !== 0xdf || bytes[3] !== 0xa3) {
    throw new Error('Input file does not contain a valid EBML/MKV/WebM header.');
  }

  let timecodeScaleNs = 1_000_000;
  const trackMap = new Map();
  const videoBlocks = [];
  const audioBlocks = [];

  const EBML_CONTAINERS = new Set([
    0x1a45dfa3, 0x18538067, 0x1549a966, 0x1654ae6b, 0xae, 0xe0, 0xe1, 0x1f43b675
  ]);

  let currentTrack = null;
  let clusterTimecode = 0;

  const walkElements = (start, end) => {
    let cursor = start;
    while (cursor < end) {
      const idV = readEbmlVint(bytes, cursor, true);
      if (!idV) break;
      cursor += idV.length;
      const sizeV = readEbmlVint(bytes, cursor, false);
      if (!sizeV) break;
      cursor += sizeV.length;
      const elemSize = sizeV.value < 0 ? (end - cursor) : Math.min(end - cursor, sizeV.value);
      const payloadEnd = cursor + elemSize;
      const id = idV.rawValue;

      if (id === 0xae) {
        currentTrack = { trackNumber: 0, trackType: 0, codecId: '', codecPrivate: null, width: 1080, height: 1920, sampleRate: 48000, channels: 2 };
        walkElements(cursor, payloadEnd);
        if (currentTrack.trackNumber > 0) trackMap.set(currentTrack.trackNumber, currentTrack);
        currentTrack = null;
      } else if (id === 0x1f43b675) {
        clusterTimecode = 0;
        walkElements(cursor, payloadEnd);
      } else if (EBML_CONTAINERS.has(id)) {
        walkElements(cursor, payloadEnd);
      } else if (id === 0x2ad7b1) {
        timecodeScaleNs = readEbmlUint(bytes, cursor, elemSize) || 1_000_000;
      } else if (id === 0xd7 && currentTrack) {
        currentTrack.trackNumber = readEbmlUint(bytes, cursor, elemSize);
      } else if (id === 0x83 && currentTrack) {
        currentTrack.trackType = readEbmlUint(bytes, cursor, elemSize);
      } else if (id === 0x86 && currentTrack) {
        currentTrack.codecId = new TextDecoder().decode(bytes.subarray(cursor, payloadEnd)).replace(/\0+$/, '');
      } else if (id === 0x63a2 && currentTrack) {
        currentTrack.codecPrivate = bytes.slice(cursor, payloadEnd);
      } else if (id === 0xb0 && currentTrack) {
        currentTrack.width = readEbmlUint(bytes, cursor, elemSize);
      } else if (id === 0xba && currentTrack) {
        currentTrack.height = readEbmlUint(bytes, cursor, elemSize);
      } else if (id === 0xb5 && currentTrack && elemSize === 4) {
        currentTrack.sampleRate = Math.round(new DataView(bytes.buffer, bytes.byteOffset + cursor, 4).getFloat32(0, false)) || 48000;
      } else if (id === 0x9f && currentTrack) {
        currentTrack.channels = readEbmlUint(bytes, cursor, elemSize) || 2;
      } else if (id === 0xe7) {
        clusterTimecode = readEbmlUint(bytes, cursor, elemSize);
      } else if (id === 0xa3 && elemSize >= 4) {
        const tn = readEbmlVint(bytes, cursor, false);
        if (tn && cursor + tn.length + 3 <= payloadEnd) {
          const relTs = new DataView(bytes.buffer, bytes.byteOffset + cursor + tn.length, 2).getInt16(0, false);
          const flags = bytes[cursor + tn.length + 2];
          const isKey = (flags & 0x80) !== 0;
          const payload = bytes.subarray(cursor + tn.length + 3, payloadEnd);
          const tsMs = ((clusterTimecode + relTs) * timecodeScaleNs) / 1_000_000;
          const trk = trackMap.get(tn.value);
          if (trk?.trackType === 1) {
            videoBlocks.push({ data: payload, tsMs, isKey });
          } else if (trk?.trackType === 2) {
            audioBlocks.push({ data: payload, tsMs });
          }
        }
      }

      cursor = payloadEnd;
    }
  };

  walkElements(0, bytes.length);

  const vTrack = Array.from(trackMap.values()).find((t) => t.trackType === 1);
  if (!vTrack || !videoBlocks.length) {
    throw new Error('No video track blocks found inside MKV/WebM stream.');
  }

  let codec = null;
  if (vTrack.codecId === 'V_MPEG4/ISO/AVC') codec = 'h264';
  else if (vTrack.codecId === 'V_MPEGH/ISO/HEVC') codec = 'hevc';
  else if (vTrack.codecId === 'V_VP9') codec = 'vp9';
  else if (vTrack.codecId === 'V_AV1') codec = 'av1';
  if (!codec) {
    throw new Error(`MKV CodecID "${vTrack.codecId}" requires full WebCodecs decode+encode (unsupported for lossless MP4 remux).`);
  }

  const aTrack = Array.from(trackMap.values()).find((t) => t.trackType === 2 && /^A_AAC/i.test(t.codecId));
  const avgDeltaMs = videoBlocks.length > 1
    ? Math.max(2, (videoBlocks[videoBlocks.length - 1].tsMs - videoBlocks[0].tsMs) / (videoBlocks.length - 1))
    : 1000 / fallbackFps;
  const estFps = Math.max(1, Math.min(480, Math.round(1000 / avgDeltaMs)));

  const muxer = new Mp4Muxer({
    width: vTrack.width || 1080,
    height: vTrack.height || 1920,
    fps: estFps,
    codec,
    hasAudio: Boolean(aTrack && audioBlocks.length),
    audioSampleRate: aTrack?.sampleRate || 48000,
    audioChannels: aTrack?.channels || 2,
    targetVideoBitrateBps: targetBitrateMbps ? Math.round(targetBitrateMbps * 1_000_000) : null
  });

  for (let i = 0; i < videoBlocks.length; i++) {
    const cur = videoBlocks[i];
    const nextTs = i + 1 < videoBlocks.length ? videoBlocks[i + 1].tsMs : cur.tsMs + avgDeltaMs;
    const durationUs = Math.max(1000, Math.round((nextTs - cur.tsMs) * 1000));
    muxer.addVideoChunk(cur.data, {
      isKey: cur.isKey,
      decoderConfig: i === 0 && vTrack.codecPrivate ? { description: vTrack.codecPrivate } : null,
      durationUs,
      isAnnexB: false
    });
  }

  if (aTrack && audioBlocks.length) {
    for (let i = 0; i < audioBlocks.length; i++) {
      const cur = audioBlocks[i];
      const nextTs = i + 1 < audioBlocks.length ? audioBlocks[i + 1].tsMs : cur.tsMs + 21.333;
      muxer.addAudioChunk(cur.data, {
        decoderConfig: i === 0 && aTrack.codecPrivate ? { description: aTrack.codecPrivate } : null,
        durationUs: Math.max(1000, Math.round((nextTs - cur.tsMs) * 1000))
      });
    }
  }

  const muxed = muxer.finalizeToBlobParts();
  const outName = `${(file.name || 'video').replace(/\.[^.]+$/, '')}_tmx_remux.mp4`;
  return {
    outputFile: new File(muxed.parts, outName, { type: 'video/mp4', lastModified: Date.now() }),
    muxStats: muxed,
    demuxer: 'pure-js-ebml-remux'
  };
}

/**
 * Pure-JS RIFF/AVI H.264/HEVC Demuxer -> Zero-Reencode +faststart MP4 Remuxer.
 */
export async function demuxAviToMp4(file, { targetBitrateMbps = null } = {}) {
  const bytes = await readBoundedBytesForDemux(file);
  if (bytes.length < 24 || String.fromCharCode(...bytes.subarray(0, 4)) !== 'RIFF' || String.fromCharCode(...bytes.subarray(8, 12)) !== 'AVI ') {
    throw new Error('Input file is not a valid RIFF/AVI container.');
  }

  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let width = 1080;
  let height = 1920;
  let fps = 30;
  let codec = null;
  const videoChunks = [];

  const scanChunks = (start, end) => {
    let cursor = start;
    while (cursor + 8 <= end) {
      const fourcc = String.fromCharCode(bytes[cursor], bytes[cursor + 1], bytes[cursor + 2], bytes[cursor + 3]);
      const sz = view.getUint32(cursor + 4, true);
      const dataStart = cursor + 8;
      const dataEnd = Math.min(end, dataStart + sz);

      if (fourcc === 'LIST' && dataStart + 4 <= dataEnd) {
        scanChunks(dataStart + 4, dataEnd);
      } else if (fourcc === 'avih' && dataStart + 40 <= dataEnd) {
        const usPerFrame = view.getUint32(dataStart, true);
        if (usPerFrame > 0) fps = Math.max(1, Math.min(480, Math.round(1_000_000 / usPerFrame)));
        const w = view.getUint32(dataStart + 32, true);
        const h = view.getUint32(dataStart + 36, true);
        if (w > 0 && h > 0) { width = w; height = h; }
      } else if (fourcc === 'strf' && dataStart + 20 <= dataEnd && !codec) {
        const comp = String.fromCharCode(bytes[dataStart + 16], bytes[dataStart + 17], bytes[dataStart + 18], bytes[dataStart + 19]);
        if (/^(H264|h264|X264|x264|avc1|AVC1)$/.test(comp)) codec = 'h264';
        else if (/^(HEVC|H265|hvc1|hev1)$/.test(comp)) codec = 'hevc';
      } else if ((fourcc === '00dc' || fourcc === '00db') && dataStart < dataEnd) {
        videoChunks.push(bytes.subarray(dataStart, dataEnd));
      }

      cursor = dataStart + sz + (sz & 1);
    }
  };

  scanChunks(12, bytes.length);
  if (!codec || !videoChunks.length) {
    throw new Error('AVI stream is not H.264/HEVC Annex-B; use WebCodecs or Python FFmpeg Companion to transcode.');
  }

  const muxer = new Mp4Muxer({
    width,
    height,
    fps,
    codec,
    targetVideoBitrateBps: targetBitrateMbps ? Math.round(targetBitrateMbps * 1_000_000) : null
  });
  const durUs = Math.round(1_000_000 / fps);
  for (const ch of videoChunks) {
    muxer.addVideoChunk(ch, { durationUs: durUs, isAnnexB: true });
  }

  const muxed = muxer.finalizeToBlobParts();
  const outName = `${(file.name || 'clip').replace(/\.[^.]+$/, '')}_tmx_remux.mp4`;
  return {
    outputFile: new File(muxed.parts, outName, { type: 'video/mp4', lastModified: Date.now() }),
    muxStats: muxed,
    demuxer: 'pure-js-avi-remux'
  };
}

/**
 * [FORGE & INJECT] Unified Cross-Device Container Bypass & MP4 Atom Remux Pipeline:
 * 1) Inspects magic bytes cleanly across MP4, MOV, FLV, MPEG-TS, MKV, WebM, and AVI.
 * 2) MP4/MOV/M4V -> zero-reencode streaming forgeIsobmffStream (+faststart, tkhd/colr/btrt).
 * 3) FLV / MPEG-TS / MKV (H.264/HEVC) / AVI (H.264/HEVC) -> pure-JS lossless demux + +faststart MP4 mux!
 * 4) Finishes with binary self-audit (`inspectBinaryMediaHeader`).
 */
export async function executeContainerBypassRemuxPipeline({
  file,
  sourceMeta = null,
  targetBitrateMbps = null,
  rotationDegrees = null,
  targetFpsOverride = null,
  preserveHdr10Atoms = false
} = {}) {
  if (!file || typeof file.slice !== 'function') {
    throw new Error('No File or Blob supplied for container bypass remuxing.');
  }

  const headBuf = await file.slice(0, Math.min(file.size, 256 * 1024)).arrayBuffer();
  const head = new Uint8Array(headBuf);
  const meta = sourceMeta || inspectBinaryMediaHeader(headBuf, file.name, file.type, file.size);
  const fmt = meta?.containerFormat || '';

  let result;
  if (head[0] === 0x46 && head[1] === 0x4c && head[2] === 0x56) {
    result = await demuxFlvToMp4(file, { targetBitrateMbps });
  } else if (head[0] === 0x47 && head.length >= 377 && head[188] === 0x47 && head[376] === 0x47) {
    result = await demuxMpegTsToMp4(file, { targetBitrateMbps });
  } else if (head[0] === 0x1a && head[1] === 0x45 && head[2] === 0xdf && head[3] === 0xa3) {
    result = await demuxEbmlToMp4(file, { targetBitrateMbps });
  } else if (head.length >= 12 && String.fromCharCode(...head.subarray(0, 4)) === 'RIFF' && String.fromCharCode(...head.subarray(8, 12)) === 'AVI ') {
    result = await demuxAviToMp4(file, { targetBitrateMbps });
  } else if (/MP4|MOV|QuickTime/i.test(fmt) || ['ftyp', 'moov', 'mdat', 'free'].includes(String.fromCharCode(...head.subarray(4, 8)))) {
    return forgeMp4ContainerInBrowser({
      file,
      sourceMeta: meta,
      fastStart: true,
      rotationDegrees,
      targetBitrateMbps,
      targetFpsOverride,
      preserveHdr10Atoms
    });
  } else {
    throw new Error(`Container "${fmt || file.type || 'Unknown'}" cannot be losslessly remuxed; run WebCodecs GPU Encoder instead.`);
  }

  const verifyLen = Math.min(result.outputFile.size, 4 * 1024 * 1024);
  const verifyBuf = await result.outputFile.slice(0, verifyLen).arrayBuffer();
  const actualMeta = inspectBinaryMediaHeader(verifyBuf, result.outputFile.name, 'video/mp4', result.outputFile.size);

  return {
    outputFile: result.outputFile,
    actualMeta,
    mutations: [`${result.demuxer} -> +faststart MP4`],
    demuxer: result.demuxer,
    historyEntry: {
      mode: 'container_bypass_remux',
      timestamp: new Date().toISOString(),
      originalSize: file.size,
      processedSize: result.outputFile.size,
      operation: `Zero-Reencode Remux (${result.demuxer} -> MP4)`
    }
  };
}


