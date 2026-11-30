package com.example.engine

import android.app.ActivityManager
import android.content.Context
import android.content.Intent
import android.content.IntentFilter
import android.content.pm.PackageManager
import android.hardware.display.DisplayManager
import android.media.MediaCodecInfo
import android.media.MediaCodecList
import android.opengl.EGL14
import android.opengl.EGLConfig
import android.opengl.GLES20
import android.os.BatteryManager
import android.os.Build
import android.os.PowerManager
import android.os.StatFs
import android.view.Display
import com.example.model.CodecAccelerationType
import com.example.model.CodecCapabilityInfo
import com.example.model.ConfigValidationResult
import com.example.model.DeviceHardwareProfile
import com.example.model.ExecutionMode
import com.example.model.HdrMode
import com.example.model.TranscodeConfig
import java.io.File

class DeviceCapabilityDetector(private val context: Context) {

    fun inspectDevice(): DeviceHardwareProfile {
        val codecs = collectCodecs()
        val glesInfo = probeGlesGpuInfo()
        val (totalRamMb, availRamMb) = readMemoryMb()
        val (totalStorageMb, availStorageMb) = readStorageMb()
        val (batteryPct, batteryCharging) = readBatteryInfo()
        val (thermalLabel, thermalCode) = readThermalStatus()
        val hdrTypes = readDisplayHdrCapabilities()

        val videoEncoders = codecs.filter { it.isEncoder && it.mimeType.startsWith("video/") }
        val videoDecoders = codecs.filter { !it.isEncoder && it.mimeType.startsWith("video/") }
        val hwEncoders = videoEncoders.count { it.accelerationType == CodecAccelerationType.HARDWARE }
        val swEncoders = videoEncoders.count { it.accelerationType != CodecAccelerationType.HARDWARE }
        val hwDecoders = videoDecoders.count { it.accelerationType == CodecAccelerationType.HARDWARE }
        val swDecoders = videoDecoders.count { it.accelerationType != CodecAccelerationType.HARDWARE }

        return DeviceHardwareProfile(
            androidVersion = Build.VERSION.RELEASE ?: "Unknown",
            sdkInt = Build.VERSION.SDK_INT,
            socModel = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
                Build.SOC_MODEL.takeIf { it.isNotBlank() && it != Build.UNKNOWN } ?: Build.HARDWARE
            } else {
                Build.HARDWARE
            },
            cpuCores = Runtime.getRuntime().availableProcessors().coerceAtLeast(1),
            cpuAbis = Build.SUPPORTED_ABIS?.toList().orEmpty(),
            gpuRenderer = glesInfo.renderer,
            gpuVendor = glesInfo.vendor,
            totalRamMb = totalRamMb,
            availableRamMb = availRamMb,
            thermalStatusLabel = thermalLabel,
            thermalStatusCode = thermalCode,
            displayHdrTypes = hdrTypes,
            nnapiAvailable = Build.VERSION.SDK_INT >= Build.VERSION_CODES.O_MR1,
            hardwareEncodersCount = hwEncoders,
            softwareEncodersCount = swEncoders,
            supportsHevcHdr10 = videoEncoders.any { it.mimeType == "video/hevc" && it.supports10BitHdr },
            supportsDolbyVision = codecs.any { it.supportsDolbyVision },
            supportsAv1Encode = videoEncoders.any { it.mimeType == "video/av01" },
            termuxInstalled = isPackageInstalled("com.termux"),
            shizukuInstalled = isPackageInstalled("moe.shizuku.privileged.api"),
            firefoxInstalled = listOf("org.mozilla.firefox", "org.mozilla.fenix", "org.mozilla.firefox_beta")
                .any { isPackageInstalled(it) },
            codecs = codecs,
            totalStorageMb = totalStorageMb,
            availableStorageMb = availStorageMb,
            batteryPercent = batteryPct,
            batteryCharging = batteryCharging,
            glesVersion = glesInfo.version,
            glesExtensionsCount = glesInfo.extensionsCount,
            hardwareDecodersCount = hwDecoders,
            softwareDecodersCount = swDecoders
        )
    }

    fun readThermalStatus(): Pair<String, Int> {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.Q) {
            return "API < 29 (Unsupported)" to -1
        }
        val pm = context.getSystemService(Context.POWER_SERVICE) as? PowerManager
            ?: return "Unavailable" to -1
        val status = pm.currentThermalStatus
        val label = when (status) {
            PowerManager.THERMAL_STATUS_NONE -> "NOMINAL"
            PowerManager.THERMAL_STATUS_LIGHT -> "LIGHT"
            PowerManager.THERMAL_STATUS_MODERATE -> "MODERATE"
            PowerManager.THERMAL_STATUS_SEVERE -> "SEVERE"
            PowerManager.THERMAL_STATUS_CRITICAL -> "CRITICAL"
            PowerManager.THERMAL_STATUS_EMERGENCY -> "EMERGENCY"
            PowerManager.THERMAL_STATUS_SHUTDOWN -> "SHUTDOWN"
            else -> "STATE_$status"
        }
        return label to status
    }

    fun validateConfig(
        config: TranscodeConfig,
        profile: DeviceHardwareProfile,
        executionMode: ExecutionMode
    ): ConfigValidationResult {
        val errors = mutableListOf<String>()
        val warnings = mutableListOf<String>()

        val numericBitrate = config.bitrateInputRaw.toDoubleOrNull()
        if (numericBitrate == null || numericBitrate <= 0.0) {
            errors += "Enter a valid positive numeric bitrate in ${config.bitrateUnit.label}."
        } else {
            if (numericBitrate < config.bitrateUnit.min || numericBitrate > config.bitrateUnit.max) {
                errors += "Bitrate must be between ${config.bitrateUnit.min.toInt()} and ${config.bitrateUnit.max.toInt()} ${config.bitrateUnit.label}."
            }
        }

        if (config.fps !in 1..240) errors += "Frame rate must be between 1 and 240 FPS."
        if (config.peakNits !in 50..10000) errors += "Peak brightness must be between 50 and 10000 nits."
        if (config.maxFallNits !in 10..config.peakNits) {
            errors += "MaxFALL (${config.maxFallNits}) must be between 10 and Peak Nits (${config.peakNits})."
        }
        if (config.customWidth < 128 || config.customHeight < 128) {
            errors += "Custom resolution must be at least 128x128."
        }

        val matchingEncoders = profile.codecs.filter {
            it.isEncoder && it.mimeType == config.codec.mimeType
        }.let { list ->
            when (executionMode) {
                ExecutionMode.HARDWARE -> list.filter { it.isHardwareAccelerated }.ifEmpty { list }
                ExecutionMode.SOFTWARE -> list.filter { !it.isHardwareAccelerated }.ifEmpty { list }
                else -> list.sortedByDescending { it.isHardwareAccelerated }
            }
        }

        val bestEncoder = matchingEncoders.firstOrNull()
        var effectiveBitrate = config.bitrateBps.coerceAtLeast(250_000L)
        var effectiveFps = config.fps.coerceIn(1, 240)
        var ceilingNote: String? = null

        if (bestEncoder == null) {
            errors += "Device has no ${config.codec.displayName} encoder available. Switch codec to H.264/HEVC."
        } else {
            val maxEncBitrate = bestEncoder.maxBitrateBps?.toLong()
            if (maxEncBitrate != null && effectiveBitrate > maxEncBitrate) {
                val maxMbps = maxEncBitrate / 1_000_000.0
                warnings += "${bestEncoder.name} caps bitrate at ${"%.1f".format(maxMbps)} Mbps; requested ${"%.1f".format(config.bitrateMbps)} Mbps will be clamped."
                effectiveBitrate = maxEncBitrate
                ceilingNote = "Encoder bitrate ceiling: ${"%.1f".format(maxMbps)} Mbps (${bestEncoder.name})"
            }
            val maxEncFps = bestEncoder.maxFps
            if (maxEncFps != null && effectiveFps > maxEncFps) {
                warnings += "${bestEncoder.name} caps frame rate at $maxEncFps FPS at target profile; clamping from $effectiveFps FPS."
                effectiveFps = maxEncFps
            }
            if ((config.hdrMode == HdrMode.HDR10 || config.hdrMode == HdrMode.HLG) && !bestEncoder.supports10BitHdr) {
                warnings += "${bestEncoder.name} does not advertise 10-bit HDR10/HLG profile; output will preserve metadata tags or fall back to 8-bit SDR surface."
            }
            if (config.dolbyVisionCompat && !profile.supportsDolbyVision) {
                warnings += "Hardware Dolby Vision encoder unavailable on this SoC; applying HDR10/BT.2020 compatibility base metadata."
            }
            if (!config.container.muxerNativeSupported) {
                warnings += "Android MediaMuxer natively writes MP4/WebM; ${config.container.label} uses MP4 fallback locally or full FFmpeg CLI export in Termux."
            }
        }

        if (executionMode == ExecutionMode.BATTERY_EFFICIENT && effectiveBitrate > 25_000_000L) {
            effectiveBitrate = 25_000_000L
            effectiveFps = effectiveFps.coerceAtMost(60)
            warnings += "Battery-Efficient mode limits bitrate to 25 Mbps / 60 FPS."
        }

        if (executionMode == ExecutionMode.THERMAL_AWARE && profile.thermalStatusCode >= 2) {
            effectiveBitrate = (effectiveBitrate * 0.65).toLong().coerceAtLeast(4_000_000L)
            effectiveFps = effectiveFps.coerceAtMost(60)
            warnings += "Thermal status ${profile.thermalStatusLabel} active: auto-throttling bitrate by 35% to protect device."
        }

        return ConfigValidationResult(
            isValid = errors.isEmpty(),
            errors = errors,
            warnings = warnings,
            effectiveBitrateBps = effectiveBitrate,
            effectiveFps = effectiveFps,
            hardwareCeilingNote = ceilingNote
        )
    }

    private fun collectCodecs(): List<CodecCapabilityInfo> {
        val list = MediaCodecList(MediaCodecList.ALL_CODECS).codecInfos
        val results = mutableListOf<CodecCapabilityInfo>()

        for (info in list) {
            for (mime in info.supportedTypes) {
                if (!mime.startsWith("video/") && !mime.startsWith("audio/")) continue
                val caps = runCatching { info.getCapabilitiesForType(mime) }.getOrNull() ?: continue
                val vCaps = caps.videoCapabilities

                val accelType = resolveAccelerationType(info)
                val isHw = accelType == CodecAccelerationType.HARDWARE

                val supports10BitHdr = caps.profileLevels.any { pl ->
                    (mime == "video/hevc" && (
                        pl.profile == MediaCodecInfo.CodecProfileLevel.HEVCProfileMain10 ||
                            pl.profile == MediaCodecInfo.CodecProfileLevel.HEVCProfileMain10HDR10 ||
                            (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q &&
                                pl.profile == MediaCodecInfo.CodecProfileLevel.HEVCProfileMain10HDR10Plus)
                        )) ||
                        (mime == "video/av01" && Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q &&
                            (pl.profile == MediaCodecInfo.CodecProfileLevel.AV1ProfileMain10HDR10 ||
                                pl.profile == MediaCodecInfo.CodecProfileLevel.AV1ProfileMain10))
                }

                val supportsDv = mime == "video/dolby-vision" ||
                    (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O_MR1 && caps.profileLevels.any {
                        it.profile == MediaCodecInfo.CodecProfileLevel.DolbyVisionProfileDvheSt ||
                            it.profile == MediaCodecInfo.CodecProfileLevel.DolbyVisionProfileDvheDtr
                    })

                val maxFps = runCatching {
                    vCaps?.getSupportedFrameRatesFor(1920, 1080)?.upper?.toInt()
                        ?: vCaps?.supportedFrameRates?.upper?.toInt()
                }.getOrNull()

                val profileNames = caps.profileLevels.map { describeProfile(mime, it.profile) }.distinct().take(6)
                val colorFormats = caps.colorFormats.map { describeColorFormat(it) }.distinct().take(4)

                results += CodecCapabilityInfo(
                    name = info.name,
                    mimeType = mime,
                    isEncoder = info.isEncoder,
                    isHardwareAccelerated = isHw,
                    maxWidth = vCaps?.supportedWidths?.upper,
                    maxHeight = vCaps?.supportedHeights?.upper,
                    maxFps = maxFps,
                    maxBitrateBps = vCaps?.bitrateRange?.upper,
                    supports10BitHdr = supports10BitHdr,
                    supportsDolbyVision = supportsDv,
                    accelerationType = accelType,
                    profileNames = profileNames,
                    colorFormatNames = colorFormats,
                    selectionRationale = "${accelType.label} • ${info.name}"
                )
            }
        }
        return results
    }

    private fun resolveAccelerationType(info: MediaCodecInfo): CodecAccelerationType {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
            return when {
                info.isHardwareAccelerated -> CodecAccelerationType.HARDWARE
                info.isSoftwareOnly -> CodecAccelerationType.SOFTWARE
                else -> CodecAccelerationType.UNKNOWN
            }
        }
        return if (info.name.startsWith("OMX.google.", ignoreCase = true) ||
            info.name.startsWith("c2.android.", ignoreCase = true)
        ) {
            CodecAccelerationType.SOFTWARE
        } else {
            CodecAccelerationType.UNKNOWN
        }
    }

    private fun describeProfile(mime: String, profile: Int): String = when (mime) {
        "video/hevc" -> when (profile) {
            MediaCodecInfo.CodecProfileLevel.HEVCProfileMain -> "Main"
            MediaCodecInfo.CodecProfileLevel.HEVCProfileMain10 -> "Main10"
            MediaCodecInfo.CodecProfileLevel.HEVCProfileMain10HDR10 -> "Main10 HDR10"
            MediaCodecInfo.CodecProfileLevel.HEVCProfileMain10HDR10Plus -> "Main10 HDR10+"
            else -> "P($profile)"
        }
        "video/avc" -> when (profile) {
            MediaCodecInfo.CodecProfileLevel.AVCProfileBaseline -> "Baseline"
            MediaCodecInfo.CodecProfileLevel.AVCProfileMain -> "Main"
            MediaCodecInfo.CodecProfileLevel.AVCProfileHigh -> "High"
            MediaCodecInfo.CodecProfileLevel.AVCProfileHigh10 -> "High10"
            else -> "P($profile)"
        }
        else -> "P($profile)"
    }

    @Suppress("DEPRECATION")
    private fun describeColorFormat(fmt: Int): String = when (fmt) {
        MediaCodecInfo.CodecCapabilities.COLOR_FormatSurface -> "Surface"
        MediaCodecInfo.CodecCapabilities.COLOR_FormatYUV420Flexible -> "YUV420Flex"
        MediaCodecInfo.CodecCapabilities.COLOR_FormatYUV420Planar -> "YUV420P"
        MediaCodecInfo.CodecCapabilities.COLOR_FormatYUV420SemiPlanar -> "NV12/NV21"
        else -> "0x${fmt.toString(16)}"
    }

    private fun readMemoryMb(): Pair<Long, Long> {
        val am = context.getSystemService(Context.ACTIVITY_SERVICE) as? ActivityManager
            ?: return 0L to 0L
        val mi = ActivityManager.MemoryInfo()
        am.getMemoryInfo(mi)
        return (mi.totalMem / (1024L * 1024L)) to (mi.availMem / (1024L * 1024L))
    }

    private fun readStorageMb(): Pair<Long, Long> {
        return runCatching {
            val stat = StatFs(context.filesDir.absolutePath)
            val totalMb = stat.totalBytes / (1024L * 1024L)
            val availMb = stat.availableBytes / (1024L * 1024L)
            totalMb to availMb
        }.getOrDefault(0L to 0L)
    }

    private fun readBatteryInfo(): Pair<Int?, Boolean> {
        return runCatching {
            val intent = context.registerReceiver(null, IntentFilter(Intent.ACTION_BATTERY_CHANGED))
            val level = intent?.getIntExtra(BatteryManager.EXTRA_LEVEL, -1) ?: -1
            val scale = intent?.getIntExtra(BatteryManager.EXTRA_SCALE, -1) ?: -1
            val status = intent?.getIntExtra(BatteryManager.EXTRA_STATUS, -1) ?: -1
            val pct = if (level >= 0 && scale > 0) ((level * 100f) / scale).toInt() else null
            val charging = status == BatteryManager.BATTERY_STATUS_CHARGING ||
                status == BatteryManager.BATTERY_STATUS_FULL
            pct to charging
        }.getOrDefault(null to false)
    }

    @Suppress("DEPRECATION")
    private fun readDisplayHdrCapabilities(): List<String> {
        val dm = context.getSystemService(Context.DISPLAY_SERVICE) as? DisplayManager ?: return emptyList()
        val display = dm.getDisplay(Display.DEFAULT_DISPLAY) ?: return emptyList()
        val rawTypes = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.UPSIDE_DOWN_CAKE) {
            display.mode?.supportedHdrTypes?.toList().orEmpty()
        } else {
            display.hdrCapabilities?.supportedHdrTypes?.toList().orEmpty()
        }
        return rawTypes.map { type ->
            when (type) {
                Display.HdrCapabilities.HDR_TYPE_DOLBY_VISION -> "Dolby Vision"
                Display.HdrCapabilities.HDR_TYPE_HDR10 -> "HDR10"
                Display.HdrCapabilities.HDR_TYPE_HLG -> "HLG"
                Display.HdrCapabilities.HDR_TYPE_HDR10_PLUS -> "HDR10+"
                else -> "HDR ($type)"
            }
        }
    }

    private data class GlesProbeResult(
        val renderer: String,
        val vendor: String,
        val version: String,
        val extensionsCount: Int
    )

    private fun probeGlesGpuInfo(): GlesProbeResult {
        return runCatching {
            val dpy = EGL14.eglGetDisplay(EGL14.EGL_DEFAULT_DISPLAY)
            if (dpy == EGL14.EGL_NO_DISPLAY) {
                return GlesProbeResult("Unavailable", "Unknown", "Unavailable", 0)
            }
            val version = IntArray(2)
            if (!EGL14.eglInitialize(dpy, version, 0, version, 1)) {
                return GlesProbeResult("Unavailable", "Unknown", "Unavailable", 0)
            }

            val attribList = intArrayOf(
                EGL14.EGL_RENDERABLE_TYPE, EGL14.EGL_OPENGL_ES2_BIT,
                EGL14.EGL_SURFACE_TYPE, EGL14.EGL_PBUFFER_BIT,
                EGL14.EGL_NONE
            )
            val configs = arrayOfNulls<EGLConfig>(1)
            val numConfigs = IntArray(1)
            EGL14.eglChooseConfig(dpy, attribList, 0, configs, 0, 1, numConfigs, 0)
            val cfg = configs.firstOrNull()
                ?: return GlesProbeResult("EGL Config Unavailable", "Unknown", "EGL ${version[0]}.${version[1]}", 0)
            val ctx = EGL14.eglCreateContext(
                dpy, cfg, EGL14.EGL_NO_CONTEXT,
                intArrayOf(EGL14.EGL_CONTEXT_CLIENT_VERSION, 2, EGL14.EGL_NONE), 0
            )
            val surf = EGL14.eglCreatePbufferSurface(
                dpy, cfg, intArrayOf(EGL14.EGL_WIDTH, 1, EGL14.EGL_HEIGHT, 1, EGL14.EGL_NONE), 0
            )
            EGL14.eglMakeCurrent(dpy, surf, surf, ctx)
            val renderer = GLES20.glGetString(GLES20.GL_RENDERER) ?: "GLES20 Renderer"
            val vendor = GLES20.glGetString(GLES20.GL_VENDOR) ?: "Unknown Vendor"
            val glVersion = GLES20.glGetString(GLES20.GL_VERSION) ?: "OpenGL ES 2.0"
            val extCount = (GLES20.glGetString(GLES20.GL_EXTENSIONS) ?: "")
                .split(' ')
                .count { it.isNotBlank() }
            EGL14.eglMakeCurrent(dpy, EGL14.EGL_NO_SURFACE, EGL14.EGL_NO_SURFACE, EGL14.EGL_NO_CONTEXT)
            EGL14.eglDestroySurface(dpy, surf)
            EGL14.eglDestroyContext(dpy, ctx)
            EGL14.eglTerminate(dpy)
            GlesProbeResult(renderer, vendor, glVersion, extCount)
        }.getOrElse {
            GlesProbeResult("GLES Probe Fallback (${Build.HARDWARE})", Build.MANUFACTURER, "Unavailable", 0)
        }
    }

    private fun isPackageInstalled(packageName: String): Boolean {
        return runCatching {
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
                context.packageManager.getPackageInfo(packageName, PackageManager.PackageInfoFlags.of(0))
            } else {
                @Suppress("DEPRECATION")
                context.packageManager.getPackageInfo(packageName, 0)
            }
            true
        }.getOrDefault(false)
    }

    fun readProcCpuSummary(): String {
        val file = File("/proc/cpuinfo")
        if (!file.canRead()) return "Hardware: ${Build.HARDWARE} (${Runtime.getRuntime().availableProcessors()} cores)"
        return runCatching {
            file.readLines().take(24).joinToString("\n")
        }.getOrElse { "CPU Cores: ${Runtime.getRuntime().availableProcessors()}" }
    }
}
