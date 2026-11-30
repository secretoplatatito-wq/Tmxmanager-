/**
 * TMX TikTok HQ Bridge — Pure-JS ISOBMFF (+faststart) MP4 Muxer
 * Muxes WebCodecs / raw H.264 (avc1), HEVC (hvc1), VP9 (vp09), AV1 (av01) video samples
 * and optional AAC (mp4a) audio samples into standards-compliant MP4 with moov before mdat.
 * Writes exact tkhd dimensions, mdhd timescale, stts frame deltas, stss keyframes, and btrt bitrate.
 */

class ByteWriter {
  constructor(initialCapacity = 65536) {
    this.buf = new Uint8Array(initialCapacity);
    this.view = new DataView(this.buf.buffer);
    this.pos = 0;
  }

  ensure(extra) {
    if (this.pos + extra <= this.buf.length) return;
    let nextLen = this.buf.length * 2;
    while (nextLen < this.pos + extra) nextLen *= 2;
    const next = new Uint8Array(nextLen);
    next.set(this.buf.subarray(0, this.pos), 0);
    this.buf = next;
    this.view = new DataView(this.buf.buffer);
  }

  u8(v) {
    this.ensure(1);
    this.buf[this.pos++] = v & 0xff;
  }

  u16(v) {
    this.ensure(2);
    this.view.setUint16(this.pos, v >>> 0, false);
    this.pos += 2;
  }

  u32(v) {
    this.ensure(4);
    this.view.setUint32(this.pos, v >>> 0, false);
    this.pos += 4;
  }

  i32(v) {
    this.ensure(4);
    this.view.setInt32(this.pos, v | 0, false);
    this.pos += 4;
  }

  u64(v) {
    const big = typeof v === 'bigint' ? v : BigInt(Math.max(0, Math.floor(v)));
    this.u32(Number((big >> 32n) & 0xffffffffn));
    this.u32(Number(big & 0xffffffffn));
  }

  zeros(n) {
    this.ensure(n);
    this.buf.fill(0, this.pos, this.pos + n);
    this.pos += n;
  }

  ascii(str) {
    this.ensure(str.length);
    for (let i = 0; i < str.length; i++) {
      this.buf[this.pos++] = str.charCodeAt(i) & 0x7f;
    }
  }

  bytes(arr) {
    const u8 = arr instanceof Uint8Array ? arr : new Uint8Array(arr);
    this.ensure(u8.length);
    this.buf.set(u8, this.pos);
    this.pos += u8.length;
  }

  toUint8Array() {
    return this.buf.slice(0, this.pos);
  }
}

function box(type, ...parts) {
  const byteParts = parts.map((p) => (p instanceof Uint8Array ? p : new Uint8Array(p)));
  const totalPayload = byteParts.reduce((s, p) => s + p.length, 0);
  const out = new Uint8Array(8 + totalPayload);
  const view = new DataView(out.buffer);
  view.setUint32(0, out.length, false);
  for (let i = 0; i < 4; i++) out[4 + i] = type.charCodeAt(i);
  let off = 8;
  for (const p of byteParts) {
    out.set(p, off);
    off += p.length;
  }
  return out;
}

function fullBox(type, version, flags, payload) {
  const head = new Uint8Array(4);
  head[0] = version & 0xff;
  head[1] = (flags >>> 16) & 0xff;
  head[2] = (flags >>> 8) & 0xff;
  head[3] = flags & 0xff;
  return box(type, head, payload);
}

function buildMatrixIdentity() {
  const w = new ByteWriter(36);
  w.i32(0x00010000); w.i32(0); w.i32(0);
  w.i32(0); w.i32(0x00010000); w.i32(0);
  w.i32(0); w.i32(0); w.i32(0x40000000);
  return w.toUint8Array();
}

function buildFallbackAvcC() {
  return new Uint8Array([
    0x01, 0x64, 0x00, 0x3e, 0xff, 0xe1, 0x00, 0x04, 0x67, 0x64, 0x00, 0x3e,
    0x01, 0x00, 0x04, 0x68, 0xee, 0x3c, 0x80
  ]);
}

function buildFallbackHvcC() {
  const buf = new Uint8Array(23);
  buf[0] = 1;
  buf[1] = 0x20 | 2;
  buf[12] = 186;
  buf[16] = 1;
  buf[17] = 0;
  return buf;
}

function buildFallbackVpcc() {
  return new Uint8Array([1, 0, 0, 0x3e, 0x08, 0x01, 0x01, 0x01, 0x00, 0x00]);
}

function buildFallbackAv1c() {
  return new Uint8Array([0x81, 0x13, 0x00, 0x00]);
}

