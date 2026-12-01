package com.example

import android.net.Uri
import com.example.engine.BridgeServerMediaSnapshot
import com.example.engine.CompatibilityAndHdrAnalyzer
import com.example.engine.ExtensionFeedbackTelemetry
import com.example.engine.LocalhostBridgeServer
import com.example.model.DeviceHardwareProfile
import com.example.model.MediaInputKind
import com.example.model.MediaInspectionResult
import com.example.model.ProcessingPreset
import com.example.model.ResolutionTarget
import com.example.model.TranscodeConfig
import org.json.JSONObject
import org.junit.Assert.assertArrayEquals
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.rules.TemporaryFolder
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config
import java.net.HttpURLConnection
import java.net.URL
import java.util.concurrent.CopyOnWriteArrayList

@RunWith(RobolectricTestRunner::class)
@Config(sdk = [35])
class LocalhostBridgeAndOrientationTest {

    @get:Rule
    val tempFolder = TemporaryFolder()

    @Test
    fun localhostBridgeServerAuthManifestRangeAndFeedbackWorkOverLoopback() {
        val samplePayload = ByteArray(1024) { (it * 7).toByte() }
        val videoFile = tempFolder.newFile("master_4k.mp4")
        videoFile.writeBytes(samplePayload)

        val snapshot = BridgeServerMediaSnapshot(
            hasMedia = true,
            fileName = "master_4k.mp4",
            mimeType = "video/mp4",
            byteLength = samplePayload.size.toLong(),
            sha256Hex = "a".repeat(64),
            width = 2160,
            height = 3840,
            fps = 60.0,
            hdrSummary = "HDR10",
            file = videoFile,
            uri = null
        )

        val recordedFeedback = CopyOnWriteArrayList<ExtensionFeedbackTelemetry>()
        val server = LocalhostBridgeServer(
            context = null,
            mediaProvider = { snapshot },
            onStateChanged = {},
            onFeedbackReceived = { recordedFeedback.add(it) }
        )

        try {
            val state = server.start(preferredPort = 0)
            assertTrue(state.running)
            assertTrue(state.port > 0)
            val pairingUrl = state.pairingUrl!!
            assertTrue(pairingUrl.startsWith("http://127.0.0.1:${state.port}/?token="))
            val token = pairingUrl.substringAfter("?token=")

            // 1. /tmx/health works without auth and never leaks the session token
            val healthConn = (URL("http://127.0.0.1:${state.port}/tmx/health").openConnection() as HttpURLConnection)
            assertEquals(200, healthConn.responseCode)
            val healthBody = healthConn.inputStream.bufferedReader().readText()
            assertFalse(healthBody.contains(token))
            assertTrue(JSONObject(healthBody).getBoolean("ok"))

            // 2. /tmx/manifest rejects missing token with 401 and accepts Bearer token
            val unauthConn = (URL("http://127.0.0.1:${state.port}/tmx/manifest").openConnection() as HttpURLConnection)
            assertEquals(401, unauthConn.responseCode)

            val manifestConn = (URL("http://127.0.0.1:${state.port}/tmx/manifest").openConnection() as HttpURLConnection).apply {
                setRequestProperty("Authorization", "Bearer $token")
            }
            assertEquals(200, manifestConn.responseCode)
            val manifestJson = JSONObject(manifestConn.inputStream.bufferedReader().readText())
            assertEquals("tmx-handoff-v2", manifestJson.getString("bridgeProtocol"))
            assertEquals("portrait", manifestJson.getString("orientation"))
            assertTrue(manifestJson.getBoolean("isAtLeast1080p"))
            assertEquals(1024L, manifestJson.getLong("byteLength"))

            // 3. /tmx/video serves full bytes and accurate 206 Partial Content Range slices
            val rangeConn = (URL("http://127.0.0.1:${state.port}/tmx/video").openConnection() as HttpURLConnection).apply {
                setRequestProperty("Authorization", "Bearer $token")
                setRequestProperty("Range", "bytes=10-29")
            }
            assertEquals(206, rangeConn.responseCode)
            assertEquals("bytes 10-29/1024", rangeConn.getHeaderField("Content-Range"))
            val slice = rangeConn.inputStream.readBytes()
            assertArrayEquals(samplePayload.copyOfRange(10, 30), slice)

            // 4. Invalid Range returns 416
            val badRangeConn = (URL("http://127.0.0.1:${state.port}/tmx/video").openConnection() as HttpURLConnection).apply {
                setRequestProperty("Authorization", "Bearer $token")
                setRequestProperty("Range", "bytes=5000-6000")
            }
            assertEquals(416, badRangeConn.responseCode)

            // 5. POST /tmx/feedback records inspector telemetry
            val fbConn = (URL("http://127.0.0.1:${state.port}/tmx/feedback").openConnection() as HttpURLConnection).apply {
                requestMethod = "POST"
                doOutput = true
                setRequestProperty("Authorization", "Bearer $token")
                setRequestProperty("Content-Type", "application/json")
                outputStream.use {
                    it.write(
                        """{"route":"/tiktokstudio/content","eventType":"BELOW_1080P_FLAGGED","width":720,"height":1280,"statusLabel":"BELOW_1080P","message":"Flagged 720p stream"}"""
                            .toByteArray(Charsets.UTF_8)
                    )
                }
            }
            assertEquals(200, fbConn.responseCode)
            assertEquals(1, recordedFeedback.size)
            assertEquals("BELOW_1080P_FLAGGED", recordedFeedback[0].eventType)
            assertEquals(720, recordedFeedback[0].width)
            assertEquals(1280, recordedFeedback[0].height)
        } finally {
            server.stop()
        }
    }

