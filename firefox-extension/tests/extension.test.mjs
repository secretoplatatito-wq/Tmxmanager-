import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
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
  verifyAndroidPairingManifest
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

function buildSyntheticHdrHevcMp4({ width = 1080, height = 1920, maxCll = 4000 } = {}) {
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
  tkhdView.setUint32(76, width << 16, false);
  tkhdView.setUint32(80, height << 16, false);
  const tkhd = makeBox('tkhd', tkhdPayload);

  // stts: 600 frames @ delta 1000 => 120 FPS
  const sttsPayload = new Uint8Array(16);
  const sttsView = new DataView(sttsPayload.buffer);
  sttsView.setUint32(4, 1, false);
  sttsView.setUint32(8, 600, false);
  sttsView.setUint32(12, 1000, false);
  const stts = makeBox('stts', sttsPayload);

  // stss: 5 keyframes => avg GOP = 600 / 5 = 120.0 frames
  const stssPayload = new Uint8Array(8 + 20);
  new DataView(stssPayload.buffer).setUint32(4, 5, false);
  const stss = makeBox('stss', stssPayload);

  const colrPayload = new Uint8Array(11);
  colrPayload.set(new TextEncoder().encode('nclx'), 0);
  const colrView = new DataView(colrPayload.buffer);
  colrView.setUint16(4, 9, false);
  colrView.setUint16(6, 16, false);
  colrView.setUint16(8, 9, false);
  const colr = makeBox('colr', colrPayload);

  const clliPayload = new Uint8Array(4);
  const clliView = new DataView(clliPayload.buffer);
  clliView.setUint16(0, maxCll, false);
  clliView.setUint16(2, 1000, false);
  const clli = makeBox('clli', clliPayload);

  // hvcC: Main 10 (profile_idc = 2), High Tier (0x20), Level 153 (5.1), chroma 1 (4:2:0), bitDepth 10 (2 + 8)
  const hvccPayload = new Uint8Array(23);
  hvccPayload[0] = 1;
  hvccPayload[1] = 0x20 | 2;
  hvccPayload[12] = 153;
  hvccPayload[16] = 1;
  hvccPayload[17] = 2;
  const hvcc = makeBox('hvcC', hvccPayload);

  // dvcC: Dolby Vision v1.0, Profile 8, Level 6
  const dvccPayload = new Uint8Array(24);
  dvccPayload[0] = 1;
  dvccPayload[1] = 0;
  dvccPayload[2] = 8 << 1;
  dvccPayload[3] = 6 << 3;
  const dvcc = makeBox('dvcC', dvccPayload);

  // btrt: avgBitrate = 85_000_000 (85 Mbps)
  const btrtPayload = new Uint8Array(12);
  new DataView(btrtPayload.buffer).setUint32(8, 85_000_000, false);
  const btrt = makeBox('btrt', btrtPayload);

  const hvc1Header = new Uint8Array(78);
  const hvc1View = new DataView(hvc1Header.buffer);
  hvc1View.setUint16(24, width, false);
  hvc1View.setUint16(26, height, false);
  const hvc1 = makeBox('hvc1', concatBytes(hvc1Header, hvcc, dvcc, btrt, colr, clli));

  const stsdHeader = new Uint8Array(8);
  new DataView(stsdHeader.buffer).setUint32(4, 1, false);
  const stsd = makeBox('stsd', concatBytes(stsdHeader, hvc1));

  const stbl = makeBox('stbl', concatBytes(stsd, stts, stss));
  const minf = makeBox('minf', stbl);
  const mdia = makeBox('mdia', concatBytes(mdhd, hdlr, minf));
  const trak = makeBox('trak', concatBytes(tkhd, mdia));
  const moov = makeBox('moov', concatBytes(mvhd, trak));

  return concatBytes(ftyp, moov);
}

test('inspectBinaryMediaHeader extracts HEVC Main 10, Dolby Vision, GOP, bitrate, atom tree & HDR10 metadata', () => {
  const bytes = buildSyntheticHdrHevcMp4({ width: 1080, height: 1920, maxCll: 4000 });
  const meta = inspectBinaryMediaHeader(bytes.buffer, 'tmx_hdr10.mp4', 'video/mp4', 53_125_000);

  assert.equal(meta.width, 1080);
  assert.equal(meta.height, 1920);
  assert.equal(meta.fps, 120);
  assert.equal(meta.videoCodec, 'H.265 / HEVC');
  assert.match(meta.videoProfile, /Main 10/);
  assert.equal(meta.bitDepth, 10);
  assert.equal(meta.chromaSubsampling, '4:2:0');
  assert.equal(meta.videoBitrateBps, 85_000_000);
  assert.equal(meta.keyframeCount, 5);
  assert.equal(meta.avgGopFrames, 120);
  assert.equal(meta.dolbyVisionDetected, true);
  assert.match(meta.dolbyVisionProfile, /Profile 8/);
  assert.match(meta.colorSpace, /BT\.2020/);
  assert.match(meta.hdrMetadata, /HDR10/);
  assert.equal(meta.maxCllNits, 4000);
  assert.equal(meta.durationSeconds, 5);
  assert.ok(meta.atomTree.some((a) => a.type === 'hvcC'));
  assert.ok(meta.headerHexPreview.includes('66 74 79 70'));

  const readiness = evaluateTikTokReadiness(meta);
  assert.equal(readiness.score, 100);
  assert.equal(readiness.tier, 'Optimal Upload Ready');
});

