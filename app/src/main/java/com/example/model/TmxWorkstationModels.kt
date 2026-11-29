package com.example.model

import android.net.Uri
import java.util.UUID

enum class UsageComplexityMode(val label: String, val subtitle: String) {
    SIMPLE("Simple Mode", "Guided presets, plain-language compatibility & one-tap processing"),
    ADVANCED("Advanced Mode", "Full codec profiles, pixel formats, HDR metadata, FFmpeg CLI & logs")
}

enum class CodecAccelerationType(val label: String) {
    HARDWARE("Hardware"),
    SOFTWARE("Software"),
    UNKNOWN("Unknown")
}

enum class ProcessingOperationType(val label: String) {
    TRANSCODE("Video Transcode"),
    REMUX_COPY("Lossless Remux / Copy"),
    IMAGE_TO_VIDEO("Image-to-Video"),
    IMAGE_CONVERT("Image Conversion"),
    INTEGRITY_VERIFY("Integrity Verification")
}

enum class JobQueueStatus(val label: String) {
    PENDING("PENDING"),
    INSPECTING("INSPECTING"),
    INITIALIZING("INITIALIZING"),
    RUNNING("RUNNING"),
    PAUSED("PAUSED"),
    VERIFYING("VERIFYING"),
    COMPLETED("COMPLETED"),
    FAILED("FAILED"),
    CANCELLED("CANCELLED")
}

enum class HdrMetadataStatus(val label: String) {
    DETECTED("Metadata Detected"),
    MISSING("Metadata Missing"),
    PRESERVED("Metadata Preserved"),
    MODIFIED("Metadata Modified"),
    NOT_VERIFIABLE("Not Verifiable")
}

enum class UploadPlatformProfile(
    val title: String,
    val verifiedNote: String,
    val maxBytes: Long?,
    val recommendedCodecs: List<String>,
    val preferredAspect: String,
    val isVerifiedSpec: Boolean
) {
    TIKTOK(
        title = "TikTok",
        verifiedNote = "Standard MP4/MOV/WebM with H.264/HEVC. Server-side re-encoding occurs after upload regardless of source.",
        maxBytes = 4L * 1024 * 1024 * 1024,
        recommendedCodecs = listOf("H.264 / AVC", "H.265 / HEVC"),
        preferredAspect = "9:16 Vertical (e.g., 1080x1920)",
        isVerifiedSpec = true
    ),
    INSTAGRAM_REELS(
        title = "Instagram Reels",
        verifiedNote = "Profile marked UNVERIFIED (public mobile upload caps vary by region/account); uses standard MP4 H.264/AAC baseline.",
        maxBytes = null,
        recommendedCodecs = listOf("H.264 / AVC"),
        preferredAspect = "9:16 Vertical (1080x1920)",
        isVerifiedSpec = false
    ),
    YOUTUBE_SHORTS(
        title = "YouTube Shorts",
        verifiedNote = "Supports MP4/MOV up to 60 FPS with HDR10/HLG metadata in supported accounts; exact creator tier limits vary.",
        maxBytes = null,
        recommendedCodecs = listOf("H.264 / AVC", "H.265 / HEVC", "AV1"),
        preferredAspect = "9:16 Vertical or 1:1",
        isVerifiedSpec = false
    ),
    GENERAL_MP4(
        title = "General MP4",
        verifiedNote = "Universal ISOBMFF MP4 (H.264/HEVC + AAC) for broad Android, Web, and desktop playback.",
        maxBytes = null,
        recommendedCodecs = listOf("H.264 / AVC", "H.265 / HEVC"),
        preferredAspect = "Preserve Source",
        isVerifiedSpec = true
    ),
    CUSTOM(
        title = "Custom Media",
        verifiedNote = "User-defined container, bitrate, FPS, and color-space rules.",
        maxBytes = null,
        recommendedCodecs = listOf("H.264 / AVC", "H.265 / HEVC", "AV1"),
        preferredAspect = "Custom",
        isVerifiedSpec = true
    )
}

data class ContainerAtomSummary(
    val type: String,
    val offset: Long,
    val size: Long,
    val depth: Int
)

