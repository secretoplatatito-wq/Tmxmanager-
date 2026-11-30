/**
 * TMX TikTok HQ Bridge — Event-Driven Recoverable Background Worker (MV3)
 * Compatible with Chromium/Lemur (service_worker, type: "module") and Firefox MV3 (scripts, type: "module").
 * Never relies on volatile in-memory state across worker sleeps: all checkpoints live in storage.local.
 */

import { DEFAULT_SETTINGS } from './bridge-engine.js';
import { createStructuredError, sanitizeForDiagnostics, sanitizeTextForLogs, sanitizeUrlForLogs } from './diagnostics-engine.js';

const api = globalThis.browser ?? globalThis.chrome;

export const STORAGE_KEYS = Object.freeze({
  SETTINGS: 'tmx_bridge_settings',
  SESSION: 'tmx_bridge_session',
  JOBS: 'tmx_bridge_jobs',
  ACTIVITY: 'tmx_bridge_activity',
  ERRORS: 'tmx_bridge_errors',
  HEARTBEAT: 'tmx_bridge_runtime_heartbeat'
});

const MAX_JOBS = 20;
const MAX_ACTIVITY = 150;
const MAX_ERRORS = 50;

const DEFAULT_SESSION = Object.freeze({
  connected: false,
  isUploadRoute: false,
  isDesktopMode: false,
  uploadInputDetected: false,
  mainWorldHookActive: false,
  activeTabId: null,
  activeTabUrl: null,
  lastInspection: null,
  lastIntegrity: null,
  readiness: null,
  transferredFileInfo: null,
  transferredMeta: null,
  uploadStatus: 'idle',
  pageUploadProgress: null,
  pageDiagnostics: null,
  updatedAt: null
});

const activeKeepalivePorts = new Set();

function storageGet(keys) {
  return new Promise((resolve) => {
    if (!api?.storage?.local) return resolve({});
    try {
      const maybePromise = api.storage.local.get(keys, (res) => {
        if (api.runtime?.lastError) resolve({});
        else resolve(res || {});
      });
      if (maybePromise && typeof maybePromise.then === 'function') {
        maybePromise.then((res) => resolve(res || {})).catch(() => resolve({}));
      }
    } catch {
      resolve({});
    }
  });
}

function storageSet(obj) {
  return new Promise((resolve) => {
    if (!api?.storage?.local) return resolve(false);
    try {
      const maybePromise = api.storage.local.set(obj, () => {
        resolve(!api.runtime?.lastError);
      });
      if (maybePromise && typeof maybePromise.then === 'function') {
        maybePromise.then(() => resolve(true)).catch(() => resolve(false));
      }
    } catch {
      resolve(false);
    }
  });
}

function storageRemove(keys) {
  return new Promise((resolve) => {
    if (!api?.storage?.local) return resolve(false);
    try {
      const maybePromise = api.storage.local.remove(keys, () => {
        resolve(!api.runtime?.lastError);
      });
      if (maybePromise && typeof maybePromise.then === 'function') {
        maybePromise.then(() => resolve(true)).catch(() => resolve(false));
      }
    } catch {
      resolve(false);
    }
  });
}

