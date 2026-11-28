package com.example

import android.content.Context
import androidx.compose.ui.test.assertIsDisplayed
import androidx.compose.ui.test.junit4.createAndroidComposeRule
import androidx.compose.ui.test.onNodeWithTag
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.performClick
import androidx.compose.ui.test.performScrollToIndex
import androidx.test.core.app.ApplicationProvider
import com.example.engine.DeviceCapabilityDetector
import com.example.engine.ExtensionPackager
import com.example.engine.FfmpegCommandBuilder
import com.example.engine.TmxTerminalEngine
import com.example.model.BitrateUnit
import com.example.model.CodecCapabilityInfo
import com.example.model.DeviceHardwareProfile
import com.example.model.ExecutionMode
import com.example.model.MediaInputKind
import com.example.model.ProcessingPreset
import com.example.model.TranscodeConfig
import kotlinx.coroutines.runBlocking
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config

@RunWith(RobolectricTestRunner::class)
@Config(sdk = [35])
class ExampleRobolectricTest {

    @get:Rule
    val composeTestRule = createAndroidComposeRule<MainActivity>()

    @Test
    fun appNameAndExtensionAssetsExist() = runBlocking {
        val context = ApplicationProvider.getApplicationContext<Context>()
        assertEquals("TMXManager Beta", context.getString(R.string.app_name))

        val packager = ExtensionPackager(context)
        val (xpiBytes, xpiHash) = packager.getAssetSizeAndHash(ExtensionPackager.XPI_ASSET_NAME)
        val (zipBytes, zipHash) = packager.getAssetSizeAndHash(ExtensionPackager.ZIP_ASSET_NAME)
        assertTrue(xpiBytes > 10_000L)
        assertTrue(zipBytes > 10_000L)
        assertEquals(64, xpiHash.length)
        assertEquals(64, zipHash.length)
    }

    @Test
    fun validatePresetsManual10000InputAndThermalThrottling() {
        val context = ApplicationProvider.getApplicationContext<Context>()
        val detector = DeviceCapabilityDetector(context)
        val fakeProfile = DeviceHardwareProfile(
            androidVersion = "16",
            sdkInt = 36,
            socModel = "Tensor-Test",
            cpuCores = 8,
            cpuAbis = listOf("arm64-v8a"),
            gpuRenderer = "TestGPU",
            gpuVendor = "TestVendor",
            totalRamMb = 12288,
            availableRamMb = 6144,
            thermalStatusLabel = "MODERATE",
            thermalStatusCode = 2,
            displayHdrTypes = listOf("HDR10", "Dolby Vision"),
            nnapiAvailable = true,
            hardwareEncodersCount = 2,
            softwareEncodersCount = 2,
            supportsHevcHdr10 = true,
            supportsDolbyVision = false,
            supportsAv1Encode = true,
            termuxInstalled = false,
            shizukuInstalled = false,
            firefoxInstalled = true,
            codecs = listOf(
                CodecCapabilityInfo(
                    name = "c2.test.hevc.encoder",
                    mimeType = "video/hevc",
                    isEncoder = true,
                    isHardwareAccelerated = true,
                    maxWidth = 3840,
                    maxHeight = 2160,
                    maxFps = 120,
                    maxBitrateBps = 120_000_000,
                    supports10BitHdr = true,
                    supportsDolbyVision = false
                )
            )
        )

        // Test 10000 Kbps manual input & 10000 nits
        val custom10000 = TranscodeConfig.fromPreset(ProcessingPreset.PROFESSIONAL).copy(
            bitrateInputRaw = "10000",
            bitrateUnit = BitrateUnit.KBPS,
            peakNits = 10000
        )
        val okRes = detector.validateConfig(custom10000, fakeProfile, ExecutionMode.AUTO)
        assertTrue(okRes.isValid)
        assertEquals(10_000_000L, okRes.effectiveBitrateBps)

        // Test thermal-aware mode throttles bitrate under MODERATE heat (code = 2)
        val thermalRes = detector.validateConfig(
            TranscodeConfig.fromPreset(ProcessingPreset.BEST),
            fakeProfile,
            ExecutionMode.THERMAL_AWARE
        )
        assertTrue(thermalRes.isValid)
        assertTrue(thermalRes.effectiveBitrateBps < 100_000_000L)
        assertTrue(thermalRes.effectiveFps <= 60)

        // Test invalid negative bitrate rejection
        val badConfig = custom10000.copy(bitrateInputRaw = "-50")
        val badRes = detector.validateConfig(badConfig, fakeProfile, ExecutionMode.AUTO)
        assertFalse(badRes.isValid)
    }

    @Test
    fun ffmpegCommandAndTerminalEngineWorkOffline() {
        val context = ApplicationProvider.getApplicationContext<Context>()
        val detector = DeviceCapabilityDetector(context)
        val hw = detector.inspectDevice()
        val cfg = TranscodeConfig.fromPreset(ProcessingPreset.SUPERBRIGHT)

        val cli = FfmpegCommandBuilder.buildCommand(cfg, MediaInputKind.IMAGE, "frame.png")
        assertTrue(cli.contains("hevc_mediacodec"))
        assertTrue(cli.contains("smpte2084"))
        assertTrue(cli.contains("max-cll=4000,1200"))

        val shell = TmxTerminalEngine(context, detector)
        val (helpOut, helpErr) = shell.execute("help", hw, null, cfg)
        assertFalse(helpErr)
        assertTrue(helpOut.contains("tmx-codecs"))

        val (termuxOut, _) = shell.execute("termux status", hw, null, cfg)
        assertTrue(termuxOut.contains("GPLv3"))
    }

    @Test
    fun navigateAcrossAllFiveDestinations() {
        composeTestRule.waitForIdle()
        composeTestRule.onNodeWithText("TMXMANAGER BETA").assertIsDisplayed()

        composeTestRule.onNodeWithTag("nav_custom").performClick()
        composeTestRule.waitForIdle()
        composeTestRule.onNodeWithTag("bitrate_input").assertIsDisplayed()

        composeTestRule.onNodeWithTag("nav_services").performClick()
        composeTestRule.waitForIdle()
        composeTestRule.onNodeWithText("Device Hardware & Thermal Engine").assertIsDisplayed()
        composeTestRule.onNodeWithTag("services_list").performScrollToIndex(2)
        composeTestRule.waitForIdle()
        composeTestRule.onNodeWithTag("export_xpi_button").assertIsDisplayed()

        composeTestRule.onNodeWithTag("nav_settings").performClick()
        composeTestRule.waitForIdle()
        composeTestRule.onNodeWithText("Processing Execution Mode").assertIsDisplayed()

        composeTestRule.onNodeWithTag("nav_about").performClick()
        composeTestRule.waitForIdle()
        composeTestRule.onNodeWithTag("run_diagnostics_button").assertIsDisplayed()
    }
}
