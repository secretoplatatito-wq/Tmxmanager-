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
  demuxAviToMp4,
  demuxEbmlToMp4,
  demuxFlvToMp4,
  demuxMpegTsToMp4,
  executeContainerBypassRemuxPipeline,
  executeLocalProcessing,
  forgeMp4ContainerInBrowser,
  probeFfmpegAvailability,
  splitAdtsAacFrames,
  validateProcessingRequest
} from '../src/ffmpeg-bridge.js';
import {
  ExpGolombBitReader,
  FragmentedMp4Muxer,
  Mp4Muxer,
  annexBToLengthPrefixedSample,
  buildAudioSpecificConfig,
  buildAv1CodecConfigRecord,
  buildVp9CodecConfigRecord,
  createForgedMp4ReadableStream,
  extractMp4TrackSamplesMetadata,
  forgeIsobmffStream,
  inspectIsobmffFastStartAndConsistency,
  parseAudioSpecificConfig,
  parseAv1SequenceHeaderObu,
  parseAvcSps,
  parseIsobmffBoxTree,
  parseMoofSegments,
  readLeb128,
  sanitizePrivacyUdtaAtoms,
  splitAv1Obus,
  stripEmulationPreventionBytes
} from '../src/mp4-muxer.js';
import {
  buildPythonCliSnippet,
  fetchPythonPresets,
  probeMediaViaPythonCompanion,
  probePythonCompanion,
  remuxViaPythonCompanion,
  transcodeViaPythonCompanion
} from '../src/python-bridge.js';
import {
  FPS_CHOICES,
  RESOLUTION_PRESETS,
  detectOrientationLabel,
  probeWebCodecsCapabilityMatrix,
  resolveTargetDimensions
} from '../src/webcodecs-engine.js';
import {
  fetchAndroidBridgeQueue,
  fetchAndroidDeviceTelemetry,
  parseAndroidBridgeUrl,
  postFeedbackToAndroidBridge,
  probeAndroidBridge,
  pullVideoFromAndroidBridge,
  sanitizeBridgeUrlForDisplay
} from '../src/android-bridge-client.js';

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
  const topBoxes4k = parseIsobmffBoxTree(out4k.bytes, 0, out4k.bytes.byteLength, 0);
  const moovIdx = topBoxes4k.findIndex((b) => b.type === 'moov');
  const mdatIdx = topBoxes4k.findIndex((b) => b.type === 'mdat');
  assert.ok(moovIdx !== -1 && mdatIdx !== -1 && moovIdx < mdatIdx, 'Expected moov before mdat (+faststart)');
  assert.equal(meta4k.videoCodec, 'H.265 / HEVC');
  const audit4k = verifyMediaTargetMatch(meta4k, {
    targetWidth: 2160,
    targetHeight: 3840,
    targetFps: 240,
    targetBitrateMbps: 96
  });
  assert.equal(audit4k.passed, true);
  assert.ok(meta4k.videoBitrateBps >= 96_000_000);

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
  assert.equal(inspectBinaryMediaHeader(avi.buffer, 'clip.avi', 'video/x-msvideo', 1024).containerFormat, 'AVI (RIFF — requires remux/transcode)');

  const flv = new Uint8Array([0x46, 0x4c, 0x56, 0x01, 0x05, 0, 0, 0, 9, 0, 0, 0, 0, 0, 0, 0]);
  assert.equal(inspectBinaryMediaHeader(flv.buffer, 'clip.flv', 'video/x-flv', 1024).containerFormat, 'FLV (Flash Video — requires remux/transcode)');

  const ts = new Uint8Array(400);
  ts[0] = 0x47;
  ts[188] = 0x47;
  ts[376] = 0x47;
  assert.equal(inspectBinaryMediaHeader(ts.buffer, 'stream.ts', 'video/mp2t', 400).containerFormat, 'MPEG-TS (Transport Stream — requires remux/transcode)');

  const ogg = new Uint8Array([0x4f, 0x67, 0x67, 0x53, 0, 2, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0]);
  assert.equal(inspectBinaryMediaHeader(ogg.buffer, 'clip.ogv', 'video/ogg', 1024).containerFormat, 'Ogg Media (OGV — requires transcode to MP4)');

  const mkv = new Uint8Array([0x1a, 0x45, 0xdf, 0xa3, 0x9f, 0x42, 0x86, 0x81, 0x01, 0, 0, 0, 0, 0, 0, 0]);
  assert.equal(inspectBinaryMediaHeader(mkv.buffer, 'clip.mkv', 'video/x-matroska', 1024).containerFormat, 'Matroska / MKV (EBML)');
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

test('ExpGolombBitReader, Annex-B->AVCC converter, and SPS parser handle emulation prevention & length prefixes', () => {
  // Strip 0x00 0x00 0x03 emulation prevention bytes
  const withEpb = new Uint8Array([0x67, 0x64, 0x00, 0x00, 0x03, 0x01, 0x2a]);
  const stripped = stripEmulationPreventionBytes(withEpb);
  assert.deepEqual(Array.from(stripped), [0x67, 0x64, 0x00, 0x00, 0x01, 0x2a]);

  // Baseline Exp-Golomb UE/SE decoding: 1 -> 0, 010 -> 1, 011 -> 2, 00100 -> 3
  const br = new ExpGolombBitReader(new Uint8Array([0b1_010_011_0, 0b0100_0000]));
  assert.equal(br.readUE(), 0);
  assert.equal(br.readUE(), 1);
  assert.equal(br.readUE(), 2);
  assert.equal(br.readUE(), 3);

  // Valid Baseline H.264 1920x1080 SPS (profile 66, level 4.0)
  const sps = new Uint8Array([0x67, 0x42, 0xc0, 0x28, 0xd9, 0x00, 0x78, 0x02, 0x27, 0xe5, 0x9a, 0x80, 0x80, 0x80, 0xa0]);
  const parsedSps = parseAvcSps(sps);
  assert.equal(parsedSps.codec, 'h264');
  assert.equal(parsedSps.profileIdc, 66);
  assert.equal(parsedSps.levelIdc, 40);
  assert.equal(parsedSps.width, 1920);
  assert.equal(parsedSps.height, 1080);

  // Annex-B start-code stream -> 4-byte length-prefixed AVCC sample + muxer auto-extraction
  const pps = new Uint8Array([0x68, 0xce, 0x38, 0x80]);
  const idr = new Uint8Array([0x65, 0x88, 0x84, 0x21, 0xaa, 0xbb]);
  const annexBSample = concatBytes(
    new Uint8Array([0, 0, 0, 1]), sps,
    new Uint8Array([0, 0, 1]), pps,
    new Uint8Array([0, 0, 0, 1]), idr
  );
  const converted = annexBToLengthPrefixedSample(annexBSample);
  assert.equal(converted.sps.length, 1);
  assert.equal(converted.pps.length, 1);
  const avccView = new DataView(converted.sampleBytes.buffer);
  assert.equal(avccView.getUint32(0, false), idr.length);
  assert.equal(converted.sampleBytes[4], 0x65);

  const mux = new Mp4Muxer({ width: 1920, height: 1080, fps: 60, codec: 'h264' });
  mux.addVideoChunk(annexBSample, { isKey: true, isAnnexB: true });
  const out = mux.finalize();
  assert.equal(out.videoFrames, 1);
  assert.ok(mux._collectedSps.length === 1 && mux._collectedPps.length === 1);
});