function buildEsdsAac(audioSpecificConfig) {
  const asc = audioSpecificConfig?.length ? audioSpecificConfig : new Uint8Array([0x11, 0x90]); // 48kHz stereo AAC-LC
  const w = new ByteWriter(64);
  w.u8(0x03); // ES_DescrTag
  w.u8(23 + asc.length);
  w.u16(0x0002); // ES_ID
  w.u8(0x00);
  w.u8(0x04); // DecoderConfigDescrTag
  w.u8(15 + asc.length);
  w.u8(0x40); // Audio ISO/IEC 14496-3
  w.u8(0x15); // streamType audio
  w.zeros(3); // bufferSizeDB
  w.u32(192000);
  w.u32(192000);
  w.u8(0x05); // DecoderSpecificInfoTag
  w.u8(asc.length);
  w.bytes(asc);
  w.u8(0x06); // SLConfigDescrTag
  w.u8(0x01);
  w.u8(0x02);
  return fullBox('esds', 0, 0, w.toUint8Array());
}

export class Mp4Muxer {
  constructor({
    width,
    height,
    fps = 60,
    codec = 'h264', // 'h264' | 'hevc' | 'vp9' | 'av1'
    colorPrimaries = 1, // 1=BT.709, 9=BT.2020
    transferCharacteristics = 1, // 1=BT.709, 16=PQ
    matrixCoefficients = 1,
    hasAudio = false,
    audioSampleRate = 48000,
    audioChannels = 2,
    targetVideoBitrateBps = null
  }) {
    if (!Number.isFinite(width) || !Number.isFinite(height) || width <= 0 || height <= 0) {
      throw new Error('Mp4Muxer requires positive width and height.');
    }
    this.width = Math.round(width);
    this.height = Math.round(height);
    this.fps = Math.max(1, Math.min(480, Number(fps || 60)));
    this.codec = codec;
    this.colorPrimaries = colorPrimaries;
    this.transferCharacteristics = transferCharacteristics;
    this.matrixCoefficients = matrixCoefficients;
    this.hasAudio = Boolean(hasAudio);
    this.audioSampleRate = audioSampleRate;
    this.audioChannels = audioChannels;
    this.targetVideoBitrateBps = targetVideoBitrateBps;

    this.videoTimescale = Math.round(this.fps * 1000);
    this.videoSamples = []; // { data: Uint8Array, isKey: boolean, durationTicks: number }
    this.audioSamples = []; // { data: Uint8Array, durationTicks: number }
    this.videoConfigDesc = null;
    this.audioConfigDesc = null;
  }

  addVideoChunk(chunkBytes, { isKey = false, decoderConfig = null, durationUs = null } = {}) {
    const data = chunkBytes instanceof Uint8Array ? chunkBytes : new Uint8Array(chunkBytes);
    if (decoderConfig?.description && !this.videoConfigDesc) {
      this.videoConfigDesc = new Uint8Array(decoderConfig.description);
    }
    const ticks = durationUs && durationUs > 0
      ? Math.max(1, Math.round((durationUs / 1_000_000) * this.videoTimescale))
      : 1000;
    this.videoSamples.push({ data, isKey: Boolean(isKey), durationTicks: ticks });
  }

  addAudioChunk(chunkBytes, { decoderConfig = null, durationUs = null } = {}) {
    const data = chunkBytes instanceof Uint8Array ? chunkBytes : new Uint8Array(chunkBytes);
    if (decoderConfig?.description && !this.audioConfigDesc) {
      this.audioConfigDesc = new Uint8Array(decoderConfig.description);
    }
    const ticks = durationUs && durationUs > 0
      ? Math.max(1, Math.round((durationUs / 1_000_000) * this.audioSampleRate))
      : 1024;
    this.audioSamples.push({ data, durationTicks: ticks });
  }

  _buildFtyp() {
    const w = new ByteWriter(24);
    w.ascii('isom');
    w.u32(0x00000200);
    w.ascii('isom');
    w.ascii('iso2');
    w.ascii(this.codec === 'hevc' ? 'hvc1' : this.codec === 'av1' ? 'av01' : 'avc1');
    w.ascii('mp41');
    return box('ftyp', w.toUint8Array());
  }

  _buildMvhd(movieDurationMs) {
    const w = new ByteWriter(96);
    w.u32(0); // creation_time
    w.u32(0); // modification_time
    w.u32(1000); // timescale = 1000
    w.u32(movieDurationMs);
    w.u32(0x00010000); // rate 1.0
    w.u16(0x0100); // volume 1.0
    w.zeros(10);
    w.bytes(buildMatrixIdentity());
    w.zeros(24);
    w.u32(this.audioSamples.length > 0 ? 3 : 2);
    return fullBox('mvhd', 0, 0, w.toUint8Array());
  }

