import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import vm from 'node:vm';

import { buildAllTargets } from '../build.mjs';
import {
  DEFAULT_SETTINGS,
  Sha256Stream,
  buildDiagnostics,
  buildFourStageComparison,
  computeFileIntegrity,
  computeSha256Hex,
  evaluateTikTokReadiness,
  executeChunkedUpload,
  inspectBinaryMediaHeader,
  planSequentialChunks,
  validateLargeFileFeasibility,
  verifyAndroidPairingManifest,
  verifyMediaTargetMatch
} from '../src/bridge-engine.js';
import {
  ERROR_CATALOG,
  buildRedactedDiagnosticReport,
  createStructuredError,
  detectBrowserEnvironment,
  sanitizeUrlForLogs
} from '../src/diagnostics-engine.js';
import {
  PROCESSING_MODES,
  buildFfmpegArguments,
  executeLocalProcessing,
  probeFfmpegAvailability,
  validateProcessingRequest
} from '../src/ffmpeg-bridge.js';
import { Mp4Muxer } from '../src/mp4-muxer.js';
import { buildPythonCliSnippet, probePythonCompanion } from '../src/python-bridge.js';
import {
  FPS_CHOICES,
  RESOLUTION_PRESETS,
  probeWebCodecsCapabilityMatrix,
  resolveTargetDimensions
} from '../src/webcodecs-engine.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT_DIR = path.resolve(__dirname, '..', '..');

function makeBox(type, payloadBytes) {
  const size = 8 + payloadBytes.length;
  const buf = new Uint8Array(size);
  const view = new DataView(buf.buffer);
  view.setUint32(0, size, false);
  for (let i = 0; i < 4; i++) buf[4 + i] = type.charCodeAt(i);
  buf.set(payloadBytes, 8);
  return buf;
}

function concatBytes(...arrays) {
  const total = arrays.reduce((acc, a) => acc + a.length, 0);
  const out = new Uint8Array(total);
  let off = 0;
  for (const a of arrays) {
    out.set(a, off);
    off += a.length;
  }
  return out;
}