test('forgeIsobmffStream & forgeMp4ContainerInBrowser relocate moov before mdat (+faststart) and shift stco offsets cleanly', async () => {
  const ftyp = makeBox('ftyp', new TextEncoder().encode('isom\x00\x00\x02\x00isomiso2mp41'));
  const rawFrameBytes = new Uint8Array(4096);
  for (let i = 0; i < rawFrameBytes.length; i++) rawFrameBytes[i] = (i * 17) & 0xff;
  const mdat = makeBox('mdat', rawFrameBytes);

  // Build synthetic moov placed AFTER mdat (non-faststart) with stco pointing to mdat payload start
  const sampleOffsetBeforeForge = ftyp.length + 8;
  const moovBase = buildSyntheticMp4({ width: 1080, height: 1920, hdr: false, rotation90: false });
  const baseBoxes = parseIsobmffBoxTree(moovBase, 0, moovBase.length, 0);
  const origMoovRaw = moovBase.subarray(baseBoxes[1].offset, baseBoxes[1].offset + baseBoxes[1].size);

  // Inject an stco box into the video stbl via forgeIsobmffStream's source structure
  const stcoPayload = new Uint8Array(12);
  new DataView(stcoPayload.buffer).setUint32(4, 1, false);
  new DataView(stcoPayload.buffer).setUint32(8, sampleOffsetBeforeForge, false);
  const stcoBox = makeBox('stco', stcoPayload);

  // Rebuild moov inserting stcoBox right inside the first stbl
  const moovPayload = origMoovRaw.subarray(8);
  const mKids = parseIsobmffBoxTree(moovPayload, 0, moovPayload.length, 0);
  const mvhdRaw = moovPayload.subarray(mKids[0].offset, mKids[0].offset + mKids[0].size);
  const trak1Payload = moovPayload.subarray(mKids[1].payloadStart, mKids[1].payloadEnd);
  const trak1Kids = parseIsobmffBoxTree(trak1Payload, 0, trak1Payload.length, 0);
  const tkhdRaw = trak1Payload.subarray(trak1Kids[0].offset, trak1Kids[0].offset + trak1Kids[0].size);
  const mdiaPayload = trak1Payload.subarray(trak1Kids[1].payloadStart, trak1Kids[1].payloadEnd);
  const mdiaKids = parseIsobmffBoxTree(mdiaPayload, 0, mdiaPayload.length, 0);
  const mdhdRaw = mdiaPayload.subarray(mdiaKids[0].offset, mdiaKids[0].offset + mdiaKids[0].size);
  const hdlrRaw = mdiaPayload.subarray(mdiaKids[1].offset, mdiaKids[1].offset + mdiaKids[1].size);
  const minfPayload = mdiaPayload.subarray(mdiaKids[2].payloadStart, mdiaKids[2].payloadEnd);
  const minfKids = parseIsobmffBoxTree(minfPayload, 0, minfPayload.length, 0);
  const stblPayload = minfPayload.subarray(minfKids[0].payloadStart, minfKids[0].payloadEnd);
  const newStbl = makeBox('stbl', concatBytes(stblPayload, stcoBox));
  const newTrak1 = makeBox('trak', concatBytes(tkhdRaw, makeBox('mdia', concatBytes(mdhdRaw, hdlrRaw, makeBox('minf', newStbl)))));
  const nonFastStartMoov = makeBox('moov', concatBytes(mvhdRaw, newTrak1));

  const nonFastStartFileBytes = concatBytes(ftyp, mdat, nonFastStartMoov);
  const inputFile = new File([nonFastStartFileBytes], 'late_moov.mp4', { type: 'video/mp4' });

  const forgedResult = await forgeMp4ContainerInBrowser({
    file: inputFile,
    fastStart: true,
    rotationDegrees: 90,
    displayWidth: 2160,
    displayHeight: 3840,
    targetBitrateMbps: 80
  });

  const outBuf = await forgedResult.outputFile.arrayBuffer();
  const outBytes = new Uint8Array(outBuf);
  const topOut = parseIsobmffBoxTree(outBytes, 0, outBytes.length, 0);

  assert.deepEqual(topOut.map((b) => b.type), ['ftyp', 'moov', 'mdat']);
  const forgedMdatBox = topOut[2];
  // Exact mdat bytes must remain untouched
  assert.deepEqual(
    Array.from(outBytes.subarray(forgedMdatBox.offset + 8, forgedMdatBox.offset + forgedMdatBox.size)),
    Array.from(rawFrameBytes)
  );

  // Verify stco chunk offset points strictly to new mdat payload start (forgedMdatBox.offset + 8)
  const forgedMoovPayload = outBytes.subarray(topOut[1].payloadStart, topOut[1].payloadEnd);
  const forgedMoovKids = parseIsobmffBoxTree(forgedMoovPayload, 0, forgedMoovPayload.length, 0);
  const fTrakPayload = forgedMoovPayload.subarray(forgedMoovKids[1].payloadStart, forgedMoovKids[1].payloadEnd);
  const fTrakKids = parseIsobmffBoxTree(fTrakPayload, 0, fTrakPayload.length, 0);
  const fMdiaPayload = fTrakPayload.subarray(fTrakKids[1].payloadStart, fTrakKids[1].payloadEnd);
  const fMdiaKids = parseIsobmffBoxTree(fMdiaPayload, 0, fMdiaPayload.length, 0);
  const fMinfPayload = fMdiaPayload.subarray(fMdiaKids[2].payloadStart, fMdiaKids[2].payloadEnd);
  const fMinfKids = parseIsobmffBoxTree(fMinfPayload, 0, fMinfPayload.length, 0);
  const fStblPayload = fMinfPayload.subarray(fMinfKids[0].payloadStart, fMinfKids[0].payloadEnd);
  const fStblKids = parseIsobmffBoxTree(fStblPayload, 0, fStblPayload.length, 0);
  const fStco = fStblKids.find((n) => n.type === 'stco');
  const shiftedChunkOffset = new DataView(fStblPayload.buffer, fStblPayload.byteOffset + fStco.payloadStart + 8, 4).getUint32(0, false);
  assert.equal(shiftedChunkOffset, forgedMdatBox.offset + 8);

  assert.equal(forgedResult.actualMeta.width, 2160);
  assert.equal(forgedResult.actualMeta.height, 3840);
  assert.equal(forgedResult.actualMeta.rotationDegrees, 90);
  assert.equal(forgedResult.actualMeta.videoBitrateBps, 80_000_000);

  const nonFastForge = await forgeIsobmffStream({ file: inputFile, fastStart: false });
  assert.equal(nonFastForge.fastStartPlaced, false);
  assert.equal(nonFastForge.offsetDelta, 0);
});

