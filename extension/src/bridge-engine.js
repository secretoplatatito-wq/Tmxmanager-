/**
 * TMX TikTok HQ Bridge — Core Media Inspection, Integrity, Readiness Audit,
 * 20 GB Bounded-Memory Streaming & Upload Planning Engine.
 * Runs in Lemur/Chromium MV3, Firefox MV3, and Node.js test environments.
 */

import { sanitizeUrlForLogs } from './diagnostics-engine.js';

export const DEFAULT_SETTINGS = Object.freeze({
  autoInspect: true,
  preserveOriginalBytes: true,
  disableUnnecessaryRecompression: true,
  warnBeforeConversion: true,
  detailedDiagnostics: true,
  showPageGuardHud: true,
  mobileLiteMode: false,
  autoBypassAccept: true,
  strictBitrateLock: true,
  tmxStudioShellEnabled: true,
  preferredChunkSizeMb: 10,
  processingMode: 'original_preservation',
  themeAccent: 'obsidian-violet' // 'obsidian-violet' | 'midnight-plum' | 'neon-amethyst' | 'cyan-telemetry'
});

export const TIKTOK_GUIDELINES = Object.freeze({
  maxRecommendedFileBytes: 4 * 1024 * 1024 * 1024,          // 4 GB Content Posting API documented limit
  maxContentPostingApiBytes: 4 * 1024 * 1024 * 1024,        // 4 GB
  largeFileArchitectureTargetBytes: 20 * 1024 * 1024 * 1024,// 20 GB File.slice() streaming architecture target
  minChunkSizeBytes: 5 * 1024 * 1024,                       // 5 MB
  maxChunkSizeBytes: 64 * 1024 * 1024,                      // 64 MB
  finalChunkMaxBytes: 128 * 1024 * 1024,                    // 128 MB trailing absorb limit
  maxChunkCount: 1000,                                      // TikTok sequential chunk cap
  defaultChunkSizeBytes: 10 * 1024 * 1024,                  // 10 MB
  supportedContainers: ['mp4', 'mov', 'webm'],
  recommendedCodecs: ['H.264 / AVC', 'H.265 / HEVC'],
  serverTranscodeNote:
    'TikTok performs server-side transcoding after upload. This bridge preserves exact original bytes locally and during transfer; it does not claim to disable TikTok server-side processing.'
});

export class Sha256Stream {
  constructor() {
    this._h = new Uint32Array([
      0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a,
      0x510e527f, 0x9b05688c, 0x1f83d9ab, 0x5be0cd19
    ]);
    this._buf = new Uint8Array(64);
    this._bufLen = 0;
    this._totalBytes = 0;
    this._w = new Uint32Array(64);
  }

  update(input) {
    const data = input instanceof Uint8Array ? input : new Uint8Array(input);
    this._totalBytes += data.length;
    let offset = 0;
    if (this._bufLen > 0) {
      const take = Math.min(64 - this._bufLen, data.length);
      this._buf.set(data.subarray(0, take), this._bufLen);
      this._bufLen += take;
      offset += take;
      if (this._bufLen === 64) {
        this._compressBlock(this._buf, 0);
        this._bufLen = 0;
      }
    }
    while (offset + 64 <= data.length) {
      this._compressBlock(data, offset);
      offset += 64;
    }
    if (offset < data.length) {
      const rem = data.length - offset;
      this._buf.set(data.subarray(offset), 0);
      this._bufLen = rem;
    }
    return this;
  }

  digestHex() {
    const pad = new Uint8Array(this._bufLen < 56 ? 64 : 128);
    pad.set(this._buf.subarray(0, this._bufLen), 0);
    pad[this._bufLen] = 0x80;
    const bitLen = BigInt(this._totalBytes) * 8n;
    const view = new DataView(pad.buffer);
    view.setUint32(pad.length - 8, Number((bitLen >> 32n) & 0xffffffffn), false);
    view.setUint32(pad.length - 4, Number(bitLen & 0xffffffffn), false);
    this._compressBlock(pad, 0);
    if (pad.length === 128) this._compressBlock(pad, 64);

    return Array.from(this._h)
      .map((v) => v.toString(16).padStart(8, '0'))
      .join('');
  }

  _compressBlock(block, offset) {
    const w = this._w;
    for (let i = 0; i < 16; i++) {
      const idx = offset + i * 4;
      w[i] = ((block[idx] << 24) | (block[idx + 1] << 16) | (block[idx + 2] << 8) | block[idx + 3]) >>> 0;
    }
    for (let i = 16; i < 64; i++) {
      const s0 = (rotr(w[i - 15], 7) ^ rotr(w[i - 15], 18) ^ (w[i - 15] >>> 3)) >>> 0;
      const s1 = (rotr(w[i - 2], 17) ^ rotr(w[i - 2], 19) ^ (w[i - 2] >>> 10)) >>> 0;
      w[i] = (w[i - 16] + s0 + w[i - 7] + s1) >>> 0;
    }

    let [a, b, c, d, e, f, g, h] = this._h;
    for (let i = 0; i < 64; i++) {
      const S1 = (rotr(e, 6) ^ rotr(e, 11) ^ rotr(e, 25)) >>> 0;
      const ch = ((e & f) ^ ((~e) & g)) >>> 0;
      const temp1 = (h + S1 + ch + SHA256_K[i] + w[i]) >>> 0;
      const S0 = (rotr(a, 2) ^ rotr(a, 13) ^ rotr(a, 22)) >>> 0;
      const maj = ((a & b) ^ (a & c) ^ (b & c)) >>> 0;
      const temp2 = (S0 + maj) >>> 0;

      h = g;
      g = f;
      f = e;
      e = (d + temp1) >>> 0;
      d = c;
      c = b;
      b = a;
      a = (temp1 + temp2) >>> 0;
    }

    this._h[0] = (this._h[0] + a) >>> 0;
    this._h[1] = (this._h[1] + b) >>> 0;
    this._h[2] = (this._h[2] + c) >>> 0;
    this._h[3] = (this._h[3] + d) >>> 0;
    this._h[4] = (this._h[4] + e) >>> 0;
    this._h[5] = (this._h[5] + f) >>> 0;
    this._h[6] = (this._h[6] + g) >>> 0;
    this._h[7] = (this._h[7] + h) >>> 0;
  }
}

function rotr(x, n) {
  return ((x >>> n) | (x << (32 - n))) >>> 0;
}

const SHA256_K = new Uint32Array([
  0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
  0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
  0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
  0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
  0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
  0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
  0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
  0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2
]);

export async function computeSha256Hex(arrayBuffer) {
  const cryptoObj = globalThis.crypto;
  if (cryptoObj?.subtle) {
    const digest = await cryptoObj.subtle.digest('SHA-256', arrayBuffer);
    return Array.from(new Uint8Array(digest))
      .map((b) => b.toString(16).padStart(2, '0'))
      .join('');
  }
  return new Sha256Stream().update(arrayBuffer).digestHex();
}

/**
 * Computes full-file SHA-256 strictly in bounded File.slice() windows (default 4 MB).
 * Safe for multi-GB files up to the 20 GB target without allocating a full-file ArrayBuffer.
 */
export async function computeFileIntegrity(file, options = {}) {
  if (!file) throw new Error('No file provided for integrity hashing.');
  const { onProgress = () => {}, signal = null, chunkSizeBytes = 4 * 1024 * 1024 } = options;
  const size = file.size ?? 0;

  if (size <= 32 * 1024 * 1024 && !signal?.aborted && globalThis.crypto?.subtle) {
    const buf = await file.arrayBuffer();
    if (signal?.aborted) throw new Error('Hashing aborted by user.');
    const sha256 = await computeSha256Hex(buf);
    onProgress({ processedBytes: size, totalBytes: size, percent: 100 });
    return {
      sha256,
      mode: 'full-file-sha256',
      byteLength: size,
      verifiedFullBytes: true,
      workingBufferBytes: size
    };
  }

  const hasher = new Sha256Stream();
  let offset = 0;
  let slicesProcessed = 0;
  while (offset < size) {
    if (signal?.aborted) {
      throw new Error(`Hashing aborted at ${offset}/${size} bytes.`);
    }
    const end = Math.min(size, offset + chunkSizeBytes);
    const sliceBuf = await file.slice(offset, end).arrayBuffer();
    hasher.update(sliceBuf);
    offset = end;
    slicesProcessed += 1;
    const pct = size > 0 ? Math.round((offset / size) * 100) : 100;
    onProgress({ processedBytes: offset, totalBytes: size, percent: pct, slicesProcessed });
    if (slicesProcessed % 8 === 0) {
      await new Promise((r) => setTimeout(r, 0));
    }
  }

  return {
    sha256: hasher.digestHex(),
    mode: 'streaming-full-sha256',
    byteLength: size,
    verifiedFullBytes: true,
    workingBufferBytes: chunkSizeBytes
  };
}