function buildSyntheticMp4({ width = 1080, height = 1920, hdr = true, rotation90 = false, vfr = false } = {}) {
  const ftyp = makeBox('ftyp', new TextEncoder().encode('isom\x00\x00\x02\x00isomiso2mp41'));
  const mvhdPayload = new Uint8Array(96);
  const mvhdView = new DataView(mvhdPayload.buffer);
  mvhdView.setUint32(12, 1000, false);
  mvhdView.setUint32(16, 5000, false);
  const mvhd = makeBox('mvhd', mvhdPayload);

  const mdhdPayload = new Uint8Array(24);
  new DataView(mdhdPayload.buffer).setUint32(12, 120000, false);
  const mdhd = makeBox('mdhd', mdhdPayload);

  const hdlrPayload = new Uint8Array(24);
  hdlrPayload.set(new TextEncoder().encode('vide'), 8);
  const hdlr = makeBox('hdlr', hdlrPayload);

  const tkhdPayload = new Uint8Array(84);
  const tkhdView = new DataView(tkhdPayload.buffer);
  if (rotation90) {
    // 90 deg matrix: a=0, b=1<<16, c=-1<<16, d=0
    tkhdView.setInt32(40, 0, false);
    tkhdView.setInt32(44, 65536, false);
    tkhdView.setInt32(52, -65536, false);
    tkhdView.setInt32(56, 0, false);
  } else {
    tkhdView.setInt32(40, 65536, false);
    tkhdView.setInt32(56, 65536, false);
  }
  tkhdView.setUint32(76, width << 16, false);
  tkhdView.setUint32(80, height << 16, false);
  const tkhd = makeBox('tkhd', tkhdPayload);

  const sttsPayload = new Uint8Array(vfr ? 24 : 16);
  const sttsView = new DataView(sttsPayload.buffer);
  sttsView.setUint32(4, vfr ? 2 : 1, false);
  sttsView.setUint32(8, 300, false);
  sttsView.setUint32(12, 1000, false);
  if (vfr) {
    sttsView.setUint32(16, 300, false);
    sttsView.setUint32(20, 2000, false);
  }
  const stts = makeBox('stts', sttsPayload);

  const stssPayload = new Uint8Array(8 + 20);
  new DataView(stssPayload.buffer).setUint32(4, 5, false);
  const stss = makeBox('stss', stssPayload);

  const colrPayload = new Uint8Array(11);
  colrPayload.set(new TextEncoder().encode('nclx'), 0);
  const colrView = new DataView(colrPayload.buffer);
  colrView.setUint16(4, hdr ? 9 : 1, false);
  colrView.setUint16(6, hdr ? 16 : 1, false);
  colrView.setUint16(8, hdr ? 9 : 1, false);
  const colr = makeBox('colr', colrPayload);

  const btrtPayload = new Uint8Array(12);
  new DataView(btrtPayload.buffer).setUint32(8, 45_000_000, false);
  const btrt = makeBox('btrt', btrtPayload);

  let sampleEntry;
  if (hdr) {
    const hvccPayload = new Uint8Array(23);
    hvccPayload[0] = 1;
    hvccPayload[1] = 0x20 | 2;
    hvccPayload[12] = 153;
    hvccPayload[16] = 1;
    hvccPayload[17] = 2;
    const hvcc = makeBox('hvcC', hvccPayload);

    const clliPayload = new Uint8Array(4);
    new DataView(clliPayload.buffer).setUint16(0, 4000, false);
    new DataView(clliPayload.buffer).setUint16(2, 1000, false);
    const clli = makeBox('clli', clliPayload);

    const mdcvPayload = new Uint8Array(24);
    new DataView(mdcvPayload.buffer).setUint32(16, 4000 * 10000, false);
    new DataView(mdcvPayload.buffer).setUint32(20, 50, false);
    const mdcv = makeBox('mdcv', mdcvPayload);

    const hvc1Header = new Uint8Array(78);
    new DataView(hvc1Header.buffer).setUint16(24, width, false);
    new DataView(hvc1Header.buffer).setUint16(26, height, false);
    sampleEntry = makeBox('hvc1', concatBytes(hvc1Header, hvcc, btrt, colr, clli, mdcv));
  } else {
    const avccPayload = new Uint8Array(8);
    avccPayload[1] = 100;
    avccPayload[3] = 42;
    const avcc = makeBox('avcC', avccPayload);
    const avc1Header = new Uint8Array(78);
    new DataView(avc1Header.buffer).setUint16(24, width, false);
    new DataView(avc1Header.buffer).setUint16(26, height, false);
    sampleEntry = makeBox('avc1', concatBytes(avc1Header, avcc, btrt, colr));
  }

  const stsdHeader = new Uint8Array(8);
  new DataView(stsdHeader.buffer).setUint32(4, 1, false);
  const stsd = makeBox('stsd', concatBytes(stsdHeader, sampleEntry));
  const stbl = makeBox('stbl', concatBytes(stsd, stts, stss));
  const minf = makeBox('minf', stbl);
  const mdia = makeBox('mdia', concatBytes(mdhd, hdlr, minf));
  const trak = makeBox('trak', concatBytes(tkhd, mdia));

  // Audio track
  const aHdlrPayload = new Uint8Array(24);
  aHdlrPayload.set(new TextEncoder().encode('soun'), 8);
  const aHdlr = makeBox('hdlr', aHdlrPayload);
  const mp4aPayload = new Uint8Array(28);
  new DataView(mp4aPayload.buffer).setUint16(16, 2, false);
  new DataView(mp4aPayload.buffer).setUint32(24, 48000 << 16, false);
  const mp4a = makeBox('mp4a', mp4aPayload);
  const aStsdHeader = new Uint8Array(8);
  new DataView(aStsdHeader.buffer).setUint32(4, 1, false);
  const aStsd = makeBox('stsd', concatBytes(aStsdHeader, mp4a));
  const aTrak = makeBox('trak', makeBox('mdia', concatBytes(aHdlr, makeBox('minf', makeBox('stbl', aStsd)))));

  const moov = makeBox('moov', concatBytes(mvhd, trak, aTrak));
  return concatBytes(ftyp, moov);
}

