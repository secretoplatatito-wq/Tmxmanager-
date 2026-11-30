/**
 * TMX TikTok HQ Bridge — Page Main-World Hook (injected ONLY on /tiktokstudio/upload)
 * 1) Observes SPA route transitions (pushState/replaceState)
 * 2) Observes hidden <input type="file"> clicks & supports non-destructive accept bypass
 * 3) Observes File System Access API pickers
 * 4) Passively inspects TikTok Studio fetch/XHR upload payloads & progress for Stage C verification
 */
(() => {
  if (globalThis.__TMX_MAIN_WORLD_HOOK_INSTALLED__) return;
  globalThis.__TMX_MAIN_WORLD_HOOK_INSTALLED__ = true;

  const emit = (name, detail = {}) => {
    try {
      window.dispatchEvent(new CustomEvent(name, { detail }));
    } catch {
      // Ignore restricted window dispatch failures
    }
  };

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

  function isUploadRelatedEndpoint(urlInfo, headers = null) {
    const h = (urlInfo.hostname || '').toLowerCase();
    const p = (urlInfo.pathname || '').toLowerCase();
    if (/tiktok|byteoversea|ibytedtos|musical\.ly|ttwstatic/i.test(h) && /upload|chunk|apply|commit|media|video/i.test(p)) {
      return true;
    }
    if (headers && (headers['content-range'] || headers['Content-Range'])) return true;
    return false;
  }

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

  // Notify isolated content script that main-world hook loaded cleanly (not blocked by CSP)
  emit('tmx-main-world-ready', { href: location.href, pathname: location.pathname });

  // Listen for input-unlock requests from isolated content script
  window.addEventListener('tmx-unlock-inputs-request', () => {
    try {
      const inputs = document.querySelectorAll('input[type="file"]');
      let unlocked = 0;
      inputs.forEach((inp) => {
        inp.setAttribute('accept', 'video/*,.mp4,.mov,.mkv,.webm,.avi,.flv,.ts,.m4v,.3gp,.ogv');
        inp.removeAttribute('disabled');
        unlocked += 1;
      });
      emit('tmx-inputs-unlocked', { count: unlocked });
    } catch {
      // Ignore DOM unlock issues
    }
  });

  // SPA pushState / replaceState hooks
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

  // Observe hidden <input type="file"> programmatic clicks used by React upload dropzones
  try {
    const origClick = HTMLInputElement.prototype.click;
    HTMLInputElement.prototype.click = function (...args) {
      try {
        if (this.type === 'file') {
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

  // Observe File System Access API picker when supported
  try {
    if (typeof window.showOpenFilePicker === 'function') {
      const origPicker = window.showOpenFilePicker.bind(window);
      window.showOpenFilePicker = async function (...args) {
        emit('tmx-fsa-picker-opened', { optionsCount: args.length });
        const handles = await origPicker(...args);
        try {
          if (Array.isArray(handles) && handles[0]?.getFile) {
            const file = await handles[0].getFile();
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

  // Non-blocking window.fetch observer for TikTok upload telemetry (Stage C)
  try {
    if (typeof window.fetch === 'function') {
      const origFetch = window.fetch.bind(window);
      window.fetch = async function (input, init = {}) {
        const urlStr = typeof input === 'string' ? input : input?.url || '';
        const urlInfo = redactUrlHost(urlStr);
        const method = String(init?.method || (typeof input !== 'string' && input?.method) || 'GET').toUpperCase();
        const bodyBytes = measureBodyBytes(init?.body);
        const watch = (method === 'PUT' || method === 'POST') && (bodyBytes > 0 || isUploadRelatedEndpoint(urlInfo));

        if (!watch) {
          return origFetch(input, init);
        }

        const started = Date.now();
        try {
          const res = await origFetch(input, init);
          emit('tmx-upload-network-event', {
            transport: 'fetch',
            method,
            url: urlInfo.redacted,
            host: urlInfo.hostname,
            bodyBytes,
            status: res.status,
            durationMs: Date.now() - started
          });
          return res;
        } catch (err) {
          emit('tmx-upload-network-event', {
            transport: 'fetch',
            method,
            url: urlInfo.redacted,
            host: urlInfo.hostname,
            bodyBytes,
            status: 0,
            error: err?.message || 'Network error',
            durationMs: Date.now() - started
          });
          throw err;
        }
      };
    }
  } catch {
    // Ignore fetch hook errors
  }

  // Non-blocking XMLHttpRequest upload observer for TikTok Studio chunk uploads (Stage C)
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
      const bodyBytes = measureBodyBytes(body);
      if (meta && (meta.method === 'PUT' || meta.method === 'POST') && (bodyBytes > 0 || isUploadRelatedEndpoint(meta.urlInfo, meta.headers))) {
        const started = Date.now();
        const contentRange = meta.headers['content-range'] || null;

        if (this.upload?.addEventListener) {
          this.upload.addEventListener('progress', (ev) => {
            if (ev.lengthComputable && ev.total > 0) {
              emit('tmx-upload-network-progress', {
                host: meta.urlInfo.hostname,
                loaded: ev.loaded,
                total: ev.total,
                percent: Math.min(100, Math.round((ev.loaded / ev.total) * 100)),
                contentRange
              });
            }
          });
        }

        this.addEventListener('loadend', () => {
          emit('tmx-upload-network-event', {
            transport: 'xhr',
            method: meta.method,
            url: meta.urlInfo.redacted,
            host: meta.urlInfo.hostname,
            bodyBytes,
            contentRange,
            status: this.status,
            durationMs: Date.now() - started
          });
        });
      }
      return origSend.call(this, body);
    };
  } catch {
    // Ignore XHR hook errors
  }
})();
