/**
 * TMX TikTok HQ Bridge — Page Main-World Hook (injected ONLY on /tiktokstudio/upload)
 * Observes SPA route transitions and native file picker triggers without breaking TikTok behavior.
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

  // Notify isolated content script that main-world hook loaded cleanly (not blocked by CSP)
  emit('tmx-main-world-ready', { href: location.href, pathname: location.pathname });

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

  // Observe File System Access API picker when supported (e.g. desktop or newer Chromium)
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
})();
