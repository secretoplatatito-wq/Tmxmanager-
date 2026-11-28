package com.example.engine

import android.content.Context
import android.os.Build
import android.os.Environment
import android.os.StatFs
import com.example.model.DeviceHardwareProfile
import com.example.model.MediaInspectionResult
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
        config: TranscodeConfig
    ): Pair<String, Boolean> {
        val cmd = rawCommand.trim()
        if (cmd.isEmpty()) return "" to false

        val tokens = cmd.split(Regex("\\s+"))
        val head = tokens.first().lowercase()

        return when (head) {
            "help" -> buildHelpText() to false
            "uname" -> "Linux ${Build.BOARD} Android-${Build.VERSION.RELEASE} API-${Build.VERSION.SDK_INT} ${hardware.cpuAbis.firstOrNull() ?: "arm64-v8a"}" to false
            "lscpu" -> buildString {
                appendLine("SoC / Hardware : ${hardware.socModel}")
                appendLine("CPU Cores      : ${hardware.cpuCores}")
                appendLine("ABIs           : ${hardware.cpuAbis.joinToString()}")
                appendLine("GPU Renderer   : ${hardware.gpuRenderer} (${hardware.gpuVendor})")
                appendLine("NNAPI / NPU    : ${if (hardware.nnapiAvailable) "Available (API ${hardware.sdkInt})" else "Unavailable"}")
                append(capabilityDetector.readProcCpuSummary())
            } to false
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
            "tmx-codecs" -> buildString {
                val videoEncs = hardware.codecs.filter { it.isEncoder && it.mimeType.startsWith("video/") }
                appendLine("Video Encoders (${videoEncs.size} entries):")
                videoEncs.take(14).forEach { c ->
                    val kind = if (c.isHardwareAccelerated) "HW" else "SW"
                    val hdr = if (c.supports10BitHdr) "HDR10" else "SDR"
                    appendLine("  [$kind] ${c.name} | ${c.mimeType} | max ${c.maxFps ?: "?"}fps | $hdr")
                }
            } to false
            "tmx-probe", "ffprobe" -> {
                if (currentMedia == null) {
                    "No media loaded. Select a video or image on the MAIN tab first." to true
                } else {
                    buildString {
                        appendLine("Stream #0 (${currentMedia.kind}): ${currentMedia.displayName}")
                        appendLine("  MIME/Container : ${currentMedia.mimeType}")
                        appendLine("  Dimensions     : ${currentMedia.width}x${currentMedia.height}")
                        appendLine("  FPS            : ${currentMedia.fps ?: "N/A"}")
                        appendLine("  Video Codec    : ${currentMedia.videoCodec ?: "N/A"}")
                        appendLine("  Audio Codec    : ${currentMedia.audioCodec ?: "None"}")
                        appendLine("  HDR / Color    : ${currentMedia.hdrFormat ?: "SDR"} (${currentMedia.colorStandard ?: "?"} / ${currentMedia.colorTransfer ?: "?"})")
                        append("  SHA-256        : ${currentMedia.sha256Hex}")
                    } to false
                }
            }
            "tmx-ffmpeg" -> {
                val cli = FfmpegCommandBuilder.buildCommand(
                    config = config,
                    inputKind = currentMedia?.kind ?: com.example.model.MediaInputKind.VIDEO,
                    inputName = currentMedia?.displayName ?: "input.mp4"
                )
                "Generated FFmpeg Command:\n$cli" to false
            }
            "ffmpeg" -> {
                val termuxBin = File("/data/data/com.termux/files/usr/bin/ffmpeg")
                val localPath = System.getenv("PATH")?.split(':')?.map { File(it, "ffmpeg") }?.firstOrNull { it.canExecute() }
                when {
                    localPath != null -> runExternalCommand(listOf(localPath.absolutePath) + tokens.drop(1))
                    hardware.termuxInstalled -> (
                        "Termux detected (com.termux). Due to Android SELinux app isolation, execute directly inside Termux:\n" +
                            "  pkg install ffmpeg\n  ${FfmpegCommandBuilder.buildCommand(config)}\n" +
                            "Meanwhile, TMXManager runs hardware MediaCodec + GLES locally without external binaries."
                        ) to false
                    termuxBin.exists() -> "Found Termux binary path (isolated SELinux sandbox). Use Termux terminal directly or TMX local MediaCodec engine." to false
                    else -> (
                        "Standalone ffmpeg binary not bundled (Google Play DCL compliant). " +
                            "TMXManager uses Android Hardware MediaCodec + EGL14 locally, or copy 'tmx-ffmpeg' into Termux."
                        ) to false
                }
            }
            "termux" -> {
                val status = if (hardware.termuxInstalled) "INSTALLED (com.termux)" else "NOT INSTALLED"
                "Termux Integration Status: $status\nLicense Reference: GPLv3 (open-source terminal & pkg architecture)\nRole: Optional CLI companion for external ffmpeg/ffprobe execution." to false
            }
            "shizuku" -> {
                val status = if (hardware.shizukuInstalled) "INSTALLED (moe.shizuku.privileged.api)" else "NOT INSTALLED"
                "Shizuku Status: $status\nRequirement: OPTIONAL (never required for ordinary SAF/MediaCodec transcoding).\nNote: Shizuku provides optional ADB-level binder APIs where user-granted; it does not grant unrestricted root." to false
            }
            "ls" -> {
                val outDir = File(context.filesDir, "tmx_outputs")
                val files = outDir.listFiles()?.toList().orEmpty()
                if (files.isEmpty()) "(tmx_outputs empty)" to false
                else files.joinToString("\n") { "${it.name} (${it.length() / 1024} KB)" } to false
            }
            "pwd" -> context.filesDir.absolutePath to false
            else -> "Unknown command '$head'. Type 'help' for available TMX shell commands." to true
        }
    }

    private fun runExternalCommand(cmd: List<String>): Pair<String, Boolean> {
        return runCatching {
            val proc = ProcessBuilder(cmd).redirectErrorStream(true).start()
            val out = proc.inputStream.bufferedReader().readText().take(4000)
            val exit = proc.waitFor()
            "$out\n[exit=$exit]" to (exit != 0)
        }.getOrElse { "Command execution failed: ${it.localizedMessage}" to true }
    }

    private fun buildHelpText(): String = """
        TMXManager Beta Shell (Local Kotlin Engine)
        Available commands:
          help         Show available commands
          uname        Kernel, Android version & ABI info
          lscpu        SoC, CPU cores, GPU GLES & /proc/cpuinfo
          free         Real-time memory usage
          df           App output storage capacity
          tmx-codecs   List device MediaCodec HW/SW encoders
          tmx-thermal  Live thermal status & HDR display caps
          tmx-probe    Inspect loaded source media & SHA-256
          tmx-ffmpeg   Print exact FFmpeg CLI for active preset
          termux       Inspect optional Termux integration
          shizuku      Inspect optional Shizuku status
          ls / pwd     List local TMX output files
          clear        Clear terminal history
    """.trimIndent()
}