test('buildAllTargets generates valid Lemur Chromium MV3, Chrome MV3, Firefox MV3 manifests, and CRX3 package', () => {
  const buildInfo = buildAllTargets();
  assert.ok(buildInfo.lemurZipBytes > 10_000);
  assert.ok(buildInfo.lemurCrxBytes > buildInfo.lemurZipBytes);
  assert.ok(buildInfo.firefoxXpiBytes > 10_000);

  const lemurManifest = JSON.parse(readFileSync(path.join(ROOT_DIR, 'dist/lemur-chromium/manifest.json'), 'utf8'));
  const chromeManifest = JSON.parse(readFileSync(path.join(ROOT_DIR, 'dist/chrome/manifest.json'), 'utf8'));
  const firefoxManifest = JSON.parse(readFileSync(path.join(ROOT_DIR, 'dist/firefox/manifest.json'), 'utf8'));

  for (const m of [lemurManifest, chromeManifest]) {
    assert.equal(m.manifest_version, 3);
    assert.equal(m.background.service_worker, 'background.js');
    assert.equal(m.background.type, 'module');
    assert.equal(m.background.scripts, undefined);
    assert.equal(m.browser_specific_settings, undefined);
    assert.deepEqual(m.permissions, ['storage', 'activeTab']);
    assert.match(m.content_security_policy.extension_pages, /wasm-unsafe-eval/);
    assert.equal(m.content_scripts[0].all_frames, true);
    assert.equal(m.content_scripts[0].run_at, 'document_start');
  }

  assert.deepEqual(firefoxManifest.background.scripts, ['background.js']);
  assert.deepEqual(firefoxManifest.browser_specific_settings.gecko.data_collection_permissions.required, ['none']);
  assert.ok(parseFloat(firefoxManifest.browser_specific_settings.gecko.strict_min_version) >= 140);
  assert.ok(parseFloat(firefoxManifest.browser_specific_settings.gecko_android.strict_min_version) >= 142);

  // Verify CRX3 binary header magic + version + header + embedded PKZIP
  const crxBuf = readFileSync(path.join(ROOT_DIR, 'dist/tmx-tiktok-hq-bridge-lemur.crx'));
  assert.equal(crxBuf.subarray(0, 4).toString('utf8'), 'Cr24');
  assert.equal(crxBuf.readUInt32LE(4), 3);
  const headerLen = crxBuf.readUInt32LE(8);
  assert.ok(headerLen > 100);
  assert.equal(crxBuf.subarray(12 + headerLen, 14 + headerLen).toString('utf8'), 'PK');
});

test('inspectBinaryMediaHeader extracts rotation, VFR, pixelFormat, color tags, ST.2086 & audio stream', () => {
  const bytes = buildSyntheticMp4({ hdr: true, rotation90: true, vfr: true });
  const meta = inspectBinaryMediaHeader(bytes.buffer, 'hdr_rot90.mp4', 'video/mp4', 80_000_000);

  assert.equal(meta.width, 1080);
  assert.equal(meta.height, 1920);
  assert.match(meta.aspectRatio, /^9:16/);
  assert.equal(meta.rotationDegrees, 90);
  assert.equal(meta.isVfr, true);
  assert.equal(meta.pixelFormat, 'yuv420p10le');
  assert.equal(meta.colorPrimaries, 'BT.2020');
  assert.equal(meta.transferCharacteristics, 'ST 2084 (PQ)');
  assert.equal(meta.matrixCoefficients, 'BT.2020 NCL');
  assert.equal(meta.hdr10Detected, true);
  assert.equal(meta.maxCllNits, 4000);
  assert.match(meta.masteringDisplayLuminance, /4000 nits/);
  assert.equal(meta.audioPresent, true);
  assert.equal(meta.audioCodec, 'AAC');
  assert.equal(meta.audioSampleRateHz, 48000);
  assert.equal(meta.audioChannels, 2);
});

