package com.example.engine

import android.os.Build
import com.example.model.DiagnosticTestResult
import com.example.model.ExecutionMode
import com.example.model.ProcessingPreset
import com.example.model.TranscodeConfig

class DiagnosticsRunner(
    private val capabilityDetector: DeviceCapabilityDetector,
    private val transcodeEngine: LocalTranscodeEngine,
    private val extensionPackager: ExtensionPackager
) {

    suspend fun runAllChecks(): List<DiagnosticTestResult> {
        val results = mutableListOf<DiagnosticTestResult>()
        val profile = capabilityDetector.inspectDevice()

        // 1. Android 15/16/17+ API Compatibility
        results += DiagnosticTestResult(
            name = "Android Version & Compatibility Guard",
            passed = profile.sdkInt >= Build.VERSION_CODES.N,
            detail = "Running Android ${profile.androidVersion} (API ${profile.sdkInt}); Thermal API=${profile.sdkInt >= 29}, Display HDR API=${profile.sdkInt >= 24}, SoC API=${profile.sdkInt >= 31}."
        )

        // 2. Hardware & Thermal Telemetry
        results += DiagnosticTestResult(
            name = "Device Capability & Thermal Detector",
            passed = profile.cpuCores > 0 && profile.codecs.isNotEmpty(),
            detail = "${profile.cpuCores} CPU cores, GPU '${profile.gpuRenderer}', ${profile.hardwareEncodersCount} HW encoders, Thermal=${profile.thermalStatusLabel}."
        )

        // 3. Encoder Surface Configure Probe
        val (encOk, encDetail) = transcodeEngine.probeEncoderAvailability()
        results += DiagnosticTestResult(
            name = "MediaCodec Surface Encoder Probe",
            passed = encOk,
            detail = encDetail
        )

        // 4. Manual Numeric Input & Preset Validation (including 10000 nits / 10000 Kbps)
        val proConfig = TranscodeConfig.fromPreset(ProcessingPreset.PROFESSIONAL)
        val validation = capabilityDetector.validateConfig(proConfig, profile, ExecutionMode.AUTO)
        results += DiagnosticTestResult(
            name = "Preset & Manual Parameter Validation",
            passed = validation.isValid,
            detail = "100 Mbps / 120 FPS / 10000 nits validated -> effective ${"%.1f".format(validation.effectiveBitrateBps / 1_000_000.0)} Mbps @ ${validation.effectiveFps} FPS (${validation.warnings.size} hardware advisory notes)."
        )

        // 5. Bundled Firefox Extension (.xpi & .zip) Asset Integrity
        val xpiCheck = runCatching { extensionPackager.getAssetSizeAndHash(ExtensionPackager.XPI_ASSET_NAME) }
        val zipCheck = runCatching { extensionPackager.getAssetSizeAndHash(ExtensionPackager.ZIP_ASSET_NAME) }
        results += DiagnosticTestResult(
            name = "TMX TikTok HQ Bridge Package Integrity",
            passed = xpiCheck.isSuccess && zipCheck.isSuccess && (xpiCheck.getOrNull()?.first ?: 0L) > 1024L,
            detail = if (xpiCheck.isSuccess && zipCheck.isSuccess) {
                val (xpiBytes, xpiHash) = xpiCheck.getOrThrow()
                ".xpi (${xpiBytes / 1024} KB, sha256=${xpiHash.take(12)}...) and .zip ready for SAF export."
            } else {
                "Bundled extension asset check failed."
            }
        )

        return results
    }
}
