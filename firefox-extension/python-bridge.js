/**
 * TMX TikTok HQ Bridge — Python Local Companion Connector (127.0.0.1:8765)
 * Supports v2.1 Async Job Queue + Live FFmpeg Progress Polling, Hardware Encoder Discovery,
 * Remote FFprobe/ISOBMFF Atom Scanning, Lossless Container Bypass Remux, and Sync Fallback.
 */

import { inspectBinaryMediaHeader, verifyMediaTargetMatch } from './bridge-engine.js';

export const DEFAULT_PYTHON_BRIDGE_URL = 'http://127.0.0.1:8765';

function buildAuthHeaders(token) {
  if (!token) return {};
  return {
    Authorization: `Bearer ${token}`,
    'X-TMX-Token': String(token)
  };
}

export async function probePythonCompanion({
  baseUrl = DEFAULT_PYTHON_BRIDGE_URL,
  fetchImpl = globalThis.fetch
} = {}) {
  if (typeof fetchImpl !== 'function') {
    return { available: false, reason: 'Fetch unavailable.' };
  }
  const cleanBase = baseUrl.replace(/\/$/, '');
  const ac = typeof AbortController === 'function' ? new AbortController() : null;
  const timer = ac ? setTimeout(() => ac.abort(), 1600) : null;
  try {
    const res = await fetchImpl(`${cleanBase}/health`, {
      method: 'GET',
      signal: ac?.signal
    });
    if (!res.ok) {
      return { available: false, baseUrl: cleanBase, reason: `HTTP ${res.status} from ${cleanBase}` };
    }
    const json = await res.json();
    const hwLabel = json?.hasHardwareEncoder ? 'HW GPU Ready' : 'CPU x264/x265';
    return {
      available: Boolean(json?.ok),
      version: json?.version || '2.0.0',
      baseUrl: cleanBase,
      ffmpeg: json?.ffmpeg || null,
      ffprobe: json?.ffprobe || null,
      cpuCount: json?.cpuCount || null,
      authRequired: Boolean(json?.authRequired),
      hwEncoders: json?.hwEncoders || {},
      preferredEncoders: json?.preferredEncoders || {},
      hasHardwareEncoder: Boolean(json?.hasHardwareEncoder),
      activeJobs: Number(json?.activeJobs || 0),
      supportedFps: json?.supportedFps || [24, 30, 60, 120, 240, 480],
      supportedResolutions: json?.supportedResolutions || [],
      reason: json?.ok
        ? `Python FFmpeg v${json?.version || '2.0'} ready (${json.cpuCount || '?'} threads • ${hwLabel})`
        : 'Python bridge responded but ffmpeg/ffprobe missing in PATH.'
    };
  } catch {
    return {
      available: false,
      baseUrl: cleanBase,
      reason: 'Local Python FFmpeg Companion not running (optional for 8K/480fps, HDR10 HEVC, or MKV/AVI/FLV).'
    };
  } finally {
    if (timer) clearTimeout(timer);
  }
}

export async function fetchPythonPresets({
  baseUrl = DEFAULT_PYTHON_BRIDGE_URL,
  token = null,
  fetchImpl = globalThis.fetch
} = {}) {
  const cleanBase = baseUrl.replace(/\/$/, '');
  const res = await fetchImpl(`${cleanBase}/presets`, {
    method: 'GET',
    headers: buildAuthHeaders(token)
  });
  if (!res.ok) throw new Error(`Failed to fetch Python presets (HTTP ${res.status}).`);
  const json = await res.json();
  return Array.isArray(json?.presets) ? json.presets : [];
}

export async function probeMediaViaPythonCompanion({
  file,
  baseUrl = DEFAULT_PYTHON_BRIDGE_URL,
  token = null,
  fetchImpl = globalThis.fetch
} = {}) {
  if (!file) throw new Error('Missing media file to probe.');
  const cleanBase = baseUrl.replace(/\/$/, '');
  const res = await fetchImpl(`${cleanBase}/probe`, {
    method: 'POST',
    headers: {
      ...buildAuthHeaders(token),
      'X-TMX-FileName': file.name || 'probe.mp4'
    },
    body: file
  });
  if (!res.ok) {
    const msg = await res.text().catch(() => '');
    throw new Error(`Python /probe error HTTP ${res.status}: ${msg.slice(0, 160)}`);
  }
  const data = await res.json();
  return data?.metadata || data;
}