test('20 GB streaming feasibility, chunk planning (<=1000 chunks), and 416 Range resync work cleanly', async () => {
  const gb20 = 20 * 1024 * 1024 * 1024;
  const plan20 = planSequentialChunks(gb20, 10 * 1024 * 1024);
  assert.ok(plan20.chunkCount <= 1000);
  assert.equal(plan20.exceedsMaxChunkCount, false);
  assert.equal(plan20.chunks[plan20.chunks.length - 1].end, gb20 - 1);

  const feasibility = validateLargeFileFeasibility(gb20, { apis: { fileSlice: true } }, { available: false, safeMaxFileBytes: 256 * 1024 * 1024 });
  assert.equal(feasibility.within20GbArchitectureTarget, true);
  assert.equal(feasibility.withinTikTokDocumented4GbLimit, false);
  assert.equal(feasibility.localFfmpegSupportedForSize, false);
  assert.ok(feasibility.warnings.some((w) => /4 GB/i.test(w)));

  // 416 Range resync test + query token redaction in error (80 MB -> three chunks at 32 MB)
  const payload = new Uint8Array(80 * 1024 * 1024);
  const file = new Blob([payload], { type: 'video/mp4' });
  let step = 0;
  const res = await executeChunkedUpload({
    file,
    uploadUrl: 'https://open-upload.tiktokapis.com/up?token=supersecret123',
    chunkSizeBytes: 32 * 1024 * 1024,
    fetchImpl: async () => {
      step += 1;
      if (step === 1) {
        return {
          ok: false,
          status: 416,
          headers: new Map([['Range', `bytes=0-${64 * 1024 * 1024 - 1}`]])
        };
      }
      return { ok: true, status: 201 };
    }
  });
  assert.equal(res.completed, true);
  assert.equal(res.endpointSummary, 'https://open-upload.tiktokapis.com/up?[REDACTED]');
});

test('ffmpeg-bridge enforces Mode 1-4 guardrails, rejects fake SDR->HDR10, and never hits remote CDN', async () => {
  const probe = await probeFfmpegAvailability({ fetchImpl: () => { throw new Error('Should not exist'); } });
  assert.equal(probe.available, false);

  const sdrMeta = inspectBinaryMediaHeader(buildSyntheticMp4({ hdr: false }).buffer, 'sdr.mp4', 'video/mp4', 10_000_000);
  const fakeHdr = validateProcessingRequest({
    mode: PROCESSING_MODES.HDR10,
    sourceMeta: sdrMeta,
    ffmpegProbe: { available: true, safeMaxFileBytes: 256 * 1024 * 1024 }
  });
  assert.equal(fakeHdr.ok, false);
  assert.equal(fakeHdr.error.code, 'UNSUPPORTED_CODEC');

  const customArgs = buildFfmpegArguments(
    PROCESSING_MODES.CUSTOM,
    { fps: 30 },
    { resolution: '1080x1920', fps: 120, bitrateMbps: 30, codec: 'hevc', container: 'mp4' }
  );
  assert.ok(customArgs.includes('30M'));
  assert.ok(customArgs.some((a) => a.includes('minterpolate=fps=120')));

  const fallbackRes = await executeLocalProcessing({
    file: new Blob([new Uint8Array(1024)], { type: 'video/mp4' }),
    mode: PROCESSING_MODES.CUSTOM,
    sourceMeta: sdrMeta,
    ffmpegProbe: probe
  });
  assert.equal(fallbackRes.completed, false);
  assert.equal(fallbackRes.fallbackMode, PROCESSING_MODES.ORIGINAL_PRESERVATION);
  assert.equal(fallbackRes.error.code, 'FFMPEG_NOT_AVAILABLE');
});

