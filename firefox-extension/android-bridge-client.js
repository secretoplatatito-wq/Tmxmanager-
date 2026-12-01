/**
 * TMX TikTok HQ Bridge — Android App Loopback HTTP Client (127.0.0.1)
 * Validates pasted localhost pairing URLs strictly to loopback hosts, fetches
 * tmx-handoff-v2 manifests, workspace queues (/tmx/queue), device telemetry (/tmx/device),
 * streams prepared videos with SHA-256 verification, and posts Studio feedback back to TMXManager.
 */

import { computeFileIntegrity, verifyAndroidPairingManifest } from './bridge-engine.js';

export const ANDROID_BRIDGE_URL_STORAGE_KEY = 'tmx_android_bridge_url';

export function isLoopbackHostname(hostname) {
  const h = String(hostname || '').toLowerCase();
  return h === '127.0.0.1' || h === 'localhost';
}

function appendToken(url, token) {
  return token ? `${url}?token=${encodeURIComponent(token)}` : url;
}

export function parseAndroidBridgeUrl(rawUrl) {
  const input = String(rawUrl || '').trim();
  if (!input) {
    throw new Error('Paste the Localhost Bridge URL copied from the TMXManager Android app.');
  }

  let parsed;
  try {
    parsed = new URL(input);
  } catch {
    throw new Error('Invalid localhost URL format. Expected http://127.0.0.1:<port>/?token=...');
  }

  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new Error('Unsupported bridge URL protocol; only http://127.0.0.1:<port> is allowed.');
  }
  if (!isLoopbackHostname(parsed.hostname)) {
    throw new Error('Security boundary: Android bridge URL must point strictly to 127.0.0.1 or localhost.');
  }

  const token = parsed.searchParams.get('token') || '';
  const port = parsed.port ? Number(parsed.port) : (parsed.protocol === 'https:' ? 443 : 80);
  if (!Number.isInteger(port) || port <= 0 || port > 65535) {
    throw new Error('Invalid port in localhost bridge URL.');
  }

  const origin = `${parsed.protocol}//${parsed.hostname}:${port}`;
  return {
    origin,
    hostname: parsed.hostname,
    port,
    token,
    healthUrl: `${origin}/tmx/health`,
    manifestUrl: appendToken(`${origin}/tmx/manifest`, token),
    videoUrl: appendToken(`${origin}/tmx/video`, token),
    queueUrl: appendToken(`${origin}/tmx/queue`, token),
    deviceUrl: appendToken(`${origin}/tmx/device`, token),
    feedbackUrl: appendToken(`${origin}/tmx/feedback`, token),
    videoUrlForItem: (itemId) => {
      if (!itemId) return appendToken(`${origin}/tmx/video`, token);
      const u = new URL(`${origin}/tmx/video`);
      u.searchParams.set('item', String(itemId));
      if (token) u.searchParams.set('token', token);
      return u.toString();
    }
  };
}

export function sanitizeBridgeUrlForDisplay(rawUrl) {
  try {
    const info = parseAndroidBridgeUrl(rawUrl);
    return `${info.origin}/?token=${info.token ? '[REDACTED]' : 'NONE'}`;
  } catch {
    return '[invalid-url]';
  }
}

export async function probeAndroidBridge({ rawUrl, fetchImpl = globalThis.fetch } = {}) {
  if (typeof fetchImpl !== 'function') {
    throw new Error('fetch API unavailable in this environment.');
  }
  const conn = parseAndroidBridgeUrl(rawUrl);
  const headers = conn.token ? { Authorization: `Bearer ${conn.token}` } : {};

  const healthRes = await fetchImpl(conn.healthUrl, { method: 'GET', cache: 'no-store' });
  if (!healthRes.ok) {
    throw new Error(`Android bridge health check returned HTTP ${healthRes.status}.`);
  }
  const health = await healthRes.json();
  if (!health?.ok) {
    throw new Error('Target localhost endpoint is not a TMXManager bridge server.');
  }

  const manifestRes = await fetchImpl(conn.manifestUrl, {
    method: 'GET',
    headers,
    cache: 'no-store'
  });
  if (manifestRes.status === 401) {
    throw new Error('Bridge session token rejected (HTTP 401). Copy the updated URL from TMXManager.');
  }
  if (!manifestRes.ok) {
    throw new Error(`Android manifest endpoint returned HTTP ${manifestRes.status}.`);
  }

  const manifest = await manifestRes.json();
  return {
    ok: true,
    connection: conn,
    health,
    manifest
  };
}