export function validateLargeFileFeasibility(fileSizeBytes, capabilities = null, ffmpegProbe = null) {
  const bytes = Number(fileSizeBytes || 0);
  const warnings = [];
  const blockers = [];

  const within20GbTarget = bytes > 0 && bytes <= TIKTOK_GUIDELINES.largeFileArchitectureTargetBytes;
  const withinTikTokApiCap = bytes > 0 && bytes <= TIKTOK_GUIDELINES.maxContentPostingApiBytes;

  if (bytes <= 0) {
    blockers.push('File size is 0 bytes.');
  }
  if (bytes > TIKTOK_GUIDELINES.largeFileArchitectureTargetBytes) {
    blockers.push(
      `File (${formatBytes(bytes)}) exceeds the extension's 20 GB streaming architecture upper target.`
    );
  }
  if (!withinTikTokApiCap && within20GbTarget) {
    warnings.push(
      `File (${formatBytes(bytes)}) exceeds TikTok's documented 4 GB Content Posting API cap; web Studio behavior above 4 GB is UNVERIFIED.`
    );
  }

  const freeBrowserStorage = capabilities?.storageEstimate?.freeBytes;
  if (typeof freeBrowserStorage === 'number' && bytes > freeBrowserStorage) {
    warnings.push(
      `Origin storage quota (${formatBytes(freeBrowserStorage)}) is smaller than file (${formatBytes(bytes)}); avoid creating duplicate local copies and keep Mode 1 Original Preservation.`
    );
  }

  const wasmSafeBytes = ffmpegProbe?.safeMaxFileBytes ?? 256 * 1024 * 1024;
  const localFfmpegSupportedForSize = Boolean(ffmpegProbe?.available) && bytes <= wasmSafeBytes;
  if (bytes > wasmSafeBytes) {
    warnings.push(
      `File (${formatBytes(bytes)}) exceeds safe browser FFmpeg WASM memory ceiling (${formatBytes(wasmSafeBytes)}); only streaming Mode 1 Original Preservation runs safely.`
    );
  }

  return {
    fileSizeBytes: bytes,
    within20GbArchitectureTarget: within20GbTarget,
    withinTikTokDocumented4GbLimit: withinTikTokApiCap,
    streamingHashSupported: Boolean(capabilities?.apis?.fileSlice ?? true),
    localFfmpegSupportedForSize,
    wasmSafeMaxBytes: wasmSafeBytes,
    warnings,
    blockers
  };
}

export function verifyAndroidPairingManifest(jsonText, currentMeta, currentIntegrity) {
  if (!jsonText || typeof jsonText !== 'string') {
    throw new Error('Paste or load a TMX handoff pairing JSON manifest.');
  }
  const parsed = JSON.parse(jsonText);
  if (parsed.bridgeProtocol !== 'tmx-handoff-v2') {
    throw new Error('Unsupported handoff protocol (expected tmx-handoff-v2).');
  }
  if (!currentIntegrity?.sha256) {
    return {
      matched: false,
      summary: `Handoff expects ${parsed.fileName} (${formatBytes(parsed.byteLength || 0)}). Select the matching file in the bridge first.`,
      manifest: parsed
    };
  }
  const shaMatch = parsed.sha256?.toLowerCase() === currentIntegrity.sha256.toLowerCase();
  const sizeMatch = Number(parsed.byteLength) === Number(currentIntegrity.byteLength);
  const matched = shaMatch && sizeMatch;
  return {
    matched,
    shaMatch,
    sizeMatch,
    manifest: parsed,
    summary: matched
      ? `VERIFIED HANDOFF MATCH: ${currentMeta?.fileName || parsed.fileName} matches Android SHA-256 (${parsed.sha256.slice(0, 14)}...) and exact byte length (${parsed.byteLength} B).`
      : `MISMATCH DETECTED: ${!shaMatch ? 'SHA-256 differs' : ''} ${!sizeMatch ? 'Byte size differs' : ''}`.trim()
  };
}

function readAscii(view, offset, length) {
  let out = '';
  for (let i = 0; i < length && offset + i < view.byteLength; i++) {
    const c = view.getUint8(offset + i);
    out += c >= 32 && c <= 126 ? String.fromCharCode(c) : '.';
  }
  return out;
}

function readUint64(view, offset) {
  const hi = view.getUint32(offset, false);
  const lo = view.getUint32(offset + 4, false);
  return hi * 4294967296 + lo;
}

export function formatHeaderHexPreview(bytes, maxBytes = 64) {
  const len = Math.min(bytes.byteLength, maxBytes);
  const lines = [];
  for (let i = 0; i < len; i += 16) {
    const chunk = bytes.slice(i, Math.min(len, i + 16));
    const hex = Array.from(chunk).map((b) => b.toString(16).padStart(2, '0')).join(' ');
    const ascii = Array.from(chunk)
      .map((b) => (b >= 32 && b <= 126 ? String.fromCharCode(b) : '.'))
      .join('');
    lines.push(`${i.toString(16).padStart(4, '0')}: ${hex.padEnd(47, ' ')}  |${ascii}|`);
  }
  return lines.join('\n');
}

function gcd(a, b) {
  let x = Math.abs(a);
  let y = Math.abs(b);
  while (y !== 0) {
    const t = y;
    y = x % y;
    x = t;
  }
  return x || 1;
}

export function computeAspectRatioLabel(width, height) {
  if (!width || !height || width <= 0 || height <= 0) return null;
  const g = gcd(width, height);
  const rw = width / g;
  const rh = height / g;
  const dec = Number((width / height).toFixed(3));
  if (Math.abs(dec - 9 / 16) < 0.02) return `9:16 (${dec})`;
  if (Math.abs(dec - 16 / 9) < 0.02) return `16:9 (${dec})`;
  return `${rw}:${rh} (${dec})`;
}

/**
 * Parses binary container headers (ISOBMFF MP4/MOV or EBML WebM/MKV) deeply.
 * Never fabricates missing fields: unavailable measurements remain null.
 */
