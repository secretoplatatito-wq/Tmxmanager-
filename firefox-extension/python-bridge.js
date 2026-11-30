/**
 * TMX TikTok HQ Bridge — Python Local Companion Connector (127.0.0.1:8765)
 * Probes optional local Python+FFmpeg worker, delegates unsupported formats or 8K/480fps
 * hardware-exceeding jobs when running, and verifies output MP4 specs via binary inspection.
 */

import { inspectBinaryMediaHeader, verifyMediaTargetMatch } from './bridge-engine.js';

export const DEFAULT_PYTHON_BRIDGE_URL = 'http://127.0.0.1:8765';

export async function probePythonCompanion({
  baseUrl = DEFAULT_PYTHON_BRIDGE_URL,
  fetchImpl = globalThis.fetch
} = {}) {
  if (typeof fetchImpl !== 'function') {
    return { available: false, reason: 'Fetch unavailable.' };
  }
  const ac = typeof AbortController === 'function' ? new AbortController() : null;
  const timer = ac ? setTimeout(() => ac.abort(), 1400) : null;
  try {
    const res = await fetchImpl(`${baseUrl.replace(/\/$/, '')}/health`, {
      method: 'GET',
      signal: ac?.signal
    });
    if (!res.ok) {
      return { available: false, reason: `HTTP ${res.status} from ${baseUrl}` };
    }
    const json = await res.json();
    return {
      available: Boolean(json?.ok),
      baseUrl: baseUrl.replace(/\/$/, ''),
      ffmpeg: json?.ffmpeg || null,
      ffprobe: json?.ffprobe || null,
      cpuCount: json?.cpuCount || null,
      supportedFps: json?.supportedFps || [24, 30, 60, 120, 240, 480],
      reason: json?.ok
        ? `Python FFmpeg Companion ready (${json.cpuCount || '?'} threads)`
        : 'Python bridge responded but ffmpeg/ffprobe missing in PATH.'
    };
  } catch {
    return {
      available: false,
      baseUrl: baseUrl.replace(/\/$/, ''),
      reason: 'Local Python FFmpeg Companion not running (optional for 8K/480fps or MKV/AVI/FLV).'
    };
  } finally {
    if (timer) clearTimeout(timer);
  }
}

export async function transcodeViaPythonCompanion({
  file,
  resolution = '2160x3840',
  fps = 120,
  bitrateMbps = 60,
  codec = 'h264',
  baseUrl = DEFAULT_PYTHON_BRIDGE_URL,
  fetchImpl = globalThis.fetch
}) {
  if (!file) throw new Error('Missing video file.');
  const targetUrl = `${baseUrl.replace(/\/$/, '')}/transcode`;
  const res = await fetchImpl(targetUrl, {
    method: 'POST',
    headers: {
      'X-TMX-Resolution': String(resolution),
      'X-TMX-FPS': String(fps),
      'X-TMX-Bitrate': String(bitrateMbps),
      'X-TMX-Codec': String(codec),
      'X-TMX-FileName': file.name || 'input.mp4'
    },
    body: file
  });

  if (!res.ok) {
    const text = await res.text().catch(() => '');
    throw new Error(`Python FFmpeg bridge error HTTP ${res.status}: ${text.slice(0, 180)}`);
  }

  const outBuf = await res.arrayBuffer();
  const outName = `${(file.name || 'video').replace(/\.[^.]+$/, '')}_tmx_${resolution}_${fps}fps_${bitrateMbps}M.mp4`;
  const outFile = new File([outBuf], outName, { type: 'video/mp4', lastModified: Date.now() });

  const actualMeta = inspectBinaryMediaHeader(
    outBuf.slice(0, Math.min(outBuf.byteLength, 4 * 1024 * 1024)),
    outName,
    'video/mp4',
    outFile.size
  );

  const [tw, th] = /^\d+x\d+$/.test(resolution) ? resolution.split('x').map(Number) : [null, null];
  const audit = verifyMediaTargetMatch(actualMeta, {
    targetWidth: tw,
    targetHeight: th,
    targetFps: Number(fps),
    targetBitrateMbps: Number(bitrateMbps)
  });

  let serverAudit = null;
  let handoffManifest = null;
  try {
    const rawAudit = res.headers?.get?.('X-TMX-Audit');
    if (rawAudit) serverAudit = JSON.parse(rawAudit);
    const rawHandoff = res.headers?.get?.('X-TMX-Handoff');
    if (rawHandoff) handoffManifest = JSON.parse(rawHandoff);
  } catch {
    // Ignore optional response header JSON errors
  }

  return {
    outputFile: outFile,
    actualMeta,
    audit,
    serverAudit,
    handoffManifest
  };
}

export function buildPythonCliSnippet({
  fileName = 'input.mkv',
  resolution = '4320x7680',
  fps = 240,
  bitrateMbps = 120,
  codec = 'hevc'
} = {}) {
  return `python3 tmx_ffmpeg_bridge.py transcode "${fileName}" --res ${resolution} --fps ${fps} --bitrate ${bitrateMbps} --codec ${codec}`;
}
