package com.example.ui.screens

import android.os.Build
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.rounded.BugReport
import androidx.compose.material.icons.rounded.CheckCircle
import androidx.compose.material.icons.rounded.Error
import androidx.compose.material3.Button
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.unit.dp
import com.example.BuildConfig
import com.example.R
import com.example.model.DeviceHardwareProfile
import com.example.model.DiagnosticTestResult
import com.example.ui.components.LiquidGlassCard
import com.example.ui.theme.EmeraldOk
import com.example.ui.theme.LocalTmxAccent
import com.example.ui.theme.RoseError
import com.example.ui.theme.SpecularWhite

@Composable
fun AboutScreen(
    hardwareProfile: DeviceHardwareProfile,
    diagnostics: List<DiagnosticTestResult>,
    onRunDiagnostics: () -> Unit,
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
                        verticalArrangement = Arrangement.spacedBy(8.dp)
                    ) {
                        Text("TMXManager Beta v${BuildConfig.VERSION_NAME}", style = MaterialTheme.typography.headlineSmall, color = accent.glow)
                        Text(
                            text = "Local Android HDR10 & Dolby Vision media transcoding engine, device hardware/thermal profiler, Kotlin shell, and TMX TikTok HQ Bridge Firefox extension packager.",
                            style = MaterialTheme.typography.bodyMedium,
                            color = SpecularWhite
                        )
                        Text(
                            text = "Runtime: Android ${hardwareProfile.androidVersion} (API ${hardwareProfile.sdkInt}) • Target SDK 36 (Android 16) • Forward-compatible API guards for Android 15, 16, 17+.",
                            style = MaterialTheme.typography.labelSmall,
                            color = MaterialTheme.colorScheme.onSurfaceVariant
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
                        Row(
                            modifier = Modifier.fillMaxWidth(),
                            horizontalArrangement = Arrangement.SpaceBetween,
                            verticalAlignment = Alignment.CenterVertically
                        ) {
                            Text("On-Device Diagnostic Self-Tests", style = MaterialTheme.typography.titleMedium, color = SpecularWhite)
                            Button(
                                onClick = onRunDiagnostics,
                                modifier = Modifier
                                    .height(48.dp)
                                    .testTag("run_diagnostics_button")
                            ) {
                                Icon(Icons.Rounded.BugReport, contentDescription = stringResource(R.string.cd_run_diagnostics))
                                Spacer(Modifier.width(6.dp))
                                Text("Run Suite")
                            }
                        }

                        if (diagnostics.isEmpty()) {
                            Text(
                                text = "Tap Run Suite to verify Android version guards, MediaCodec surface configuration, thermal API, parameter validation, and Firefox .xpi/.zip integrity.",
                                style = MaterialTheme.typography.bodySmall,
                                color = MaterialTheme.colorScheme.onSurfaceVariant
                            )
                        } else {
                            diagnostics.forEach { result ->
                                Row(
                                    modifier = Modifier.fillMaxWidth(),
                                    horizontalArrangement = Arrangement.spacedBy(8.dp),
                                    verticalAlignment = Alignment.Top
                                ) {
                                    Icon(
                                        imageVector = if (result.passed) Icons.Rounded.CheckCircle else Icons.Rounded.Error,
                                        contentDescription = null,
                                        tint = if (result.passed) EmeraldOk else RoseError
                                    )
                                    Column {
                                        Text(result.name, style = MaterialTheme.typography.titleSmall, color = SpecularWhite)
                                        Text(result.detail, style = MaterialTheme.typography.labelSmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
                                    }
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
                        Text("Open-Source & Platform Licensing Notices", style = MaterialTheme.typography.titleMedium, color = SpecularWhite)
                        Text(
                            text = buildString {
                                appendLine("• Local Processing: Uses Android MediaCodec, MediaExtractor, MediaMuxer, and EGL14/GLES20 with zero cloud transcoding dependencies.")
                                appendLine("• Termux Reference: Acknowledges Termux (GPLv3) terminal & package architecture as an optional CLI companion.")
                                appendLine("• Shizuku Reference: Acknowledges Shizuku (Apache 2.0) as an optional privilege bridge, never required for SAF/MediaCodec workflows.")
                                appendLine("• FFmpeg / FFprobe: Generates standard FFmpeg CLI invocations (LGPL/GPL) compatible with Termux user-installed packages.")
                                append("• Storage & Privacy: Zero broad storage permissions; uses Android Photo Picker & Storage Access Framework.")
                            },
                            style = MaterialTheme.typography.bodySmall,
                            color = MaterialTheme.colorScheme.onSurfaceVariant
                        )
                        Text(
                            text = "Build ABI: ${Build.SUPPORTED_ABIS.joinToString()}",
                            style = MaterialTheme.typography.labelSmall,
                            color = accent.glow
                        )
                    }
                }
            }
        }
    }
}
