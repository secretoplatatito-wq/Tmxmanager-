package com.example.ui.screens

import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ExperimentalLayoutApi
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Slider
import androidx.compose.material3.Switch
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.unit.dp
import com.example.model.AudioCodecType
import com.example.model.BitrateUnit
import com.example.model.ConfigValidationResult
import com.example.model.ContainerFormat
import com.example.model.HdrMode
import com.example.model.ResolutionTarget
import com.example.model.TranscodeConfig
import com.example.model.VideoCodecType
import com.example.ui.components.LiquidGlassCard
import com.example.ui.components.SpringGlassPill
import com.example.ui.theme.AmberWarn
import com.example.ui.theme.EmeraldOk
import com.example.ui.theme.LocalTmxAccent
import com.example.ui.theme.RoseError
import com.example.ui.theme.SpecularWhite

@OptIn(ExperimentalLayoutApi::class)
@Composable
fun CustomScreen(
    config: TranscodeConfig,
    validation: ConfigValidationResult,
    ffmpegPreview: String,
    localAdvisorSummary: String,
    onBitrateChange: (String) -> Unit,
    onBitrateUnitChange: (BitrateUnit) -> Unit,
    onFpsChange: (Int) -> Unit,
    onResolutionChange: (ResolutionTarget) -> Unit,
    onCustomDimensionsChange: (Int, Int) -> Unit,
    onCodecChange: (VideoCodecType) -> Unit,
    onContainerChange: (ContainerFormat) -> Unit,
    onHdrModeChange: (HdrMode) -> Unit,
    onDolbyVisionToggle: (Boolean) -> Unit,
    onPeakNitsChange: (Int) -> Unit,
    onMaxFallNitsChange: (Int) -> Unit,
    onAudioCodecChange: (AudioCodecType) -> Unit,
    onAudioBitrateChange: (Int) -> Unit,
    onImageDurationChange: (Int) -> Unit,
    onImageMotionToggle: (Boolean) -> Unit,
    onSuperbrightGainChange: (Float) -> Unit,
    modifier: Modifier = Modifier
) {
    val accent = LocalTmxAccent.current
    var fpsText by remember(config.fps) { mutableStateOf(config.fps.toString()) }
    var peakNitsText by remember(config.peakNits) { mutableStateOf(config.peakNits.toString()) }
    var maxFallText by remember(config.maxFallNits) { mutableStateOf(config.maxFallNits.toString()) }

    Box(modifier = modifier.fillMaxSize(), contentAlignment = Alignment.TopCenter) {
        LazyColumn(
            modifier = Modifier
                .fillMaxSize()
                .widthIn(max = 700.dp),
            contentPadding = PaddingValues(horizontal = 16.dp, vertical = 14.dp),
            verticalArrangement = Arrangement.spacedBy(14.dp)
        ) {
            // Bitrate & Frame Rate
            item {
                LiquidGlassCard {
                    Column(
                        modifier = Modifier.padding(16.dp),
                        verticalArrangement = Arrangement.spacedBy(12.dp)
                    ) {
                        Text("Video Bitrate & Frame Rate", style = MaterialTheme.typography.titleMedium, color = SpecularWhite)
                        Row(
                            modifier = Modifier.fillMaxWidth(),
                            horizontalArrangement = Arrangement.spacedBy(8.dp),
                            verticalAlignment = Alignment.CenterVertically
                        ) {
                            OutlinedTextField(
                                value = config.bitrateInputRaw,
                                onValueChange = onBitrateChange,
                                label = {
                                    Text("Bitrate (${config.bitrateUnit.min.toInt()}..${config.bitrateUnit.max.toInt()} ${config.bitrateUnit.label})")
                                },
                                keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Decimal),
                                singleLine = true,
                                modifier = Modifier
                                    .weight(1f)
                                    .testTag("bitrate_input")
                            )
                            Column(verticalArrangement = Arrangement.spacedBy(6.dp)) {
                                BitrateUnit.entries.forEach { unit ->
                                    SpringGlassPill(
                                        selected = config.bitrateUnit == unit,
                                        onClick = { onBitrateUnitChange(unit) },
                                        modifier = Modifier.testTag("unit_${unit.name.lowercase()}")
                                    ) {
                                        Text(unit.label, style = MaterialTheme.typography.labelMedium)
                                    }
                                }
                            }
                        }
                        Text(
                            text = "Equivalent: ${"%.2f".format(config.bitrateMbps)} Mbps • Effective hardware target: ${"%.2f".format(validation.effectiveBitrateBps / 1_000_000.0)} Mbps",
                            style = MaterialTheme.typography.labelMedium,
                            color = accent.glow
                        )

                        Text("Frame Rate (FPS)", style = MaterialTheme.typography.titleSmall, color = SpecularWhite)
                        FlowRow(
                            horizontalArrangement = Arrangement.spacedBy(8.dp),
                            verticalArrangement = Arrangement.spacedBy(8.dp)
                        ) {
                            listOf(24, 30, 60, 90, 120).forEach { targetFps ->
                                SpringGlassPill(
                                    selected = config.fps == targetFps,
                                    onClick = {
                                        fpsText = targetFps.toString()
                                        onFpsChange(targetFps)
                                    }
                                ) {
                                    Text("$targetFps FPS", style = MaterialTheme.typography.labelMedium)
                                }
                            }
                        }
                        OutlinedTextField(
                            value = fpsText,
                            onValueChange = { raw ->
                                fpsText = raw
                                raw.toIntOrNull()?.let(onFpsChange)
                            },
                            label = { Text("Custom FPS (1..240)") },
                            keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Number),
                            singleLine = true,
                            modifier = Modifier
                                .fillMaxWidth()
                                .testTag("custom_fps_input")
                        )
                    }
                }
            }

            // Codec, Container, Resolution
            item {
                LiquidGlassCard {
                    Column(
                        modifier = Modifier.padding(16.dp),
                        verticalArrangement = Arrangement.spacedBy(12.dp)
                    ) {
                        Text("Codec, Container & Resolution", style = MaterialTheme.typography.titleMedium, color = SpecularWhite)

                        FlowRow(
                            horizontalArrangement = Arrangement.spacedBy(8.dp),
                            verticalArrangement = Arrangement.spacedBy(8.dp)
                        ) {
                            VideoCodecType.entries.forEach { codec ->
                                SpringGlassPill(
                                    selected = config.codec == codec,
                                    onClick = { onCodecChange(codec) },
                                    modifier = Modifier.testTag("codec_${codec.name.lowercase()}")
                                ) {
                                    Text(codec.displayName, style = MaterialTheme.typography.labelMedium)
                                }
                            }
                        }

                        FlowRow(
                            horizontalArrangement = Arrangement.spacedBy(8.dp),
                            verticalArrangement = Arrangement.spacedBy(8.dp)
                        ) {
                            ContainerFormat.entries.forEach { container ->
                                SpringGlassPill(
                                    selected = config.container == container,
                                    onClick = { onContainerChange(container) }
                                ) {
                                    Text(container.label, style = MaterialTheme.typography.labelMedium)
                                }
                            }
                        }

                        FlowRow(
                            horizontalArrangement = Arrangement.spacedBy(8.dp),
                            verticalArrangement = Arrangement.spacedBy(8.dp)
                        ) {
                            ResolutionTarget.entries.forEach { res ->
                                SpringGlassPill(
                                    selected = config.resolutionTarget == res,
                                    onClick = { onResolutionChange(res) }
                                ) {
                                    Text(res.label, style = MaterialTheme.typography.labelMedium)
                                }
                            }
                        }

                        if (config.resolutionTarget == ResolutionTarget.CUSTOM) {
                            Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                                OutlinedTextField(
                                    value = config.customWidth.toString(),
                                    onValueChange = { w ->
                                        w.toIntOrNull()?.let { onCustomDimensionsChange(it, config.customHeight) }
                                    },
                                    label = { Text("Width") },
                                    keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Number),
                                    modifier = Modifier.weight(1f)
                                )
                                OutlinedTextField(
                                    value = config.customHeight.toString(),
                                    onValueChange = { h ->
                                        h.toIntOrNull()?.let { onCustomDimensionsChange(config.customWidth, it) }
                                    },
                                    label = { Text("Height") },
                                    keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Number),
                                    modifier = Modifier.weight(1f)
                                )
                            }
                        }
                    }
                }
            }

            // HDR10, Dolby Vision & Peak Nits
            item {
                LiquidGlassCard {
                    Column(
                        modifier = Modifier.padding(16.dp),
                        verticalArrangement = Arrangement.spacedBy(12.dp)
                    ) {
                        Text("HDR10, Dolby Vision & Peak Luminance", style = MaterialTheme.typography.titleMedium, color = SpecularWhite)
                        FlowRow(
                            horizontalArrangement = Arrangement.spacedBy(8.dp),
                            verticalArrangement = Arrangement.spacedBy(8.dp)
                        ) {
                            HdrMode.entries.forEach { hdr ->
                                SpringGlassPill(
                                    selected = config.hdrMode == hdr,
                                    onClick = { onHdrModeChange(hdr) }
                                ) {
                                    Text(hdr.label, style = MaterialTheme.typography.labelMedium)
                                }
                            }
                        }

                        Row(
                            modifier = Modifier.fillMaxWidth(),
                            horizontalArrangement = Arrangement.SpaceBetween,
                            verticalAlignment = Alignment.CenterVertically
                        ) {
                            Column(modifier = Modifier.weight(1f)) {
                                Text("Dolby Vision Metadata Compatibility", style = MaterialTheme.typography.titleSmall)
                                Text(
                                    "Preserves DV/ST.2084 signaling where hardware supports it.",
                                    style = MaterialTheme.typography.bodySmall,
                                    color = MaterialTheme.colorScheme.onSurfaceVariant
                                )
                            }
                            Switch(
                                checked = config.dolbyVisionCompat,
                                onCheckedChange = onDolbyVisionToggle
                            )
                        }

                        Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                            OutlinedTextField(
                                value = peakNitsText,
                                onValueChange = { raw ->
                                    peakNitsText = raw
                                    raw.toIntOrNull()?.let(onPeakNitsChange)
                                },
                                label = { Text("Peak Nits (50..10000)") },
                                keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Number),
                                singleLine = true,
                                modifier = Modifier
                                    .weight(1f)
                                    .testTag("peak_nits_input")
                            )
                            OutlinedTextField(
                                value = maxFallText,
                                onValueChange = { raw ->
                                    maxFallText = raw
                                    raw.toIntOrNull()?.let(onMaxFallNitsChange)
                                },
                                label = { Text("MaxFALL Nits") },
                                keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Number),
                                singleLine = true,
                                modifier = Modifier.weight(1f)
                            )
                        }

                        Text(
                            text = "GL Highlight Gain: ${"%.2f".format(config.superbrightGain)}x",
                            style = MaterialTheme.typography.labelMedium,
                            color = accent.glow
                        )
                        Slider(
                            value = config.superbrightGain,
                            onValueChange = onSuperbrightGainChange,
                            valueRange = 0.85f..1.60f
                        )
                    }
                }
            }

            // Image-to-Video & Audio
            item {
                LiquidGlassCard {
                    Column(
                        modifier = Modifier.padding(16.dp),
                        verticalArrangement = Arrangement.spacedBy(10.dp)
                    ) {
                        Text("Audio & Image-to-Video Controls", style = MaterialTheme.typography.titleMedium, color = SpecularWhite)
                        FlowRow(
                            horizontalArrangement = Arrangement.spacedBy(8.dp),
                            verticalArrangement = Arrangement.spacedBy(8.dp)
                        ) {
                            AudioCodecType.entries.forEach { audio ->
                                SpringGlassPill(
                                    selected = config.audioCodec == audio,
                                    onClick = { onAudioCodecChange(audio) }
                                ) {
                                    Text(audio.label, style = MaterialTheme.typography.labelMedium)
                                }
                            }
                        }

                        Text("Audio Bitrate: ${config.audioBitrateKbps} kbps", style = MaterialTheme.typography.labelMedium)
                        Slider(
                            value = config.audioBitrateKbps.toFloat(),
                            onValueChange = { onAudioBitrateChange(it.toInt()) },
                            valueRange = 64f..512f
                        )

                        Text("Image-to-Video Duration: ${config.imageDurationSeconds}s", style = MaterialTheme.typography.labelMedium)
                        Slider(
                            value = config.imageDurationSeconds.toFloat(),
                            onValueChange = { onImageDurationChange(it.toInt()) },
                            valueRange = 1f..30f
                        )

                        Row(
                            modifier = Modifier.fillMaxWidth(),
                            horizontalArrangement = Arrangement.SpaceBetween,
                            verticalAlignment = Alignment.CenterVertically
                        ) {
                            Text("Subtle Ken Burns Motion for Stills", style = MaterialTheme.typography.bodyMedium)
                            Switch(checked = config.imageMotionBoost, onCheckedChange = onImageMotionToggle)
                        }
                    }
                }
            }

            // Validation & FFmpeg Preview
            item {
                LiquidGlassCard {
                    Column(
                        modifier = Modifier.padding(16.dp),
                        verticalArrangement = Arrangement.spacedBy(8.dp)
                    ) {
                        Text("Parameter Validation & FFmpeg CLI", style = MaterialTheme.typography.titleMedium, color = SpecularWhite)
                        if (validation.errors.isNotEmpty()) {
                            validation.errors.forEach { err ->
                                Text("ERROR: $err", style = MaterialTheme.typography.bodySmall, color = RoseError)
                            }
                        } else {
                            Text("All parameters validated against device encoder limits.", style = MaterialTheme.typography.bodySmall, color = EmeraldOk)
                        }
                        validation.warnings.forEach { w ->
                            Text("NOTE: $w", style = MaterialTheme.typography.bodySmall, color = AmberWarn)
                        }
                        Text(
                            text = localAdvisorSummary,
                            style = MaterialTheme.typography.labelSmall,
                            color = MaterialTheme.colorScheme.onSurfaceVariant
                        )
                        Box(
                            modifier = Modifier
                                .fillMaxWidth()
                                .clip(RoundedCornerShape(12.dp))
                                .background(Color.Black.copy(alpha = 0.45f))
                                .padding(10.dp)
                        ) {
                            Text(
                                text = ffmpegPreview,
                                style = MaterialTheme.typography.labelSmall,
                                color = accent.glow
                            )
                        }
                    }
                }
            }
        }
    }
}
