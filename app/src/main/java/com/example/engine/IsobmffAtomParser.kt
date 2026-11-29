package com.example.engine

import com.example.model.ContainerAtomSummary
import com.example.model.ParsedContainerInfo
import java.nio.ByteBuffer
import java.nio.ByteOrder
import kotlin.math.round

/**
 * Pure-Kotlin binary container parser for ISOBMFF (MP4/MOV/M4V) and EBML (WebM/MKV).
 * Cross-checks codec profiles, bit depth, chroma subsampling, GOP stats, ST.2086 mastering
 * display metadata, MaxCLL/MaxFALL, and Dolby Vision atoms without inferring from filenames.
 */
object IsobmffAtomParser {

    private val CONTAINER_BOXES = setOf("moov", "trak", "mdia", "minf", "stbl", "edts", "udta", "meta")
    private val VIDEO_SAMPLE_ENTRIES = setOf("avc1", "avc3", "hvc1", "hev1", "dvhe", "dvh1", "av01", "vp09")
    private val AUDIO_SAMPLE_ENTRIES = setOf("mp4a", "Opus", "ac-3", "ec-3", "sowt", "twos")

    private class MutableParseState {
        var containerFormat: String? = null
        var majorBrand: String? = null
        var videoCodec: String? = null
        var videoProfile: String? = null
        var bitDepth: Int? = null
        var chromaSubsampling: String? = null
        var pixelFormat: String? = null
        var width: Int? = null
        var height: Int? = null
        var fps: Double? = null
        var avgGopFrames: Double? = null
        var keyframeCount: Int? = null
        var totalVideoFrames: Int? = null
        var videoBitrateBps: Long? = null
        var audioCodec: String? = null
        var audioSampleRateHz: Int? = null
        var audioChannels: Int? = null
        var audioBitrateBps: Long? = null
        var colorPrimaries: String? = null
        var colorTransfer: String? = null
        var matrixCoefficients: String? = null
        var hdrFormat: String? = null
        var dolbyVisionProfile: String? = null
        var maxCllNits: Int? = null
        var maxFallNits: Int? = null
        var masteringDisplaySummary: String? = null
        var durationSeconds: Double? = null
        val atoms = mutableListOf<ContainerAtomSummary>()
    }

    private data class TrackContext(
        var handlerType: String? = null,
        var mediaTimescale: Long = 0L
    )

    fun parse(bytes: ByteArray): ParsedContainerInfo {
        if (bytes.size < 12) return ParsedContainerInfo(containerFormat = "UNKNOWN (<12 bytes)")
        val state = MutableParseState()

        // EBML (WebM / MKV)
        if (bytes[0] == 0x1a.toByte() && bytes[1] == 0x45.toByte() &&
            bytes[2] == 0xdf.toByte() && bytes[3] == 0xa3.toByte()
        ) {
            parseEbml(bytes, state)
            return state.toResult()
        }

        val buf = ByteBuffer.wrap(bytes).order(ByteOrder.BIG_ENDIAN)
        val firstTag = readAscii(bytes, 4, 4)
        if (firstTag in setOf("ftyp", "moov", "mdat", "free", "wide", "skip", "moof")) {
            parseIsoBoxes(bytes, buf, 0, bytes.size, state, TrackContext(), 0)
            if (state.totalVideoFrames != null && state.keyframeCount != null && state.keyframeCount!! > 0) {
                state.avgGopFrames = round((state.totalVideoFrames!!.toDouble() / state.keyframeCount!!) * 10.0) / 10.0
            }
            if (state.containerFormat == null) {
                state.containerFormat = "ISOBMFF"
            }
            return state.toResult()
        }

        return ParsedContainerInfo(containerFormat = "UNKNOWN")
    }