test('main-world-hook.js executes [HANDSHAKE], [FLUSH], and [BRIDGE & TUNNEL] FormData restoration reliably', async () => {
  const hookCode = readFileSync(path.join(ROOT_DIR, 'extension/src/main-world-hook.js'), 'utf8');
  const dispatched = {};
  const winListeners = {};
  const terminatedWorkers = [];
  const fetchCalls = [];

  class MockFormData {
    constructor() { this._entries = []; }
    append(k, v, name) { this._entries.push([k, v, name]); }
    *entries() { for (const [k, v] of this._entries) yield [k, v]; }
  }
  class MockWorker {
    constructor(url, opts) { this.url = url; this.opts = opts; }
    terminate() { terminatedWorkers.push(this.url); }
  }

  const sandbox = {
    location: { origin: 'https://www.tiktok.com', href: 'https://www.tiktok.com/tiktokstudio/upload', pathname: '/tiktokstudio/upload' },
    history: { pushState: () => {}, replaceState: () => {} },
    document: { querySelectorAll: () => [] },
    HTMLInputElement: class {},
    XMLHttpRequest: class {},
    Blob,
    File,
    FormData: MockFormData,
    URL: { createObjectURL: () => 'blob:https://www.tiktok.com/123', revokeObjectURL: () => {} },
    Worker: MockWorker,
    DOMException,
    CustomEvent: class CustomEvent { constructor(type, opts) { this.type = type; this.detail = opts?.detail; } },
    setTimeout,
    clearTimeout,
    fetch: async (url, init) => {
      fetchCalls.push({ url, init });
      return { ok: true, status: 200 };
    },
    window: null
  };
  sandbox.window = sandbox;
  sandbox.window.addEventListener = (ev, fn) => { (winListeners[ev] ||= []).push(fn); };
  sandbox.window.dispatchEvent = (ev) => { (dispatched[ev.type] ||= []).push(ev.detail); };

  vm.runInNewContext(hookCode, sandbox);

  // 1. Verify [HANDSHAKE & EXECUTE]
  winListeners['tmx-handshake-init']?.forEach((fn) => fn({
    detail: { nonce: 'nonce_abc123', rawTunnelArmed: true, blockCompressionWorkers: true }
  }));
  assert.equal(dispatched['tmx-handshake-ack'][0].verified, true);
  assert.equal(dispatched['tmx-handshake-ack'][0]._tmxNonce, 'nonce_abc123');

  // 2. Spawn compression worker & verify [FLUSH] terminates it
  new sandbox.window.Worker('https://www.tiktok.com/static/ffmpeg-worker.js', { name: 'transcode' });
  winListeners['tmx-flush-request']?.forEach((fn) => fn({ detail: {} }));
  await new Promise((r) => setTimeout(r, 15));
  assert.equal(terminatedWorkers.length, 1);
  assert.equal(dispatched['tmx-flush-completed'][0].terminatedWorkers, 1);

  // 3. Register verified 10 KB raw File and send shrunk 2 KB FormData File through hooked fetch()
  const rawFile = new File([new Uint8Array(10_000)], 'master_4k.mp4', { type: 'video/mp4' });
  winListeners['tmx-register-raw-tunnel']?.forEach((fn) => fn({ detail: { file: rawFile, clearFirst: true } }));

  const shrunkFile = new File([new Uint8Array(2_000)], 'master_4k.mp4', { type: 'video/mp4' });
  const fd = new MockFormData();
  fd.append('file', shrunkFile);

  await sandbox.window.fetch('https://open-upload.tiktokapis.com/upload?token=sec', { method: 'POST', body: fd });
  assert.equal(dispatched['tmx-compression-intercepted'][0].swapped, true);
  assert.equal(dispatched['tmx-compression-intercepted'][0].restoredBytes, 10_000);
  const uploadedEntries = Array.from(fetchCalls[0].init.body.entries());
  assert.equal(uploadedEntries[0][1].size, 10_000);
});

test('AV1/VP9/ASC codec config records, sample-table extractor, fMP4 moof parser, privacy sanitizer, and ReadableStream work accurately', async () => {
  // 1. LEB128 + AudioSpecificConfig roundtrip
  const leb = readLeb128(new Uint8Array([0x80, 0x01]));
  assert.equal(leb.value, 128);
  assert.equal(leb.bytesRead, 2);

  const asc = buildAudioSpecificConfig({ audioObjectType: 2, sampleRate: 44100, channels: 2 });
  const parsedAsc = parseAudioSpecificConfig(asc);
  assert.equal(parsedAsc.audioObjectType, 2);
  assert.equal(parsedAsc.sampleRate, 44100);
  assert.equal(parsedAsc.channels, 2);

  // 2. AV1 reduced-still-picture Sequence Header OBU + av1C + Mp4Muxer + extractMp4TrackSamplesMetadata
  // Bitstream: seq_profile=0(3), still=1(1), reduced=1(1), level=13(5)=01101, w_bits_m1=11(4)=1011, h_bits_m1=11(4)=1011, w-1=1919(12), h-1=1079(12), ...
  const av1SeqBits = [
    '000', '1', '1', '01101',
    '1011', '1011',
    (1919).toString(2).padStart(12, '0'),
    (1079).toString(2).padStart(12, '0'),
    '000', // sb/filter/edge
    '0', '0', '0', // superres/cdef/restoration
    '0', // high_bitdepth
    '0', // mono
    '0', // color_desc
    '0', // color_range
    '00' // chroma sample pos
  ].join('');
  const av1SeqBytes = new Uint8Array(Math.ceil(av1SeqBits.length / 8));
  for (let i = 0; i < av1SeqBits.length; i++) {
    if (av1SeqBits[i] === '1') av1SeqBytes[i >> 3] |= (1 << (7 - (i & 7)));
  }
  const obuPacket = concatBytes(new Uint8Array([(1 << 3) | 2, av1SeqBytes.length]), av1SeqBytes);
  const obus = splitAv1Obus(obuPacket);
  assert.equal(obus.length, 1);
  assert.equal(obus[0].obuType, 1);
  const parsedSeq = parseAv1SequenceHeaderObu(obus[0].payload);
  assert.equal(parsedSeq.width, 1920);
  assert.equal(parsedSeq.height, 1080);

  const av1c = buildAv1CodecConfigRecord(parsedSeq, obuPacket);
  assert.equal(av1c[0], 0x81);
  const vpcc = buildVp9CodecConfigRecord({ profile: 0, level: 51, bitDepth: 8 });
  assert.equal(vpcc.length, 8);

  const muxAv1 = new Mp4Muxer({ width: 1920, height: 1080, fps: 120, codec: 'av1', hasAudio: true, audioSampleRate: 44100 });
  muxAv1.addVideoChunk(obuPacket, { isKey: true, ctsOffsetUs: 0 });
  muxAv1.addVideoChunk(new Uint8Array([0x32, 0x02, 0xaa, 0xbb]), { isKey: false, ctsOffsetUs: 8333 });
  muxAv1.addAudioChunk(new Uint8Array([0x21, 0x10, 0x05]), { decoderConfig: { description: asc } });
  const av1Out = muxAv1.finalizeToBlobParts();
  const av1File = new File(av1Out.parts, 'clip_av1.mp4', { type: 'video/mp4' });
  const extracted = await extractMp4TrackSamplesMetadata(av1File);
  assert.equal(extracted.videoTrack.sampleEntryType, 'av01');
  assert.equal(extracted.videoTrack.width, 1920);
  assert.equal(extracted.videoTrack.height, 1080);
  assert.equal(extracted.videoTrack.samples.length, 2);
  assert.equal(extracted.videoTrack.samples[0].isKey, true);
  assert.equal(extracted.videoTrack.samples[1].isKey, false);

  // 3. ReadableStream chunking
  const stream = createForgedMp4ReadableStream(av1Out.parts, 1024);
  const reader = stream.getReader();
  let totalStreamBytes = 0;
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    totalStreamBytes += value.byteLength;
  }
  assert.equal(totalStreamBytes, av1File.size);

  // 4. sanitizePrivacyUdtaAtoms + parseMoofSegments
  const udtaBox = makeBox('udta', new TextEncoder().encode('gps_location'));
  const mvhdBox = makeBox('mvhd', new Uint8Array(96));
  const moovWithUdtaPayload = concatBytes(mvhdBox, udtaBox);
  const moovChildren = parseIsobmffBoxTree(moovWithUdtaPayload, 0, moovWithUdtaPayload.length, 0);
  const cleaned = sanitizePrivacyUdtaAtoms(moovChildren, moovWithUdtaPayload);
  assert.equal(cleaned.removedCount, 1);

  const tfhd = makeBox('tfhd', new Uint8Array([0, 0, 0, 0, 0, 0, 0, 1]));
  const tfdt = makeBox('tfdt', new Uint8Array([0, 0, 0, 0, 0, 0, 0x10, 0x00]));
  const trunPayload = new Uint8Array(16);
  const trunView = new DataView(trunPayload.buffer);
  trunPayload[2] = 0x03; // sample duration + size flags (0x000300)
  trunView.setUint32(4, 1, false);
  trunView.setUint32(8, 3000, false);
  trunView.setUint32(12, 512, false);
  const trun = makeBox('trun', trunPayload);
  const moof = makeBox('moof', makeBox('traf', concatBytes(tfhd, tfdt, trun)));
  const segs = parseMoofSegments(moof, 0);
  assert.equal(segs.length, 1);
  assert.equal(segs[0].trackId, 1);
  assert.equal(segs[0].baseDecodeTime, 4096);
  assert.equal(segs[0].samples[0].size, 512);
});