test('diagnostics-engine covers all error codes, Lemur detection, and full URL/token redaction', () => {
  assert.ok(Object.keys(ERROR_CATALOG).length >= 15);
  const err = createStructuredError({
    component: 'upload',
    code: 'NETWORK_ERROR',
    detail: 'Failed PUT https://upload.tiktok.com/abc?signature=secret123 Bearer abc.def.ghi'
  });
  assert.ok(!err.detail.includes('secret123'));
  assert.ok(!err.detail.includes('abc.def.ghi'));
  assert.ok(err.detail.includes('[REDACTED]'));

  const maskedEnv = detectBrowserEnvironment({
    userAgent: 'Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Mobile Safari/537.36'
  });
  assert.match(maskedEnv.browserName, /Lemur masks UA as Chrome/);
  assert.equal(maskedEnv.exactBrandMasked, true);

  const lemurEnv = detectBrowserEnvironment({
    userAgent: 'Mozilla/5.0 (Linux; Android 14) Chrome/126.0.0.0 Lemur/2.7 Mobile Safari/537.36'
  });
  assert.equal(lemurEnv.browserName, 'Lemur Browser');

  assert.equal(sanitizeUrlForLogs('https://open-upload.tiktokapis.com/x?token=xyz'), 'https://open-upload.tiktokapis.com/x?[REDACTED]');
  const report = buildRedactedDiagnosticReport({
    errors: [{ uploadUrl: 'https://open-upload.tiktokapis.com/x?sig=abc', token: 'secret_tok' }]
  });
  assert.equal(report.errors[0].token, '[REDACTED]');
  assert.equal(report.errors[0].uploadUrl, 'https://open-upload.tiktokapis.com/x?[REDACTED]');
});

test('background.js recovers interrupted MV3 jobs on wake and supports TMX_CLEAR_DATA', async () => {
  const store = {
    tmx_bridge_jobs: [
      { id: 'job_1', fileName: 'clip.mp4', status: 'uploading', nextChunkIndex: 3, chunkCount: 8 }
    ]
  };
  let messageListener = null;

  const chromeMock = {
    runtime: {
      lastError: null,
      onInstalled: { addListener: () => {} },
      onStartup: { addListener: () => {} },
      onConnect: { addListener: () => {} },
      onMessage: { addListener: (fn) => { messageListener = fn; } }
    },
    storage: {
      local: {
        get: (keys, cb) => {
          const out = {};
          for (const k of (Array.isArray(keys) ? keys : [keys])) {
            if (k in store) out[k] = store[k];
          }
          cb?.(out);
          return Promise.resolve(out);
        },
        set: (obj, cb) => {
          Object.assign(store, obj);
          cb?.();
          return Promise.resolve();
        },
        remove: (keys, cb) => {
          for (const k of (Array.isArray(keys) ? keys : [keys])) delete store[k];
          cb?.();
          return Promise.resolve();
        }
      }
    }
  };

  globalThis.chrome = chromeMock;
  globalThis.browser = chromeMock;
  await import(`../src/background.js?t=${Date.now()}`);
  await new Promise((r) => setTimeout(r, 30));

  assert.equal(store.tmx_bridge_jobs[0].status, 'interrupted');
  assert.equal(store.tmx_bridge_jobs[0].errorCode, 'SERVICE_WORKER_INTERRUPTED');
  assert.ok(store.tmx_bridge_errors.some((e) => e.code === 'SERVICE_WORKER_INTERRUPTED'));

  const clearRes = await new Promise((resolve) => {
    messageListener({ type: 'TMX_CLEAR_DATA' }, {}, resolve);
  });
  assert.equal(clearRes.ok, true);
  assert.equal(store.tmx_bridge_jobs.length, 0);
  assert.equal(store.tmx_bridge_errors.length, 0);
});

