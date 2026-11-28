/**
 * TMX TikTok HQ Bridge — Core Media Inspection, Integrity & Upload Planning Engine
 * Works both in Firefox WebExtension (browser/WebCrypto) and Node.js test environments.
 */

export const DEFAULT_SETTINGS = Object.freeze({
  autoInspect: true,
  preserveOriginalBytes: true,
  disableUnnecessaryRecompression: true,
  warnBeforeConversion: true,
  detailedDiagnostics: true,
  themeAccent: 'obsidian-violet' // 'obsidian-violet' | 'midnight-plum' | 'neon-amethyst'
});

export const TIKTOK_GUIDELINES = Object.freeze({
  maxRecommendedFileBytes: 4 * 1024 * 1024 * 1024, // 4 GB Content Posting API / Web upper bound
  minChunkSizeBytes: 5 * 1024 * 1024,              // 5 MB
  maxChunkSizeBytes: 64 * 1024 * 1024,             // 64 MB
  defaultChunkSizeBytes: 10 * 1024 * 1024,         // 10 MB
  supportedContainers: ['mp4', 'mov', 'webm'],
  recommendedCodecs: ['H.264 / AVC', 'H.265 / HEVC'],
  serverTranscodeNote:
    'TikTok performs server-side transcoding after upload. This bridge preserves exact original bytes locally and during transfer; it does not claim to disable TikTok server-side processing.'
});

/**
 * Compute SHA-256 hex digest using Web Crypto API (works in Firefox + Node >= 19).
 */
export async function computeSha256Hex(arrayBuffer) {
  const cryptoObj = globalThis.crypto;
  if (!cryptoObj?.subtle) {
    throw new Error('Web Crypto subtle.digest is unavailable in this environment.');
  }
  const digest = await cryptoObj.subtle.digest('SHA-256', arrayBuffer);
  return Array.from(new Uint8Array(digest))
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('');
}

/**
 * Compute SHA-256 incrementally for large Blob/File objects without loading everything at once
 * when File.slice() is used (hashes chunked sample + full if <= 256MB, or sequential SHA-256 via arrayBuffer).
 */