test('Pure-JS FLV, MPEG-TS, MKV (EBML), and AVI demuxers remux losslessly to +faststart MP4', async () => {
  // Valid 1920x1080 AVC SPS + PPS + IDR
  const sps = new Uint8Array([0x67, 0x42, 0xc0, 0x28, 0xd9, 0x00, 0x78, 0x02, 0x27, 0xe5, 0x9a, 0x80, 0x80, 0x80, 0xa0]);
  const pps = new Uint8Array([0x68, 0xce, 0x38, 0x80]);
  const idr = new Uint8Array([0x65, 0x88, 0x84, 0x21, 0xaa, 0xbb]);

  const avcC = new Uint8Array([
    1, 66, 0xc0, 40, 0xff, 0xe1,
    0, sps.length, ...sps,
    1, 0, pps.length, ...pps
  ]);
  const avccSample = concatBytes(new Uint8Array([0, 0, 0, idr.length]), idr);
  const annexBSample = concatBytes(
    new Uint8Array([0, 0, 0, 1]), sps,
    new Uint8Array([0, 0, 0, 1]), pps,
    new Uint8Array([0, 0, 0, 1]), idr
  );

  // Build valid ADTS AAC frame (48000Hz = idx 3, 2ch, protectionAbsent=1 -> 7 byte header + 4 bytes payload = 11 bytes)
  const adtsFrameLen = 11;
  const adtsFrame = new Uint8Array([
    0xff, 0xf1,
    (1 << 6) | (3 << 2) | 0,
    (2 << 6) | ((adtsFrameLen >>> 11) & 0x03),
    (adtsFrameLen >>> 3) & 0xff,
    ((adtsFrameLen & 0x07) << 5) | 0x1f,
    0xfc,
    0x21, 0x10, 0x05, 0x00
  ]);
  const adtsParsed = splitAdtsAacFrames(adtsFrame);
  assert.equal(adtsParsed.frames.length, 1);
  assert.equal(adtsParsed.sampleRate, 48000);
  assert.equal(adtsParsed.channels, 2);

  // 1. Synthetic FLV (Header + AVC seq header + AVC video tag + AAC config + AAC frame)
  const makeFlvTag = (type, tsMs, payload) => {
    const buf = new Uint8Array(11 + payload.length + 4);
    buf[0] = type;
    buf[1] = (payload.length >>> 16) & 0xff;
    buf[2] = (payload.length >>> 8) & 0xff;
    buf[3] = payload.length & 0xff;
    buf[4] = (tsMs >>> 16) & 0xff;
    buf[5] = (tsMs >>> 8) & 0xff;
    buf[6] = tsMs & 0xff;
    buf[7] = (tsMs >>> 24) & 0xff;
    buf.set(payload, 11);
    new DataView(buf.buffer).setUint32(11 + payload.length, 11 + payload.length, false);
    return buf;
  };
  const flvHeader = new Uint8Array([0x46, 0x4c, 0x56, 0x01, 0x05, 0, 0, 0, 9, 0, 0, 0, 0]);
  const flvBytes = concatBytes(
    flvHeader,
    makeFlvTag(9, 0, concatBytes(new Uint8Array([0x17, 0x00, 0, 0, 0]), avcC)),
    makeFlvTag(9, 0, concatBytes(new Uint8Array([0x17, 0x01, 0, 0, 0]), avccSample)),
    makeFlvTag(9, 16, concatBytes(new Uint8Array([0x27, 0x01, 0, 0, 0]), avccSample)),
    makeFlvTag(8, 0, concatBytes(new Uint8Array([0xaf, 0x00]), adtsParsed.audioSpecificConfig)),
    makeFlvTag(8, 0, concatBytes(new Uint8Array([0xaf, 0x01]), adtsParsed.frames[0]))
  );
  const flvFile = new File([flvBytes], 'stream.flv', { type: 'video/x-flv' });
  const flvOut = await executeContainerBypassRemuxPipeline({ file: flvFile, targetBitrateMbps: 50 });
  assert.equal(flvOut.demuxer, 'pure-js-flv-remux');
  assert.equal(flvOut.actualMeta.width, 1920);
  assert.equal(flvOut.actualMeta.height, 1080);

  // 2. Synthetic MPEG-TS (PAT -> PMT -> Video PES + Audio PES)
  const makeTsPkt = (pid, pusi, payload) => {
    const pkt = new Uint8Array(188).fill(0xff);
    pkt[0] = 0x47;
    pkt[1] = (pusi ? 0x40 : 0x00) | ((pid >>> 8) & 0x1f);
    pkt[2] = pid & 0xff;
    pkt[3] = 0x10;
    pkt.set(payload, 4);
    return pkt;
  };
  const patPayload = new Uint8Array([0, 0x00, 0xb0, 13, 0, 1, 0xc1, 0, 0, 0, 1, 0xe1, 0x00, 0, 0, 0, 0]);
  const pmtPayload = new Uint8Array([
    0, 0x02, 0xb0, 23, 0, 1, 0xc1, 0, 0, 0xe1, 0x01, 0xf0, 0,
    0x1b, 0xe1, 0x01, 0xf0, 0,
    0x0f, 0xe1, 0x02, 0xf0, 0,
    0, 0, 0, 0
  ]);
  const makePes = (streamId, pts90, es) => {
    const b0 = ((pts90 >>> 30) & 0x07) << 1 | 0x21;
    const b1 = (pts90 >>> 22) & 0xff;
    const b2 = (((pts90 >>> 15) & 0x7f) << 1) | 0x01;
    const b3 = (pts90 >>> 7) & 0xff;
    const b4 = ((pts90 & 0x7f) << 1) | 0x01;
    return concatBytes(new Uint8Array([0, 0, 1, streamId, 0, 0, 0x80, 0x80, 5, b0, b1, b2, b3, b4]), es);
  };
  const tsBytes = concatBytes(
    makeTsPkt(0x0000, true, patPayload),
    makeTsPkt(0x0100, true, pmtPayload),
    makeTsPkt(0x0101, true, makePes(0xe0, 90000, annexBSample)),
    makeTsPkt(0x0101, true, makePes(0xe0, 90750, annexBSample)), // 120 FPS (750 ticks @ 90kHz)
    makeTsPkt(0x0102, true, makePes(0xc0, 90000, adtsFrame))
  );
  const tsFile = new File([tsBytes], 'clip.ts', { type: 'video/mp2t' });
  const tsOut = await executeContainerBypassRemuxPipeline({ file: tsFile });
  assert.equal(tsOut.demuxer, 'pure-js-mpegts-remux');
  assert.equal(tsOut.actualMeta.fps, 120);
  assert.equal(tsOut.actualMeta.audioPresent, true);

  // 3. Synthetic MKV (EBML)
  const ebmlElem = (idBytes, payloadBytes) => {
    const len = payloadBytes.length;
    const szBytes = len < 127 ? new Uint8Array([0x80 | len]) : new Uint8Array([0x40 | (len >>> 8), len & 0xff]);
    return concatBytes(new Uint8Array(idBytes), szBytes, payloadBytes);
  };
  const ebmlHeader = ebmlElem([0x1a, 0x45, 0xdf, 0xa3], new Uint8Array([0x42, 0x86, 0x81, 0x01]));
  const tracks = ebmlElem([0x16, 0x54, 0xae, 0x6b], ebmlElem([0xae], concatBytes(
    ebmlElem([0xd7], new Uint8Array([1])),
    ebmlElem([0x83], new Uint8Array([1])),
    ebmlElem([0x86], new TextEncoder().encode('V_MPEG4/ISO/AVC')),
    ebmlElem([0x63, 0xa2], avcC),
    ebmlElem([0xe0], concatBytes(
      ebmlElem([0xb0], new Uint8Array([0x07, 0x80])), // 1920
      ebmlElem([0xba], new Uint8Array([0x04, 0x38]))  // 1080
    ))
  )));
  const simpleBlock0 = ebmlElem([0xa3], concatBytes(new Uint8Array([0x81, 0, 0, 0x80]), avccSample));
  const simpleBlock1 = ebmlElem([0xa3], concatBytes(new Uint8Array([0x81, 0, 16, 0x00]), avccSample));
  const cluster = ebmlElem([0x1f, 0x43, 0xb6, 0x75], concatBytes(ebmlElem([0xe7], new Uint8Array([0])), simpleBlock0, simpleBlock1));
  const mkvBytes = concatBytes(ebmlHeader, ebmlElem([0x18, 0x53, 0x80, 0x67], concatBytes(tracks, cluster)));
  const mkvOut = await demuxEbmlToMp4(new File([mkvBytes], 'clip.mkv', { type: 'video/x-matroska' }));
  assert.equal(mkvOut.demuxer, 'pure-js-ebml-remux');

  // 4. Synthetic AVI (RIFF/AVI with avih + strf H264 + 00dc Annex-B frame)
  const makeRiffChunk = (fourcc, data) => {
    const pad = data.length & 1;
    const out = new Uint8Array(8 + data.length + pad);
    out.set(new TextEncoder().encode(fourcc), 0);
    new DataView(out.buffer).setUint32(4, data.length, true);
    out.set(data, 8);
    return out;
  };
  const avih = new Uint8Array(56);
  const avihView = new DataView(avih.buffer);
  avihView.setUint32(0, 8333, true); // 120fps
  avihView.setUint32(32, 1920, true);
  avihView.setUint32(36, 1080, true);
  const strf = new Uint8Array(40);
  strf.set(new TextEncoder().encode('H264'), 16);
  const aviBody = concatBytes(
    new TextEncoder().encode('AVI '),
    makeRiffChunk('avih', avih),
    makeRiffChunk('strf', strf),
    makeRiffChunk('00dc', annexBSample)
  );
  const aviOut = await demuxAviToMp4(new File([makeRiffChunk('RIFF', aviBody)], 'clip.avi', { type: 'video/x-msvideo' }));
  assert.equal(aviOut.demuxer, 'pure-js-avi-remux');
  const aviCheckBuf = await aviOut.outputFile.arrayBuffer();
  const aviBoxes = parseIsobmffBoxTree(new Uint8Array(aviCheckBuf), 0, aviCheckBuf.byteLength, 0);
  assert.ok(aviBoxes.findIndex((b) => b.type === 'moov') < aviBoxes.findIndex((b) => b.type === 'mdat'));
});

