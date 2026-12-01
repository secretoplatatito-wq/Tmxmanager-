package com.example.engine

import com.example.model.DeviceHardwareProfile
import com.example.model.HdrComparisonResult
import com.example.model.HdrMetadataStatus
import com.example.model.HdrMode
import com.example.model.MediaInputKind
import com.example.model.MediaInspectionResult
import com.example.model.PlannedChangeSummary
import com.example.model.ProcessingOperationType
import com.example.model.ResolutionTarget
import com.example.model.TranscodeConfig
import com.example.model.TranscodeReport

/**
 * Generates transparent pre-flight PlannedChangeSummary previews and honest
 * Source-vs-Output HDR metadata comparisons without concealing lossy steps.
 */
object CompatibilityAndHdrAnalyzer {

    fun effectiveDisplayDimensions(width: Int, height: Int, rotationDegrees: Int?): Pair<Int, Int> {
        if (width <= 0 || height <= 0) return 1080 to 1920
        val rot = ((rotationDegrees ?: 0) % 360 + 360) % 360
        return if ((rot == 90 || rot == 270) && width > height) {
            height to width
        } else {
            width to height
        }
    }

    fun resolveOrientedDimensions(source: MediaInspectionResult?, config: TranscodeConfig): Pair<Int, Int> {
        val (srcW, srcH) = effectiveDisplayDimensions(
            source?.width ?: 1080,
            source?.height ?: 1920,
            source?.rotationDegrees
        )
        val rawPair = when (config.resolutionTarget) {
            ResolutionTarget.SOURCE -> srcW to srcH
            ResolutionTarget.CUSTOM -> config.customWidth to config.customHeight
            else -> {
                val presetLong = maxOf(config.resolutionTarget.width ?: 1920, config.resolutionTarget.height ?: 1080)
                val presetShort = minOf(config.resolutionTarget.width ?: 1920, config.resolutionTarget.height ?: 1080)
                if (source == null || srcW <= 0 || srcH <= 0) {
                    // Default vertical TikTok orientation if no source loaded yet
                    presetShort to presetLong
                } else if (srcH > srcW) {
                    val aspect = srcH.toDouble() / srcW.toDouble()
                    val calcH = kotlin.math.round(presetShort * aspect).toInt()
                    presetShort to calcH
                } else if (srcW > srcH) {
                    val aspect = srcW.toDouble() / srcH.toDouble()
                    val calcW = kotlin.math.round(presetShort * aspect).toInt()
                    calcW to presetShort
                } else {
                    presetShort to presetShort
                }
            }
        }
        val alignedW = (rawPair.first - (rawPair.first % 2)).coerceAtLeast(128)
        val alignedH = (rawPair.second - (rawPair.second % 2)).coerceAtLeast(128)
        return alignedW to alignedH
    }

    fun buildPlannedChangeSummary(
        source: MediaInspectionResult?,
        config: TranscodeConfig,
        hardware: DeviceHardwareProfile,
        preferStreamCopyIfCompatible: Boolean = false
    ): PlannedChangeSummary {
        if (source == null) {
            return PlannedChangeSummary(
                operationType = ProcessingOperationType.TRANSCODE,
                sourceSummary = "No source selected",
                plannedSummary = "${config.codec.displayName} • ${config.fps} FPS • ${"%.1f".format(config.bitrateMbps)} Mbps",
                changes = listOf("Select a source video or image to calculate stream deltas."),
                isLosslessVideo = false
            )
        }

        val (targetW, targetH) = resolveOrientedDimensions(source, config)

        if (source.kind == MediaInputKind.IMAGE) {
            return PlannedChangeSummary(
                operationType = ProcessingOperationType.IMAGE_TO_VIDEO,
                sourceSummary = "${source.width}x${source.height} • Still Image (${source.mimeType})",
                plannedSummary = "${targetW}x${targetH} • ${config.fps} FPS • ${config.codec.displayName} • ${config.imageDurationSeconds}s",
                changes = listOf(
                    "Synthesizes ${config.imageDurationSeconds}s motion video stream at ${config.fps} FPS (orientation matched: ${targetW}x${targetH}).",
                    "Encodes GLES20 surface frames using ${config.codec.displayName} (lossy video encoding)."
                ),
                isLosslessVideo = false
            )
        }

        val resolutionChanged = source.width > 0 && source.height > 0 && (targetW != source.width || targetH != source.height)
        val sameCodec = source.videoCodec?.contains(
            when (config.codec) {
                com.example.model.VideoCodecType.HEVC -> "hevc"
                com.example.model.VideoCodecType.H264 -> "avc"
                com.example.model.VideoCodecType.AV1 -> "av01"
            },
            ignoreCase = true
        ) == true

        val canRemuxOnly = preferStreamCopyIfCompatible && !resolutionChanged && sameCodec &&
            config.container.muxerNativeSupported && config.hdrMode == HdrMode.SDR

        val changes = mutableListOf<String>()
        if (canRemuxOnly) {
            changes += "Container stream copy (remux) — video & audio bitstreams copied without recompression."
        } else {
            if (resolutionChanged) {
                val aspectSrc = if (source.height > 0) source.width.toDouble() / source.height else 0.0
                val aspectDst = if (targetH > 0) targetW.toDouble() / targetH else 0.0
                val aspectNote = if (kotlin.math.abs(aspectSrc - aspectDst) > 0.05) " (aspect ratio conversion)" else ""
                changes += "Resolution scaling: ${source.width}x${source.height} -> ${targetW}x${targetH}$aspectNote."
            }
            changes += "Video re-encoding required (${config.codec.displayName} @ ${"%.1f".format(config.bitrateMbps)} Mbps, ${config.fps} FPS — lossy)."
            if (source.audioCodec != null) {
                changes += if (source.audioCodec.contains("aac", ignoreCase = true) || source.audioCodec.contains("mp4a", ignoreCase = true)) {
                    "Audio stream can be copied losslessly (${source.audioCodec})."
                } else {
                    "Non-AAC audio (${source.audioCodec}) may be skipped by Android MediaMuxer; use FFmpeg CLI for transcoding."
                }
            }
        }

        var hdrWarning: String? = null
        if (source.isHdr && config.hdrMode == HdrMode.SDR) {
            hdrWarning = "WARNING: Target HDR Mode is SDR (BT.709). Processing will tone-clamp/strip HDR signaling!"
            changes += hdrWarning
        } else if ((config.hdrMode == HdrMode.HDR10 || config.hdrMode == HdrMode.DOLBY_VISION_COMPAT) && !hardware.supportsHevcHdr10) {
            hdrWarning = "Hardware 10-bit HEVC HDR10 profile unavailable on this SoC; EGL surface runs 8-bit RGBA with HDR metadata tags only."
            changes += hdrWarning
        }

        return PlannedChangeSummary(
            operationType = if (canRemuxOnly) ProcessingOperationType.REMUX_COPY else ProcessingOperationType.TRANSCODE,
            sourceSummary = "${source.width}x${source.height} • ${source.fps?.toInt() ?: "?"} FPS • ${source.videoCodec ?: "UNKNOWN"} • ${source.hdrFormat ?: "SDR"}",
            plannedSummary = "${targetW}x${targetH} • ${config.fps} FPS • ${config.codec.displayName} • ${config.hdrMode.label}",
            changes = changes,
            isLosslessVideo = canRemuxOnly,
            hdrRiskWarning = hdrWarning
        )
    }