    @Test
    fun orientationAnalyzerMatchesPortraitLandscapeAndRotationWithoutStretching() {
        val portraitSource = MediaInspectionResult(
            uri = Uri.parse("content://media/external/video/1"),
            kind = MediaInputKind.VIDEO,
            displayName = "portrait_720p.mp4",
            mimeType = "video/mp4",
            fileSizeBytes = 10_000_000L,
            width = 720,
            height = 1280,
            fps = 60f,
            bitrateBps = 8_000_000L,
            durationMs = 10_000L,
            videoCodec = "video/avc",
            audioCodec = "audio/mp4a-latm",
            colorStandard = "BT.709",
            colorTransfer = "SDR",
            isHdr = false,
            hdrFormat = null,
            sha256Hex = "a".repeat(64),
            rotationDegrees = 0
        )

        val cfg4k = TranscodeConfig.fromPreset(ProcessingPreset.BEST).copy(
            resolutionTarget = ResolutionTarget.UHD_4K
        )
        val (pW, pH) = CompatibilityAndHdrAnalyzer.resolveOrientedDimensions(portraitSource, cfg4k)
        assertEquals(2160, pW)
        assertEquals(3840, pH)

        // Coded landscape 1920x1080 with rotationDegrees=90 should resolve as vertical 2160x3840
        val rotatedPortrait = portraitSource.copy(width = 1920, height = 1080, rotationDegrees = 90)
        val (rW, rH) = CompatibilityAndHdrAnalyzer.resolveOrientedDimensions(rotatedPortrait, cfg4k)
        assertEquals(2160, rW)
        assertEquals(3840, rH)

        // True landscape 1920x1080 with rotationDegrees=0 should stay horizontal 3840x2160
        val landscapeSource = portraitSource.copy(width = 1920, height = 1080, rotationDegrees = 0)
        val (lW, lH) = CompatibilityAndHdrAnalyzer.resolveOrientedDimensions(landscapeSource, cfg4k)
        assertEquals(3840, lW)
        assertEquals(2160, lH)

        val hw = DeviceHardwareProfile(
            androidVersion = "16", sdkInt = 36, socModel = "Test", cpuCores = 8,
            cpuAbis = listOf("arm64-v8a"), gpuRenderer = "GPU", gpuVendor = "V",
            totalRamMb = 8192, availableRamMb = 4096, thermalStatusLabel = "NONE",
            thermalStatusCode = 0, displayHdrTypes = emptyList(), nnapiAvailable = false,
            hardwareEncodersCount = 1, softwareEncodersCount = 1, supportsHevcHdr10 = false,
            supportsDolbyVision = false, supportsAv1Encode = false, termuxInstalled = false,
            shizukuInstalled = false, firefoxInstalled = false, codecs = emptyList()
        )
        val summary = CompatibilityAndHdrAnalyzer.buildPlannedChangeSummary(landscapeSource, cfg4k, hw)
        assertNotNull(summary.plannedSummary)
        assertTrue(summary.plannedSummary.contains("3840x2160"))
    }
}