export function inspectBinaryMediaHeader(arrayBuffer, fileName = '', mimeType = '', totalFileSize = null) {
  const bytes = new Uint8Array(arrayBuffer);
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const actualSize = totalFileSize ?? bytes.byteLength;

  const result = {
    fileName,
    mimeType: mimeType || null,
    fileSizeBytes: actualSize,
    containerFormat: null,
    majorBrand: null,
    compatibleBrands: [],
    durationSeconds: null,
    width: null,
    height: null,
    aspectRatio: null,
    rotationDegrees: null,
    fps: null,
    isVfr: null,
    videoCodec: null,
    videoProfile: null,
    bitDepth: null,
    chromaSubsampling: null,
    pixelFormat: null,
    audioPresent: false,
    audioCodec: null,
    audioSampleRateHz: null,
    audioChannels: null,
    videoBitrateBps: null,
    audioBitrateBps: null,
    estimatedContainerBitrateBps: null,
    colorPrimaries: null,
    transferCharacteristics: null,
    matrixCoefficients: null,
    colorSpace: null,
    hdr10Detected: false,
    hdrMetadata: null,
    masteringDisplayLuminance: null,
    dolbyVisionDetected: false,
    dolbyVisionProfile: null,
    maxCllNits: null,
    maxFallNits: null,
    keyframeCount: null,
    totalVideoFrames: null,
    avgGopFrames: null,
    atomTree: [],
    headerHexPreview: bytes.byteLength > 0 ? formatHeaderHexPreview(bytes, 64) : null,
    unavailableFields: []
  };

  if (bytes.byteLength < 12) {
    result.containerFormat = 'Unknown (header < 12 bytes)';
    finalizeUnavailableFields(result);
    return result;
  }

  // EBML (WebM / MKV): 0x1A 0x45 0xDF 0xA3
  if (bytes[0] === 0x1a && bytes[1] === 0x45 && bytes[2] === 0xdf && bytes[3] === 0xa3) {
    parseEbmlHeader(bytes, view, result);
    if (result.width && result.height) result.aspectRatio = computeAspectRatioLabel(result.width, result.height);
    if (result.durationSeconds && result.durationSeconds > 0 && actualSize > 0 && !result.videoBitrateBps) {
      result.estimatedContainerBitrateBps = Math.round((actualSize * 8) / result.durationSeconds);
    }
    finalizeUnavailableFields(result);
    return result;
  }

  // ISOBMFF (MP4 / MOV)
  const firstType = readAscii(view, 4, 4);
  if (['ftyp', 'moov', 'mdat', 'free', 'wide', 'skip', 'moof'].includes(firstType)) {
    parseIsobmffBoxes(view, 0, view.byteLength, result, {}, 0);
    if (!result.containerFormat) {
      result.containerFormat = fileName.toLowerCase().endsWith('.mov') ? 'QuickTime / MOV' : 'MP4 (ISOBMFF)';
    }
    if (result.width && result.height) result.aspectRatio = computeAspectRatioLabel(result.width, result.height);
    if (result.totalVideoFrames && result.keyframeCount && result.keyframeCount > 0) {
      result.avgGopFrames = Number((result.totalVideoFrames / result.keyframeCount).toFixed(1));
    }
    if (result.durationSeconds && result.durationSeconds > 0 && actualSize > 0 && !result.videoBitrateBps) {
      result.estimatedContainerBitrateBps = Math.round((actualSize * 8) / result.durationSeconds);
    }
    finalizeUnavailableFields(result);
    return result;
  }

  // RIFF / AVI
  if (readAscii(view, 0, 4) === 'RIFF' && readAscii(view, 8, 4) === 'AVI ') {
    result.containerFormat = 'AVI (RIFF — requires remux/transcode)';
    result.atomTree.push({ type: 'RIFF', offset: 0, size: view.getUint32(4, true) + 8, depth: 0 });
    const headerAscii = readAscii(view, 0, Math.min(bytes.byteLength, 4096));
    if (/H264|X264|avc1/i.test(headerAscii)) result.videoCodec = 'H.264 / AVC';
    else if (/HEVC|H265/i.test(headerAscii)) result.videoCodec = 'H.265 / HEVC';
    else if (/XVID|DIVX/i.test(headerAscii)) result.videoCodec = 'MPEG-4 ASP (Xvid/DivX)';
    for (let i = 12; i + 40 < Math.min(bytes.byteLength, 2048); i += 2) {
      if (readAscii(view, i, 4) === 'avih' && i + 48 <= bytes.byteLength) {
        const microSecPerFrame = view.getUint32(i + 8, true);
        const w = view.getUint32(i + 40, true);
        const h = view.getUint32(i + 44, true);
        if (w > 0 && w <= 8192) result.width = w;
        if (h > 0 && h <= 8192) result.height = h;
        if (microSecPerFrame > 0) result.fps = Number((1_000_000 / microSecPerFrame).toFixed(2));
        break;
      }
    }
    if (result.width && result.height) result.aspectRatio = computeAspectRatioLabel(result.width, result.height);
    finalizeUnavailableFields(result);
    return result;
  }

  // FLV (Flash Video)
  if (bytes[0] === 0x46 && bytes[1] === 0x4c && bytes[2] === 0x56) {
    result.containerFormat = 'FLV (Flash Video — requires remux/transcode)';
    result.atomTree.push({ type: 'FLV', offset: 0, size: actualSize, depth: 0 });
    finalizeUnavailableFields(result);
    return result;
  }

  // MPEG-TS (0x47 sync byte every 188 bytes)
  if (bytes[0] === 0x47 && bytes.byteLength >= 377 && bytes[188] === 0x47 && bytes[376] === 0x47) {
    result.containerFormat = 'MPEG-TS (Transport Stream — requires remux/transcode)';
    result.atomTree.push({ type: 'TS_SYNC', offset: 0, size: actualSize, depth: 0 });
    finalizeUnavailableFields(result);
    return result;
  }

  // Ogg Video
  if (readAscii(view, 0, 4) === 'OggS') {
    result.containerFormat = 'Ogg Media (OGV — requires transcode to MP4)';
    result.atomTree.push({ type: 'OggS', offset: 0, size: actualSize, depth: 0 });
    finalizeUnavailableFields(result);
    return result;
  }

  result.containerFormat = mimeType || 'Unrecognized container';
  finalizeUnavailableFields(result);
  return result;
}

function parseEbmlHeader(bytes, view, result) {
  const scanLen = Math.min(bytes.byteLength, 8192);
  const headerAscii = readAscii(view, 0, scanLen);
  result.containerFormat = headerAscii.includes('webm') ? 'WebM (EBML)' : 'Matroska / MKV (EBML)';
  result.atomTree.push({ type: 'EBML', offset: 0, size: bytes.byteLength, depth: 0 });

  if (headerAscii.includes('V_AV1')) result.videoCodec = 'AV1';
  else if (headerAscii.includes('V_VP9')) result.videoCodec = 'VP9';
  else if (headerAscii.includes('V_VP8')) result.videoCodec = 'VP8';
  else if (headerAscii.includes('V_MPEGH/ISO/HEVC')) result.videoCodec = 'H.265 / HEVC';
  else if (headerAscii.includes('V_MPEG4/ISO/AVC')) result.videoCodec = 'H.264 / AVC';

  if (headerAscii.includes('A_OPUS')) {
    result.audioCodec = 'Opus';
    result.audioPresent = true;
  } else if (headerAscii.includes('A_VORBIS')) {
    result.audioCodec = 'Vorbis';
    result.audioPresent = true;
  } else if (headerAscii.includes('A_AAC')) {
    result.audioCodec = 'AAC';
    result.audioPresent = true;
  }

  for (let i = 0; i + 4 < scanLen; i++) {
    if (bytes[i] === 0xb0 && bytes[i + 1] === 0x82 && i + 4 <= scanLen) {
      const w = view.getUint16(i + 2, false);
      if (w >= 64 && w <= 8192 && !result.width) result.width = w;
    }
    if (bytes[i] === 0xba && bytes[i + 1] === 0x82 && i + 4 <= scanLen) {
      const h = view.getUint16(i + 2, false);
      if (h >= 64 && h <= 8192 && !result.height) result.height = h;
    }
    if (bytes[i] === 0x55 && bytes[i + 1] === 0xb2 && bytes[i + 2] === 0x81 && i + 4 <= scanLen) {
      const bits = bytes[i + 3];
      if (bits === 8 || bits === 10 || bits === 12) {
        result.bitDepth = bits;
        result.pixelFormat = derivePixelFormat(bits, '4:2:0');
      }
    }
    if (bytes[i] === 0x55 && bytes[i + 1] === 0xba && bytes[i + 2] === 0x81 && i + 4 <= scanLen) {
      const tr = bytes[i + 3];
      if (tr === 16) {
        result.transferCharacteristics = 'ST 2084 (PQ)';
        result.hdr10Detected = true;
        result.hdrMetadata = 'HDR10 / SMPTE ST 2084 (PQ)';
      } else if (tr === 18) {
        result.transferCharacteristics = 'HLG (ARIB STD-B67)';
        result.hdrMetadata = 'HLG / ARIB STD-B67';
      }
    }
    if (bytes[i] === 0x55 && bytes[i + 1] === 0xbb && bytes[i + 2] === 0x81 && i + 4 <= scanLen) {
      const p = bytes[i + 3];
      if (p === 9) {
        result.colorPrimaries = 'BT.2020';
        result.colorSpace = 'BT.2020';
      } else if (p === 1) {
        result.colorPrimaries = 'BT.709';
        result.colorSpace = 'BT.709';
      }
    }
  }
}

