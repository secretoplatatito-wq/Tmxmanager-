(() => {
  const api = globalThis.browser ?? globalThis.chrome;
  if (!api?.runtime) return;

  const SETTINGS_KEY = 'tmx_bridge_settings';
  let lastVerifiedFile = null;
  let lastVerifiedHash = null;
  let hudHost = null;
  let hudShadow = null;

  function isDesktopEnvironment() {
    const ua = navigator.userAgent || '';
    const isMobileUa = /Android|Mobile|Tablet/i.test(ua);
    return !isMobileUa && window.innerWidth >= 768;
  }

  function findUploadFileInput() {
    return (
      document.querySelector('input[type="file"][accept*="video"]') ||
      document.querySelector('input[type="file"]')
    );
  }

  async function computeQuickSha256(file) {
    if (!globalThis.crypto?.subtle) return null;
    if (file.size <= 128 * 1024 * 1024) {
      const buf = await file.arrayBuffer();
      const digest = await crypto.subtle.digest('SHA-256', buf);
      return Array.from(new Uint8Array(digest))
        .map((b) => b.toString(16).padStart(2, '0'))
        .join('');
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
    return Array.from(new Uint8Array(digest))
      .map((b) => b.toString(16).padStart(2, '0'))
      .join('');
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

  function formatMb(bytes) {
    return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
  }

  async function ensureHud() {
    try {
      const stored = await api.storage?.local?.get(SETTINGS_KEY);
      if (stored?.[SETTINGS_KEY]?.showPageGuardHud === false) {
        if (hudHost) hudHost.remove();
        hudHost = null;
        return null;
      }
    } catch {
      // Ignore storage read failures in restricted frames
    }

    const isUploadRoute =
      location.pathname.includes('upload') ||
      location.pathname.includes('tiktokstudio');
    if (!isUploadRoute && !findUploadFileInput()) {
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
            bottom: 16px;
            right: 16px;
            z-index: 2147483640;
            font-family: system-ui, -apple-system, sans-serif;
          }
          .hud-pill {
            background: rgba(14, 7, 28, 0.88);
            backdrop-filter: blur(14px);
            -webkit-backdrop-filter: blur(14px);
            border: 1px solid rgba(192, 132, 252, 0.42);
            border-radius: 14px;
            padding: 10px 12px;
            color: #f5f3ff;
            font-size: 11.5px;
            max-width: 290px;
            box-shadow: 0 10px 28px rgba(0, 0, 0, 0.55), inset 0 1px 0 rgba(255, 255, 255, 0.12);
          }
          .hud-top {
            display: flex;
            align-items: center;
            justify-content: space-between;
            gap: 8px;
            font-weight: 700;
            color: #d8b4fe;
            margin-bottom: 4px;
          }
          .hud-badge {
            font-size: 9.5px;
            padding: 2px 6px;
            border-radius: 999px;
            background: rgba(52, 211, 153, 0.16);
            color: #6ee7b7;
            border: 1px solid rgba(52, 211, 153, 0.4);
          }
          .hud-badge.warn {
            background: rgba(251, 191, 36, 0.16);
            color: #fde68a;
            border-color: rgba(251, 191, 36, 0.4);
          }
          .hud-meta {
            color: #c4b5fd;
            font-size: 10.5px;
            line-height: 1.4;
            word-break: break-word;
          }
        </style>
        <div class="hud-pill">
          <div class="hud-top">
            <span>TMX HQ Guard</span>
            <span class="hud-badge" id="hudBadge">ACTIVE</span>
          </div>
          <div class="hud-meta" id="hudBody">Monitoring TikTok upload input...</div>
        </div>
      `;
      document.body.appendChild(hudHost);
    }
    return hudShadow;
  }

  async function updateHud(badgeText, bodyText, isWarn = false) {
    const shadow = await ensureHud();
    if (!shadow) return;
    const badge = shadow.getElementById('hudBadge');
    const body = shadow.getElementById('hudBody');
    if (badge) {
      badge.textContent = badgeText;
      badge.className = isWarn ? 'hud-badge warn' : 'hud-badge';
    }
    if (body) {
      body.textContent = bodyText;
    }
  }

  async function inspectPageSelectedFile(file, sourceTag) {
    if (!file) return;
    const headBytes = new Uint8Array(await file.slice(0, Math.min(file.size, 64)).arrayBuffer());
    const containerHint = readFtypBrand(headBytes) || file.type || 'Unknown';
    const sha256 = await computeQuickSha256(file);

    const unchangedFromPrevious =
      lastVerifiedFile &&
      lastVerifiedFile.name === file.name &&
      lastVerifiedFile.size === file.size &&
      lastVerifiedHash === sha256;

    lastVerifiedFile = file;
    lastVerifiedHash = sha256;

    const shortHash = sha256 ? `${sha256.slice(0, 12)}...` : 'unavailable';
    await updateHud(
      unchangedFromPrevious ? 'BYTES MATCH' : 'BYTE LOCKED',
      `${file.name} (${formatMb(file.size)}) • ${containerHint} • SHA-256 ${shortHash}`,
      false
    );

    api.runtime.sendMessage({
      type: 'TMX_FILE_INPUT_CHANGED',
      status: sourceTag,
      fileInfo: {
        name: file.name,
        size: file.size,
        type: file.type,
        lastModified: file.lastModified,
        containerHint
      },
      integrity: sha256
        ? {
            sha256,
            mode: file.size <= 128 * 1024 * 1024 ? 'full-file-sha256' : 'sampled-sha256',
            byteLength: file.size,
            verifiedFullBytes: file.size <= 128 * 1024 * 1024
          }
        : null,
      verification: {
        sourceTag,
        unchangedFromPrevious: Boolean(unchangedFromPrevious),
        verifiedAt: Date.now()
      }
    }).catch(() => {});
  }

  function reportPageStatus() {
    const input = findUploadFileInput();
    const isUploadRoute =
      location.pathname.includes('upload') ||
      location.pathname.includes('tiktokstudio');
    const desktopMode = isDesktopEnvironment();

    if (isUploadRoute || input) {
      if (!desktopMode) {
        updateHud(
          'MOBILE UA',
          'Enable Firefox "Desktop site" on TikTok Studio for full upload controls.',
          true
        );
      } else if (!lastVerifiedFile) {
        updateHud(
          input ? 'UPLOADER READY' : 'STUDIO PAGE',
          input
            ? 'TikTok file input detected. Select or drop an original video to lock bytes.'
            : 'Open TikTok Studio upload dropzone to lock file bytes.'
        );
      }
    }

    api.runtime.sendMessage({
      type: 'TMX_TIKTOK_PAGE_DETECTED',
      isTikTokPage: true,
      isUploadRoute,
      isDesktopMode: desktopMode,
      url: location.origin + location.pathname,
      hasFileInput: Boolean(input)
    }).catch(() => {});
  }

  let lastHref = location.href;
  const observer = new MutationObserver(() => {
    if (location.href !== lastHref) {
      lastHref = location.href;
      reportPageStatus();
    }
  });
  observer.observe(document.documentElement, { childList: true, subtree: true });

  document.addEventListener(
    'change',
    (event) => {
      const target = event.target;
      if (!(target instanceof HTMLInputElement) || target.type !== 'file') return;
      const file = target.files?.[0];
      if (file) inspectPageSelectedFile(file, 'page-input-selected');
    },
    true
  );

  document.addEventListener(
    'drop',
    (event) => {
      const file = event.dataTransfer?.files?.[0];
      if (file && (file.type.startsWith('video/') || /\.(mp4|mov|mkv|webm)$/i.test(file.name))) {
        inspectPageSelectedFile(file, 'page-drop-selected');
      }
    },
    true
  );

  api.runtime.onMessage.addListener((message) => {
    if (!message || typeof message.type !== 'string') return undefined;

    if (message.type === 'TMX_PING_PAGE') {
      const input = findUploadFileInput();
      const attachedFile = input?.files?.[0] || null;
      return Promise.resolve({
        ok: true,
        url: location.origin + location.pathname,
        hasFileInput: Boolean(input),
        isDesktopMode: isDesktopEnvironment(),
        attachedFileName: attachedFile?.name || null,
        attachedFileSize: attachedFile?.size || null,
        lastVerifiedHash
      });
    }

    if (message.type === 'TMX_INSPECT_PUBLISHED_VIDEO') {
      const videos = Array.from(document.querySelectorAll('video'));
      const active = videos.find((v) => v.videoWidth > 0 && v.videoHeight > 0) || videos[0];
      if (!active) {
        return Promise.resolve({ found: false });
      }
      const q = typeof active.getVideoPlaybackQuality === 'function' ? active.getVideoPlaybackQuality() : null;
      const hdrDisplaySupported =
        typeof window.matchMedia === 'function' && window.matchMedia('(dynamic-range: high)').matches;
      return Promise.resolve({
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
    }

    return undefined;
  });

  reportPageStatus();
})();
