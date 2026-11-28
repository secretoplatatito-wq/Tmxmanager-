import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  DEFAULT_SETTINGS,
  buildDiagnostics,
  buildFourStageComparison,
  computeFileIntegrity,
  computeSha256Hex,
  executeChunkedUpload,
  inspectBinaryMediaHeader,
  planSequentialChunks
} from '../bridge-engine.js';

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

function buildSyntheticHdrHevcMp4({ width = 1080, height = 1920, fps = 120, maxCll = 4000 } = {}) {
  const ftyp = makeBox('ftyp', new TextEncoder().encode('isom\x00\x00\x02\x00isomiso2mp41'));

  // mvhd v0: timescale=1000, duration=5000 (5.0s)
  const mvhdPayload = new Uint8Array(96);
  const mvhdView = new DataView(mvhdPayload.buffer);
  mvhdView.setUint32(12, 1000, false);
  mvhdView.setUint32(16, 5000, false);
  const mvhd = makeBox('mvhd', mvhdPayload);

  // mdhd v0: timescale=120000
  const mdhdPayload = new Uint8Array(24);
  new DataView(mdhdPayload.buffer).setUint32(12, 120000, false);
  const mdhd = makeBox('mdhd', mdhdPayload);

  // hdlr: 'vide'
  const hdlrPayload = new Uint8Array(24);
  hdlrPayload.set(new TextEncoder().encode('vide'), 8);
  const hdlr = makeBox('hdlr', hdlrPayload);

  // tkhd v0: width & height in 16.16 fixed point at offset 76 & 80
  const tkhdPayload = new Uint8Array(84);
  const tkhdView = new DataView(tkhdPayload.buffer);
  tkhdView.setUint32(76, width << 16, false);
  tkhdView.setUint32(80, height << 16, false);
  const tkhd = makeBox('tkhd', tkhdPayload);

  // stts: entryCount=1, sampleCount=600, sampleDelta=1000 => 120000 / 1000 = 120 FPS
  const sttsPayload = new Uint8Array(16);
  const sttsView = new DataView(sttsPayload.buffer);
  sttsView.setUint32(4, 1, false);
  sttsView.setUint32(8, 600, false);
  sttsView.setUint32(12, 1000, false);
  const stts = makeBox('stts', sttsPayload);

  // colr nclx: BT.2020 (9), PQ ST2084 (16), BT2020nc (9)
  const colrPayload = new Uint8Array(11);
  colrPayload.set(new TextEncoder().encode('nclx'), 0);
  const colrView = new DataView(colrPayload.buffer);
  colrView.setUint16(4, 9, false);
  colrView.setUint16(6, 16, false);
  colrView.setUint16(8, 9, false);
  const colr = makeBox('colr', colrPayload);

  // clli: MaxCLL=4000, MaxFALL=1000
  const clliPayload = new Uint8Array(4);
  const clliView = new DataView(clliPayload.buffer);
  clliView.setUint16(0, maxCll, false);
  clliView.setUint16(2, 1000, false);
  const clli = makeBox('clli', clliPayload);

  // hvc1 sample entry (78 bytes header + child boxes)
  const hvc1Header = new Uint8Array(78);
  const hvc1View = new DataView(hvc1Header.buffer);
  hvc1View.setUint16(24, width, false);
  hvc1View.setUint16(26, height, false);
  const hvc1 = makeBox('hvc1', concatBytes(hvc1Header, colr, clli));

  const stsdHeader = new Uint8Array(8);
  new DataView(stsdHeader.buffer).setUint32(4, 1, false);
  const stsd = makeBox('stsd', concatBytes(stsdHeader, hvc1));

  const stbl = makeBox('stbl', concatBytes(stsd, stts));
  const minf = makeBox('minf', stbl);
  const mdia = makeBox('mdia', concatBytes(mdhd, hdlr, minf));
  const trak = makeBox('trak', concatBytes(tkhd, mdia));
  const moov = makeBox('moov', concatBytes(mvhd, trak));

  return concatBytes(ftyp, moov);
}

test('inspectBinaryMediaHeader extracts HEVC, resolution, 120 FPS, and HDR10 metadata', () => {
  const bytes = buildSyntheticHdrHevcMp4({ width: 1080, height: 1920, fps: 120, maxCll: 4000 });
  const meta = inspectBinaryMediaHeader(bytes.buffer, 'tmx_hdr10.mp4', 'video/mp4', 12_500_000);

  assert.equal(meta.width, 1080);
  assert.equal(meta.height, 1920);
  assert.equal(meta.fps, 120);
  assert.equal(meta.videoCodec, 'H.265 / HEVC');
  assert.match(meta.colorSpace, /BT\.2020/);
  assert.match(meta.hdrMetadata, /HDR10/);
  assert.equal(meta.maxCllNits, 4000);
  assert.equal(meta.durationSeconds, 5);
});