  _buildVideoStsd(avgBitrateBps) {
    let sampleType = 'avc1';
    let codecBox;
    if (this.codec === 'hevc') {
      sampleType = 'hvc1';
      codecBox = box('hvcC', this.videoConfigDesc || buildFallbackHvcC());
    } else if (this.codec === 'vp9') {
      sampleType = 'vp09';
      codecBox = fullBox('vpcC', 1, 0, this.videoConfigDesc || buildFallbackVpcc());
    } else if (this.codec === 'av1') {
      sampleType = 'av01';
      codecBox = box('av1C', this.videoConfigDesc || buildFallbackAv1c());
    } else {
      sampleType = 'avc1';
      codecBox = box('avcC', this.videoConfigDesc || buildFallbackAvcC());
    }

    const colrWriter = new ByteWriter(11);
    colrWriter.ascii('nclx');
    colrWriter.u16(this.colorPrimaries);
    colrWriter.u16(this.transferCharacteristics);
    colrWriter.u16(this.matrixCoefficients);
    colrWriter.u8(0); // limited range
    const colr = box('colr', colrWriter.toUint8Array());

    const btrtWriter = new ByteWriter(12);
    btrtWriter.u32(Math.max(1024 * 1024, avgBitrateBps));
    btrtWriter.u32(Math.round(avgBitrateBps * 1.25));
    btrtWriter.u32(avgBitrateBps);
    const btrt = box('btrt', btrtWriter.toUint8Array());

    const entryHead = new ByteWriter(78);
    entryHead.zeros(6);
    entryHead.u16(1); // data_reference_index
    entryHead.zeros(16);
    entryHead.u16(this.width);
    entryHead.u16(this.height);
    entryHead.u32(0x00480000); // 72 dpi
    entryHead.u32(0x00480000);
    entryHead.u32(0);
    entryHead.u16(1); // frame_count
    entryHead.zeros(32); // compressorname
    entryHead.u16(0x0018); // depth 24
    entryHead.u16(0xffff); // pre_defined -1

    const sampleEntry = box(sampleType, entryHead.toUint8Array(), codecBox, colr, btrt);
    const stsdPayload = new ByteWriter(4 + sampleEntry.length);
    stsdPayload.u32(1);
    stsdPayload.bytes(sampleEntry);
    return fullBox('stsd', 0, 0, stsdPayload.toUint8Array());
  }

  _buildStts(samples) {
    const runs = [];
    for (const s of samples) {
      const delta = s.durationTicks;
      if (runs.length && runs[runs.length - 1].delta === delta) {
        runs[runs.length - 1].count += 1;
      } else {
        runs.push({ count: 1, delta });
      }
    }
    const w = new ByteWriter(4 + runs.length * 8);
    w.u32(runs.length);
    for (const r of runs) {
      w.u32(r.count);
      w.u32(r.delta);
    }
    return fullBox('stts', 0, 0, w.toUint8Array());
  }

  _buildStss(samples) {
    const keyIndices = [];
    for (let i = 0; i < samples.length; i++) {
      if (samples[i].isKey) keyIndices.push(i + 1);
    }
    if (!keyIndices.length && samples.length > 0) keyIndices.push(1);
    const w = new ByteWriter(4 + keyIndices.length * 4);
    w.u32(keyIndices.length);
    for (const idx of keyIndices) w.u32(idx);
    return fullBox('stss', 0, 0, w.toUint8Array());
  }

  _buildStsc(sampleCount) {
    const w = new ByteWriter(16);
    if (sampleCount === 0) {
      w.u32(0);
    } else {
      w.u32(1);
      w.u32(1);
      w.u32(1);
      w.u32(1);
    }
    return fullBox('stsc', 0, 0, w.toUint8Array());
  }

  _buildStsz(samples) {
    const w = new ByteWriter(8 + samples.length * 4);
    w.u32(0); // variable per-sample size table
    w.u32(samples.length);
    for (const s of samples) w.u32(s.data.length);
    return fullBox('stsz', 0, 0, w.toUint8Array());
  }

  _buildOffsetsBox(offsets, use64Bit) {
    if (use64Bit) {
      const w = new ByteWriter(4 + offsets.length * 8);
      w.u32(offsets.length);
      for (const off of offsets) w.u64(off);
      return fullBox('co64', 0, 0, w.toUint8Array());
    }
    const w = new ByteWriter(4 + offsets.length * 4);
    w.u32(offsets.length);
    for (const off of offsets) w.u32(off);
    return fullBox('stco', 0, 0, w.toUint8Array());
  }

