package com.example.data

import com.example.model.DeviceHardwareProfile
import com.example.model.MediaInspectionResult
import com.example.model.TranscodeConfig

interface AiAdvisorRepository {
    val cloudAiAvailable: Boolean
    fun buildLocalAdvisoryNotice(
        config: TranscodeConfig,
        media: MediaInspectionResult?,
        hardware: DeviceHardwareProfile
    ): String
}

class OfflineLocalAdvisorRepository : AiAdvisorRepository {
    override val cloudAiAvailable: Boolean = false

    override fun buildLocalAdvisoryNotice(
        config: TranscodeConfig,
        media: MediaInspectionResult?,
        hardware: DeviceHardwareProfile
    ): String {
        val hwStatus = if (hardware.supportsHevcHdr10) {
            "Hardware 10-bit HEVC HDR10 supported"
        } else {
            "8-bit SDR hardware encoder detected (${hardware.hardwareEncodersCount} HW encoders)"
        }
        val sourceNote = media?.let {
            "Source: ${it.width}x${it.height}, ${it.fps?.toInt() ?: "?"} FPS, ${it.hdrFormat ?: "SDR"}"
        } ?: "No source loaded"

        return buildString {
            appendLine("Local Offline Advisory (Cloud AI / Firebase declined — 100% offline engine active):")
            appendLine("• $hwStatus")
            appendLine("• $sourceNote")
            append("• Target: ${config.codec.displayName} @ ${"%.1f".format(config.bitrateMbps)} Mbps, ${config.fps} FPS, ${config.peakNits} nits.")
        }
    }
}