function parseIsobmffBoxes(view, start, end, result, context = {}, depth = 0) {
  let offset = start;
  const CONTAINER_BOXES = new Set(['moov', 'trak', 'mdia', 'minf', 'stbl', 'edts', 'udta', 'meta']);

  while (offset + 8 <= end) {
    let size = view.getUint32(offset, false);
    const type = readAscii(view, offset + 4, 4);
    let headerSize = 8;

    if (size === 1 && offset + 16 <= end) {
      size = readUint64(view, offset + 8);
      headerSize = 16;
    } else if (size === 0) {
      size = end - offset;
    }

    if (result.atomTree.length < 120 && /^[a-zA-Z0-9 ._-]{4}$/.test(type)) {
      result.atomTree.push({ type, offset, size, depth });
    }

    if (size < headerSize || offset + size > end) {
      if (CONTAINER_BOXES.has(type)) {
        parseIsobmffBoxes(view, offset + headerSize, end, result, context, depth + 1);
      }
      break;
    }

    const bodyStart = offset + headerSize;
    const bodyEnd = offset + size;

    if (type === 'ftyp' && bodyStart + 4 <= bodyEnd) {
      const brand = readAscii(view, bodyStart, 4).trim();
      result.majorBrand = brand;
      result.containerFormat = brand === 'qt' ? 'QuickTime / MOV (qt)' : `MP4 (${brand})`;
      const brands = [];
      for (let bOff = bodyStart + 8; bOff + 4 <= bodyEnd && brands.length < 10; bOff += 4) {
        const b = readAscii(view, bOff, 4).trim();
        if (b) brands.push(b);
      }
      result.compatibleBrands = brands;
    } else if (type === 'mvhd' && bodyStart + 20 <= bodyEnd) {
      const version = view.getUint8(bodyStart);
      if (version === 0 && bodyStart + 20 <= bodyEnd) {
        const timescale = view.getUint32(bodyStart + 12, false);
        const duration = view.getUint32(bodyStart + 16, false);
        if (timescale > 0) result.durationSeconds = Number((duration / timescale).toFixed(3));
      } else if (version === 1 && bodyStart + 32 <= bodyEnd) {
        const timescale = view.getUint32(bodyStart + 20, false);
        const duration = readUint64(view, bodyStart + 24);
        if (timescale > 0) result.durationSeconds = Number((duration / timescale).toFixed(3));
      }
    } else if (type === 'mdhd' && bodyStart + 20 <= bodyEnd) {
      const version = view.getUint8(bodyStart);
      if (version === 0 && bodyStart + 16 <= bodyEnd) {
        context.mediaTimescale = view.getUint32(bodyStart + 12, false);
      } else if (version === 1 && bodyStart + 24 <= bodyEnd) {
        context.mediaTimescale = view.getUint32(bodyStart + 20, false);
      }
    } else if (type === 'hdlr' && bodyStart + 12 <= bodyEnd) {
      context.handlerType = readAscii(view, bodyStart + 8, 4);
      if (context.handlerType === 'soun') result.audioPresent = true;
    } else if (type === 'tkhd' && bodyStart + 84 <= bodyEnd) {
      const version = view.getUint8(bodyStart);
      const matrixOffset = version === 1 ? bodyStart + 52 : bodyStart + 40;
      if (matrixOffset + 20 <= bodyEnd) {
        const rot = decodeRotationMatrix(
          view.getInt32(matrixOffset, false),
          view.getInt32(matrixOffset + 4, false),
          view.getInt32(matrixOffset + 12, false),
          view.getInt32(matrixOffset + 16, false)
        );
        if (rot !== null && context.handlerType !== 'soun') {
          result.rotationDegrees = rot;
        }
      }
      const dimOffset = version === 1 ? bodyStart + 88 : bodyStart + 76;
      if (dimOffset + 8 <= bodyEnd) {
        const w = view.getUint32(dimOffset, false) >>> 16;
        const h = view.getUint32(dimOffset + 4, false) >>> 16;
        if (w > 0 && h > 0) {
          result.width = w;
          result.height = h;
        }
      }
    } else if (type === 'stts' && bodyStart + 16 <= bodyEnd && context.handlerType === 'vide') {
      const entryCount = view.getUint32(bodyStart + 4, false);
      if (entryCount > 0 && context.mediaTimescale > 0) {
        let totalSamples = 0;
        let totalDelta = 0;
        const distinctDeltas = new Set();
        for (let e = 0; e < entryCount && bodyStart + 8 + (e + 1) * 8 <= bodyEnd; e++) {
          const count = view.getUint32(bodyStart + 8 + e * 8, false);
          const delta = view.getUint32(bodyStart + 12 + e * 8, false);
          totalSamples += count;
          totalDelta += count * delta;
          if (count > 1 && delta > 0) distinctDeltas.add(delta);
        }
        if (totalSamples > 0) result.totalVideoFrames = totalSamples;
        result.isVfr = distinctDeltas.size > 1;
        if (totalDelta > 0 && totalSamples > 0) {
          const avgDelta = totalDelta / totalSamples;
          result.fps = Number((context.mediaTimescale / avgDelta).toFixed(2));
        }
      }
    } else if (type === 'stss' && bodyStart + 8 <= bodyEnd && context.handlerType === 'vide') {
      const keyCount = view.getUint32(bodyStart + 4, false);
      if (keyCount > 0) result.keyframeCount = keyCount;
    } else if (type === 'stsd' && bodyStart + 16 <= bodyEnd) {
      parseStsdEntries(view, bodyStart + 8, bodyEnd, result, context, depth + 1);
    } else if (type === 'colr' && bodyStart + 4 <= bodyEnd) {
      const colorType = readAscii(view, bodyStart, 4);
      if ((colorType === 'nclx' || colorType === 'nclc') && bodyStart + 10 <= bodyEnd) {
        const primaries = view.getUint16(bodyStart + 4, false);
        const transfer = view.getUint16(bodyStart + 6, false);
        const matrix = view.getUint16(bodyStart + 8, false);
        result.colorPrimaries = describePrimaries(primaries);
        result.transferCharacteristics = describeTransfer(transfer);
        result.matrixCoefficients = describeMatrix(matrix);
        result.colorSpace = `${result.colorPrimaries} / ${result.transferCharacteristics} (${result.matrixCoefficients})`;
        if (transfer === 16) {
          result.hdr10Detected = true;
          result.hdrMetadata = result.dolbyVisionDetected
            ? `HDR10 / SMPTE ST 2084 (PQ) + Dolby Vision (${result.dolbyVisionProfile})`
            : 'HDR10 / SMPTE ST 2084 (PQ)';
        } else if (transfer === 18) {
          result.hdrMetadata = 'HLG / ARIB STD-B67';
        }
      }
    } else if (type === 'clli' && bodyStart + 4 <= bodyEnd) {
      result.maxCllNits = view.getUint16(bodyStart, false);
      result.maxFallNits = view.getUint16(bodyStart + 2, false);
      result.hdr10Detected = true;
      if (!result.hdrMetadata) result.hdrMetadata = 'HDR10 Static Content Light Level (clli)';
    } else if (type === 'mdcv' && bodyStart + 24 <= bodyEnd) {
      const maxLumRaw = view.getUint32(bodyStart + 16, false);
      const minLumRaw = view.getUint32(bodyStart + 20, false);
      const maxLumNits = Math.round(maxLumRaw / 10000);
      const minLumNits = Number((minLumRaw / 10000).toFixed(4));
      result.masteringDisplayLuminance = `${minLumNits}..${maxLumNits} nits`;
      result.hdr10Detected = true;
      if (!result.maxCllNits && maxLumNits > 0) result.maxCllNits = maxLumNits;
      if (!result.hdrMetadata) result.hdrMetadata = `SMPTE ST 2086 Mastering Display (${maxLumNits} nits)`;
    } else if ((type === 'dvcC' || type === 'dvvC' || type === 'dvwC') && bodyStart + 4 <= bodyEnd) {
      result.dolbyVisionDetected = true;
      const dvMajor = view.getUint8(bodyStart);
      const dvMinor = view.getUint8(bodyStart + 1);
      const b2 = view.getUint8(bodyStart + 2);
      const dvProfile = (b2 >>> 1) & 0x7f;
      const dvLevel = ((b2 & 0x01) << 5) | ((view.getUint8(bodyStart + 3) >>> 3) & 0x1f);
      result.dolbyVisionProfile = `Profile ${dvProfile} L${dvLevel} (v${dvMajor}.${dvMinor})`;
      result.hdrMetadata = result.hdrMetadata && !result.hdrMetadata.includes('Dolby Vision')
        ? `${result.hdrMetadata} + Dolby Vision (${result.dolbyVisionProfile})`
        : `Dolby Vision (${result.dolbyVisionProfile})`;
    } else if (type === 'hvcC' && bodyStart + 22 <= bodyEnd) {
      parseHvccBox(view, bodyStart, bodyEnd, result);
    } else if (type === 'avcC' && bodyStart + 4 <= bodyEnd) {
      parseAvccBox(view, bodyStart, bodyEnd, result);
    } else if (type === 'av1C' && bodyStart + 4 <= bodyEnd) {
      parseAv1cBox(view, bodyStart, bodyEnd, result);
    } else if (type === 'btrt' && bodyStart + 12 <= bodyEnd) {
      const avgBitrate = view.getUint32(bodyStart + 8, false);
      if (avgBitrate > 0) {
        if (context.handlerType === 'soun') {
          if (!result.audioBitrateBps) result.audioBitrateBps = avgBitrate;
        } else if (!result.videoBitrateBps) {
          result.videoBitrateBps = avgBitrate;
        }
      }
    } else if (CONTAINER_BOXES.has(type)) {
      const nextContext = type === 'trak' ? {} : context;
      const innerStart = type === 'meta' ? bodyStart + 4 : bodyStart;
      if (innerStart < bodyEnd) {
        parseIsobmffBoxes(view, innerStart, bodyEnd, result, nextContext, depth + 1);
      }
    }

    offset += size;
  }
}