  _buildDinf() {
    const url = fullBox('url ', 0, 1, new Uint8Array(0));
    const drefW = new ByteWriter(4 + url.length);
    drefW.u32(1);
    drefW.bytes(url);
    return box('dinf', fullBox('dref', 0, 0, drefW.toUint8Array()));
  }

  _buildVideoTrak(offsets, use64Bit, movieDurationMs, avgBitrateBps) {
    const totalTicks = this.videoSamples.reduce((s, x) => s + x.durationTicks, 0);

    const tkhdW = new ByteWriter(80);
    tkhdW.u32(0); tkhdW.u32(0);
    tkhdW.u32(1); // track_ID
    tkhdW.u32(0);
    tkhdW.u32(movieDurationMs);
    tkhdW.zeros(8);
    tkhdW.u16(0); tkhdW.u16(0);
    tkhdW.u16(0); tkhdW.u16(0);
    tkhdW.bytes(buildMatrixIdentity());
    tkhdW.u32(this.width << 16);
    tkhdW.u32(this.height << 16);
    const tkhd = fullBox('tkhd', 0, 3, tkhdW.toUint8Array());

    const mdhdW = new ByteWriter(20);
    mdhdW.u32(0); mdhdW.u32(0);
    mdhdW.u32(this.videoTimescale);
    mdhdW.u32(totalTicks);
    mdhdW.u16(0x55c4);
    mdhdW.u16(0);
    const mdhd = fullBox('mdhd', 0, 0, mdhdW.toUint8Array());

    const hdlrW = new ByteWriter(26);
    hdlrW.u32(0);
    hdlrW.ascii('vide');
    hdlrW.zeros(12);
    hdlrW.ascii('TMXVideo\0');
    const hdlr = fullBox('hdlr', 0, 0, hdlrW.toUint8Array());

    const vmhd = fullBox('vmhd', 0, 1, new Uint8Array(8));
    const stbl = box(
      'stbl',
      this._buildVideoStsd(avgBitrateBps),
      this._buildStts(this.videoSamples),
      this._buildStss(this.videoSamples),
      this._buildStsc(this.videoSamples.length),
      this._buildStsz(this.videoSamples),
      this._buildOffsetsBox(offsets, use64Bit)
    );
    const minf = box('minf', vmhd, this._buildDinf(), stbl);
    const mdia = box('mdia', mdhd, hdlr, minf);
    return box('trak', tkhd, mdia);
  }

  _buildAudioTrak(offsets, use64Bit, movieDurationMs) {
    const totalTicks = this.audioSamples.reduce((s, x) => s + x.durationTicks, 0);

    const tkhdW = new ByteWriter(80);
    tkhdW.u32(0); tkhdW.u32(0);
    tkhdW.u32(2);
    tkhdW.u32(0);
    tkhdW.u32(movieDurationMs);
    tkhdW.zeros(8);
    tkhdW.u16(0); tkhdW.u16(0);
    tkhdW.u16(0x0100); tkhdW.u16(0);
    tkhdW.bytes(buildMatrixIdentity());
    tkhdW.u32(0); tkhdW.u32(0);
    const tkhd = fullBox('tkhd', 0, 3, tkhdW.toUint8Array());

    const mdhdW = new ByteWriter(20);
    mdhdW.u32(0); mdhdW.u32(0);
    mdhdW.u32(this.audioSampleRate);
    mdhdW.u32(totalTicks);
    mdhdW.u16(0x55c4);
    mdhdW.u16(0);
    const mdhd = fullBox('mdhd', 0, 0, mdhdW.toUint8Array());

    const hdlrW = new ByteWriter(26);
    hdlrW.u32(0);
    hdlrW.ascii('soun');
    hdlrW.zeros(12);
    hdlrW.ascii('TMXAudio\0');
    const hdlr = fullBox('hdlr', 0, 0, hdlrW.toUint8Array());

    const mp4aW = new ByteWriter(28);
    mp4aW.zeros(6);
    mp4aW.u16(1);
    mp4aW.zeros(8);
    mp4aW.u16(this.audioChannels);
    mp4aW.u16(16);
    mp4aW.u16(0);
    mp4aW.u16(0);
    mp4aW.u32(this.audioSampleRate << 16);
    const esds = buildEsdsAac(this.audioConfigDesc);
    const mp4a = box('mp4a', mp4aW.toUint8Array(), esds);
    const stsdW = new ByteWriter(4 + mp4a.length);
    stsdW.u32(1);
    stsdW.bytes(mp4a);
    const stsd = fullBox('stsd', 0, 0, stsdW.toUint8Array());

    const smhd = fullBox('smhd', 0, 0, new Uint8Array(4));
    const stbl = box(
      'stbl',
      stsd,
      this._buildStts(this.audioSamples),
      this._buildStsc(this.audioSamples.length),
      this._buildStsz(this.audioSamples),
      this._buildOffsetsBox(offsets, use64Bit)
    );
    const minf = box('minf', smhd, this._buildDinf(), stbl);
    const mdia = box('mdia', mdhd, hdlr, minf);
    return box('trak', tkhd, mdia);
  }

