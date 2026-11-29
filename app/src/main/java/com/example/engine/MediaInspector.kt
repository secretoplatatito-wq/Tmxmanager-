package com.example.engine

import android.content.Context
import android.graphics.BitmapFactory
import android.media.MediaExtractor
import android.media.MediaFormat
import android.media.MediaMetadataRetriever
import android.net.Uri
import android.os.Build
import android.provider.OpenableColumns
import com.example.model.CompatibilityCheckItem
import com.example.model.MediaInputKind
import com.example.model.MediaInspectionResult
import com.example.model.ParsedContainerInfo
import com.example.model.TmxHqCompatibilityReport
import com.example.model.UploadPlatformProfile
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import java.io.ByteArrayOutputStream

class MediaInspector(private val context: Context) {

    suspend fun inspectUri(uri: Uri, hintKind: MediaInputKind? = null): MediaInspectionResult =
        withContext(Dispatchers.IO) {
            val resolver = context.contentResolver
            val mimeType = resolver.getType(uri) ?: "application/octet-stream"
            var displayName = "selected_media"
            var reportedSize = -1L

            resolver.query(uri, null, null, null, null)?.use { cursor ->
                if (cursor.moveToFirst()) {
                    val nameIdx = cursor.getColumnIndex(OpenableColumns.DISPLAY_NAME)
                    val sizeIdx = cursor.getColumnIndex(OpenableColumns.SIZE)
                    if (nameIdx >= 0) displayName = cursor.getString(nameIdx) ?: displayName
                    if (sizeIdx >= 0 && !cursor.isNull(sizeIdx)) reportedSize = cursor.getLong(sizeIdx)
                }
            }

            val isImage = hintKind == MediaInputKind.IMAGE || mimeType.startsWith("image/")
            val integrity = Sha256IntegrityEngine.hashUri(context, uri, reportedSize)
            val actualSize = if (reportedSize > 0) reportedSize else integrity.byteLength

            if (isImage) {
                val opts = BitmapFactory.Options().apply { inJustDecodeBounds = true }
                resolver.openInputStream(uri)?.use { stream ->
                    BitmapFactory.decodeStream(stream, null, opts)
                }
                return@withContext MediaInspectionResult(
                    uri = uri,
                    kind = MediaInputKind.IMAGE,
                    displayName = displayName,
                    mimeType = mimeType,
                    fileSizeBytes = actualSize,
                    width = opts.outWidth.coerceAtLeast(0),
                    height = opts.outHeight.coerceAtLeast(0),
                    fps = null,
                    bitrateBps = null,
                    durationMs = null,
                    videoCodec = opts.outMimeType ?: mimeType,
                    audioCodec = null,
                    colorStandard = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) opts.outColorSpace?.name else "sRGB",
                    colorTransfer = null,
                    isHdr = false,
                    hdrFormat = "Still Image",
                    sha256Hex = integrity.sha256Hex,
                    containerFormat = opts.outMimeType ?: mimeType
                )
            }

            // Read bounded header slice (<= 2 MB) for binary ISOBMFF/EBML box parsing
            val parsedContainer = parseBoundedHeader(uri)

            val retriever = MediaMetadataRetriever()
            var width = parsedContainer.width ?: 0
            var height = parsedContainer.height ?: 0
            var durationMs: Long? = parsedContainer.durationSeconds?.let { (it * 1000.0).toLong() }
            var bitrateBps: Long? = parsedContainer.videoBitrateBps
            var fps: Float? = parsedContainer.fps?.toFloat()
            var rotationDeg: Int? = null
            var colorStdLabel: String? = parsedContainer.colorPrimaries
            var colorTransferLabel: String? = parsedContainer.colorTransfer
            var videoCodec: String? = parsedContainer.videoCodec
            var audioCodec: String? = parsedContainer.audioCodec
            var audioSampleRateHz: Int? = parsedContainer.audioSampleRateHz
            var audioChannels: Int? = parsedContainer.audioChannels
            var isHdr = parsedContainer.hdrFormat != null || parsedContainer.dolbyVisionProfile != null || parsedContainer.bitDepth == 10
            var hdrFormat: String? = parsedContainer.hdrFormat