    private fun parseEbml(bytes: ByteArray, state: MutableParseState) {
        val scanLen = minOf(bytes.size, 8192)
        val ascii = buildString {
            for (i in 0 until scanLen) {
                val c = bytes[i].toInt() and 0xff
                append(if (c in 32..126) c.toChar() else '.')
            }
        }
        state.containerFormat = if (ascii.contains("webm")) "WebM (EBML)" else "Matroska / MKV (EBML)"
        state.atoms += ContainerAtomSummary("EBML", 0L, bytes.size.toLong(), 0)

        state.videoCodec = when {
            ascii.contains("V_AV1") -> "AV1"
            ascii.contains("V_VP9") -> "VP9"
            ascii.contains("V_VP8") -> "VP8"
            ascii.contains("V_MPEGH/ISO/HEVC") -> "H.265 / HEVC"
            ascii.contains("V_MPEG4/ISO/AVC") -> "H.264 / AVC"
            else -> null
        }
        state.audioCodec = when {
            ascii.contains("A_OPUS") -> "Opus"
            ascii.contains("A_VORBIS") -> "Vorbis"
            ascii.contains("A_AAC") -> "AAC"
            else -> null
        }

        for (i in 0 until scanLen - 4) {
            val b0 = bytes[i].toInt() and 0xff
            val b1 = bytes[i + 1].toInt() and 0xff
            val b2 = bytes[i + 2].toInt() and 0xff
            val b3 = bytes[i + 3].toInt() and 0xff

            if (b0 == 0xb0 && b1 == 0x82 && state.width == null) {
                val w = (b2 shl 8) or b3
                if (w in 64..8192) state.width = w
            } else if (b0 == 0xba && b1 == 0x82 && state.height == null) {
                val h = (b2 shl 8) or b3
                if (h in 64..8192) state.height = h
            } else if (b0 == 0x55 && b1 == 0xb2 && b2 == 0x81) {
                if (b3 == 8 || b3 == 10 || b3 == 12) {
                    state.bitDepth = b3
                    state.pixelFormat = if (b3 == 10) "yuv420p10le" else "yuv420p"
                }
            } else if (b0 == 0x55 && b1 == 0xba && b2 == 0x81) {
                if (b3 == 16) {
                    state.colorTransfer = "ST 2084 (PQ)"
                    state.hdrFormat = "HDR10 / ST 2084"
                } else if (b3 == 18) {
                    state.colorTransfer = "HLG (ARIB STD-B67)"
                    state.hdrFormat = "HLG"
                }
            } else if (b0 == 0x55 && b1 == 0xbb && b2 == 0x81) {
                if (b3 == 9) state.colorPrimaries = "BT.2020"
                else if (b3 == 1) state.colorPrimaries = "BT.709"
            }
        }
    }

