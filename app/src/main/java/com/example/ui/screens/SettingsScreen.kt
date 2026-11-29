package com.example.ui.screens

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
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Switch
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.unit.dp
import com.example.model.AppSettings
import com.example.model.ExecutionMode
import com.example.model.ThemeVariant
import com.example.model.UsageComplexityMode
import com.example.ui.components.LiquidGlassCard
import com.example.ui.components.SpringGlassPill
import com.example.ui.theme.LocalTmxAccent
import com.example.ui.theme.SpecularWhite

@OptIn(ExperimentalLayoutApi::class)
@Composable
fun SettingsScreen(
    settings: AppSettings,
    onComplexityModeChange: (UsageComplexityMode) -> Unit,
    onExecutionModeChange: (ExecutionMode) -> Unit,
    onPreserveOriginalChange: (Boolean) -> Unit,
    onAutoSha256Change: (Boolean) -> Unit,
    onThermalGuardChange: (Boolean) -> Unit,
    onGlassBlurChange: (Boolean) -> Unit,
    onFlashlightChange: (Boolean) -> Unit,
    onHighRefreshMotionChange: (Boolean) -> Unit,
    onThemeVariantChange: (ThemeVariant) -> Unit,
    modifier: Modifier = Modifier
) {
    val accent = LocalTmxAccent.current

    Box(modifier = modifier.fillMaxSize(), contentAlignment = Alignment.TopCenter) {
        LazyColumn(
            modifier = Modifier
                .fillMaxSize()
                .widthIn(max = 700.dp),
            contentPadding = PaddingValues(horizontal = 16.dp, vertical = 14.dp),
            verticalArrangement = Arrangement.spacedBy(14.dp)
        ) {
            item {
                LiquidGlassCard {
                    Column(
                        modifier = Modifier.padding(16.dp),
                        verticalArrangement = Arrangement.spacedBy(10.dp)
                    ) {
                        Text("Workspace Complexity Mode", style = MaterialTheme.typography.titleMedium, color = SpecularWhite)
                        FlowRow(
                            horizontalArrangement = Arrangement.spacedBy(8.dp),
                            verticalArrangement = Arrangement.spacedBy(8.dp)
                        ) {
                            UsageComplexityMode.entries.forEach { mode ->
                                SpringGlassPill(
                                    selected = settings.complexityMode == mode,
                                    onClick = { onComplexityModeChange(mode) },
                                    modifier = Modifier.testTag("settings_complexity_${mode.name.lowercase()}")
                                ) {
                                    Text(mode.label, style = MaterialTheme.typography.labelMedium)
                                }
                            }
                        }
                        Text(
                            text = settings.complexityMode.subtitle,
                            style = MaterialTheme.typography.bodySmall,
                            color = accent.glow
                        )
                    }
                }
            }

            item {
                LiquidGlassCard {
                    Column(
                        modifier = Modifier.padding(16.dp),
                        verticalArrangement = Arrangement.spacedBy(10.dp)
                    ) {
                        Text("Processing Execution Mode", style = MaterialTheme.typography.titleMedium, color = SpecularWhite)
                        FlowRow(
                            horizontalArrangement = Arrangement.spacedBy(8.dp),
                            verticalArrangement = Arrangement.spacedBy(8.dp)
                        ) {
                            ExecutionMode.entries.forEach { mode ->
                                SpringGlassPill(
                                    selected = settings.executionMode == mode,
                                    onClick = { onExecutionModeChange(mode) },
                                    modifier = Modifier.testTag("exec_mode_${mode.name.lowercase()}")
                                ) {
                                    Text(mode.label, style = MaterialTheme.typography.labelMedium)
                                }
                            }
                        }
                        Text(
                            text = settings.executionMode.description,
                            style = MaterialTheme.typography.bodySmall,
                            color = accent.glow
                        )
                    }
                }
            }

            item {
                LiquidGlassCard {
                    Column(
                        modifier = Modifier.padding(16.dp),
                        verticalArrangement = Arrangement.spacedBy(12.dp)
                    ) {
                        Text("Media Integrity & Thermal Protection", style = MaterialTheme.typography.titleMedium, color = SpecularWhite)
                        SettingSwitchRow(
                            title = "Preserve Original Source Media",
                            subtitle = "Always write new output files; never overwrite or mutate source URIs.",
                            checked = settings.preserveOriginalMedia,
                            onCheckedChange = onPreserveOriginalChange
                        )
                        SettingSwitchRow(
                            title = "Compute SHA-256 Digest Automatically",
                            subtitle = "Generates streaming cryptographic proof for source and output masters.",
                            checked = settings.autoVerifySha256,
                            onCheckedChange = onAutoSha256Change
                        )
                        SettingSwitchRow(
                            title = "Thermal-Aware Throttling Guard",
                            subtitle = "Automatically scales bitrate under Moderate/Severe thermal states.",
                            checked = settings.thermalGuardEnabled,
                            onCheckedChange = onThermalGuardChange
                        )
                    }
                }
            }

            item {
                LiquidGlassCard {
                    Column(
                        modifier = Modifier.padding(16.dp),
                        verticalArrangement = Arrangement.spacedBy(12.dp)
                    ) {
                        Text("Liquid Glass & Motion UI", style = MaterialTheme.typography.titleMedium, color = SpecularWhite)
                        SettingSwitchRow(
                            title = "Dynamic RenderEffect Backdrop Blur",
                            subtitle = "Uses hardware RenderEffect blur on Android 12+ (API 31+).",
                            checked = settings.liquidGlassBlurEnabled,
                            onCheckedChange = onGlassBlurChange
                        )
                        SettingSwitchRow(
                            title = "Flashlight Touch Spotlight",
                            subtitle = "Tracks finger illumination across obsidian-purple glass layers.",
                            checked = settings.flashlightEffectEnabled,
                            onCheckedChange = onFlashlightChange
                        )
                        SettingSwitchRow(
                            title = "120Hz Physics Spring Motion",
                            subtitle = "Vsync-synchronized pipeline waveform and bouncy spring gestures.",
                            checked = settings.highRefreshMotionEnabled,
                            onCheckedChange = onHighRefreshMotionChange
                        )

                        Text("Purple Accent Palette", style = MaterialTheme.typography.titleSmall, color = SpecularWhite)
                        FlowRow(
                            horizontalArrangement = Arrangement.spacedBy(8.dp),
                            verticalArrangement = Arrangement.spacedBy(8.dp)
                        ) {
                            ThemeVariant.entries.forEach { variant ->
                                SpringGlassPill(
                                    selected = settings.themeVariant == variant,
                                    onClick = { onThemeVariantChange(variant) }
                                ) {
                                    Text(variant.label, style = MaterialTheme.typography.labelMedium)
                                }
                            }
                        }
                    }
                }
            }

            item {
                LiquidGlassCard {
                    Column(
                        modifier = Modifier.padding(16.dp),
                        verticalArrangement = Arrangement.spacedBy(6.dp)
                    ) {
                        Text("Privacy & Scoped Access Policy", style = MaterialTheme.typography.titleMedium, color = SpecularWhite)
                        Text(
                            text = "• Uses zero-permission Android Photo Picker and Storage Access Framework.\n• No background telemetry, tracking SDKs, or hidden network uploads.\n• Network traffic occurs only if you supply an authorized HTTPS upload URL in TikTok Bridge.",
                            style = MaterialTheme.typography.bodySmall,
                            color = MaterialTheme.colorScheme.onSurfaceVariant
                        )
                    }
                }
            }
        }
    }
}

@Composable
private fun SettingSwitchRow(
    title: String,
    subtitle: String,
    checked: Boolean,
    onCheckedChange: (Boolean) -> Unit
) {
    Row(
        modifier = Modifier.fillMaxWidth(),
        horizontalArrangement = Arrangement.SpaceBetween,
        verticalAlignment = Alignment.CenterVertically
    ) {
        Column(modifier = Modifier.weight(1f).padding(end = 12.dp)) {
            Text(title, style = MaterialTheme.typography.titleSmall, color = SpecularWhite)
            Text(subtitle, style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
        }
        Switch(checked = checked, onCheckedChange = onCheckedChange)
    }
}
