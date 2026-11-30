const api = globalThis.browser ?? globalThis.chrome;

const SESSION_KEY = 'tmx_bridge_session';

async function getSessionState() {
  const stored = await api.storage.local.get(SESSION_KEY);
  return (
    stored[SESSION_KEY] || {
      connected: true,
      activeTabUrl: null,
      isTikTokPage: false,
      isDesktopMode: true,
      hasFileInput: false,
      lastInspection: null,
      lastIntegrity: null,
      pageFileVerification: null,
      uploadStatus: 'idle',
      diagnosticsCount: 0
    }
  );
}

async function updateSessionState(patch) {
  const current = await getSessionState();
  const next = { ...current, ...patch, updatedAt: Date.now() };
  await api.storage.local.set({ [SESSION_KEY]: next });
  return next;
}

api.runtime.onInstalled.addListener(async () => {
  await updateSessionState({ connected: true, uploadStatus: 'idle' });
});

api.runtime.onMessage.addListener((message, sender) => {
  if (!message || typeof message.type !== 'string') return undefined;

  if (message.type === 'TMX_TIKTOK_PAGE_DETECTED') {
    return updateSessionState({
      isTikTokPage: Boolean(message.isTikTokPage),
      isUploadRoute: Boolean(message.isUploadRoute),
      isDesktopMode: Boolean(message.isDesktopMode),
      activeTabUrl: message.url || sender?.tab?.url || null,
      uploadInputDetected: Boolean(message.hasFileInput)
    });
  }

  if (message.type === 'TMX_RECORD_INSPECTION') {
    return updateSessionState({
      lastInspection: message.metadata || null,
      lastIntegrity: message.integrity || null,
      uploadStatus: message.uploadStatus || 'inspected'
    });
  }

  if (message.type === 'TMX_FILE_INPUT_CHANGED') {
    return updateSessionState({
      transferredFileInfo: message.fileInfo || null,
      lastInspection: message.metadata || undefined,
      lastIntegrity: message.integrity || undefined,
      pageFileVerification: message.verification || null,
      uploadStatus: message.status || 'attached'
    });
  }

  if (message.type === 'TMX_GET_SESSION') {
    return getSessionState();
  }

  return undefined;
});