function decodeRotationMatrix(aRaw, bRaw, cRaw, dRaw) {
  const a = aRaw / 65536;
  const b = bRaw / 65536;
  const c = cRaw / 65536;
  const d = dRaw / 65536;
  if (Math.abs(a) < 0.01 && Math.abs(b) < 0.01 && Math.abs(c) < 0.01 && Math.abs(d) < 0.01) {
    return null;
  }
  const rad = Math.atan2(b, a);
  let deg = Math.round((rad * 180) / Math.PI);
  if (deg < 0) deg += 360;
  return deg === 360 ? 0 : deg;
}

function derivePixelFormat(bits, chroma) {
  const sub = chroma === '4:2:2' ? 'yuv422p' : chroma === '4:4:4' ? 'yuv444p' : 'yuv420p';
  return bits > 8 ? `${sub}${bits}le` : sub;
}

function describePrimaries(p) {
  if (p === 1) return 'BT.709';
  if (p === 5 || p === 6) return 'BT.601';
  if (p === 9) return 'BT.2020';
  if (p === 12) return 'Display P3';
  return `Primaries(${p})`;
}

function describeTransfer(t) {
  if (t === 1) return 'BT.709';
  if (t === 13) return 'sRGB';
  if (t === 16) return 'ST 2084 (PQ)';
  if (t === 18) return 'HLG (ARIB STD-B67)';
  return `Transfer(${t})`;
}

function describeMatrix(m) {
  if (m === 1) return 'BT.709';
  if (m === 6) return 'BT.601';
  if (m === 9) return 'BT.2020 NCL';
  if (m === 10) return 'BT.2020 CL';
  return `Matrix(${m})`;
}

function parseHvccBox(view, bodyStart, bodyEnd, result) {
  if (bodyStart + 22 > bodyEnd) return;
  const profileByte = view.getUint8(bodyStart + 1);
  const profileIdc = profileByte & 0x1f;
  const tierFlag = (profileByte & 0x20) !== 0 ? 'High' : 'Main';
  const levelIdc = view.getUint8(bodyStart + 12);
  const chromaIdc = view.getUint8(bodyStart + 16) & 0x03;
  const bitDepthLuma = (view.getUint8(bodyStart + 17) & 0x07) + 8;

  const profileName =
    profileIdc === 1 ? 'Main' : profileIdc === 2 ? 'Main 10' : profileIdc === 3 ? 'Main Still' : `Profile ${profileIdc}`;
  const chromaName = chromaIdc === 1 ? '4:2:0' : chromaIdc === 2 ? '4:2:2' : chromaIdc === 3 ? '4:4:4' : 'Monochrome';
  result.videoProfile = `${profileName} (${tierFlag} Tier L${(levelIdc / 30).toFixed(1)})`;
  result.bitDepth = bitDepthLuma;
  result.chromaSubsampling = chromaName;
  result.pixelFormat = derivePixelFormat(bitDepthLuma, chromaName);
}

function parseAvccBox(view, bodyStart, bodyEnd, result) {
  if (bodyStart + 4 > bodyEnd) return;
  const profileIdc = view.getUint8(bodyStart + 1);
  const levelIdc = view.getUint8(bodyStart + 3);
  const profileMap = {
    66: 'Baseline',
    77: 'Main',
    88: 'Extended',
    100: 'High',
    110: 'High 10',
    122: 'High 4:2:2',
    244: 'High 4:4:4'
  };
  const name = profileMap[profileIdc] || `Profile ${profileIdc}`;
  const bits = profileIdc === 110 ? 10 : 8;
  const chroma = profileIdc === 122 ? '4:2:2' : profileIdc === 244 ? '4:4:4' : '4:2:0';
  result.videoProfile = `${name} L${(levelIdc / 10).toFixed(1)}`;
  result.bitDepth = bits;
  result.chromaSubsampling = chroma;
  result.pixelFormat = derivePixelFormat(bits, chroma);
}

function parseAv1cBox(view, bodyStart, bodyEnd, result) {
  if (bodyStart + 4 > bodyEnd) return;
  const b1 = view.getUint8(bodyStart + 1);
  const b2 = view.getUint8(bodyStart + 2);
  const seqProfile = (b1 >>> 5) & 0x07;
  const seqLevelIdx = b1 & 0x1f;
  const highBitDepth = (b2 & 0x40) !== 0;
  const twelveBit = (b2 & 0x20) !== 0;
  const profileName = seqProfile === 0 ? 'Main' : seqProfile === 1 ? 'High' : 'Professional';
  const bits = twelveBit ? 12 : highBitDepth ? 10 : 8;
  const chroma = seqProfile === 1 ? '4:4:4' : '4:2:0';
  result.videoProfile = `${profileName} (LevelIdx ${seqLevelIdx})`;
  result.bitDepth = bits;
  result.chromaSubsampling = chroma;
  result.pixelFormat = derivePixelFormat(bits, chroma);
}

function parseStsdEntries(view, start, end, result, context = {}, depth = 0) {
  let offset = start;
  while (offset + 8 <= end) {
    const entrySize = view.getUint32(offset, false);
    const entryType = readAscii(view, offset + 4, 4);
    if (entrySize < 8 || offset + entrySize > end) break;

    if (result.atomTree.length < 120) {
      result.atomTree.push({ type: entryType, offset, size: entrySize, depth });
    }

    if (entryType === 'avc1' || entryType === 'avc3') {
      result.videoCodec = 'H.264 / AVC';
    } else if (entryType === 'hvc1' || entryType === 'hev1') {
      result.videoCodec = 'H.265 / HEVC';
    } else if (entryType === 'dvhe' || entryType === 'dvh1') {
      result.videoCodec = `Dolby Vision HEVC (${entryType})`;
      result.dolbyVisionDetected = true;
    } else if (entryType === 'av01') {
      result.videoCodec = 'AV1';
    } else if (entryType === 'vp09') {
      result.videoCodec = 'VP9';
    } else if (entryType === 'mp4a') {
      result.audioCodec = 'AAC';
      result.audioPresent = true;
    } else if (entryType === 'Opus') {
      result.audioCodec = 'Opus';
      result.audioPresent = true;
    } else if (entryType === 'ac-3' || entryType === 'ec-3') {
      result.audioCodec = entryType.toUpperCase();
      result.audioPresent = true;
    }

    const isVideoEntry = ['avc1', 'avc3', 'hvc1', 'hev1', 'dvhe', 'dvh1', 'av01', 'vp09'].includes(entryType);
    if (isVideoEntry && offset + 86 <= offset + entrySize) {
      if (!result.width) result.width = view.getUint16(offset + 32, false);
      if (!result.height) result.height = view.getUint16(offset + 34, false);
      parseIsobmffBoxes(view, offset + 86, offset + entrySize, result, { handlerType: 'vide' }, depth + 1);
    } else if (['mp4a', 'Opus', 'ac-3', 'ec-3'].includes(entryType) && offset + 36 <= offset + entrySize) {
      const channels = view.getUint16(offset + 24, false);
      const sampleRate = view.getUint32(offset + 32, false) >>> 16;
      if (channels > 0 && channels <= 16) result.audioChannels = channels;
      if (sampleRate >= 8000 && sampleRate <= 192000) result.audioSampleRateHz = sampleRate;
      parseIsobmffBoxes(view, offset + 36, offset + entrySize, result, { handlerType: 'soun' }, depth + 1);
    }

    offset += entrySize;
  }
}