test('Upgraded main-world-hook.js supports FormData.append swap, Request fetch body, SharedWorker block, and wire-slice coverage', async () => {
  const hookCode = readFileSync(path.join(ROOT_DIR, 'extension/src/main-world-hook.js'), 'utf8');
  const dispatched = {};
  const winListeners = {};
  const fetchCalls = [];

  class MockFormData {
    constructor() { this._entries = []; }
    append(k, v, name) { this._entries.push([k, v, name]); }
    set(k, v, name) { this._entries.push([k, v, name]); }
    *entries() { for (const [k, v] of this._entries) yield [k, v]; }
  }
  class MockWorker {
    constructor(url, opts) { this.url = url; this.opts = opts; }
    terminate() {}
  }

  const sandbox = {
    location: { origin: 'https://www.tiktok.com', href: 'https://www.tiktok.com/tiktokstudio/upload', pathname: '/tiktokstudio/upload' },
    history: { pushState: () => {}, replaceState: () => {} },
    document: { querySelectorAll: () => [] },
    HTMLInputElement: class {},
    XMLHttpRequest: class {},
    Blob,
    File,
    FormData: MockFormData,
    Headers: globalThis.Headers,
    Request: globalThis.Request,
    URL: { createObjectURL: () => 'blob:https://www.tiktok.com/123', revokeObjectURL: () => {} },
    Worker: MockWorker,
    SharedWorker: MockWorker,
    DOMException,
    CustomEvent: class CustomEvent { constructor(type, opts) { this.type = type; this.detail = opts?.detail; } },
    setTimeout,
    clearTimeout,
    fetch: async (input, init) => {
      fetchCalls.push({ input, init });
      return { ok: true, status: 200 };
    },
    window: null
  };
  sandbox.window = sandbox;
  sandbox.window.addEventListener = (ev, fn) => { (winListeners[ev] ||= []).push(fn); };
  sandbox.window.dispatchEvent = (ev) => { (dispatched[ev.type] ||= []).push(ev.detail); };

  vm.runInNewContext(hookCode, sandbox);

  const rawFile = new File([new Uint8Array(10_000)], 'master_8k.mp4', { type: 'video/mp4' });
  winListeners['tmx-register-raw-tunnel']?.forEach((fn) => fn({ detail: { file: rawFile, clearFirst: true } }));

  // 1. SharedWorker compression blocking
  assert.throws(() => new sandbox.window.SharedWorker('https://www.tiktok.com/compress-worker.js'), /TMX Raw Tunnel Guard/);

  // 2. FormData.prototype.append early swap when shrunk Blob appended
  const shrunk = new File([new Uint8Array(1_500)], 'master_8k.mp4', { type: 'video/mp4' });
  const fd = new MockFormData();
  fd.append('file', shrunk, 'master_8k.mp4');
  assert.equal(Array.from(fd.entries())[0][1].size, 10_000);

  // 3. Slice range coverage tracking & probe status
  rawFile.slice(0, 4000);
  rawFile.slice(3000, 10000); // overlapping -> merged = [0, 10000] = 100%
  winListeners['tmx-probe-hooks-status']?.forEach((fn) => fn());
  const report = dispatched['tmx-hooks-status-report'][0];
  assert.equal(report.coverage.overallPct, 100);
  assert.equal(report.swappedPayloads, 1);
  assert.equal(report.hooksActive.formData, true);
  assert.equal(report.hooksActive.sharedWorker, true);
});