data class ParsedContainerInfo(
    val containerFormat: String = "UNKNOWN",
    val majorBrand: String? = null,
    val videoCodec: String? = null,
    val videoProfile: String? = null,
    val bitDepth: Int? = null,
    val chromaSubsampling: String? = null,
    val pixelFormat: String? = null,
    val width: Int? = null,
    val height: Int? = null,
    val fps: Double? = null,
    val avgGopFrames: Double? = null,
    val keyframeCount: Int? = null,
    val totalVideoFrames: Int? = null,
    val videoBitrateBps: Long? = null,
    val audioCodec: String? = null,
    val audioSampleRateHz: Int? = null,
    val audioChannels: Int? = null,
    val audioBitrateBps: Long? = null,
    val colorPrimaries: String? = null,
    val colorTransfer: String? = null,
    val matrixCoefficients: String? = null,
    val hdrFormat: String? = null,
    val dolbyVisionProfile: String? = null,
    val maxCllNits: Int? = null,
    val maxFallNits: Int? = null,
    val masteringDisplaySummary: String? = null,
    val durationSeconds: Double? = null,
    val atoms: List<ContainerAtomSummary> = emptyList()
)

data class IntegrityVerificationResult(
    val sha256Hex: String,
    val byteLength: Long,
    val verifiedFullBytes: Boolean,
    val isSampledFingerprint: Boolean,
    val elapsedMs: Long,
    val chunkSizeBytes: Int? = null,
    val chunkHashes: List<String> = emptyList()
)

data class PlannedChangeSummary(
    val operationType: ProcessingOperationType,
    val sourceSummary: String,
    val plannedSummary: String,
    val changes: List<String>,
    val isLosslessVideo: Boolean,
    val hdrRiskWarning: String? = null
)

data class HdrComparisonResult(
    val sourceColorSpace: String,
    val outputColorSpace: String,
    val sourceTransfer: String,
    val outputTransfer: String,
    val sourceBitDepth: String,
    val outputBitDepth: String,
    val metadataStatus: HdrMetadataStatus,
    val notes: List<String>
)

data class CompatibilityCheckItem(
    val category: String,
    val label: String,
    val value: String,
    val status: String // OK, WARN, UNKNOWN
)

data class TmxHqCompatibilityReport(
    val profile: UploadPlatformProfile,
    val fileName: String,
    val retainOriginalRecommended: Boolean,
    val recommendationHeadline: String,
    val formattedTextReport: String,
    val items: List<CompatibilityCheckItem>
)

data class ProcessingJobRecord(
    val id: String = UUID.randomUUID().toString().take(8).uppercase(),
    val sourceName: String,
    val sourceUri: Uri,
    val destinationLabel: String,
    val operationType: ProcessingOperationType,
    val configSnapshot: TranscodeConfig,
    val status: JobQueueStatus = JobQueueStatus.PENDING,
    val progress: Float = 0f,
    val startedAtMs: Long? = null,
    val completedAtMs: Long? = null,
    val report: TranscodeReport? = null,
    val failure: TmxFailureDetail? = null,
    val logs: List<String> = emptyList()
)

enum class ImageExportFormat(val label: String, val extension: String, val mimeType: String, val supportsLossless: Boolean) {
    PNG("PNG (Lossless)", "png", "image/png", true),
    WEBP_LOSSLESS("WebP (Lossless)", "webp", "image/webp", true),
    WEBP_LOSSY("WebP (Lossy)", "webp", "image/webp", false),
    JPEG("JPEG", "jpg", "image/jpeg", false)
}

data class ImageInspectionDetail(
    val uri: Uri,
    val displayName: String,
    val mimeType: String,
    val width: Int,
    val height: Int,
    val fileSizeBytes: Long,
    val colorSpace: String,
    val exifSummary: Map<String, String>,
    val sha256Hex: String
)

data class ImageConversionResult(
    val outputFilePath: String,
    val outputName: String,
    val format: ImageExportFormat,
    val outputWidth: Int,
    val outputHeight: Int,
    val sourceSizeBytes: Long,
    val outputSizeBytes: Long,
    val sha256Hex: String,
    val elapsedMs: Long
)

enum class UploadTransferState {
    IDLE,
    SESSION_READY,
    TRANSFERRING,
    PAUSED,
    COMPLETED,
    FAILED,
    CANCELLED
}

data class UploadSessionStatus(
    val state: UploadTransferState = UploadTransferState.IDLE,
    val endpointUrl: String = "",
    val fileName: String? = null,
    val totalBytes: Long = 0L,
    val bytesTransferred: Long = 0L,
    val currentChunk: Int = 0,
    val totalChunks: Int = 0,
    val bytesPerSecond: Long = 0L,
    val attemptCount: Int = 0,
    val lastHttpStatus: Int? = null,
    val verifiedCompletion: Boolean = false,
    val detailMessage: String = "No active upload session.",
    val failure: TmxFailureDetail? = null
)

data class WorkspaceFileEntry(
    val name: String,
    val absolutePath: String,
    val sizeBytes: Long,
    val lastModifiedMs: Long,
    val isTemporary: Boolean
)
