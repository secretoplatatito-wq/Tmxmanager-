package com.example

import com.example.engine.FfmpegCommandBuilder
import com.example.model.BitrateUnit
import com.example.model.HdrMode
import com.example.model.MediaInputKind
import com.example.model.ProcessingPreset
import com.example.model.TranscodeConfig
import com.example.model.VideoCodecType
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test

class ExampleUnitTest {

    @Test
    fun allFivePresetsProduceValidBitrateAndFps() {
        ProcessingPreset.entries.forEach { preset ->
            val cfg = TranscodeConfig.fromPreset(preset)
            assertTrue("${preset.name} bitrate must be > 0", cfg.bitrateBps > 0L)
            assertTrue("${preset.name} fps must be in 1..240", cfg.fps in 1..240)
            assertTrue("${preset.name} peakNits must be in 50..10000", cfg.peakNits in 50..10000)
        }
    }

    @Test
    fun manualNumeric10000KbpsConvertsAccurately() {
        val cfg = TranscodeConfig(
            preset = null,
            bitrateInputRaw = "10000",
            bitrateUnit = BitrateUnit.KBPS,
            fps = 120,
            hdrMode = HdrMode.HDR10,
            peakNits = 10000,
            codec = VideoCodecType.HEVC
        )
        assertEquals(10_000_000L, cfg.bitrateBps)
        assertEquals(10.0, cfg.bitrateMbps, 0.001)

        val cli = FfmpegCommandBuilder.buildCommand(cfg, MediaInputKind.VIDEO, "raw_4k.mov")
        assertTrue(cli.contains("-b:v 10000k"))
        assertTrue(cli.contains("-r 120"))
        assertTrue(cli.contains("max-cll=10000,400"))
    }
}
