package com.example.engine

import android.content.Context
import android.graphics.BitmapFactory
import android.media.MediaExtractor
import android.media.MediaFormat
import android.media.MediaMetadataRetriever
import android.net.Uri
import android.os.Build
import android.provider.OpenableColumns
import com.example.model.MediaInputKind
import com.example.model.MediaInspectionResult
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import java.security.MessageDigest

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
            val sha256AndBytes = computeUriSha256(uri)
            val actualSize = if (reportedSize > 0) reportedSize else sha256AndBytes.second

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
                    sha256Hex = sha256AndBytes.first
                )
            }

            val retriever = MediaMetadataRetriever()
            var width = 0
            var height = 0
            var durationMs: Long? = null
            var bitrateBps: Long? = null
            var fps: Float? = null
            var colorStdLabel: String? = null
            var colorTransferLabel: String? = null
            var videoCodec: String? = null
            var audioCodec: String? = null
            var isHdr = false
            var hdrFormat: String? = null

            try {
                retriever.setDataSource(context, uri)
                width = retriever.extractMetadata(MediaMetadataRetriever.METADATA_KEY_VIDEO_WIDTH)?.toIntOrNull() ?: 0
                height = retriever.extractMetadata(MediaMetadataRetriever.METADATA_KEY_VIDEO_HEIGHT)?.toIntOrNull() ?: 0
                durationMs = retriever.extractMetadata(MediaMetadataRetriever.METADATA_KEY_DURATION)?.toLongOrNull()
                bitrateBps = retriever.extractMetadata(MediaMetadataRetriever.METADATA_KEY_BITRATE)?.toLongOrNull()
                if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.M) {
                    fps = retriever.extractMetadata(MediaMetadataRetriever.METADATA_KEY_CAPTURE_FRAMERATE)?.toFloatOrNull()
                }
                if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) {
                    val colorStd = retriever.extractMetadata(MediaMetadataRetriever.METADATA_KEY_COLOR_STANDARD)?.toIntOrNull()
                    val colorXfer = retriever.extractMetadata(MediaMetadataRetriever.METADATA_KEY_COLOR_TRANSFER)?.toIntOrNull()
                    colorStdLabel = describeColorStandard(colorStd)
                    colorTransferLabel = describeColorTransfer(colorXfer)
                    if (colorXfer == MediaFormat.COLOR_TRANSFER_ST2084) {
                        isHdr = true
                        hdrFormat = "HDR10 (ST 2084 PQ)"
                    } else if (colorXfer == MediaFormat.COLOR_TRANSFER_HLG) {
                        isHdr = true
                        hdrFormat = "HLG (ARIB STD-B67)"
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
                        videoCodec = trackMime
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
                            hdrFormat = "Dolby Vision"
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
                        audioCodec = trackMime
                    }
                }
            } catch (_: Exception) {
                // Keep retriever data if extractor cannot parse container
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
                sha256Hex = sha256AndBytes.first
            )
        }

    fun computeUriSha256(uri: Uri): Pair<String, Long> {
        val digest = MessageDigest.getInstance("SHA-256")
        val buf = ByteArray(64 * 1024)
        var total = 0L
        context.contentResolver.openInputStream(uri)?.use { input ->
            while (true) {
                val read = input.read(buf)
                if (read <= 0) break
                digest.update(buf, 0, read)
                total += read
            }
        }
        val hex = digest.digest().joinToString("") { "%02x".format(it) }
        return hex to total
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
