/**
 * TMX TikTok HQ Bridge — Page Main-World Hook (injected ONLY on /tiktokstudio/upload)
 *
 * Explicit Cross-Device Pipeline Architecture (Mobile & Desktop Browser Sandbox):
 *   1. [HANDSHAKE & EXECUTE] Session-nonce handshake + readiness verification with isolated script
 *   2. [FLUSH]               Clears stale preview ObjectURLs, non-auth upload CacheStorage buckets,
 *                            and terminates tracked client-side compression/transcode Workers
 *   3. [INTERCEPT & HOOK]    Hooks fetch(), XMLHttpRequest, FormData, HTMLInputElement, & FSA Picker
 *   4. [BRIDGE & TUNNEL]     Detects client-side Blob recompression shrinkage and enforces direct
 *                            raw payload pass-through when Raw Tunnel Guard is armed
 */
(() => {
  if (globalThis.__TMX_MAIN_WORLD_HOOK_INSTALLED__) return;
  globalThis.__TMX_MAIN_WORLD_HOOK_INSTALLED__ = true;

  const ACCEPT_ALL_MEDIA = 'video/*,.mp4,.mov,.mkv,.webm,.avi,.flv,.ts,.m4v,.3gp,.ogv';
  const COMPRESSION_WORKER_RE = /(ffmpeg|transcode|compress|reencode|mp4box|muxer|encoder|videoprocess)/i;
  const UPLOAD_CACHE_NAME_RE = /(upload|transcode|video|media|ffmpeg|draft|studio[-_]?cache)/i;

  const state = {
    sessionNonce: null,
    handshakeVerified: false,
    rawTunnelArmed: true,
    blockCompressionWorkers: true,
    autoUnlockInputs: true,
    trackedBlobUrls: new Map(), // blobUrl -> { mime, createdAt }
    trackedWorkers: new Map(),  // workerRef -> { scriptUrl, kind, createdAt, isCompression }
    tunnelFiles: new Map(),     // fileNameLower -> { file, size, sha256Hint, armedAt, sliceRanges: [] }
    blobToTunnelKey: new WeakMap(),
    hooksActive: {
      url: false,
      worker: false,
      sharedWorker: false,
      formData: false,
      blobSlice: false,
      fetch: false,
      xhr: false,
      sendBeacon: false,
      canvasObserve: false
    },
    activeTransfers: 0,
    totalInterceptedBytes: 0,
    totalSwappedPayloads: 0,
    terminatedWorkerCount: 0,
    clearedIndexedDbs: 0,
    observedCanvasOps: 0
  };

  /**
   * Merges overlapping [start, end) byte intervals to compute verified wire-slice coverage.
   * @param {Array<[number, number]>} ranges
   * @returns {Array<[number, number]>}
   */
  function mergeByteRanges(ranges) {
    if (!Array.isArray(ranges) || !ranges.length) return [];
    const sorted = ranges
      .filter((r) => Array.isArray(r) && Number.isFinite(r[0]) && Number.isFinite(r[1]) && r[1] > r[0])
      .map((r) => [r[0], r[1]])
      .sort((a, b) => a[0] - b[0]);
    if (!sorted.length) return [];
    const merged = [sorted[0]];
    for (let i = 1; i < sorted.length; i++) {
      const cur = sorted[i];
      const prev = merged[merged.length - 1];
      if (cur[0] <= prev[1]) {
        prev[1] = Math.max(prev[1], cur[1]);
      } else {
        merged.push(cur);
      }
    }
    return merged;
  }

  function computeTunnelCoverageSummary() {
    let totalRegisteredBytes = 0;
    let totalSlicedBytes = 0;
    const files = [];
    for (const [key, entry] of state.tunnelFiles.entries()) {
      const merged = mergeByteRanges(entry.sliceRanges || []);
      entry.sliceRanges = merged;
      const covered = merged.reduce((acc, [s, e]) => acc + (e - s), 0);
      totalRegisteredBytes += entry.size || 0;
      totalSlicedBytes += Math.min(entry.size || covered, covered);
      files.push({
        fileName: entry.file?.name || key,
        size: entry.size || 0,
        slicedBytes: covered,
        coveragePct: entry.size > 0 ? Math.min(100, Math.round((covered / entry.size) * 1000) / 10) : 0
      });
    }
    const overallPct = totalRegisteredBytes > 0
      ? Math.min(100, Math.round((totalSlicedBytes / totalRegisteredBytes) * 1000) / 10)
      : 0;
    return { totalRegisteredBytes, totalSlicedBytes, overallPct, files };
  }

  /**
   * @param {string} name
   * @param {Record<string, unknown>} [detail]
   */
  const emit = (name, detail = {}) => {
    try {
      window.dispatchEvent(new CustomEvent(name, {
        detail: {
          ...detail,
          _tmxNonce: state.sessionNonce || null,
          _ts: Date.now()
        }
      }));
    } catch {
      // Ignore restricted window dispatch failures
    }
  };

  /**
   * @param {string} raw
   */
  function redactUrlHost(raw) {
    try {
      const u = new URL(String(raw || ''), location.origin);
      return {
        origin: u.origin,
        pathname: u.pathname,
        redacted: u.search ? `${u.origin}${u.pathname}?[REDACTED]` : `${u.origin}${u.pathname}`,
        hostname: u.hostname
      };
    } catch {
      return { origin: '', pathname: '', redacted: String(raw || '').split('?')[0], hostname: '' };
    }
  }

  /**
   * @param {{ hostname: string, pathname: string }} urlInfo
   * @param {Record<string, string>|null} [headers]
   */
  function isUploadRelatedEndpoint(urlInfo, headers = null) {
    const h = (urlInfo.hostname || '').toLowerCase();
    const p = (urlInfo.pathname || '').toLowerCase();
    if (/tiktok|byteoversea|ibytedtos|musical\.ly|ttwstatic/i.test(h) && /upload|chunk|apply|commit|media|video|vod/i.test(p)) {
      return true;
    }
    if (headers && (headers['content-range'] || headers['Content-Range'])) return true;
    return false;
  }

  /**
   * @param {unknown} body
   * @returns {number}
   */
  function measureBodyBytes(body) {
    if (!body) return 0;
    if (typeof Blob !== 'undefined' && body instanceof Blob) return body.size || 0;
    if (body instanceof ArrayBuffer) return body.byteLength || 0;
    if (ArrayBuffer.isView(body)) return body.byteLength || 0;
    if (typeof FormData !== 'undefined' && body instanceof FormData) {
      let sum = 0;
      try {
        for (const [, val] of body.entries()) {
          if (typeof Blob !== 'undefined' && val instanceof Blob) sum += val.size || 0;
          else if (typeof val === 'string') sum += val.length;
        }
      } catch {
        return 0;
      }
      return sum;
    }
    if (typeof body === 'string') return body.length;
    return 0;
  }

  // -------------------------------------------------------------------------
  // [BRIDGE & TUNNEL]: FormData & File Raw Payload Integrity Preservation
  // -------------------------------------------------------------------------

  /**
   * Checks whether an outgoing upload body holds a shrunk recompressed FormData entry
   * matching a TMX-registered raw File, and optionally restores the exact verified bytes.
   */
  function inspectAndTunnelBody(body, urlInfo, headers = {}) {
    let bodyBytes = measureBodyBytes(body);
    let swapped = false;
    let compressionSuspected = false;
    const isSegmentedRange = Boolean(headers['content-range'] || headers['Content-Range']);

    if (!state.tunnelFiles.size || isSegmentedRange) {
      return { body, bodyBytes, swapped, compressionSuspected };
    }

    if (typeof FormData !== 'undefined' && body instanceof FormData) {
      const updates = [];
      try {
        for (const [key, val] of body.entries()) {
          if (typeof File !== 'undefined' && val instanceof File) {
            const reg = state.tunnelFiles.get((val.name || '').toLowerCase());
            if (reg && reg.file && val.size < reg.size * 0.85) {
              compressionSuspected = true;
              if (state.rawTunnelArmed) {
                updates.push([key, reg.file]);
                swapped = true;
              }
            }
          }
        }
        if (swapped) {
          const cloned = new FormData();
          for (const [key, val] of body.entries()) {
            const replacement = updates.find(([uk]) => uk === key);
            if (replacement && typeof Blob !== 'undefined' && val instanceof Blob) {
              cloned.append(key, replacement[1], replacement[1].name);
            } else {
              cloned.append(key, val);
            }
          }
          body = cloned;
          bodyBytes = measureBodyBytes(body);
          state.totalSwappedPayloads += 1;
        }
      } catch {
        // Fallback safely to untouched FormData
      }
    } else if (typeof File !== 'undefined' && body instanceof File) {
      const reg = state.tunnelFiles.get((body.name || '').toLowerCase());
      if (reg && reg.file && body.size < reg.size * 0.85) {
        compressionSuspected = true;
        if (state.rawTunnelArmed) {
          body = reg.file;
          bodyBytes = reg.file.size;
          swapped = true;
          state.totalSwappedPayloads += 1;
        }
      }
    }

    if (compressionSuspected) {
      emit('tmx-compression-intercepted', {
        url: urlInfo.redacted,
        swapped,
        restoredBytes: bodyBytes
      });
    }

    return { body, bodyBytes, swapped, compressionSuspected };
  }

  // -------------------------------------------------------------------------
  // [FLUSH]: Cache, Blob URL, and Compression Worker Cleanup
  // -------------------------------------------------------------------------

  async function flushUploadCompressionAndCaches(options = {}) {
    const keepLatestBlobUrl = options.keepLatestBlobUrl || null;
    let revokedUrls = 0;
    let clearedCaches = 0;
    let terminatedWorkers = 0;

    // 1. Revoke stale preview blob URLs created on the upload page
    for (const [blobUrl, info] of state.trackedBlobUrls.entries()) {
      if (keepLatestBlobUrl && blobUrl === keepLatestBlobUrl) continue;
      if (info && Date.now() - info.createdAt > 1500) {
        try {
          URL.revokeObjectURL(blobUrl);
          state.trackedBlobUrls.delete(blobUrl);
          revokedUrls += 1;
        } catch {
          // Ignore URL revocation errors
        }
      }
    }

    // 2. Terminate tracked video-compression / transcode Web Workers
    for (const [workerRef, meta] of state.trackedWorkers.entries()) {
      if (meta?.isCompression || options.forceAllWorkers) {
        try {
          workerRef.terminate?.();
          terminatedWorkers += 1;
          state.terminatedWorkerCount += 1;
          state.trackedWorkers.delete(workerRef);
        } catch {
          // Ignore already-closed workers
        }
      }
    }

    // 3. Flush non-auth upload/transcode CacheStorage entries
    if (typeof caches !== 'undefined' && typeof caches.keys === 'function') {
      try {
        const names = await caches.keys();
        for (const name of names) {
          if (UPLOAD_CACHE_NAME_RE.test(name)) {
            const deleted = await caches.delete(name).catch(() => false);
            if (deleted) clearedCaches += 1;
          }
        }
      } catch {
        // CacheStorage unavailable in private contexts
      }
    }

    // 4. Flush non-auth upload/transcode IndexedDB draft caches (never delete auth/session DBs)
    let clearedIdbs = 0;
    if (typeof indexedDB !== 'undefined' && typeof indexedDB.databases === 'function') {
      try {
        const dbs = await indexedDB.databases();
        for (const db of dbs || []) {
          const dbName = String(db?.name || '');
          if (dbName && UPLOAD_CACHE_NAME_RE.test(dbName) && !/(auth|session|token|passport|cookie|login)/i.test(dbName)) {
            await new Promise((resolve) => {
              try {
                const req = indexedDB.deleteDatabase(dbName);
                req.onsuccess = () => { clearedIdbs += 1; resolve(true); };
                req.onerror = () => resolve(false);
                req.onblocked = () => resolve(false);
              } catch {
                resolve(false);
              }
            });
          }
        }
      } catch {
        // Ignore restricted IndexedDB enumeration
      }
    }
    state.clearedIndexedDbs += clearedIdbs;

    // 5. Hint garbage collector / unlock file inputs cleanly
    const unlockedInputs = unlockPageFileInputs();

    const summary = {
      revokedUrls,
      terminatedWorkers,
      clearedCaches,
      clearedIdbs,
      unlockedInputs,
      timestamp: new Date().toISOString()
    };
    emit('tmx-flush-completed', summary);
    return summary;
  }

  function unlockPageFileInputs(root = document, depth = 0) {
    if (!root || depth > 6) return 0;
    let unlocked = 0;
    try {
      const inputs = root.querySelectorAll('input[type="file"]');
      inputs.forEach((inp) => {
        if (inp.getAttribute('accept') !== ACCEPT_ALL_MEDIA) {
          inp.setAttribute('accept', ACCEPT_ALL_MEDIA);
        }
        inp.removeAttribute('disabled');
        unlocked += 1;
      });
      const all = root.querySelectorAll('*');
      all.forEach((el) => {
        if (el.shadowRoot) {
          unlocked += unlockPageFileInputs(el.shadowRoot, depth + 1);
        }
      });
    } catch {
      // Ignore restricted roots
    }
    return unlocked;
  }

  // Track URL.createObjectURL allocations for safe flush cleanup
  try {
    if (typeof URL.createObjectURL === 'function') {
      const origCreateUrl = URL.createObjectURL.bind(URL);
      URL.createObjectURL = function (obj) {
        const resUrl = origCreateUrl(obj);
        if (typeof resUrl === 'string' && resUrl.startsWith('blob:')) {
          state.trackedBlobUrls.set(resUrl, {
            size: obj?.size || 0,
            mime: obj?.type || '',
            createdAt: Date.now()
          });
        }
        return resUrl;
      };
      state.hooksActive.url = true;
    }
  } catch {
    // Ignore URL hook failure
  }

  // Track bounded Blob.prototype.slice / File.prototype.slice ranges on registered tunnel files
  try {
    if (typeof Blob !== 'undefined' && typeof Blob.prototype.slice === 'function') {
      const origBlobSlice = Blob.prototype.slice;
      Blob.prototype.slice = function (start, end, contentType) {
        try {
          const tunnelKey = state.blobToTunnelKey.get(this) || (this.name ? String(this.name).toLowerCase() : null);
          const reg = tunnelKey ? state.tunnelFiles.get(tunnelKey) : null;
          if (reg && (reg.file === this || (this.name && this.size === reg.size))) {
            const sz = Number(this.size || 0);
            const sNorm = start == null ? 0 : (start < 0 ? Math.max(0, sz + Number(start)) : Math.min(sz, Number(start)));
            const eNorm = end == null ? sz : (end < 0 ? Math.max(0, sz + Number(end)) : Math.min(sz, Number(end)));
            if (eNorm > sNorm) {
              reg.sliceRanges.push([sNorm, eNorm]);
              if (reg.sliceRanges.length > 256) {
                reg.sliceRanges = mergeByteRanges(reg.sliceRanges);
              }
            }
          }
        } catch {
          // Non-fatal slice tracking error
        }
        return origBlobSlice.call(this, start, end, contentType);
      };
      state.hooksActive.blobSlice = true;
    }
  } catch {
    // Ignore Blob.slice hook errors
  }

  // Monitor & guard against client-side compression Worker & SharedWorker creation
  try {
    if (typeof window.Worker === 'function') {
      const OrigWorker = window.Worker;
      const WrappedWorker = function TMXGuardedWorker(scriptUrl, options) {
        const urlStr = String(scriptUrl || '');
        const nameStr = String(options?.name || '');
        const isCompression = COMPRESSION_WORKER_RE.test(urlStr) || COMPRESSION_WORKER_RE.test(nameStr);

        if (isCompression && state.blockCompressionWorkers && state.tunnelFiles.size > 0) {
          state.terminatedWorkerCount += 1;
          emit('tmx-worker-blocked', { kind: 'worker', scriptUrl: redactUrlHost(urlStr).redacted, name: nameStr });
          throw new DOMException('TMX Raw Tunnel Guard blocked client-side compression worker to preserve original video bytes.', 'AbortError');
        }

        const worker = new OrigWorker(scriptUrl, options);
        state.trackedWorkers.set(worker, {
          scriptUrl: urlStr.slice(0, 120),
          name: nameStr,
          kind: 'worker',
          isCompression,
          createdAt: Date.now()
        });
        return worker;
      };
      WrappedWorker.prototype = OrigWorker.prototype;
      window.Worker = WrappedWorker;
      state.hooksActive.worker = true;
    }

    if (typeof window.SharedWorker === 'function') {
      const OrigSharedWorker = window.SharedWorker;
      const WrappedSharedWorker = function TMXGuardedSharedWorker(scriptUrl, options) {
        const urlStr = String(scriptUrl || '');
        const nameStr = typeof options === 'string' ? options : String(options?.name || '');
        const isCompression = COMPRESSION_WORKER_RE.test(urlStr) || COMPRESSION_WORKER_RE.test(nameStr);

        if (isCompression && state.blockCompressionWorkers && state.tunnelFiles.size > 0) {
          state.terminatedWorkerCount += 1;
          emit('tmx-worker-blocked', { kind: 'shared-worker', scriptUrl: redactUrlHost(urlStr).redacted, name: nameStr });
          throw new DOMException('TMX Raw Tunnel Guard blocked compression SharedWorker.', 'AbortError');
        }
        return new OrigSharedWorker(scriptUrl, options);
      };
      WrappedSharedWorker.prototype = OrigSharedWorker.prototype;
      window.SharedWorker = WrappedSharedWorker;
      state.hooksActive.sharedWorker = true;
    }
  } catch {
    // Ignore Worker guard failure on restricted environments
  }

  // Intercept FormData.prototype.append / set early so shrunk Blobs get swapped BEFORE upload
  try {
    if (typeof FormData !== 'undefined' && FormData.prototype) {
      const origAppend = FormData.prototype.append;
      const origSet = FormData.prototype.set;

      const interceptFormDataEntry = (value, fileNameArg) => {
        if (!state.tunnelFiles.size || typeof Blob === 'undefined' || !(value instanceof Blob)) {
          return { swapped: false, value, fileName: fileNameArg };
        }
        const candidateName = String(fileNameArg || value.name || '').toLowerCase();
        let reg = candidateName ? state.tunnelFiles.get(candidateName) : null;
        if (!reg && state.tunnelFiles.size === 1 && String(value.type || '').startsWith('video/')) {
          reg = Array.from(state.tunnelFiles.values())[0];
        }
        if (reg && reg.file && value.size > 0 && value.size < reg.size * 0.85) {
          emit('tmx-compression-intercepted', {
            stage: 'formdata-append',
            url: 'FormData.append',
            swapped: Boolean(state.rawTunnelArmed),
            originalBytes: reg.size,
            shrunkBytes: value.size,
            restoredBytes: state.rawTunnelArmed ? reg.size : value.size
          });
          if (state.rawTunnelArmed) {
            state.totalSwappedPayloads += 1;
            return { swapped: true, value: reg.file, fileName: reg.file.name };
          }
        }
        return { swapped: false, value, fileName: fileNameArg };
      };

      if (typeof origAppend === 'function') {
        FormData.prototype.append = function (name, value, fileName) {
          const check = interceptFormDataEntry(value, fileName);
          if (check.swapped) {
            return origAppend.call(this, name, check.value, check.fileName);
          }
          return arguments.length >= 3
            ? origAppend.call(this, name, value, fileName)
            : origAppend.call(this, name, value);
        };
      }

      if (typeof origSet === 'function') {
        FormData.prototype.set = function (name, value, fileName) {
          const check = interceptFormDataEntry(value, fileName);
          if (check.swapped) {
            return origSet.call(this, name, check.value, check.fileName);
          }
          return arguments.length >= 3
            ? origSet.call(this, name, value, fileName)
            : origSet.call(this, name, value);
        };
      }
      state.hooksActive.formData = true;
    }
  } catch {
    // Ignore FormData hook errors
  }

  // Observe hidden canvas frame re-encoding attempts when tunnel is active
  try {
    if (typeof HTMLCanvasElement !== 'undefined' && HTMLCanvasElement.prototype) {
      const origToBlob = HTMLCanvasElement.prototype.toBlob;
      if (typeof origToBlob === 'function') {
        HTMLCanvasElement.prototype.toBlob = function (cb, type, quality) {
          if (state.tunnelFiles.size > 0 && (this.width >= 720 || this.height >= 720)) {
            state.observedCanvasOps += 1;
            emit('tmx-canvas-encode-observed', {
              op: 'toBlob',
              width: this.width,
              height: this.height,
              mime: type || 'image/png'
            });
          }
          return origToBlob.call(this, cb, type, quality);
        };
        state.hooksActive.canvasObserve = true;
      }
    }
  } catch {
    // Ignore Canvas hook failure
  }

  // -------------------------------------------------------------------------
  // [HANDSHAKE & EXECUTE]: Command Event Listeners from Isolated Content Script
  // -------------------------------------------------------------------------

  function buildHookDiagnosticsSnapshot() {
    return {
      verified: state.handshakeVerified,
      trackedWorkers: state.trackedWorkers.size,
      terminatedWorkers: state.terminatedWorkerCount,
      trackedBlobs: state.trackedBlobUrls.size,
      clearedIndexedDbs: state.clearedIndexedDbs,
      tunnelFiles: state.tunnelFiles.size,
      interceptedBytes: state.totalInterceptedBytes,
      swappedPayloads: state.totalSwappedPayloads,
      observedCanvasOps: state.observedCanvasOps,
      hooksActive: { ...state.hooksActive },
      coverage: computeTunnelCoverageSummary()
    };
  }

  window.addEventListener('tmx-handshake-init', (ev) => {
    const detail = ev?.detail || {};
    state.sessionNonce = detail.nonce || state.sessionNonce;
    state.handshakeVerified = Boolean(state.sessionNonce);
    if (typeof detail.rawTunnelArmed === 'boolean') state.rawTunnelArmed = detail.rawTunnelArmed;
    if (typeof detail.blockCompressionWorkers === 'boolean') state.blockCompressionWorkers = detail.blockCompressionWorkers;
    if (typeof detail.autoUnlockInputs === 'boolean') state.autoUnlockInputs = detail.autoUnlockInputs;

    emit('tmx-handshake-ack', buildHookDiagnosticsSnapshot());
  });

  window.addEventListener('tmx-probe-hooks-status', () => {
    emit('tmx-hooks-status-report', buildHookDiagnosticsSnapshot());
  });

  window.addEventListener('tmx-execute-pipeline', async (ev) => {
    const detail = ev?.detail || {};
    const flushSummary = await flushUploadCompressionAndCaches({
      forceAllWorkers: Boolean(detail.forceAllWorkers)
    });
    const coverage = computeTunnelCoverageSummary();
    emit('tmx-pipeline-executed', {
      stages: ['FLUSH', 'INTERCEPT_AND_HOOK', 'FORGE_AND_INJECT', 'BRIDGE_AND_TUNNEL', 'HANDSHAKE_AND_EXECUTE'],
      flushSummary,
      coverage,
      hooksActive: { ...state.hooksActive },
      swappedPayloads: state.totalSwappedPayloads
    });
  });

  window.addEventListener('tmx-unlock-inputs-request', () => {
    const count = unlockPageFileInputs();
    emit('tmx-inputs-unlocked', { count });
  });

  window.addEventListener('tmx-flush-request', (ev) => {
    flushUploadCompressionAndCaches(ev?.detail || {}).catch(() => {});
  });

  window.addEventListener('tmx-register-raw-tunnel', (ev) => {
    const d = ev?.detail || {};
    if (d.clearFirst) state.tunnelFiles.clear();
    if (d.file && d.file.name) {
      const key = d.file.name.toLowerCase();
      state.tunnelFiles.set(key, {
        file: d.file,
        size: d.file.size,
        sha256Hint: d.sha256 || null,
        armedAt: Date.now(),
        sliceRanges: []
      });
      try {
        state.blobToTunnelKey.set(d.file, key);
      } catch {
        // Ignore WeakMap rejection on proxy objects
      }
      emit('tmx-tunnel-armed', {
        fileName: d.file.name,
        size: d.file.size,
        activeCount: state.tunnelFiles.size
      });
    }
  });

  // Notify isolated script immediately on load
  emit('tmx-main-world-ready', { href: location.href, pathname: location.pathname });

  // -------------------------------------------------------------------------
  // [INTERCEPT & HOOK]: SPA Routes, File Inputs, FSA Picker, Fetch & XHR
  // -------------------------------------------------------------------------

  try {
    const origPush = history.pushState;
    const origReplace = history.replaceState;
    history.pushState = function (...args) {
      const ret = origPush.apply(this, args);
      emit('tmx-route-change', { href: location.href, pathname: location.pathname });
      return ret;
    };
    history.replaceState = function (...args) {
      const ret = origReplace.apply(this, args);
      emit('tmx-route-change', { href: location.href, pathname: location.pathname });
      return ret;
    };
  } catch {
    // Ignore history hook failures
  }

  try {
    const origClick = HTMLInputElement.prototype.click;
    HTMLInputElement.prototype.click = function (...args) {
      try {
        if (this.type === 'file') {
          if (state.autoUnlockInputs) {
            this.setAttribute('accept', ACCEPT_ALL_MEDIA);
            this.removeAttribute('disabled');
          }
          emit('tmx-file-trigger-observed', {
            accept: this.accept || '',
            multiple: Boolean(this.multiple),
            id: this.id || null
          });
        }
      } catch {
        // Ignore telemetry error
      }
      return origClick.apply(this, args);
    };
  } catch {
    // Ignore prototype wrap failures
  }

  try {
    if (typeof window.showOpenFilePicker === 'function') {
      const origPicker = window.showOpenFilePicker.bind(window);
      window.showOpenFilePicker = async function (...args) {
        emit('tmx-fsa-picker-opened', { optionsCount: args.length });
        const handles = await origPicker(...args);
        try {
          if (Array.isArray(handles) && handles[0]?.getFile) {
            const file = await handles[0].getFile();
            if (file?.name) {
              state.tunnelFiles.set(file.name.toLowerCase(), {
                file,
                size: file.size,
                sha256Hint: null,
                armedAt: Date.now()
              });
            }
            emit('tmx-fsa-file-picked', {
              name: file.name,
              size: file.size,
              type: file.type,
              lastModified: file.lastModified
            });
          }
        } catch {
          // Ignore picker read error
        }
        return handles;
      };
    }
  } catch {
    // Ignore FSA wrapper failures
  }

  // window.fetch upload hook (Stage C bytes, Request headers/body, throughput, & raw tunnel protection)
  try {
    if (typeof window.fetch === 'function') {
      const origFetch = window.fetch.bind(window);
      window.fetch = async function (input, init = {}) {
        const isReqObj = typeof input === 'object' && input !== null && !(typeof URL !== 'undefined' && input instanceof URL);
        const urlStr = typeof input === 'string' ? input : input?.url || String(input || '');
        const urlInfo = redactUrlHost(urlStr);
        const method = String(init?.method || (isReqObj && input?.method) || 'GET').toUpperCase();
        const headerObj = {};
        const ingestHeaders = (h) => {
          if (!h) return;
          if (typeof Headers !== 'undefined' && h instanceof Headers) {
            h.forEach((v, k) => { headerObj[k.toLowerCase()] = String(v); });
          } else if (typeof h === 'object') {
            for (const [k, v] of Object.entries(h)) headerObj[k.toLowerCase()] = String(v);
          }
        };
        if (isReqObj && input?.headers) ingestHeaders(input.headers);
        if (init?.headers) ingestHeaders(init.headers);

        const bodyCandidate = init?.body !== undefined ? init.body : (isReqObj && input?.body ? input.body : undefined);
        const inspected = inspectAndTunnelBody(bodyCandidate, urlInfo, headerObj);
        let finalInput = input;
        let finalInit = init;
        if (inspected.swapped) {
          if (isReqObj && typeof Request !== 'undefined' && input instanceof Request) {
            finalInput = new Request(input.url, {
              method,
              headers: headerObj,
              body: inspected.body,
              credentials: input.credentials,
              mode: input.mode === 'navigate' ? 'cors' : input.mode
            });
          } else {
            finalInit = { ...init, body: inspected.body };
          }
        }
        const watch = (method === 'PUT' || method === 'POST') && (inspected.bodyBytes > 0 || isUploadRelatedEndpoint(urlInfo, headerObj));

        if (!watch) {
          return origFetch(finalInput, finalInit);
        }

        state.activeTransfers += 1;
        state.totalInterceptedBytes += inspected.bodyBytes;
        const started = Date.now();
        try {
          const res = await origFetch(finalInput, finalInit);
          const durationMs = Math.max(1, Date.now() - started);
          emit('tmx-upload-network-event', {
            transport: 'fetch',
            method,
            url: urlInfo.redacted,
            host: urlInfo.hostname,
            bodyBytes: inspected.bodyBytes,
            swappedPayload: inspected.swapped,
            coverage: computeTunnelCoverageSummary(),
            status: res.status,
            durationMs,
            byteRateBps: Math.round((inspected.bodyBytes * 1000) / durationMs)
          });
          return res;
        } catch (err) {
          emit('tmx-upload-network-event', {
            transport: 'fetch',
            method,
            url: urlInfo.redacted,
            host: urlInfo.hostname,
            bodyBytes: inspected.bodyBytes,
            swappedPayload: inspected.swapped,
            status: 0,
            error: err?.message || 'Network error',
            durationMs: Math.max(1, Date.now() - started)
          });
          throw err;
        } finally {
          state.activeTransfers = Math.max(0, state.activeTransfers - 1);
        }
      };
      state.hooksActive.fetch = true;
    }
  } catch {
    // Ignore fetch hook errors
  }

  // navigator.sendBeacon upload telemetry guard
  try {
    if (typeof navigator !== 'undefined' && typeof navigator.sendBeacon === 'function') {
      const origBeacon = navigator.sendBeacon.bind(navigator);
      navigator.sendBeacon = function (url, data) {
        const urlInfo = redactUrlHost(url);
        const inspected = inspectAndTunnelBody(data, urlInfo, {});
        if (isUploadRelatedEndpoint(urlInfo) || inspected.bodyBytes > 1024) {
          emit('tmx-upload-network-event', {
            transport: 'beacon',
            method: 'POST',
            url: urlInfo.redacted,
            host: urlInfo.hostname,
            bodyBytes: inspected.bodyBytes,
            swappedPayload: inspected.swapped,
            status: 202,
            durationMs: 1,
            byteRateBps: inspected.bodyBytes
          });
        }
        return origBeacon(url, inspected.body);
      };
      state.hooksActive.sendBeacon = true;
    }
  } catch {
    // Ignore sendBeacon hook failures
  }

  // XMLHttpRequest upload hook (Stage C bytes, progress, Content-Range, & raw tunnel protection)
  try {
    const origOpen = XMLHttpRequest.prototype.open;
    const origSetHeader = XMLHttpRequest.prototype.setRequestHeader;
    const origSend = XMLHttpRequest.prototype.send;

    XMLHttpRequest.prototype.open = function (method, url, ...rest) {
      this.__tmxMeta = {
        method: String(method || 'GET').toUpperCase(),
        urlInfo: redactUrlHost(url),
        headers: {}
      };
      return origOpen.call(this, method, url, ...rest);
    };

    XMLHttpRequest.prototype.setRequestHeader = function (name, value) {
      if (this.__tmxMeta) {
        this.__tmxMeta.headers[String(name).toLowerCase()] = String(value);
      }
      return origSetHeader.call(this, name, value);
    };

    XMLHttpRequest.prototype.send = function (body) {
      const meta = this.__tmxMeta;
      const inspected = meta
        ? inspectAndTunnelBody(body, meta.urlInfo, meta.headers)
        : { body, bodyBytes: measureBodyBytes(body), swapped: false };

      if (meta && (meta.method === 'PUT' || meta.method === 'POST') && (inspected.bodyBytes > 0 || isUploadRelatedEndpoint(meta.urlInfo, meta.headers))) {
        const started = Date.now();
        const contentRange = meta.headers['content-range'] || null;
        state.activeTransfers += 1;
        state.totalInterceptedBytes += inspected.bodyBytes;

        if (this.upload?.addEventListener) {
          this.upload.addEventListener('progress', (ev) => {
            if (ev.lengthComputable && ev.total > 0) {
              const elapsedSec = Math.max(0.05, (Date.now() - started) / 1000);
              emit('tmx-upload-network-progress', {
                host: meta.urlInfo.hostname,
                loaded: ev.loaded,
                total: ev.total,
                percent: Math.min(100, Math.round((ev.loaded / ev.total) * 100)),
                byteRateBps: Math.round(ev.loaded / elapsedSec),
                contentRange
              });
            }
          });
        }

        this.addEventListener('loadend', () => {
          state.activeTransfers = Math.max(0, state.activeTransfers - 1);
          const durationMs = Math.max(1, Date.now() - started);
            emit('tmx-upload-network-event', {
            transport: 'xhr',
            method: meta.method,
            url: meta.urlInfo.redacted,
            host: meta.urlInfo.hostname,
            bodyBytes: inspected.bodyBytes,
            swappedPayload: inspected.swapped,
            coverage: computeTunnelCoverageSummary(),
            contentRange,
            status: this.status,
            durationMs,
            byteRateBps: Math.round((inspected.bodyBytes * 1000) / durationMs)
          });
        });
      }
      return origSend.call(this, inspected.body);
    };
    state.hooksActive.xhr = true;
  } catch {
    // Ignore XHR hook errors
  }
})();