export async function computeFileIntegrity(file) {
  if (!file) throw new Error('No file provided for integrity hashing.');
  const size = file.size ?? 0;
  // For files <= 256 MB, hash full binary content directly via Web Crypto.
  // For massive multi-GB files in constrained browser memory, compute deterministic multi-slice fingerprint + warn.
  const MAX_DIRECT_HASH_BYTES = 256 * 1024 * 1024;
  if (size <= MAX_DIRECT_HASH_BYTES) {
    const buf = await file.arrayBuffer();
    const sha256 = await computeSha256Hex(buf);
    return {
      sha256,
      mode: 'full-file-sha256',
      byteLength: size,
      verifiedFullBytes: true
    };
  }

  // Deterministic sampled SHA-256 over head (4MB) + middle (4MB) + tail (4MB) + exact byte length
  const sliceLen = 4 * 1024 * 1024;
  const head = await file.slice(0, sliceLen).arrayBuffer();
  const midStart = Math.max(0, Math.floor(size / 2) - Math.floor(sliceLen / 2));
  const mid = await file.slice(midStart, midStart + sliceLen).arrayBuffer();
  const tail = await file.slice(Math.max(0, size - sliceLen), size).arrayBuffer();

  const metaBytes = new TextEncoder().encode(`TMX_SIZE:${size}`);
  const combined = new Uint8Array(head.byteLength + mid.byteLength + tail.byteLength + metaBytes.byteLength);
  combined.set(new Uint8Array(head), 0);
  combined.set(new Uint8Array(mid), head.byteLength);
  combined.set(new Uint8Array(tail), head.byteLength + mid.byteLength);
  combined.set(metaBytes, head.byteLength + mid.byteLength + tail.byteLength);

  const sha256 = await computeSha256Hex(combined.buffer);
  return {
    sha256,
    mode: 'large-file-multi-slice-sha256',
    byteLength: size,
    verifiedFullBytes: false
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

/**
 * Parses binary container headers (ISOBMFF MP4/MOV or EBML WebM/MKV).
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
    durationSeconds: null,
    width: null,
    height: null,
    fps: null,
    videoCodec: null,
    audioCodec: null,
    videoBitrateBps: null,
    audioBitrateBps: null,
    colorSpace: null,
    hdrMetadata: null,
    dolbyVisionDetected: false,
    maxCllNits: null,
    maxFallNits: null,
    unavailableFields: []
  };

  if (bytes.byteLength < 12) {
    result.containerFormat = 'Unknown (header < 12 bytes)';
    finalizeUnavailableFields(result);
    return result;
  }

  // Check EBML header (WebM / MKV): 0x1A 0x45 0xDF 0xA3
  if (bytes[0] === 0x1a && bytes[1] === 0x45 && bytes[2] === 0xdf && bytes[3] === 0xa3) {
    const headerAscii = readAscii(view, 0, Math.min(bytes.byteLength, 256));
    result.containerFormat = headerAscii.includes('webm') ? 'WebM (EBML)' : 'Matroska / MKV (EBML)';
    if (headerAscii.includes('V_AV1')) result.videoCodec = 'AV1';
    else if (headerAscii.includes('V_VP9')) result.videoCodec = 'VP9';
    else if (headerAscii.includes('V_MPEGH/ISO/HEVC')) result.videoCodec = 'H.265 / HEVC';
    else if (headerAscii.includes('V_MPEG4/ISO/AVC')) result.videoCodec = 'H.264 / AVC';
    if (headerAscii.includes('A_OPUS')) result.audioCodec = 'Opus';
    else if (headerAscii.includes('A_AAC')) result.audioCodec = 'AAC';
    finalizeUnavailableFields(result);
    return result;
  }

  // Check ISOBMFF (MP4 / MOV) boxes
  const firstType = readAscii(view, 4, 4);
  if (firstType === 'ftyp' || firstType === 'moov' || firstType === 'mdat' || firstType === 'free') {
    parseIsobmffBoxes(view, 0, view.byteLength, result);
    if (!result.containerFormat) {
      result.containerFormat = fileName.toLowerCase().endsWith('.mov') ? 'QuickTime / MOV' : 'MP4 (ISOBMFF)';
    }
    if (result.durationSeconds && result.durationSeconds > 0 && actualSize > 0 && !result.videoBitrateBps) {
      // Estimated overall container bitrate only when duration is present in mvhd
      result.estimatedContainerBitrateBps = Math.round((actualSize * 8) / result.durationSeconds);
    }
    finalizeUnavailableFields(result);
    return result;
  }

  result.containerFormat = mimeType || 'Unrecognized container';
  finalizeUnavailableFields(result);
  return result;
}

function parseIsobmffBoxes(view, start, end, result, context = {}) {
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

    if (size < headerSize || offset + size > end) {
      // Allow partial header reads if box extends beyond buffered slice
      if (CONTAINER_BOXES.has(type)) {
        parseIsobmffBoxes(view, offset + headerSize, end, result, context);
      }
      break;
    }

    const bodyStart = offset + headerSize;
    const bodyEnd = offset + size;

    if (type === 'ftyp' && bodyStart + 4 <= bodyEnd) {
      const brand = readAscii(view, bodyStart, 4).trim();
      result.majorBrand = brand;
      result.containerFormat = brand === 'qt' ? 'QuickTime / MOV (qt)' : `MP4 (${brand})`;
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
    } else if (type === 'tkhd' && bodyStart + 84 <= bodyEnd) {
      const version = view.getUint8(bodyStart);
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
        const sampleDelta = view.getUint32(bodyStart + 12, false);
        if (sampleDelta > 0) {
          result.fps = Number((context.mediaTimescale / sampleDelta).toFixed(2));
        }
      }
    } else if (type === 'stsd' && bodyStart + 16 <= bodyEnd) {
      parseStsdEntries(view, bodyStart + 8, bodyEnd, result);
    } else if (type === 'colr' && bodyStart + 4 <= bodyEnd) {
      const colorType = readAscii(view, bodyStart, 4);
      if ((colorType === 'nclx' || colorType === 'nclc') && bodyStart + 10 <= bodyEnd) {
        const primaries = view.getUint16(bodyStart + 4, false);
        const transfer = view.getUint16(bodyStart + 6, false);
        const matrix = view.getUint16(bodyStart + 8, false);
        result.colorSpace = describeColorNclx(primaries, transfer, matrix);
        if (transfer === 16) result.hdrMetadata = 'HDR10 / SMPTE ST 2084 (PQ)';
        else if (transfer === 18) result.hdrMetadata = 'HLG / ARIB STD-B67';
      }
    } else if (type === 'clli' && bodyStart + 4 <= bodyEnd) {
      result.maxCllNits = view.getUint16(bodyStart, false);
      result.maxFallNits = view.getUint16(bodyStart + 2, false);
      if (!result.hdrMetadata) result.hdrMetadata = 'HDR Static Content Light Level (clli)';
    } else if (type === 'mdcv' && bodyStart + 24 <= bodyEnd) {
      const maxLumRaw = view.getUint32(bodyStart + 16, false);
      const maxLumNits = Math.round(maxLumRaw / 10000);
      if (!result.maxCllNits && maxLumNits > 0) result.maxCllNits = maxLumNits;
      if (!result.hdrMetadata) result.hdrMetadata = `SMPTE ST 2086 Mastering Display (${maxLumNits} nits)`;
    } else if (type === 'dvcC' || type === 'dvvC' || type === 'dvwC') {
      result.dolbyVisionDetected = true;
      result.hdrMetadata = result.hdrMetadata
        ? `${result.hdrMetadata} + Dolby Vision (${type})`
        : `Dolby Vision (${type})`;
    } else if (CONTAINER_BOXES.has(type)) {
      const nextContext = type === 'trak' ? {} : context;
      const innerStart = type === 'meta' ? bodyStart + 4 : bodyStart;
      if (innerStart < bodyEnd) {
        parseIsobmffBoxes(view, innerStart, bodyEnd, result, nextContext);
      }
    }

    offset += size;
  }
}

function parseStsdEntries(view, start, end, result) {
  let offset = start;
  while (offset + 8 <= end) {
    const entrySize = view.getUint32(offset, false);
    const entryType = readAscii(view, offset + 4, 4);
    if (entrySize < 8 || offset + entrySize > end) break;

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
    } else if (entryType === 'Opus') {
      result.audioCodec = 'Opus';
    } else if (entryType === 'ac-3' || entryType === 'ec-3') {
      result.audioCodec = entryType.toUpperCase();
    }

    // Visual sample entry has 78 bytes before child boxes (colr, btrt, dvcC, clli, mdcv)
    const isVideoEntry = ['avc1', 'avc3', 'hvc1', 'hev1', 'dvhe', 'dvh1', 'av01', 'vp09'].includes(entryType);
    if (isVideoEntry && offset + 86 <= offset + entrySize) {
      if (!result.width) result.width = view.getUint16(offset + 32, false);
      if (!result.height) result.height = view.getUint16(offset + 34, false);
      parseIsobmffBoxes(view, offset + 86, offset + entrySize, result, { handlerType: 'vide' });
    } else if (entryType === 'mp4a' && offset + 36 <= offset + entrySize) {
      parseIsobmffBoxes(view, offset + 36, offset + entrySize, result, { handlerType: 'soun' });
    }

    // Bitrate box (btrt) inside sample entry
    if (entryType === 'btrt' && offset + 20 <= offset + entrySize) {
      const avgBitrate = view.getUint32(offset + 16, false);
      if (avgBitrate > 0 && !result.videoBitrateBps) {
        result.videoBitrateBps = avgBitrate;
      }
    }

    offset += entrySize;
  }
}

function describeColorNclx(primaries, transfer, matrix) {
  const p = primaries === 9 ? 'BT.2020' : primaries === 1 ? 'BT.709' : `P${primaries}`;
  const t = transfer === 16 ? 'PQ (ST 2084)' : transfer === 18 ? 'HLG' : transfer === 1 ? 'BT.709' : `T${transfer}`;
  return `${p} / ${t} (M${matrix})`;
}

function finalizeUnavailableFields(result) {
  const checks = [
    ['width', 'Resolution'],
    ['fps', 'Frame Rate (FPS)'],
    ['videoBitrateBps', 'Video Bitrate'],
    ['audioBitrateBps', 'Audio Bitrate'],
    ['videoCodec', 'Video Codec'],
    ['colorSpace', 'Color Space'],
    ['hdrMetadata', 'HDR Metadata']
  ];
  result.unavailableFields = checks.filter(([key]) => result[key] == null).map(([, label]) => label);
}

/**
 * Generates pre-upload compatibility diagnostics distinguishing local preservation vs server behavior.
 */
export function buildDiagnostics(metadata, settings = DEFAULT_SETTINGS) {
  const diagnostics = [];

  if (!metadata) {
    return [{ level: 'info', code: 'NO_FILE', message: 'Select an original video file to run diagnostics.' }];
  }

  if (metadata.fileSizeBytes > TIKTOK_GUIDELINES.maxRecommendedFileBytes) {
    diagnostics.push({
      level: 'error',
      code: 'FILE_TOO_LARGE',
      message: `File size (${formatBytes(metadata.fileSizeBytes)}) exceeds 4 GB upload limit.`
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
      message: `Source is ${metadata.fps} FPS. Local original bytes will be preserved during transfer, though TikTok server-side transcoding typically normalizes published feeds to 30/60 FPS.`
    });
  }

  if (metadata.hdrMetadata || metadata.dolbyVisionDetected) {
    diagnostics.push({
      level: 'info',
      code: 'HDR_METADATA_PRESENT',
      message: `Detected ${metadata.hdrMetadata || 'Dolby Vision'}. Bridge preserves raw container atoms locally without SDR down-conversion.`
    });
  }

  if (settings.preserveOriginalBytes) {
    diagnostics.push({
      level: 'ok',
      code: 'IMMUTABLE_SOURCE_LOCKED',
      message: 'Original source bytes are locked immutable; local browser recompression is disabled.'
    });
  }

  return diagnostics;
}

/**
 * Builds deterministic sequential upload chunks with exact Content-Length & Content-Range headers
 * matching the TikTok Content Posting API specification.
 */
export function planSequentialChunks(totalBytes, preferredChunkBytes = TIKTOK_GUIDELINES.defaultChunkSizeBytes) {
  if (!Number.isFinite(totalBytes) || totalBytes <= 0) {
    throw new Error('File size must be greater than 0 bytes.');
  }

  // TikTok Content Posting API requires chunks between 5 MB and 64 MB, except when entire file <= 64 MB
  const chunkSize =
    totalBytes <= TIKTOK_GUIDELINES.maxChunkSizeBytes
      ? totalBytes
      : Math.min(
          TIKTOK_GUIDELINES.maxChunkSizeBytes,
          Math.max(TIKTOK_GUIDELINES.minChunkSizeBytes, preferredChunkBytes)
        );

  const chunks = [];
  let offset = 0;
  let index = 0;

  while (offset < totalBytes) {
    const remaining = totalBytes - offset;
    // Merge small trailing remainder (< 5MB) into final chunk if total <= maxChunkSizeBytes, or keep sequential byte-accurate range
    const currentSize =
      remaining < TIKTOK_GUIDELINES.minChunkSizeBytes && chunks.length > 0 && chunks[chunks.length - 1].length + remaining <= TIKTOK_GUIDELINES.maxChunkSizeBytes
        ? null
        : Math.min(chunkSize, remaining);

    if (currentSize === null) {
      const prev = chunks[chunks.length - 1];
      prev.end = totalBytes - 1;
      prev.length = prev.end - prev.start + 1;
      prev.contentLength = prev.length;
      prev.contentRange = `bytes ${prev.start}-${prev.end}/${totalBytes}`;
      break;
    }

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
    chunks
  };
}

/**
 * Verifies Content-Range & Content-Length invariants and executes sequential chunk uploads with retry/expiry handling.
 */
export async function executeChunkedUpload({
  file,
  uploadUrl,
  chunkSizeBytes = TIKTOK_GUIDELINES.defaultChunkSizeBytes,
  maxRetries = 3,
  fetchImpl = globalThis.fetch,
  onProgress = () => {},
  signal
}) {
  if (!file) throw new Error('Missing original file.');
  if (!uploadUrl || !uploadUrl.startsWith('https://')) {
    throw new Error('Upload URL must be a valid HTTPS endpoint.');
  }
  if (typeof fetchImpl !== 'function') {
    throw new Error('Fetch implementation unavailable.');
  }

  const plan = planSequentialChunks(file.size, chunkSizeBytes);
  let uploadedBytes = 0;
  const startedAt = Date.now();

  for (const chunk of plan.chunks) {
    if (signal?.aborted) {
      throw new Error('Upload cancelled by user.');
    }

    const blobSlice = file.slice(chunk.start, chunk.end + 1);
    if (blobSlice.size !== chunk.contentLength) {
      throw new Error(`Chunk ${chunk.index} byte length mismatch (${blobSlice.size} vs ${chunk.contentLength}).`);
    }

    let attempt = 0;
    let delivered = false;
    let lastErr = null;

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

        if (res.status === 401 || res.status === 403 || res.status === 410) {
          throw new Error(`Upload URL expired or rejected (HTTP ${res.status}). Re-initialize upload session.`);
        }
        if (!res.ok && res.status !== 206 && res.status !== 308) {
          throw new Error(`Chunk ${chunk.index} failed with HTTP ${res.status}.`);
        }

        delivered = true;
      } catch (err) {
        lastErr = err;
        if (err.message?.includes('expired') || signal?.aborted || attempt === maxRetries) {
          throw err;
        }
        attempt += 1;
        await new Promise((r) => setTimeout(r, 400 * attempt));
      }
    }

    if (!delivered && lastErr) throw lastErr;

    uploadedBytes += chunk.contentLength;
    const elapsedSec = Math.max(0.001, (Date.now() - startedAt) / 1000);
    onProgress({
      chunkIndex: chunk.index,
      totalChunks: plan.chunkCount,
      uploadedBytes,
      totalBytes: plan.totalBytes,
      percent: Math.round((uploadedBytes / plan.totalBytes) * 100),
      bytesPerSecond: Math.round(uploadedBytes / elapsedSec)
    });
  }

  return {
    completed: true,
    uploadedBytes,
    totalBytes: plan.totalBytes,
    chunkCount: plan.chunkCount
  };
}

/**
 * Builds the 4-stage comparison matrix distinguishing A (Original), B (Browser Prepared),
 * C (Transferred to TikTok), and D (Published Version).
 */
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
        metric: 'Codec',
        original: originalMeta?.videoCodec || 'Unavailable',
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
