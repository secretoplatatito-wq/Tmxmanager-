package com.example

import android.content.Context
import android.net.Uri
import androidx.compose.ui.test.assertIsDisplayed
import androidx.compose.ui.test.junit4.createAndroidComposeRule
import androidx.compose.ui.test.onNodeWithTag
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.performClick
import androidx.compose.ui.test.performScrollToIndex
import androidx.test.core.app.ApplicationProvider
import com.example.engine.CompatibilityAndHdrAnalyzer
import com.example.engine.DeviceCapabilityDetector
import com.example.engine.ExtensionPackager
import com.example.engine.FfmpegCommandBuilder
import com.example.engine.IsobmffAtomParser
import com.example.engine.Sha256IntegrityEngine
import com.example.engine.TmxTerminalEngine
import com.example.engine.UploadManagerEngine
import com.example.model.BitrateUnit
import com.example.model.CodecCapabilityInfo
import com.example.model.DeviceHardwareProfile
import com.example.model.ExecutionMode
import com.example.model.HdrMetadataStatus
import com.example.model.HdrMode
import com.example.model.MediaInputKind
import com.example.model.MediaInspectionResult
import com.example.model.ProcessingOperationType
import com.example.model.ProcessingPreset
import com.example.model.TmxErrorCode
import com.example.model.TmxErrorMapper
import com.example.model.TranscodeConfig
import com.example.model.VideoCodecType
import kotlinx.coroutines.runBlocking
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config
import java.io.ByteArrayInputStream
import java.io.FileNotFoundException
import java.nio.ByteBuffer
import java.nio.ByteOrder

