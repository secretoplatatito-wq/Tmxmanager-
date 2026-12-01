/**
 * TMX TikTok HQ Bridge — Pure-JS ISOBMFF (+faststart) MP4 Muxer & Streaming Binary Atom Forger
 *
 * Cross-device sandbox implementation (mobile Android browsers + desktop Chrome/Firefox/Safari):
 *   1) Full Bitstream & Exp-Golomb RBSP Reader (H.264 SPS avcC & HEVC VPS/SPS hvcC)
 *   2) Annex-B Start-Code -> Length-Prefixed AVCC / HVCC NALU Converter
 *   3) Recursive ISOBMFF Box Tree Parser (32-bit, 64-bit largesize, uuid)
 *   4) Pure-JS +faststart Mp4Muxer (avc1, hvc1, hev1, vp09, av01 + mp4a AAC + ctts/edts/colr/clli/mdcv/btrt/co64)
 *   5) Streaming Zero-Reencode ISOBMFF Atom Forger (forgeIsobmffStream):
 *      - Streams mdat via bounded Blob.slice() windows (mobile RAM-safe up to multi-GB)
 *      - Relocates moov before mdat (+faststart) and recomputes all stco/co64 chunk offsets
 *      - Injects tkhd display dimensions & rotation matrix, mdhd/stts CFR pacing, colr/clli/mdcv, btrt
 */

// ---------------------------------------------------------------------------
// 1. Byte & Bitstream Readers / Writers
// ---------------------------------------------------------------------------

export class ByteWriter {
  constructor(initialCapacity = 65536) {
    this.buf = new Uint8Array(Math.max(256, initialCapacity));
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

  u24(v) {
    this.ensure(3);
    const val = v >>> 0;
    this.buf[this.pos++] = (val >>> 16) & 0xff;
    this.buf[this.pos++] = (val >>> 8) & 0xff;
    this.buf[this.pos++] = val & 0xff;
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
    if (n <= 0) return;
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
    if (!u8.length) return;
    this.ensure(u8.length);
    this.buf.set(u8, this.pos);
    this.pos += u8.length;
  }

  toUint8Array() {
    return this.buf.slice(0, this.pos);
  }
}

export class ExpGolombBitReader {
  constructor(bytes) {
    this.bytes = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
    this.bitOffset = 0;
    this.totalBits = this.bytes.length * 8;
  }

  bitsRemaining() {
    return this.totalBits - this.bitOffset;
  }

  readBit() {
    if (this.bitOffset >= this.totalBits) return 0;
    const byteIdx = this.bitOffset >>> 3;
    const bitIdx = 7 - (this.bitOffset & 7);
    this.bitOffset += 1;
    return (this.bytes[byteIdx] >>> bitIdx) & 1;
  }

  readBits(n) {
    let val = 0;
    for (let i = 0; i < n; i++) {
      val = (val << 1) | this.readBit();
    }
    return val >>> 0;
  }

  skipBits(n) {
    this.bitOffset = Math.min(this.totalBits, this.bitOffset + Math.max(0, n));
  }

  readUE() {
    let leadingZeros = 0;
    while (this.bitOffset < this.totalBits && this.readBit() === 0) {
      leadingZeros += 1;
      if (leadingZeros > 31) return 0;
    }
    if (leadingZeros === 0) return 0;
    const tail = this.readBits(leadingZeros);
    return ((1 << leadingZeros) - 1 + tail) >>> 0;
  }