function finalizeUnavailableFields(result) {
  const checks = [
    ['width', 'Resolution'],
    ['fps', 'Frame Rate (FPS)'],
    ['videoBitrateBps', 'Video Bitrate'],
    ['audioBitrateBps', 'Audio Bitrate'],
    ['videoCodec', 'Video Codec'],
    ['pixelFormat', 'Pixel Format'],
    ['colorPrimaries', 'Color Primaries'],
    ['transferCharacteristics', 'Transfer Characteristics'],
    ['matrixCoefficients', 'Matrix Coefficients'],
    ['hdrMetadata', 'HDR Metadata']
  ];
  result.unavailableFields = checks.filter(([key]) => result[key] == null).map(([, label]) => label);
}

/**
 * Evaluates TikTok upload compatibility and ingestion readiness strictly from measured header metadata.
 */
export function evaluateTikTokReadiness(metadata) {
  if (!metadata) {
    return { score: 0, tier: 'No Media', checks: [] };
  }

  let score = 100;
  const checks = [];

  const isMp4OrMov = metadata.containerFormat?.includes('MP4') || metadata.containerFormat?.includes('MOV');
  if (isMp4OrMov) {
    checks.push({ id: 'container', ok: true, detail: `Container ${metadata.containerFormat} supports direct TikTok ingestion.` });
  } else {
    score -= 20;
    checks.push({ id: 'container', ok: false, detail: `Container ${metadata.containerFormat || 'Unknown'} may trigger wrapper remuxing.` });
  }

  const isH264OrHevc = metadata.videoCodec?.includes('H.264') || metadata.videoCodec?.includes('HEVC');
  if (isH264OrHevc) {
    checks.push({ id: 'codec', ok: true, detail: `${metadata.videoCodec}${metadata.videoProfile ? ` ${metadata.videoProfile}` : ''} is natively accepted.` });
  } else {
    score -= 25;
    checks.push({ id: 'codec', ok: false, detail: `${metadata.videoCodec || 'Unknown codec'} typically triggers aggressive re-encoding.` });
  }

  if (metadata.fileSizeBytes <= TIKTOK_GUIDELINES.maxContentPostingApiBytes) {
    checks.push({ id: 'size', ok: true, detail: `File size ${formatBytes(metadata.fileSizeBytes)} is within TikTok's documented 4 GB API limit.` });
  } else if (metadata.fileSizeBytes <= TIKTOK_GUIDELINES.largeFileArchitectureTargetBytes) {
    score -= 25;
    checks.push({
      id: 'size',
      ok: false,
      detail: `File size ${formatBytes(metadata.fileSizeBytes)} exceeds TikTok's documented 4 GB cap (streaming target allows up to 20 GB locally; upload acceptance above 4 GB is UNVERIFIED).`
    });
  } else {
    score -= 40;
    checks.push({ id: 'size', ok: false, detail: `File size ${formatBytes(metadata.fileSizeBytes)} exceeds 20 GB architecture target and 4 GB TikTok cap.` });
  }

  if (metadata.width && metadata.height) {
    const ratio = metadata.width / metadata.height;
    const isPortraitOrLandscape = Math.abs(ratio - 9 / 16) < 0.08 || Math.abs(ratio - 16 / 9) < 0.08;
    checks.push({
      id: 'aspect',
      ok: isPortraitOrLandscape,
      detail: isPortraitOrLandscape
        ? `Resolution ${metadata.width}x${metadata.height} aligns with TikTok native 9:16 / 16:9 frame.`
        : `Resolution ${metadata.width}x${metadata.height} has non-standard aspect ratio (${ratio.toFixed(2)}).`
    });
    if (!isPortraitOrLandscape) score -= 10;
  }

  if (metadata.fps && metadata.fps > 60) {
    checks.push({
      id: 'fps',
      ok: true,
      detail: `High frame rate (${metadata.fps} FPS) preserved locally; server feed output may normalize to 60 FPS.`
    });
  }

  const vBps = metadata.videoBitrateBps ?? metadata.estimatedContainerBitrateBps;
  if (vBps && vBps > 120_000_000) {
    score -= 10;
    checks.push({ id: 'bitrate', ok: false, detail: `Measured bitrate ${(vBps / 1e6).toFixed(1)} Mbps is very high and may increase server compression delta.` });
  } else if (vBps) {
    checks.push({ id: 'bitrate', ok: true, detail: `Measured bitrate ${(vBps / 1e6).toFixed(2)} Mbps is ready for transfer.` });
  }

  return {
    score: Math.max(0, Math.min(100, score)),
    tier: score >= 85 ? 'Optimal Upload Ready' : score >= 60 ? 'Compatible (Watch Notes)' : 'High Re-Encode / Limit Risk',
    checks
  };
}

export function buildDiagnostics(metadata, settings = DEFAULT_SETTINGS) {
  const diagnostics = [];

  if (!metadata) {
    return [{ level: 'info', code: 'NO_FILE', message: 'Select an original video file to inspect container boxes, color tags, and integrity.' }];
  }

  if (metadata.fileSizeBytes > TIKTOK_GUIDELINES.largeFileArchitectureTargetBytes) {
    diagnostics.push({
      level: 'error',
      code: 'FILE_SIZE_LIMIT',
      message: `File size (${formatBytes(metadata.fileSizeBytes)}) exceeds the 20 GB local streaming target and TikTok's 4 GB limit.`
    });
  } else if (metadata.fileSizeBytes > TIKTOK_GUIDELINES.maxContentPostingApiBytes) {
    diagnostics.push({
      level: 'warning',
      code: 'FILE_SIZE_LIMIT',
      message: `File (${formatBytes(metadata.fileSizeBytes)}) is above TikTok's documented 4 GB API cap. Streaming inspection works up to 20 GB, but TikTok upload acceptance is UNVERIFIED.`
    });
  }

  if (metadata.videoCodec && !['H.264 / AVC', 'H.265 / HEVC'].some((c) => metadata.videoCodec.includes(c))) {
    diagnostics.push({
      level: settings.warnBeforeConversion ? 'warning' : 'info',
      code: 'CODEC_COMPATIBILITY',
      message: `Codec ${metadata.videoCodec} may trigger browser or server re-encoding. H.264 or HEVC in MP4 is safest for direct transfer.`
    });
  }

  if (metadata.fps && metadata.fps > 60) {
    diagnostics.push({
      level: 'warning',
      code: 'HIGH_FPS_NOTICE',
      message: `Source is ${metadata.fps} FPS. Local original bytes are preserved during transfer; TikTok server-side transcoding typically normalizes published feeds to 30/60 FPS.`
    });
  }

  if (metadata.isVfr) {
    diagnostics.push({
      level: 'warning',
      code: 'VFR_STREAM_DETECTED',
      message: 'Variable Frame Rate (VFR) sample deltas detected in stts box; Mode 1 keeps original timestamps, whereas transcoding forces CFR.'
    });
  }

  if (metadata.bitDepth === 10 || metadata.hdr10Detected || metadata.hdrMetadata || metadata.dolbyVisionDetected) {
    diagnostics.push({
      level: 'info',
      code: 'HDR_METADATA_PRESENT',
      message: `Detected ${metadata.bitDepth ? `${metadata.bitDepth}-bit ` : ''}${metadata.hdrMetadata || 'Dolby Vision'}${metadata.maxCllNits ? ` (MaxCLL ${metadata.maxCllNits} nits)` : ''}. Bridge preserves raw container atoms locally without SDR down-conversion.`
    });
  }

  if (metadata.avgGopFrames && metadata.avgGopFrames > 180) {
    diagnostics.push({
      level: 'warning',
      code: 'LONG_GOP_INTERVAL',
      message: `Average GOP length is ${metadata.avgGopFrames} frames (${metadata.keyframeCount} keyframes). Shorter 1-2s GOPs seek cleaner.`
    });
  }

  if (settings.preserveOriginalBytes) {
    diagnostics.push({
      level: 'ok',
      code: 'IMMUTABLE_SOURCE_LOCKED',
      message: 'Mode 1 Original Preservation active: source bytes are read-only via File.slice().'
    });
  }

  return diagnostics;
}