export async function remuxViaPythonCompanion({
  file,
  baseUrl = DEFAULT_PYTHON_BRIDGE_URL,
  token = null,
  fetchImpl = globalThis.fetch
} = {}) {
  if (!file) throw new Error('Missing media file to remux.');
  const cleanBase = baseUrl.replace(/\/$/, '');
  const res = await fetchImpl(`${cleanBase}/remux`, {
    method: 'POST',
    headers: {
      ...buildAuthHeaders(token),
      'X-TMX-FileName': file.name || 'input.mov'
    },
    body: file
  });
  if (!res.ok) {
    const msg = await res.text().catch(() => '');
    throw new Error(`Python /remux error HTTP ${res.status}: ${msg.slice(0, 160)}`);
  }

  const outBuf = await res.arrayBuffer();
  const outName = `${(file.name || 'video').replace(/\.[^.]+$/, '')}_tmx_remux.mp4`;
  const outFile = new File([outBuf], outName, { type: 'video/mp4', lastModified: Date.now() });
  const actualMeta = inspectBinaryMediaHeader(
    outBuf.slice(0, Math.min(outBuf.byteLength, 4 * 1024 * 1024)),
    outName,
    'video/mp4',
    outFile.size
  );

  let serverAudit = null;
  let handoffManifest = null;
  try {
    const rawAudit = res.headers?.get?.('X-TMX-Audit');
    if (rawAudit) serverAudit = JSON.parse(rawAudit);
    const rawHandoff = res.headers?.get?.('X-TMX-Handoff');
    if (rawHandoff) handoffManifest = JSON.parse(rawHandoff);
  } catch {
    // Ignore optional response header parse errors
  }

  return {
    outputFile: outFile,
    actualMeta,
    serverAudit,
    handoffManifest,
    mode: 'lossless_remux'
  };
}

function parseTargetDimensionsForAudit(resolution, handoffManifest, actualMeta) {
  if (/^\d+x\d+$/.test(String(resolution || ''))) {
    return String(resolution).split('x').map(Number);
  }
  if (handoffManifest?.width && handoffManifest?.height) {
    return [Number(handoffManifest.width), Number(handoffManifest.height)];
  }
  return [actualMeta?.width || null, actualMeta?.height || null];
}

function extractResponseHeadersMetadata(res) {
  let serverAudit = null;
  let handoffManifest = null;
  try {
    const rawAudit = res.headers?.get?.('X-TMX-Audit');
    if (rawAudit) serverAudit = JSON.parse(rawAudit);
    const rawHandoff = res.headers?.get?.('X-TMX-Handoff');
    if (rawHandoff) handoffManifest = JSON.parse(rawHandoff);
  } catch {
    // Ignore optional header JSON parse failures
  }
  return { serverAudit, handoffManifest };
}

