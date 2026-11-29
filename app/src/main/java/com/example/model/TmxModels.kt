package com.example.model

import android.net.Uri

enum class ProcessingPreset(
    val title: String,
    val tag: String,
    val summary: String,
    val bitrateMbps: Double,
    val fps: Int,
    val hdrMode: HdrMode,
    val dolbyVisionCompat: Boolean,
    val peakNits: Int,
    val maxFallNits: Int,
    val codec: VideoCodecType,
    val qualityLevel: Int,
    val audioBitrateKbps: Int
) {
    BEST(
        title = "Best",
        tag = "100M • 120FPS",
        summary = "Maximum hardware bitrate, 120 FPS fluid motion, HDR10 + Dolby Vision metadata.",
        bitrateMbps = 100.0,
        fps = 120,
        hdrMode = HdrMode.DOLBY_VISION_COMPAT,
        dolbyVisionCompat = true,
        peakNits = 1000,
        maxFallNits = 400,
        codec = VideoCodecType.HEVC,
        qualityLevel = 95,
        audioBitrateKbps = 320
    ),
    SUPERBRIGHT(
        title = "Superbright",
        tag = "4000 NITS",
        summary = "Boosted PQ luminance curve & 4000-nit MaxCLL HDR10 mastering metadata.",
        bitrateMbps = 85.0,
        fps = 60,
        hdrMode = HdrMode.HDR10,
        dolbyVisionCompat = true,
        peakNits = 4000,
        maxFallNits = 1200,
        codec = VideoCodecType.HEVC,
        qualityLevel = 92,
        audioBitrateKbps = 256
    ),
    CINEMATIC(
        title = "Cinematic",
        tag = "24/60 • BT.2020",
        summary = "Filmic 10-bit BT.2020 tone curve, balanced 60 Mbps mastering bitrate.",
        bitrateMbps = 60.0,
        fps = 24,
        hdrMode = HdrMode.HDR10,
        dolbyVisionCompat = false,
        peakNits = 1000,
        maxFallNits = 300,
        codec = VideoCodecType.HEVC,
        qualityLevel = 90,
        audioBitrateKbps = 256
    ),
    BATTERY_EFFICIENT(
        title = "Battery Efficient",
        tag = "LOW THERMALS",
        summary = "Hardware-accelerated low-power encode with thermal-safe 18 Mbps ceiling.",
        bitrateMbps = 18.0,
        fps = 30,
        hdrMode = HdrMode.SDR,
        dolbyVisionCompat = false,
        peakNits = 100,
        maxFallNits = 100,
        codec = VideoCodecType.H264,
        qualityLevel = 78,
        audioBitrateKbps = 128
    ),
    PROFESSIONAL(
        title = "Professional",
        tag = "MASTERING",
        summary = "100 Mbps+ customizable master, 120 FPS, 10000-nit ST.2086 reference metadata.",
        bitrateMbps = 100.0,
        fps = 120,
        hdrMode = HdrMode.DOLBY_VISION_COMPAT,
        dolbyVisionCompat = true,
        peakNits = 10000,
        maxFallNits = 2000,
        codec = VideoCodecType.HEVC,
        qualityLevel = 100,
        audioBitrateKbps = 384
    )
}

enum class VideoCodecType(val displayName: String, val mimeType: String, val ffmpegEncoder: String) {
    HEVC("H.265 / HEVC", "video/hevc", "hevc_mediacodec"),
    H264("H.264 / AVC", "video/avc", "h264_mediacodec"),
    AV1("AV1", "video/av01", "libsvtav1")
}

enum class ContainerFormat(val label: String, val extension: String, val muxerNativeSupported: Boolean) {
    MP4("MP4 (ISOBMFF)", "mp4", true),
    MOV("MOV (QuickTime)", "mov", false),
    MKV("MKV (Matroska)", "mkv", false),
    WEBM("WebM (VP9/AV1)", "webm", true)
}

enum class HdrMode(val label: String) {
    SDR("SDR (BT.709)"),
    HDR10("HDR10 (BT.2020 PQ)"),
    HLG("HLG (BT.2020)"),
    DOLBY_VISION_COMPAT("Dolby Vision + HDR10 Base")
}

enum class AudioCodecType(val label: String, val mimeType: String) {
    AAC("AAC-LC", "audio/mp4a-latm"),
    OPUS("Opus", "audio/opus"),
    PASSTHROUGH("Source Passthrough", "")
}

enum class ResolutionTarget(val label: String, val width: Int?, val height: Int?) {
    SOURCE("Source", null, null),
    HD_720("720p", 1280, 720),
    FHD_1080("1080p", 1920, 1080),
    QHD_1440("1440p", 2560, 1440),
    UHD_4K("2160p 4K", 3840, 2160),
    CUSTOM("Custom", null, null)
}