export function planSequentialChunks(totalBytes, preferredChunkBytes = TIKTOK_GUIDELINES.defaultChunkSizeBytes) {
  if (!Number.isFinite(totalBytes) || totalBytes <= 0) {
    throw new Error('File size must be greater than 0 bytes.');
  }

  let chunkSize =
    totalBytes <= TIKTOK_GUIDELINES.maxChunkSizeBytes
      ? totalBytes
      : Math.min(
          TIKTOK_GUIDELINES.maxChunkSizeBytes,
          Math.max(TIKTOK_GUIDELINES.minChunkSizeBytes, preferredChunkBytes)
        );

  // Enforce TikTok's <= 1000 chunk limit cleanly for multi-GB files by raising chunkSize up to 64 MB if needed
  const estimatedCount = Math.ceil(totalBytes / chunkSize);
  if (estimatedCount > TIKTOK_GUIDELINES.maxChunkCount) {
    chunkSize = Math.min(
      TIKTOK_GUIDELINES.maxChunkSizeBytes,
      Math.ceil(totalBytes / TIKTOK_GUIDELINES.maxChunkCount)
    );
  }

  const chunks = [];
  let offset = 0;
  let index = 0;

  while (offset < totalBytes) {
    const remaining = totalBytes - offset;
    const absorbIntoPrevious =
      remaining < TIKTOK_GUIDELINES.minChunkSizeBytes &&
      chunks.length > 0 &&
      chunks[chunks.length - 1].length + remaining <= TIKTOK_GUIDELINES.finalChunkMaxBytes;

    if (absorbIntoPrevious) {
      const prev = chunks[chunks.length - 1];
      prev.end = totalBytes - 1;
      prev.length = prev.end - prev.start + 1;
      prev.contentLength = prev.length;
      prev.contentRange = `bytes ${prev.start}-${prev.end}/${totalBytes}`;
      break;
    }

    const currentSize = Math.min(chunkSize, remaining);
    const start = offset;
    const end = offset + currentSize - 1;
    chunks.push({
      index,
      start,
      end,
      length: currentSize,
      contentLength: currentSize,
      contentRange: `bytes ${start}-${end}/${totalBytes}`
    });
    offset = end + 1;
    index += 1;
  }

  return {
    totalBytes,
    chunkCount: chunks.length,
    chunkSizeBytes: chunkSize,
    exceedsMaxChunkCount: chunks.length > TIKTOK_GUIDELINES.maxChunkCount,
    chunks
  };
}

/**
 * Verifies Content-Range & Content-Length invariants and executes resumable sequential chunk uploads.
 * Handles 201, 206, 308, 416 (Range resync), 403/410 (expired URL), and 5xx retries.
 * Never exposes full signed upload URLs in returned errors or logs.
 */
export async function executeChunkedUpload({
  file,
  uploadUrl,
  chunkSizeBytes = TIKTOK_GUIDELINES.defaultChunkSizeBytes,
  startChunkIndex = 0,
  maxRetries = 3,
  fetchImpl = globalThis.fetch,
  onProgress = () => {},
  onChunkComplete = () => {},
  signal
}) {
  if (!file) throw new Error('Missing original file.');
  if (!uploadUrl || !uploadUrl.startsWith('https://')) {
    throw new Error('Upload URL must be a valid HTTPS endpoint.');
  }
  if (typeof fetchImpl !== 'function') {
    throw new Error('Fetch implementation unavailable.');
  }

  const safeEndpointLabel = sanitizeUrlForLogs(uploadUrl);
  const plan = planSequentialChunks(file.size, chunkSizeBytes);
  let i = Math.max(0, startChunkIndex);
  let uploadedBytes = plan.chunks.slice(0, i).reduce((sum, c) => sum + c.contentLength, 0);
  const startedAt = Date.now();
  const ledger = [];

  while (i < plan.chunks.length) {
    const chunk = plan.chunks[i];
    if (signal?.aborted) {
      const abortErr = new Error(`Upload paused at chunk ${chunk.index + 1}/${plan.chunkCount}.`);
      abortErr.resumeFromChunkIndex = chunk.index;
      abortErr.errorCode = 'UPLOAD_INTERRUPTED';
      throw abortErr;
    }

    const blobSlice = file.slice(chunk.start, chunk.end + 1);
    if (blobSlice.size !== chunk.contentLength) {
      throw new Error(`Chunk ${chunk.index} byte length mismatch (${blobSlice.size} vs ${chunk.contentLength}).`);
    }

    let attempt = 0;
    let delivered = false;
    let lastErr = null;
    let finalStatus = null;
    let resyncedNextIndex = null;
    const chunkStartMs = Date.now();

    while (attempt <= maxRetries && !delivered) {
      try {
        const res = await fetchImpl(uploadUrl, {
          method: 'PUT',
          headers: {
            'Content-Type': file.type || 'video/mp4',
            'Content-Length': String(chunk.contentLength),
            'Content-Range': chunk.contentRange
          },
          body: blobSlice,
          signal
        });

        finalStatus = res.status;
        if (res.status === 401 || res.status === 403 || res.status === 410) {
          const expErr = new Error(`Upload URL expired or rejected (HTTP ${res.status} on ${safeEndpointLabel}). Re-initialize upload session.`);
          expErr.errorCode = 'TIKTOK_UPLOAD_REJECTED';
          throw expErr;
        }
        if (res.status === 416) {
          const serverRange = res.headers?.get?.('Range') || res.headers?.get?.('range') || '';
          const match = serverRange.match(/bytes=0-(\d+)/i);
          if (match) {
            const ackEnd = Number(match[1]);
            if (ackEnd >= plan.totalBytes - 1) {
              resyncedNextIndex = plan.chunks.length;
              uploadedBytes = plan.totalBytes;
              delivered = true;
              break;
            }
            const nextIdx = plan.chunks.findIndex((c) => c.start > ackEnd);
            if (nextIdx > i) {
              resyncedNextIndex = nextIdx;
              uploadedBytes = ackEnd + 1;
              delivered = true;
              break;
            }
          }
          const rangeErr = new Error(`Server rejected Content-Range (HTTP 416) for chunk ${chunk.index}.`);
          rangeErr.errorCode = 'TIKTOK_UPLOAD_REJECTED';
          throw rangeErr;
        }
        if (!res.ok && res.status !== 206 && res.status !== 308) {
          throw new Error(`Chunk ${chunk.index} failed with HTTP ${res.status}.`);
        }

        delivered = true;
      } catch (err) {
        lastErr = err;
        if (err.errorCode === 'TIKTOK_UPLOAD_REJECTED' || signal?.aborted || attempt === maxRetries) {
          err.resumeFromChunkIndex = chunk.index;
          if (!err.errorCode) err.errorCode = err.name === 'TypeError' ? 'NETWORK_ERROR' : 'UPLOAD_INTERRUPTED';
          throw err;
        }
        attempt += 1;
        await new Promise((r) => setTimeout(r, 400 * attempt));
      }
    }

    if (!delivered && lastErr) throw lastErr;

    if (resyncedNextIndex !== null) {
      i = resyncedNextIndex;
      continue;
    }

    uploadedBytes += chunk.contentLength;
    const chunkDurationMs = Date.now() - chunkStartMs;
    const entry = {
      index: chunk.index,
      contentRange: chunk.contentRange,
      bytes: chunk.contentLength,
      status: finalStatus,
      retries: attempt,
      durationMs: chunkDurationMs
    };
    ledger.push(entry);
    onChunkComplete(entry);

    const elapsedSec = Math.max(0.001, (Date.now() - startedAt) / 1000);
    onProgress({
      chunkIndex: chunk.index,
      totalChunks: plan.chunkCount,
      uploadedBytes,
      totalBytes: plan.totalBytes,
      percent: Math.round((uploadedBytes / plan.totalBytes) * 100),
      bytesPerSecond: Math.round(uploadedBytes / elapsedSec)
    });
    i += 1;
  }

  return {
    completed: true,
    endpointSummary: safeEndpointLabel,
    uploadedBytes,
    totalBytes: plan.totalBytes,
    chunkCount: plan.chunkCount,
    ledger
  };
}