    private fun parseIsoBoxes(
        bytes: ByteArray,
        buf: ByteBuffer,
        start: Int,
        end: Int,
        state: MutableParseState,
        ctx: TrackContext,
        depth: Int
    ) {
        var offset = start
        while (offset + 8 <= end) {
            var size = (buf.getInt(offset).toLong() and 0xffffffffL)
            val type = readAscii(bytes, offset + 4, 4)
            var headerSize = 8L

            if (size == 1L && offset + 16 <= end) {
                size = buf.getLong(offset + 8)
                headerSize = 16L
            } else if (size == 0L) {
                size = (end - offset).toLong()
            }

            if (state.atoms.size < 120 && type.all { it.code in 32..126 }) {
                state.atoms += ContainerAtomSummary(type, offset.toLong(), size, depth)
            }

            if (size < headerSize || offset + size > end) {
                if (type in CONTAINER_BOXES) {
                    parseIsoBoxes(bytes, buf, offset + headerSize.toInt(), end, state, ctx, depth + 1)
                }
                break
            }

            val bodyStart = offset + headerSize.toInt()
            val bodyEnd = offset + size.toInt()

            when {
                type == "ftyp" && bodyStart + 4 <= bodyEnd -> {
                    val brand = readAscii(bytes, bodyStart, 4).trim()
                    state.majorBrand = brand
                    state.containerFormat = when (brand) {
                        "qt" -> "QuickTime / MOV (qt)"
                        "M4V" -> "M4V (Apple ISOBMFF)"
                        else -> "MP4 ($brand)"
                    }
                }
                type == "mvhd" && bodyStart + 20 <= bodyEnd -> {
                    val version = bytes[bodyStart].toInt() and 0xff
                    if (version == 0) {
                        val ts = buf.getInt(bodyStart + 12).toLong() and 0xffffffffL
                        val dur = buf.getInt(bodyStart + 16).toLong() and 0xffffffffL
                        if (ts > 0L) state.durationSeconds = round((dur.toDouble() / ts) * 1000.0) / 1000.0
                    } else if (version == 1 && bodyStart + 32 <= bodyEnd) {
                        val ts = buf.getInt(bodyStart + 20).toLong() and 0xffffffffL
                        val dur = buf.getLong(bodyStart + 24)
                        if (ts > 0L) state.durationSeconds = round((dur.toDouble() / ts) * 1000.0) / 1000.0
                    }
                }
                type == "mdhd" && bodyStart + 20 <= bodyEnd -> {
                    val version = bytes[bodyStart].toInt() and 0xff
                    if (version == 0 && bodyStart + 16 <= bodyEnd) {
                        ctx.mediaTimescale = buf.getInt(bodyStart + 12).toLong() and 0xffffffffL
                    } else if (version == 1 && bodyStart + 24 <= bodyEnd) {
                        ctx.mediaTimescale = buf.getInt(bodyStart + 20).toLong() and 0xffffffffL
                    }
                }
                type == "hdlr" && bodyStart + 12 <= bodyEnd -> {
                    ctx.handlerType = readAscii(bytes, bodyStart + 8, 4)
                }
                type == "tkhd" && bodyStart + 84 <= bodyEnd -> {
                    val version = bytes[bodyStart].toInt() and 0xff
                    val dimOff = if (version == 1) bodyStart + 88 else bodyStart + 76
                    if (dimOff + 8 <= bodyEnd) {
                        val w = buf.getInt(dimOff) ushr 16
                        val h = buf.getInt(dimOff + 4) ushr 16
                        if (w > 0 && h > 0) {
                            state.width = w
                            state.height = h
                        }
                    }
                }
                type == "stts" && bodyStart + 16 <= bodyEnd && ctx.handlerType == "vide" -> {
                    val entryCount = buf.getInt(bodyStart + 4).toLong() and 0xffffffffL
                    if (entryCount > 0 && ctx.mediaTimescale > 0) {
                        var totalSamples = 0L
                        var totalDelta = 0L
                        var e = 0L
                        while (e < entryCount && bodyStart + 8 + ((e + 1) * 8) <= bodyEnd) {
                            val count = buf.getInt(bodyStart + 8 + (e.toInt() * 8)).toLong() and 0xffffffffL
                            val delta = buf.getInt(bodyStart + 12 + (e.toInt() * 8)).toLong() and 0xffffffffL
                            totalSamples += count
                            totalDelta += count * delta
                            e++
                        }
                        if (totalSamples > 0) state.totalVideoFrames = totalSamples.toInt()
                        if (totalDelta > 0 && totalSamples > 0) {
                            val avgDelta = totalDelta.toDouble() / totalSamples.toDouble()
                            state.fps = round((ctx.mediaTimescale.toDouble() / avgDelta) * 100.0) / 100.0
                        }
                    }
                }
                type == "stss" && bodyStart + 8 <= bodyEnd && ctx.handlerType == "vide" -> {
                    val count = buf.getInt(bodyStart + 4).toLong() and 0xffffffffL
                    if (count > 0) state.keyframeCount = count.toInt()
                }
                type == "stsd" && bodyStart + 16 <= bodyEnd -> {
                    parseStsd(bytes, buf, bodyStart + 8, bodyEnd, state, depth + 1)
                }
                type == "colr" && bodyStart + 4 <= bodyEnd -> {
                    val cType = readAscii(bytes, bodyStart, 4)
                    if ((cType == "nclx" || cType == "nclc") && bodyStart + 10 <= bodyEnd) {
                        val primaries = buf.getShort(bodyStart + 4).toInt() and 0xffff
                        val transfer = buf.getShort(bodyStart + 6).toInt() and 0xffff
                        val matrix = buf.getShort(bodyStart + 8).toInt() and 0xffff
                        state.colorPrimaries = describePrimaries(primaries)
                        state.colorTransfer = describeTransfer(transfer)
                        state.matrixCoefficients = describeMatrix(matrix)
                        if (transfer == 16) {
                            state.hdrFormat = when {
                                state.hdrFormat == null -> "HDR10 / ST 2084 (PQ)"
                                !state.hdrFormat!!.contains("HDR10") -> "HDR10 / ST 2084 (PQ) + ${state.hdrFormat}"
                                else -> state.hdrFormat
                            }
                        } else if (transfer == 18) {
                            state.hdrFormat = when {
                                state.hdrFormat == null -> "HLG / ARIB STD-B67"
                                !state.hdrFormat!!.contains("HLG") -> "HLG / ARIB STD-B67 + ${state.hdrFormat}"
                                else -> state.hdrFormat
                            }
                        }
                    }
                }
                type == "clli" && bodyStart + 4 <= bodyEnd -> {
                    state.maxCllNits = buf.getShort(bodyStart).toInt() and 0xffff
                    state.maxFallNits = buf.getShort(bodyStart + 2).toInt() and 0xffff
                    if (state.hdrFormat == null) state.hdrFormat = "HDR10 Static Metadata (clli)"
                }
                type == "mdcv" && bodyStart + 24 <= bodyEnd -> {
                    val maxLumRaw = buf.getInt(bodyStart + 16).toLong() and 0xffffffffL
                    val minLumRaw = buf.getInt(bodyStart + 20).toLong() and 0xffffffffL
                    val maxNits = (maxLumRaw / 10_000.0).toInt()
                    val minNits = minLumRaw / 10_000.0
                    state.masteringDisplaySummary = "ST.2086 L(${minNits}..$maxNits nits)"
                    if (state.hdrFormat == null) state.hdrFormat = "HDR10 (SMPTE ST 2086)"
                }
                (type == "dvcC" || type == "dvvC" || type == "dvwC") && bodyStart + 4 <= bodyEnd -> {
                    val dvMajor = bytes[bodyStart].toInt() and 0xff
                    val dvMinor = bytes[bodyStart + 1].toInt() and 0xff
                    val b2 = bytes[bodyStart + 2].toInt() and 0xff
                    val b3 = bytes[bodyStart + 3].toInt() and 0xff
                    val dvProfile = (b2 ushr 1) and 0x7f
                    val dvLevel = ((b2 and 0x01) shl 5) or ((b3 ushr 3) and 0x1f)
                    state.dolbyVisionProfile = "Profile $dvProfile L$dvLevel (v$dvMajor.$dvMinor)"
                    state.hdrFormat = if (state.hdrFormat != null) {
                        "${state.hdrFormat} + Dolby Vision (${state.dolbyVisionProfile})"
                    } else {
                        "Dolby Vision (${state.dolbyVisionProfile})"
                    }
                }
                type == "hvcC" && bodyStart + 22 <= bodyEnd -> parseHvcc(bytes, bodyStart, state)
                type == "avcC" && bodyStart + 4 <= bodyEnd -> parseAvcc(bytes, bodyStart, state)
                type == "av1C" && bodyStart + 4 <= bodyEnd -> parseAv1c(bytes, bodyStart, state)
                type == "btrt" && bodyStart + 12 <= bodyEnd -> {
                    val avgBr = buf.getInt(bodyStart + 8).toLong() and 0xffffffffL
                    if (avgBr > 0) {
                        if (ctx.handlerType == "soun" && state.audioBitrateBps == null) {
                            state.audioBitrateBps = avgBr
                        } else if (state.videoBitrateBps == null) {
                            state.videoBitrateBps = avgBr
                        }
                    }
                }
                type in CONTAINER_BOXES -> {
                    val nextCtx = if (type == "trak") TrackContext() else ctx
                    val innerStart = if (type == "meta") bodyStart + 4 else bodyStart
                    if (innerStart < bodyEnd) {
                        parseIsoBoxes(bytes, buf, innerStart, bodyEnd, state, nextCtx, depth + 1)
                    }
                }
            }

            offset += size.toInt()
        }
    }