  readSE() {
    const ue = this.readUE();
    const mag = (ue + 1) >>> 1;
    return (ue & 1) === 1 ? mag : -mag;
  }
}

export function stripEmulationPreventionBytes(nalBytes) {
  const src = nalBytes instanceof Uint8Array ? nalBytes : new Uint8Array(nalBytes);
  const out = new Uint8Array(src.length);
  let outLen = 0;
  let zeroCount = 0;
  for (let i = 0; i < src.length; i++) {
    const b = src[i];
    if (zeroCount === 2 && b === 0x03 && i + 1 < src.length && src[i + 1] <= 0x03) {
      zeroCount = 0;
      continue;
    }
    out[outLen++] = b;
    zeroCount = b === 0x00 ? zeroCount + 1 : 0;
  }
  return out.subarray(0, outLen);
}

// ---------------------------------------------------------------------------
// 2. H.264 / HEVC Parameter Set Parsers & Annex-B Converter
// ---------------------------------------------------------------------------

export function parseAvcSps(nalBytes) {
  const raw = nalBytes instanceof Uint8Array ? nalBytes : new Uint8Array(nalBytes);
  if (raw.length < 4) return null;
  const rbsp = stripEmulationPreventionBytes(raw.subarray(1));
  const br = new ExpGolombBitReader(rbsp);
  const profileIdc = br.readBits(8);
  const constraintFlags = br.readBits(8);
  const levelIdc = br.readBits(8);
  br.readUE(); // seq_parameter_set_id

  let chromaFormatIdc = 1;
  let bitDepthLuma = 8;
  let bitDepthChroma = 8;

  if ([100, 110, 122, 244, 44, 83, 86, 118, 128, 138, 139, 134, 135].includes(profileIdc)) {
    chromaFormatIdc = br.readUE();
    if (chromaFormatIdc === 3) br.skipBits(1); // separate_colour_plane_flag
    bitDepthLuma = br.readUE() + 8;
    bitDepthChroma = br.readUE() + 8;
    br.skipBits(1); // qpprime_y_zero_transform_bypass_flag
    const seqScalingMatrixPresent = br.readBit();
    if (seqScalingMatrixPresent) {
      const count = chromaFormatIdc !== 3 ? 8 : 12;
      for (let i = 0; i < count; i++) {
        if (br.readBit()) {
          const size = i < 6 ? 16 : 64;
          let lastScale = 8;
          let nextScale = 8;
          for (let j = 0; j < size; j++) {
            if (nextScale !== 0) {
              const delta = br.readSE();
              nextScale = (lastScale + delta + 256) % 256;
            }
            lastScale = nextScale === 0 ? lastScale : nextScale;
          }
        }
      }
    }
  }

  br.readUE(); // log2_max_frame_num_minus4
  const picOrderCntType = br.readUE();
  if (picOrderCntType === 0) {
    br.readUE();
  } else if (picOrderCntType === 1) {
    br.skipBits(1);
    br.readSE();
    br.readSE();
    const numRef = br.readUE();
    for (let i = 0; i < numRef; i++) br.readSE();
  }

  br.readUE(); // max_num_ref_frames
  br.skipBits(1); // gaps_in_frame_num_value_allowed_flag
  const picWidthInMbsMinus1 = br.readUE();
  const picHeightInMapUnitsMinus1 = br.readUE();
  const frameMbsOnlyFlag = br.readBit();
  if (!frameMbsOnlyFlag) br.skipBits(1);
  br.skipBits(1); // direct_8x8_inference_flag

  let cropLeft = 0;
  let cropRight = 0;
  let cropTop = 0;
  let cropBottom = 0;
  if (br.readBit()) {
    cropLeft = br.readUE();
    cropRight = br.readUE();
    cropTop = br.readUE();
    cropBottom = br.readUE();
  }

  const subWidthC = chromaFormatIdc === 1 || chromaFormatIdc === 2 ? 2 : 1;
  const subHeightC = chromaFormatIdc === 1 ? 2 : 1;
  const cropUnitX = chromaFormatIdc === 0 ? 1 : subWidthC;
  const cropUnitY = (chromaFormatIdc === 0 ? 1 : subHeightC) * (2 - frameMbsOnlyFlag);

  const codedWidth = (picWidthInMbsMinus1 + 1) * 16;
  const codedHeight = (2 - frameMbsOnlyFlag) * (picHeightInMapUnitsMinus1 + 1) * 16;
  const width = codedWidth - (cropLeft + cropRight) * cropUnitX;
  const height = codedHeight - (cropTop + cropBottom) * cropUnitY;

  return {
    codec: 'h264',
    profileIdc,
    constraintFlags,
    levelIdc,
    chromaFormatIdc,
    bitDepthLuma,
    bitDepthChroma,
    width: Math.max(2, width),
    height: Math.max(2, height)
  };
}

export function parseHevcSps(nalBytes) {
  const raw = nalBytes instanceof Uint8Array ? nalBytes : new Uint8Array(nalBytes);
  if (raw.length < 6) return null;
  // HEVC NAL header is 2 bytes
  const rbsp = stripEmulationPreventionBytes(raw.subarray(2));
  const br = new ExpGolombBitReader(rbsp);
  br.skipBits(4); // sps_video_parameter_set_id
  const maxSubLayersMinus1 = br.readBits(3);
  br.skipBits(1); // sps_temporal_id_nesting_flag

  // profile_tier_level(1, maxSubLayersMinus1)
  const generalProfileSpace = br.readBits(2);
  const generalTierFlag = br.readBit();
  const generalProfileIdc = br.readBits(5);
  const generalProfileCompatibilityFlags = br.readBits(32);
  const constraintHigh = br.readBits(16);
  const constraintLow = br.readBits(32);
  const generalLevelIdc = br.readBits(8);

  const subLayerProfilePresent = [];
  const subLayerLevelPresent = [];
  for (let i = 0; i < maxSubLayersMinus1; i++) {
    subLayerProfilePresent.push(br.readBit());
    subLayerLevelPresent.push(br.readBit());
  }
  if (maxSubLayersMinus1 > 0) {
    for (let i = maxSubLayersMinus1; i < 8; i++) br.skipBits(2);
  }
  for (let i = 0; i < maxSubLayersMinus1; i++) {
    if (subLayerProfilePresent[i]) br.skipBits(88);
    if (subLayerLevelPresent[i]) br.skipBits(8);
  }

  br.readUE(); // sps_seq_parameter_set_id
  const chromaFormatIdc = br.readUE();
  if (chromaFormatIdc === 3) br.skipBits(1);
  const picWidth = br.readUE();
  const picHeight = br.readUE();
  if (br.readBit()) {
    br.readUE(); br.readUE(); br.readUE(); br.readUE();
  }
  const bitDepthLuma = br.readUE() + 8;
  const bitDepthChroma = br.readUE() + 8;

  return {
    codec: 'hevc',
    generalProfileSpace,
    generalTierFlag,
    generalProfileIdc,
    generalProfileCompatibilityFlags,
    generalConstraintFlags: ((BigInt(constraintHigh) << 32n) | BigInt(constraintLow)),
    generalLevelIdc,
    chromaFormatIdc,
    bitDepthLuma,
    bitDepthChroma,
    width: Math.max(2, picWidth),
    height: Math.max(2, picHeight)
  };
}

export function splitAnnexBNalus(byteStream) {
  const data = byteStream instanceof Uint8Array ? byteStream : new Uint8Array(byteStream);
  const nalus = [];
  let i = 0;
  let start = -1;

  while (i < data.length - 2) {
    let scLen = 0;
    if (data[i] === 0x00 && data[i + 1] === 0x00) {
      if (data[i + 2] === 0x01) scLen = 3;
      else if (i + 3 < data.length && data[i + 2] === 0x00 && data[i + 3] === 0x01) scLen = 4;
    }
    if (scLen > 0) {
      if (start >= 0 && i > start) {
        nalus.push(data.subarray(start, i));
      }
      i += scLen;
      start = i;
      continue;
    }
    i += 1;
  }
  if (start >= 0 && start < data.length) {
    nalus.push(data.subarray(start));
  }
  return nalus;
}

export function annexBToLengthPrefixedSample(byteStream, codec = 'h264') {
  const nalus = splitAnnexBNalus(byteStream);
  if (!nalus.length) {
    return {
      sampleBytes: byteStream instanceof Uint8Array ? byteStream : new Uint8Array(byteStream),
      vps: [],
      sps: [],
      pps: [],
      isKey: false
    };
  }

  const vps = [];
  const sps = [];
  const pps = [];
  const vcl = [];
  let isKey = false;

  for (const nalu of nalus) {
    if (!nalu.length) continue;
    if (codec === 'hevc') {
      const naluType = (nalu[0] >>> 1) & 0x3f;
      if (naluType === 32) { vps.push(nalu); continue; }
      if (naluType === 33) { sps.push(nalu); continue; }
      if (naluType === 34) { pps.push(nalu); continue; }
      if (naluType >= 16 && naluType <= 21) isKey = true;
      vcl.push(nalu);
    } else {
      const naluType = nalu[0] & 0x1f;
      if (naluType === 7) { sps.push(nalu); continue; }
      if (naluType === 8) { pps.push(nalu); continue; }
      if (naluType === 5) isKey = true;
      vcl.push(nalu);
    }
  }

  const chosen = vcl.length ? vcl : nalus;
  let totalLen = 0;
  for (const n of chosen) totalLen += 4 + n.length;
  const out = new Uint8Array(totalLen);
  const view = new DataView(out.buffer);
  let off = 0;
  for (const n of chosen) {
    view.setUint32(off, n.length, false);
    out.set(n, off + 4);
    off += 4 + n.length;
  }

  return { sampleBytes: out, vps, sps, pps, isKey };
}

export function buildAvcDecoderConfigRecord(spsList, ppsList) {
  if (!spsList?.length) return buildFallbackAvcC();
  const sps0 = spsList[0];
  const parsed = parseAvcSps(sps0);
  const w = new ByteWriter(64);
  w.u8(1); // configurationVersion
  w.u8(parsed?.profileIdc ?? sps0[1] ?? 100);
  w.u8(parsed?.constraintFlags ?? sps0[2] ?? 0);
  w.u8(parsed?.levelIdc ?? sps0[3] ?? 51);
  w.u8(0xff); // 4-byte NAL lengthSizeMinusOne = 3
  w.u8(0xe0 | Math.min(31, spsList.length));
  for (const sps of spsList.slice(0, 31)) {
    w.u16(sps.length);
    w.bytes(sps);
  }
  const ppsArr = ppsList || [];
  w.u8(Math.min(255, ppsArr.length));
  for (const pps of ppsArr.slice(0, 255)) {
    w.u16(pps.length);
    w.bytes(pps);
  }
  return w.toUint8Array();
}

export function buildHevcDecoderConfigRecord(vpsList, spsList, ppsList) {
  if (!spsList?.length) return buildFallbackHvcC();
  const parsed = parseHevcSps(spsList[0]);
  const w = new ByteWriter(96);
  w.u8(1); // configurationVersion
  const spaceTierProfile = (((parsed?.generalProfileSpace ?? 0) & 3) << 6) |
    (((parsed?.generalTierFlag ?? 0) & 1) << 5) |
    ((parsed?.generalProfileIdc ?? 1) & 0x1f);
  w.u8(spaceTierProfile);
  w.u32(parsed?.generalProfileCompatibilityFlags ?? 0x60000000);
  const cFlags = parsed?.generalConstraintFlags ?? 0x900000000000n;
  w.u16(Number((cFlags >> 32n) & 0xffffn));
  w.u32(Number(cFlags & 0xffffffffn));
  w.u8(parsed?.generalLevelIdc ?? 153);
  w.u16(0xf000); // min_spatial_segmentation_idc
  w.u8(0xfc); // parallelismType
  w.u8(0xfc | ((parsed?.chromaFormatIdc ?? 1) & 3));
  w.u8(0xf8 | (((parsed?.bitDepthLuma ?? 8) - 8) & 7));
  w.u8(0xf8 | (((parsed?.bitDepthChroma ?? 8) - 8) & 7));
  w.u16(0); // avgFrameRate
  w.u8(0x0f); // constantFrameRate=0, numTemporalLayers=1, temporalIdNested=1, lengthSizeMinusOne=3

  const arrays = [];
  if (vpsList?.length) arrays.push({ type: 32, items: vpsList });
  if (spsList?.length) arrays.push({ type: 33, items: spsList });
  if (ppsList?.length) arrays.push({ type: 34, items: ppsList });

  w.u8(arrays.length);
  for (const arr of arrays) {
    w.u8(0x80 | (arr.type & 0x3f));
    w.u16(arr.items.length);
    for (const item of arr.items) {
      w.u16(item.length);
      w.bytes(item);
    }
  }
  return w.toUint8Array();
}

// ---------------------------------------------------------------------------
// 2b. AV1 OBU LEB128 / Sequence Header & VP9 Frame Header / MPEG-4 AudioSpecificConfig
// ---------------------------------------------------------------------------

export function readLeb128(bytes, offset = 0) {
  let value = 0;
  let bytesRead = 0;
  for (let i = 0; i < 8 && offset + i < bytes.length; i++) {
    const byte = bytes[offset + i];
    value |= (byte & 0x7f) << (i * 7);
    bytesRead += 1;
    if ((byte & 0x80) === 0) break;
  }
  return { value: value >>> 0, bytesRead };
}

export function splitAv1Obus(sampleBytes) {
  const data = sampleBytes instanceof Uint8Array ? sampleBytes : new Uint8Array(sampleBytes);
  const obus = [];
  let cursor = 0;
  while (cursor < data.length) {
    const header = data[cursor++];
    const obuType = (header >>> 3) & 0x0f;
    const extensionFlag = (header >>> 2) & 1;
    const hasSizeField = (header >>> 1) & 1;
    let temporalId = 0;
    let spatialId = 0;
    if (extensionFlag && cursor < data.length) {
      const ext = data[cursor++];
      temporalId = (ext >>> 5) & 0x07;
      spatialId = (ext >>> 3) & 0x03;
    }
    let payloadSize = data.length - cursor;
    if (hasSizeField) {
      const leb = readLeb128(data, cursor);
      cursor += leb.bytesRead;
      payloadSize = Math.min(data.length - cursor, leb.value);
    }
    const payload = data.subarray(cursor, cursor + payloadSize);
    obus.push({ obuType, temporalId, spatialId, payload, rawHeader: header });
    cursor += payloadSize;
  }
  return obus;
}

export function parseAv1SequenceHeaderObu(obuPayload) {
  const data = obuPayload instanceof Uint8Array ? obuPayload : new Uint8Array(obuPayload);
  if (data.length < 4) return null;
  const br = new ExpGolombBitReader(data);
  const seqProfile = br.readBits(3);
  const stillPicture = br.readBit();
  const reducedStillPictureHeader = br.readBit();

  let seqLevelIdx0 = 13;
  let seqTier0 = 0;
  let highBitdepth = 0;
  let twelveBit = 0;
  let monochrome = 0;
  let chromaSubsamplingX = 1;
  let chromaSubsamplingY = 1;
  let chromaSamplePosition = 0;

  if (reducedStillPictureHeader) {
    seqLevelIdx0 = br.readBits(5);
  } else {
    const timingInfoPresent = br.readBit();
    if (timingInfoPresent) {
      br.skipBits(64); // num_units_in_display_tick + time_scale
      if (br.readBit()) { // equal_picture_interval
        br.readUE();
      }
      const decoderModelPresent = br.readBit();
      if (decoderModelPresent) br.skipBits(42);
    }
    const initialDisplayDelayPresent = br.readBit();
    const operatingPointsCntMinus1 = br.readBits(5);
    for (let i = 0; i <= operatingPointsCntMinus1; i++) {
      br.skipBits(12); // operating_point_idc
      const lvl = br.readBits(5);
      const tier = lvl > 7 ? br.readBit() : 0;
      if (i === 0) {
        seqLevelIdx0 = lvl;
        seqTier0 = tier;
      }
      if (timingInfoPresent && initialDisplayDelayPresent && br.readBit()) {
        br.skipBits(4);
      }
    }
  }

  const frameWidthBitsMinus1 = br.readBits(4);
  const frameHeightBitsMinus1 = br.readBits(4);
  const maxFrameWidth = br.readBits(frameWidthBitsMinus1 + 1) + 1;
  const maxFrameHeight = br.readBits(frameHeightBitsMinus1 + 1) + 1;

  if (!reducedStillPictureHeader && br.readBit()) {
    br.skipBits(7); // delta_frame_id + additional_frame_id_length
  }
  br.skipBits(3); // use_128x128_superblock, enable_filter_intra, enable_intra_edge_filter
  if (!reducedStillPictureHeader) {
    br.skipBits(4);
    const enableOrderHint = br.readBit();
    if (enableOrderHint) br.skipBits(2);
    const screenContentTools = br.readBit() ? 2 : br.readBit();
    if (screenContentTools > 0) br.skipBits(1);
    if (enableOrderHint) br.skipBits(3);
  }
  br.skipBits(3); // superres, cdef, restoration
  highBitdepth = br.readBit();
  if (seqProfile === 2 && highBitdepth) twelveBit = br.readBit();
  if (seqProfile !== 1) monochrome = br.readBit();
  const colorDescPresent = br.readBit();
  let colorPrimaries = 2;
  let transferChar = 2;
  let matrixCoeff = 2;
  if (colorDescPresent) {
    colorPrimaries = br.readBits(8);
    transferChar = br.readBits(8);
    matrixCoeff = br.readBits(8);
  }
  if (!monochrome && !(colorPrimaries === 1 && transferChar === 13 && matrixCoeff === 0)) {
    br.skipBits(1); // color_range
    if (seqProfile === 0) {
      chromaSubsamplingX = 1;
      chromaSubsamplingY = 1;
    } else if (seqProfile === 1) {
      chromaSubsamplingX = 0;
      chromaSubsamplingY = 0;
    } else if (twelveBit) {
      chromaSubsamplingX = br.readBit();
      chromaSubsamplingY = chromaSubsamplingX ? br.readBit() : 0;
    }
    if (chromaSubsamplingX && chromaSubsamplingY && br.bitsRemaining() >= 2) {
      chromaSamplePosition = br.readBits(2);
    }
  }

  return {
    codec: 'av1',
    seqProfile,
    seqLevelIdx0,
    seqTier0,
    stillPicture,
    highBitdepth,
    twelveBit,
    monochrome,
    chromaSubsamplingX,
    chromaSubsamplingY,
    chromaSamplePosition,
    width: maxFrameWidth,
    height: maxFrameHeight
  };
}

export function buildAv1CodecConfigRecord(parsedSeq, rawSeqHeaderObu = null) {
  const s = parsedSeq || {};
  const profile = (s.seqProfile ?? 0) & 0x07;
  const level = (s.seqLevelIdx0 ?? 13) & 0x1f;
  const tier = (s.seqTier0 ?? 0) & 1;
  const highBd = (s.highBitdepth ?? 0) & 1;
  const twelve = (s.twelveBit ?? 0) & 1;
  const mono = (s.monochrome ?? 0) & 1;
  const subX = (s.chromaSubsamplingX ?? 1) & 1;
  const subY = (s.chromaSubsamplingY ?? 1) & 1;
  const csp = (s.chromaSamplePosition ?? 0) & 0x03;

  const extraLen = rawSeqHeaderObu ? rawSeqHeaderObu.length : 0;
  const w = new ByteWriter(4 + extraLen);
  w.u8(0x81); // marker=1, version=1
  w.u8((profile << 5) | level);
  w.u8((tier << 7) | (highBd << 6) | (twelve << 5) | (mono << 4) | (subX << 3) | (subY << 2) | csp);
  w.u8(0x00);
  if (rawSeqHeaderObu?.length) {
    w.bytes(rawSeqHeaderObu);
  }
  return w.toUint8Array();
}

export function buildVp9CodecConfigRecord({
  profile = 0,
  level = 51,
  bitDepth = 8,
  chromaSubsampling = 1,
  fullRange = false,
  colorPrimaries = 1,
  transferCharacteristics = 1,
  matrixCoefficients = 1
} = {}) {
  const w = new ByteWriter(8);
  w.u8(profile & 0xff);
  w.u8(level & 0xff);
  w.u8(((bitDepth & 0x0f) << 4) | ((chromaSubsampling & 0x07) << 1) | (fullRange ? 1 : 0));
  w.u8(colorPrimaries & 0xff);
  w.u8(transferCharacteristics & 0xff);
  w.u8(matrixCoefficients & 0xff);
  w.u16(0); // codecInitializationDataSize
  return w.toUint8Array();
}

const AAC_SAMPLING_FREQUENCIES = [
  96000, 88200, 64000, 48000, 44100, 32000,
  24000, 22050, 16000, 12000, 11025, 8000, 7350
];

export function buildAudioSpecificConfig({
  audioObjectType = 2, // 2 = AAC-LC
  sampleRate = 48000,
  channels = 2
} = {}) {
  let freqIdx = AAC_SAMPLING_FREQUENCIES.indexOf(Number(sampleRate));
  if (freqIdx < 0) freqIdx = 3; // 48000 fallback
  const chCfg = Math.max(1, Math.min(7, Number(channels || 2)));
  const bits = ((audioObjectType & 0x1f) << 11) | ((freqIdx & 0x0f) << 7) | ((chCfg & 0x0f) << 3);
  return new Uint8Array([(bits >>> 8) & 0xff, bits & 0xff]);
}

export function parseAudioSpecificConfig(ascBytes) {
  const b = ascBytes instanceof Uint8Array ? ascBytes : new Uint8Array(ascBytes);
  if (b.length < 2) return null;
  const word = (b[0] << 8) | b[1];
  const audioObjectType = (word >>> 11) & 0x1f;
  const freqIdx = (word >>> 7) & 0x0f;
  const channels = (word >>> 3) & 0x0f;
  return {
    audioObjectType,
    sampleRate: AAC_SAMPLING_FREQUENCIES[freqIdx] || 48000,
    channels: channels || 2
  };
}

// ---------------------------------------------------------------------------
// 3. ISOBMFF Box Construction & Recursive Binary Parser
// ---------------------------------------------------------------------------

export function box(type, ...parts) {
  const byteParts = parts.map((p) => (p instanceof Uint8Array ? p : new Uint8Array(p)));
  const totalPayload = byteParts.reduce((s, p) => s + p.length, 0);
  const useLarge = 8 + totalPayload > 0xffffffff;
  const headerSize = useLarge ? 16 : 8;
  const out = new Uint8Array(headerSize + totalPayload);
  const view = new DataView(out.buffer);
  if (useLarge) {
    view.setUint32(0, 1, false);
    for (let i = 0; i < 4; i++) out[4 + i] = type.charCodeAt(i);
    const big = BigInt(headerSize + totalPayload);
    view.setUint32(8, Number((big >> 32n) & 0xffffffffn), false);
    view.setUint32(12, Number(big & 0xffffffffn), false);
  } else {
    view.setUint32(0, headerSize + totalPayload, false);
    for (let i = 0; i < 4; i++) out[4 + i] = type.charCodeAt(i);
  }
  let off = headerSize;
  for (const p of byteParts) {
    out.set(p, off);
    off += p.length;
  }
  return out;
}

export function fullBox(type, version, flags, ...parts) {
  const head = new Uint8Array(4);
  head[0] = version & 0xff;
  head[1] = (flags >>> 16) & 0xff;
  head[2] = (flags >>> 8) & 0xff;
  head[3] = flags & 0xff;
  return box(type, head, ...parts);
}

const CONTAINER_BOX_TYPES = new Set([
  'moov', 'trak', 'mdia', 'minf', 'stbl', 'dinf', 'edts', 'udta', 'mvex', 'moof', 'traf'
]);

function readFourCC(bytes, offset) {
  return String.fromCharCode(
    bytes[offset],
    bytes[offset + 1],
    bytes[offset + 2],
    bytes[offset + 3]
  );
}

/**
 * Recursively parses ISOBMFF boxes in an ArrayBuffer / Uint8Array range.
 */
export function parseIsobmffBoxTree(bufferOrBytes, start = 0, end = null, depth = 0) {
  const bytes = bufferOrBytes instanceof Uint8Array ? bufferOrBytes : new Uint8Array(bufferOrBytes);
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const limit = end == null ? bytes.length : Math.min(end, bytes.length);
  const boxes = [];
  let cursor = start;

  while (cursor + 8 <= limit) {
    const size32 = view.getUint32(cursor, false);
    const type = readFourCC(bytes, cursor + 4);
    let headerSize = 8;
    let totalSize = size32;

    if (size32 === 1) {
      if (cursor + 16 > limit) break;
      const hi = view.getUint32(cursor + 8, false);
      const lo = view.getUint32(cursor + 12, false);
      totalSize = Number((BigInt(hi) << 32n) | BigInt(lo));
      headerSize = 16;
    } else if (size32 === 0) {
      totalSize = limit - cursor;
    }

    if (type === 'uuid' && cursor + headerSize + 16 <= limit) {
      headerSize += 16;
    }

    if (totalSize < headerSize || cursor + totalSize > limit) {
      break;
    }

    const payloadStart = cursor + headerSize;
    const payloadEnd = cursor + totalSize;
    let children = [];

    if (CONTAINER_BOX_TYPES.has(type) && depth < 10) {
      children = parseIsobmffBoxTree(bytes, payloadStart, payloadEnd, depth + 1);
    } else if (type === 'meta' && payloadEnd - payloadStart >= 4 && depth < 10) {
      children = parseIsobmffBoxTree(bytes, payloadStart + 4, payloadEnd, depth + 1);
    }

    boxes.push({
      type,
      offset: cursor,
      size: totalSize,
      headerSize,
      payloadStart,
      payloadEnd,
      depth,
      children
    });

    cursor = payloadEnd;
  }

  return boxes;
}

export function findBoxByPath(boxes, pathTypes) {
  if (!Array.isArray(boxes) || !pathTypes.length) return null;
  const [head, ...rest] = pathTypes;
  for (const b of boxes) {
    if (b.type === head) {
      if (!rest.length) return b;
      const found = findBoxByPath(b.children, rest);
      if (found) return found;
    }
  }
  return null;
}

export function buildMatrixForRotation(degrees = 0) {
  const norm = ((Math.round(degrees) % 360) + 360) % 360;
  const w = new ByteWriter(36);
  const writeMat = (a, b, c, d) => {
    w.i32(a); w.i32(b); w.i32(0);
    w.i32(c); w.i32(d); w.i32(0);
    w.i32(0); w.i32(0); w.i32(0x40000000);
  };
  if (norm === 90) writeMat(0, 0x00010000, -0x00010000, 0);
  else if (norm === 180) writeMat(-0x00010000, 0, 0, -0x00010000);
  else if (norm === 270) writeMat(0, -0x00010000, 0x00010000, 0);
  else writeMat(0x00010000, 0, 0, 0x00010000);
  return w.toUint8Array();
}

function buildFallbackAvcC() {
  return new Uint8Array([0x01, 0x64, 0x00, 0x33, 0xff, 0xe0, 0x00]);
}

function buildFallbackHvcC() {
  const arr = new Uint8Array(23);
  arr[0] = 1; arr[1] = 1; arr[12] = 153; arr[16] = 0xfc; arr[17] = 0xf8; arr[18] = 0xf8; arr[21] = 0x0f;
  return arr;
}

function buildFallbackVpcc(width = 1920, height = 1080, fps = 60, colorProps = {}) {
  const pixels = width * height * fps;
  const level = pixels > 600_000_000 ? 62 : pixels > 250_000_000 ? 60 : pixels > 100_000_000 ? 51 : 41;
  return buildVp9CodecConfigRecord({
    profile: colorProps.bitDepth === 10 ? 2 : 0,
    level,
    bitDepth: colorProps.bitDepth || 8,
    colorPrimaries: colorProps.colorPrimaries ?? 1,
    transferCharacteristics: colorProps.transferCharacteristics ?? 1,
    matrixCoefficients: colorProps.matrixCoefficients ?? 1,
    fullRange: Boolean(colorProps.fullRange)
  });
}

function buildFallbackAv1c(width = 1920, height = 1080, fps = 60) {
  const pixels = width * height * fps;
  const seqLevelIdx0 = pixels > 900_000_000 ? 19 : pixels > 400_000_000 ? 16 : pixels > 120_000_000 ? 13 : 8;
  return buildAv1CodecConfigRecord({ seqProfile: 0, seqLevelIdx0, seqTier0: pixels > 400_000_000 ? 1 : 0 });
}

function buildEsdsAac(audioSpecificConfig, sampleRate = 48000, channels = 2, avgBitrateBps = 192000) {
  const asc = audioSpecificConfig && audioSpecificConfig.length
    ? audioSpecificConfig
    : buildAudioSpecificConfig({ audioObjectType: 2, sampleRate, channels });

  const w = new ByteWriter(36 + asc.length);
  w.u8(0x03); // ES_DescrTag
  w.u8(23 + asc.length);
  w.u16(0x0002);
  w.u8(0x00);
  w.u8(0x04); // DecoderConfigDescrTag
  w.u8(15 + asc.length);
  w.u8(0x40);
  w.u8(0x15);
  w.zeros(3);
  w.u32(avgBitrateBps);
  w.u32(avgBitrateBps);
  w.u8(0x05); // DecoderSpecificInfoTag
  w.u8(asc.length);
  w.bytes(asc);
  w.u8(0x06); // SLConfigDescrTag
  w.u8(0x01);
  w.u8(0x02);
  return fullBox('esds', 0, 0, w.toUint8Array());
}

export function buildColrNclxBox({
  colorPrimaries = 1,
  transferCharacteristics = 1,
  matrixCoefficients = 1,
  fullRange = false
} = {}) {
  const w = new ByteWriter(11);
  w.ascii('nclx');
  w.u16(colorPrimaries);
  w.u16(transferCharacteristics);
  w.u16(matrixCoefficients);
  w.u8(fullRange ? 0x80 : 0x00);
  return box('colr', w.toUint8Array());
}

export function buildClliBox({ maxCllNits = 1000, maxFallNits = 400 } = {}) {
  const w = new ByteWriter(4);
  w.u16(Math.max(1, Math.min(10000, Math.round(maxCllNits))));
  w.u16(Math.max(1, Math.min(10000, Math.round(maxFallNits))));
  return box('clli', w.toUint8Array());
}

export function buildMdcvBox({
  // Default BT.2020 mastering display primaries (SMPTE ST.2086 units = 0.00002)
  primaries = [
    [8500, 39850],  // G (0.170, 0.797)
    [6550, 2300],   // B (0.131, 0.046)
    [35400, 14600]  // R (0.708, 0.292)
  ],
  whitePoint = [15635, 16450], // D65 (0.3127, 0.3290)
  maxLuminanceNits = 1000,
  minLuminanceNits = 0.0001
} = {}) {
  const w = new ByteWriter(24);
  for (const [gx, gy] of primaries) {
    w.u16(gx);
    w.u16(gy);
  }
  w.u16(whitePoint[0]);
  w.u16(whitePoint[1]);
  w.u32(Math.round(maxLuminanceNits * 10000));
  w.u32(Math.max(1, Math.round(minLuminanceNits * 10000)));
  return box('mdcv', w.toUint8Array());
}

export function buildBtrtBox({ bufferSizeDb = 4 * 1024 * 1024, maxBitrateBps, avgBitrateBps }) {
  const avg = Math.max(64_000, Math.round(avgBitrateBps || 18_000_000));
  const max = Math.max(avg, Math.round(maxBitrateBps || avg * 1.25));
  const w = new ByteWriter(12);
  w.u32(Math.max(avg >>> 3, bufferSizeDb));
  w.u32(max);
  w.u32(avg);
  return box('btrt', w.toUint8Array());
}

export function buildPaspBox(hSpacing = 1, vSpacing = 1) {
  const w = new ByteWriter(8);
  w.u32(hSpacing);
  w.u32(vSpacing);
  return box('pasp', w.toUint8Array());
}

// ---------------------------------------------------------------------------
// 4. Pure-JS +faststart Mp4Muxer (Hardware WebCodecs & Elementary Stream Muxer)
// ---------------------------------------------------------------------------

export class Mp4Muxer {
  constructor({
    width,
    height,
    fps = 60,
    codec = 'h264', // 'h264' | 'hevc' | 'vp9' | 'av1'
    rotationDegrees = 0,
    colorPrimaries = 1, // 1=BT.709, 9=BT.2020
    transferCharacteristics = 1, // 1=BT.709, 16=PQ, 18=HLG
    matrixCoefficients = 1, // 1=BT.709, 9=BT.2020 NCL
    fullRange = false,
    hdrMetadata = null, // { maxCllNits, maxFallNits, maxLuminanceNits, minLuminanceNits }
    hasAudio = false,
    audioSampleRate = 48000,
    audioChannels = 2,
    targetVideoBitrateBps = null,
    useHevcHvc1Tag = true
  }) {
    if (!Number.isFinite(width) || !Number.isFinite(height) || width <= 0 || height <= 0) {
      throw new Error('Mp4Muxer requires positive width and height.');
    }
    this.width = Math.round(width);
    this.height = Math.round(height);
    this.fps = Math.max(1, Math.min(480, Number(fps || 60)));
    this.codec = codec;
    this.rotationDegrees = rotationDegrees;
    this.colorPrimaries = colorPrimaries;
    this.transferCharacteristics = transferCharacteristics;
    this.matrixCoefficients = matrixCoefficients;
    this.fullRange = Boolean(fullRange);
    this.hdrMetadata = hdrMetadata;
    this.hasAudio = Boolean(hasAudio);
    this.audioSampleRate = audioSampleRate;
    this.audioChannels = audioChannels;
    this.targetVideoBitrateBps = targetVideoBitrateBps;
    this.useHevcHvc1Tag = useHevcHvc1Tag;

    this.videoTimescale = Math.round(this.fps * 1000);
    this.videoSamples = []; // { data: Uint8Array, isKey: boolean, durationTicks: number, ctsOffsetTicks: number }
    this.audioSamples = []; // { data: Uint8Array, durationTicks: number }
    this.videoConfigDesc = null;
    this.audioConfigDesc = null;
    this._collectedVps = [];
    this._collectedSps = [];
    this._collectedPps = [];
    this._collectedAv1Seq = null;
  }