test('content-tiktok.js activates ONLY on /tiktokstudio/upload and tears down when navigating away', async () => {
  const code = readFileSync(path.join(ROOT_DIR, 'extension/src/content-tiktok.js'), 'utf8');

  class FakeEl {
    constructor(tag) {
      this.tagName = tag.toUpperCase();
      this.attributes = {};
      this.children = [];
      this.shadowRoot = null;
      this.files = [];
      this.type = '';
      this.accept = '';
      this.id = '';
      this.isConnected = true;
      this.listeners = {};
    }
    setAttribute(k, v) {
      this.attributes[k] = v;
      if (k === 'id') this.id = v;
    }
    getAttribute(k) { return this.attributes[k] ?? null; }
    removeAttribute(k) { delete this.attributes[k]; }
    appendChild(child) { this.children.push(child); return child; }
    remove() { this.removed = true; }
    attachShadow() {
      const root = new FakeEl('shadow-root');
      root.innerHTML = '';
      root.getElementById = () => null;
      root.querySelectorAll = (sel) => sel === 'input[type="file"]' ? root._inputs || [] : [];
      this.shadowRoot = root;
      return root;
    }
    addEventListener(ev, fn) { (this.listeners[ev] ||= []).push(fn); }
    dispatchEvent() {}
    closest() { return null; }
    contains() { return false; }
  }

  const shadowHost = new FakeEl('div');
  const shadowInput = new FakeEl('input');
  shadowInput.type = 'file';
  shadowInput.accept = 'video/mp4';
  const sr = shadowHost.attachShadow();
  sr._inputs = [shadowInput];

  const docEl = new FakeEl('html');
  const bodyEl = new FakeEl('body');
  const sentMessages = [];
  let onMessageFn = null;

  const locationObj = {
    hostname: 'www.tiktok.com',
    origin: 'https://www.tiktok.com',
    pathname: '/foryou',
    href: 'https://www.tiktok.com/foryou'
  };

  const listeners = {};
  const sandbox = {
    location: locationObj,
    navigator: { userAgent: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) Chrome/126.0.0.0' },
    window: null,
    self: null,
    top: null,
    innerWidth: 1280,
    HTMLInputElement: FakeEl,
    Event: class Event { constructor(t, opts) { this.type = t; this.opts = opts; } },
    DataTransfer: class DataTransfer {
      constructor() {
        this._list = [];
        this.items = { add: (f) => this._list.push(f) };
      }
      get files() { return this._list; }
    },
    MutationObserver: class { observe() {} },
    setTimeout,
    clearTimeout,
    setInterval: () => 1,
    document: {
      readyState: 'complete',
      documentElement: docEl,
      head: new FakeEl('head'),
      body: bodyEl,
      getElementById: () => null,
      createElement: (tag) => new FakeEl(tag),
      addEventListener: (ev, fn) => { (listeners[ev] ||= []).push(fn); },
      querySelector: () => null,
      querySelectorAll: (sel) => {
        if (sel === 'input[type="file"]') return [];
        if (sel === '*') return [shadowHost];
        return [];
      }
    },
    browser: {
      runtime: {
        getURL: (p) => `chrome-extension://id/${p}`,
        sendMessage: (msg, cb) => { sentMessages.push(msg); cb?.({ ok: true }); },
        onMessage: { addListener: (fn) => { onMessageFn = fn; } }
      },
      storage: { local: { get: (_k, cb) => cb?.({}) } }
    }
  };
  sandbox.window = sandbox;
  sandbox.self = sandbox;
  sandbox.top = sandbox;
  sandbox.window.addEventListener = (ev, fn) => { (listeners[ev] ||= []).push(fn); };

  vm.runInNewContext(code, sandbox);

  // On /foryou: must NOT set data-tmx-theme or inject HUD
  assert.equal(docEl.getAttribute('data-tmx-theme'), null);
  assert.equal(bodyEl.children.some((c) => c.id === 'tmx-tiktok-hq-hud'), false);

  // Navigate via SPA to /tiktokstudio/upload
  locationObj.pathname = '/tiktokstudio/upload';
  locationObj.href = 'https://www.tiktok.com/tiktokstudio/upload';
  listeners['popstate']?.forEach((fn) => fn());
  await new Promise((r) => setTimeout(r, 20));

  assert.equal(docEl.getAttribute('data-tmx-theme'), 'active');
  assert.equal(bodyEl.children.some((c) => c.id === 'tmx-tiktok-hq-hud'), true);

  let pingRes = null;
  onMessageFn({ type: 'TMX_PING_PAGE' }, {}, (r) => { pingRes = r; });
  assert.equal(pingRes.isUploadRoute, true);
  assert.equal(pingRes.hasFileInput, true); // found inside Shadow DOM!

  // Navigate away to /@creator
  locationObj.pathname = '/@creator';
  locationObj.href = 'https://www.tiktok.com/@creator';
  listeners['popstate']?.forEach((fn) => fn());
  await new Promise((r) => setTimeout(r, 20));

  assert.equal(docEl.getAttribute('data-tmx-theme'), null);
  assert.ok(sentMessages.some((m) => m.type === 'TMX_ROUTE_LEFT'));
});

