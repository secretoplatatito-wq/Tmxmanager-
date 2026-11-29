package com.example.model

enum class TmxErrorSeverity(val label: String) {
    INFO("INFO"),
    WARNING("WARNING"),
    ERROR("ERROR"),
    CRITICAL("CRITICAL")
}

enum class TmxErrorCode(
    val code: String,
    val title: String,
    val defaultSeverity: TmxErrorSeverity,
    val defaultSuggestion: String
) {
    TMX_001(
        code = "TMX-001",
        title = "Input unavailable",
        defaultSeverity = TmxErrorSeverity.ERROR,
        defaultSuggestion = "Re-select the file using Android Photo Picker or Storage Access Framework."
    ),
    TMX_002(
        code = "TMX-002",
        title = "Unsupported format",
        defaultSeverity = TmxErrorSeverity.ERROR,
        defaultSuggestion = "Verify container/codec support in Codec Laboratory or try MP4/H.264 compatibility mode."
    ),
    TMX_003(
        code = "TMX-003",
        title = "Encoder initialization failure",
        defaultSeverity = TmxErrorSeverity.ERROR,
        defaultSuggestion = "Lower target FPS/resolution or switch Execution Mode to Automatic/Software."
    ),
    TMX_004(
        code = "TMX-004",
        title = "Hardware acceleration unavailable",
        defaultSeverity = TmxErrorSeverity.WARNING,
        defaultSuggestion = "Software codec or 8-bit surface compatibility mode will be used where available."
    ),
    TMX_005(
        code = "TMX-005",
        title = "Output validation failure",
        defaultSeverity = TmxErrorSeverity.ERROR,
        defaultSuggestion = "Check available storage and inspect output stream in Media Laboratory."
    ),
    TMX_006(
        code = "TMX-006",
        title = "Thermal restriction",
        defaultSeverity = TmxErrorSeverity.WARNING,
        defaultSuggestion = "Allow the device to cool down or enable Battery Efficient / Thermal-Aware mode."
    ),
    TMX_007(
        code = "TMX-007",
        title = "Insufficient storage",
        defaultSeverity = TmxErrorSeverity.CRITICAL,
        defaultSuggestion = "Free space in File Manager or clean temporary TMX outputs before retrying."
    ),
    TMX_008(
        code = "TMX-008",
        title = "HDR metadata uncertain",
        defaultSeverity = TmxErrorSeverity.WARNING,
        defaultSuggestion = "Inspect source atoms in HDR Laboratory; do not assume 10-bit HDR preservation on 8-bit surfaces."
    ),
    TMX_009(
        code = "TMX-009",
        title = "Upload authorization failure",
        defaultSeverity = TmxErrorSeverity.ERROR,
        defaultSuggestion = "Provide a valid HTTPS authorized upload URL or use the official TikTok Studio browser handoff."
    ),
    TMX_010(
        code = "TMX-010",
        title = "Network interruption",
        defaultSeverity = TmxErrorSeverity.WARNING,
        defaultSuggestion = "Resume transfer from the last confirmed chunk or verify network connectivity."
    ),
    TMX_011(
        code = "TMX-011",
        title = "File integrity failure",
        defaultSeverity = TmxErrorSeverity.CRITICAL,
        defaultSuggestion = "Source or output SHA-256 mismatch detected; re-acquire original media before proceeding."
    ),
    TMX_012(
        code = "TMX-012",
        title = "Processing cancelled",
        defaultSeverity = TmxErrorSeverity.INFO,
        defaultSuggestion = "Operation stopped safely; original source media remains untouched."
    )
}

data class TmxFailureDetail(
    val errorCode: TmxErrorCode,
    val severity: TmxErrorSeverity = errorCode.defaultSeverity,
    val operation: String,
    val failedStage: String,
    val technicalExplanation: String,
    val suggestedAction: String = errorCode.defaultSuggestion,
    val logExcerpt: String? = null,
    val timestampMs: Long = System.currentTimeMillis()
)

object TmxErrorMapper {
    fun mapThrowable(
        throwable: Throwable,
        operation: String,
        stage: String
    ): TmxFailureDetail {
        val msg = throwable.message ?: throwable.localizedMessage ?: throwable::class.java.simpleName
        val lower = msg.lowercase()
        val code = when {
            lower.contains("cancel") -> TmxErrorCode.TMX_012
            lower.contains("space") || lower.contains("enospc") || lower.contains("storage") -> TmxErrorCode.TMX_007
            lower.contains("sha-256") || lower.contains("integrity") || lower.contains("tamper") -> TmxErrorCode.TMX_011
            lower.contains("thermal") -> TmxErrorCode.TMX_006
            throwable is java.io.FileNotFoundException || lower.contains("missing") || lower.contains("open") || lower.contains("uri") || lower.contains("unavailable") || lower.contains("no such file") -> TmxErrorCode.TMX_001
            lower.contains("unsupported") || lower.contains("no decodable") || lower.contains("mime") -> TmxErrorCode.TMX_002
            lower.contains("mediacodec") || lower.contains("configure") || lower.contains("released state") || lower.contains("encoder") -> TmxErrorCode.TMX_003
            lower.contains("output") || lower.contains("mux") -> TmxErrorCode.TMX_005
            lower.contains("401") || lower.contains("403") || lower.contains("410") || lower.contains("https") -> TmxErrorCode.TMX_009
            lower.contains("socket") || lower.contains("timeout") || lower.contains("network") -> TmxErrorCode.TMX_010
            else -> TmxErrorCode.TMX_003
        }
        return TmxFailureDetail(
            errorCode = code,
            operation = operation,
            failedStage = stage,
            technicalExplanation = msg,
            logExcerpt = throwable.stackTraceToString().lineSequence().take(4).joinToString("\n")
        )
    }
}