async function ensureDefaultsAndRecover() {
  const data = await storageGet([
    STORAGE_KEYS.SETTINGS,
    STORAGE_KEYS.SESSION,
    STORAGE_KEYS.JOBS,
    STORAGE_KEYS.ACTIVITY,
    STORAGE_KEYS.ERRORS,
    STORAGE_KEYS.HEARTBEAT
  ]);

  const updates = {};
  if (!data[STORAGE_KEYS.SETTINGS]) {
    updates[STORAGE_KEYS.SETTINGS] = { ...DEFAULT_SETTINGS };
  }
  if (!data[STORAGE_KEYS.SESSION]) {
    updates[STORAGE_KEYS.SESSION] = { ...DEFAULT_SESSION, updatedAt: Date.now() };
  }

  let jobs = Array.isArray(data[STORAGE_KEYS.JOBS]) ? [...data[STORAGE_KEYS.JOBS]] : [];
  let errors = Array.isArray(data[STORAGE_KEYS.ERRORS]) ? [...data[STORAGE_KEYS.ERRORS]] : [];
  let activity = Array.isArray(data[STORAGE_KEYS.ACTIVITY]) ? [...data[STORAGE_KEYS.ACTIVITY]] : [];

  const prevHeartbeat = data[STORAGE_KEYS.HEARTBEAT] || null;
  let recoveredCount = 0;

  // Recover any active job that was interrupted when Chromium suspended the service worker
  jobs = jobs.map((job) => {
    if (job && (job.status === 'uploading' || job.status === 'processing' || job.status === 'hashing')) {
      recoveredCount += 1;
      return {
        ...job,
        status: 'interrupted',
        errorCode: 'SERVICE_WORKER_INTERRUPTED',
        updatedAt: new Date().toISOString()
      };
    }
    return job;
  });

  if (recoveredCount > 0) {
    const err = createStructuredError({
      component: 'background',
      code: 'SERVICE_WORKER_INTERRUPTED',
      operation: 'workerStartupRecovery',
      detail: `Recovered ${recoveredCount} active job(s) after browser suspended the background worker.`
    });
    errors = [err, ...errors].slice(0, MAX_ERRORS);
    activity = [
      {
        id: `act_${Date.now()}_sw`,
        timestamp: new Date().toISOString(),
        level: 'warning',
        component: 'background',
        message: `Service worker resumed; marked ${recoveredCount} interrupted job(s) for Resume.`
      },
      ...activity
    ].slice(0, MAX_ACTIVITY);
    updates[STORAGE_KEYS.JOBS] = jobs;
    updates[STORAGE_KEYS.ERRORS] = errors;
    updates[STORAGE_KEYS.ACTIVITY] = activity;
  }

  updates[STORAGE_KEYS.HEARTBEAT] = {
    lastWakeAt: new Date().toISOString(),
    wakeCount: (prevHeartbeat?.wakeCount || 0) + 1,
    recoveredOnLastWake: recoveredCount
  };

  await storageSet(updates);
  return { recoveredCount };
}