export async function transcodeViaPythonCompanion({
  file,
  resolution = '2160x3840',
  fps = 120,
  bitrateMbps = 60,
  codec = 'h264',
  hdrMode = 'auto',
  hwAccel = 'auto',
  baseUrl = DEFAULT_PYTHON_BRIDGE_URL,
  token = null,
  useAsyncJobs = true,
  onProgress = null,
  signal = null,
  pollIntervalMs = 450,
  fetchImpl = globalThis.fetch
}) {
  if (!file) throw new Error('Missing video file.');
  const cleanBase = baseUrl.replace(/\/$/, '');
  const commonHeaders = {
    ...buildAuthHeaders(token),
    'X-TMX-Resolution': String(resolution),
    'X-TMX-FPS': String(fps),
    'X-TMX-Bitrate': String(bitrateMbps),
    'X-TMX-Codec': String(codec),
    'X-TMX-HdrMode': String(hdrMode),
    'X-TMX-HwAccel': String(hwAccel),
    'X-TMX-FileName': file.name || 'input.mp4'
  };

  let outBuf = null;
  let serverAudit = null;
  let handoffManifest = null;
  let usedAsync = false;

  if (useAsyncJobs) {
    try {
      const submitRes = await fetchImpl(`${cleanBase}/jobs`, {
        method: 'POST',
        headers: commonHeaders,
        body: file,
        signal
      });
      if (submitRes.status === 202 || submitRes.status === 200) {
        const submitJson = await submitRes.json();
        const jobId = submitJson?.job?.jobId;
        if (jobId) {
          usedAsync = true;
          onProgress?.({ status: 'queued', percent: 2, frame: 0, fps: 0, speed: 'queued' });
          while (true) {
            if (signal?.aborted) {
              await fetchImpl(`${cleanBase}/jobs/${encodeURIComponent(jobId)}`, {
                method: 'DELETE',
                headers: buildAuthHeaders(token)
              }).catch(() => {});
              throw new Error('Python FFmpeg job cancelled.');
            }
            const statusRes = await fetchImpl(`${cleanBase}/jobs/${encodeURIComponent(jobId)}`, {
              method: 'GET',
              headers: buildAuthHeaders(token),
              signal
            });
            if (!statusRes.ok) {
              throw new Error(`Python job status HTTP ${statusRes.status}`);
            }
            const statusData = await statusRes.json();
            const job = statusData?.job;
            if (!job) throw new Error('Missing job state from Python companion.');

            if (job.progress) {
              onProgress?.({ status: job.status, ...job.progress });
            }

            if (job.status === 'completed') {
              serverAudit = job.audit || null;
              handoffManifest = job.handoff || null;
              const dlRes = await fetchImpl(`${cleanBase}/jobs/${encodeURIComponent(jobId)}/download`, {
                method: 'GET',
                headers: buildAuthHeaders(token),
                signal
              });
              if (!dlRes.ok) {
                throw new Error(`Failed downloading Python job output (HTTP ${dlRes.status})`);
              }
              outBuf = await dlRes.arrayBuffer();
              break;
            }
            if (job.status === 'failed' || job.status === 'cancelled') {
              throw new Error(job.error || `Python FFmpeg job ${job.status}.`);
            }
            await new Promise((r) => setTimeout(r, pollIntervalMs));
          }
        }
      }
    } catch (asyncErr) {
      if (usedAsync) throw asyncErr;
      // Otherwise fall back cleanly to synchronous /transcode endpoint
    }
  }

  if (!outBuf) {
    const res = await fetchImpl(`${cleanBase}/transcode`, {
      method: 'POST',
      headers: commonHeaders,
      body: file,
      signal
    });

    if (!res.ok) {
      const text = await res.text().catch(() => '');
      throw new Error(`Python FFmpeg bridge error HTTP ${res.status}: ${text.slice(0, 180)}`);
    }

    outBuf = await res.arrayBuffer();
    const hdrMeta = extractResponseHeadersMetadata(res);
    serverAudit = hdrMeta.serverAudit;
    handoffManifest = hdrMeta.handoffManifest;
  }

  const outName = `${(file.name || 'video').replace(/\.[^.]+$/, '')}_tmx_${resolution}_${fps}fps_${bitrateMbps}M.mp4`;
  const outFile = new File([outBuf], outName, { type: 'video/mp4', lastModified: Date.now() });

  const actualMeta = inspectBinaryMediaHeader(
    outBuf.slice(0, Math.min(outBuf.byteLength, 4 * 1024 * 1024)),
    outName,
    'video/mp4',
    outFile.size
  );

  const [tw, th] = parseTargetDimensionsForAudit(resolution, handoffManifest, actualMeta);
  const audit = verifyMediaTargetMatch(actualMeta, {
    targetWidth: tw,
    targetHeight: th,
    targetFps: Number(fps),
    targetBitrateMbps: Number(bitrateMbps)
  });

  onProgress?.({ status: 'completed', percent: 100, frame: actualMeta.totalVideoFrames || 0, fps: actualMeta.fps || fps, speed: 'done' });

  return {
    outputFile: outFile,
    actualMeta,
    audit,
    serverAudit,
    handoffManifest,
    usedAsyncJobs: usedAsync
  };
}

export function buildPythonCliSnippet({
  fileName = 'input.mkv',
  resolution = 'auto_4k',
  fps = 240,
  bitrateMbps = 120,
  codec = 'hevc',
  hdrMode = 'auto',
  hwAccel = 'auto'
} = {}) {
  const hdrFlag = hdrMode && hdrMode !== 'auto' ? ` --hdr-mode ${hdrMode}` : '';
  const hwFlag = hwAccel && hwAccel !== 'auto' ? ` --hw-accel ${hwAccel}` : '';
  return `python3 tmx_ffmpeg_bridge.py transcode "${fileName}" --res ${resolution} --fps ${fps} --bitrate ${bitrateMbps} --codec ${codec}${hdrFlag}${hwFlag}`;
}