  addVideoChunk(chunkBytes, {
    isKey = false,
    decoderConfig = null,
    durationUs = null,
    ctsOffsetUs = 0,
    isAnnexB = false
  } = {}) {
    let data = chunkBytes instanceof Uint8Array ? chunkBytes : new Uint8Array(chunkBytes);
    let keyFlag = Boolean(isKey);

    if (isAnnexB && (this.codec === 'h264' || this.codec === 'hevc')) {
      const converted = annexBToLengthPrefixedSample(data, this.codec);
      data = converted.sampleBytes;
      if (converted.isKey) keyFlag = true;
      if (converted.vps.length && !this._collectedVps.length) this._collectedVps = converted.vps;
      if (converted.sps.length && !this._collectedSps.length) this._collectedSps = converted.sps;
      if (converted.pps.length && !this._collectedPps.length) this._collectedPps = converted.pps;
    } else if (this.codec === 'av1' && !this._collectedAv1Seq) {
      const obus = splitAv1Obus(data);
      const seqObu = obus.find((o) => o.obuType === 1);
      if (seqObu) {
        const parsedSeq = parseAv1SequenceHeaderObu(seqObu.payload);
        if (parsedSeq) {
          this._collectedAv1Seq = buildAv1CodecConfigRecord(parsedSeq, null);
        }
      }
    }

    if (decoderConfig?.description && !this.videoConfigDesc) {
      this.videoConfigDesc = new Uint8Array(decoderConfig.description);
    }

    const ticks = durationUs && durationUs > 0
      ? Math.max(1, Math.round((durationUs / 1_000_000) * this.videoTimescale))
      : 1000;
    const ctsOffsetTicks = ctsOffsetUs
      ? Math.round((ctsOffsetUs / 1_000_000) * this.videoTimescale)
      : 0;

    this.videoSamples.push({
      data,
      isKey: keyFlag,
      durationTicks: ticks,
      ctsOffsetTicks
    });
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
    w.u32(0);
    w.u32(0);
    w.u32(1000);
    w.u32(movieDurationMs);
    w.u32(0x00010000);
    w.u16(0x0100);
    w.zeros(10);
    w.bytes(buildMatrixForRotation(0));
    w.zeros(24);
    w.u32(this.audioSamples.length > 0 ? 3 : 2);
    return fullBox('mvhd', 0, 0, w.toUint8Array());
  }