test('original-vs-upload integrity verifies identical SHA-256 and detects tampering', async () => {
  const raw = buildSyntheticHdrHevcMp4();
  const originalBlob = new Blob([raw], { type: 'video/mp4' });
  const originalIntegrity = await computeFileIntegrity(originalBlob);
  const transferIntegrity = await computeFileIntegrity(new Blob([raw], { type: 'video/mp4' }));

  assert.equal(originalIntegrity.verifiedFullBytes, true);
  assert.equal(originalIntegrity.sha256, transferIntegrity.sha256);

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

test('executeChunkedUpload sends exact Content-Length & Content-Range, retries, and supports resume', async () => {
  const smallPlan = planSequentialChunks(12 * 1024 * 1024, 5 * 1024 * 1024);
  assert.equal(smallPlan.chunkCount, 1);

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
      return { ok: false, status: 503 };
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
  assert.equal(result.ledger.length, 3);
  assert.equal(result.ledger[0].retries, 1);
  assert.equal(seenRanges.length, 3);
  for (const r of seenRanges) {
    assert.equal(r.len, r.actualBodySize);
  }

  // Test resuming from chunk index 2 (only remaining 6 MB chunk transferred)
  const resumedRanges = [];
  const resumed = await executeChunkedUpload({
    file,
    uploadUrl: 'https://open-upload.tiktokapis.com/upload/session-1',
    chunkSizeBytes: chunkSize,
    startChunkIndex: 2,
    fetchImpl: async (_url, init) => {
      resumedRanges.push(init.headers['Content-Range']);
      return { ok: true, status: 206 };
    }
  });
  assert.equal(resumedRanges.length, 1);
  assert.equal(resumedRanges[0], plan.chunks[2].contentRange);
  assert.equal(resumed.uploadedBytes, file.size);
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

test('Sha256Stream matches NIST vector, supports multi-chunk streaming, and aborts cleanly', async () => {
  const nist = new Sha256Stream().update(new TextEncoder().encode('abc')).digestHex();
  assert.equal(nist, 'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad');

  const payload = new Uint8Array(128 * 1024);
  for (let i = 0; i < payload.length; i++) payload[i] = (i * 31) & 0xff;
  const expected = await computeSha256Hex(payload.buffer);

  const progressUpdates = [];
  const integrity = await computeFileIntegrity(new Blob([payload]), {
    chunkSizeBytes: 32 * 1024,
    onProgress: (p) => progressUpdates.push(p.percent)
  });
  assert.equal(integrity.sha256, expected);
  assert.equal(integrity.verifiedFullBytes, true);
  assert.equal(progressUpdates[progressUpdates.length - 1], 100);

  const ac = new AbortController();
  ac.abort();
  await assert.rejects(() => computeFileIntegrity(new Blob([payload]), { signal: ac.signal }), /aborted/i);
});

test('verifyAndroidPairingManifest matches identical SHA-256 and detects mismatch', async () => {
  const raw = buildSyntheticHdrHevcMp4();
  const integrity = await computeFileIntegrity(new Blob([raw], { type: 'video/mp4' }));
  const meta = inspectBinaryMediaHeader(raw.buffer, 'tmx_out.mp4', 'video/mp4', raw.byteLength);

  const handoff = JSON.stringify({
    bridgeProtocol: 'tmx-handoff-v2',
    fileName: 'tmx_out.mp4',
    byteLength: raw.byteLength,
    sha256: integrity.sha256
  });
  const ok = verifyAndroidPairingManifest(handoff, meta, integrity);
  assert.equal(ok.matched, true);

  const tampered = JSON.stringify({
    bridgeProtocol: 'tmx-handoff-v2',
    fileName: 'tmx_out.mp4',
    byteLength: raw.byteLength,
    sha256: '0'.repeat(64)
  });
  const bad = verifyAndroidPairingManifest(tampered, meta, integrity);
  assert.equal(bad.matched, false);
  assert.equal(bad.shaMatch, false);
});
