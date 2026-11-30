package com.example.ui.screens

import android.content.Intent
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ExperimentalLayoutApi
import androidx.compose.foundation.layout.FlowRow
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
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.rounded.ContentCopy
import androidx.compose.material.icons.rounded.Download
import androidx.compose.material.icons.rounded.Hub
import androidx.compose.material.icons.rounded.Memory
import androidx.compose.material.icons.rounded.Refresh
import androidx.compose.material.icons.rounded.Send
import androidx.compose.material.icons.rounded.Share
import androidx.compose.material.icons.rounded.Terminal
import androidx.compose.material3.Button
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.unit.dp
import com.example.R
import com.example.engine.ExtensionPackager
import com.example.model.DeviceHardwareProfile
import com.example.model.TerminalEntry
import com.example.ui.components.LiquidGlassCard
import com.example.ui.components.SpringGlassPill
import com.example.ui.theme.EmeraldOk
import com.example.ui.theme.LocalTmxAccent
import com.example.ui.theme.RoseError
import com.example.ui.theme.SpecularWhite
import kotlinx.coroutines.launch

@OptIn(ExperimentalLayoutApi::class)
@Composable
fun ServicesScreen(
    hardwareProfile: DeviceHardwareProfile,
    terminalHistory: List<TerminalEntry>,
    extensionHashInfo: String,
    statusMessage: String?,
    onRefreshHardware: () -> Unit,
    onRunCommand: (String) -> Unit,
    onExportExtension: (String, android.net.Uri) -> Unit,
    onBuildShareIntent: suspend (String) -> Intent,
    onNavigateRoute: (String) -> Unit,
    onClearStatus: () -> Unit,
    modifier: Modifier = Modifier
) {
    val context = LocalContext.current
    val scope = rememberCoroutineScope()
    val accent = LocalTmxAccent.current
    var commandInput by remember { mutableStateOf("") }
    var terminalCopyMessage by remember { mutableStateOf<String?>(null) }

    val saveXpiLauncher = rememberLauncherForActivityResult(
        contract = ActivityResultContracts.CreateDocument("application/x-xpinstall")
    ) { uri -> uri?.let { onExportExtension(ExtensionPackager.XPI_ASSET_NAME, it) } }

    val saveZipLauncher = rememberLauncherForActivityResult(
        contract = ActivityResultContracts.CreateDocument("application/zip")
    ) { uri -> uri?.let { onExportExtension(ExtensionPackager.ZIP_ASSET_NAME, it) } }

    val saveLemurZipLauncher = rememberLauncherForActivityResult(
        contract = ActivityResultContracts.CreateDocument("application/zip")
    ) { uri -> uri?.let { onExportExtension(ExtensionPackager.LEMUR_ZIP_ASSET_NAME, it) } }

    val saveLemurCrxLauncher = rememberLauncherForActivityResult(
        contract = ActivityResultContracts.CreateDocument("application/x-chrome-extension")
    ) { uri -> uri?.let { onExportExtension(ExtensionPackager.LEMUR_CRX_ASSET_NAME, it) } }

    Box(modifier = modifier.fillMaxSize(), contentAlignment = Alignment.TopCenter) {
        LazyColumn(
            modifier = Modifier
                .fillMaxSize()
                .widthIn(max = 700.dp)
                .testTag("services_list"),
            contentPadding = PaddingValues(horizontal = 16.dp, vertical = 14.dp),
            verticalArrangement = Arrangement.spacedBy(14.dp)
        ) {
            // Hardware & Thermal Engine + Workstation Hub
            item {
                LiquidGlassCard {
                    Column(
                        modifier = Modifier.padding(16.dp),
                        verticalArrangement = Arrangement.spacedBy(8.dp)
                    ) {
                        Row(
                            modifier = Modifier.fillMaxWidth(),
                            horizontalArrangement = Arrangement.SpaceBetween,
                            verticalAlignment = Alignment.CenterVertically
                        ) {
                            Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                                Icon(Icons.Rounded.Memory, contentDescription = null, tint = accent.glow)
                                Text("Device Hardware & Thermal Engine", style = MaterialTheme.typography.titleMedium, color = SpecularWhite)
                            }
                            OutlinedButton(onClick = onRefreshHardware) {
                                Icon(Icons.Rounded.Refresh, contentDescription = "Refresh hardware")
                            }
                        }

                        Text(
                            text = buildString {
                                appendLine("SoC / ABI      : ${hardwareProfile.socModel} (${hardwareProfile.cpuCores} cores, ${hardwareProfile.cpuAbis.firstOrNull() ?: "?"})")
                                appendLine("GPU Renderer   : ${hardwareProfile.gpuRenderer} (${hardwareProfile.glesVersion})")
                                appendLine("RAM / Storage  : ${hardwareProfile.availableRamMb} MB RAM • ${hardwareProfile.availableStorageMb} MB Storage Free")
                                appendLine("Thermal State  : ${hardwareProfile.thermalStatusLabel} (API ${hardwareProfile.sdkInt})")
                                appendLine("Display HDR    : ${hardwareProfile.displayHdrTypes.ifEmpty { listOf("SDR Only") }.joinToString()}")
                                appendLine("Codecs         : ${hardwareProfile.hardwareEncodersCount} HW / ${hardwareProfile.softwareEncodersCount} SW Video Encoders")
                                append("Optional Apps  : Termux=${if (hardwareProfile.termuxInstalled) "Detected" else "Not Installed"} • Shizuku=${if (hardwareProfile.shizukuInstalled) "Detected" else "Optional/Absent"} • Firefox=${if (hardwareProfile.firefoxInstalled) "Detected" else "Not Detected"}")
                            },
                            style = MaterialTheme.typography.labelSmall,
                            color = SpecularWhite
                        )

                        Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(6.dp)) {
                            Icon(Icons.Rounded.Hub, contentDescription = null, tint = accent.glow)
                            Text("Workstation Laboratories", style = MaterialTheme.typography.titleSmall, color = accent.glow)
                        }

                        FlowRow(
                            horizontalArrangement = Arrangement.spacedBy(8.dp),
                            verticalArrangement = Arrangement.spacedBy(8.dp)
                        ) {
                            val destinations = listOf(
                                "media_lab" to "Media Lab",
                                "tiktok_bridge" to "TikTok Bridge",
                                "hardware_intel" to "Hardware Intel",
                                "codec_lab" to "Codec Lab",
                                "hdr_lab" to "HDR Lab",
                                "queue" to "Queue",
                                "diagnostics" to "Diagnostics",
                                "file_manager" to "Files",
                                "image_lab" to "Image Lab"
                            )
                            destinations.forEach { (route, label) ->
                                SpringGlassPill(
                                    selected = false,
                                    onClick = { onNavigateRoute(route) },
                                    modifier = Modifier.testTag("hub_$route")
                                ) {
                                    Text(label, style = MaterialTheme.typography.labelSmall, color = SpecularWhite)
                                }
                            }
                        }
                    }
                }
            }

            // Built-in Kotlin Terminal & tmx_* Console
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
                            Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                                Icon(Icons.Rounded.Terminal, contentDescription = null, tint = accent.glow)
                                Text("TMX Kotlin Terminal & FFprobe Shell", style = MaterialTheme.typography.titleMedium, color = SpecularWhite)
                            }
                            OutlinedButton(
                                onClick = {
                                    val transcript = terminalHistory.joinToString("\n\n") { "$ ${it.command}\n${it.output}" }
                                    copyTextToClipboard(context, "TMX Terminal Log", transcript)
                                    terminalCopyMessage = "Copied terminal transcript."
                                }
                            ) {
                                Icon(Icons.Rounded.ContentCopy, contentDescription = "Copy terminal output")
                            }
                        }

                        FlowRow(
                            horizontalArrangement = Arrangement.spacedBy(6.dp),
                            verticalArrangement = Arrangement.spacedBy(6.dp)
                        ) {
                            listOf(
                                "tmx help",
                                "tmx system inspect",
                                "tmx codec list",
                                "tmx media probe",
                                "tmx hdr inspect",
                                "tmx diagnostics",
                                "tmx-codecs",
                                "termux",
                                "clear"
                            ).forEach { quick ->
                                SpringGlassPill(
                                    selected = false,
                                    onClick = { onRunCommand(quick) }
                                ) {
                                    Text(quick, style = MaterialTheme.typography.labelSmall, color = accent.glow)
                                }
                            }
                        }

                        Column(
                            modifier = Modifier
                                .fillMaxWidth()
                                .clip(RoundedCornerShape(14.dp))
                                .background(Color.Black.copy(alpha = 0.65f))
                                .padding(12.dp),
                            verticalArrangement = Arrangement.spacedBy(8.dp)
                        ) {
                            terminalHistory.takeLast(8).forEach { entry ->
                                Column(verticalArrangement = Arrangement.spacedBy(2.dp)) {
                                    Text(
                                        text = "$ ${entry.command}",
                                        style = MaterialTheme.typography.labelMedium,
                                        color = accent.glow
                                    )
                                    Text(
                                        text = entry.output,
                                        style = MaterialTheme.typography.labelSmall,
                                        color = if (entry.isError) RoseError else SpecularWhite
                                    )
                                }
                            }
                        }

                        terminalCopyMessage?.let {
                            Text(it, style = MaterialTheme.typography.labelSmall, color = EmeraldOk)
                        }

                        Row(
                            modifier = Modifier.fillMaxWidth(),
                            horizontalArrangement = Arrangement.spacedBy(8.dp),
                            verticalAlignment = Alignment.CenterVertically
                        ) {
                            OutlinedTextField(
                                value = commandInput,
                                onValueChange = { commandInput = it },
                                label = { Text("Enter command (e.g. tmx help, tmx codec list)") },
                                singleLine = true,
                                modifier = Modifier
                                    .weight(1f)
                                    .testTag("terminal_input")
                            )
                            Button(
                                onClick = {
                                    if (commandInput.isNotBlank()) {
                                        onRunCommand(commandInput)
                                        commandInput = ""
                                    }
                                },
                                modifier = Modifier
                                    .height(52.dp)
                                    .testTag("terminal_send_button")
                            ) {
                                Icon(Icons.Rounded.Send, contentDescription = stringResource(R.string.cd_run_terminal))
                            }
                        }
                    }
                }
            }

            // TMX TikTok HQ Bridge Firefox Extension Exporter
            item {
                LiquidGlassCard {
                    Column(
                        modifier = Modifier.padding(16.dp),
                        verticalArrangement = Arrangement.spacedBy(10.dp)
                    ) {
                        Text("TMX TikTok HQ Bridge (Lemur & Firefox Extension)", style = MaterialTheme.typography.titleMedium, color = SpecularWhite)
                        Text(
                            text = "Preserves original video bytes locally, inspects ISOBMFF/EBML headers, color/rotation/HDR10 atoms, verifies bounded 4 MB streaming SHA-256 (up to 20 GB local target), and attaches unmodified files on /tiktokstudio/upload.",
                            style = MaterialTheme.typography.bodySmall,
                            color = MaterialTheme.colorScheme.onSurfaceVariant
                        )
                        Text(
                            text = "Bundled Archive: $extensionHashInfo",
                            style = MaterialTheme.typography.labelSmall,
                            color = accent.glow
                        )

                        Row(
                            modifier = Modifier.fillMaxWidth(),
                            horizontalArrangement = Arrangement.spacedBy(8.dp)
                        ) {
                            Button(
                                onClick = { saveLemurZipLauncher.launch(ExtensionPackager.LEMUR_ZIP_ASSET_NAME) },
                                modifier = Modifier
                                    .weight(1f)
                                    .height(48.dp)
                                    .testTag("export_lemur_zip_button")
                            ) {
                                Icon(Icons.Rounded.Download, contentDescription = "Export Lemur Browser ZIP")
                                Spacer(Modifier.width(6.dp))
                                Text("Lemur .ZIP")
                            }
                            OutlinedButton(
                                onClick = { saveLemurCrxLauncher.launch(ExtensionPackager.LEMUR_CRX_ASSET_NAME) },
                                modifier = Modifier
                                    .weight(1f)
                                    .height(48.dp)
                                    .testTag("export_lemur_crx_button")
                            ) {
                                Icon(Icons.Rounded.Download, contentDescription = "Export Lemur self-signed CRX3")
                                Spacer(Modifier.width(6.dp))
                                Text("Lemur .CRX")
                            }
                        }

                        Row(
                            modifier = Modifier.fillMaxWidth(),
                            horizontalArrangement = Arrangement.spacedBy(8.dp)
                        ) {
                            OutlinedButton(
                                onClick = { saveXpiLauncher.launch(ExtensionPackager.XPI_ASSET_NAME) },
                                modifier = Modifier
                                    .weight(1f)
                                    .height(48.dp)
                                    .testTag("export_xpi_button")
                            ) {
                                Icon(Icons.Rounded.Download, contentDescription = stringResource(R.string.cd_export_xpi))
                                Spacer(Modifier.width(6.dp))
                                Text("Save .XPI")
                            }
                            OutlinedButton(
                                onClick = { saveZipLauncher.launch(ExtensionPackager.ZIP_ASSET_NAME) },
                                modifier = Modifier
                                    .weight(1f)
                                    .height(48.dp)
                                    .testTag("export_zip_button")
                            ) {
                                Icon(Icons.Rounded.Download, contentDescription = stringResource(R.string.cd_export_zip))
                                Spacer(Modifier.width(6.dp))
                                Text("Save .ZIP")
                            }
                        }

                        OutlinedButton(
                            onClick = {
                                scope.launch {
                                    val shareIntent = onBuildShareIntent(ExtensionPackager.XPI_ASSET_NAME)
                                    context.startActivity(Intent.createChooser(shareIntent, "Share Extension (.xpi)"))
                                }
                            },
                            modifier = Modifier
                                .fillMaxWidth()
                                .height(48.dp)
                                .testTag("share_xpi_button")
                        ) {
                            Icon(Icons.Rounded.Share, contentDescription = "Share extension file")
                            Spacer(Modifier.width(6.dp))
                            Text("Share .XPI to Firefox / Files")
                        }

                        Text(
                            text = "Lemur Browser (Android): Open Extensions -> Enable Developer Mode -> + (from .zip / .crx), select Lemur .ZIP or self-signed .CRX, then open https://www.tiktok.com/tiktokstudio/upload in Desktop Mode.\nFirefox Android: Requires Firefox Nightly/Beta/Fennec for unsigned .xpi sideloading.",
                            style = MaterialTheme.typography.labelSmall,
                            color = MaterialTheme.colorScheme.onSurfaceVariant
                        )

                        statusMessage?.let { msg ->
                            Row(
                                modifier = Modifier.fillMaxWidth(),
                                horizontalArrangement = Arrangement.SpaceBetween,
                                verticalAlignment = Alignment.CenterVertically
                            ) {
                                Text(msg, style = MaterialTheme.typography.labelSmall, color = EmeraldOk, modifier = Modifier.weight(1f))
                                OutlinedButton(onClick = onClearStatus) { Text("OK") }
                            }
                        }
                    }
                }
            }
        }
    }
}
