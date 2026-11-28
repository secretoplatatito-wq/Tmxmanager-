(() => {
  const api = globalThis.browser ?? globalThis.chrome;
  if (!api?.runtime) return;

  function findUploadFileInput() {
    return (
      document.querySelector('input[type="file"][accept*="video"]') ||
      document.querySelector('input[type="file"]')
    );
  }

  function reportPageStatus() {
    const input = findUploadFileInput();
    const isUploadRoute =
      location.pathname.includes('upload') ||
      location.pathname.includes('tiktokstudio');

    api.runtime.sendMessage({
      type: 'TMX_TIKTOK_PAGE_DETECTED',
      isTikTokPage: true,
      isUploadRoute,
      url: location.origin + location.pathname,
      hasFileInput: Boolean(input)
    }).catch(() => {});
  }

  // Observe dynamic SPA navigation on TikTok Studio / Upload pages
  let lastHref = location.href;
  const observer = new MutationObserver(() => {
    if (location.href !== lastHref) {
      lastHref = location.href;
      reportPageStatus();
    }
  });
  observer.observe(document.documentElement, { childList: true, subtree: true });

  // Detect any file selected directly in the page's <input type="file">
  document.addEventListener(
    'change',
    async (event) => {
      const target = event.target;
      if (!(target instanceof HTMLInputElement) || target.type !== 'file') return;
      const file = target.files?.[0];
      if (!file) return;

      api.runtime.sendMessage({
        type: 'TMX_FILE_INPUT_CHANGED',
        status: 'page-input-selected',
        fileInfo: {
          name: file.name,
          size: file.size,
          type: file.type,
          lastModified: file.lastModified
        }
      }).catch(() => {});
    },
    true
  );

  // Listen for explicit popup commands (attach verified immutable file or inspect published <video>)
  api.runtime.onMessage.addListener((message) => {
    if (!message || typeof message.type !== 'string') return undefined;

    if (message.type === 'TMX_PING_PAGE') {
      const input = findUploadFileInput();
      return Promise.resolve({
        ok: true,
        url: location.origin + location.pathname,
        hasFileInput: Boolean(input)
      });
    }

    if (message.type === 'TMX_INSPECT_PUBLISHED_VIDEO') {
      const videos = Array.from(document.querySelectorAll('video'));
      const active = videos.find((v) => v.videoWidth > 0 && v.videoHeight > 0) || videos[0];
      if (!active) {
        return Promise.resolve({ found: false });
      }
      return Promise.resolve({
        found: true,
        width: active.videoWidth || null,
        height: active.videoHeight || null,
        durationSeconds: Number.isFinite(active.duration) ? Number(active.duration.toFixed(2)) : null
      });
    }

    return undefined;
  });

  reportPageStatus();
})();