test('Mp4Muxer generates +faststart 4K 240fps and 8K 480fps MP4s verified by binary header & verifyMediaTargetMatch', () => {
  // 4K 2160x3840 @ 240 FPS HEVC at ~96 Mbps
  const mux4k = new Mp4Muxer({
    width: 2160,
    height: 3840,
    fps: 240,
    codec: 'hevc',
    targetVideoBitrateBps: 96_000_000
  });
  const sample4k = new Uint8Array(50_000); // 240 * 50,000 * 8 = 96,000,000 bps for 1 second
  for (let i = 0; i < 240; i++) {
    mux4k.addVideoChunk(sample4k, { isKey: i % 60 === 0 });
  }
  const out4k = mux4k.finalize();
  const meta4k = inspectBinaryMediaHeader(out4k.bytes.buffer, 'tmx_4k_240.mp4', 'video/mp4', out4k.bytes.byteLength);
  assert.equal(meta4k.width, 2160);
  assert.equal(meta4k.height, 3840);
  assert.equal(meta4k.fps, 240);
  assert.equal(meta4k.fastStartLikely, true);
  assert.equal(meta4k.videoCodec, 'H.265 / HEVC');
  const audit4k = verifyMediaTargetMatch(meta4k, {
    targetWidth: 2160,
    targetHeight: 3840,
    targetFps: 240,
    targetBitrateMbps: 96
  });
  assert.equal(audit4k.passed, true);
  assert.ok(meta4k.byteRateBytesPerSec > 11_000_000);

  // 8K 4320x7680 @ 480 FPS H.264
  const mux8k = new Mp4Muxer({
    width: 4320,
    height: 7680,
    fps: 480,
    codec: 'h264',
    targetVideoBitrateBps: 192_000_000
  });
  const sample8k = new Uint8Array(50_000); // 480 * 50,000 * 8 = 192,000,000 bps for 1 second
  for (let i = 0; i < 480; i++) {
    mux8k.addVideoChunk(sample8k, { isKey: i % 120 === 0 });
  }
  const out8k = mux8k.finalize();
  const meta8k = inspectBinaryMediaHeader(out8k.bytes.buffer, 'tmx_8k_480.mp4', 'video/mp4', out8k.bytes.byteLength);
  assert.equal(meta8k.width, 4320);
  assert.equal(meta8k.height, 7680);
  assert.equal(meta8k.fps, 480);
  const audit8k = verifyMediaTargetMatch(meta8k, {
    targetWidth: 4320,
    targetHeight: 7680,
    targetFps: 480,
    targetBitrateMbps: 192
  });
  assert.equal(audit8k.passed, true);
});