enum class ExecutionMode(val label: String, val description: String) {
    AUTO("Automatic", "Prefers hardware MediaCodec with automatic thermal fallback"),
    HARDWARE("Hardware Accel", "Forces hardware MediaCodec / GPU surface pipeline"),
    SOFTWARE("Software Encode", "Uses software codec fallback when hardware rejects config"),
    BATTERY_EFFICIENT("Battery Efficient", "Caps bitrate & frame rate to reduce battery drain"),
    THERMAL_AWARE("Thermal-Aware", "Dynamically throttles encoding under moderate/severe heat")
}

enum class BitrateUnit(val label: String, val min: Double, val max: Double) {
    MBPS("Mbps", 0.5, 500.0),
    KBPS("Kbps", 500.0, 500_000.0)
}

enum class ThemeVariant(val label: String) {
    ELECTRIC_VIOLET("Electric Violet"),
    OBSIDIAN_PLUM("Obsidian Plum"),
    ULTRAVIOLET_NEON("Ultraviolet Neon")
}

enum class MediaInputKind {
    VIDEO,
    IMAGE
}

data class TranscodeConfig(
    val preset: ProcessingPreset? = ProcessingPreset.BEST,
    val bitrateInputRaw: String = "100",
    val bitrateUnit: BitrateUnit = BitrateUnit.MBPS,
    val resolutionTarget: ResolutionTarget = ResolutionTarget.SOURCE,
    val customWidth: Int = 1920,
    val customHeight: Int = 1080,
    val fps: Int = 120,
    val hdrMode: HdrMode = HdrMode.DOLBY_VISION_COMPAT,
    val dolbyVisionCompat: Boolean = true,
    val peakNits: Int = 1000,
    val maxFallNits: Int = 400,
    val codec: VideoCodecType = VideoCodecType.HEVC,
    val container: ContainerFormat = ContainerFormat.MP4,
    val qualityLevel: Int = 95,
    val audioCodec: AudioCodecType = AudioCodecType.AAC,
    val audioBitrateKbps: Int = 320,
    val imageDurationSeconds: Int = 5,
    val imageMotionBoost: Boolean = true,
    val superbrightGain: Float = 1.15f
) {
    val bitrateBps: Long
        get() {
            val numeric = bitrateInputRaw.toDoubleOrNull() ?: 100.0
            return when (bitrateUnit) {
                BitrateUnit.MBPS -> (numeric * 1_000_000.0).toLong()
                BitrateUnit.KBPS -> (numeric * 1_000.0).toLong()
            }
        }

    val bitrateMbps: Double
        get() = bitrateBps / 1_000_000.0

    companion object {
        fun fromPreset(preset: ProcessingPreset): TranscodeConfig = TranscodeConfig(
            preset = preset,
            bitrateInputRaw = if (preset.bitrateMbps % 1.0 == 0.0) preset.bitrateMbps.toInt().toString() else preset.bitrateMbps.toString(),
            bitrateUnit = BitrateUnit.MBPS,
            fps = preset.fps,
            hdrMode = preset.hdrMode,
            dolbyVisionCompat = preset.dolbyVisionCompat,
            peakNits = preset.peakNits,
            maxFallNits = preset.maxFallNits,
            codec = preset.codec,
            qualityLevel = preset.qualityLevel,
            audioBitrateKbps = preset.audioBitrateKbps,
            superbrightGain = if (preset == ProcessingPreset.SUPERBRIGHT) 1.30f else 1.05f
        )
    }
}

data class ConfigValidationResult(
    val isValid: Boolean,
    val errors: List<String>,
    val warnings: List<String>,
    val effectiveBitrateBps: Long,
    val effectiveFps: Int,
    val hardwareCeilingNote: String?
)

data class MediaInspectionResult(
    val uri: Uri,
    val kind: MediaInputKind,
    val displayName: String,
    val mimeType: String,
    val fileSizeBytes: Long,
    val width: Int,
    val height: Int,
    val fps: Float?,
    val bitrateBps: Long?,
    val durationMs: Long?,
    val videoCodec: String?,
    val audioCodec: String?,
    val colorStandard: String?,
    val colorTransfer: String?,
    val isHdr: Boolean,
    val hdrFormat: String?,
    val sha256Hex: String,
    val rotationDegrees: Int? = null,
    val audioSampleRateHz: Int? = null,
    val audioChannels: Int? = null,
    val videoProfile: String? = null,
    val bitDepth: Int? = null,
    val chromaSubsampling: String? = null,
    val pixelFormat: String? = null,
    val matrixCoefficients: String? = null,
    val maxCllNits: Int? = null,
    val maxFallNits: Int? = null,
    val masteringDisplay: String? = null,
    val dolbyVisionProfile: String? = null,
    val containerFormat: String? = null,
    val parsedContainer: ParsedContainerInfo? = null
)