@RunWith(RobolectricTestRunner::class)
@Config(sdk = [35], qualifiers = "w412dp-h915dp-xxhdpi")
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
        val fakeProfile = sampleHardwareProfile()

        val custom10000 = TranscodeConfig.fromPreset(ProcessingPreset.PROFESSIONAL).copy(
            bitrateInputRaw = "10000",
            bitrateUnit = BitrateUnit.KBPS,
            peakNits = 10000
        )
        val okRes = detector.validateConfig(custom10000, fakeProfile, ExecutionMode.AUTO)
        assertTrue(okRes.isValid)
        assertEquals(10_000_000L, okRes.effectiveBitrateBps)

        val thermalRes = detector.validateConfig(
            TranscodeConfig.fromPreset(ProcessingPreset.BEST),
            fakeProfile,
            ExecutionMode.THERMAL_AWARE
        )
        assertTrue(thermalRes.isValid)
        assertTrue(thermalRes.effectiveBitrateBps < 100_000_000L)
        assertTrue(thermalRes.effectiveFps <= 60)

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
        val (helpOut, helpErr) = shell.execute("tmx help", hw, null, cfg)
        assertFalse(helpErr)
        assertTrue(helpOut.contains("tmx system inspect"))

        val (hwOut, hwErr) = shell.execute("tmx hardware inspect", hw, null, cfg)
        assertFalse(hwErr)
        assertTrue(hwOut.contains("UNAVAILABLE"))

        val (termuxOut, _) = shell.execute("termux status", hw, null, cfg)
        assertTrue(termuxOut.contains("GPLv3"))
    }

    @Test
    fun sha256EngineMatchesNistVectorAndProducesChunkHashes() = runBlocking {
        val abcBytes = "abc".toByteArray(Charsets.UTF_8)
        val abcRes = Sha256IntegrityEngine.hashStream(ByteArrayInputStream(abcBytes), abcBytes.size.toLong())
        assertEquals("ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad", abcRes.sha256Hex)
        assertTrue(abcRes.verifiedFullBytes)
        assertFalse(abcRes.isSampledFingerprint)

        val chunkInput = ByteArray(100_000) { (it * 13).toByte() }
        val chunkedRes = Sha256IntegrityEngine.hashStream(
            input = ByteArrayInputStream(chunkInput),
            expectedTotalBytes = chunkInput.size.toLong(),
            chunkSizeBytes = 32_768
        )
        assertEquals(4, chunkedRes.chunkHashes.size)
        assertEquals(Sha256IntegrityEngine.hashByteArray(chunkInput), chunkedRes.sha256Hex)
    }

    @Test
    fun isobmffAtomParserExtractsHevcMain10DolbyVisionAndMaxCll() {
        val bytes = buildSyntheticHdrMp4()
        val parsed = IsobmffAtomParser.parse(bytes)

        assertTrue(parsed.containerFormat.contains("MP4"))
        assertEquals("isom", parsed.majorBrand)
        assertEquals(1080, parsed.width)
        assertEquals(1920, parsed.height)
        assertEquals("H.265 / HEVC", parsed.videoCodec)
        assertTrue(parsed.videoProfile?.contains("Main 10") == true)
        assertEquals(10, parsed.bitDepth)
        assertEquals(4000, parsed.maxCllNits)
        assertTrue(parsed.dolbyVisionProfile?.contains("Profile 8") == true)
        assertTrue(parsed.hdrFormat?.contains("HDR10") == true)
        assertTrue(parsed.atoms.any { it.type == "hvcC" })
    }

    @Test
    fun errorMapperCompatibilityAnalyzerAndChunkPlannerBehaveHonestly() {
        val context = ApplicationProvider.getApplicationContext<Context>()
        val ioMissing = TmxErrorMapper.mapThrowable(FileNotFoundException("missing.mp4"), "Inspect", "Open")
        assertEquals(TmxErrorCode.TMX_001, ioMissing.errorCode)

        val sourceMedia = MediaInspectionResult(
            uri = Uri.parse("content://media/external/video/1"),
            kind = MediaInputKind.VIDEO,
            displayName = "sample_hevc.mp4",
            mimeType = "video/mp4",
            fileSizeBytes = 50_000_000L,
            width = 1080,
            height = 1920,
            fps = 60f,
            bitrateBps = 25_000_000L,
            durationMs = 15_000L,
            videoCodec = "video/hevc",
            audioCodec = "audio/mp4a-latm",
            colorStandard = "BT.2020",
            colorTransfer = "ST2084 PQ",
            isHdr = true,
            hdrFormat = "HDR10",
            sha256Hex = "a".repeat(64),
            bitDepth = 10,
            maxCllNits = 4000,
            dolbyVisionProfile = "Profile 8"
        )

        val remuxCfg = TranscodeConfig.fromPreset(ProcessingPreset.BATTERY_EFFICIENT).copy(
            codec = VideoCodecType.HEVC,
            hdrMode = HdrMode.SDR
        )
        val plan = CompatibilityAndHdrAnalyzer.buildPlannedChangeSummary(
            source = sourceMedia,
            config = remuxCfg,
            hardware = sampleHardwareProfile(),
            preferStreamCopyIfCompatible = true
        )
        assertEquals(ProcessingOperationType.REMUX_COPY, plan.operationType)
        assertTrue(plan.isLosslessVideo)
        assertTrue(plan.hdrRiskWarning?.contains("SDR") == true)

        val hdrCompare = CompatibilityAndHdrAnalyzer.compareHdr(sourceMedia, remuxCfg, null)
        assertEquals(HdrMetadataStatus.MODIFIED, hdrCompare.metadataStatus)

        val uploader = UploadManagerEngine(context)
        val chunks = uploader.planChunks(70L * 1024 * 1024, 32L * 1024 * 1024)
        assertEquals(3, chunks.size)
        assertEquals("bytes 0-33554431/73400320", chunks[0].contentRange(70L * 1024 * 1024))
        assertEquals("bytes 67108864-73400319/73400320", chunks[2].contentRange(70L * 1024 * 1024))
    }

    @Test
    fun navigateAcrossPrimaryAndWorkstationDestinations() {
        composeTestRule.waitForIdle()
        composeTestRule.onNodeWithText("TMXMANAGER BETA").assertIsDisplayed()

        // Navigate into Queue workstation route and back
        composeTestRule.onNodeWithTag("quick_nav_queue").performClick()
        composeTestRule.waitForIdle()
        composeTestRule.onNodeWithTag("queue_list").assertIsDisplayed()
        composeTestRule.onNodeWithTag("secondary_back_button").performClick()
        composeTestRule.waitForIdle()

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

    private fun sampleHardwareProfile() = DeviceHardwareProfile(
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

    private fun box(type: String, payload: ByteArray): ByteArray {
        val out = ByteArray(8 + payload.size)
        ByteBuffer.wrap(out).order(ByteOrder.BIG_ENDIAN).putInt(out.size)
        System.arraycopy(type.toByteArray(Charsets.US_ASCII), 0, out, 4, 4)
        System.arraycopy(payload, 0, out, 8, payload.size)
        return out
    }

    private fun concat(vararg parts: ByteArray): ByteArray {
        val out = ByteArray(parts.sumOf { it.size })
        var pos = 0
        for (p in parts) {
            System.arraycopy(p, 0, out, pos, p.size)
            pos += p.size
        }
        return out
    }

    private fun buildSyntheticHdrMp4(): ByteArray {
        val ftyp = box("ftyp", "isom\u0000\u0000\u0002\u0000isommp41".toByteArray(Charsets.US_ASCII))
        val tkhdPayload = ByteArray(84).also {
            val bb = ByteBuffer.wrap(it).order(ByteOrder.BIG_ENDIAN)
            bb.putInt(76, 1080 shl 16)
            bb.putInt(80, 1920 shl 16)
        }
        val tkhd = box("tkhd", tkhdPayload)

        val mdhd = box("mdhd", ByteArray(24).also {
            ByteBuffer.wrap(it).order(ByteOrder.BIG_ENDIAN).putInt(12, 120000)
        })
        val hdlr = box("hdlr", ByteArray(24).also {
            System.arraycopy("vide".toByteArray(), 0, it, 8, 4)
        })

        val colr = box("colr", ByteArray(11).also {
            System.arraycopy("nclx".toByteArray(), 0, it, 0, 4)
            val bb = ByteBuffer.wrap(it).order(ByteOrder.BIG_ENDIAN)
            bb.putShort(4, 9)
            bb.putShort(6, 16)
            bb.putShort(8, 9)
        })
        val clli = box("clli", ByteArray(4).also {
            val bb = ByteBuffer.wrap(it).order(ByteOrder.BIG_ENDIAN)
            bb.putShort(0, 4000)
            bb.putShort(2, 1000)
        })
        val hvcc = box("hvcC", ByteArray(23).also {
            it[0] = 1
            it[1] = (0x20 or 2).toByte()
            it[12] = 153.toByte()
            it[16] = 1
            it[17] = 2
        })
        val dvcc = box("dvcC", ByteArray(24).also {
            it[0] = 1
            it[1] = 0
            it[2] = (8 shl 1).toByte()
            it[3] = (6 shl 3).toByte()
        })

        val hvc1Header = ByteArray(78).also {
            val bb = ByteBuffer.wrap(it).order(ByteOrder.BIG_ENDIAN)
            bb.putShort(24, 1080)
            bb.putShort(26, 1920)
        }
        val hvc1 = box("hvc1", concat(hvc1Header, hvcc, dvcc, colr, clli))
        val stsd = box("stsd", concat(ByteArray(8).also {
            ByteBuffer.wrap(it).order(ByteOrder.BIG_ENDIAN).putInt(4, 1)
        }, hvc1))
        val stbl = box("stbl", stsd)
        val minf = box("minf", stbl)
        val mdia = box("mdia", concat(mdhd, hdlr, minf))
        val trak = box("trak", concat(tkhd, mdia))
        val moov = box("moov", trak)
        return concat(ftyp, moov)
    }
}