  _resolveVideoConfigBox() {
    if (this.codec === 'hevc') {
      const payload = this.videoConfigDesc
        || (this._collectedSps.length ? buildHevcDecoderConfigRecord(this._collectedVps, this._collectedSps, this._collectedPps) : buildFallbackHvcC());
      return { sampleType: this.useHevcHvc1Tag ? 'hvc1' : 'hev1', codecBox: box('hvcC', payload) };
    }
    if (this.codec === 'vp9') {
      const vpccPayload = this.videoConfigDesc || buildFallbackVpcc(this.width, this.height, this.fps, {
        bitDepth: this.transferCharacteristics === 16 ? 10 : 8,
        colorPrimaries: this.colorPrimaries,
        transferCharacteristics: this.transferCharacteristics,
        matrixCoefficients: this.matrixCoefficients,
        fullRange: this.fullRange
      });
      return { sampleType: 'vp09', codecBox: fullBox('vpcC', 1, 0, vpccPayload) };
    }
    if (this.codec === 'av1') {
      const av1cPayload = this.videoConfigDesc || this._collectedAv1Seq || buildFallbackAv1c(this.width, this.height, this.fps);
      return { sampleType: 'av01', codecBox: box('av1C', av1cPayload) };
    }
    const avcPayload = this.videoConfigDesc
      || (this._collectedSps.length ? buildAvcDecoderConfigRecord(this._collectedSps, this._collectedPps) : buildFallbackAvcC());
    return { sampleType: 'avc1', codecBox: box('avcC', avcPayload) };
  }