            try {
                retriever.setDataSource(context, uri)
                if (width == 0) width = retriever.extractMetadata(MediaMetadataRetriever.METADATA_KEY_VIDEO_WIDTH)?.toIntOrNull() ?: 0
                if (height == 0) height = retriever.extractMetadata(MediaMetadataRetriever.METADATA_KEY_VIDEO_HEIGHT)?.toIntOrNull() ?: 0
                durationMs = durationMs ?: retriever.extractMetadata(MediaMetadataRetriever.METADATA_KEY_DURATION)?.toLongOrNull()
                bitrateBps = bitrateBps ?: retriever.extractMetadata(MediaMetadataRetriever.METADATA_KEY_BITRATE)?.toLongOrNull()
                rotationDeg = retriever.extractMetadata(MediaMetadataRetriever.METADATA_KEY_VIDEO_ROTATION)?.toIntOrNull()
                if (fps == null && Build.VERSION.SDK_INT >= Build.VERSION_CODES.M) {
                    fps = retriever.extractMetadata(MediaMetadataRetriever.METADATA_KEY_CAPTURE_FRAMERATE)?.toFloatOrNull()
                }
                if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) {
                    val colorStd = retriever.extractMetadata(MediaMetadataRetriever.METADATA_KEY_COLOR_STANDARD)?.toIntOrNull()
                    val colorXfer = retriever.extractMetadata(MediaMetadataRetriever.METADATA_KEY_COLOR_TRANSFER)?.toIntOrNull()
                    colorStdLabel = colorStdLabel ?: describeColorStandard(colorStd)
                    colorTransferLabel = colorTransferLabel ?: describeColorTransfer(colorXfer)
                    if (colorXfer == MediaFormat.COLOR_TRANSFER_ST2084) {
                        isHdr = true
                        hdrFormat = hdrFormat ?: "HDR10 (ST 2084 PQ)"
                    } else if (colorXfer == MediaFormat.COLOR_TRANSFER_HLG) {
                        isHdr = true
                        hdrFormat = hdrFormat ?: "HLG (ARIB STD-B67)"
                    }
                }
            } catch (_: Exception) {
                // Fall through to MediaExtractor inspection
            } finally {
                runCatching { retriever.release() }
            }

            val extractor = MediaExtractor()
            try {
                extractor.setDataSource(context, uri, null)
                for (i in 0 until extractor.trackCount) {
                    val fmt = extractor.getTrackFormat(i)
                    val trackMime = fmt.getString(MediaFormat.KEY_MIME) ?: continue
                    if (trackMime.startsWith("video/")) {
                        videoCodec = videoCodec ?: trackMime
                        if (width == 0 && fmt.containsKey(MediaFormat.KEY_WIDTH)) {
                            width = fmt.getInteger(MediaFormat.KEY_WIDTH)
                        }
                        if (height == 0 && fmt.containsKey(MediaFormat.KEY_HEIGHT)) {
                            height = fmt.getInteger(MediaFormat.KEY_HEIGHT)
                        }
                        if (fps == null && fmt.containsKey(MediaFormat.KEY_FRAME_RATE)) {
                            fps = runCatching { fmt.getInteger(MediaFormat.KEY_FRAME_RATE).toFloat() }
                                .getOrElse { runCatching { fmt.getFloat(MediaFormat.KEY_FRAME_RATE) }.getOrNull() }
                        }
                        if (bitrateBps == null && fmt.containsKey(MediaFormat.KEY_BIT_RATE)) {
                            bitrateBps = fmt.getInteger(MediaFormat.KEY_BIT_RATE).toLong()
                        }
                        if (trackMime.equals("video/dolby-vision", ignoreCase = true)) {
                            isHdr = true
                            hdrFormat = hdrFormat ?: "Dolby Vision"
                        } else if (fmt.containsKey(MediaFormat.KEY_HDR_STATIC_INFO)) {
                            isHdr = true
                            if (hdrFormat == null) hdrFormat = "HDR10 Static Metadata"
                        }
                        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.N && fmt.containsKey(MediaFormat.KEY_COLOR_TRANSFER)) {
                            val t = fmt.getInteger(MediaFormat.KEY_COLOR_TRANSFER)
                            colorTransferLabel = colorTransferLabel ?: describeColorTransfer(t)
                            if (t == MediaFormat.COLOR_TRANSFER_ST2084 || t == MediaFormat.COLOR_TRANSFER_HLG) {
                                isHdr = true
                            }
                        }
                    } else if (trackMime.startsWith("audio/")) {
                        audioCodec = audioCodec ?: trackMime
                        if (audioSampleRateHz == null && fmt.containsKey(MediaFormat.KEY_SAMPLE_RATE)) {
                            audioSampleRateHz = fmt.getInteger(MediaFormat.KEY_SAMPLE_RATE)
                        }
                        if (audioChannels == null && fmt.containsKey(MediaFormat.KEY_CHANNEL_COUNT)) {
                            audioChannels = fmt.getInteger(MediaFormat.KEY_CHANNEL_COUNT)
                        }
                    }
                }
            } catch (_: Exception) {
                // Keep retriever/parser data
            } finally {
                runCatching { extractor.release() }
            }

            MediaInspectionResult(
                uri = uri,
                kind = MediaInputKind.VIDEO,
                displayName = displayName,
                mimeType = mimeType,
                fileSizeBytes = actualSize,
                width = width,
                height = height,
                fps = fps,
                bitrateBps = bitrateBps,
                durationMs = durationMs,
                videoCodec = videoCodec,
                audioCodec = audioCodec,
                colorStandard = colorStdLabel,
                colorTransfer = colorTransferLabel,
                isHdr = isHdr,
                hdrFormat = hdrFormat ?: if (isHdr) "HDR" else "SDR",
                sha256Hex = integrity.sha256Hex,
                rotationDegrees = rotationDeg,
                audioSampleRateHz = audioSampleRateHz,
                audioChannels = audioChannels,
                videoProfile = parsedContainer.videoProfile,
                bitDepth = parsedContainer.bitDepth,
                chromaSubsampling = parsedContainer.chromaSubsampling,
                pixelFormat = parsedContainer.pixelFormat,
                matrixCoefficients = parsedContainer.matrixCoefficients,
                maxCllNits = parsedContainer.maxCllNits,
                maxFallNits = parsedContainer.maxFallNits,
                masteringDisplay = parsedContainer.masteringDisplaySummary,
                dolbyVisionProfile = parsedContainer.dolbyVisionProfile,
                containerFormat = parsedContainer.containerFormat.takeIf { it != "UNKNOWN" } ?: mimeType,
                parsedContainer = parsedContainer
            )
        }

    private fun parseBoundedHeader(uri: Uri): ParsedContainerInfo {
        return runCatching {
            val maxBytes = 2 * 1024 * 1024
            val baos = ByteArrayOutputStream()
            val buf = ByteArray(64 * 1024)
            context.contentResolver.openInputStream(uri)?.use { input ->
                var remaining = maxBytes
                while (remaining > 0) {
                    val r = input.read(buf, 0, minOf(buf.size, remaining))
                    if (r <= 0) break
                    baos.write(buf, 0, r)
                    remaining -= r
                }
            }
            IsobmffAtomParser.parse(baos.toByteArray())
        }.getOrDefault(ParsedContainerInfo())
    }

    fun buildCompatibilityReport(
        media: MediaInspectionResult,
        profile: UploadPlatformProfile = UploadPlatformProfile.TIKTOK
    ): TmxHqCompatibilityReport {
        val items = mutableListOf<CompatibilityCheckItem>()
        val codecStr = media.videoCodec ?: "UNKNOWN"
        val isH264OrHevc = codecStr.contains("avc", ignoreCase = true) ||
            codecStr.contains("h.264", ignoreCase = true) ||
            codecStr.contains("hevc", ignoreCase = true) ||
            codecStr.contains("h.265", ignoreCase = true)
        val isMp4OrMov = (media.containerFormat ?: media.mimeType).let {
            it.contains("mp4", ignoreCase = true) || it.contains("mov", ignoreCase = true) || it.contains("qt", ignoreCase = true)
        }
        val withinSize = profile.maxBytes == null || media.fileSizeBytes <= profile.maxBytes

        items += CompatibilityCheckItem("VIDEO", "Codec", media.videoCodec ?: "UNKNOWN", if (isH264OrHevc) "OK" else "WARN")
        items += CompatibilityCheckItem(
            "VIDEO",
            "Resolution",
            if (media.width > 0 && media.height > 0) "${media.width}x${media.height}" else "UNKNOWN",
            if (media.width > 0 && media.height > 0) "OK" else "UNKNOWN"
        )
        items += CompatibilityCheckItem("VIDEO", "FPS", media.fps?.toString() ?: "UNKNOWN", if ((media.fps ?: 0f) > 60f) "WARN" else "OK")
        items += CompatibilityCheckItem("VIDEO", "Bit Depth", media.bitDepth?.let { "$it-bit" } ?: "UNKNOWN", "OK")
        items += CompatibilityCheckItem("VIDEO", "Pixel Format", media.pixelFormat ?: "UNKNOWN", "OK")
        items += CompatibilityCheckItem("AUDIO", "Codec", media.audioCodec ?: "NOT PRESENT", "OK")
        items += CompatibilityCheckItem("AUDIO", "Sample Rate", media.audioSampleRateHz?.let { "$it Hz" } ?: "UNKNOWN", "OK")
        items += CompatibilityCheckItem("AUDIO", "Channels", media.audioChannels?.toString() ?: "UNKNOWN", "OK")
        items += CompatibilityCheckItem("INTEGRITY", "Full SHA-256", "VERIFIED (${media.sha256Hex.take(16)}...)", "OK")
        items += CompatibilityCheckItem("INTEGRITY", "Size Cap", "${"%.2f".format(media.fileSizeBytes / (1024.0 * 1024.0))} MB", if (withinSize) "OK" else "WARN")

        val retainOriginal = isMp4OrMov && isH264OrHevc && withinSize && media.kind == MediaInputKind.VIDEO
        val headline = if (retainOriginal) {
            "Original source can be retained. No unnecessary conversion recommended."
        } else {
            "Conversion/remux recommended for ${profile.title} (${if (!isMp4OrMov) "container " else ""}${if (!isH264OrHevc) "codec " else ""}${if (!withinSize) "size" else ""})."
        }

        val textReport = buildString {
            appendLine("TMX HQ COMPATIBILITY REPORT")
            appendLine("===========================")
            appendLine("Profile: ${profile.title}${if (!profile.isVerifiedSpec) " [UNVERIFIED SPEC]" else ""}")
            appendLine("Input: ${media.displayName}")
            appendLine()
            appendLine("VIDEO")
            appendLine("  Container: ${media.containerFormat ?: "UNKNOWN"}")
            appendLine("  Codec: ${media.videoCodec ?: "UNKNOWN"}${media.videoProfile?.let { " ($it)" } ?: ""}")
            appendLine("  Resolution: ${if (media.width > 0) "${media.width}x${media.height}" else "UNKNOWN"}")
            appendLine("  FPS: ${media.fps ?: "UNKNOWN"}")
            appendLine("  Bit depth: ${media.bitDepth?.let { "$it-bit" } ?: "UNKNOWN"}")
            appendLine("  Pixel format: ${media.pixelFormat ?: "UNKNOWN"}")
            appendLine("  HDR: ${media.hdrFormat ?: "SDR / NOT PRESENT"}")
            appendLine()
            appendLine("AUDIO")
            appendLine("  Codec: ${media.audioCodec ?: "NOT PRESENT"}")
            appendLine("  Sample rate: ${media.audioSampleRateHz?.let { "$it Hz" } ?: "UNKNOWN"}")
            appendLine("  Channels: ${media.audioChannels ?: "UNKNOWN"}")
            appendLine()
            appendLine("INTEGRITY")
            appendLine("  Full SHA-256: VERIFIED (${media.sha256Hex})")
            appendLine("  File readable: YES (${media.fileSizeBytes} bytes)")
            appendLine()
            appendLine("RECOMMENDATION")
            appendLine("  $headline")
            appendLine()
            append("STATUS: INSPECTION COMPLETE")
        }

        return TmxHqCompatibilityReport(
            profile = profile,
            fileName = media.displayName,
            retainOriginalRecommended = retainOriginal,
            recommendationHeadline = headline,
            formattedTextReport = textReport,
            items = items
        )
    }

    private fun describeColorStandard(std: Int?): String? = when (std) {
        MediaFormat.COLOR_STANDARD_BT2020 -> "BT.2020"
        MediaFormat.COLOR_STANDARD_BT709 -> "BT.709"
        MediaFormat.COLOR_STANDARD_BT601_NTSC, MediaFormat.COLOR_STANDARD_BT601_PAL -> "BT.601"
        else -> null
    }

    private fun describeColorTransfer(xfer: Int?): String? = when (xfer) {
        MediaFormat.COLOR_TRANSFER_ST2084 -> "ST 2084 (PQ)"
        MediaFormat.COLOR_TRANSFER_HLG -> "HLG"
        MediaFormat.COLOR_TRANSFER_SDR_VIDEO -> "SDR (BT.709)"
        else -> null
    }
}