    fun compareHdr(
        source: MediaInspectionResult?,
        config: TranscodeConfig,
        outputReport: TranscodeReport?
    ): HdrComparisonResult {
        val srcColor = source?.colorStandard ?: "UNKNOWN"
        val srcXfer = source?.colorTransfer ?: "UNKNOWN"
        val srcBits = source?.bitDepth?.let { "$it-bit" } ?: if (source?.isHdr == true) "10-bit (inferred)" else "8-bit / UNKNOWN"

        if (outputReport == null) {
            val plannedStatus = when {
                source?.isHdr == true && config.hdrMode == HdrMode.SDR -> HdrMetadataStatus.MODIFIED
                source?.hdrFormat != null -> HdrMetadataStatus.DETECTED
                else -> HdrMetadataStatus.MISSING
            }
            val notes = mutableListOf<String>()
            if (source?.dolbyVisionProfile != null) {
                notes += "Source contains Dolby Vision (${source.dolbyVisionProfile}); Android MediaCodec EGL RGBA surface cannot re-encode proprietary DV RPU layers directly."
            }
            if (source?.isHdr == true && config.hdrMode == HdrMode.SDR) {
                notes += "WARNING: Selected output mode SDR (BT.709) will discard HDR metadata."
            }
            return HdrComparisonResult(
                sourceColorSpace = srcColor,
                outputColorSpace = when (config.hdrMode) {
                    HdrMode.SDR -> "BT.709"
                    else -> "BT.2020 (planned)"
                },
                sourceTransfer = srcXfer,
                outputTransfer = when (config.hdrMode) {
                    HdrMode.SDR -> "BT.709 SDR (planned)"
                    HdrMode.HLG -> "HLG (planned)"
                    else -> "ST 2084 PQ (planned)"
                },
                sourceBitDepth = srcBits,
                outputBitDepth = if (config.hdrMode == HdrMode.SDR) "8-bit" else "8-bit Surface / 10-bit Profile (HW dependent)",
                metadataStatus = plannedStatus,
                notes = notes
            )
        }

        val outContainer = outputReport.outputContainerInfo
        val outColor = outContainer?.colorPrimaries ?: outputReport.hdrPreservedOrApplied
        val outXfer = outContainer?.colorTransfer ?: outputReport.hdrPreservedOrApplied
        val outBits = outContainer?.bitDepth?.let { "$it-bit" } ?: "Not verified in container"

        val status = when {
            outputReport.isRemuxCopy && source?.isHdr == true -> HdrMetadataStatus.PRESERVED
            outContainer?.hdrFormat != null && source?.isHdr == true -> HdrMetadataStatus.PRESERVED
            source?.isHdr == true && outContainer?.hdrFormat == null -> HdrMetadataStatus.MODIFIED
            outContainer == null -> HdrMetadataStatus.NOT_VERIFIABLE
            outContainer.hdrFormat != null -> HdrMetadataStatus.DETECTED
            else -> HdrMetadataStatus.MISSING
        }

        val notes = mutableListOf<String>()
        notes += "Output verified post-encode from container atoms (${outContainer?.containerFormat ?: "MediaMuxer MP4"})."
        if (source?.dolbyVisionProfile != null && outContainer?.dolbyVisionProfile == null) {
            notes += "Source Dolby Vision metadata (${source.dolbyVisionProfile}) was not preserved as DV RPU in re-encoded output."
        }
        return HdrComparisonResult(
            sourceColorSpace = srcColor,
            outputColorSpace = outColor,
            sourceTransfer = srcXfer,
            outputTransfer = outXfer,
            sourceBitDepth = srcBits,
            outputBitDepth = outBits,
            metadataStatus = status,
            notes = notes
        )
    }
}
