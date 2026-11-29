package com.example.engine

import android.content.Context
import android.os.Build
import android.os.StatFs
import com.example.BuildConfig
import com.example.model.DeviceHardwareProfile
import com.example.model.DiagnosticTestResult
import com.example.model.MediaInspectionResult
import com.example.model.ProcessingJobRecord
import com.example.model.TranscodeConfig
import java.io.File

class TmxTerminalEngine(
    private val context: Context,
    private val capabilityDetector: DeviceCapabilityDetector
) {

    fun execute(
        rawCommand: String,
        hardware: DeviceHardwareProfile,
        currentMedia: MediaInspectionResult?,
        config: TranscodeConfig,
        queueJobs: List<ProcessingJobRecord> = emptyList(),
        diagnostics: List<DiagnosticTestResult> = emptyList()
    ): Pair<String, Boolean> {
        val cmd = rawCommand.trim()
        if (cmd.isEmpty()) return "" to false

        val tokens = cmd.split(Regex("\\s+"))
        val head = tokens.first().lowercase()
        val arg1 = tokens.getOrNull(1)?.lowercase()
        val arg2 = tokens.getOrNull(2)?.lowercase()

        if (head == "tmx") {
            return executeTmxCommand(arg1, arg2, hardware, currentMedia, config, queueJobs, diagnostics)
        }

        return when (head) {
            "help" -> buildHelpText() to false
            "uname" -> "Linux ${Build.BOARD} Android-${Build.VERSION.RELEASE} API-${Build.VERSION.SDK_INT} ${hardware.cpuAbis.firstOrNull() ?: "arm64-v8a"}" to false
            "lscpu" -> formatHardwareReport(hardware) to false
            "free" -> buildString {
                val used = (hardware.totalRamMb - hardware.availableRamMb).coerceAtLeast(0)
                appendLine("               total        used        free")
                append("Mem:      ${"%8d".format(hardware.totalRamMb)}MB  ${"%8d".format(used)}MB  ${"%8d".format(hardware.availableRamMb)}MB")
            } to false
            "df" -> {
                val stat = StatFs(context.filesDir.absolutePath)
                val totalGb = stat.totalBytes / (1024.0 * 1024.0 * 1024.0)
                val availGb = stat.availableBytes / (1024.0 * 1024.0 * 1024.0)
                "App Storage: ${"%.2f".format(availGb)} GB free / ${"%.2f".format(totalGb)} GB total (${context.filesDir.absolutePath})" to false
            }
            "getprop" -> buildString {
                appendLine("[ro.build.version.release]: [${Build.VERSION.RELEASE}]")
                appendLine("[ro.build.version.sdk]: [${Build.VERSION.SDK_INT}]")
                appendLine("[ro.product.model]: [${Build.MODEL}]")
                appendLine("[ro.hardware]: [${Build.HARDWARE}]")
                append("[tmx.engine.mode]: [local-mediacodec-gles]")
            } to false
            "tmx-thermal" -> {
                val (label, code) = capabilityDetector.readThermalStatus()
                "Thermal Status: $label (code=$code)\nDisplay HDR: ${hardware.displayHdrTypes.ifEmpty { listOf("SDR") }.joinToString()}" to false
            }
            "tmx-codecs" -> formatCodecList(hardware) to false
            "tmx-probe", "ffprobe" -> formatMediaProbe(currentMedia)
            "tmx-ffmpeg" -> "Generated FFmpeg Command:\n${FfmpegCommandBuilder.buildCommand(config, currentMedia?.kind ?: com.example.model.MediaInputKind.VIDEO, currentMedia?.displayName ?: "input.mp4")}" to false
            "termux" -> {
                val status = if (hardware.termuxInstalled) "INSTALLED (com.termux)" else "NOT INSTALLED"
                "Termux Integration Status: $status\nLicense Reference: GPLv3 (open-source terminal & pkg architecture)\nRole: Optional CLI companion for external ffmpeg/ffprobe execution." to false
            }
            "shizuku" -> {
                val status = if (hardware.shizukuInstalled) "INSTALLED (moe.shizuku.privileged.api)" else "NOT INSTALLED"
                "Shizuku Status: $status\nRequirement: OPTIONAL (never required for SAF/MediaCodec transcoding)." to false
            }
            "ls" -> {
                val outDir = File(context.filesDir, "tmx_outputs")
                val files = outDir.listFiles()?.toList().orEmpty()
                if (files.isEmpty()) "(tmx_outputs empty)" to false
                else files.joinToString("\n") { "${it.name} (${it.length() / 1024} KB)" } to false
            }
            "pwd" -> context.filesDir.absolutePath to false
            else -> "Unknown command '$head'. Type 'tmx help' or 'help' for supported restricted commands." to true
        }
    }

    private fun executeTmxCommand(
        sub: String?,
        sub2: String?,
        hardware: DeviceHardwareProfile,
        currentMedia: MediaInspectionResult?,
        config: TranscodeConfig,
        queueJobs: List<ProcessingJobRecord>,
        diagnostics: List<DiagnosticTestResult>
    ): Pair<String, Boolean> {
        return when (sub) {
            null, "help" -> buildHelpText() to false
            "version" -> "TMXManager 2.0 (${BuildConfig.VERSION_NAME}) • SDK ${Build.VERSION.SDK_INT} • Local MediaCodec + EGL14" to false
            "system" -> if (sub2 == "inspect" || sub2 == null) {
                buildString {
                    appendLine("Android  : ${hardware.androidVersion} (API ${hardware.sdkInt})")
                    appendLine("RAM      : ${hardware.availableRamMb} MB free / ${hardware.totalRamMb} MB total")
                    appendLine("Storage  : ${hardware.availableStorageMb} MB free / ${hardware.totalStorageMb} MB total")
                    appendLine("Battery  : ${hardware.batteryPercent?.let { "$it%" } ?: "Unavailable"} (${if (hardware.batteryCharging) "Charging" else "Discharging"})")
                    append("Thermal  : ${hardware.thermalStatusLabel} (code=${hardware.thermalStatusCode})")
                } to false
            } else "Usage: tmx system inspect" to true
            "device", "hardware" -> if (sub2 == "inspect" || sub2 == null) formatHardwareReport(hardware) to false else "Usage: tmx hardware inspect" to true
            "codec" -> if (sub2 == "list" || sub2 == null) formatCodecList(hardware) to false else "Usage: tmx codec list" to true
            "media" -> if (sub2 == "probe" || sub2 == null) formatMediaProbe(currentMedia) else "Usage: tmx media probe" to true
            "hdr" -> if (sub2 == "inspect" || sub2 == null) formatHdrInspect(currentMedia, hardware) else "Usage: tmx hdr inspect" to true
            "integrity" -> if (sub2 == "verify" || sub2 == null) {
                if (currentMedia == null) "No source media loaded. Select a file first." to true
                else "Full-File SHA-256 (${currentMedia.displayName}):\n${currentMedia.sha256Hex}\nBytes: ${currentMedia.fileSizeBytes} • Verified over full stream." to false
            } else "Usage: tmx integrity verify" to true
            "queue" -> if (sub2 == "list" || sub2 == null) {
                if (queueJobs.isEmpty()) "Processing Queue is empty (0 jobs)." to false
                else queueJobs.joinToString("\n") { "[${it.id}] ${it.status.label} | ${it.operationType.label} | ${it.sourceName} (${(it.progress * 100).toInt()}%)" } to false
            } else "Usage: tmx queue list" to true
            "diagnostics" -> {
                if (diagnostics.isEmpty()) "No diagnostic run recorded yet. Tap Run Suite in Diagnostics or About." to false
                else diagnostics.joinToString("\n") { "[${if (it.passed) "PASS" else "FAIL"}] ${it.name}: ${it.detail}" } to false
            }
            "ffmpeg" -> FfmpegCommandBuilder.buildCommand(
                config = config,
                inputKind = currentMedia?.kind ?: com.example.model.MediaInputKind.VIDEO,
                inputName = currentMedia?.displayName ?: "input.mp4"
            ) to false
            else -> "Unknown tmx subcommand '$sub'. Type 'tmx help' for supported commands." to true
        }
    }

    private fun formatHardwareReport(hardware: DeviceHardwareProfile): String = buildString {
        appendLine("SoC / Hardware : ${hardware.socModel}")
        appendLine("CPU Cores/ABIs : ${hardware.cpuCores} cores (${hardware.cpuAbis.joinToString()})")
        appendLine("GPU Renderer   : ${hardware.gpuRenderer} (${hardware.gpuVendor})")
        appendLine("GLES Version   : ${hardware.glesVersion} (${hardware.glesExtensionsCount} extensions)")
        appendLine("NNAPI / NPU    : ${if (hardware.nnapiAvailable) "OS API Available (Util % UNAVAILABLE)" else "Unavailable"}")
        appendLine("Live Clocks/%  : CPU MHz / GPU % / NPU % UNAVAILABLE (Android OS sandbox restricted)")
        appendLine("Encoders       : ${hardware.hardwareEncodersCount} HW / ${hardware.softwareEncodersCount} SW")
        append("Decoders       : ${hardware.hardwareDecodersCount} HW / ${hardware.softwareDecodersCount} SW")
    }

    private fun formatCodecList(hardware: DeviceHardwareProfile): String = buildString {
        val videoEncs = hardware.codecs.filter { it.isEncoder && it.mimeType.startsWith("video/") }
        appendLine("Video Encoders (${videoEncs.size} entries):")
        videoEncs.take(16).forEach { c ->
            val hdr = if (c.supports10BitHdr) "HDR10" else "SDR"
            appendLine("  [${c.accelerationType.label}] ${c.name} | ${c.mimeType} | max ${c.maxFps ?: "?"}fps | $hdr")
        }
    }

    private fun formatMediaProbe(currentMedia: MediaInspectionResult?): Pair<String, Boolean> {
        if (currentMedia == null) {
            return "No media loaded. Select a video or image first." to true
        }
        return buildString {
            appendLine("Stream #0 (${currentMedia.kind}): ${currentMedia.displayName}")
            appendLine("  Container/MIME : ${currentMedia.containerFormat ?: currentMedia.mimeType}")
            appendLine("  Dimensions     : ${currentMedia.width}x${currentMedia.height} (rot ${currentMedia.rotationDegrees ?: 0}°)")
            appendLine("  FPS            : ${currentMedia.fps ?: "UNKNOWN"}")
            appendLine("  Video Codec    : ${currentMedia.videoCodec ?: "UNKNOWN"} ${currentMedia.videoProfile?.let { "($it)" } ?: ""}")
            appendLine("  Pixel/BitDepth : ${currentMedia.pixelFormat ?: "UNKNOWN"} (${currentMedia.bitDepth?.let { "$it-bit" } ?: "UNKNOWN"})")
            appendLine("  Audio Codec    : ${currentMedia.audioCodec ?: "NOT PRESENT"} (${currentMedia.audioSampleRateHz ?: "?"} Hz, ${currentMedia.audioChannels ?: "?"}ch)")
            appendLine("  HDR / Color    : ${currentMedia.hdrFormat ?: "SDR"} (${currentMedia.colorStandard ?: "UNKNOWN"} / ${currentMedia.colorTransfer ?: "UNKNOWN"})")
            append("  SHA-256        : ${currentMedia.sha256Hex}")
        } to false
    }

    private fun formatHdrInspect(currentMedia: MediaInspectionResult?, hardware: DeviceHardwareProfile): Pair<String, Boolean> {
        val displayHdr = hardware.displayHdrTypes.ifEmpty { listOf("SDR Only") }.joinToString()
        if (currentMedia == null) {
            return "Display HDR: $displayHdr\nHEVC 10-bit HW Encoder: ${hardware.supportsHevcHdr10}\nDolby Vision Codec: ${hardware.supportsDolbyVision}\nLoad media to inspect source HDR atoms." to false
        }
        return buildString {
            appendLine("Display HDR        : $displayHdr")
            appendLine("Source HDR Format  : ${currentMedia.hdrFormat ?: "NOT PRESENT (SDR)"}")
            appendLine("Primaries / Xfer   : ${currentMedia.colorStandard ?: "UNKNOWN"} / ${currentMedia.colorTransfer ?: "UNKNOWN"}")
            appendLine("MaxCLL / MaxFALL   : ${currentMedia.maxCllNits ?: "NOT PRESENT"} / ${currentMedia.maxFallNits ?: "NOT PRESENT"}")
            appendLine("Mastering Display  : ${currentMedia.masteringDisplay ?: "NOT PRESENT"}")
            append("Dolby Vision Atom  : ${currentMedia.dolbyVisionProfile ?: "NOT PRESENT"}")
        } to false
    }

    private fun buildHelpText(): String = """
        TMXManager 2.0 Developer Terminal (Restricted Safe Dispatcher)
        TMX 2.0 Commands:
          tmx help               Show command reference
          tmx version            App engine & SDK version
          tmx system inspect     Android OS, RAM, Storage, Battery & Thermal
          tmx hardware inspect   SoC, CPU, GPU GLES & Codec counts
          tmx codec list         Hardware/Software video encoders
          tmx media probe        Detailed stream/container probe
          tmx hdr inspect        Color primaries, PQ/HLG, MaxCLL & DV atoms
          tmx integrity verify   Full-file SHA-256 digest of active source
          tmx queue list         Active processing queue jobs
          tmx diagnostics        Latest diagnostic suite summary
          tmx ffmpeg             Generated FFmpeg CLI for active config
        Legacy / POSIX Aliases:
          uname, lscpu, free, df, tmx-codecs, tmx-thermal, tmx-probe, termux, shizuku, ls, pwd, clear
    """.trimIndent()
}
