/**
 * TMX TikTok HQ Bridge — Content Script (Lemur/Chromium MV3 & Firefox MV3)
 * Strict route scoping: full TikTok Studio UI/HUD/theme activates ONLY on /tiktokstudio/upload.
 * Supports recursive Shadow DOM + same-origin iframe input scanning, R1 DataTransfer attachment,
 * bounded-memory File.slice() SHA-256 verification, real DOM progress observation, and collapsible HUD.
 */
(() => {
  const api = globalThis.browser ?? globalThis.chrome;
  if (!api?.runtime) return;

  const SETTINGS_KEY = 'tmx_bridge_settings';
  const UPLOAD_ROUTE_RE = /^\/tiktokstudio\/upload\/?$/i;

  let isTopWindow = true;
  try {
    isTopWindow = window.self === window.top;
  } catch {
    isTopWindow = false;
  }

  let showHudEnabled = true;
  let mainWorldHookActive = false;
  let lastHref = location.href;
  let lastVerifiedFile = null;
  let lastVerifiedHash = null;
  let lastInspectedMeta = null;
  let lastObservedProgress = null;
  let hudCollapsed = true;
  let consoleOpen = false;
  let isBridgeDispatchingChange = false;
  let keepalivePort = null;

  let hudHost = null;
  let hudShadow = null;
  let activityBuffer = [];
  let bridgeModulesPromise = null;

  function isTikTokHost() {
    const h = (location.hostname || '').toLowerCase();
    return h === 'www.tiktok.com' || h === 'tiktok.com';
  }

  function isExactUploadRoute() {
    return isTikTokHost() && UPLOAD_ROUTE_RE.test(location.pathname || '/');
  }

  function isDesktopEnvironment() {
    const ua = navigator.userAgent || '';
    const isMobileUa = /Android|Mobile|Tablet/i.test(ua);
    return !isMobileUa && window.innerWidth >= 768;
  }

  function formatBytesLocal(bytes) {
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

  function sendMessageSafe(payload) {
    return new Promise((resolve) => {
      try {
        const maybe = api.runtime.sendMessage(payload, (res) => {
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

  function openKeepalive() {
    if (keepalivePort || !api?.runtime?.connect) return;
    try {
      keepalivePort = api.runtime.connect({ name: 'tmx-keepalive' });
      keepalivePort.onDisconnect?.addListener(() => {
        keepalivePort = null;
      });
    } catch {
      keepalivePort = null;
    }
  }

  function closeKeepalive() {
    if (!keepalivePort) return;
    try {
      keepalivePort.disconnect();
    } catch {
      // Ignore disconnect errors
    }
    keepalivePort = null;
  }

  async function loadBridgeModules() {
    if (bridgeModulesPromise) return bridgeModulesPromise;
    bridgeModulesPromise = (async () => {
      try {
        const engineUrl = api.runtime.getURL('bridge-engine.js');
        const diagUrl = api.runtime.getURL('diagnostics-engine.js');
        const [engine, diag] = await Promise.all([import(engineUrl), import(diagUrl)]);
        return { engine, diag };
      } catch {
        return null;
      }
    })();
    return bridgeModulesPromise;
  }

  function injectMainWorldHook() {
    if (!isTopWindow || !isExactUploadRoute()) return;
    if (document.getElementById('tmx-main-world-hook')) return;
    const parent = document.head || document.documentElement;
    if (!parent) return;
    try {
      const s = document.createElement('script');
      s.id = 'tmx-main-world-hook';
      s.src = api.runtime.getURL('main-world-hook.js');
      s.async = false;
      s.onload = () => {
        s.remove();
      };
      s.onerror = () => {
        mainWorldHookActive = false;
        s.remove();
        pushHudLog('warning', 'Main-world script blocked by CSP; using isolated fallback listeners.');
      };
      parent.appendChild(s);
    } catch {
      mainWorldHookActive = false;
    }
  }

  function applyScopedTheme(active) {
    if (!isTopWindow || !document.documentElement) return;
    if (active) {
      document.documentElement.setAttribute('data-tmx-theme', 'active');
    } else {
      document.documentElement.removeAttribute('data-tmx-theme');
    }
  }

  /**
   * Recursively scans document, open Shadow DOM roots, and accessible same-origin iframes
   * for <input type="file"> upload elements.
   */
  function scanUploadInputs(root = document, depth = 0, out = []) {
    if (!root || depth > 6) return out;

    try {
      const inputs = root.querySelectorAll?.('input[type="file"]') || [];
      for (const input of inputs) {
        if (!out.some((item) => item.input === input)) {
          const accept = (input.accept || '').toLowerCase();
          const inUploadZone = Boolean(
            input.closest?.('[data-e2e*="upload"], [class*="upload"], [class*="Upload"], [class*="drop"]')
          );
          let score = 10;
          if (accept.includes('video') || accept.includes('.mp4') || accept.includes('.mov')) score += 50;
          if (inUploadZone) score += 20;
          if (input.isConnected) score += 10;
          out.push({ input, score, accept, depth });
        }
      }
    } catch {
      // Ignore query failures on restricted roots
    }

    try {
      const all = root.querySelectorAll?.('*') || [];
      for (const el of all) {
        if (el.shadowRoot) {
          scanUploadInputs(el.shadowRoot, depth + 1, out);
        }
        if (el.tagName === 'IFRAME') {
          try {
            if (el.contentDocument) {
              scanUploadInputs(el.contentDocument, depth + 1, out);
            }
          } catch {
            // Cross-origin iframe ignored safely
          }
        }
      }
    } catch {
      // Ignore traversal errors
    }

    out.sort((a, b) => b.score - a.score);
    return out;
  }

  function findBestUploadInput() {
    return scanUploadInputs()[0]?.input || null;
  }

  function readFtypBrand(bytes) {
    if (bytes.byteLength < 12) return null;
    if (bytes[0] === 0x1a && bytes[1] === 0x45 && bytes[2] === 0xdf && bytes[3] === 0xa3) {
      return 'EBML (WebM/MKV)';
    }
    const tag = String.fromCharCode(bytes[4], bytes[5], bytes[6], bytes[7]);
    if (tag === 'ftyp') {
      const brand = String.fromCharCode(bytes[8], bytes[9], bytes[10], bytes[11]).trim();
      return brand === 'qt' ? 'MOV (QuickTime)' : `MP4 (${brand})`;
    }
    return null;
  }

  async function computeFallbackBoundedSha256(file) {
    if (!globalThis.crypto?.subtle) return null;
    if (file.size <= 32 * 1024 * 1024) {
      const buf = await file.arrayBuffer();
      const digest = await crypto.subtle.digest('SHA-256', buf);
      return {
        sha256: Array.from(new Uint8Array(digest)).map((b) => b.toString(16).padStart(2, '0')).join(''),
        mode: 'full-file-sha256',
        byteLength: file.size,
        verifiedFullBytes: true
      };
    }
    const sliceLen = 4 * 1024 * 1024;
    const head = await file.slice(0, sliceLen).arrayBuffer();
    const tail = await file.slice(Math.max(0, file.size - sliceLen), file.size).arrayBuffer();
    const tag = new TextEncoder().encode(`TMX_SIZE:${file.size}`);
    const combined = new Uint8Array(head.byteLength + tail.byteLength + tag.byteLength);
    combined.set(new Uint8Array(head), 0);
    combined.set(new Uint8Array(tail), head.byteLength);
    combined.set(tag, head.byteLength + tail.byteLength);
    const digest = await crypto.subtle.digest('SHA-256', combined.buffer);
    return {
      sha256: Array.from(new Uint8Array(digest)).map((b) => b.toString(16).padStart(2, '0')).join(''),
      mode: 'sampled-fallback-sha256',
      byteLength: file.size,
      verifiedFullBytes: false
    };
  }

  function pushHudLog(level, msg) {
    const time = new Date().toLocaleTimeString([], { hour12: false, hour: '2-digit', minute: '2-digit', second: '2-digit' });
    activityBuffer = [{ time, level, msg }, ...activityBuffer].slice(0, 35);
    renderHudConsole();
    sendMessageSafe({
      type: 'TMX_LOG_ACTIVITY',
      level,
      component: 'content-tiktok',
      message: msg
    });
  }

  function renderHudConsole() {
    if (!hudShadow) return;
    const list = hudShadow.getElementById('hudConsoleList');
    if (!list) return;
    list.innerHTML = '';
    if (!activityBuffer.length) {
      const li = document.createElement('li');
      li.textContent = 'No events logged yet.';
      list.appendChild(li);
      return;
    }
    for (const item of activityBuffer) {
      const li = document.createElement('li');
      li.className = `log-${item.level}`;
      li.textContent = `[${item.time}] ${item.msg}`;
      list.appendChild(li);
    }
  }

  async function loadHudPreference() {
    try {
      if (!api?.storage?.local) return true;
      const stored = await new Promise((resolve) => {
        const maybe = api.storage.local.get(SETTINGS_KEY, (r) => resolve(r || {}));
        if (maybe && typeof maybe.then === 'function') maybe.then((r) => resolve(r || {})).catch(() => resolve({}));
      });
      showHudEnabled = stored?.[SETTINGS_KEY]?.showPageGuardHud !== false;
    } catch {
      showHudEnabled = true;
    }
    return showHudEnabled;
  }

  function teardownHudAndTheme() {
    applyScopedTheme(false);
    if (hudHost) {
      hudHost.remove();
      hudHost = null;
      hudShadow = null;
    }
  }

  async function ensureHud() {
    if (!isTopWindow || !isExactUploadRoute()) {
      teardownHudAndTheme();
      return null;
    }
    await loadHudPreference();
    applyScopedTheme(true);

    if (!showHudEnabled) {
      if (hudHost) {
        hudHost.remove();
        hudHost = null;
        hudShadow = null;
      }
      return null;
    }

    if (!hudHost && document.body) {
      hudHost = document.createElement('div');
      hudHost.id = 'tmx-tiktok-hq-hud';
      hudShadow = hudHost.attachShadow({ mode: 'open' });
      hudShadow.innerHTML = `
        <style>
          :host {
            position: fixed;
            bottom: 14px;
            right: 12px;
            z-index: 2147483645;
            font-family: system-ui, -apple-system, "Segoe UI", sans-serif;
            max-width: min(332px, calc(100vw - 24px));
          }
          * { box-sizing: border-box; }
          .hud-shell {
            background: rgba(11, 5, 24, 0.88);
            backdrop-filter: blur(18px) saturate(145%);
            -webkit-backdrop-filter: blur(18px) saturate(145%);
            border: 1px solid rgba(192, 132, 252, 0.44);
            border-radius: 16px;
            padding: 10px 12px;
            color: #f5f3ff;
            font-size: 11.5px;
            box-shadow: 0 12px 32px rgba(0, 0, 0, 0.62), inset 0 1px 0 rgba(255, 255, 255, 0.14);
          }
          .hud-top {
            display: flex;
            align-items: center;
            justify-content: space-between;
            gap: 8px;
          }
          .hud-brand {
            display: flex;
            align-items: center;
            gap: 6px;
            font-weight: 700;
            color: #e9d5ff;
            font-size: 12px;
          }
          .hud-dot {
            width: 8px;
            height: 8px;
            border-radius: 999px;
            background: #a855f7;
            box-shadow: 0 0 8px #c084fc;
          }
          .hud-actions-mini {
            display: flex;
            align-items: center;
            gap: 5px;
          }
          .hud-badge {
            font-size: 9.5px;
            font-weight: 700;
            padding: 2px 7px;
            border-radius: 999px;
            background: rgba(52, 211, 153, 0.16);
            color: #6ee7b7;
            border: 1px solid rgba(52, 211, 153, 0.42);
            white-space: nowrap;
          }
          .hud-badge.warn {
            background: rgba(251, 191, 36, 0.16);
            color: #fde68a;
            border-color: rgba(251, 191, 36, 0.42);
          }
          .hud-badge.error {
            background: rgba(251, 113, 133, 0.18);
            color: #fecdd3;
            border-color: rgba(251, 113, 133, 0.45);
          }
          .hud-icon-btn {
            background: rgba(255, 255, 255, 0.08);
            color: #e9d5ff;
            border: 1px solid rgba(192, 132, 252, 0.28);
            border-radius: 8px;
            min-width: 28px;
            min-height: 28px;
            padding: 2px 7px;
            font-size: 11px;
            font-weight: 700;
            cursor: pointer;
          }
          .hud-body-wrap {
            margin-top: 8px;
            display: flex;
            flex-direction: column;
            gap: 7px;
          }
          .hud-body-wrap.hidden { display: none; }
          .hud-meta {
            color: #d8b4fe;
            font-size: 11px;
            line-height: 1.4;
            word-break: break-word;
          }
          .hud-submeta {
            color: #a78bfa;
            font-size: 10px;
            line-height: 1.35;
          }
          .hud-btn-row {
            display: grid;
            grid-template-columns: repeat(3, 1fr);
            gap: 6px;
          }
          .hud-btn {
            min-height: 36px;
            border-radius: 10px;
            border: 1px solid rgba(192, 132, 252, 0.32);
            background: rgba(255, 255, 255, 0.07);
            color: #f5f3ff;
            font-size: 10.5px;
            font-weight: 700;
            cursor: pointer;
            padding: 4px 6px;
          }
          .hud-btn.primary {
            background: linear-gradient(135deg, #a855f7, #6d28d9);
            border-color: rgba(233, 213, 255, 0.45);
          }
          .hud-console {
            display: none;
            background: rgba(0, 0, 0, 0.42);
            border: 1px solid rgba(192, 132, 252, 0.24);
            border-radius: 10px;
            padding: 6px 8px;
            max-height: 120px;
            overflow-y: auto;
          }
          .hud-console.open { display: block; }
          .hud-console ul {
            margin: 0;
            padding: 0;
            list-style: none;
            display: flex;
            flex-direction: column;
            gap: 4px;
            font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
            font-size: 9.5px;
          }
          .log-ok { color: #6ee7b7; }
          .log-warning { color: #fde68a; }
          .log-error { color: #fecdd3; }
          .log-info { color: #ddd6fe; }
        </style>
        <div class="hud-shell">
          <div class="hud-top">
            <div class="hud-brand">
              <span class="hud-dot"></span>
              <span>TMX HQ Bridge</span>
            </div>
            <div class="hud-actions-mini">
              <span class="hud-badge" id="hudBadge">ACTIVE</span>
              <button type="button" class="hud-icon-btn" id="hudToggleBtn" title="Expand or minimize">${hudCollapsed ? '+' : '−'}</button>
            </div>
          </div>
          <div class="hud-body-wrap ${hudCollapsed ? 'hidden' : ''}" id="hudBodyWrap">
            <div class="hud-meta" id="hudBody">Scanning TikTok Studio uploader...</div>
            <div class="hud-submeta" id="hudSubMeta">Original bytes preserved locally • Mode 1</div>
            <input type="file" id="tmxShadowFileInput" accept="video/*,.mp4,.mov,.mkv,.webm" hidden />
            <div class="hud-btn-row">
              <button type="button" class="hud-btn primary" id="hudAttachBtn">Attach Video</button>
              <button type="button" class="hud-btn" id="hudRescanBtn">Re-Scan</button>
              <button type="button" class="hud-btn" id="hudConsoleBtn">Console</button>
            </div>
            <div class="hud-console ${consoleOpen ? 'open' : ''}" id="hudConsoleWrap">
              <ul id="hudConsoleList"></ul>
            </div>
          </div>
        </div>
      `;

      const toggleBtn = hudShadow.getElementById('hudToggleBtn');
      const bodyWrap = hudShadow.getElementById('hudBodyWrap');
      const attachBtn = hudShadow.getElementById('hudAttachBtn');
      const shadowFileInput = hudShadow.getElementById('tmxShadowFileInput');
      const rescanBtn = hudShadow.getElementById('hudRescanBtn');
      const consoleBtn = hudShadow.getElementById('hudConsoleBtn');
      const consoleWrap = hudShadow.getElementById('hudConsoleWrap');

      toggleBtn?.addEventListener('click', () => {
        hudCollapsed = !hudCollapsed;
        bodyWrap?.classList.toggle('hidden', hudCollapsed);
        if (toggleBtn) toggleBtn.textContent = hudCollapsed ? '+' : '−';
      });

      consoleBtn?.addEventListener('click', () => {
        consoleOpen = !consoleOpen;
        consoleWrap?.classList.toggle('open', consoleOpen);
        renderHudConsole();
      });

      rescanBtn?.addEventListener('click', () => {
        reportPageStatus(true);
      });

      attachBtn?.addEventListener('click', () => {
        shadowFileInput?.click();
      });

      shadowFileInput?.addEventListener('change', async (e) => {
        const file = e.target?.files?.[0];
        if (!file) return;
        await handleAttachOriginalFileToTikTok(file);
        e.target.value = '';
      });

      document.body.appendChild(hudHost);
      renderHudConsole();
    }
    return hudShadow;
  }

  async function updateHud(badgeText, bodyText, statusKind = 'ok', subMetaText = null) {
    const shadow = await ensureHud();
    if (!shadow) return;
    const badge = shadow.getElementById('hudBadge');
    const body = shadow.getElementById('hudBody');
    const subMeta = shadow.getElementById('hudSubMeta');
    if (badge) {
      badge.textContent = badgeText;
      badge.className = statusKind === 'ok' ? 'hud-badge' : `hud-badge ${statusKind}`;
    }
    if (body) body.textContent = bodyText;
    if (subMeta && subMetaText) subMeta.textContent = subMetaText;
  }

  /**
   * R1 Native Attachment: assigns the unmodified File onto TikTok Studio's <input type="file">
   * using DataTransfer without copying multi-GB bytes in memory.
   */
  async function attachFileToUploadInput(input, file) {
    if (!input) {
      await sendMessageSafe({
        type: 'TMX_RECORD_ERROR',
        error: {
          component: 'content-tiktok',
          code: 'UPLOAD_INPUT_NOT_FOUND',
          operation: 'attachFileToUploadInput',
          detail: 'Could not locate <input type="file"> on TikTok Studio upload page.'
        }
      });
      pushHudLog('error', 'UPLOAD_INPUT_NOT_FOUND: No <input type="file"> mounted on TikTok Studio.');
      await updateHud('NO INPUT', 'TikTok upload <input> not found. Tap Re-Scan or select directly in page.', 'warn');
      return false;
    }

    try {
      const dt = new DataTransfer();
      dt.items.add(file);
      isBridgeDispatchingChange = true;
      input.files = dt.files;
      input.dispatchEvent(new Event('input', { bubbles: true, composed: true }));
      input.dispatchEvent(new Event('change', { bubbles: true, composed: true }));
      setTimeout(() => {
        isBridgeDispatchingChange = false;
      }, 250);
      pushHudLog('ok', `Attached ${file.name} (${formatBytesLocal(file.size)}) to TikTok <input> via DataTransfer.`);
      return true;
    } catch (err) {
      isBridgeDispatchingChange = false;
      pushHudLog('error', `DataTransfer assignment failed: ${err?.message || err}`);
      await updateHud('ATTACH FAIL', 'Browser rejected DataTransfer assignment; use TikTok page picker.', 'error');
      return false;
    }
  }

  async function handleAttachOriginalFileToTikTok(file) {
    hudCollapsed = false;
    await inspectPageSelectedFile(file, 'tmx-hud-selected');
    const targetInput = findBestUploadInput();
    await attachFileToUploadInput(targetInput, file);
  }

  async function inspectPageSelectedFile(file, sourceTag) {
    if (!file) return;
    openKeepalive();
    try {
      const mods = await loadBridgeModules();
      const headLen = Math.min(file.size, 4 * 1024 * 1024);
      const headBuf = await file.slice(0, headLen).arrayBuffer();
      const headBytes = new Uint8Array(headBuf);
      const containerHint = readFtypBrand(headBytes) || file.type || 'Unknown';

      let fullMeta = null;
      let integrity = null;

      if (mods?.engine) {
        fullMeta = mods.engine.inspectBinaryMediaHeader(headBuf, file.name, file.type, file.size);
        if (fullMeta.width == null && file.size > 4 * 1024 * 1024) {
          const tailStart = Math.max(0, file.size - 4 * 1024 * 1024);
          const tailBuf = await file.slice(tailStart, file.size).arrayBuffer();
          const tailMeta = mods.engine.inspectBinaryMediaHeader(tailBuf, file.name, file.type, file.size);
          fullMeta = {
            ...fullMeta,
            width: fullMeta.width ?? tailMeta.width,
            height: fullMeta.height ?? tailMeta.height,
            fps: fullMeta.fps ?? tailMeta.fps,
            videoCodec: fullMeta.videoCodec ?? tailMeta.videoCodec,
            videoProfile: fullMeta.videoProfile ?? tailMeta.videoProfile,
            bitDepth: fullMeta.bitDepth ?? tailMeta.bitDepth,
            pixelFormat: fullMeta.pixelFormat ?? tailMeta.pixelFormat,
            colorPrimaries: fullMeta.colorPrimaries ?? tailMeta.colorPrimaries,
            transferCharacteristics: fullMeta.transferCharacteristics ?? tailMeta.transferCharacteristics,
            matrixCoefficients: fullMeta.matrixCoefficients ?? tailMeta.matrixCoefficients,
            colorSpace: fullMeta.colorSpace ?? tailMeta.colorSpace,
            hdrMetadata: fullMeta.hdrMetadata ?? tailMeta.hdrMetadata,
            hdr10Detected: fullMeta.hdr10Detected || tailMeta.hdr10Detected,
            dolbyVisionDetected: fullMeta.dolbyVisionDetected || tailMeta.dolbyVisionDetected,
            rotationDegrees: fullMeta.rotationDegrees ?? tailMeta.rotationDegrees,
            durationSeconds: fullMeta.durationSeconds ?? tailMeta.durationSeconds,
            audioCodec: fullMeta.audioCodec ?? tailMeta.audioCodec,
            audioPresent: fullMeta.audioPresent || tailMeta.audioPresent
          };
        }

        await updateHud('HASHING', `Verifying SHA-256 of ${file.name} (${formatBytesLocal(file.size)})...`, 'ok');
        integrity = await mods.engine.computeFileIntegrity(file, {
          onProgress: ({ percent }) => {
            if (hudShadow && percent % 20 === 0) {
              const sub = hudShadow.getElementById('hudSubMeta');
              if (sub) sub.textContent = `Streaming File.slice() SHA-256: ${percent}%`;
            }
          }
        });
      } else {
        integrity = await computeFallbackBoundedSha256(file);
      }

      const sha256 = integrity?.sha256 || null;
      const unchangedFromPrevious =
        lastVerifiedFile &&
        lastVerifiedFile.name === file.name &&
        lastVerifiedFile.size === file.size &&
        lastVerifiedHash === sha256;

      lastVerifiedFile = file;
      lastVerifiedHash = sha256;
      lastInspectedMeta = fullMeta;

      const shortHash = sha256 ? `${sha256.slice(0, 12)}...` : 'unavailable';
      const codecBit = fullMeta?.videoCodec
        ? `${fullMeta.videoCodec}${fullMeta.width ? ` ${fullMeta.width}x${fullMeta.height}` : ''}`
        : containerHint;

      await updateHud(
        unchangedFromPrevious ? 'BYTES MATCH' : 'BYTE LOCKED',
        `${file.name} (${formatBytesLocal(file.size)}) • ${codecBit}`,
        'ok',
        `SHA-256 (${integrity?.mode || 'verified'}): ${shortHash}`
      );

      pushHudLog('ok', `Verified ${file.name} • ${codecBit} • SHA-256 ${shortHash}`);

      await sendMessageSafe({
        type: 'TMX_FILE_INPUT_CHANGED',
        status: sourceTag,
        fileInfo: {
          name: file.name,
          size: file.size,
          type: file.type,
          lastModified: file.lastModified,
          containerHint
        },
        metadata: fullMeta,
        integrity,
        verification: {
          sourceTag,
          unchangedFromPrevious: Boolean(unchangedFromPrevious),
          verifiedAt: Date.now()
        }
      });
    } finally {
      closeKeepalive();
    }
  }

  function observeTikTokUploadDomState() {
    if (!isTopWindow || !isExactUploadRoute()) return;

    const progressEl =
      document.querySelector('[role="progressbar"][aria-valuenow]') ||
      document.querySelector('progress[value]');

    let observedPercent = null;
    if (progressEl) {
      const raw = progressEl.getAttribute('aria-valuenow') ?? progressEl.getAttribute('value');
      const max = Number(progressEl.getAttribute('aria-valuemax') || progressEl.getAttribute('max') || 100);
      const val = Number(raw);
      if (Number.isFinite(val) && max > 0) {
        observedPercent = Math.min(100, Math.max(0, Math.round((val / max) * 100)));
      }
    }

    const alertEl = document.querySelector('[role="alert"], [class*="upload-error"], [data-e2e*="error"]');
    const alertText = alertEl?.textContent?.trim();

    if (alertText && /fail|error|limit|unsupported|exceed/i.test(alertText)) {
      if (lastObservedProgress !== `err:${alertText.slice(0, 40)}`) {
        lastObservedProgress = `err:${alertText.slice(0, 40)}`;
        pushHudLog('error', `TikTok page warning: ${alertText.slice(0, 120)}`);
        updateHud('PAGE ALERT', alertText.slice(0, 120), 'error');
        sendMessageSafe({
          type: 'TMX_UPLOAD_STATE_OBSERVED',
          uploadStatus: 'error',
          progress: observedPercent,
          logMessage: alertText.slice(0, 120)
        });
      }
      return;
    }

    if (observedPercent !== null && observedPercent !== lastObservedProgress) {
      lastObservedProgress = observedPercent;
      const state = observedPercent >= 100 ? 'ready_to_post' : 'uploading';
      updateHud(
        observedPercent >= 100 ? 'UPLOADED' : `UP ${observedPercent}%`,
        `TikTok Studio upload progress observed: ${observedPercent}%`,
        'ok'
      );
      sendMessageSafe({
        type: 'TMX_UPLOAD_STATE_OBSERVED',
        uploadStatus: state,
        progress: observedPercent,
        logMessage: observedPercent >= 100 || observedPercent % 25 === 0
          ? `Observed TikTok DOM progress: ${observedPercent}%`
          : null
      });
    }
  }

  async function reportPageStatus(manualRescan = false) {
    const exactRoute = isExactUploadRoute();
    if (!exactRoute) {
      teardownHudAndTheme();
      if (isTopWindow) {
        await sendMessageSafe({
          type: 'TMX_ROUTE_LEFT',
          url: location.origin + location.pathname
        });
      }
      return;
    }

    injectMainWorldHook();
    const candidates = scanUploadInputs();
    const input = candidates[0]?.input || null;
    const desktopMode = isDesktopEnvironment();

    if (isTopWindow) {
      await ensureHud();
      if (!desktopMode) {
        await updateHud(
          'MOBILE UA',
          'Enable Browser "Desktop site" on TikTok Studio if mobile redirects block full controls.',
          'warn'
        );
      } else if (!lastVerifiedFile) {
        await updateHud(
          input ? 'BRIDGE READY' : 'SCANNING',
          input
            ? `Found ${candidates.length} file input(s) on /tiktokstudio/upload. Attach or select an original video.`
            : 'TikTok Studio active. Waiting for upload <input type="file"> to mount...',
          input ? 'ok' : 'warn'
        );
      }
      if (manualRescan) {
        pushHudLog(input ? 'ok' : 'warning', `Re-scan complete: ${candidates.length} upload input(s) found.`);
      }
    }

    await sendMessageSafe({
      type: 'TMX_TIKTOK_PAGE_DETECTED',
      isTikTokPage: true,
      isUploadRoute: true,
      isDesktopMode: desktopMode,
      url: location.origin + location.pathname,
      hasFileInput: Boolean(input),
      mainWorldHookActive,
      pageDiagnostics: {
        inputCandidatesCount: candidates.length,
        hasShadowInputs: candidates.some((c) => c.depth > 0),
        isTopWindow
      }
    });
  }

  function onPossibleRouteChange() {
    if (location.href === lastHref) return;
    lastHref = location.href;
    lastObservedProgress = null;
    reportPageStatus(false);
  }

  window.addEventListener('tmx-main-world-ready', () => {
    mainWorldHookActive = true;
  });
  window.addEventListener('tmx-route-change', onPossibleRouteChange);
  window.addEventListener('popstate', onPossibleRouteChange);
  window.addEventListener('hashchange', onPossibleRouteChange);
  window.addEventListener('tmx-file-trigger-observed', (e) => {
    if (isExactUploadRoute()) {
      pushHudLog('info', `TikTok triggered hidden file picker (accept="${e?.detail?.accept || '*'}").`);
    }
  });
  window.addEventListener('tmx-fsa-file-picked', (e) => {
    if (isExactUploadRoute() && e?.detail?.name) {
      pushHudLog('info', `File System Access picker chose ${e.detail.name} (${formatBytesLocal(e.detail.size || 0)}).`);
    }
  });

  let domScanTimer = null;
  const observer = new MutationObserver(() => {
    onPossibleRouteChange();
    if (!isExactUploadRoute()) return;
    if (domScanTimer) return;
    domScanTimer = setTimeout(() => {
      domScanTimer = null;
      observeTikTokUploadDomState();
      if (!lastVerifiedFile && isTopWindow && !findBestUploadInput()) {
        // Keep watching until React mounts the uploader input
      }
    }, 350);
  });

  const rootTarget = document.documentElement || document;
  if (rootTarget) {
    observer.observe(rootTarget, { childList: true, subtree: true });
  }

  // Fallback SPA route polling for CSP-strict pages where main-world history wrap is blocked
  setInterval(onPossibleRouteChange, 900);

  document.addEventListener(
    'change',
    (event) => {
      if (isBridgeDispatchingChange || !isExactUploadRoute()) return;
      const target = event.target;
      if (!(target instanceof HTMLInputElement) || target.type !== 'file') return;
      if (hudHost && hudHost.contains(target)) return;
      const file = target.files?.[0];
      if (file) inspectPageSelectedFile(file, 'page-input-selected');
    },
    true
  );

  document.addEventListener(
    'drop',
    (event) => {
      if (!isExactUploadRoute()) return;
      const file = event.dataTransfer?.files?.[0];
      if (file && (file.type.startsWith('video/') || /\.(mp4|mov|mkv|webm)$/i.test(file.name))) {
        inspectPageSelectedFile(file, 'page-drop-selected');
      }
    },
    true
  );

  api.runtime.onMessage.addListener((message, _sender, sendResponse) => {
    if (!message || typeof message.type !== 'string') return false;

    if (message.type === 'TMX_SETTINGS_UPDATED') {
      showHudEnabled = message.settings?.showPageGuardHud !== false;
      ensureHud().catch(() => {});
      sendResponse({ ok: true });
      return false;
    }

    if (message.type === 'TMX_PING_PAGE' || message.type === 'TMX_RESCAN_UPLOADER') {
      const exactRoute = isExactUploadRoute();
      const candidates = exactRoute ? scanUploadInputs() : [];
      const input = candidates[0]?.input || null;
      const attachedFile = input?.files?.[0] || lastVerifiedFile || null;
      if (message.type === 'TMX_RESCAN_UPLOADER') {
        reportPageStatus(true);
      }
      sendResponse({
        ok: true,
        url: location.origin + location.pathname,
        isUploadRoute: exactRoute,
        hasFileInput: Boolean(input),
        inputCount: candidates.length,
        isDesktopMode: isDesktopEnvironment(),
        mainWorldHookActive,
        attachedFileName: attachedFile?.name || null,
        attachedFileSize: attachedFile?.size || null,
        lastVerifiedHash,
        lastInspectedMeta
      });
      return false;
    }

    if (message.type === 'TMX_INSPECT_PUBLISHED_VIDEO') {
      const videos = Array.from(document.querySelectorAll('video'));
      const active = videos.find((v) => v.videoWidth > 0 && v.videoHeight > 0) || videos[0];
      if (!active) {
        sendResponse({ found: false });
        return false;
      }
      const q = typeof active.getVideoPlaybackQuality === 'function' ? active.getVideoPlaybackQuality() : null;
      const hdrDisplaySupported =
        typeof window.matchMedia === 'function' && window.matchMedia('(dynamic-range: high)').matches;
      sendResponse({
        found: true,
        width: active.videoWidth || null,
        height: active.videoHeight || null,
        durationSeconds: Number.isFinite(active.duration) ? Number(active.duration.toFixed(2)) : null,
        totalVideoFrames: q?.totalVideoFrames ?? null,
        droppedVideoFrames: q?.droppedVideoFrames ?? null,
        hdrDisplaySupported,
        sourceHost: (() => {
          try {
            return active.currentSrc ? new URL(active.currentSrc).hostname : null;
          } catch {
            return null;
          }
        })()
      });
      return false;
    }

    return false;
  });

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', () => reportPageStatus(false), { once: true });
  }
  reportPageStatus(false);
})();