    private fun parseStsd(
        bytes: ByteArray,
        buf: ByteBuffer,
        start: Int,
        end: Int,
        state: MutableParseState,
        depth: Int
    ) {
        var offset = start
        while (offset + 8 <= end) {
            val entrySize = buf.getInt(offset).toLong() and 0xffffffffL
            val entryType = readAscii(bytes, offset + 4, 4)
            if (entrySize < 8 || offset + entrySize > end) break

            if (state.atoms.size < 120) {
                state.atoms += ContainerAtomSummary(entryType, offset.toLong(), entrySize, depth)
            }

            when (entryType) {
                "avc1", "avc3" -> state.videoCodec = "H.264 / AVC"
                "hvc1", "hev1" -> state.videoCodec = "H.265 / HEVC"
                "dvhe", "dvh1" -> {
                    state.videoCodec = "Dolby Vision HEVC ($entryType)"
                    if (state.hdrFormat == null) state.hdrFormat = "Dolby Vision"
                }
                "av01" -> state.videoCodec = "AV1"
                "vp09" -> state.videoCodec = "VP9"
                "mp4a" -> state.audioCodec = "AAC"
                "Opus" -> state.audioCodec = "Opus"
                "ac-3", "ec-3" -> state.audioCodec = entryType.uppercase()
            }

            if (entryType in VIDEO_SAMPLE_ENTRIES && offset + 86 <= offset + entrySize) {
                if (state.width == null) state.width = buf.getShort(offset + 32).toInt() and 0xffff
                if (state.height == null) state.height = buf.getShort(offset + 34).toInt() and 0xffff
                parseIsoBoxes(bytes, buf, offset + 86, (offset + entrySize).toInt(), state, TrackContext("vide"), depth + 1)
            } else if (entryType in AUDIO_SAMPLE_ENTRIES && offset + 36 <= offset + entrySize) {
                val channels = buf.getShort(offset + 24).toInt() and 0xffff
                val sr = buf.getInt(offset + 32) ushr 16
                if (channels in 1..16) state.audioChannels = channels
                if (sr in 8000..192000) state.audioSampleRateHz = sr
                parseIsoBoxes(bytes, buf, offset + 36, (offset + entrySize).toInt(), state, TrackContext("soun"), depth + 1)
            }

            offset += entrySize.toInt()
        }
    }