test('android-bridge-client validates loopback URLs, pulls streamed files with SHA-256 verify, and posts feedback', async () => {
  assert.throws(() => parseAndroidBridgeUrl('https://evil.example.com:18765/?token=abc'), /127\.0\.0\.1 or localhost/);
  assert.throws(() => parseAndroidBridgeUrl('http://192.168.1.25:18765/?token=abc'), /127\.0\.0\.1 or localhost/);
  assert.equal(sanitizeBridgeUrlForDisplay('http://127.0.0.1:18765/?token=deadbeef'), 'http://127.0.0.1:18765/?token=[REDACTED]');

  const sampleBytes = new Uint8Array([1, 2, 3, 4, 5, 6, 7, 8]);
  const sampleSha = await computeSha256Hex(sampleBytes);
  const postedBodies = [];

  const mockFetch = async (url, init = {}) => {
    if (url.endsWith('/tmx/health')) {
      return { ok: true, status: 200, json: async () => ({ ok: true, serverReady: true, port: 18765 }) };
    }
    if (url.includes('/tmx/manifest')) {
      assert.equal(init.headers?.Authorization, 'Bearer tok123');
      return {
        ok: true,
        status: 200,
        json: async () => ({
          ok: true,
          bridgeProtocol: 'tmx-handoff-v2',
          hasMedia: true,
          fileName: 'portrait_master.mp4',
          mimeType: 'video/mp4',
          byteLength: sampleBytes.length,
          sha256: sampleSha
        })
      };
    }
    if (url.includes('/tmx/video')) {
      return {
        ok: true,
        status: 200,
        arrayBuffer: async () => sampleBytes.buffer.slice(0)
      };
    }
    if (url.includes('/tmx/feedback')) {
      postedBodies.push(JSON.parse(init.body));
      return { ok: true, status: 200, json: async () => ({ ok: true, recorded: true }) };
    }
    return { ok: false, status: 404 };
  };

  const probe = await probeAndroidBridge({ rawUrl: 'http://127.0.0.1:18765/?token=tok123', fetchImpl: mockFetch });
  assert.equal(probe.manifest.hasMedia, true);

  const pulled = await pullVideoFromAndroidBridge({ rawUrl: 'http://127.0.0.1:18765/?token=tok123', fetchImpl: mockFetch });
  assert.equal(pulled.file.name, 'portrait_master.mp4');
  assert.equal(pulled.file.size, sampleBytes.length);
  assert.equal(pulled.verification.shaMatch, true);

  const fbRes = await postFeedbackToAndroidBridge({
    rawUrl: 'http://127.0.0.1:18765/?token=tok123',
    feedback: { route: '/tiktokstudio/content', eventType: 'BELOW_1080P_FLAGGED', width: 720, height: 1280 },
    fetchImpl: mockFetch
  });
  assert.equal(fbRes.ok, true);
  assert.equal(postedBodies[0].eventType, 'BELOW_1080P_FLAGGED');
});

test('Auto orientation presets prevent portrait/landscape stretching in WebCodecs & FFmpeg planners', () => {
  assert.equal(detectOrientationLabel(1080, 1920), 'portrait');
  assert.equal(detectOrientationLabel(1920, 1080), 'landscape');
  assert.deepEqual(resolveTargetDimensions('auto_4k', 720, 1280), { width: 2160, height: 3840 });
  assert.deepEqual(resolveTargetDimensions('auto_4k', 1280, 720), { width: 3840, height: 2160 });
  assert.deepEqual(resolveTargetDimensions('auto_1080p', 1280, 720), { width: 1920, height: 1080 });

  const portraitRotArgs = buildFfmpegArguments(
    PROCESSING_MODES.CUSTOM,
    { width: 1920, height: 1080, rotationDegrees: 90, fps: 60 },
    { resolution: 'auto_4k', fps: 120, bitrateMbps: 80, codec: 'h264', container: 'mp4' }
  );
  assert.ok(portraitRotArgs.some((a) => a.includes('scale=2160:3840:')));

  const landscapeArgs = buildFfmpegArguments(
    PROCESSING_MODES.CUSTOM,
    { width: 1920, height: 1080, rotationDegrees: 0, fps: 60 },
    { resolution: 'auto_4k', fps: 120, bitrateMbps: 80, codec: 'h264', container: 'mp4' }
  );
  assert.ok(landscapeArgs.some((a) => a.includes('scale=3840:2160:')));
});