export async function fetchAndroidDeviceTelemetry({ rawUrl, fetchImpl = globalThis.fetch } = {}) {
  const conn = parseAndroidBridgeUrl(rawUrl);
  const headers = conn.token ? { Authorization: `Bearer ${conn.token}` } : {};
  const res = await fetchImpl(conn.deviceUrl, { method: 'GET', headers, cache: 'no-store' });
  if (!res.ok) {
    return { ok: false, status: res.status };
  }
  return await res.json();
}

export async function fetchAndroidBridgeQueue({ rawUrl, fetchImpl = globalThis.fetch } = {}) {
  const conn = parseAndroidBridgeUrl(rawUrl);
  const headers = conn.token ? { Authorization: `Bearer ${conn.token}` } : {};
  const res = await fetchImpl(conn.queueUrl, { method: 'GET', headers, cache: 'no-store' });
  if (!res.ok) {
    return { ok: false, status: res.status, items: [] };
  }
  return await res.json();
}

async function pullViaRangeWindows({ url, headers, totalBytes, chunkSizeBytes, onProgress, signal, fetchImpl }) {
  const parts = [];
  let loaded = 0;
  const startedAt = Date.now();

  while (loaded < totalBytes) {
    if (signal?.aborted) throw new Error('Android bridge pull aborted by user.');
    const end = Math.min(totalBytes - 1, loaded + chunkSizeBytes - 1);
    const res = await fetchImpl(url, {
      method: 'GET',
      headers: {
        ...headers,
        Range: `bytes=${loaded}-${end}`
      },
      cache: 'no-store',
      signal
    });
    if (res.status !== 206 && res.status !== 200) {
      throw new Error(`Failed to pull range bytes=${loaded}-${end} (HTTP ${res.status}).`);
    }
    const buf = await res.arrayBuffer();
    if (!buf.byteLength) break;
    parts.push(new Uint8Array(buf));
    loaded += buf.byteLength;
    const elapsedSec = Math.max(0.05, (Date.now() - startedAt) / 1000);
    onProgress?.({
      loadedBytes: loaded,
      totalBytes,
      percent: Math.min(100, Math.round((loaded / totalBytes) * 100)),
      bytesPerSecond: Math.round(loaded / elapsedSec)
    });
    if (res.status === 200) break; // Server returned entire stream cleanly
  }
  return parts;
}