    private fun parseHvcc(bytes: ByteArray, bodyStart: Int, state: MutableParseState) {
        val profileByte = bytes[bodyStart + 1].toInt() and 0xff
        val profileIdc = profileByte and 0x1f
        val tier = if ((profileByte and 0x20) != 0) "High" else "Main"
        val levelIdc = bytes[bodyStart + 12].toInt() and 0xff
        val chromaIdc = bytes[bodyStart + 16].toInt() and 0x03
        val bitDepth = (bytes[bodyStart + 17].toInt() and 0x07) + 8

        val profileName = when (profileIdc) {
            1 -> "Main"
            2 -> "Main 10"
            3 -> "Main Still"
            else -> "Profile $profileIdc"
        }
        val chroma = when (chromaIdc) {
            1 -> "4:2:0"
            2 -> "4:2:2"
            3 -> "4:4:4"
            else -> "Monochrome"
        }
        state.videoProfile = "$profileName ($tier Tier L${"%.1f".format(levelIdc / 30.0)})"
        state.bitDepth = bitDepth
        state.chromaSubsampling = chroma
        state.pixelFormat = derivePixelFormat(bitDepth, chroma)
    }

    private fun parseAvcc(bytes: ByteArray, bodyStart: Int, state: MutableParseState) {
        val profileIdc = bytes[bodyStart + 1].toInt() and 0xff
        val levelIdc = bytes[bodyStart + 3].toInt() and 0xff
        val name = when (profileIdc) {
            66 -> "Baseline"
            77 -> "Main"
            88 -> "Extended"
            100 -> "High"
            110 -> "High 10"
            122 -> "High 4:2:2"
            244 -> "High 4:4:4"
            else -> "Profile $profileIdc"
        }
        val bits = if (profileIdc == 110) 10 else 8
        val chroma = when (profileIdc) {
            122 -> "4:2:2"
            244 -> "4:4:4"
            else -> "4:2:0"
        }
        state.videoProfile = "$name L${"%.1f".format(levelIdc / 10.0)}"
        state.bitDepth = bits
        state.chromaSubsampling = chroma
        state.pixelFormat = derivePixelFormat(bits, chroma)
    }