  finalize() {
    if (!this.videoSamples.length) {
      throw new Error('Cannot finalize MP4 without at least one video sample.');
    }
    const ftyp = this._buildFtyp();
    const totalVideoTicks = this.videoSamples.reduce((s, x) => s + x.durationTicks, 0);
    const durationSec = Math.max(0.001, totalVideoTicks / this.videoTimescale);
    const movieDurationMs = Math.max(1, Math.round(durationSec * 1000));

    const totalVideoBytes = this.videoSamples.reduce((s, x) => s + x.data.length, 0);
    const totalAudioBytes = this.audioSamples.reduce((s, x) => s + x.data.length, 0);
    const measuredVideoBitrateBps = Math.round((totalVideoBytes * 8) / durationSec);
    const avgBitrateBps = this.targetVideoBitrateBps || measuredVideoBitrateBps;

    const mdatPayloadSize = totalVideoBytes + totalAudioBytes;
    const mdatHeaderSize = mdatPayloadSize + 8 > 0xffffffff ? 16 : 8;

    // Pass 1: measure moov with placeholder offsets
    const zeroVideoOffs = new Array(this.videoSamples.length).fill(0);
    const zeroAudioOffs = new Array(this.audioSamples.length).fill(0);

    const buildMoov = (vOffs, aOffs, use64) => {
      const mvhd = this._buildMvhd(movieDurationMs);
      const vTrak = this._buildVideoTrak(vOffs, use64, movieDurationMs, avgBitrateBps);
      const traks = [mvhd, vTrak];
      if (this.audioSamples.length > 0) {
        traks.push(this._buildAudioTrak(aOffs, use64, movieDurationMs));
      }
      return box('moov', ...traks);
    };

    let moovProbe = buildMoov(zeroVideoOffs, zeroAudioOffs, false);
    const estEnd = ftyp.length + moovProbe.length + mdatHeaderSize + mdatPayloadSize;
    const use64 = estEnd > 0xffffffff;
    if (use64) {
      moovProbe = buildMoov(zeroVideoOffs, zeroAudioOffs, true);
    }

    const mdatDataStart = ftyp.length + moovProbe.length + mdatHeaderSize;
    let cursor = mdatDataStart;
    const videoOffsets = [];
    for (const s of this.videoSamples) {
      videoOffsets.push(cursor);
      cursor += s.data.length;
    }
    const audioOffsets = [];
    for (const s of this.audioSamples) {
      audioOffsets.push(cursor);
      cursor += s.data.length;
    }

    const moov = buildMoov(videoOffsets, audioOffsets, use64);
    const mdatSize = mdatHeaderSize + mdatPayloadSize;
    const out = new Uint8Array(ftyp.length + moov.length + mdatSize);
    let outPos = 0;
    out.set(ftyp, outPos); outPos += ftyp.length;
    out.set(moov, outPos); outPos += moov.length;

    const mdatView = new DataView(out.buffer, outPos, mdatHeaderSize);
    if (mdatHeaderSize === 16) {
      mdatView.setUint32(0, 1, false);
      out.set([0x6d, 0x64, 0x61, 0x74], outPos + 4);
      const big = BigInt(mdatSize);
      mdatView.setUint32(8, Number((big >> 32n) & 0xffffffffn), false);
      mdatView.setUint32(12, Number(big & 0xffffffffn), false);
    } else {
      mdatView.setUint32(0, mdatSize, false);
      out.set([0x6d, 0x64, 0x61, 0x74], outPos + 4);
    }
    outPos += mdatHeaderSize;

    for (const s of this.videoSamples) {
      out.set(s.data, outPos);
      outPos += s.data.length;
    }
    for (const s of this.audioSamples) {
      out.set(s.data, outPos);
      outPos += s.data.length;
    }

    return {
      bytes: out,
      durationSeconds: Number(durationSec.toFixed(3)),
      videoFrames: this.videoSamples.length,
      audioFrames: this.audioSamples.length,
      measuredVideoBitrateBps,
      totalByteRateBps: Math.round((out.length * 8) / durationSec)
    };
  }
}
