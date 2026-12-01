/**
 * TMX TikTok HQ Bridge — Upgraded Content Script (Lemur/Chromium MV3 & Firefox MV3)
 * Strict route scoping: full TikTok Studio TMX shell, topbar, network telemetry,
 * input-accept bypass, WebCodecs 4K/8K + 120/240/480 FPS pipeline, and HUD activate
 * ONLY on /tiktokstudio/upload and tear down cleanly when navigating away.
 */
(() => {
  const api = globalThis.browser ?? globalThis.chrome;
  if (!api?.runtime) return;

  const SETTINGS_KEY = 'tmx_bridge_settings';
  const ANDROID_URL_KEY = 'tmx_android_bridge_url';
  const UPLOAD_ROUTE_RE = /^\/tiktokstudio\/upload\/?$/i;
  const CONTENT_ROUTE_RE = /^\/tiktokstudio\/content(\/.*)?$/i;

  let isTopWindow = true;
  try {
    isTopWindow = window.self === window.top;
  } catch {
    isTopWindow = false;
  }

  let showHudEnabled = true;
  let mobileLiteMode = false;
  let autoBypassAccept = true;
  let tmxStudioShellEnabled = true;
  let themeAccent = 'obsidian-violet';
  let mainWorldHookActive = false;
  let lastHref = location.href;
  let lastVerifiedFile = null;
  let lastVerifiedHash = null;
  let lastInspectedMeta = null;
  let lastObservedProgress = null;
  let postGateManualUnlock = false;
  let hudCollapsed = true;
  let activeHudTab = 'bridge';
  let isBridgeDispatchingChange = false;
  let keepalivePort = null;

  let topbarHost = null;
  let topbarShadow = null;
  let hudHost = null;
  let hudShadow = null;
  let contentHudHost = null;
  let contentHudShadow = null;
  let contentHudCollapsed = false;
  let lastContentScanResults = [];
  let activityBuffer = [];
  let networkBuffer = [];
  let transferredBytesAccum = 0;
  let bridgeModulesPromise = null;
  const sessionNonce = `tmx_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 10)}`;
  let handshakeVerified = false;
  let lastHookSnapshot = null;

  function isTikTokHost() {
    const h = (location.hostname || '').toLowerCase();
    return h === 'www.tiktok.com' || h === 'tiktok.com';
  }

  function isExactUploadRoute() {
    return isTikTokHost() && UPLOAD_ROUTE_RE.test(location.pathname || '/');
  }

  function isContentInspectorRoute() {
    return isTikTokHost() && CONTENT_ROUTE_RE.test(location.pathname || '/');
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
        const [engine, diag, webcodecs, pyBridge, muxer, ffmpeg, androidBridge] = await Promise.all([
          import(api.runtime.getURL('bridge-engine.js')),
          import(api.runtime.getURL('diagnostics-engine.js')),
          import(api.runtime.getURL('webcodecs-engine.js')).catch(() => null),
          import(api.runtime.getURL('python-bridge.js')).catch(() => null),
          import(api.runtime.getURL('mp4-muxer.js')).catch(() => null),
          import(api.runtime.getURL('ffmpeg-bridge.js')).catch(() => null),
          import(api.runtime.getURL('android-bridge-client.js')).catch(() => null)
        ]);
        return { engine, diag, webcodecs, pyBridge, muxer, ffmpeg, androidBridge };
      } catch {
        return null;
      }
    })();
    return bridgeModulesPromise;
  }

  async function getSavedAndroidBridgeUrl() {
    try {
      if (!api?.storage?.local) return '';
      const res = await new Promise((resolve) => {
        const maybe = api.storage.local.get(ANDROID_URL_KEY, (r) => resolve(r || {}));
        if (maybe && typeof maybe.then === 'function') maybe.then((r) => resolve(r || {})).catch(() => resolve({}));
      });
      return res?.[ANDROID_URL_KEY] || '';
    } catch {
      return '';
    }
  }

  async function forwardFeedbackToAndroid(payload) {
    try {
      const bridgeUrl = await getSavedAndroidBridgeUrl();
      if (!bridgeUrl) return { ok: false, skipped: true };
      const mods = await loadBridgeModules();
      if (!mods?.androidBridge?.postFeedbackToAndroidBridge) return { ok: false, skipped: true };
      return await mods.androidBridge.postFeedbackToAndroidBridge({
        rawUrl: bridgeUrl,
        feedback: payload
      });
    } catch {
      return { ok: false };
    }
  }

  function performMainWorldHandshake() {
    try {
      window.dispatchEvent(new CustomEvent('tmx-handshake-init', {
        detail: {
          nonce: sessionNonce,
          rawTunnelArmed: true,
          blockCompressionWorkers: true,
          autoUnlockInputs: autoBypassAccept
        }
      }));
    } catch {
      // Ignore dispatch issues
    }
  }

  function triggerFlushPipeline(forceAllWorkers = false) {
    try {
      window.dispatchEvent(new CustomEvent('tmx-flush-request', {
        detail: { nonce: sessionNonce, forceAllWorkers }
      }));
    } catch {
      // Ignore dispatch issues
    }
  }

  function registerFileInRawTunnel(file, sha256 = null) {
    if (!file) return;
    try {
      window.dispatchEvent(new CustomEvent('tmx-register-raw-tunnel', {
        detail: { nonce: sessionNonce, file, sha256, clearFirst: false }
      }));
    } catch {
      // Ignore tunnel registration errors
    }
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
      document.documentElement.setAttribute('data-tmx-accent', themeAccent || 'obsidian-violet');
      if (mobileLiteMode) {
        document.documentElement.setAttribute('data-tmx-lite', 'true');
      } else {
        document.documentElement.removeAttribute('data-tmx-lite');
      }
    } else {
      document.documentElement.removeAttribute('data-tmx-theme');
      document.documentElement.removeAttribute('data-tmx-accent');
      document.documentElement.removeAttribute('data-tmx-lite');
      document.body?.classList?.remove('tmx-topbar-mounted');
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
        if (hudHost && hudHost.contains?.(input)) continue;
        if (topbarHost && topbarHost.contains?.(input)) continue;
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
        if (el.shadowRoot && el !== hudHost && el !== topbarHost) {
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

  function unlockFileInputs(notify = false) {
    const candidates = scanUploadInputs();
    let count = 0;
    for (const c of candidates) {
      try {
        c.input.setAttribute?.('accept', 'video/*,.mp4,.mov,.mkv,.webm,.avi,.flv,.ts,.m4v,.3gp,.ogv');
        c.input.removeAttribute?.('disabled');
        count += 1;
      } catch {
        // Ignore locked attribute
      }
    }
    try {
      window.dispatchEvent(new CustomEvent('tmx-unlock-inputs-request'));
    } catch {
      // Ignore main-world request error
    }
    if (notify) {
      pushHudLog(count > 0 ? 'ok' : 'warning', `Unlocked ${count} TikTok file input(s) to accept MKV/WEBM/AVI/FLV/TS.`);
    }
    return count;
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
    activityBuffer = [{ time, level, msg }, ...activityBuffer].slice(0, 40);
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
    const list = hudShadow.getElementById?.('hudConsoleList');
    if (list) {
      list.innerHTML = '';
      if (!activityBuffer.length) {
        const li = document.createElement('li');
        li.textContent = 'No events logged yet.';
        list.appendChild(li);
      } else {
        for (const item of activityBuffer) {
          const li = document.createElement('li');
          li.className = `log-${item.level}`;
          li.textContent = `[${item.time}] ${item.msg}`;
          list.appendChild(li);
        }
      }
    }

    const netList = hudShadow.getElementById?.('hudNetList');
    if (netList) {
      netList.innerHTML = '';
      if (!networkBuffer.length) {
        const li = document.createElement('li');
        li.textContent = 'No upload XHR/fetch chunks observed yet.';
        netList.appendChild(li);
      } else {
        for (const ev of networkBuffer) {
          const li = document.createElement('li');
          li.className = ev.status >= 200 && ev.status < 400 ? 'log-ok' : 'log-warning';
          const covStr = ev.coverage?.overallPct != null ? ` • Wire ${ev.coverage.overallPct}%` : '';
          li.textContent = `[${ev.transport?.toUpperCase()}] ${ev.method} ${ev.host || 'tiktok'} • ${formatBytesLocal(ev.bodyBytes || 0)} • HTTP ${ev.status || '?'}${covStr}`;
          netList.appendChild(li);
        }
      }
    }

    const hookLine = hudShadow.getElementById?.('hudPipelineTelemetry');
    if (hookLine && lastHookSnapshot) {
      const hooks = Object.values(lastHookSnapshot.hooksActive || {}).filter(Boolean).length;
      const total = Object.keys(lastHookSnapshot.hooksActive || {}).length || 9;
      const covPct = lastHookSnapshot.coverage?.overallPct ?? 0;
      hookLine.textContent = `5-Stage Hooks ${hooks}/${total} • Swaps ${lastHookSnapshot.swappedPayloads || 0} • Blocked Workers ${lastHookSnapshot.terminatedWorkers || 0} • Wire ${covPct}%`;
    }
  }

  async function loadHudPreference() {
    try {
      if (!api?.storage?.local) return true;
      const stored = await new Promise((resolve) => {
        const maybe = api.storage.local.get(SETTINGS_KEY, (r) => resolve(r || {}));
        if (maybe && typeof maybe.then === 'function') maybe.then((r) => resolve(r || {})).catch(() => resolve({}));
      });
      const st = stored?.[SETTINGS_KEY] || {};
      showHudEnabled = st.showPageGuardHud !== false;
      mobileLiteMode = Boolean(st.mobileLiteMode);
      autoBypassAccept = st.autoBypassAccept !== false;
      tmxStudioShellEnabled = st.tmxStudioShellEnabled !== false;
      themeAccent = st.themeAccent || 'obsidian-violet';
    } catch {
      showHudEnabled = true;
      mobileLiteMode = false;
      autoBypassAccept = true;
      tmxStudioShellEnabled = true;
      themeAccent = 'obsidian-violet';
    }
    return showHudEnabled;
  }

  function releaseAllPostGates() {
    try {
      const gated = document.querySelectorAll?.('[data-tmx-post-gated="true"]') || [];
      for (const btn of gated) {
        if (btn.getAttribute?.('data-tmx-gate-locked') === 'true') {
          btn.disabled = false;
        }
        btn.removeAttribute?.('data-tmx-post-gated');
        btn.removeAttribute?.('data-tmx-gate-locked');
      }
    } catch {
      // Ignore release errors
    }
  }

  function isUploadReadyForPost() {
    if (postGateManualUnlock) return true;
    if (!lastVerifiedFile) return false;
    return transferredBytesAccum > 0 || (Number.isFinite(lastObservedProgress) && lastObservedProgress >= 100);
  }

  function enforcePostButtonGate() {
    if (!isTopWindow || !isExactUploadRoute()) return;
    try {
      const ready = isUploadReadyForPost();
      const buttons = document.querySelectorAll?.('button') || [];
      for (const btn of buttons) {
        if (hudHost?.contains?.(btn) || topbarHost?.contains?.(btn)) continue;
        const e2e = (btn.getAttribute?.('data-e2e') || '').toLowerCase();
        const label = (btn.textContent || '').trim();
        const isPostBtn = /post|publish/.test(e2e) || /^(post|publish)$/i.test(label);
        if (!isPostBtn) continue;

        if (!ready) {
          if (!btn.disabled) {
            btn.disabled = true;
            btn.setAttribute?.('data-tmx-gate-locked', 'true');
          }
          btn.setAttribute?.('data-tmx-post-gated', 'true');
          btn.setAttribute?.(
            'title',
            'TMX Gate: Holding Post until file verification & upload transfer finish (override in TMX HUD).'
          );
        } else {
          if (btn.getAttribute?.('data-tmx-gate-locked') === 'true') {
            btn.disabled = false;
          }
          btn.removeAttribute?.('data-tmx-post-gated');
          btn.removeAttribute?.('data-tmx-gate-locked');
        }
      }
      const gateBtn = hudShadow?.getElementById?.('hudPostGateOverrideBtn');
      if (gateBtn) {
        gateBtn.textContent = postGateManualUnlock
          ? 'Gate: OVERRIDDEN'
          : ready
            ? 'Gate: UNLOCKED'
            : 'Gate: HOLDING (Override)';
      }
    } catch {
      // Ignore DOM gate errors in restricted environments
    }
  }

  function teardownUploadUiOnly() {
    applyScopedTheme(false);
    releaseAllPostGates();
    if (hudHost) {
      hudHost.remove();
      hudHost = null;
      hudShadow = null;
    }
    if (topbarHost) {
      topbarHost.remove();
      topbarHost = null;
      topbarShadow = null;
    }
  }

  function teardownContentInspectorOnly() {
    if (contentHudHost) {
      contentHudHost.remove();
      contentHudHost = null;
      contentHudShadow = null;
    }
    try {
      const badges = document.querySelectorAll?.('[data-tmx-scan-badge="true"]') || [];
      for (const b of badges) b.remove?.();
      const marked = document.querySelectorAll?.('[data-tmx-scan-attached="true"]') || [];
      for (const m of marked) m.removeAttribute?.('data-tmx-scan-attached');
    } catch {
      // Ignore cleanup errors
    }
  }

  function teardownHudAndTheme() {
    teardownUploadUiOnly();
    teardownContentInspectorOnly();
  }

  function ensureStudioTopbar() {
    if (!isTopWindow || !isExactUploadRoute() || !tmxStudioShellEnabled || !document.body) {
      if (topbarHost) {
        topbarHost.remove();
        topbarHost = null;
        topbarShadow = null;
        document.body?.classList?.remove('tmx-topbar-mounted');
      }
      return null;
    }

    document.body?.classList?.add('tmx-topbar-mounted');

    if (!topbarHost) {
      topbarHost = document.createElement('div');
      topbarHost.id = 'tmx-studio-topbar';
      topbarShadow = topbarHost.attachShadow({ mode: 'open' });
      topbarShadow.innerHTML = `
        <style>
          :host {
            position: fixed;
            top: 0;
            left: 0;
            right: 0;
            z-index: 2147483644;
            font-family: system-ui, -apple-system, "Segoe UI", sans-serif;
          }
          * { box-sizing: border-box; }
          .bar {
            min-height: 52px;
            display: flex;
            align-items: center;
            justify-content: space-between;
            gap: 10px;
            padding: 6px 14px;
            background: rgba(8, 3, 18, 0.92);
            backdrop-filter: blur(16px);
            -webkit-backdrop-filter: blur(16px);
            border-bottom: 1px solid rgba(192, 132, 252, 0.36);
            color: #f5f3ff;
            font-size: 11.5px;
          }
          .bar.lite {
            background: rgba(8, 3, 18, 0.98);
            backdrop-filter: none;
            -webkit-backdrop-filter: none;
          }
          .left, .right {
            display: flex;
            align-items: center;
            gap: 8px;
            flex-wrap: wrap;
          }
          .logo {
            background: linear-gradient(135deg, #a855f7, rgb(80, 220, 255));
            color: #05020b;
            font-weight: 800;
            font-size: 10px;
            padding: 4px 8px;
            border-radius: 8px;
            letter-spacing: 0.08em;
          }
          .title {
            font-weight: 700;
            color: #e9d5ff;
          }
          .chip {
            padding: 3px 8px;
            border-radius: 999px;
            font-size: 10px;
            font-weight: 700;
            border: 1px solid rgba(192, 132, 252, 0.34);
            background: rgba(255, 255, 255, 0.05);
            color: #d8b4fe;
          }
          .chip.ok {
            color: #6ee7b7;
            border-color: rgba(52, 211, 153, 0.44);
            background: rgba(52, 211, 153, 0.14);
          }
          .btn {
            min-height: 32px;
            padding: 5px 10px;
            border-radius: 9px;
            border: 1px solid rgba(192, 132, 252, 0.36);
            background: rgba(168, 85, 247, 0.22);
            color: #fff;
            font-size: 10.5px;
            font-weight: 700;
            cursor: pointer;
          }
          .btn.primary {
            background: linear-gradient(135deg, #a855f7, #6d28d9);
          }
          @media (max-width: 720px) {
            .title, #topSpecChip { display: none; }
          }
        </style>
        <div class="bar ${mobileLiteMode ? 'lite' : ''}" id="topShell">
          <div class="left">
            <span class="logo">TMX STUDIO</span>
            <span class="title">TikTok HQ Bridge Shell</span>
            <span class="chip ok" id="topStatusChip">BYPASS ACTIVE</span>
            <span class="chip" id="topSpecChip">No File</span>
          </div>
          <div class="right">
            <input type="file" id="topFileInput" accept="video/*,.mp4,.mov,.mkv,.webm,.avi,.flv,.ts,.m4v,.3gp,.ogv" hidden />
            <button type="button" class="btn primary" id="topPickBtn">Universal Pick</button>
            <button type="button" class="btn" id="topFlushBtn">Flush Cache</button>
            <button type="button" class="btn" id="topUnlockBtn">Unlock Inputs</button>
            <button type="button" class="btn" id="topUpscaleBtn">4K/8K • 480fps</button>
          </div>
        </div>
      `;

      const topFile = topbarShadow.getElementById?.('topFileInput');
      topbarShadow.getElementById?.('topPickBtn')?.addEventListener('click', () => topFile?.click());
      topFile?.addEventListener('change', async (e) => {
        const f = e.target?.files?.[0];
        if (!f) return;
        triggerFlushPipeline(false);
        await handleAttachOriginalFileToTikTok(f);
        e.target.value = '';
      });
      topbarShadow.getElementById?.('topFlushBtn')?.addEventListener('click', () => {
        triggerFlushPipeline(false);
      });
      topbarShadow.getElementById?.('topUnlockBtn')?.addEventListener('click', () => {
        unlockFileInputs(true);
      });
      topbarShadow.getElementById?.('topUpscaleBtn')?.addEventListener('click', () => {
        hudCollapsed = false;
        activeHudTab = 'upscale';
        ensureHud().then(() => switchHudTab('upscale')).catch(() => {});
      });

      document.body.appendChild(topbarHost);
    } else if (topbarShadow) {
      topbarShadow.getElementById?.('topShell')?.classList?.toggle('lite', mobileLiteMode);
    }

    return topbarShadow;
  }

  function switchHudTab(tabName) {
    activeHudTab = tabName;
    if (!hudShadow) return;
    hudShadow.querySelectorAll?.('.hud-tab')?.forEach((btn) => {
      btn.classList?.toggle('active', btn.dataset?.tab === tabName);
    });
    hudShadow.querySelectorAll?.('.hud-pane')?.forEach((pane) => {
      pane.classList?.toggle('active', pane.id === `hudPane-${tabName}`);
    });
  }

  async function runInPageUpscaleAndAttach() {
    if (!lastVerifiedFile) {
      pushHudLog('warning', 'Select or attach a video first before running 4K/8K or FPS conversion.');
      await updateHud('NO FILE', 'Choose a source video first via Universal Pick or Attach Video.', 'warn');
      return;
    }

    const resVal = hudShadow?.getElementById?.('hudTargetRes')?.value || '2160x3840';
    const fpsVal = Number(hudShadow?.getElementById?.('hudTargetFps')?.value || 120);
    const bitrateVal = Number(hudShadow?.getElementById?.('hudTargetBitrate')?.value || 60);
    const codecVal = hudShadow?.getElementById?.('hudTargetCodec')?.value || 'h264';

    const mods = await loadBridgeModules();
    if (!mods?.webcodecs) {
      pushHudLog('error', 'WebCodecs engine failed to load in this page.');
      return;
    }

    openKeepalive();
    const btn = hudShadow?.getElementById?.('hudRunTranscodeBtn');
    if (btn) btn.disabled = true;

    try {
      await updateHud('TRANSCODING', `WebGL2 + WebCodecs encoding ${resVal} @ ${fpsVal} FPS (${bitrateVal} Mbps)...`, 'ok', 'Initializing encoder...', 5);
      const result = await mods.webcodecs.transcodeVideoWithWebCodecs({
        file: lastVerifiedFile,
        resolution: resVal,
        fps: fpsVal,
        bitrateMbps: bitrateVal,
        codec: codecVal,
        strictBitrate: true,
        sourceMeta: lastInspectedMeta,
        onProgress: ({ percent, frame, totalFrames }) => {
          const fill = hudShadow?.getElementById?.('hudProgressFill');
          const sub = hudShadow?.getElementById?.('hudSubMeta');
          if (fill) fill.style.width = `${percent}%`;
          if (sub) sub.textContent = `WebCodecs ${resVal} @ ${fpsVal} FPS: frame ${frame}/${totalFrames} (${percent}%)`;
        }
      });

      const audit = result.audit;
      pushHudLog(
        audit.passed ? 'ok' : 'warning',
        `Post-Encode Audit (${audit.passed ? 'PASS' : 'CHECK'}): ${audit.summary}`
      );
      await inspectPageSelectedFile(result.outputFile, 'tmx-webcodecs-upscaled');
      const targetInput = findBestUploadInput();
      await attachFileToUploadInput(targetInput, result.outputFile);
    } catch (err) {
      const py = mods?.pyBridge;
      if (py) {
        const pyProbe = await py.probePythonCompanion().catch(() => ({ available: false }));
        if (pyProbe.available) {
          pushHudLog('info', 'Browser WebCodecs rejected profile; delegating to Local Python FFmpeg Companion...');
          try {
            const pyRes = await py.transcodeViaPythonCompanion({
              file: lastVerifiedFile,
              resolution: resVal,
              fps: fpsVal,
              bitrateMbps: bitrateVal,
              codec: codecVal
            });
            pushHudLog(pyRes.audit.passed ? 'ok' : 'warning', `Python FFmpeg Audit: ${pyRes.audit.summary}`);
            await inspectPageSelectedFile(pyRes.outputFile, 'tmx-python-ffmpeg');
            await attachFileToUploadInput(findBestUploadInput(), pyRes.outputFile);
            return;
          } catch (pyErr) {
            pushHudLog('error', `Python Companion failed: ${pyErr?.message || pyErr}`);
          }
        }
      }

      pushHudLog('error', err?.message || 'Transcode rejected by device hardware encoder.');
      await updateHud(
        'PROFILE ERR',
        `${err?.message || 'Device WebCodecs rejected profile.'} Run Local Python FFmpeg Companion for unrestricted 8K/480 FPS.`,
        'error'
      );
      await sendMessageSafe({
        type: 'TMX_RECORD_ERROR',
        error: {
          component: 'content-tiktok',
          code: err?.errorCode || 'WEBCODECS_UNSUPPORTED_PROFILE',
          operation: 'runInPageUpscaleAndAttach',
          detail: err?.message || 'WebCodecs profile unsupported'
        }
      });
    } finally {
      if (btn) btn.disabled = false;
      closeKeepalive();
    }
  }

  async function ensureHud() {
    if (!isTopWindow || !isExactUploadRoute()) {
      teardownHudAndTheme();
      return null;
    }
    await loadHudPreference();
    applyScopedTheme(true);
    ensureStudioTopbar();

    if (autoBypassAccept) {
      unlockFileInputs(false);
    }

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
            max-width: min(370px, calc(100vw - 24px));
          }
          * { box-sizing: border-box; }
          .hud-shell {
            background: rgba(11, 5, 24, 0.9);
            backdrop-filter: blur(18px) saturate(145%);
            -webkit-backdrop-filter: blur(18px) saturate(145%);
            border: 1px solid rgba(192, 132, 252, 0.46);
            border-radius: 16px;
            padding: 10px 12px;
            color: #f5f3ff;
            font-size: 11.5px;
            box-shadow: 0 14px 36px rgba(0, 0, 0, 0.68), inset 0 1px 0 rgba(255, 255, 255, 0.14);
          }
          .hud-shell.lite {
            background: rgba(11, 5, 24, 0.98);
            backdrop-filter: none;
            -webkit-backdrop-filter: none;
          }
          .hud-top { display: flex; align-items: center; justify-content: space-between; gap: 8px; }
          .hud-brand { display: flex; align-items: center; gap: 6px; font-weight: 700; color: #e9d5ff; font-size: 12px; }
          .hud-dot { width: 8px; height: 8px; border-radius: 999px; background: #a855f7; box-shadow: 0 0 8px #c084fc; }
          .hud-actions-mini { display: flex; align-items: center; gap: 5px; }
          .hud-badge {
            font-size: 9.5px; font-weight: 700; padding: 2px 7px; border-radius: 999px;
            background: rgba(52, 211, 153, 0.16); color: #6ee7b7; border: 1px solid rgba(52, 211, 153, 0.42); white-space: nowrap;
          }
          .hud-badge.warn { background: rgba(251, 191, 36, 0.16); color: #fde68a; border-color: rgba(251, 191, 36, 0.42); }
          .hud-badge.error { background: rgba(251, 113, 133, 0.18); color: #fecdd3; border-color: rgba(251, 113, 133, 0.45); }
          .hud-icon-btn {
            background: rgba(255, 255, 255, 0.08); color: #e9d5ff; border: 1px solid rgba(192, 132, 252, 0.28);
            border-radius: 8px; min-width: 28px; min-height: 28px; padding: 2px 7px; font-size: 11px; font-weight: 700; cursor: pointer;
          }
          .hud-body-wrap { margin-top: 8px; display: flex; flex-direction: column; gap: 8px; }
          .hud-body-wrap.hidden { display: none; }
          .hud-tabs { display: grid; grid-template-columns: repeat(3, 1fr); gap: 5px; }
          .hud-tab {
            min-height: 28px; border-radius: 8px; border: 1px solid rgba(255, 255, 255, 0.12);
            background: rgba(255, 255, 255, 0.05); color: #c4b5fd; font-size: 10px; font-weight: 700; cursor: pointer;
          }
          .hud-tab.active {
            background: linear-gradient(135deg, rgba(168, 85, 247, 0.45), rgba(91, 33, 182, 0.55));
            color: #fff; border-color: rgba(216, 180, 254, 0.5);
          }
          .hud-pane { display: none; flex-direction: column; gap: 7px; }
          .hud-pane.active { display: flex; }
          .hud-meta { color: #d8b4fe; font-size: 11px; line-height: 1.4; word-break: break-word; }
          .hud-submeta { color: #a78bfa; font-size: 10px; line-height: 1.35; }
          .hud-grid { display: grid; grid-template-columns: repeat(2, 1fr); gap: 6px; }
          .hud-field { display: flex; flex-direction: column; gap: 3px; font-size: 9.5px; color: #c4b5fd; }
          .hud-select {
            background: rgba(0, 0, 0, 0.42); color: #fff; border: 1px solid rgba(192, 132, 252, 0.3);
            border-radius: 8px; padding: 5px 6px; font-size: 10.5px; min-height: 30px;
          }
          .hud-btn-row { display: grid; grid-template-columns: repeat(3, 1fr); gap: 6px; }
          .hud-btn {
            min-height: 34px; border-radius: 10px; border: 1px solid rgba(192, 132, 252, 0.32);
            background: rgba(255, 255, 255, 0.07); color: #f5f3ff; font-size: 10.5px; font-weight: 700; cursor: pointer; padding: 4px 6px;
          }
          .hud-btn.primary { background: linear-gradient(135deg, #a855f7, #6d28d9); border-color: rgba(233, 213, 255, 0.45); }
          .hud-progress-track { width: 100%; height: 4px; border-radius: 999px; background: rgba(255, 255, 255, 0.09); overflow: hidden; }
          .hud-progress-fill { height: 100%; width: 0%; background: linear-gradient(90deg, #a855f7, rgb(80, 220, 255)); transition: width 0.18s ease; }
          .hud-console {
            background: rgba(0, 0, 0, 0.44); border: 1px solid rgba(192, 132, 252, 0.24);
            border-radius: 10px; padding: 6px 8px; max-height: 110px; overflow-y: auto;
          }
          .hud-console ul {
            margin: 0; padding: 0; list-style: none; display: flex; flex-direction: column; gap: 4px;
            font-family: ui-monospace, SFMono-Regular, Menlo, monospace; font-size: 9.5px;
          }
          .log-ok { color: #6ee7b7; }
          .log-warning { color: #fde68a; }
          .log-error { color: #fecdd3; }
          .log-info { color: #ddd6fe; }
        </style>
        <div class="hud-shell ${mobileLiteMode ? 'lite' : ''}" id="hudShell">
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
            <div class="hud-tabs">
              <button type="button" class="hud-tab ${activeHudTab === 'bridge' ? 'active' : ''}" data-tab="bridge">Bridge</button>
              <button type="button" class="hud-tab ${activeHudTab === 'upscale' ? 'active' : ''}" data-tab="upscale">4K/8K • FPS</button>
              <button type="button" class="hud-tab ${activeHudTab === 'logs' ? 'active' : ''}" data-tab="logs">Net &amp; Logs</button>
            </div>

            <div class="hud-pane ${activeHudTab === 'bridge' ? 'active' : ''}" id="hudPane-bridge">
              <div class="hud-meta" id="hudBody">Scanning TikTok Studio uploader...</div>
              <div class="hud-submeta" id="hudSubMeta">Original bytes preserved locally • Mode 1</div>
              <div class="hud-submeta" id="hudPipelineTelemetry">5-Stage Guard: Initializing...</div>
              <div class="hud-progress-track" id="hudProgressTrack"><div class="hud-progress-fill" id="hudProgressFill"></div></div>
              <input type="file" id="tmxShadowFileInput" accept="video/*,.mp4,.mov,.mkv,.webm,.avi,.flv,.ts,.m4v,.3gp,.ogv" hidden />
              <div class="hud-btn-row">
                <button type="button" class="hud-btn primary" id="hudAttachBtn">Attach Video</button>
                <button type="button" class="hud-btn" id="hudRescanBtn">Re-Scan</button>
                <button type="button" class="hud-btn" id="hudCopyHashBtn" disabled>Copy SHA</button>
              </div>
              <div class="hud-btn-row" style="grid-template-columns: repeat(2, 1fr);">
                <button type="button" class="hud-btn" id="hudPullAndroidBtn">Pull Android (127.0.0.1)</button>
                <button type="button" class="hud-btn" id="hudPostGateOverrideBtn">Gate: AUTO</button>
              </div>
            </div>

            <div class="hud-pane ${activeHudTab === 'upscale' ? 'active' : ''}" id="hudPane-upscale">
              <div class="hud-btn-row" id="hudPresetRow">
                <button type="button" class="hud-btn" data-preset="anti720p" id="hudPresetAnti720">Anti-720p 4K</button>
                <button type="button" class="hud-btn" data-preset="safe1080" id="hudPresetSafe1080">Safe 1080p</button>
                <button type="button" class="hud-btn" data-preset="extreme8k" id="hudPresetExtreme8k">Extreme 8K</button>
              </div>
              <div class="hud-grid">
                <label class="hud-field">
                  <span>Upscale Target</span>
                  <select class="hud-select" id="hudTargetRes">
                    <option value="source">Keep Source</option>
                    <option value="auto_1080p">Auto 1080p (Match)</option>
                    <option value="auto_4k" selected>Auto 4K (Match)</option>
                    <option value="auto_8k">Auto 8K (Match)</option>
                    <option value="1080x1920">1080×1920 (FHD 9:16)</option>
                    <option value="2160x3840">2160×3840 (4K 9:16)</option>
                    <option value="3840x2160">3840×2160 (4K 16:9)</option>
                    <option value="4320x7680">4320×7680 (8K 9:16)</option>
                    <option value="7680x4320">7680×4320 (8K 16:9)</option>
                  </select>
                </label>
                <label class="hud-field">
                  <span>Frame Rate</span>
                  <select class="hud-select" id="hudTargetFps">
                    <option value="60">60 FPS</option>
                    <option value="120" selected>120 FPS</option>
                    <option value="240">240 FPS</option>
                    <option value="480">480 FPS</option>
                  </select>
                </label>
                <label class="hud-field">
                  <span>Locked Bitrate</span>
                  <select class="hud-select" id="hudTargetBitrate">
                    <option value="18">18 Mbps</option>
                    <option value="45">45 Mbps</option>
                    <option value="80" selected>80 Mbps</option>
                    <option value="140">140 Mbps</option>
                    <option value="240">240 Mbps (8K)</option>
                  </select>
                </label>
                <label class="hud-field">
                  <span>Output Codec</span>
                  <select class="hud-select" id="hudTargetCodec">
                    <option value="h264" selected>H.264 (MP4)</option>
                    <option value="hevc">H.265 / HEVC</option>
                    <option value="vp9">VP9 (MP4)</option>
                    <option value="av1">AV1 (MP4)</option>
                  </select>
                </label>
              </div>
              <button type="button" class="hud-btn primary" id="hudRunTranscodeBtn">Upscale / Convert &amp; Attach to TikTok</button>
              <button type="button" class="hud-btn" id="hudBypassRemuxBtn">Bypass Container &rarr; MP4 (Lossless Remux)</button>
              <button type="button" class="hud-btn" id="hudForgeAtomsBtn">Zero-Reencode ISOBMFF Atom Forge (+faststart)</button>
            </div>

            <div class="hud-pane ${activeHudTab === 'logs' ? 'active' : ''}" id="hudPane-logs">
              <div class="hud-console"><ul id="hudNetList"></ul></div>
              <div class="hud-console"><ul id="hudConsoleList"></ul></div>
            </div>
          </div>
        </div>
      `;

      const toggleBtn = hudShadow.getElementById?.('hudToggleBtn');
      const bodyWrap = hudShadow.getElementById?.('hudBodyWrap');
      const attachBtn = hudShadow.getElementById?.('hudAttachBtn');
      const shadowFileInput = hudShadow.getElementById?.('tmxShadowFileInput');
      const rescanBtn = hudShadow.getElementById?.('hudRescanBtn');
      const runTranscodeBtn = hudShadow.getElementById?.('hudRunTranscodeBtn');
      const bypassRemuxBtn = hudShadow.getElementById?.('hudBypassRemuxBtn');
      const forgeAtomsBtn = hudShadow.getElementById?.('hudForgeAtomsBtn');
      const copyHashBtn = hudShadow.getElementById?.('hudCopyHashBtn');
      const pullAndroidBtn = hudShadow.getElementById?.('hudPullAndroidBtn');
      const gateOverrideBtn = hudShadow.getElementById?.('hudPostGateOverrideBtn');

      toggleBtn?.addEventListener('click', () => {
        hudCollapsed = !hudCollapsed;
        bodyWrap?.classList?.toggle('hidden', hudCollapsed);
        if (toggleBtn) toggleBtn.textContent = hudCollapsed ? '+' : '−';
      });

      hudShadow.querySelectorAll?.('.hud-tab')?.forEach((btn) => {
        btn.addEventListener('click', () => switchHudTab(btn.dataset?.tab || 'bridge'));
      });

      const HUD_PRESET_MAP = {
        anti720p: { res: 'auto_4k', fps: '120', bitrate: '80', codec: 'hevc', label: 'Anti-720p 4K • 120 FPS' },
        safe1080: { res: 'auto_1080p', fps: '60', bitrate: '18', codec: 'h264', label: 'Safe 1080p • 60 FPS' },
        extreme8k: { res: 'auto_8k', fps: '480', bitrate: '240', codec: 'hevc', label: 'Extreme 8K • 480 FPS' }
      };
      hudShadow.querySelectorAll?.('#hudPresetRow button')?.forEach((presetBtn) => {
        presetBtn.addEventListener('click', () => {
          const p = HUD_PRESET_MAP[presetBtn.dataset?.preset];
          if (!p) return;
          const resSel = hudShadow?.getElementById?.('hudTargetRes');
          const fpsSel = hudShadow?.getElementById?.('hudTargetFps');
          const brSel = hudShadow?.getElementById?.('hudTargetBitrate');
          const codecSel = hudShadow?.getElementById?.('hudTargetCodec');
          if (resSel) resSel.value = p.res;
          if (fpsSel) fpsSel.value = p.fps;
          if (brSel) brSel.value = p.bitrate;
          if (codecSel) codecSel.value = p.codec;
          hudShadow.querySelectorAll?.('#hudPresetRow button')?.forEach((b) => b.classList?.toggle('primary', b === presetBtn));
          pushHudLog('info', `Loaded HUD preset: ${p.label} (${p.bitrate} Mbps ${p.codec.toUpperCase()}).`);
        });
      });

      rescanBtn?.addEventListener('click', () => {
        triggerFlushPipeline(false);
        unlockFileInputs(true);
        enforcePostButtonGate();
        reportPageStatus(true);
      });

      attachBtn?.addEventListener('click', () => {
        shadowFileInput?.click();
      });

      pullAndroidBtn?.addEventListener('click', () => {
        pullAndAttachFromAndroidBridge().catch(() => {});
      });

      gateOverrideBtn?.addEventListener('click', () => {
        postGateManualUnlock = !postGateManualUnlock;
        enforcePostButtonGate();
        pushHudLog(
          postGateManualUnlock ? 'warning' : 'info',
          postGateManualUnlock
            ? 'Post readiness gate manually overridden; TikTok Post button unlocked.'
            : 'Post readiness gate restored to AUTO.'
        );
      });

      shadowFileInput?.addEventListener('change', async (e) => {
        const file = e.target?.files?.[0];
        if (!file) return;
        triggerFlushPipeline(false);
        await handleAttachOriginalFileToTikTok(file);
        e.target.value = '';
      });

      runTranscodeBtn?.addEventListener('click', () => {
        runInPageUpscaleAndAttach().catch(() => {});
      });

      bypassRemuxBtn?.addEventListener('click', async () => {
        if (!lastVerifiedFile) {
          pushHudLog('warning', 'Select an MKV/FLV/TS/AVI/MP4/MOV file first to lossless-remux into +faststart MP4.');
          return;
        }
        const mods = await loadBridgeModules();
        if (!mods?.ffmpeg?.executeContainerBypassRemuxPipeline) {
          pushHudLog('error', 'Container bypass remuxer module unavailable.');
          return;
        }
        try {
          bypassRemuxBtn.disabled = true;
          const remuxed = await mods.ffmpeg.executeContainerBypassRemuxPipeline({
            file: lastVerifiedFile,
            sourceMeta: lastInspectedMeta,
            targetBitrateMbps: Number(hudShadow?.getElementById?.('hudTargetBitrate')?.value || 80)
          });
          pushHudLog('ok', `Lossless Container Bypass (${remuxed.demuxer || 'isobmff'}) -> ${remuxed.outputFile.name}`);
          await inspectPageSelectedFile(remuxed.outputFile, 'tmx-bypass-remux');
          await attachFileToUploadInput(findBestUploadInput(), remuxed.outputFile);
        } catch (err) {
          pushHudLog('error', `Bypass Remux error: ${err?.message || err}`);
        } finally {
          bypassRemuxBtn.disabled = false;
        }
      });

      forgeAtomsBtn?.addEventListener('click', async () => {
        if (!lastVerifiedFile) {
          pushHudLog('warning', 'Select an MP4/MOV file first to run zero-reencode +faststart atom forging.');
          return;
        }
        const mods = await loadBridgeModules();
        if (!mods?.muxer?.forgeIsobmffStream) {
          pushHudLog('error', 'ISOBMFF binary forger unavailable.');
          return;
        }
        try {
          forgeAtomsBtn.disabled = true;
          const forged = await mods.muxer.forgeIsobmffStream({
            file: lastVerifiedFile,
            fastStart: true,
            targetBitrateBps: Number(hudShadow?.getElementById?.('hudTargetBitrate')?.value || 80) * 1_000_000
          });
          pushHudLog('ok', `Forged MP4 atoms cleanly (${forged.mutations.join('; ')}).`);
          await inspectPageSelectedFile(forged.outputFile, 'tmx-isobmff-forged');
          await attachFileToUploadInput(findBestUploadInput(), forged.outputFile);
        } catch (err) {
          pushHudLog('error', `ISOBMFF Forge error: ${err?.message || err}`);
        } finally {
          forgeAtomsBtn.disabled = false;
        }
      });

      copyHashBtn?.addEventListener('click', async () => {
        if (!lastVerifiedHash) return;
        try {
          await navigator.clipboard.writeText(lastVerifiedHash);
          copyHashBtn.textContent = 'Copied ✓';
          setTimeout(() => { copyHashBtn.textContent = 'Copy SHA'; }, 1300);
        } catch {
          pushHudLog('warning', 'Clipboard copy denied on page.');
        }
      });

      document.body.appendChild(hudHost);
      renderHudConsole();
      enforcePostButtonGate();
    } else if (hudShadow) {
      const shell = hudShadow.getElementById?.('hudShell');
      shell?.classList?.toggle('lite', mobileLiteMode);
      enforcePostButtonGate();
    }
    return hudShadow;
  }

  async function pullAndAttachFromAndroidBridge(explicitUrl = null) {
    const bridgeUrl = explicitUrl || (await getSavedAndroidBridgeUrl());
    if (!bridgeUrl) {
      pushHudLog('warning', 'No Android Localhost Bridge URL saved. Paste & Connect inside the extension popup first.');
      await updateHud('NO BRIDGE URL', 'Paste TMXManager 127.0.0.1 pairing URL in extension popup first.', 'warn');
      return { ok: false, error: 'No Android Localhost Bridge URL configured.' };
    }
    const mods = await loadBridgeModules();
    if (!mods?.androidBridge?.pullVideoFromAndroidBridge) {
      return { ok: false, error: 'Android bridge client module unavailable.' };
    }
    openKeepalive();
    try {
      const pullStartMs = Date.now();
      await updateHud('PULLING...', 'Streaming prepared master from TMXManager 127.0.0.1...', 'ok', 'Verifying chunks & SHA-256...', 10);
      const pulled = await mods.androidBridge.pullVideoFromAndroidBridge({
        rawUrl: bridgeUrl,
        onProgress: ({ percent, loadedBytes, totalBytes }) => {
          const elapsedSec = Math.max(0.1, (Date.now() - pullStartMs) / 1000);
          const mbpsRate = ((loadedBytes / (1024 * 1024)) / elapsedSec).toFixed(1);
          const fill = hudShadow?.getElementById?.('hudProgressFill');
          const sub = hudShadow?.getElementById?.('hudSubMeta');
          if (fill) fill.style.width = `${percent}%`;
          if (sub) sub.textContent = `Android 127.0.0.1 Pull: ${formatBytesLocal(loadedBytes)} / ${formatBytesLocal(totalBytes)} (${percent}% • ${mbpsRate} MB/s)`;
        }
      });
      await inspectPageSelectedFile(pulled.file, 'tmx-android-localhost');
      const attached = await attachFileToUploadInput(findBestUploadInput(), pulled.file);
      await forwardFeedbackToAndroid({
        route: '/tiktokstudio/upload',
        eventType: attached ? 'PULLED_AND_ATTACHED' : 'PULLED_AWAITING_INPUT',
        statusLabel: attached ? 'ATTACHED' : 'PULLED',
        message: `${pulled.file.name} (${formatBytesLocal(pulled.file.size)}) verified via 127.0.0.1`,
        byteLength: pulled.file.size,
        width: lastInspectedMeta?.width || null,
        height: lastInspectedMeta?.height || null,
        fps: lastInspectedMeta?.fps || null,
        fileName: pulled.file.name,
        sha256: pulled.integrity?.sha256 || null,
        timestampMs: Date.now()
      });
      return { ok: true, attached, fileName: pulled.file.name, byteLength: pulled.file.size };
    } catch (err) {
      pushHudLog('error', `Android Bridge pull failed: ${err?.message || err}`);
      await updateHud('PULL ERROR', err?.message || 'Could not pull from 127.0.0.1', 'error');
      return { ok: false, error: err?.message || 'Pull failed' };
    } finally {
      closeKeepalive();
    }
  }

  async function updateHud(badgeText, bodyText, statusKind = 'ok', subMetaText = null, progressPct = null) {
    const shadow = await ensureHud();
    if (!shadow) return;
    const badge = shadow.getElementById?.('hudBadge');
    const body = shadow.getElementById?.('hudBody');
    const subMeta = shadow.getElementById?.('hudSubMeta');
    const progFill = shadow.getElementById?.('hudProgressFill');
    const copyHashBtn = shadow.getElementById?.('hudCopyHashBtn');
    if (badge) {
      badge.textContent = badgeText;
      badge.className = statusKind === 'ok' ? 'hud-badge' : `hud-badge ${statusKind}`;
    }
    if (body) body.textContent = bodyText;
    if (subMeta && subMetaText) subMeta.textContent = subMetaText;
    if (progFill && Number.isFinite(progressPct)) {
      progFill.style.width = `${Math.max(0, Math.min(100, progressPct))}%`;
    }
    if (copyHashBtn) {
      copyHashBtn.disabled = !lastVerifiedHash;
    }

    if (topbarShadow) {
      const topStatus = topbarShadow.getElementById?.('topStatusChip');
      if (topStatus) topStatus.textContent = badgeText;
    }
  }

  /**
   * R1 Native Attachment: widens input accept filter if enabled and assigns the unmodified
   * or locally verified File onto TikTok Studio's <input type="file"> via DataTransfer.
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
      if (autoBypassAccept) {
        input.setAttribute?.('accept', 'video/*,.mp4,.mov,.mkv,.webm,.avi,.flv,.ts,.m4v,.3gp,.ogv');
        input.removeAttribute?.('disabled');
      }
      const dt = new DataTransfer();
      dt.items.add(file);
      registerFileInRawTunnel(file, lastVerifiedHash);
      isBridgeDispatchingChange = true;
      input.files = dt.files;
      input.dispatchEvent(new Event('input', { bubbles: true, composed: true }));
      input.dispatchEvent(new Event('change', { bubbles: true, composed: true }));
      setTimeout(() => {
        isBridgeDispatchingChange = false;
      }, 250);
      pushHudLog('ok', `Attached ${file.name} (${formatBytesLocal(file.size)}) & armed Raw Tunnel via DataTransfer.`);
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
    transferredBytesAccum = 0;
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
            videoBitrateBps: fullMeta.videoBitrateBps ?? tailMeta.videoBitrateBps,
            estimatedContainerBitrateBps: fullMeta.estimatedContainerBitrateBps ?? tailMeta.estimatedContainerBitrateBps,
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

        await updateHud('HASHING', `Verifying SHA-256 of ${file.name} (${formatBytesLocal(file.size)})...`, 'ok', null, 4);
        integrity = await mods.engine.computeFileIntegrity(file, {
          onProgress: ({ percent }) => {
            if (hudShadow && percent % 10 === 0) {
              const sub = hudShadow.getElementById?.('hudSubMeta');
              const fill = hudShadow.getElementById?.('hudProgressFill');
              if (sub) sub.textContent = `Streaming File.slice() SHA-256: ${percent}%`;
              if (fill) fill.style.width = `${percent}%`;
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
      registerFileInRawTunnel(file, sha256);

      const shortHash = sha256 ? `${sha256.slice(0, 12)}...` : 'unavailable';
      const fpsStr = fullMeta?.fps ? ` @ ${fullMeta.fps}fps` : '';
      const bps = fullMeta?.videoBitrateBps ?? fullMeta?.estimatedContainerBitrateBps;
      const mbpsStr = bps ? ` • ${(bps / 1_000_000).toFixed(1)} Mbps` : '';
      const codecBit = fullMeta?.videoCodec
        ? `${fullMeta.videoCodec}${fullMeta.width ? ` ${fullMeta.width}x${fullMeta.height}` : ''}${fpsStr}${mbpsStr}`
        : containerHint;

      if (topbarShadow) {
        const specChip = topbarShadow.getElementById?.('topSpecChip');
        if (specChip) specChip.textContent = `${file.name} • ${codecBit}`;
      }

      const isUnsupportedContainer = /AVI|FLV|MPEG-TS|Ogg|Matroska|WebM/i.test(fullMeta?.containerFormat || '');
      if (isUnsupportedContainer) {
        pushHudLog('warning', `Container "${fullMeta.containerFormat}" may be rejected by TikTok; open "4K/8K • FPS" tab to bypass/convert to MP4.`);
      }

      await updateHud(
        unchangedFromPrevious ? 'BYTES MATCH' : 'BYTE LOCKED',
        `${file.name} (${formatBytesLocal(file.size)}) • ${codecBit}`,
        isUnsupportedContainer ? 'warn' : 'ok',
        `SHA-256 (${integrity?.mode || 'verified'}): ${shortHash}`,
        100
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

    if (autoBypassAccept) {
      unlockFileInputs(false);
    }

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
        'ok',
        null,
        observedPercent
      );
      if (observedPercent >= 100) {
        forwardFeedbackToAndroid({
          route: '/tiktokstudio/upload',
          eventType: 'UPLOAD_COMPLETE_100',
          statusLabel: 'UPLOAD_100',
          message: `Observed 100% upload on /tiktokstudio/upload (${formatBytesLocal(transferredBytesAccum || lastVerifiedFile?.size || 0)})`,
          fileName: lastVerifiedFile?.name || null,
          byteLength: lastVerifiedFile?.size || null,
          width: lastInspectedMeta?.width || null,
          height: lastInspectedMeta?.height || null,
          fps: lastInspectedMeta?.fps || null,
          transferredBytes: transferredBytesAccum,
          sha256: lastVerifiedHash,
          timestampMs: Date.now()
        }).catch(() => {});
      }
      sendMessageSafe({
        type: 'TMX_UPLOAD_STATE_OBSERVED',
        uploadStatus: state,
        progress: observedPercent,
        logMessage: observedPercent >= 100 || observedPercent % 25 === 0
          ? `Observed TikTok DOM progress: ${observedPercent}%`
          : null
      });
    }
    enforcePostButtonGate();
  }

  function computeCompactAspectRatio(w, h) {
    if (!w || !h) return 'unknown';
    const gcd = (a, b) => (b === 0 ? a : gcd(b, a % b));
    const g = gcd(w, h);
    return `${Math.round(w / g)}:${Math.round(h / g)}`;
  }

  function exportContentScanReport(format = 'json') {
    const rows = Array.isArray(lastContentScanResults) ? lastContentScanResults : [];
    const payload = format === 'csv'
      ? [
          'index,width,height,aspectRatio,orientation,qualityStatus,below1080p,durationSeconds,estimatedFps,estimatedBitrateMbps,resourceBytes,droppedVideoFrames,sourceHost',
          ...rows.map((r) => [
            r.index,
            r.width ?? '',
            r.height ?? '',
            r.aspectRatio ?? '',
            r.orientation ?? '',
            r.qualityStatus ?? '',
            r.below1080p ? 'true' : 'false',
            r.durationSeconds ?? '',
            r.estimatedFps ?? '',
            r.estimatedBitrateMbps ?? '',
            r.resourceBytes ?? '',
            r.droppedVideoFrames ?? '',
            JSON.stringify(r.sourceHost ?? '')
          ].join(','))
        ].join('\n')
      : JSON.stringify({
          exportedAt: new Date().toISOString(),
          route: location.origin + location.pathname,
          scannedCount: rows.length,
          below1080pCount: rows.filter((r) => r.below1080p).length,
          streams: rows
        }, null, 2);

    try {
      const mime = format === 'csv' ? 'text/csv;charset=utf-8' : 'application/json;charset=utf-8';
      const blob = new Blob([payload], { type: mime });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `tmx-content-scan-${Date.now()}.${format}`;
      a.click?.();
      setTimeout(() => URL.revokeObjectURL(url), 1500);
    } catch {
      // Fallback ignored in restricted sandboxes
    }
    return payload;
  }

  function measureVideoElementMetrics(videoEl, index = 0) {
    const w = Number(videoEl?.videoWidth || 0);
    const h = Number(videoEl?.videoHeight || 0);
    const orientation = w <= 0 || h <= 0 ? 'unknown' : h > w ? 'portrait' : w > h ? 'landscape' : 'square';
    const aspectRatio = computeCompactAspectRatio(w, h);
    const minEdge = Math.min(w, h);
    const below1080p = w > 0 && h > 0 && minEdge < 1080;
    const duration = Number.isFinite(videoEl?.duration) ? Number(videoEl.duration.toFixed(2)) : null;
    const quality = typeof videoEl?.getVideoPlaybackQuality === 'function' ? videoEl.getVideoPlaybackQuality() : null;
    const totalFrames = quality?.totalVideoFrames ?? null;
    const droppedFrames = quality?.droppedVideoFrames ?? null;
    const elapsedSec = Number.isFinite(videoEl?.currentTime) && videoEl.currentTime > 0.5 ? videoEl.currentTime : null;
    const estimatedFps = totalFrames != null && elapsedSec
      ? Number((totalFrames / elapsedSec).toFixed(1))
      : null;
    const hdrDisplaySupported =
      typeof window.matchMedia === 'function' && window.matchMedia('(dynamic-range: high)').matches;

    let srcHost = null;
    let resourceBytes = null;
    try {
      const srcUrl = videoEl?.currentSrc || videoEl?.src || '';
      if (srcUrl) {
        srcHost = new URL(srcUrl, location.origin).hostname;
        const entries = globalThis.performance?.getEntriesByType?.('resource') || [];
        const matched = entries.find((e) => e?.name && srcUrl.includes(e.name.split('?')[0]));
        if (matched) {
          resourceBytes = matched.transferSize || matched.encodedBodySize || null;
        }
      }
    } catch {
      // Ignore URL/ResourceTiming read error
    }

    const estimatedBitrateMbps = resourceBytes && duration && duration > 0
      ? Number((((resourceBytes * 8) / duration) / 1_000_000).toFixed(2))
      : null;

    return {
      index: index + 1,
      width: w || null,
      height: h || null,
      aspectRatio,
      orientation,
      below1080p,
      qualityStatus: w <= 0 ? 'UNLOADED' : below1080p ? 'BELOW_1080P' : 'HD_1080P_PLUS',
      durationSeconds: duration,
      totalVideoFrames: totalFrames,
      droppedVideoFrames: droppedFrames,
      estimatedFps,
      estimatedBitrateMbps,
      hdrDisplaySupported,
      resourceBytes,
      sourceHost: srcHost
    };
  }

  function renderContentInspectorResults(results, feedbackSent = false) {
    if (!contentHudShadow) return;
    const list = contentHudShadow.getElementById?.('inspectorList');
    const summary = contentHudShadow.getElementById?.('inspectorSummary');
    if (summary) {
      const flagged = results.filter((r) => r.below1080p).length;
      const synced = feedbackSent ? ' • Synced to TMXManager' : '';
      summary.textContent = results.length
        ? `Scanned ${results.length} stream(s) • ${flagged} below 1080p${synced}`
        : 'No <video> streams rendered yet. Play or open a video row to scan.';
    }
    if (!list) return;
    list.innerHTML = '';
    if (!results.length) {
      const li = document.createElement('li');
      li.className = 'insp-item';
      li.textContent = 'Waiting for video player frames on /tiktokstudio/content...';
      list.appendChild(li);
      return;
    }
    for (const r of results.slice(0, 10)) {
      const li = document.createElement('li');
      li.className = r.below1080p ? 'insp-item warn' : 'insp-item ok';
      const resStr = r.width && r.height ? `${r.width}x${r.height} (${r.aspectRatio || r.orientation})` : 'Resolution pending';
      const fpsStr = r.estimatedFps ? ` • ~${r.estimatedFps}fps` : '';
      const mbpsStr = r.estimatedBitrateMbps ? ` • ~${r.estimatedBitrateMbps} Mbps` : '';
      const dropStr = r.droppedVideoFrames != null ? ` • Drops ${r.droppedVideoFrames}` : '';
      const bytesStr = r.resourceBytes ? ` • ${formatBytesLocal(r.resourceBytes)}` : '';
      const statusStr = r.below1080p ? 'FLAGGED <1080p — Re-upload clean >=1080p/4K master' : r.width ? '>=1080p OK' : 'Play to measure';
      li.textContent = `#${r.index}: ${resStr}${fpsStr}${mbpsStr}${dropStr}${bytesStr} — ${statusStr}`;
      list.appendChild(li);
    }
  }

  async function scanContentPageVideos(postToAndroid = true) {
    if (!isTopWindow || !isContentInspectorRoute()) return [];
    const videos = Array.from(document.querySelectorAll?.('video') || []);
    const results = videos.map((v, idx) => measureVideoElementMetrics(v, idx));
    lastContentScanResults = results;

    // Attach lightweight inline TMX Scan badges near rendered video containers (strictly read-only)
    for (let i = 0; i < videos.length; i += 1) {
      const v = videos[i];
      const parent = v.parentElement;
      if (!parent || v.getAttribute?.('data-tmx-scan-attached') === 'true') continue;
      try {
        v.setAttribute?.('data-tmx-scan-attached', 'true');
        const badge = document.createElement('button');
        badge.type = 'button';
        badge.setAttribute?.('data-tmx-scan-badge', 'true');
        badge.textContent = results[i]?.width
          ? `TMX ${results[i].width}x${results[i].height}`
          : 'TMX Scan';
        badge.style.cssText =
          'position:relative;z-index:99;margin:4px;padding:3px 8px;border-radius:999px;border:1px solid rgba(192,132,252,0.55);background:rgba(11,5,24,0.88);color:#e9d5ff;font-size:10px;font-weight:700;cursor:pointer;';
        badge.addEventListener('click', (ev) => {
          ev.stopPropagation?.();
          scanContentPageVideos(true).catch(() => {});
        });
        parent.appendChild(badge);
      } catch {
        // Ignore badge injection errors
      }
    }

    let feedbackSent = false;
    if (postToAndroid && results.length > 0) {
      const primary = results.find((r) => r.width && r.height) || results[0];
      const belowCount = results.filter((r) => r.below1080p).length;
      const fbRes = await forwardFeedbackToAndroid({
        route: '/tiktokstudio/content',
        eventType: belowCount > 0 ? 'BELOW_1080P_FLAGGED' : 'CONTENT_INSPECTED',
        statusLabel: belowCount > 0 ? 'BELOW_1080P' : 'HD_1080P_OK',
        width: primary?.width || null,
        height: primary?.height || null,
        fps: primary?.estimatedFps || null,
        byteLength: primary?.resourceBytes || null,
        message: belowCount > 0
          ? `Flagged ${belowCount}/${results.length} stream(s) below 1080p (${primary?.width || '?'}x${primary?.height || '?'}). Re-upload >=1080p/4K master.`
          : `Scanned ${results.length} stream(s): ${primary?.width || '?'}x${primary?.height || '?'} (${primary?.orientation || 'auto'}).`,
        scannedCount: results.length,
        below1080pCount: belowCount,
        streams: results,
        timestampMs: Date.now()
      });
      feedbackSent = Boolean(fbRes?.ok);
    }

    renderContentInspectorResults(results, feedbackSent);
    return results;
  }

  async function ensureContentInspectorHud() {
    if (!isTopWindow || !isContentInspectorRoute()) {
      teardownContentInspectorOnly();
      return null;
    }
    await loadHudPreference();
    if (!showHudEnabled || !document.body) return null;

    if (!contentHudHost) {
      contentHudHost = document.createElement('div');
      contentHudHost.id = 'tmx-content-inspector-hud';
      contentHudShadow = contentHudHost.attachShadow({ mode: 'open' });
      contentHudShadow.innerHTML = `
        <style>
          :host {
            position: fixed;
            bottom: 14px;
            right: 12px;
            z-index: 2147483645;
            font-family: system-ui, -apple-system, "Segoe UI", sans-serif;
            max-width: min(360px, calc(100vw - 24px));
          }
          * { box-sizing: border-box; }
          .shell {
            background: rgba(11, 5, 24, 0.92);
            border: 1px solid rgba(80, 220, 255, 0.42);
            border-radius: 16px;
            padding: 10px 12px;
            color: #f5f3ff;
            font-size: 11px;
            box-shadow: 0 12px 32px rgba(0, 0, 0, 0.65);
          }
          .top { display: flex; align-items: center; justify-content: space-between; gap: 8px; }
          .brand { font-weight: 700; color: #bae6fd; font-size: 11.5px; }
          .btn-mini {
            background: rgba(255, 255, 255, 0.08); color: #e9d5ff; border: 1px solid rgba(192, 132, 252, 0.35);
            border-radius: 8px; min-height: 28px; padding: 3px 8px; font-size: 10px; font-weight: 700; cursor: pointer;
          }
          .btn-mini.primary {
            background: linear-gradient(135deg, #0ea5e9, #6d28d9); border-color: rgba(186, 230, 253, 0.48); color: #fff;
          }
          .body.hidden { display: none; }
          .summary { margin: 7px 0 4px; color: #ddd6fe; font-size: 10.5px; }
          .honesty { margin: 0 0 7px; color: #a78bfa; font-size: 9.5px; line-height: 1.35; }
          .list { margin: 0; padding: 0; list-style: none; display: flex; flex-direction: column; gap: 5px; max-height: 150px; overflow-y: auto; }
          .insp-item {
            padding: 6px 8px; border-radius: 9px; font-size: 10px; border: 1px solid rgba(255, 255, 255, 0.12);
            background: rgba(255, 255, 255, 0.04); word-break: break-word;
          }
          .insp-item.ok { border-color: rgba(52, 211, 153, 0.42); color: #a7f3d0; }
          .insp-item.warn { border-color: rgba(251, 191, 36, 0.45); color: #fde68a; }
          .row { display: flex; gap: 6px; margin-top: 8px; }
          .row .btn-mini { flex: 1; }
        </style>
        <div class="shell">
          <div class="top">
            <span class="brand">TMX Content Quality Inspector</span>
            <button type="button" class="btn-mini" id="inspectorToggleBtn">${contentHudCollapsed ? '+' : '−'}</button>
          </div>
          <div class="body ${contentHudCollapsed ? 'hidden' : ''}" id="inspectorBodyWrap">
            <div class="summary" id="inspectorSummary">Scanning rendered /tiktokstudio/content videos...</div>
            <p class="honesty">Read-only playback check: flags CDN streams compressed &lt;1080p and reports telemetry to TMXManager so you can prepare a clean &ge;1080p/4K re-upload.</p>
            <ul class="list" id="inspectorList"></ul>
            <div class="row">
              <button type="button" class="btn-mini primary" id="inspectorScanBtn">TMX Scan &amp; Sync</button>
              <button type="button" class="btn-mini" id="inspectorRefreshBtn">Refresh</button>
            </div>
            <div class="row">
              <button type="button" class="btn-mini" id="inspectorExportJsonBtn">Export JSON</button>
              <button type="button" class="btn-mini" id="inspectorExportCsvBtn">Export CSV</button>
            </div>
          </div>
        </div>
      `;

      const toggleBtn = contentHudShadow.getElementById?.('inspectorToggleBtn');
      const bodyWrap = contentHudShadow.getElementById?.('inspectorBodyWrap');
      toggleBtn?.addEventListener('click', () => {
        contentHudCollapsed = !contentHudCollapsed;
        bodyWrap?.classList?.toggle('hidden', contentHudCollapsed);
        if (toggleBtn) toggleBtn.textContent = contentHudCollapsed ? '+' : '−';
      });
      contentHudShadow.getElementById?.('inspectorScanBtn')?.addEventListener('click', () => {
        scanContentPageVideos(true).catch(() => {});
      });
      contentHudShadow.getElementById?.('inspectorRefreshBtn')?.addEventListener('click', () => {
        scanContentPageVideos(false).catch(() => {});
      });
      contentHudShadow.getElementById?.('inspectorExportJsonBtn')?.addEventListener('click', () => {
        exportContentScanReport('json');
      });
      contentHudShadow.getElementById?.('inspectorExportCsvBtn')?.addEventListener('click', () => {
        exportContentScanReport('csv');
      });
      document.body.appendChild(contentHudHost);
    }
    return contentHudShadow;
  }

  async function reportPageStatus(manualRescan = false) {
    const exactRoute = isExactUploadRoute();
    const contentRoute = isContentInspectorRoute();
    if (!exactRoute && !contentRoute) {
      teardownHudAndTheme();
      if (isTopWindow) {
        await sendMessageSafe({
          type: 'TMX_ROUTE_LEFT',
          url: location.origin + location.pathname
        });
      }
      return;
    }

    if (contentRoute && !exactRoute) {
      teardownUploadUiOnly();
      if (isTopWindow) {
        await ensureContentInspectorHud();
        await scanContentPageVideos(false);
      }
      await sendMessageSafe({
        type: 'TMX_TIKTOK_PAGE_DETECTED',
        isTikTokPage: true,
        isUploadRoute: false,
        isContentRoute: true,
        isDesktopMode: isDesktopEnvironment(),
        url: location.origin + location.pathname,
        hasFileInput: false,
        mainWorldHookActive: false,
        pageDiagnostics: { isContentInspector: true, isTopWindow }
      });
      return;
    }

    teardownContentInspectorOnly();
    injectMainWorldHook();
    const candidates = scanUploadInputs();
    const input = candidates[0]?.input || null;
    const desktopMode = isDesktopEnvironment();

    if (isTopWindow) {
      await ensureHud();
      enforcePostButtonGate();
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
      isContentRoute: false,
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
    postGateManualUnlock = false;
    reportPageStatus(false);
  }

  window.addEventListener('tmx-main-world-ready', () => {
    mainWorldHookActive = true;
    performMainWorldHandshake();
    if (autoBypassAccept) unlockFileInputs(false);
  });
  window.addEventListener('tmx-handshake-ack', (e) => {
    if (e?.detail?.verified) {
      handshakeVerified = true;
      lastHookSnapshot = e.detail;
      renderHudConsole();
      pushHudLog('ok', 'Main-world Raw Tunnel & Flush Handshake verified.');
    }
  });
  window.addEventListener('tmx-hooks-status-report', (e) => {
    if (e?.detail) {
      lastHookSnapshot = e.detail;
      renderHudConsole();
    }
  });
  window.addEventListener('tmx-pipeline-executed', (e) => {
    const d = e?.detail || {};
    if (d.coverage || d.hooksActive) {
      lastHookSnapshot = {
        ...(lastHookSnapshot || {}),
        coverage: d.coverage || lastHookSnapshot?.coverage,
        hooksActive: d.hooksActive || lastHookSnapshot?.hooksActive,
        swappedPayloads: d.swappedPayloads ?? lastHookSnapshot?.swappedPayloads ?? 0
      };
      renderHudConsole();
    }
    pushHudLog('ok', `[PIPELINE] 5-Stage Guard executed (wire coverage ${d.coverage?.overallPct ?? 0}%).`);
  });
  window.addEventListener('tmx-flush-completed', (e) => {
    const d = e?.detail || {};
    pushHudLog('ok', `[FLUSH] Revoked ${d.revokedUrls || 0} blob(s), stopped ${d.terminatedWorkers || 0} worker(s), cleared ${d.clearedCaches || 0} cache(s) & ${d.clearedIdbs || 0} IDB draft(s).`);
  });
  window.addEventListener('tmx-worker-blocked', (e) => {
    pushHudLog('warning', `[GUARD] Terminated compression ${e?.detail?.kind || 'worker'} attempt: ${e?.detail?.scriptUrl || 'inline'}`);
  });
  window.addEventListener('tmx-canvas-encode-observed', (e) => {
    const d = e?.detail || {};
    pushHudLog('warning', `[GUARD] Observed canvas ${d.op || 'toBlob'} (${d.width || '?'}x${d.height || '?'}) while Raw Tunnel active.`);
  });
  window.addEventListener('tmx-compression-intercepted', (e) => {
    const d = e?.detail || {};
    pushHudLog(d.swapped ? 'ok' : 'warning', `[TUNNEL] ${d.swapped ? 'Restored verified raw File bytes' : 'Detected shrunk FormData payload'} on ${d.url || 'upload'}.`);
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
  window.addEventListener('tmx-upload-network-progress', (e) => {
    if (!isExactUploadRoute() || !e?.detail) return;
    const { percent, loaded, total } = e.detail;
    if (hudShadow && Number.isFinite(percent)) {
      const fill = hudShadow.getElementById?.('hudProgressFill');
      const sub = hudShadow.getElementById?.('hudSubMeta');
      if (fill) fill.style.width = `${percent}%`;
      if (sub) sub.textContent = `Stage C Live XHR: ${formatBytesLocal(loaded)} / ${formatBytesLocal(total)} (${percent}%)`;
    }
  });
  window.addEventListener('tmx-upload-network-event', (e) => {
    if (!isExactUploadRoute() || !e?.detail) return;
    const ev = e.detail;
    if (ev.coverage) {
      lastHookSnapshot = { ...(lastHookSnapshot || {}), coverage: ev.coverage };
    }
    networkBuffer = [ev, ...networkBuffer].slice(0, 25);
    if (ev.bodyBytes > 0 && ev.status >= 200 && ev.status < 400) {
      transferredBytesAccum += ev.bodyBytes;
    }
    renderHudConsole();
    if (ev.bodyBytes > 0) {
      const deltaNote = lastVerifiedFile
        ? ` (Sent ${formatBytesLocal(transferredBytesAccum)} vs Original ${formatBytesLocal(lastVerifiedFile.size)})`
        : '';
      sendMessageSafe({
        type: 'TMX_UPLOAD_STATE_OBSERVED',
        uploadStatus: ev.status >= 200 && ev.status < 400 ? 'uploading' : 'error',
        transferredMeta: {
          ...(lastInspectedMeta || {}),
          fileSizeBytes: transferredBytesAccum || ev.bodyBytes
        },
        logMessage: `${ev.transport?.toUpperCase()} ${ev.method} ${ev.host || 'tiktok'} -> HTTP ${ev.status} (${formatBytesLocal(ev.bodyBytes)})${deltaNote}`
      });
    }
  });

  let domScanTimer = null;
  const observer = new MutationObserver(() => {
    onPossibleRouteChange();
    if (isContentInspectorRoute()) {
      if (domScanTimer) return;
      domScanTimer = setTimeout(() => {
        domScanTimer = null;
        scanContentPageVideos(false).catch(() => {});
      }, 600);
      return;
    }
    if (!isExactUploadRoute()) return;
    if (domScanTimer) return;
    domScanTimer = setTimeout(() => {
      domScanTimer = null;
      observeTikTokUploadDomState();
      if (autoBypassAccept) unlockFileInputs(false);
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
      if (hudHost && hudHost.contains?.(target)) return;
      if (topbarHost && topbarHost.contains?.(target)) return;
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
      if (file && (file.type.startsWith('video/') || /\.(mp4|mov|mkv|webm|avi|flv|ts|m4v|3gp|ogv)$/i.test(file.name))) {
        inspectPageSelectedFile(file, 'page-drop-selected');
      }
    },
    true
  );

  api.runtime.onMessage.addListener((message, _sender, sendResponse) => {
    if (!message || typeof message.type !== 'string') return false;

    if (message.type === 'TMX_SETTINGS_UPDATED') {
      showHudEnabled = message.settings?.showPageGuardHud !== false;
      mobileLiteMode = Boolean(message.settings?.mobileLiteMode);
      autoBypassAccept = message.settings?.autoBypassAccept !== false;
      tmxStudioShellEnabled = message.settings?.tmxStudioShellEnabled !== false;
      themeAccent = message.settings?.themeAccent || 'obsidian-violet';
      ensureHud().catch(() => {});
      sendResponse({ ok: true });
      return false;
    }

    if (message.type === 'TMX_PING_PAGE' || message.type === 'TMX_RESCAN_UPLOADER') {
      const exactRoute = isExactUploadRoute();
      const contentRoute = isContentInspectorRoute();
      if (exactRoute) {
        try { window.dispatchEvent(new CustomEvent('tmx-probe-hooks-status')); } catch { /* ignore */ }
      }
      const candidates = exactRoute ? scanUploadInputs() : [];
      const input = candidates[0]?.input || null;
      const attachedFile = input?.files?.[0] || lastVerifiedFile || null;
      if (message.type === 'TMX_RESCAN_UPLOADER') {
        if (exactRoute && autoBypassAccept) unlockFileInputs(true);
        reportPageStatus(true);
      }
      sendResponse({
        ok: true,
        url: location.origin + location.pathname,
        isUploadRoute: exactRoute,
        isContentRoute: contentRoute,
        hasFileInput: Boolean(input),
        inputCount: candidates.length,
        isDesktopMode: isDesktopEnvironment(),
        mainWorldHookActive,
        handshakeVerified,
        hookSnapshot: lastHookSnapshot,
        attachedFileName: attachedFile?.name || null,
        attachedFileSize: attachedFile?.size || null,
        lastVerifiedHash,
        lastInspectedMeta,
        contentScanCount: lastContentScanResults.length
      });
      return false;
    }

    if (message.type === 'TMX_PULL_FROM_ANDROID') {
      if (!isExactUploadRoute()) {
        sendResponse({ ok: false, error: 'Open /tiktokstudio/upload before pushing from Android bridge.' });
        return false;
      }
      pullAndAttachFromAndroidBridge(message.bridgeUrl || null)
        .then((res) => sendResponse(res))
        .catch((err) => sendResponse({ ok: false, error: err?.message || 'Android pull failed' }));
      return true;
    }

    if (message.type === 'TMX_FLUSH_STUDIO') {
      if (isExactUploadRoute()) {
        triggerFlushPipeline(Boolean(message.forceAllWorkers));
        unlockFileInputs(true);
        sendResponse({ ok: true, flushed: true });
      } else {
        sendResponse({ ok: false, flushed: false });
      }
      return false;
    }

    if (message.type === 'TMX_INSPECT_PUBLISHED_VIDEO') {
      const videos = Array.from(document.querySelectorAll?.('video') || []);
      const activeIdx = videos.findIndex((v) => v.videoWidth > 0 && v.videoHeight > 0);
      const active = activeIdx >= 0 ? videos[activeIdx] : videos[0];
      if (!active) {
        sendResponse({ found: false });
        return false;
      }
      const metrics = measureVideoElementMetrics(active, Math.max(0, activeIdx));
      sendResponse({
        found: true,
        ...metrics
      });
      return false;
    }

    if (message.type === 'TMX_EXPORT_CONTENT_SCAN') {
      const fmt = message.format === 'csv' ? 'csv' : 'json';
      const exported = exportContentScanReport(fmt);
      sendResponse({
        ok: true,
        format: fmt,
        count: lastContentScanResults.length,
        preview: exported.slice(0, 500)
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