    private fun parseAv1c(bytes: ByteArray, bodyStart: Int, state: MutableParseState) {
        val b1 = bytes[bodyStart + 1].toInt() and 0xff
        val b2 = bytes[bodyStart + 2].toInt() and 0xff
        val seqProfile = (b1 ushr 5) and 0x07
        val levelIdx = b1 and 0x1f
        val highBits = (b2 and 0x40) != 0
        val twelveBit = (b2 and 0x20) != 0
        val name = when (seqProfile) {
            0 -> "Main"
            1 -> "High"
            else -> "Professional"
        }
        val bits = when {
            twelveBit -> 12
            highBits -> 10
            else -> 8
        }
        val chroma = if (seqProfile == 1) "4:4:4" else "4:2:0"
        state.videoProfile = "$name (LevelIdx $levelIdx)"
        state.bitDepth = bits
        state.chromaSubsampling = chroma
        state.pixelFormat = derivePixelFormat(bits, chroma)
    }

    private fun derivePixelFormat(bits: Int, chroma: String): String {
        val sub = when (chroma) {
            "4:2:2" -> "yuv422p"
            "4:4:4" -> "yuv444p"
            else -> "yuv420p"
        }
        return if (bits > 8) "${sub}${bits}le" else sub
    }

    private fun describePrimaries(p: Int): String = when (p) {
        1 -> "BT.709"
        5, 6 -> "BT.601"
        9 -> "BT.2020"
        12 -> "Display P3"
        else -> "Primaries($p)"
    }

    private fun describeTransfer(t: Int): String = when (t) {
        1 -> "BT.709"
        13 -> "sRGB"
        16 -> "ST 2084 (PQ)"
        18 -> "HLG (ARIB STD-B67)"
        else -> "Transfer($t)"
    }

    private fun describeMatrix(m: Int): String = when (m) {
        1 -> "BT.709"
        6 -> "BT.601"
        9 -> "BT.2020 NCL"
        10 -> "BT.2020 CL"
        else -> "Matrix($m)"
    }

    private fun readAscii(bytes: ByteArray, offset: Int, length: Int): String {
        val sb = StringBuilder(length)
        for (i in 0 until length) {
            if (offset + i >= bytes.size) break
            val c = bytes[offset + i].toInt() and 0xff
            sb.append(if (c in 32..126) c.toChar() else '.')
        }
        return sb.toString()
    }

    private fun MutableParseState.toResult() = ParsedContainerInfo(
        containerFormat = containerFormat ?: "UNKNOWN",
        majorBrand = majorBrand,
        videoCodec = videoCodec,
        videoProfile = videoProfile,
        bitDepth = bitDepth,
        chromaSubsampling = chromaSubsampling,
        pixelFormat = pixelFormat,
        width = width,
        height = height,
        fps = fps,
        avgGopFrames = avgGopFrames,
        keyframeCount = keyframeCount,
        totalVideoFrames = totalVideoFrames,
        videoBitrateBps = videoBitrateBps,
        audioCodec = audioCodec,
        audioSampleRateHz = audioSampleRateHz,
        audioChannels = audioChannels,
        audioBitrateBps = audioBitrateBps,
        colorPrimaries = colorPrimaries,
        colorTransfer = colorTransfer,
        matrixCoefficients = matrixCoefficients,
        hdrFormat = hdrFormat,
        dolbyVisionProfile = dolbyVisionProfile,
        maxCllNits = maxCllNits,
        maxFallNits = maxFallNits,
        masteringDisplaySummary = masteringDisplaySummary,
        durationSeconds = durationSeconds,
        atoms = atoms
    )
}