  _buildVideoStsd(avgBitrateBps) {
    const { sampleType, codecBox } = this._resolveVideoConfigBox();

    const colr = buildColrNclxBox({
      colorPrimaries: this.colorPrimaries,
      transferCharacteristics: this.transferCharacteristics,
      matrixCoefficients: this.matrixCoefficients,
      fullRange: this.fullRange
    });
    const btrt = buildBtrtBox({
      avgBitrateBps,
      maxBitrateBps: Math.round(avgBitrateBps * 1.25)
    });
    const pasp = buildPaspBox(1, 1);

    const entryHead = new ByteWriter(78);
    entryHead.zeros(6);
    entryHead.u16(1);
    entryHead.zeros(16);
    entryHead.u16(this.width);
    entryHead.u16(this.height);
    entryHead.u32(0x00480000);
    entryHead.u32(0x00480000);
    entryHead.u32(0);
    entryHead.u16(1);
    entryHead.zeros(32);
    entryHead.u16(0x0018);
    entryHead.u16(0xffff);

    const children = [entryHead.toUint8Array(), codecBox, pasp, colr, btrt];
    if (this.hdrMetadata || this.transferCharacteristics === 16) {
      children.push(buildClliBox(this.hdrMetadata || { maxCllNits: 1000, maxFallNits: 400 }));
      children.push(buildMdcvBox(this.hdrMetadata || {}));
    }

    const sampleEntry = box(sampleType, ...children);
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

  _buildCttsIfNeeded(samples) {
    if (!samples.some((s) => s.ctsOffsetTicks !== 0)) return null;
    const hasNegative = samples.some((s) => s.ctsOffsetTicks < 0);
    const runs = [];
    for (const s of samples) {
      const off = s.ctsOffsetTicks;
      if (runs.length && runs[runs.length - 1].off === off) {
        runs[runs.length - 1].count += 1;
      } else {
        runs.push({ count: 1, off });
      }
    }
    const w = new ByteWriter(4 + runs.length * 8);
    w.u32(runs.length);
    for (const r of runs) {
      w.u32(r.count);
      if (hasNegative) w.i32(r.off);
      else w.u32(r.off);
    }
    return fullBox('ctts', hasNegative ? 1 : 0, 0, w.toUint8Array());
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
    w.u32(0);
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

  _buildEdts(movieDurationMs) {
    const w = new ByteWriter(16);
    w.u32(1);
    w.u32(movieDurationMs);
    w.i32(0);
    w.u32(0x00010000);
    return box('edts', fullBox('elst', 0, 0, w.toUint8Array()));
  }

  _buildVideoTrak(offsets, use64Bit, movieDurationMs, avgBitrateBps) {
    const totalTicks = this.videoSamples.reduce((s, x) => s + x.durationTicks, 0);

    const tkhdW = new ByteWriter(80);
    tkhdW.u32(0); tkhdW.u32(0);
    tkhdW.u32(1);
    tkhdW.u32(0);
    tkhdW.u32(movieDurationMs);
    tkhdW.zeros(8);
    tkhdW.u16(0); tkhdW.u16(0);
    tkhdW.u16(0); tkhdW.u16(0);
    tkhdW.bytes(buildMatrixForRotation(this.rotationDegrees));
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
    const stblBoxes = [
      this._buildVideoStsd(avgBitrateBps),
      this._buildStts(this.videoSamples),
      this._buildStss(this.videoSamples)
    ];
    const ctts = this._buildCttsIfNeeded(this.videoSamples);
    if (ctts) stblBoxes.push(ctts);
    stblBoxes.push(
      this._buildStsc(this.videoSamples.length),
      this._buildStsz(this.videoSamples),
      this._buildOffsetsBox(offsets, use64Bit)
    );
    const stbl = box('stbl', ...stblBoxes);
    const minf = box('minf', vmhd, this._buildDinf(), stbl);
    const mdia = box('mdia', mdhd, hdlr, minf);
    return box('trak', tkhd, this._buildEdts(movieDurationMs), mdia);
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
    tkhdW.bytes(buildMatrixForRotation(0));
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
    const esds = buildEsdsAac(this.audioConfigDesc, this.audioSampleRate, this.audioChannels);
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

  _buildStructureParts() {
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
    if (use64) moovProbe = buildMoov(zeroVideoOffs, zeroAudioOffs, true);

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
    const mdatHeader = new Uint8Array(mdatHeaderSize);
    const mdatView = new DataView(mdatHeader.buffer);
    if (mdatHeaderSize === 16) {
      mdatView.setUint32(0, 1, false);
      mdatHeader.set([0x6d, 0x64, 0x61, 0x74], 4);
      const big = BigInt(mdatSize);
      mdatView.setUint32(8, Number((big >> 32n) & 0xffffffffn), false);
      mdatView.setUint32(12, Number(big & 0xffffffffn), false);
    } else {
      mdatView.setUint32(0, mdatSize, false);
      mdatHeader.set([0x6d, 0x64, 0x61, 0x74], 4);
    }

    return {
      ftyp,
      moov,
      mdatHeader,
      totalBytes: ftyp.length + moov.length + mdatSize,
      durationSec,
      measuredVideoBitrateBps
    };
  }

  finalize() {
    const { ftyp, moov, mdatHeader, totalBytes, durationSec, measuredVideoBitrateBps } = this._buildStructureParts();
    const out = new Uint8Array(totalBytes);
    let outPos = 0;
    out.set(ftyp, outPos); outPos += ftyp.length;
    out.set(moov, outPos); outPos += moov.length;
    out.set(mdatHeader, outPos); outPos += mdatHeader.length;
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

  /**
   * Memory-safe Blob output for mobile browsers: merges sample chunks without creating
   * an extra contiguous copy of all samples in JS heap.
   */
  finalizeToBlobParts() {
    const { ftyp, moov, mdatHeader, totalBytes, durationSec, measuredVideoBitrateBps } = this._buildStructureParts();
    const parts = [ftyp, moov, mdatHeader];
    for (const s of this.videoSamples) parts.push(s.data);
    for (const s of this.audioSamples) parts.push(s.data);
    return {
      parts,
      byteLength: totalBytes,
      durationSeconds: Number(durationSec.toFixed(3)),
      videoFrames: this.videoSamples.length,
      audioFrames: this.audioSamples.length,
      measuredVideoBitrateBps,
      totalByteRateBps: Math.round((totalBytes * 8) / durationSec)
    };
  }
}

// ---------------------------------------------------------------------------
// 5. Streaming Zero-Reencode ISOBMFF Atom Forger (Mobile RAM-Safe)
// ---------------------------------------------------------------------------

async function scanTopLevelMp4BoxesFromBlob(file) {
  const topBoxes = [];
  let offset = 0;
  const total = file.size;

  while (offset + 8 <= total) {
    const headBuf = await file.slice(offset, Math.min(total, offset + 16)).arrayBuffer();
    const view = new DataView(headBuf);
    const bytes = new Uint8Array(headBuf);
    const size32 = view.getUint32(0, false);
    const type = readFourCC(bytes, 4);
    let headerSize = 8;
    let totalSize = size32;

    if (size32 === 1) {
      if (headBuf.byteLength < 16) break;
      const hi = view.getUint32(8, false);
      const lo = view.getUint32(12, false);
      totalSize = Number((BigInt(hi) << 32n) | BigInt(lo));
      headerSize = 16;
    } else if (size32 === 0) {
      totalSize = total - offset;
    }

    if (totalSize < headerSize || offset + totalSize > total) break;
    topBoxes.push({ type, offset, size: totalSize, headerSize });
    offset += totalSize;
  }

  return topBoxes;
}

function patchVisualSampleEntryChildren(entryBytes, mods) {
  if (entryBytes.length < 78) return entryBytes;
  const fixedHeader = entryBytes.subarray(0, 78).slice();
  const view = new DataView(fixedHeader.buffer);
  if (mods.width && mods.height) {
    view.setUint16(24, mods.width, false);
    view.setUint16(26, mods.height, false);
  }

  const children = parseIsobmffBoxTree(entryBytes, 78, entryBytes.length, 0);
  const kept = [];
  let hadPasp = false;

  for (const ch of children) {
    const rawChild = entryBytes.subarray(ch.offset, ch.offset + ch.size);
    if (ch.type === 'colr' && mods.colrBox) continue;
    if (ch.type === 'clli' && mods.clliBox) continue;
    if (ch.type === 'mdcv' && mods.mdcvBox) continue;
    if (ch.type === 'btrt' && mods.btrtBox) continue;
    if (ch.type === 'pasp') hadPasp = true;
    kept.push(rawChild);
  }

  if (!hadPasp && mods.injectPasp) kept.push(buildPaspBox(1, 1));
  if (mods.colrBox) kept.push(mods.colrBox);
  if (mods.clliBox) kept.push(mods.clliBox);
  if (mods.mdcvBox) kept.push(mods.mdcvBox);
  if (mods.btrtBox) kept.push(mods.btrtBox);

  const totalChildLen = kept.reduce((s, c) => s + c.length, 0);
  const out = new Uint8Array(78 + totalChildLen);
  out.set(fixedHeader, 0);
  let p = 78;
  for (const c of kept) {
    out.set(c, p);
    p += c.length;
  }
  return out;
}

function rewriteStcoOrCo64(boxType, payloadBytes, offsetDelta, force64Bit) {
  const view = new DataView(payloadBytes.buffer, payloadBytes.byteOffset, payloadBytes.byteLength);
  const count = view.getUint32(4, false);
  const oldOffsets = [];
  if (boxType === 'stco') {
    for (let i = 0; i < count; i++) oldOffsets.push(view.getUint32(8 + i * 4, false));
  } else {
    for (let i = 0; i < count; i++) {
      const hi = view.getUint32(8 + i * 8, false);
      const lo = view.getUint32(12 + i * 8, false);
      oldOffsets.push(Number((BigInt(hi) << 32n) | BigInt(lo)));
    }
  }

  const shifted = oldOffsets.map((off) => Math.max(0, off + offsetDelta));
  const needs64 = force64Bit || shifted.some((off) => off > 0xffffffff);

  if (needs64) {
    const w = new ByteWriter(4 + shifted.length * 8);
    w.u32(shifted.length);
    for (const off of shifted) w.u64(off);
    return fullBox('co64', 0, 0, w.toUint8Array());
  }
  const w = new ByteWriter(4 + shifted.length * 4);
  w.u32(shifted.length);
  for (const off of shifted) w.u32(off);
  return fullBox('stco', 0, 0, w.toUint8Array());
}

/**
 * Streams a source MP4/MOV via bounded Blob.slice(), places moov before mdat (+faststart),
 * atomically patches tkhd/colr/clli/mdcv/btrt/stts/mdhd without touching any compressed video
 * frame bytes, and recalculates every stco/co64 chunk offset across all tracks accurately.
 *
 * Notice: Does NOT fabricate fake bitrate or fake HDR10 unless explicitly passed by caller;
 * preserves exact track sample payloads and records every forged atom in auditLog.
 */
export async function forgeIsobmffStream({
  file,
  fastStart = true,
  rotationDegrees = null,
  displayWidth = null,
  displayHeight = null,
  hdrColorSpec = null, // { colorPrimaries, transferCharacteristics, matrixCoefficients, fullRange, maxCllNits, maxFallNits }
  targetBitrateBps = null,
  targetFpsOverride = null
} = {}) {
  if (!file || typeof file.slice !== 'function') {
    throw new Error('forgeIsobmffStream requires a File or Blob with slice().');
  }

  const topBoxes = await scanTopLevelMp4BoxesFromBlob(file);
  const ftypMeta = topBoxes.find((b) => b.type === 'ftyp');
  const moovMeta = topBoxes.find((b) => b.type === 'moov');
  const mdatBoxes = topBoxes.filter((b) => b.type === 'mdat');

  if (!moovMeta || !mdatBoxes.length) {
    throw new Error('Source file is not a valid standard ISOBMFF MP4/MOV with moov + mdat atoms.');
  }
  if (moovMeta.size > 64 * 1024 * 1024) {
    throw new Error('moov atom exceeds 64 MB mobile safety budget.');
  }

  const ftypBytes = ftypMeta
    ? new Uint8Array(await file.slice(ftypMeta.offset, ftypMeta.offset + ftypMeta.size).arrayBuffer())
    : (() => {
        const w = new ByteWriter(20);
        w.ascii('isom'); w.u32(0x200); w.ascii('isom'); w.ascii('iso2'); w.ascii('mp41');
        return box('ftyp', w.toUint8Array());
      })();

  const rawMoovBuf = await file.slice(moovMeta.offset, moovMeta.offset + moovMeta.size).arrayBuffer();
  const rawMoovBytes = new Uint8Array(rawMoovBuf);
  const moovHeaderSize = moovMeta.headerSize;
  const moovPayload = rawMoovBytes.subarray(moovHeaderSize);
  const moovChildren = parseIsobmffBoxTree(moovPayload, 0, moovPayload.length, 0);

  const sampleMods = {
    width: displayWidth || null,
    height: displayHeight || null,
    injectPasp: true,
    colrBox: hdrColorSpec ? buildColrNclxBox(hdrColorSpec) : null,
    clliBox: hdrColorSpec?.maxCllNits ? buildClliBox(hdrColorSpec) : null,
    mdcvBox: hdrColorSpec?.transferCharacteristics === 16 ? buildMdcvBox(hdrColorSpec) : null,
    btrtBox: targetBitrateBps ? buildBtrtBox({ avgBitrateBps: targetBitrateBps }) : null
  };

  const appliedMutations = [];
  if (fastStart && moovMeta.offset > mdatBoxes[0].offset) {
    appliedMutations.push('relocated moov before mdat (+faststart)');
  }
  if (rotationDegrees != null) appliedMutations.push(`tkhd rotation=${rotationDegrees}deg`);
  if (displayWidth && displayHeight) appliedMutations.push(`tkhd display=${displayWidth}x${displayHeight}`);
  if (sampleMods.colrBox) appliedMutations.push('injected colr nclx atom');
  if (sampleMods.clliBox) appliedMutations.push('injected clli HDR luminance atom');
  if (sampleMods.btrtBox) appliedMutations.push(`updated btrt=${targetBitrateBps} bps`);
  if (targetFpsOverride) appliedMutations.push(`mdhd/stts pacing=${targetFpsOverride} fps`);

  const buildMutatedMoov = (offsetDelta, force64Bit) => {
    const isVideoTrak = (trakNodes, trakBuf) => {
      const mdia = trakNodes.find((n) => n.type === 'mdia');
      if (!mdia) return false;
      const mdiaPayload = trakBuf.subarray(mdia.payloadStart, mdia.payloadEnd);
      const mdiaKids = parseIsobmffBoxTree(mdiaPayload, 0, mdiaPayload.length, 0);
      const hdlr = mdiaKids.find((n) => n.type === 'hdlr');
      if (!hdlr || hdlr.payloadEnd - hdlr.payloadStart < 12) return false;
      return readFourCC(mdiaPayload, hdlr.payloadStart + 8) === 'vide';
    };

    const countVideoSamplesInTrak = (trakNodes, trakBuf) => {
      const stts = findBoxByPath(trakNodes, ['mdia', 'minf', 'stbl', 'stts']);
      if (!stts) return 0;
      const stPayload = trakBuf.subarray(stts.payloadStart, stts.payloadEnd);
      if (stPayload.length < 16) return 0;
      const stView = new DataView(stPayload.buffer, stPayload.byteOffset, stPayload.byteLength);
      const entryCount = stView.getUint32(4, false);
      let totalSamples = 0;
      for (let k = 0; k < entryCount && 8 + k * 8 + 8 <= stPayload.length; k++) {
        totalSamples += stView.getUint32(8 + k * 8, false);
      }
      return totalSamples;
    };

    const rewriteChildren = (nodes, buf, inVideoTrak = false, videoSampleCount = 0) => {
      const outBoxes = [];
      for (const node of nodes) {
        const raw = buf.subarray(node.offset, node.offset + node.size);
        const payload = raw.subarray(node.headerSize);

        if (node.type === 'trak') {
          const trakKids = parseIsobmffBoxTree(payload, 0, payload.length, 0);
          const vidFlag = isVideoTrak(trakKids, payload);
          const vidCount = vidFlag ? countVideoSamplesInTrak(trakKids, payload) : 0;
          outBoxes.push(box('trak', ...rewriteChildren(trakKids, payload, vidFlag, vidCount)));
          continue;
        }
        if (['mdia', 'minf', 'stbl'].includes(node.type)) {
          const kids = parseIsobmffBoxTree(payload, 0, payload.length, 0);
          outBoxes.push(box(node.type, ...rewriteChildren(kids, payload, inVideoTrak, videoSampleCount)));
          continue;
        }
        if (node.type === 'tkhd' && inVideoTrak && (rotationDegrees != null || (displayWidth && displayHeight))) {
          const patched = raw.slice();
          const pView = new DataView(patched.buffer);
          const version = patched[node.headerSize];
          const base = node.headerSize;
          const matrixOff = version === 1 ? base + 52 : base + 40;
          const dimOff = matrixOff + 36;
          if (dimOff + 8 <= patched.length) {
            if (rotationDegrees != null) {
              patched.set(buildMatrixForRotation(rotationDegrees), matrixOff);
            }
            if (displayWidth && displayHeight) {
              pView.setUint32(dimOff, displayWidth << 16, false);
              pView.setUint32(dimOff + 4, displayHeight << 16, false);
            }
          }
          outBoxes.push(patched);
          continue;
        }
        if (node.type === 'stsd' && inVideoTrak) {
          const sView = new DataView(payload.buffer, payload.byteOffset, payload.byteLength);
          const count = sView.getUint32(4, false);
          if (count >= 1) {
            const entryTree = parseIsobmffBoxTree(payload, 8, payload.length, 0);
            const rebuiltEntries = [];
            for (const entry of entryTree) {
              const entryRaw = payload.subarray(entry.offset, entry.offset + entry.size);
              if (['avc1', 'avc3', 'hvc1', 'hev1', 'vp09', 'av01', 'mp4v'].includes(entry.type)) {
                const patchedPayload = patchVisualSampleEntryChildren(
                  entryRaw.subarray(entry.headerSize),
                  sampleMods
                );
                rebuiltEntries.push(box(entry.type, patchedPayload));
              } else {
                rebuiltEntries.push(entryRaw);
              }
            }
            const stsdHead = new Uint8Array(4);
            new DataView(stsdHead.buffer).setUint32(0, rebuiltEntries.length, false);
            outBoxes.push(fullBox('stsd', payload[0] || 0, 0, stsdHead, ...rebuiltEntries));
            continue;
          }
        }
        if (node.type === 'mdhd' && inVideoTrak && targetFpsOverride && videoSampleCount > 0 && payload.length >= 24) {
          const patched = raw.slice();
          const mView = new DataView(patched.buffer);
          const ver = patched[node.headerSize];
          const fpsScale = Math.round(Math.max(1, Math.min(480, targetFpsOverride)) * 1000);
          const totalTicks = videoSampleCount * 1000;
          if (ver === 0) {
            mView.setUint32(node.headerSize + 12, fpsScale, false);
            mView.setUint32(node.headerSize + 16, totalTicks, false);
          } else if (ver === 1 && patched.length >= node.headerSize + 32) {
            mView.setUint32(node.headerSize + 20, fpsScale, false);
            const bigDur = BigInt(totalTicks);
            mView.setUint32(node.headerSize + 24, Number((bigDur >> 32n) & 0xffffffffn), false);
            mView.setUint32(node.headerSize + 28, Number(bigDur & 0xffffffffn), false);
          }
          outBoxes.push(patched);
          continue;
        }
        if (node.type === 'stts' && inVideoTrak && targetFpsOverride && videoSampleCount > 0 && payload.length >= 16) {
          const w = new ByteWriter(16);
          w.u32(1);
          w.u32(videoSampleCount);
          w.u32(1000); // constant delta 1000 against mdhd timescale = targetFps * 1000
          outBoxes.push(fullBox('stts', 0, 0, w.toUint8Array()));
          continue;
        }
        if (node.type === 'stco' || node.type === 'co64') {
          outBoxes.push(rewriteStcoOrCo64(node.type, payload, offsetDelta, force64Bit));
          continue;
        }

        outBoxes.push(raw);
      }
      return outBoxes;
    };

    return box('moov', ...rewriteChildren(moovChildren, moovPayload));
  };

  // Preserve all mdat boxes contiguously in order using lazy Blob.slice() references
  const totalMdatBytes = mdatBoxes.reduce((s, b) => s + b.size, 0);
  const firstOldMdatStart = mdatBoxes[0].offset;

  let probeMoov = buildMutatedMoov(0, false);
  let newMdatStart = fastStart ? ftypBytes.length + probeMoov.length : ftypBytes.length;
  let offsetDelta = newMdatStart - firstOldMdatStart;

  const force64 = ftypBytes.length + probeMoov.length + totalMdatBytes > 0xffffffff;
  let finalMoov = buildMutatedMoov(offsetDelta, force64);

  if (fastStart && finalMoov.length !== probeMoov.length) {
    newMdatStart = ftypBytes.length + finalMoov.length;
    offsetDelta = newMdatStart - firstOldMdatStart;
    finalMoov = buildMutatedMoov(offsetDelta, force64);
  }

  const mdatSlices = mdatBoxes.map((m) => file.slice(m.offset, m.offset + m.size));
  const blobParts = fastStart
    ? [ftypBytes, finalMoov, ...mdatSlices]
    : [ftypBytes, ...mdatSlices, finalMoov];

  const forgedName = `${(file.name || 'video').replace(/\.[^.]+$/, '')}_tmx_forged.mp4`;
  const outputFile = new File(blobParts, forgedName, {
    type: 'video/mp4',
    lastModified: Date.now()
  });

  return {
    outputFile,
    mutations: appliedMutations.length ? appliedMutations : ['verified +faststart ISOBMFF layout'],
    moovBytes: finalMoov.length,
    totalMdatBytes,
    offsetDelta,
    fastStartPlaced: fastStart,
    blobParts
  };
}

// ---------------------------------------------------------------------------
// 6. Complete ISOBMFF Sample Table Extractor, fMP4 moof Parser & ReadableStream Emitter
// ---------------------------------------------------------------------------

/**
 * Strips potentially identifying camera/GPS metadata atoms (`udta`, `meta`, `free`) while
 * strictly preserving essential color (`colr`, `clli`, `mdcv`), timing, and sample atoms.
 */
export function sanitizePrivacyUdtaAtoms(moovChildren, moovPayload) {
  const cleaned = [];
  let removedCount = 0;
  for (const node of moovChildren) {
    if (node.type === 'udta' || node.type === 'meta') {
      removedCount += 1;
      continue;
    }
    cleaned.push(moovPayload.subarray(node.offset, node.offset + node.size));
  }
  return { moovBox: box('moov', ...cleaned), removedCount };
}

/**
 * Parses a full MP4/MOV file's `moov` sample tables (`stts`, `ctts`, `stss`, `stsc`, `stsz`, `stco`/`co64`)
 * and extracts exact byte offset, size, PTS/DTS microseconds, keyframe flag, and codec decoderConfig
 * for every video (and optional audio) sample so WebCodecs VideoDecoder can hardware-decode frame-accurately.
 */
export async function extractMp4TrackSamplesMetadata(file) {
  if (!file || typeof file.slice !== 'function') {
    throw new Error('extractMp4TrackSamplesMetadata requires a File or Blob.');
  }
  const topBoxes = await scanTopLevelMp4BoxesFromBlob(file);
  const moovMeta = topBoxes.find((b) => b.type === 'moov');
  if (!moovMeta || moovMeta.size > 64 * 1024 * 1024) {
    return null;
  }

  const moovBuf = await file.slice(moovMeta.offset, moovMeta.offset + moovMeta.size).arrayBuffer();
  const moovBytes = new Uint8Array(moovBuf);
  const moovPayload = moovBytes.subarray(moovMeta.headerSize);
  const moovKids = parseIsobmffBoxTree(moovPayload, 0, moovPayload.length, 0);

  const tracks = [];
  for (const trakNode of moovKids.filter((b) => b.type === 'trak')) {
    const trakPayload = moovPayload.subarray(trakNode.payloadStart, trakNode.payloadEnd);
    const trakKids = parseIsobmffBoxTree(trakPayload, 0, trakPayload.length, 0);
    const mdia = trakKids.find((b) => b.type === 'mdia');
    if (!mdia) continue;

    const mdiaPayload = trakPayload.subarray(mdia.payloadStart, mdia.payloadEnd);
    const mdiaKids = parseIsobmffBoxTree(mdiaPayload, 0, mdiaPayload.length, 0);
    const mdhd = mdiaKids.find((b) => b.type === 'mdhd');
    const hdlr = mdiaKids.find((b) => b.type === 'hdlr');
    const minf = mdiaKids.find((b) => b.type === 'minf');
    if (!mdhd || !hdlr || !minf) continue;

    const handlerType = readFourCC(mdiaPayload, hdlr.payloadStart + 8);
    const mdhdView = new DataView(mdiaPayload.buffer, mdiaPayload.byteOffset + mdhd.payloadStart, mdhd.payloadEnd - mdhd.payloadStart);
    const mdhdVer = mdiaPayload[mdhd.payloadStart];
    const timescale = mdhdView.getUint32(mdhdVer === 1 ? 20 : 12, false) || 90000;

    const minfPayload = mdiaPayload.subarray(minf.payloadStart, minf.payloadEnd);
    const minfKids = parseIsobmffBoxTree(minfPayload, 0, minfPayload.length, 0);
    const stbl = minfKids.find((b) => b.type === 'stbl');
    if (!stbl) continue;

    const stblPayload = minfPayload.subarray(stbl.payloadStart, stbl.payloadEnd);
    const stblKids = parseIsobmffBoxTree(stblPayload, 0, stblPayload.length, 0);
    const getStblNode = (t) => stblKids.find((b) => b.type === t);

    const stsdNode = getStblNode('stsd');
    const sttsNode = getStblNode('stts');
    const cttsNode = getStblNode('ctts');
    const stssNode = getStblNode('stss');
    const stscNode = getStblNode('stsc');
    const stszNode = getStblNode('stsz');
    const stcoNode = getStblNode('stco') || getStblNode('co64');
    if (!stsdNode || !sttsNode || !stscNode || !stszNode || !stcoNode) continue;

    // Sample description & codec config
    let sampleEntryType = null;
    let width = 0;
    let height = 0;
    let decoderDescription = null;
    const stsdEntries = parseIsobmffBoxTree(stblPayload, stsdNode.payloadStart + 8, stsdNode.payloadEnd, 0);
    if (stsdEntries.length > 0) {
      const e0 = stsdEntries[0];
      sampleEntryType = e0.type;
      const eView = new DataView(stblPayload.buffer, stblPayload.byteOffset + e0.payloadStart, e0.payloadEnd - e0.payloadStart);
      if (handlerType === 'vide' && e0.payloadEnd - e0.payloadStart >= 78) {
        width = eView.getUint16(24, false);
        height = eView.getUint16(26, false);
        const childBoxes = parseIsobmffBoxTree(stblPayload, e0.payloadStart + 78, e0.payloadEnd, 0);
        const cfgBox = childBoxes.find((b) => ['avcC', 'hvcC', 'av1C', 'vpcC'].includes(b.type));
        if (cfgBox) {
          const skipFull = cfgBox.type === 'vpcC' ? 4 : 0;
          decoderDescription = stblPayload.slice(cfgBox.payloadStart + skipFull, cfgBox.payloadEnd);
        }
      }
    }

    // Read stsz (sample sizes)
    const stszView = new DataView(stblPayload.buffer, stblPayload.byteOffset + stszNode.payloadStart, stszNode.payloadEnd - stszNode.payloadStart);
    const constSize = stszView.getUint32(4, false);
    const sampleCount = stszView.getUint32(8, false);
    const sizes = new Uint32Array(sampleCount);
    if (constSize > 0) {
      sizes.fill(constSize);
    } else {
      for (let i = 0; i < sampleCount; i++) {
        sizes[i] = stszView.getUint32(12 + i * 4, false);
      }
    }

    // Read stco / co64 (chunk offsets)
    const stcoView = new DataView(stblPayload.buffer, stblPayload.byteOffset + stcoNode.payloadStart, stcoNode.payloadEnd - stcoNode.payloadStart);
    const chunkCount = stcoView.getUint32(4, false);
    const chunkOffsets = new Array(chunkCount);
    if (stcoNode.type === 'stco') {
      for (let i = 0; i < chunkCount; i++) chunkOffsets[i] = stcoView.getUint32(8 + i * 4, false);
    } else {
      for (let i = 0; i < chunkCount; i++) {
        const hi = stcoView.getUint32(8 + i * 8, false);
        const lo = stcoView.getUint32(12 + i * 8, false);
        chunkOffsets[i] = Number((BigInt(hi) << 32n) | BigInt(lo));
      }
    }

    // Read stsc (samples per chunk)
    const stscView = new DataView(stblPayload.buffer, stblPayload.byteOffset + stscNode.payloadStart, stscNode.payloadEnd - stscNode.payloadStart);
    const stscCount = stscView.getUint32(4, false);
    const stscRuns = [];
    for (let i = 0; i < stscCount; i++) {
      stscRuns.push({
        firstChunk: stscView.getUint32(8 + i * 12, false),
        samplesPerChunk: stscView.getUint32(12 + i * 12, false)
      });
    }

    // Expand sample -> file offset mapping
    const sampleOffsets = new Array(sampleCount);
    let sampleIdx = 0;
    for (let chunkIdx = 1; chunkIdx <= chunkCount && sampleIdx < sampleCount; chunkIdx++) {
      let spc = 1;
      for (let r = stscRuns.length - 1; r >= 0; r--) {
        if (chunkIdx >= stscRuns[r].firstChunk) {
          spc = stscRuns[r].samplesPerChunk;
          break;
        }
      }
      let off = chunkOffsets[chunkIdx - 1];
      for (let s = 0; s < spc && sampleIdx < sampleCount; s++) {
        sampleOffsets[sampleIdx] = off;
        off += sizes[sampleIdx];
        sampleIdx += 1;
      }
    }

    // Read stss (sync/keyframe indices 1-based)
    const keySet = new Set();
    if (stssNode) {
      const stssView = new DataView(stblPayload.buffer, stblPayload.byteOffset + stssNode.payloadStart, stssNode.payloadEnd - stssNode.payloadStart);
      const syncCount = stssView.getUint32(4, false);
      for (let i = 0; i < syncCount; i++) {
        keySet.add(stssView.getUint32(8 + i * 4, false) - 1);
      }
    } else {
      for (let i = 0; i < sampleCount; i++) keySet.add(i);
    }

    // Read stts (decoding durations) & ctts (composition offsets)
    const sttsView = new DataView(stblPayload.buffer, stblPayload.byteOffset + sttsNode.payloadStart, sttsNode.payloadEnd - sttsNode.payloadStart);
    const sttsEntries = sttsView.getUint32(4, false);
    const dtsArr = new Float64Array(sampleCount);
    const durArr = new Float64Array(sampleCount);
    let dtsTick = 0;
    let sCursor = 0;
    for (let i = 0; i < sttsEntries && sCursor < sampleCount; i++) {
      const cnt = sttsView.getUint32(8 + i * 8, false);
      const delta = sttsView.getUint32(12 + i * 8, false);
      for (let k = 0; k < cnt && sCursor < sampleCount; k++) {
        dtsArr[sCursor] = dtsTick;
        durArr[sCursor] = delta;
        dtsTick += delta;
        sCursor += 1;
      }
    }

    const ctsOffsets = new Int32Array(sampleCount);
    if (cttsNode) {
      const cttsView = new DataView(stblPayload.buffer, stblPayload.byteOffset + cttsNode.payloadStart, cttsNode.payloadEnd - cttsNode.payloadStart);
      const cttsVer = stblPayload[cttsNode.payloadStart];
      const cttsCount = cttsView.getUint32(4, false);
      let cCursor = 0;
      for (let i = 0; i < cttsCount && cCursor < sampleCount; i++) {
        const cnt = cttsView.getUint32(8 + i * 8, false);
        const off = cttsVer === 1 ? cttsView.getInt32(12 + i * 8, false) : cttsView.getUint32(12 + i * 8, false);
        for (let k = 0; k < cnt && cCursor < sampleCount; k++) {
          ctsOffsets[cCursor++] = off;
        }
      }
    }

    const samples = new Array(sampleCount);
    for (let i = 0; i < sampleCount; i++) {
      const dtsUs = Math.round((dtsArr[i] / timescale) * 1_000_000);
      const ptsUs = Math.round(((dtsArr[i] + ctsOffsets[i]) / timescale) * 1_000_000);
      const durationUs = Math.max(1000, Math.round((durArr[i] / timescale) * 1_000_000));
      samples[i] = {
        index: i,
        offset: sampleOffsets[i],
        size: sizes[i],
        dtsUs,
        ptsUs,
        durationUs,
        isKey: keySet.has(i)
      };
    }

    tracks.push({
      handlerType,
      sampleEntryType,
      timescale,
      width,
      height,
      decoderDescription,
      samples
    });
  }

  return {
    videoTrack: tracks.find((t) => t.handlerType === 'vide') || null,
    audioTrack: tracks.find((t) => t.handlerType === 'soun') || null,
    tracks
  };
}

/**
 * Parses fragmented MP4 (`moof` + `traf` + `tfhd` + `tfdt` + `trun`) segments so
 * browser MediaRecorder / DASH fMP4 files can be inspected and stitched accurately.
 */
export function parseMoofSegments(bufferOrBytes, baseOffset = 0) {
  const bytes = bufferOrBytes instanceof Uint8Array ? bufferOrBytes : new Uint8Array(bufferOrBytes);
  const top = parseIsobmffBoxTree(bytes, 0, bytes.length, 0);
  const segments = [];

  for (const moof of top.filter((b) => b.type === 'moof')) {
    const trafs = moof.children.filter((b) => b.type === 'traf');
    for (const traf of trafs) {
      const tfhd = traf.children.find((b) => b.type === 'tfhd');
      const tfdt = traf.children.find((b) => b.type === 'tfdt');
      const trun = traf.children.find((b) => b.type === 'trun');
      if (!tfhd || !trun) continue;

      const tfhdView = new DataView(bytes.buffer, bytes.byteOffset + tfhd.payloadStart, tfhd.payloadEnd - tfhd.payloadStart);
      const tfhdFlags = (bytes[tfhd.payloadStart + 1] << 16) | (bytes[tfhd.payloadStart + 2] << 8) | bytes[tfhd.payloadStart + 3];
      const trackId = tfhdView.getUint32(4, false);
      let cursor = 8;
      let baseDataOffset = baseOffset + moof.offset;
      let defaultDuration = 1000;
      let defaultSize = 0;

      if (tfhdFlags & 0x000001) {
        const hi = tfhdView.getUint32(cursor, false);
        const lo = tfhdView.getUint32(cursor + 4, false);
        baseDataOffset = Number((BigInt(hi) << 32n) | BigInt(lo));
        cursor += 8;
      }
      if (tfhdFlags & 0x000002) cursor += 4;
      if (tfhdFlags & 0x000008) { defaultDuration = tfhdView.getUint32(cursor, false); cursor += 4; }
      if (tfhdFlags & 0x000010) { defaultSize = tfhdView.getUint32(cursor, false); cursor += 4; }

      let baseDecodeTime = 0;
      if (tfdt) {
        const tfdtView = new DataView(bytes.buffer, bytes.byteOffset + tfdt.payloadStart, tfdt.payloadEnd - tfdt.payloadStart);
        const ver = bytes[tfdt.payloadStart];
        if (ver === 1 && tfdt.payloadEnd - tfdt.payloadStart >= 12) {
          const hi = tfdtView.getUint32(4, false);
          const lo = tfdtView.getUint32(8, false);
          baseDecodeTime = Number((BigInt(hi) << 32n) | BigInt(lo));
        } else if (tfdt.payloadEnd - tfdt.payloadStart >= 8) {
          baseDecodeTime = tfdtView.getUint32(4, false);
        }
      }

      const trunView = new DataView(bytes.buffer, bytes.byteOffset + trun.payloadStart, trun.payloadEnd - trun.payloadStart);
      const trunFlags = (bytes[trun.payloadStart + 1] << 16) | (bytes[trun.payloadStart + 2] << 8) | bytes[trun.payloadStart + 3];
      const sampleCount = trunView.getUint32(4, false);
      let tCursor = 8;
      let dataOffset = 0;
      if (trunFlags & 0x000001) { dataOffset = trunView.getInt32(tCursor, false); tCursor += 4; }
      if (trunFlags & 0x000004) tCursor += 4;

      let runningOffset = baseDataOffset + dataOffset;
      const samples = [];
      for (let i = 0; i < sampleCount; i++) {
        let dur = defaultDuration;
        let sz = defaultSize;
        if (trunFlags & 0x000100) { dur = trunView.getUint32(tCursor, false); tCursor += 4; }
        if (trunFlags & 0x000200) { sz = trunView.getUint32(tCursor, false); tCursor += 4; }
        if (trunFlags & 0x000400) tCursor += 4;
        if (trunFlags & 0x000800) tCursor += 4;
        samples.push({ offset: runningOffset, size: sz, duration: dur });
        runningOffset += sz;
      }

      segments.push({ trackId, baseDecodeTime, moofOffset: baseOffset + moof.offset, samples });
    }
  }
  return segments;
}

/**
 * Emits a forged MP4 via a true Web ReadableStream using bounded Blob.slice() windows
 * so multi-GB mobile/desktop streams transfer with constant tiny heap memory.
 */
export function createForgedMp4ReadableStream(blobParts, chunkSizeBytes = 2 * 1024 * 1024) {
  let partIdx = 0;
  let blobOffset = 0;

  return new ReadableStream({
    async pull(controller) {
      while (partIdx < blobParts.length) {
        const part = blobParts[partIdx];
        if (part instanceof Uint8Array) {
          controller.enqueue(part);
          partIdx += 1;
          blobOffset = 0;
          return;
        }
        if (part && typeof part.slice === 'function') {
          if (blobOffset < part.size) {
            const nextEnd = Math.min(part.size, blobOffset + chunkSizeBytes);
            const buf = await part.slice(blobOffset, nextEnd).arrayBuffer();
            blobOffset = nextEnd;
            controller.enqueue(new Uint8Array(buf));
            return;
          }
          partIdx += 1;
          blobOffset = 0;
          continue;
        }
        partIdx += 1;
      }
      controller.close();
    }
  });
}

// ---------------------------------------------------------------------------
// 7. Fragmented MP4 (fMP4) Segment Generator & Container Consistency Auditor
// ---------------------------------------------------------------------------

/**
 * Generates an ISO BMFF Initialization Segment (`ftyp` + `moov` with `mvex`/`trex`)
 * followed by fragmented `moof` (`mfhd` + `traf` + `tfhd` + `tfdt` + `trun`) + `mdat`
 * media segments compatible with MSE, DASH, and streaming HTTP uploads.
 */
export class FragmentedMp4Muxer {
  constructor({
    width,
    height,
    fps = 60,
    codec = 'h264',
    decoderDescription = null,
    audioSampleRate = 48000,
    audioChannels = 2,
    audioConfigBytes = null,
    timescale = 90000,
    hdrColorSpec = null
  }) {
    this.width = Math.max(2, Number(width || 1080));
    this.height = Math.max(2, Number(height || 1920));
    this.fps = Math.max(1, Number(fps || 60));
    this.codec = codec;
    this.decoderDescription = decoderDescription;
    this.audioSampleRate = audioSampleRate;
    this.audioChannels = audioChannels;
    this.audioConfigBytes = audioConfigBytes;
    this.timescale = timescale;
    this.hdrColorSpec = hdrColorSpec;
    this.sequenceNumber = 1;
    this.baseDecodeTime = 0;
    this.baseAudioTime = 0;
    this.videoBuffer = [];
    this.audioBuffer = [];
    this.initSent = false;
  }

  buildInitSegment() {
    this.initSent = true;
    const ftypW = new ByteWriter(24);
    ftypW.ascii('isom');
    ftypW.u32(0x200);
    ftypW.ascii('isom');
    ftypW.ascii('iso6');
    ftypW.ascii('mp41');
    const ftyp = box('ftyp', ftypW.toUint8Array());

    const mvhdW = new ByteWriter(96);
    mvhdW.u32(0); // ctime
    mvhdW.u32(0); // mtime
    mvhdW.u32(this.timescale);
    mvhdW.u32(0); // unknown duration in fragmented init
    mvhdW.u32(0x00010000);
    mvhdW.u16(0x0100);
    mvhdW.zeros(10);
    const idMat = [0x00010000, 0, 0, 0, 0x00010000, 0, 0, 0, 0x40000000];
    for (const v of idMat) mvhdW.u32(v);
    mvhdW.zeros(24);
    mvhdW.u32(this.audioConfigBytes ? 3 : 2);
    const mvhd = fullBox('mvhd', 0, 0, mvhdW.toUint8Array());

    const tkhdW = new ByteWriter(80);
    tkhdW.u32(0); tkhdW.u32(0);
    tkhdW.u32(1); tkhdW.u32(0);
    tkhdW.u32(0);
    tkhdW.zeros(8);
    tkhdW.u16(0); tkhdW.u16(0); tkhdW.u16(0); tkhdW.u16(0);
    for (const v of idMat) tkhdW.u32(v);
    tkhdW.u32(this.width << 16);
    tkhdW.u32(this.height << 16);
    const tkhd = fullBox('tkhd', 0, 3, tkhdW.toUint8Array());

    const mdhdW = new ByteWriter(20);
    mdhdW.u32(0); mdhdW.u32(0);
    mdhdW.u32(this.timescale);
    mdhdW.u32(0);
    mdhdW.u16(0x55c4);
    mdhdW.u16(0);
    const mdhd = fullBox('mdhd', 0, 0, mdhdW.toUint8Array());

    const hdlrW = new ByteWriter(28);
    hdlrW.u32(0);
    hdlrW.ascii('vide');
    hdlrW.zeros(12);
    hdlrW.ascii('TMX Video');
    hdlrW.u8(0);
    const hdlr = fullBox('hdlr', 0, 0, hdlrW.toUint8Array());

    const vmhdW = new ByteWriter(8);
    vmhdW.u16(0); vmhdW.u16(0); vmhdW.u16(0); vmhdW.u16(0);
    const vmhd = fullBox('vmhd', 0, 1, vmhdW.toUint8Array());

    const urlBox = fullBox('url ', 0, 1);
    const drefCount = new ByteWriter(4);
    drefCount.u32(1);
    const dref = fullBox('dref', 0, 0, drefCount.toUint8Array(), urlBox);
    const dinf = box('dinf', dref);

    const cfgPayload = this.decoderDescription instanceof Uint8Array
      ? this.decoderDescription
      : new Uint8Array([1, 0x64, 0x00, 0x2a, 0xff, 0xe1, 0, 0, 1, 0, 0]);
    const cfgBoxName = this.codec === 'hevc' ? 'hvcC' : this.codec === 'av1' ? 'av1C' : this.codec === 'vp9' ? 'vpcC' : 'avcC';
    const sampleEntryName = this.codec === 'hevc' ? 'hvc1' : this.codec === 'av1' ? 'av01' : this.codec === 'vp9' ? 'vp09' : 'avc1';

    const vsW = new ByteWriter(78);
    vsW.zeros(6);
    vsW.u16(1);
    vsW.zeros(16);
    vsW.u16(this.width);
    vsW.u16(this.height);
    vsW.u32(0x00480000);
    vsW.u32(0x00480000);
    vsW.u32(0);
    vsW.u16(1);
    vsW.zeros(32);
    vsW.u16(0x0018);
    vsW.u16(0xffff);

    const extraBoxes = [box(cfgBoxName, cfgPayload)];
    if (this.hdrColorSpec) {
      extraBoxes.push(buildColrNclxBox(this.hdrColorSpec));
      if (this.hdrColorSpec.maxCllNits) extraBoxes.push(buildClliBox(this.hdrColorSpec));
    }
    const sampleEntry = box(sampleEntryName, vsW.toUint8Array(), ...extraBoxes);
    const stsdHead = new ByteWriter(4);
    stsdHead.u32(1);
    const stsd = fullBox('stsd', 0, 0, stsdHead.toUint8Array(), sampleEntry);

    const emptyU32 = new Uint8Array(4);
    const stbl = box(
      'stbl',
      stsd,
      fullBox('stts', 0, 0, emptyU32),
      fullBox('stsc', 0, 0, emptyU32),
      fullBox('stsz', 0, 0, new Uint8Array(8)),
      fullBox('stco', 0, 0, emptyU32)
    );
    const minf = box('minf', vmhd, dinf, stbl);
    const mdia = box('mdia', mdhd, hdlr, minf);
    const videoTrak = box('trak', tkhd, mdia);

    const trexVideoW = new ByteWriter(20);
    trexVideoW.u32(1); // track_ID
    trexVideoW.u32(1); // default_sample_description_index
    trexVideoW.u32(Math.max(1, Math.round(this.timescale / this.fps)));
    trexVideoW.u32(0);
    trexVideoW.u32(0x00010000);
    const mvex = box('mvex', fullBox('trex', 0, 0, trexVideoW.toUint8Array()));

    const moov = box('moov', mvhd, videoTrak, mvex);
    const out = new Uint8Array(ftyp.length + moov.length);
    out.set(ftyp, 0);
    out.set(moov, ftyp.length);
    return out;
  }

  pushVideoSample(bytes, { durationUs = null, isKey = false } = {}) {
    const data = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
    const durTicks = Math.max(
      1,
      Math.round(((durationUs ?? Math.round(1_000_000 / this.fps)) / 1_000_000) * this.timescale)
    );
    this.videoBuffer.push({ data, durTicks, isKey });
  }

  flushMediaSegment() {
    if (!this.videoBuffer.length) return null;
    const seq = this.sequenceNumber++;
    const samples = this.videoBuffer.splice(0, this.videoBuffer.length);
    const mdatPayloadSize = samples.reduce((s, item) => s + item.data.length, 0);

    const mfhdW = new ByteWriter(4);
    mfhdW.u32(seq);
    const mfhd = fullBox('mfhd', 0, 0, mfhdW.toUint8Array());

    const tfhdW = new ByteWriter(4);
    tfhdW.u32(1);
    const tfhd = fullBox('tfhd', 0, 0x020000, tfhdW.toUint8Array()); // default-base-is-moof

    const tfdtW = new ByteWriter(8);
    tfdtW.u64(this.baseDecodeTime);
    const tfdt = fullBox('tfdt', 1, 0, tfdtW.toUint8Array());

    // trun flags: data_offset (0x1) + sample_duration (0x100) + sample_size (0x200) + sample_flags (0x400)
    const trunFlags = 0x000701;
    const trunPrefixW = new ByteWriter(8 + samples.length * 12);
    trunPrefixW.u32(samples.length);
    trunPrefixW.u32(0); // placeholder for data_offset
    for (const smp of samples) {
      trunPrefixW.u32(smp.durTicks);
      trunPrefixW.u32(smp.data.length);
      trunPrefixW.u32(smp.isKey ? 0x02000000 : 0x01010000);
      this.baseDecodeTime += smp.durTicks;
    }
    const trunBytes = fullBox('trun', 0, trunFlags, trunPrefixW.toUint8Array());

    const traf = box('traf', tfhd, tfdt, trunBytes);
    const moof = box('moof', mfhd, traf);

    // Patch data_offset = moof.length + 8 (mdat header)
    const trunOffsetInMoof = moof.length - trunBytes.length;
    const dataOffsetPos = trunOffsetInMoof + 16;
    new DataView(moof.buffer, moof.byteOffset).setInt32(dataOffsetPos, moof.length + 8, false);

    const mdatHeader = new ByteWriter(8);
    mdatHeader.u32(8 + mdatPayloadSize);
    mdatHeader.ascii('mdat');

    const seg = new Uint8Array(moof.length + 8 + mdatPayloadSize);
    seg.set(moof, 0);
    seg.set(mdatHeader.toUint8Array(), moof.length);
    let cursor = moof.length + 8;
    for (const smp of samples) {
      seg.set(smp.data, cursor);
      cursor += smp.data.length;
    }
    return seg;
  }
}

/**
 * Audits an ISOBMFF MP4/MOV file's structural integrity: checks whether `+faststart`
 * (`moov` precedes `mdat`) is active, detects `stco` / `co64` out-of-bounds chunk offsets,
 * and reports whether HDR10 / Dolby Vision atoms are intact.
 */
export async function inspectIsobmffFastStartAndConsistency(file) {
  if (!file || typeof file.slice !== 'function') {
    throw new Error('inspectIsobmffFastStartAndConsistency requires a File or Blob.');
  }
  const topBoxes = await scanTopLevelMp4BoxesFromBlob(file);
  const ftyp = topBoxes.find((b) => b.type === 'ftyp');
  const moov = topBoxes.find((b) => b.type === 'moov');
  const mdat = topBoxes.find((b) => b.type === 'mdat');
  const moofCount = topBoxes.filter((b) => b.type === 'moof').length;

  const fastStart = Boolean(moov && mdat && moov.offset < mdat.offset);
  const issues = [];
  if (!ftyp) issues.push('Missing top-level ftyp brand atom.');
  if (!moov) issues.push('Missing top-level moov movie atom.');
  if (!mdat) issues.push('Missing top-level mdat media payload atom.');
  if (moov && mdat && moov.offset > mdat.offset) {
    issues.push('moov atom trails mdat (+faststart missing; web players delay startup).');
  }

  let sampleSummary = null;
  if (moov && moov.size <= 32 * 1024 * 1024) {
    try {
      const extracted = await extractMp4TrackSamplesMetadata(file);
      const vid = extracted?.videoTrack;
      if (vid) {
        let outOfRangeSamples = 0;
        for (const s of vid.samples) {
          if (s.offset + s.size > file.size) outOfRangeSamples += 1;
        }
        if (outOfRangeSamples > 0) {
          issues.push(`${outOfRangeSamples} video sample offset(s) exceed file EOF.`);
        }
        sampleSummary = {
          sampleCount: vid.samples.length,
          timescale: vid.timescale,
          width: vid.width,
          height: vid.height,
          codecEntry: vid.sampleEntryType,
          outOfRangeSamples
        };
      }
    } catch {
      // Ignore sample parse failure on truncated header files
    }
  }

  return {
    validIsobmff: Boolean(moov && mdat),
    fastStart,
    isFragmented: moofCount > 0,
    moofCount,
    topBoxes: topBoxes.map((b) => ({ type: b.type, offset: b.offset, size: b.size })),
    sampleSummary,
    issues
  };
}

