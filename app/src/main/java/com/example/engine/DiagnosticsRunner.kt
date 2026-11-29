package com.example.engine

import android.os.Build
import com.example.model.DiagnosticTestResult
import com.example.model.ExecutionMode
import com.example.model.ProcessingPreset
import com.example.model.TmxErrorCode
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
            detail = "Android ${profile.androidVersion} (API ${profile.sdkInt}); Thermal API=${profile.sdkInt >= 29}, Display HDR API=${profile.sdkInt >= 24}, SoC API=${profile.sdkInt >= 31}."
        )

        // 2. Hardware, Storage & Thermal Telemetry
        results += DiagnosticTestResult(
            name = "Hardware, Storage & Thermal Telemetry",
            passed = profile.cpuCores > 0 && profile.codecs.isNotEmpty() && profile.availableStorageMb > 20L,
            detail = "${profile.cpuCores} cores, ${profile.availableStorageMb} MB free, ${profile.hardwareEncodersCount} HW/${profile.softwareEncodersCount} SW encoders, Thermal=${profile.thermalStatusLabel}.",
            errorCode = if (profile.availableStorageMb <= 20L) TmxErrorCode.TMX_007 else null
        )

        // 3. Encoder Surface Configure Probe
        val (encOk, encDetail) = transcodeEngine.probeEncoderAvailability()
        results += DiagnosticTestResult(
            name = "MediaCodec Surface Encoder Probe",
            passed = encOk,
            detail = encDetail,
            errorCode = if (encOk) null else TmxErrorCode.TMX_003
        )

        // 4. NIST SHA-256 Known-Vector Integrity Verification
        val expectedAbcSha = "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad"
        val actualAbc = Sha256IntegrityEngine.hashStream("abc".byteInputStream())
        val shaOk = actualAbc.sha256Hex == expectedAbcSha && actualAbc.verifiedFullBytes
        results += DiagnosticTestResult(
            name = "Streaming SHA-256 Vector Self-Test",
            passed = shaOk,
            detail = if (shaOk) "NIST 'abc' SHA-256 matched exactly in bounded 64 KB streaming buffer." else "Vector mismatch: ${actualAbc.sha256Hex}",
            errorCode = if (shaOk) null else TmxErrorCode.TMX_011
        )

        // 5. Manual Numeric Input & Preset Validation
        val proConfig = TranscodeConfig.fromPreset(ProcessingPreset.PROFESSIONAL)
        val validation = capabilityDetector.validateConfig(proConfig, profile, ExecutionMode.AUTO)
        results += DiagnosticTestResult(
            name = "Preset & Manual Parameter Validation",
            passed = validation.isValid,
            detail = "100 Mbps / 120 FPS / 10000 nits validated -> effective ${"%.1f".format(validation.effectiveBitrateBps / 1_000_000.0)} Mbps @ ${validation.effectiveFps} FPS."
        )

        // 6. Bundled Firefox Extension (.xpi & .zip) Asset Integrity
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