test('original-vs-upload integrity verifies identical SHA-256 and detects tampering', async () => {
  const raw = buildSyntheticHdrHevcMp4();
  const originalBlob = new Blob([raw], { type: 'video/mp4' });
  const originalIntegrity = await computeFileIntegrity(originalBlob);
  const transferIntegrity = await computeFileIntegrity(new Blob([raw], { type: 'video/mp4' }));

  assert.equal(originalIntegrity.verifiedFullBytes, true);
  assert.equal(originalIntegrity.sha256, transferIntegrity.sha256);

  // Tamper 1 byte (simulating silent browser re-encoding)
  const modified = new Uint8Array(raw);
  modified[modified.length - 1] ^= 0xff;
  const tamperedHash = await computeSha256Hex(modified.buffer);
  assert.notEqual(originalIntegrity.sha256, tamperedHash);

  const comparison = buildFourStageComparison({
    originalMeta: inspectBinaryMediaHeader(raw.buffer, 'orig.mp4', 'video/mp4', raw.byteLength),
    originalHash: originalIntegrity.sha256,
    browserPreparedMeta: inspectBinaryMediaHeader(raw.buffer, 'orig.mp4', 'video/mp4', raw.byteLength),
    browserPreparedHash: transferIntegrity.sha256,
    transferredMeta: inspectBinaryMediaHeader(modified.buffer, 'mod.mp4', 'video/mp4', modified.byteLength),
    transferredHash: tamperedHash
  });
  assert.equal(comparison.integrityMatchAB, true);
  assert.equal(comparison.integrityMatchAC, false);
});

test('executeChunkedUpload sends exact Content-Length & Content-Range and retries transient failures', async () => {
  // Single-chunk for <= 64 MB
  const smallPlan = planSequentialChunks(12 * 1024 * 1024, 5 * 1024 * 1024);
  assert.equal(smallPlan.chunkCount, 1);

  // Multi-chunk for > 64 MB (70 MB with 32 MB chunks -> 32 + 32 + 6 = 70 MB)
  const payload = new Uint8Array(70 * 1024 * 1024);
  payload[0] = 0xaa;
  payload[payload.length - 1] = 0xbb;
  const file = new Blob([payload], { type: 'video/mp4' });

  const chunkSize = 32 * 1024 * 1024;
  const plan = planSequentialChunks(file.size, chunkSize);
  assert.equal(plan.chunkCount, 3);
  assert.equal(plan.chunks[0].contentRange, `bytes 0-${chunkSize - 1}/${file.size}`);
  assert.equal(plan.chunks[1].contentRange, `bytes ${chunkSize}-${chunkSize * 2 - 1}/${file.size}`);
  assert.equal(plan.chunks[2].contentRange, `bytes ${chunkSize * 2}-${file.size - 1}/${file.size}`);

  let callCount = 0;
  const seenRanges = [];
  const mockFetch = async (_url, init) => {
    callCount += 1;
    if (callCount === 1) {
      return { ok: false, status: 503 }; // transient failure triggers retry
    }
    seenRanges.push({
      len: Number(init.headers['Content-Length']),
      range: init.headers['Content-Range'],
      actualBodySize: init.body.size
    });
    return { ok: true, status: 206 };
  };

  const result = await executeChunkedUpload({
    file,
    uploadUrl: 'https://open-upload.tiktokapis.com/upload/session-1',
    chunkSizeBytes: chunkSize,
    fetchImpl: mockFetch
  });

  assert.equal(result.completed, true);
  assert.equal(result.uploadedBytes, file.size);
  assert.equal(seenRanges.length, 3);
  for (const r of seenRanges) {
    assert.equal(r.len, r.actualBodySize);
  }
});

test('executeChunkedUpload fails clearly on expired upload URL (HTTP 410)', async () => {
  const file = new Blob([new Uint8Array(1024)], { type: 'video/mp4' });
  await assert.rejects(
    () =>
      executeChunkedUpload({
        file,
        uploadUrl: 'https://open-upload.tiktokapis.com/upload/expired',
        fetchImpl: async () => ({ ok: false, status: 410 })
      }),
    /Upload URL expired/
  );
});

test('buildDiagnostics flags high FPS honestly without claiming server transcoding bypass', () => {
  const diags = buildDiagnostics({ fileSizeBytes: 50_000_000, videoCodec: 'H.265 / HEVC', fps: 120, hdrMetadata: 'HDR10' }, DEFAULT_SETTINGS);
  assert.ok(diags.some((d) => d.code === 'HIGH_FPS_NOTICE'));
  assert.ok(diags.some((d) => d.code === 'IMMUTABLE_SOURCE_LOCKED'));
});

test('manifest.json declares gecko data_collection_permissions and compliant minimum versions', () => {
  const manifest = JSON.parse(readFileSync(new URL('../manifest.json', import.meta.url), 'utf8'));
  const gecko = manifest.browser_specific_settings?.gecko;
  const geckoAndroid = manifest.browser_specific_settings?.gecko_android;

  assert.ok(gecko?.id, 'Expected gecko.id');
  assert.deepEqual(gecko?.data_collection_permissions?.required, ['none']);
  assert.ok(parseFloat(gecko?.strict_min_version) >= 140.0);
  assert.ok(parseFloat(geckoAndroid?.strict_min_version) >= 142.0);
});