async function appendActivity({ level = 'info', component = 'bridge', message = '', meta = null }) {
  const data = await storageGet([STORAGE_KEYS.ACTIVITY]);
  const existing = Array.isArray(data[STORAGE_KEYS.ACTIVITY]) ? data[STORAGE_KEYS.ACTIVITY] : [];
  const entry = sanitizeForDiagnostics({
    id: `act_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
    timestamp: new Date().toISOString(),
    level,
    component,
    message: sanitizeTextForLogs(String(message || '')),
    meta
  });
  const next = [entry, ...existing].slice(0, MAX_ACTIVITY);
  await storageSet({ [STORAGE_KEYS.ACTIVITY]: next });
  return entry;
}

async function appendError(errObj) {
  const data = await storageGet([STORAGE_KEYS.ERRORS]);
  const existing = Array.isArray(data[STORAGE_KEYS.ERRORS]) ? data[STORAGE_KEYS.ERRORS] : [];
  const structured = errObj?.code && errObj?.cause
    ? sanitizeForDiagnostics(errObj)
    : createStructuredError(errObj || {});
  const next = [structured, ...existing].slice(0, MAX_ERRORS);
  await storageSet({ [STORAGE_KEYS.ERRORS]: next });
  await appendActivity({
    level: 'error',
    component: structured.component,
    message: `[${structured.code}] ${structured.detail || structured.cause}`
  });
  return structured;
}

async function upsertJob(jobInput) {
  if (!jobInput || !jobInput.id) return null;
  const data = await storageGet([STORAGE_KEYS.JOBS]);
  const existing = Array.isArray(data[STORAGE_KEYS.JOBS]) ? data[STORAGE_KEYS.JOBS] : [];
  const idx = existing.findIndex((j) => j.id === jobInput.id);
  const merged = sanitizeForDiagnostics({
    ...(idx >= 0 ? existing[idx] : {}),
    ...jobInput,
    updatedAt: new Date().toISOString()
  });
  const next = idx >= 0
    ? [merged, ...existing.filter((_, i) => i !== idx)]
    : [merged, ...existing];
  await storageSet({ [STORAGE_KEYS.JOBS]: next.slice(0, MAX_JOBS) });
  return merged;
}

async function updateSession(patch) {
  const data = await storageGet([STORAGE_KEYS.SESSION]);
  const current = data[STORAGE_KEYS.SESSION] || { ...DEFAULT_SESSION };
  const next = sanitizeForDiagnostics({
    ...current,
    ...patch,
    activeTabUrl: patch.activeTabUrl !== undefined
      ? sanitizeUrlForLogs(patch.activeTabUrl)
      : current.activeTabUrl,
    updatedAt: Date.now()
  });
  await storageSet({ [STORAGE_KEYS.SESSION]: next });
  return next;
}

async function notifyTikTokTabs(message) {
  if (!api?.tabs?.query || !api?.tabs?.sendMessage) return;
  try {
    const tabs = await new Promise((resolve) => {
      const maybe = api.tabs.query({ url: ['https://www.tiktok.com/*', 'https://tiktok.com/*'] }, (t) => resolve(t || []));
      if (maybe && typeof maybe.then === 'function') {
        maybe.then((t) => resolve(t || [])).catch(() => resolve([]));
      }
    });
    for (const tab of tabs) {
      if (tab?.id != null) {
        try {
          const res = api.tabs.sendMessage(tab.id, message);
          if (res && typeof res.catch === 'function') res.catch(() => {});
        } catch {
          // Ignore closed or restricted tabs
        }
      }
    }
  } catch {
    // Ignore tabs query failures on restricted Android forks
  }
}

async function handleMessage(message, sender) {
  if (!message || typeof message.type !== 'string') {
    return { ok: false, error: 'Invalid message payload.' };
  }

  switch (message.type) {
    case 'TMX_GET_SESSION': {
      const data = await storageGet([
        STORAGE_KEYS.SETTINGS,
        STORAGE_KEYS.SESSION,
        STORAGE_KEYS.JOBS,
        STORAGE_KEYS.ACTIVITY,
        STORAGE_KEYS.ERRORS,
        STORAGE_KEYS.HEARTBEAT
      ]);
      return {
        ok: true,
        settings: { ...DEFAULT_SETTINGS, ...(data[STORAGE_KEYS.SETTINGS] || {}) },
        session: data[STORAGE_KEYS.SESSION] || { ...DEFAULT_SESSION },
        jobs: data[STORAGE_KEYS.JOBS] || [],
        activity: data[STORAGE_KEYS.ACTIVITY] || [],
        errors: data[STORAGE_KEYS.ERRORS] || [],
        heartbeat: data[STORAGE_KEYS.HEARTBEAT] || null
      };
    }

    case 'TMX_UPDATE_SETTINGS': {
      const currentData = await storageGet([STORAGE_KEYS.SETTINGS]);
      const nextSettings = {
        ...DEFAULT_SETTINGS,
        ...(currentData[STORAGE_KEYS.SETTINGS] || {}),
        ...(message.settings || {})
      };
      await storageSet({ [STORAGE_KEYS.SETTINGS]: nextSettings });
      await notifyTikTokTabs({ type: 'TMX_SETTINGS_UPDATED', settings: nextSettings });
      await appendActivity({
        level: 'info',
        component: 'settings',
        message: `Settings updated (mode=${nextSettings.processingMode}, HUD=${nextSettings.showPageGuardHud}).`
      });
      return { ok: true, settings: nextSettings };
    }

    case 'TMX_TIKTOK_PAGE_DETECTED': {
      const session = await updateSession({
        connected: true,
        isUploadRoute: Boolean(message.isUploadRoute),
        isDesktopMode: Boolean(message.isDesktopMode),
        uploadInputDetected: Boolean(message.hasFileInput),
        mainWorldHookActive: Boolean(message.mainWorldHookActive),
        activeTabId: sender?.tab?.id ?? null,
        activeTabUrl: message.url || sender?.tab?.url || null,
        pageDiagnostics: message.pageDiagnostics || null
      });
      await appendActivity({
        level: message.isUploadRoute ? 'ok' : 'info',
        component: 'content-tiktok',
        message: message.isUploadRoute
          ? `TikTok Studio /tiktokstudio/upload active (input=${message.hasFileInput ? 'found' : 'scanning'}, desktop=${Boolean(message.isDesktopMode)}).`
          : `Tab on TikTok non-upload route (${sanitizeUrlForLogs(message.url || '')}); Studio theme disabled.`
      });
      return { ok: true, session };
    }

    case 'TMX_ROUTE_LEFT': {
      const session = await updateSession({
        isUploadRoute: false,
        uploadInputDetected: false,
        activeTabUrl: message.url || null,
        pageUploadProgress: null
      });
      await appendActivity({
        level: 'info',
        component: 'content-tiktok',
        message: 'Left /tiktokstudio/upload route; page HUD and theme cleanly torn down.'
      });
      return { ok: true, session };
    }

    case 'TMX_FILE_INPUT_CHANGED': {
      const session = await updateSession({
        transferredFileInfo: message.fileInfo || null,
        lastIntegrity: message.integrity || null,
        lastInspection: message.metadata || undefined,
        uploadStatus: message.status || 'selected'
      });
      if (message.fileInfo?.name) {
        await upsertJob({
          id: `page_${message.fileInfo.name}_${message.fileInfo.size || 0}`,
          fileName: message.fileInfo.name,
          byteLength: message.fileInfo.size || 0,
          sha256: message.integrity?.sha256 || null,
          mode: 'original_preservation',
          status: 'ready',
          source: message.verification?.sourceTag || 'page-input'
        });
      }
      await appendActivity({
        level: 'ok',
        component: 'content-tiktok',
        message: `Locked page file ${message.fileInfo?.name || 'video'} (${message.integrity?.sha256 ? message.integrity.sha256.slice(0, 12) + '...' : 'unhashed'}).`
      });
      return { ok: true, session };
    }

    case 'TMX_RECORD_INSPECTION': {
      const session = await updateSession({
        lastInspection: message.metadata || null,
        lastIntegrity: message.integrity || null,
        readiness: message.readiness || null,
        uploadStatus: message.uploadStatus || 'inspected'
      });
      if (message.metadata?.fileName) {
        await upsertJob({
          id: `insp_${message.metadata.fileName}_${message.metadata.fileSizeBytes || 0}`,
          fileName: message.metadata.fileName,
          byteLength: message.metadata.fileSizeBytes || 0,
          sha256: message.integrity?.sha256 || null,
          mode: message.mode || 'original_preservation',
          status: message.uploadStatus || 'inspected'
        });
      }
      await appendActivity({
        level: 'ok',
        component: 'inspector',
        message: `Inspected ${message.metadata?.fileName || 'video'} (${message.metadata?.videoCodec || 'Unknown codec'}, ${message.metadata?.width || '?'}x${message.metadata?.height || '?'}).`
      });
      return { ok: true, session };
    }

    case 'TMX_UPLOAD_STATE_OBSERVED': {
      const session = await updateSession({
        uploadStatus: message.uploadStatus || 'observing',
        pageUploadProgress: message.progress ?? undefined,
        transferredMeta: message.transferredMeta ?? undefined
      });
      if (message.logMessage) {
        await appendActivity({
          level: message.uploadStatus === 'error' ? 'error' : 'info',
          component: 'tiktok-dom',
          message: message.logMessage
        });
      }
      return { ok: true, session };
    }

    case 'TMX_UPSERT_JOB': {
      const job = await upsertJob(message.job);
      return { ok: true, job };
    }

    case 'TMX_LOG_ACTIVITY': {
      const entry = await appendActivity(message);
      return { ok: true, entry };
    }

    case 'TMX_RECORD_ERROR': {
      const err = await appendError(message.error || message);
      return { ok: true, error: err };
    }

    case 'TMX_CLEAR_DATA': {
      const keysToRemove = [
        STORAGE_KEYS.SESSION,
        STORAGE_KEYS.JOBS,
        STORAGE_KEYS.ACTIVITY,
        STORAGE_KEYS.ERRORS,
        STORAGE_KEYS.HEARTBEAT
      ];
      if (message.resetSettings) keysToRemove.push(STORAGE_KEYS.SETTINGS);
      await storageRemove(keysToRemove);
      await storageSet({
        [STORAGE_KEYS.JOBS]: [],
        [STORAGE_KEYS.ERRORS]: []
      });
      await ensureDefaultsAndRecover();
      await appendActivity({
        level: 'info',
        component: 'privacy',
        message: 'Cleared all local sessions, jobs, diagnostics, and error logs.'
      });
      return { ok: true };
    }

    default:
      return { ok: false, error: `Unknown message type: ${message.type}` };
  }
}

if (api?.runtime?.onInstalled) {
  api.runtime.onInstalled.addListener(() => {
    ensureDefaultsAndRecover().catch(() => {});
  });
}

if (api?.runtime?.onStartup) {
  api.runtime.onStartup.addListener(() => {
    ensureDefaultsAndRecover().catch(() => {});
  });
}

if (api?.runtime?.onConnect) {
  api.runtime.onConnect.addListener((port) => {
    if (port?.name !== 'tmx-keepalive') return;
    activeKeepalivePorts.add(port);
    port.onDisconnect.addListener(() => {
      activeKeepalivePorts.delete(port);
    });
  });
}

if (api?.runtime?.onMessage) {
  api.runtime.onMessage.addListener((message, sender, sendResponse) => {
    handleMessage(message, sender)
      .then((res) => sendResponse(res))
      .catch((err) => sendResponse({ ok: false, error: err?.message || 'Background error' }));
    return true;
  });
}

// Execute startup recovery check immediately whenever the MV3 service worker wakes
ensureDefaultsAndRecover().catch(() => {});