data class CodecCapabilityInfo(
    val name: String,
    val mimeType: String,
    val isEncoder: Boolean,
    val isHardwareAccelerated: Boolean,
    val maxWidth: Int?,
    val maxHeight: Int?,
    val maxFps: Int?,
    val maxBitrateBps: Int?,
    val supports10BitHdr: Boolean,
    val supportsDolbyVision: Boolean,
    val accelerationType: CodecAccelerationType = if (isHardwareAccelerated) CodecAccelerationType.HARDWARE else CodecAccelerationType.SOFTWARE,
    val profileNames: List<String> = emptyList(),
    val colorFormatNames: List<String> = emptyList(),
    val selectionRationale: String = ""
)

data class DeviceHardwareProfile(
    val androidVersion: String,
    val sdkInt: Int,
    val socModel: String,
    val cpuCores: Int,
    val cpuAbis: List<String>,
    val gpuRenderer: String,
    val gpuVendor: String,
    val totalRamMb: Long,
    val availableRamMb: Long,
    val thermalStatusLabel: String,
    val thermalStatusCode: Int,
    val displayHdrTypes: List<String>,
    val nnapiAvailable: Boolean,
    val hardwareEncodersCount: Int,
    val softwareEncodersCount: Int,
    val supportsHevcHdr10: Boolean,
    val supportsDolbyVision: Boolean,
    val supportsAv1Encode: Boolean,
    val termuxInstalled: Boolean,
    val shizukuInstalled: Boolean,
    val firefoxInstalled: Boolean,
    val codecs: List<CodecCapabilityInfo>,
    val totalStorageMb: Long = 0L,
    val availableStorageMb: Long = 0L,
    val batteryPercent: Int? = null,
    val batteryCharging: Boolean = false,
    val glesVersion: String = "Unavailable",
    val glesExtensionsCount: Int = 0,
    val hardwareDecodersCount: Int = 0,
    val softwareDecodersCount: Int = 0
)

data class TranscodeReport(
    val outputFilePath: String,
    val outputDisplayName: String,
    val outputSizeBytes: Long,
    val outputWidth: Int,
    val outputHeight: Int,
    val outputFps: Int,
    val requestedBitrateMbps: Double,
    val actualBitrateMbps: Double,
    val encoderUsed: String,
    val hardwareAccelerated: Boolean,
    val hdrPreservedOrApplied: String,
    val durationMs: Long,
    val elapsedMs: Long,
    val sha256Hex: String,
    val notes: List<String>,
    val isRemuxCopy: Boolean = false,
    val selectionReason: String = "",
    val outputContainerInfo: ParsedContainerInfo? = null
)

sealed interface TranscodeJobState {
    data object Idle : TranscodeJobState
    data object Inspecting : TranscodeJobState
    data class Processing(
        val progress: Float,
        val currentFrame: Int,
        val totalEstimatedFrames: Int,
        val currentFps: Float,
        val currentMbps: Double,
        val stageLabel: String,
        val thermalLabel: String,
        val elapsedMs: Long
    ) : TranscodeJobState
    data class Completed(val report: TranscodeReport) : TranscodeJobState
    data class Cancelled(val reason: String) : TranscodeJobState
    data class Error(
        val message: String,
        val suggestion: String? = null,
        val failureDetail: TmxFailureDetail? = null
    ) : TranscodeJobState
}

data class TerminalEntry(
    val id: Long,
    val command: String,
    val output: String,
    val isError: Boolean = false
)

data class DiagnosticTestResult(
    val name: String,
    val passed: Boolean,
    val detail: String,
    val errorCode: TmxErrorCode? = null
)

data class AppSettings(
    val executionMode: ExecutionMode = ExecutionMode.AUTO,
    val complexityMode: UsageComplexityMode = UsageComplexityMode.SIMPLE,
    val preserveOriginalMedia: Boolean = true,
    val autoVerifySha256: Boolean = true,
    val thermalGuardEnabled: Boolean = true,
    val liquidGlassBlurEnabled: Boolean = true,
    val flashlightEffectEnabled: Boolean = true,
    val highRefreshMotionEnabled: Boolean = true,
    val themeVariant: ThemeVariant = ThemeVariant.ELECTRIC_VIOLET
)
