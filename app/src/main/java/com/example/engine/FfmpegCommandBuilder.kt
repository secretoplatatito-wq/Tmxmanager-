package com.example.engine

import com.example.model.AudioCodecType
import com.example.model.HdrMode
import com.example.model.MediaInputKind
import com.example.model.ResolutionTarget
import com.example.model.TranscodeConfig
import com.example.model.VideoCodecType

object FfmpegCommandBuilder {

    fun buildCommand(
        config: TranscodeConfig,
        inputKind: MediaInputKind = MediaInputKind.VIDEO,
        inputName: String = "input.mp4",
        outputName: String = "tmx_master.${config.container.extension}"
    ): String {
        val parts = mutableListOf("ffmpeg", "-y")

        if (inputKind == MediaInputKind.IMAGE) {
            parts += listOf("-loop", "1", "-t", config.imageDurationSeconds.toString())
        }
        parts += listOf("-i", "\"$inputName\"")

        // Video encoder selection
        val vCodec = when (config.codec) {
            VideoCodecType.HEVC -> "hevc_mediacodec"
            VideoCodecType.H264 -> "h264_mediacodec"
            VideoCodecType.AV1 -> "libsvtav1"
        }
        parts += listOf("-c:v", vCodec)

        val targetKbps = (config.bitrateBps / 1000L).coerceAtLeast(250L)
        parts += listOf("-b:v", "${targetKbps}k", "-maxrate", "${(targetKbps * 1.15).toLong()}k", "-bufsize", "${(targetKbps * 2)}k")
        parts += listOf("-r", config.fps.toString())

        if (config.resolutionTarget != ResolutionTarget.SOURCE) {
            val w = config.resolutionTarget.width ?: config.customWidth
            val h = config.resolutionTarget.height ?: config.customHeight
            parts += listOf("-vf", "scale=${w}:${h}:flags=lanczos")
        }

        // HDR10 / Dolby Vision color signaling
        when (config.hdrMode) {
            HdrMode.HDR10, HdrMode.DOLBY_VISION_COMPAT -> {
                parts += listOf(
                    "-pix_fmt", "yuv420p10le",
                    "-color_primaries", "bt2020",
                    "-color_trc", "smpte2084",
                    "-colorspace", "bt2020nc"
                )
                if (config.codec == VideoCodecType.HEVC) {
                    val maxLum = config.peakNits * 10000
                    parts += listOf(
                        "-x265-params",
                        "hdr-opt=1:repeat-headers=1:master-display=G(13250,34500)B(7500,3000)R(34000,16000)WP(15635,16450)L(${maxLum},50):max-cll=${config.peakNits},${config.maxFallNits}"
                    )
                }
            }
            HdrMode.HLG -> {
                parts += listOf(
                    "-pix_fmt", "yuv420p10le",
                    "-color_primaries", "bt2020",
                    "-color_trc", "arib-std-b67",
                    "-colorspace", "bt2020nc"
                )
            }
            HdrMode.SDR -> {
                parts += listOf("-pix_fmt", "yuv420p", "-color_primaries", "bt709", "-color_trc", "bt709", "-colorspace", "bt709")
            }
        }

        if (inputKind == MediaInputKind.IMAGE) {
            parts += "-an"
        } else {
            when (config.audioCodec) {
                AudioCodecType.PASSTHROUGH -> parts += listOf("-c:a", "copy")
                AudioCodecType.AAC -> parts += listOf("-c:a", "aac", "-b:a", "${config.audioBitrateKbps}k", "-ar", "48000")
                AudioCodecType.OPUS -> parts += listOf("-c:a", "libopus", "-b:a", "${config.audioBitrateKbps}k")
            }
        }

        if (config.container.extension == "mp4" || config.container.extension == "mov") {
            parts += listOf("-movflags", "+faststart")
        }

        parts += "\"$outputName\""
        return parts.joinToString(" ")
    }
}