export async function pullVideoFromAndroidBridge({
  rawUrl,
  itemId = null,
  chunkedRangeThresholdBytes = 128 * 1024 * 1024,
  rangeChunkSizeBytes = 16 * 1024 * 1024,
  fetchImpl = globalThis.fetch,
  onProgress = null,
  signal = null
} = {}) {
  const probe = await probeAndroidBridge({ rawUrl, fetchImpl });
  const { connection, manifest } = probe;

  let targetMeta = manifest;
  let targetUrl = connection.videoUrl;

  if (itemId) {
    const queue = await fetchAndroidBridgeQueue({ rawUrl, fetchImpl }).catch(() => ({ items: [] }));
    const item = (queue.items || []).find((entry) => entry.id === itemId);
    if (!item) {
      throw new Error(`Queue item "${itemId}" no longer exists on TMXManager.`);
    }
    targetMeta = {
      ...manifest,
      hasMedia: true,
      fileName: item.fileName,
      mimeType: item.mimeType || 'video/mp4',
      byteLength: item.byteLength,
      sha256: item.sha256 || null
    };
    targetUrl = connection.videoUrlForItem(itemId);
  }

  if (!targetMeta?.hasMedia || !targetMeta?.byteLength) {
    throw new Error('TMXManager server is running, but no video is selected/prepared in the Android app yet.');
  }

  const headers = connection.token ? { Authorization: `Bearer ${connection.token}` } : {};
  const expectedTotal = Number(targetMeta.byteLength);
  let chunks = [];

  if (expectedTotal >= chunkedRangeThresholdBytes) {
    chunks = await pullViaRangeWindows({
      url: targetUrl,
      headers,
      totalBytes: expectedTotal,
      chunkSizeBytes: rangeChunkSizeBytes,
      onProgress,
      signal,
      fetchImpl
    });
  } else {
    const res = await fetchImpl(targetUrl, {
      method: 'GET',
      headers,
      cache: 'no-store',
      signal
    });

    if (!res.ok) {
      throw new Error(`Failed to pull video from Android bridge (HTTP ${res.status}).`);
    }

    let loaded = 0;
    const startedAt = Date.now();
    if (res.body && typeof res.body.getReader === 'function') {
      const reader = res.body.getReader();
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        if (value && value.byteLength > 0) {
          chunks.push(value);
          loaded += value.byteLength;
          const elapsedSec = Math.max(0.05, (Date.now() - startedAt) / 1000);
          onProgress?.({
            loadedBytes: loaded,
            totalBytes: expectedTotal,
            percent: expectedTotal > 0 ? Math.min(100, Math.round((loaded / expectedTotal) * 100)) : 0,
            bytesPerSecond: Math.round(loaded / elapsedSec)
          });
        }
      }
    } else {
      const buf = await res.arrayBuffer();
      chunks.push(new Uint8Array(buf));
      loaded = buf.byteLength;
      onProgress?.({ loadedBytes: loaded, totalBytes: expectedTotal, percent: 100, bytesPerSecond: loaded });
    }
  }

  const fileName = targetMeta.fileName || 'tmx_android_master.mp4';
  const mimeType = targetMeta.mimeType || 'video/mp4';
  const file = new File(chunks, fileName, { type: mimeType });

  if (expectedTotal > 0 && file.size !== expectedTotal) {
    throw new Error(`Byte size mismatch after pull: got ${file.size} B vs expected ${expectedTotal} B.`);
  }

  const integrity = await computeFileIntegrity(file);
  const verification = targetMeta.sha256
    ? verifyAndroidPairingManifest(
        JSON.stringify({
          bridgeProtocol: 'tmx-handoff-v2',
          fileName: targetMeta.fileName,
          byteLength: targetMeta.byteLength,
          sha256: targetMeta.sha256
        }),
        { fileName: file.name, fileSizeBytes: file.size },
        integrity
      )
    : {
        matched: true,
        shaMatch: true,
        sizeMatch: true,
        summary: `Streamed ${file.name} (${file.size} B); workspace item SHA-256 computed (${integrity.sha256.slice(0, 14)}...).`
      };

  if (targetMeta.sha256 && !verification.shaMatch) {
    throw new Error(`SHA-256 mismatch after localhost pull! ${verification.summary}`);
  }

  return {
    file,
    manifest: targetMeta,
    integrity,
    verification
  };
}

export async function postFeedbackToAndroidBridge({
  rawUrl,
  feedback,
  fetchImpl = globalThis.fetch
} = {}) {
  if (!rawUrl || typeof fetchImpl !== 'function') return { ok: false, skipped: true };
  try {
    const conn = parseAndroidBridgeUrl(rawUrl);
    const res = await fetchImpl(conn.feedbackUrl, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        ...(conn.token ? { Authorization: `Bearer ${conn.token}` } : {})
      },
      body: JSON.stringify(feedback || {})
    });
    if (!res.ok) return { ok: false, status: res.status };
    return await res.json();
  } catch (err) {
    return { ok: false, error: err?.message || 'Feedback post failed' };
  }
}