test('content-tiktok.js inspects /tiktokstudio/content without upload theme and enforces Post gate on /tiktokstudio/upload', async () => {
  const code = readFileSync(path.join(ROOT_DIR, 'extension/src/content-tiktok.js'), 'utf8');

  class FakeEl {
    constructor(tag) {
      this.tagName = tag.toUpperCase();
      this.attributes = {};
      this.children = [];
      this.shadowRoot = null;
      this.id = '';
      this.style = {};
      this.disabled = false;
      this.textContent = '';
      this.listeners = {};
      this.parentElement = null;
    }
    setAttribute(k, v) {
      this.attributes[k] = v;
      if (k === 'id') this.id = v;
    }
    getAttribute(k) { return this.attributes[k] ?? null; }
    removeAttribute(k) { delete this.attributes[k]; }
    appendChild(child) { child.parentElement = this; this.children.push(child); return child; }
    remove() { this.removed = true; }
    attachShadow() {
      const root = new FakeEl('shadow-root');
      root.innerHTML = '';
      root.getElementById = () => null;
      root.querySelectorAll = () => [];
      this.shadowRoot = root;
      return root;
    }
    addEventListener(ev, fn) { (this.listeners[ev] ||= []).push(fn); }
    dispatchEvent() {}
    closest() { return null; }
    contains() { return false; }
  }

  const videoEl = new FakeEl('video');
  videoEl.videoWidth = 720;
  videoEl.videoHeight = 1280;
  videoEl.duration = 12.5;
  videoEl.parentElement = new FakeEl('div');

  const postBtn = new FakeEl('button');
  postBtn.textContent = 'Post';
  postBtn.setAttribute('data-e2e', 'post_video_button');

  const docEl = new FakeEl('html');
  const bodyEl = new FakeEl('body');
  const listeners = {};
  let onMessageFn = null;

  const locationObj = {
    hostname: 'www.tiktok.com',
    origin: 'https://www.tiktok.com',
    pathname: '/tiktokstudio/content',
    href: 'https://www.tiktok.com/tiktokstudio/content'
  };

  const sandbox = {
    location: locationObj,
    navigator: { userAgent: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) Chrome/126.0.0.0' },
    window: null,
    self: null,
    top: null,
    innerWidth: 1280,
    HTMLInputElement: FakeEl,
    Event: class Event { constructor(t, opts) { this.type = t; this.opts = opts; } },
    CustomEvent: class CustomEvent { constructor(t, opts) { this.type = t; this.detail = opts?.detail; } },
    DataTransfer: class DataTransfer { constructor() { this.items = { add() {} }; this.files = []; } },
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
        if (sel === 'video') return [videoEl];
        if (sel === 'button') return [postBtn];
        if (sel === '[data-tmx-post-gated="true"]') return postBtn.getAttribute('data-tmx-post-gated') === 'true' ? [postBtn] : [];
        return [];
      }
    },
    browser: {
      runtime: {
        getURL: (p) => `chrome-extension://id/${p}`,
        sendMessage: (_m, cb) => cb?.({ ok: true }),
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
  await new Promise((r) => setTimeout(r, 20));

  // On /tiktokstudio/content: must mount content inspector HUD without activating upload theme
  assert.equal(docEl.getAttribute('data-tmx-theme'), null);
  assert.equal(bodyEl.children.some((c) => c.id === 'tmx-content-inspector-hud'), true);

  let inspected = null;
  onMessageFn({ type: 'TMX_INSPECT_PUBLISHED_VIDEO' }, {}, (r) => { inspected = r; });
  assert.equal(inspected.found, true);
  assert.equal(inspected.below1080p, true);
  assert.equal(inspected.orientation, 'portrait');

  // Switch to /tiktokstudio/upload: Post button is held by local gate until file + upload finish
  locationObj.pathname = '/tiktokstudio/upload';
  locationObj.href = 'https://www.tiktok.com/tiktokstudio/upload';
  listeners['popstate']?.forEach((fn) => fn());
  await new Promise((r) => setTimeout(r, 25));

  assert.equal(postBtn.disabled, true);
  assert.equal(postBtn.getAttribute('data-tmx-post-gated'), 'true');

  // Navigate to /@creator: both content HUD and Post gate clean up
  locationObj.pathname = '/@creator';
  locationObj.href = 'https://www.tiktok.com/@creator';
  listeners['popstate']?.forEach((fn) => fn());
  await new Promise((r) => setTimeout(r, 20));

  assert.equal(postBtn.getAttribute('data-tmx-post-gated'), null);
  assert.equal(postBtn.disabled, false);
});

test('python-bridge v2.1 supports async /jobs polling, /probe, /presets, /remux, and sync /transcode fallback', async () => {
  const mp4Bytes = buildSyntheticMp4({ width: 2160, height: 3840, hdr: false });
  const inputFile = new File([mp4Bytes], 'clip.mkv', { type: 'video/x-matroska' });
  let pollCalls = 0;

  const mockFetch = async (url, init = {}) => {
    if (url.endsWith('/presets')) {
      return { ok: true, status: 200, json: async () => ({ presets: [{ id: 'anti720p', resolution: 'auto_4k', fps: 120 }] }) };
    }
    if (url.endsWith('/probe')) {
      return { ok: true, status: 200, json: async () => ({ ok: true, metadata: { width: 1080, height: 1920, fps: 60 } }) };
    }
    if (url.endsWith('/remux')) {
      return {
        ok: true,
        status: 200,
        headers: new Map([['X-TMX-Audit', JSON.stringify({ fastStart: true })]]),
        arrayBuffer: async () => mp4Bytes.buffer.slice(0)
      };
    }
    if (url.endsWith('/jobs') && init.method === 'POST') {
      assert.equal(init.headers?.Authorization, 'Bearer py_tok');
      return { ok: true, status: 202, json: async () => ({ ok: true, job: { jobId: 'job_99' } }) };
    }
    if (url.endsWith('/jobs/job_99')) {
      pollCalls += 1;
      if (pollCalls === 1) {
        return {
          ok: true,
          status: 200,
          json: async () => ({ job: { jobId: 'job_99', status: 'running', progress: { percent: 55, frame: 66, fps: 120 } } })
        };
      }
      return {
        ok: true,
        status: 200,
        json: async () => ({
          job: {
            jobId: 'job_99',
            status: 'completed',
            progress: { percent: 100 },
            handoff: { width: 2160, height: 3840 },
            audit: { passed: true }
          }
        })
      };
    }
    if (url.endsWith('/jobs/job_99/download')) {
      return { ok: true, status: 200, arrayBuffer: async () => mp4Bytes.buffer.slice(0) };
    }
    return { ok: false, status: 404 };
  };

  const presets = await fetchPythonPresets({ token: 'py_tok', fetchImpl: mockFetch });
  assert.equal(presets[0].id, 'anti720p');

  const probed = await probeMediaViaPythonCompanion({ file: inputFile, token: 'py_tok', fetchImpl: mockFetch });
  assert.equal(probed.width, 1080);

  const remuxed = await remuxViaPythonCompanion({ file: inputFile, token: 'py_tok', fetchImpl: mockFetch });
  assert.equal(remuxed.mode, 'lossless_remux');
  assert.equal(remuxed.serverAudit.fastStart, true);

  const progressUpdates = [];
  const res = await transcodeViaPythonCompanion({
    file: inputFile,
    resolution: 'auto_4k',
    fps: 120,
    bitrateMbps: 80,
    codec: 'h264',
    token: 'py_tok',
    pollIntervalMs: 5,
    onProgress: (p) => progressUpdates.push(p),
    fetchImpl: mockFetch
  });
  assert.equal(res.usedAsyncJobs, true);
  assert.equal(res.outputFile.size, mp4Bytes.byteLength);
  assert.ok(progressUpdates.some((p) => p.percent === 55));

  // Fallback to sync /transcode when /jobs returns 404
  const syncRes = await transcodeViaPythonCompanion({
    file: inputFile,
    resolution: '2160x3840',
    fps: 120,
    bitrateMbps: 60,
    fetchImpl: async (url) => {
      if (url.endsWith('/jobs')) return { ok: false, status: 404 };
      if (url.endsWith('/transcode')) {
        return {
          ok: true,
          status: 200,
          headers: new Map(),
          arrayBuffer: async () => mp4Bytes.buffer.slice(0)
        };
      }
      return { ok: false, status: 500 };
    }
  });
  assert.equal(syncRes.usedAsyncJobs, false);
  assert.equal(syncRes.outputFile.size, mp4Bytes.byteLength);
});

test('android-bridge-client fetches /tmx/device telemetry, /tmx/queue items, and pulls bounded HTTP Range windows', async () => {
  const fullPayload = new Uint8Array(64);
  for (let i = 0; i < fullPayload.length; i++) fullPayload[i] = (i * 11) & 0xff;
  const fullSha = await computeSha256Hex(fullPayload);
  const rangeHeadersSeen = [];

  const mockFetch = async (url, init = {}) => {
    if (url.includes('/tmx/health')) {
      return { ok: true, status: 200, json: async () => ({ ok: true, serverReady: true, port: 18765 }) };
    }
    if (url.includes('/tmx/manifest')) {
      return {
        ok: true,
        status: 200,
        json: async () => ({ ok: true, hasMedia: true, fileName: 'active.mp4', byteLength: 8 })
      };
    }
    if (url.includes('/tmx/device')) {
      return {
        ok: true,
        status: 200,
        json: async () => ({ ok: true, model: 'Pixel 9 Pro', soc: 'Tensor G4', thermalStatus: 'NOMINAL', hwEncodersCount: 6 })
      };
    }
    if (url.includes('/tmx/queue')) {
      return {
        ok: true,
        status: 200,
        json: async () => ({
          ok: true,
          items: [
            { id: 'item_4k', fileName: 'queued_4k.mp4', mimeType: 'video/mp4', byteLength: fullPayload.length, sha256: fullSha }
          ]
        })
      };
    }
    if (url.includes('/tmx/video') && url.includes('item=item_4k')) {
      const rangeHeader = init.headers?.Range || '';
      rangeHeadersSeen.push(rangeHeader);
      const m = /^bytes=(\d+)-(\d+)$/.exec(rangeHeader);
      const start = Number(m[1]);
      const end = Number(m[2]);
      return {
        ok: true,
        status: 206,
        arrayBuffer: async () => fullPayload.slice(start, end + 1).buffer
      };
    }
    return { ok: false, status: 404 };
  };

  const dev = await fetchAndroidDeviceTelemetry({ rawUrl: 'http://127.0.0.1:18765/?token=abc', fetchImpl: mockFetch });
  assert.equal(dev.model, 'Pixel 9 Pro');
  assert.equal(dev.hwEncodersCount, 6);

  const q = await fetchAndroidBridgeQueue({ rawUrl: 'http://127.0.0.1:18765/?token=abc', fetchImpl: mockFetch });
  assert.equal(q.items.length, 1);

  const pulled = await pullVideoFromAndroidBridge({
    rawUrl: 'http://127.0.0.1:18765/?token=abc',
    itemId: 'item_4k',
    chunkedRangeThresholdBytes: 10,
    rangeChunkSizeBytes: 24,
    fetchImpl: mockFetch
  });
  assert.deepEqual(rangeHeadersSeen, ['bytes=0-23', 'bytes=24-47', 'bytes=48-63']);
  assert.equal(pulled.file.name, 'queued_4k.mp4');
  assert.equal(pulled.verification.shaMatch, true);
});

test('FragmentedMp4Muxer generates MSE/DASH init+media segments and inspectIsobmffFastStartAndConsistency audits layout', async () => {
  const fmp4 = new FragmentedMp4Muxer({ width: 2160, height: 3840, fps: 120, codec: 'hevc' });
  const initSeg = fmp4.buildInitSegment();
  const initBoxes = parseIsobmffBoxTree(initSeg, 0, initSeg.length, 0);
  assert.deepEqual(initBoxes.map((b) => b.type), ['ftyp', 'moov']);
  const moovKids = parseIsobmffBoxTree(
    initSeg.subarray(initBoxes[1].payloadStart, initBoxes[1].payloadEnd),
    0,
    initBoxes[1].payloadEnd - initBoxes[1].payloadStart,
    0
  );
  assert.ok(moovKids.some((k) => k.type === 'mvex'));

  fmp4.pushVideoSample(new Uint8Array(512), { isKey: true });
  fmp4.pushVideoSample(new Uint8Array(256), { isKey: false });
  const mediaSeg = fmp4.flushMediaSegment();
  const parsedMoof = parseMoofSegments(mediaSeg, 0);
  assert.equal(parsedMoof.length, 1);
  assert.equal(parsedMoof[0].samples.length, 2);
  assert.equal(parsedMoof[0].samples[0].size, 512);
  assert.equal(parsedMoof[0].samples[1].size, 256);

  const goodMp4 = new Mp4Muxer({ width: 1080, height: 1920, fps: 60, codec: 'h264' });
  goodMp4.addVideoChunk(new Uint8Array(1024), { isKey: true });
  const goodOut = goodMp4.finalize();
  const auditGood = await inspectIsobmffFastStartAndConsistency(new File([goodOut.bytes], 'good.mp4', { type: 'video/mp4' }));
  assert.equal(auditGood.validIsobmff, true);
  assert.equal(auditGood.fastStart, true);
  assert.equal(auditGood.issues.length, 0);

  // Trailing moov (non-faststart) should be flagged
  const ftyp = makeBox('ftyp', new TextEncoder().encode('isom\x00\x00\x02\x00isom'));
  const mdat = makeBox('mdat', new Uint8Array(64));
  const moovSrc = buildSyntheticMp4({ hdr: false });
  const moovBoxNode = parseIsobmffBoxTree(moovSrc, 0, moovSrc.length, 0)[1];
  const trailingBytes = concatBytes(ftyp, mdat, moovSrc.subarray(moovBoxNode.offset, moovBoxNode.offset + moovBoxNode.size));
  const auditBad = await inspectIsobmffFastStartAndConsistency(new File([trailingBytes], 'late.mp4', { type: 'video/mp4' }));
  assert.equal(auditBad.fastStart, false);
  assert.ok(auditBad.issues.some((i) => /\+faststart missing/i.test(i)));
});

test('content-tiktok.js measures aspect ratio & bitrate on /tiktokstudio/content and exports CSV/JSON reports', async () => {
  const code = readFileSync(path.join(ROOT_DIR, 'extension/src/content-tiktok.js'), 'utf8');
  class FakeEl {
    constructor(tag) {
      this.tagName = tag.toUpperCase();
      this.attributes = {};
      this.children = [];
      this.id = '';
      this.style = {};
      this.listeners = {};
      this.parentElement = null;
    }
    setAttribute(k, v) { this.attributes[k] = v; if (k === 'id') this.id = v; }
    getAttribute(k) { return this.attributes[k] ?? null; }
    removeAttribute(k) { delete this.attributes[k]; }
    appendChild(c) { this.children.push(c); return c; }
    remove() {}
    attachShadow() {
      const root = new FakeEl('shadow-root');
      root.getElementById = () => null;
      root.querySelectorAll = () => [];
      return root;
    }
    addEventListener(ev, fn) { (this.listeners[ev] ||= []).push(fn); }
    click() {}
  }

  const videoEl = new FakeEl('video');
  videoEl.videoWidth = 1080;
  videoEl.videoHeight = 1920;
  videoEl.duration = 10;
  videoEl.currentSrc = 'https://v16-webapp.tiktok.com/video/tos/clip.mp4?a=1';
  videoEl.parentElement = new FakeEl('div');

  let onMessageFn = null;
  const sandbox = {
    location: { hostname: 'www.tiktok.com', origin: 'https://www.tiktok.com', pathname: '/tiktokstudio/content', href: 'https://www.tiktok.com/tiktokstudio/content' },
    navigator: { userAgent: 'Mozilla/5.0 Chrome/126.0.0.0' },
    innerWidth: 1280,
    Blob,
    URL: class MockURL extends URL {
      static createObjectURL() { return 'blob:mock'; }
      static revokeObjectURL() {}
    },
    performance: { getEntriesByType: () => [{ name: 'https://v16-webapp.tiktok.com/video/tos/clip.mp4', transferSize: 5_000_000 }] },
    HTMLInputElement: FakeEl,
    Event: class Event { constructor(t) { this.type = t; } },
    CustomEvent: class CustomEvent { constructor(t, o) { this.type = t; this.detail = o?.detail; } },
    MutationObserver: class { observe() {} },
    setTimeout,
    clearTimeout,
    setInterval: () => 1,
    document: {
      readyState: 'complete',
      documentElement: new FakeEl('html'),
      head: new FakeEl('head'),
      body: new FakeEl('body'),
      getElementById: () => null,
      createElement: (t) => new FakeEl(t),
      addEventListener: () => {},
      querySelector: () => null,
      querySelectorAll: (sel) => (sel === 'video' ? [videoEl] : [])
    },
    browser: {
      runtime: {
        getURL: (p) => `chrome-extension://id/${p}`,
        sendMessage: (_m, cb) => cb?.({ ok: true }),
        onMessage: { addListener: (fn) => { onMessageFn = fn; } }
      },
      storage: { local: { get: (_k, cb) => cb?.({}) } }
    }
  };
  sandbox.window = sandbox;
  sandbox.self = sandbox;
  sandbox.top = sandbox;
  sandbox.window.addEventListener = () => {};

  vm.runInNewContext(code, sandbox);
  await new Promise((r) => setTimeout(r, 20));

  let insp = null;
  onMessageFn({ type: 'TMX_INSPECT_PUBLISHED_VIDEO' }, {}, (r) => { insp = r; });
  assert.equal(insp.aspectRatio, '9:16');
  assert.equal(insp.estimatedBitrateMbps, 4);
  assert.equal(insp.below1080p, false);

  let csvRes = null;
  onMessageFn({ type: 'TMX_EXPORT_CONTENT_SCAN', format: 'csv' }, {}, (r) => { csvRes = r; });
  assert.equal(csvRes.ok, true);
  assert.match(csvRes.preview, /index,width,height,aspectRatio/);
  assert.match(csvRes.preview, /1080,1920,9:16/);
});