test('inspectBinaryMediaHeader recognizes AVI, FLV, MPEG-TS, Ogg, and MKV containers for bypass routing', () => {
  const avi = new Uint8Array([0x52, 0x49, 0x46, 0x46, 0x24, 0x00, 0x00, 0x00, 0x41, 0x56, 0x49, 0x20, 0, 0, 0, 0]);
  assert.equal(inspectBinaryMediaHeader(avi.buffer, 'clip.avi', 'video/x-msvideo', 1024).containerFormat, 'AVI (RIFF)');

  const flv = new Uint8Array([0x46, 0x4c, 0x56, 0x01, 0x05, 0, 0, 0, 9, 0, 0, 0, 0, 0, 0, 0]);
  assert.equal(inspectBinaryMediaHeader(flv.buffer, 'clip.flv', 'video/x-flv', 1024).containerFormat, 'FLV');

  const ts = new Uint8Array(400);
  ts[0] = 0x47;
  ts[188] = 0x47;
  ts[376] = 0x47;
  assert.equal(inspectBinaryMediaHeader(ts.buffer, 'stream.ts', 'video/mp2t', 400).containerFormat, 'MPEG-TS');

  const ogg = new Uint8Array([0x4f, 0x67, 0x67, 0x53, 0, 2, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0]);
  assert.equal(inspectBinaryMediaHeader(ogg.buffer, 'clip.ogv', 'video/ogg', 1024).containerFormat, 'Ogg Video');

  const mkv = new Uint8Array([0x1a, 0x45, 0xdf, 0xa3, 0x9f, 0x42, 0x86, 0x81, 0x01, 0, 0, 0, 0, 0, 0, 0]);
  assert.equal(inspectBinaryMediaHeader(mkv.buffer, 'clip.mkv', 'video/x-matroska', 1024).containerFormat, 'Matroska / WebM');
});

test('ffmpeg-bridge builds 8K 480fps strict-bitrate CFR CLI args and WebCodecs/Python bridges behave accurately', async () => {
  const args = buildFfmpegArguments(
    PROCESSING_MODES.CUSTOM,
    { fps: 60 },
    { resolution: '4320x7680', fps: 480, bitrateMbps: 220, codec: 'hevc', container: 'mp4' }
  );
  assert.ok(args.includes('220M'));
  assert.ok(args.includes('440M'));
  assert.ok(args.includes('-maxrate'));
  assert.ok(args.includes('-minrate'));
  assert.ok(args.includes('-fps_mode'));
  assert.ok(args.includes('cfr'));
  assert.ok(args.includes('6.2'));
  assert.ok(args.some((a) => a.includes('scale=4320:7680:flags=lanczos')));
  assert.ok(args.some((a) => a.includes('unsharp=')));
  assert.ok(args.some((a) => a.includes('minterpolate=fps=480')));

  assert.ok(FPS_CHOICES.includes(480));
  assert.ok(RESOLUTION_PRESETS['4320x7680']);
  assert.deepEqual(resolveTargetDimensions('7680x4320', 1920, 1080), { width: 7680, height: 4320 });

  const prevEncoder = globalThis.VideoEncoder;
  globalThis.VideoEncoder = {
    isConfigSupported: async (cfg) => ({
      supported: cfg.width <= 3840 && cfg.height <= 3840 && cfg.framerate <= 120,
      config: cfg
    })
  };
  try {
    const wcReport = await probeWebCodecsCapabilityMatrix();
    assert.equal(wcReport.available, true);
    assert.equal(wcReport.maxSupportedTier, '4K 120fps');
    const row8k480 = wcReport.matrix.find((r) => r.label === '8K 480fps');
    assert.equal(row8k480.h264, false);
  } finally {
    globalThis.VideoEncoder = prevEncoder;
  }

  const pyOnline = await probePythonCompanion({
    fetchImpl: async () => ({
      ok: true,
      json: async () => ({ ok: true, ffmpeg: '/usr/bin/ffmpeg', ffprobe: '/usr/bin/ffprobe', cpuCount: 16, supportedFps: [24, 30, 60, 120, 240, 480] })
    })
  });
  assert.equal(pyOnline.available, true);
  assert.equal(pyOnline.cpuCount, 16);
  assert.match(buildPythonCliSnippet({ fileName: 'raw.avi', resolution: '4320x7680', fps: 480, bitrateMbps: 200 }), /4320x7680.*480.*200/);
});