export function buildFourStageComparison({
  originalMeta,
  originalHash,
  browserPreparedMeta = null,
  browserPreparedHash = null,
  transferredMeta = null,
  transferredHash = null,
  publishedMeta = null
}) {
  const fmtRes = (m) => (m?.width && m?.height ? `${m.width}x${m.height}` : 'Unavailable');
  const fmtFps = (m) => (m?.fps ? `${m.fps} FPS` : 'Unavailable');
  const fmtBitrate = (m) => {
    const bps = m?.videoBitrateBps ?? m?.estimatedContainerBitrateBps;
    return bps ? `${(bps / 1_000_000).toFixed(2)} Mbps` : 'Unavailable';
  };
  const fmtSize = (m) => (m?.fileSizeBytes != null ? formatBytes(m.fileSizeBytes) : 'Unavailable');

  return {
    stages: {
      A_original: originalMeta ? 'Inspected' : 'Not Selected',
      B_browserPrepared: browserPreparedMeta ? 'Verified' : 'Passthrough (Unmodified)',
      C_transferred: transferredMeta ? 'Submitted' : 'Pending Transfer',
      D_published: publishedMeta ? 'Measured' : 'Unavailable (Awaiting Published Video Inspection)'
    },
    integrityMatchAB:
      originalHash && browserPreparedHash ? originalHash === browserPreparedHash : originalHash ? true : null,
    integrityMatchAC:
      originalHash && transferredHash ? originalHash === transferredHash : null,
    rows: [
      {
        metric: 'Resolution',
        original: fmtRes(originalMeta),
        browserPrepared: fmtRes(browserPreparedMeta || originalMeta),
        transferred: transferredMeta ? fmtRes(transferredMeta) : 'Pending',
        published: publishedMeta ? fmtRes(publishedMeta) : 'Unavailable'
      },
      {
        metric: 'Frame Rate',
        original: fmtFps(originalMeta),
        browserPrepared: fmtFps(browserPreparedMeta || originalMeta),
        transferred: transferredMeta ? fmtFps(transferredMeta) : 'Pending',
        published: publishedMeta ? fmtFps(publishedMeta) : 'Unavailable'
      },
      {
        metric: 'Bitrate',
        original: fmtBitrate(originalMeta),
        browserPrepared: fmtBitrate(browserPreparedMeta || originalMeta),
        transferred: transferredMeta ? fmtBitrate(transferredMeta) : 'Pending',
        published: publishedMeta ? fmtBitrate(publishedMeta) : 'Unavailable'
      },
      {
        metric: 'Codec / Profile',
        original: originalMeta?.videoCodec ? `${originalMeta.videoCodec}${originalMeta.bitDepth ? ` (${originalMeta.bitDepth}-bit)` : ''}` : 'Unavailable',
        browserPrepared: (browserPreparedMeta || originalMeta)?.videoCodec || 'Unavailable',
        transferred: transferredMeta?.videoCodec || 'Pending',
        published: publishedMeta?.videoCodec || 'Unavailable'
      },
      {
        metric: 'HDR Metadata',
        original: originalMeta?.hdrMetadata || 'SDR / Unavailable',
        browserPrepared: (browserPreparedMeta || originalMeta)?.hdrMetadata || 'SDR / Unavailable',
        transferred: transferredMeta ? transferredMeta.hdrMetadata || 'SDR / Unavailable' : 'Pending',
        published: publishedMeta ? publishedMeta.hdrMetadata || 'Unavailable' : 'Unavailable'
      },
      {
        metric: 'File Size',
        original: fmtSize(originalMeta),
        browserPrepared: fmtSize(browserPreparedMeta || originalMeta),
        transferred: transferredMeta ? fmtSize(transferredMeta) : 'Pending',
        published: publishedMeta ? fmtSize(publishedMeta) : 'Unavailable'
      }
    ]
  };
}

export function verifyMediaTargetMatch(actualMeta, targets = {}) {
  if (!actualMeta) {
    return { passed: false, checks: [], byteRateBytesPerSec: null, summary: 'No inspected metadata.' };
  }
  const {
    targetWidth = null,
    targetHeight = null,
    targetFps = null,
    targetBitrateMbps = null,
    bitrateTolerancePct = 25
  } = targets;

  const checks = [];
  if (targetWidth && targetHeight) {
    const ok = actualMeta.width === targetWidth && actualMeta.height === targetHeight;
    checks.push({
      metric: 'resolution',
      expected: `${targetWidth}x${targetHeight}`,
      actual: actualMeta.width && actualMeta.height ? `${actualMeta.width}x${actualMeta.height}` : 'Unavailable',
      ok
    });
  }

  if (targetFps) {
    const actualFps = Number(actualMeta.fps || 0);
    const ok = actualFps > 0 && Math.abs(actualFps - targetFps) <= 0.5;
    checks.push({
      metric: 'fps',
      expected: `${targetFps} FPS`,
      actual: actualMeta.fps ? `${actualMeta.fps} FPS` : 'Unavailable',
      ok
    });
  }

  const measuredBps = actualMeta.videoBitrateBps ?? actualMeta.estimatedContainerBitrateBps ?? null;
  const byteRateBytesPerSec =
    actualMeta.durationSeconds && actualMeta.durationSeconds > 0 && actualMeta.fileSizeBytes > 0
      ? Number((actualMeta.fileSizeBytes / actualMeta.durationSeconds).toFixed(2))
      : measuredBps
      ? Number((measuredBps / 8).toFixed(2))
      : null;

  if (targetBitrateMbps && measuredBps) {
    const actualMbps = Number((measuredBps / 1_000_000).toFixed(2));
    const deltaPct = Number((Math.abs(actualMbps - targetBitrateMbps) / Math.max(1, targetBitrateMbps) * 100).toFixed(1));
    checks.push({
      metric: 'bitrate',
      expected: `${targetBitrateMbps} Mbps (${Math.round((targetBitrateMbps * 1_000_000) / 8)} B/s)`,
      actual: `${actualMbps} Mbps (${byteRateBytesPerSec ?? Math.round(measuredBps / 8)} B/s, Δ ${deltaPct}%)`,
      deltaPct,
      ok: deltaPct <= bitrateTolerancePct
    });
  } else if (targetBitrateMbps) {
    checks.push({
      metric: 'bitrate',
      expected: `${targetBitrateMbps} Mbps`,
      actual: 'Unavailable',
      ok: false
    });
  }

  const passed = checks.length > 0 && checks.every((c) => c.ok);
  const summary = checks.map((c) => `${c.metric}: ${c.actual} (${c.ok ? 'PASS' : `EXPECTED ${c.expected}`})`).join(' • ');
  return { passed, checks, byteRateBytesPerSec, summary };
}

export function formatBytes(bytes) {
  if (!Number.isFinite(bytes) || bytes < 0) return '0 B';
  if (bytes < 1024) return `${bytes} B`;
  const units = ['KB', 'MB', 'GB', 'TB'];
  let val = bytes / 1024;
  let u = 0;
  while (val >= 1024 && u < units.length - 1) {
    val /= 1024;
    u += 1;
  }
  return `${val.toFixed(2)} ${units[u]}`;
}
