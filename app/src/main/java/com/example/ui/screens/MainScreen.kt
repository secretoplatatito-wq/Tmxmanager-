package com.example.ui.screens

import android.content.Intent
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.PickVisualMediaRequest
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.animation.AnimatedVisibility
import androidx.compose.animation.core.Spring
import androidx.compose.animation.core.spring
import androidx.compose.animation.expandVertically
import androidx.compose.animation.fadeIn
import androidx.compose.animation.fadeOut
import androidx.compose.animation.shrinkVertically
import androidx.compose.foundation.Image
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
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.rounded.Bolt
import androidx.compose.material.icons.rounded.Cancel
import androidx.compose.material.icons.rounded.CheckCircle
import androidx.compose.material.icons.rounded.FolderOpen
import androidx.compose.material.icons.rounded.Image
import androidx.compose.material.icons.rounded.PlayArrow
import androidx.compose.material.icons.rounded.PlaylistAdd
import androidx.compose.material.icons.rounded.SaveAlt
import androidx.compose.material.icons.rounded.Share
import androidx.compose.material.icons.rounded.VideoFile
import androidx.compose.material.icons.rounded.WarningAmber
import androidx.compose.material3.Button
import androidx.compose.material3.ButtonDefaults
import androidx.compose.material3.Icon
import androidx.compose.material3.LinearProgressIndicator
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.Switch
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import com.example.R
import com.example.model.ConfigValidationResult
import com.example.model.DeviceHardwareProfile
import com.example.model.MediaInputKind
import com.example.model.MediaInspectionResult
import com.example.model.PlannedChangeSummary
import com.example.model.ProcessingPreset
import com.example.model.TranscodeConfig
import com.example.model.TranscodeJobState
import com.example.model.UsageComplexityMode
import com.example.ui.components.EnginePipelineVisualizer
import com.example.ui.components.LiquidGlassCard
import com.example.ui.components.SpringGlassPill
import com.example.ui.theme.AmberWarn
import com.example.ui.theme.EmeraldOk
import com.example.ui.theme.LocalTmxAccent
import com.example.ui.theme.ObsidianVoid
import com.example.ui.theme.RoseError
import com.example.ui.theme.SpecularWhite

@OptIn(ExperimentalLayoutApi::class)
@Composable
fun MainScreen(
    selectedMedia: MediaInspectionResult?,
    config: TranscodeConfig,
    validation: ConfigValidationResult,
    hardwareProfile: DeviceHardwareProfile,
    jobState: TranscodeJobState,
    complexityMode: UsageComplexityMode,
    preferRemuxCopy: Boolean,
    plannedChanges: PlannedChangeSummary,
    activeQueueCount: Int,
    statusMessage: String?,
    onInspectMedia: (android.net.Uri, MediaInputKind?) -> Unit,
    onSelectPreset: (ProcessingPreset) -> Unit,
    onSetComplexityMode: (UsageComplexityMode) -> Unit,
    onToggleRemuxCopy: (Boolean) -> Unit,
    onStartTranscode: () -> Unit,
    onEnqueueJob: () -> Unit,
    onCancelTranscode: () -> Unit,
    onSaveOutput: (android.net.Uri) -> Unit,
    onShareOutput: () -> Intent?,
    onNavigateRoute: (String) -> Unit,
    onClearStatus: () -> Unit,
    modifier: Modifier = Modifier
) {
    val context = LocalContext.current
    val accent = LocalTmxAccent.current

    val pickVideoLauncher = rememberLauncherForActivityResult(
        contract = ActivityResultContracts.PickVisualMedia()
    ) { uri -> uri?.let { onInspectMedia(it, MediaInputKind.VIDEO) } }

    val pickImageLauncher = rememberLauncherForActivityResult(
        contract = ActivityResultContracts.PickVisualMedia()
    ) { uri -> uri?.let { onInspectMedia(it, MediaInputKind.IMAGE) } }

    val openAnyFileLauncher = rememberLauncherForActivityResult(
        contract = ActivityResultContracts.OpenDocument()
    ) { uri -> uri?.let { onInspectMedia(it, null) } }

    val saveOutputLauncher = rememberLauncherForActivityResult(
        contract = ActivityResultContracts.CreateDocument("video/mp4")
    ) { uri -> uri?.let(onSaveOutput) }

    val isProcessing = jobState is TranscodeJobState.Processing
    val activeProgress = (jobState as? TranscodeJobState.Processing)?.progress ?: 0f

    Box(modifier = modifier.fillMaxSize(), contentAlignment = Alignment.TopCenter) {
        LazyColumn(
            modifier = Modifier
                .fillMaxSize()
                .widthIn(max = 700.dp),
            contentPadding = PaddingValues(horizontal = 16.dp, vertical = 14.dp),
            verticalArrangement = Arrangement.spacedBy(14.dp)
        ) {
            // Hero Banner Card
            item {
                LiquidGlassCard(highlightActive = isProcessing) {
                    Box(
                        modifier = Modifier
                            .fillMaxWidth()
                            .height(148.dp)
                    ) {
                        Image(
                            painter = painterResource(id = R.drawable.img_tmx_glass_hero),
                            contentDescription = stringResource(R.string.cd_hero_banner),
                            contentScale = ContentScale.Crop,
                            modifier = Modifier.fillMaxSize()
                        )
                        Box(
                            modifier = Modifier
                                .fillMaxSize()
                                .background(
                                    Brush.verticalGradient(
                                        listOf(
                                            ObsidianVoid.copy(alpha = 0.25f),
                                            ObsidianVoid.copy(alpha = 0.88f)
                                        )
                                    )
                                )
                        )
                        Column(
                            modifier = Modifier
                                .align(Alignment.BottomStart)
                                .padding(16.dp),
                            verticalArrangement = Arrangement.spacedBy(4.dp)
                        ) {
                            Row(
                                verticalAlignment = Alignment.CenterVertically,
                                horizontalArrangement = Arrangement.spacedBy(8.dp)
                            ) {
                                Icon(
                                    imageVector = Icons.Rounded.Bolt,
                                    contentDescription = null,
                                    tint = accent.glow,
                                    modifier = Modifier.size(18.dp)
                                )
                                Text(
                                    text = "TMXMANAGER BETA",
                                    style = MaterialTheme.typography.headlineSmall,
                                    color = SpecularWhite
                                )
                            }
                            Text(
                                text = "${hardwareProfile.socModel} • ${hardwareProfile.hardwareEncodersCount} HW Encoders • ${hardwareProfile.availableStorageMb} MB Free • Thermal ${hardwareProfile.thermalStatusLabel}",
                                style = MaterialTheme.typography.labelMedium,
                                color = accent.glow,
                                maxLines = 1,
                                overflow = TextOverflow.Ellipsis
                            )
                        }
                    }
                }
            }

            // Simple vs Advanced Mode + Workstation Quick Actions
            item {
                LiquidGlassCard {
                    Column(modifier = Modifier.padding(14.dp), verticalArrangement = Arrangement.spacedBy(10.dp)) {
                        Row(
                            modifier = Modifier.fillMaxWidth(),
                            horizontalArrangement = Arrangement.spacedBy(8.dp),
                            verticalAlignment = Alignment.CenterVertically
                        ) {
                            UsageComplexityMode.entries.forEach { mode ->
                                SpringGlassPill(
                                    selected = complexityMode == mode,
                                    onClick = { onSetComplexityMode(mode) },
                                    modifier = Modifier
                                        .weight(1f)
                                        .testTag("mode_${mode.name.lowercase()}")
                                ) {
                                    Text(mode.label, style = MaterialTheme.typography.labelMedium, maxLines = 1)
                                }
                            }
                        }

                        FlowRow(
                            horizontalArrangement = Arrangement.spacedBy(8.dp),
                            verticalArrangement = Arrangement.spacedBy(8.dp)
                        ) {
                            val quickTabs = listOf(
                                "media_lab" to "Media Lab",
                                "tiktok_bridge" to "TikTok Bridge",
                                "image_lab" to "Image Lab",
                                "queue" to "Queue ($activeQueueCount)",
                                "diagnostics" to "Diagnostics"
                            )
                            quickTabs.forEach { (route, label) ->
                                SpringGlassPill(
                                    selected = false,
                                    onClick = { onNavigateRoute(route) },
                                    modifier = Modifier.testTag("quick_nav_$route")
                                ) {
                                    Text(label, style = MaterialTheme.typography.labelSmall, color = accent.glow)
                                }
                            }
                        }
                    }
                }
            }

            // Live Motion Pipeline Visualizer
            item {
                val proc = jobState as? TranscodeJobState.Processing
                EnginePipelineVisualizer(
                    isProcessing = isProcessing,
                    progress = activeProgress,
                    stageLabel = proc?.stageLabel ?: "${config.codec.displayName} • ${config.hdrMode.label}",
                    fpsLabel = proc?.let { "${"%.1f".format(it.currentFps)} FPS" } ?: "${validation.effectiveFps} FPS",
                    mbpsLabel = proc?.let { "${"%.1f".format(it.currentMbps)} Mbps" }
                        ?: "${"%.1f".format(validation.effectiveBitrateBps / 1_000_000.0)} Mbps"
                )
            }

            // Source Media Selection & Real Inspector
            item {
                LiquidGlassCard {
                    Column(
                        modifier = Modifier.padding(16.dp),
                        verticalArrangement = Arrangement.spacedBy(12.dp)
                    ) {
                        Text(
                            text = "1. Source Media (Original Preserved)",
                            style = MaterialTheme.typography.titleMedium,
                            color = SpecularWhite
                        )
                        Row(
                            modifier = Modifier.fillMaxWidth(),
                            horizontalArrangement = Arrangement.spacedBy(8.dp)
                        ) {
                            Button(
                                onClick = {
                                    pickVideoLauncher.launch(
                                        PickVisualMediaRequest(ActivityResultContracts.PickVisualMedia.VideoOnly)
                                    )
                                },
                                modifier = Modifier
                                    .weight(1f)
                                    .height(48.dp)
                                    .testTag("pick_video_button")
                            ) {
                                Icon(Icons.Rounded.VideoFile, contentDescription = stringResource(R.string.cd_pick_video))
                                Spacer(Modifier.width(6.dp))
                                Text("Video", maxLines = 1)
                            }
                            Button(
                                onClick = {
                                    pickImageLauncher.launch(
                                        PickVisualMediaRequest(ActivityResultContracts.PickVisualMedia.ImageOnly)
                                    )
                                },
                                modifier = Modifier
                                    .weight(1f)
                                    .height(48.dp)
                                    .testTag("pick_image_button"),
                                colors = ButtonDefaults.buttonColors(
                                    containerColor = MaterialTheme.colorScheme.secondaryContainer
                                )
                            ) {
                                Icon(Icons.Rounded.Image, contentDescription = stringResource(R.string.cd_pick_image))
                                Spacer(Modifier.width(6.dp))
                                Text("Image", maxLines = 1)
                            }
                            OutlinedButton(
                                onClick = {
                                    openAnyFileLauncher.launch(arrayOf("video/*", "image/*", "application/octet-stream"))
                                },
                                modifier = Modifier
                                    .height(48.dp)
                                    .testTag("pick_saf_button")
                            ) {
                                Icon(Icons.Rounded.FolderOpen, contentDescription = "Open via SAF")
                            }
                        }

                        if (selectedMedia != null) {
                            Column(
                                modifier = Modifier
                                    .fillMaxWidth()
                                    .clip(RoundedCornerShape(14.dp))
                                    .background(Color.Black.copy(alpha = 0.35f))
                                    .padding(12.dp),
                                verticalArrangement = Arrangement.spacedBy(4.dp)
                            ) {
                                Text(
                                    text = "${selectedMedia.displayName} (${selectedMedia.kind.name})",
                                    style = MaterialTheme.typography.titleSmall,
                                    color = accent.glow,
                                    maxLines = 1,
                                    overflow = TextOverflow.Ellipsis
                                )
                                Text(
                                    text = "${selectedMedia.width}x${selectedMedia.height} • ${selectedMedia.fps?.let { "${it.toInt()} FPS" } ?: "Image"} • ${selectedMedia.hdrFormat ?: "SDR"} • ${"%.2f".format(selectedMedia.fileSizeBytes / (1024.0 * 1024.0))} MB",
                                    style = MaterialTheme.typography.bodySmall,
                                    color = SpecularWhite
                                )
                                Text(
                                    text = "Codec: ${selectedMedia.videoCodec ?: selectedMedia.mimeType} • Full SHA-256: ${selectedMedia.sha256Hex.take(18)}...",
                                    style = MaterialTheme.typography.labelSmall,
                                    color = MaterialTheme.colorScheme.onSurfaceVariant
                                )
                            }
                        } else {
                            Text(
                                text = "Pick any video (MP4/MOV/MKV/WebM) or image (PNG/JPG/WebP/HEIC/AVIF). Original files are never overwritten.",
                                style = MaterialTheme.typography.bodySmall,
                                color = MaterialTheme.colorScheme.onSurfaceVariant
                            )
                        }
                    }
                }
            }

            // 5 Processing Presets & Planned Change Summary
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
                            Text(
                                text = "2. Mastering Preset",
                                style = MaterialTheme.typography.titleMedium,
                                color = SpecularWhite
                            )
                            Text(
                                text = config.preset?.title ?: "Custom",
                                style = MaterialTheme.typography.labelMedium,
                                color = accent.glow
                            )
                        }

                        FlowRow(
                            modifier = Modifier.fillMaxWidth(),
                            horizontalArrangement = Arrangement.spacedBy(8.dp),
                            verticalArrangement = Arrangement.spacedBy(8.dp)
                        ) {
                            ProcessingPreset.entries.forEach { preset ->
                                val selected = config.preset == preset
                                SpringGlassPill(
                                    selected = selected,
                                    onClick = { onSelectPreset(preset) },
                                    modifier = Modifier.testTag("preset_${preset.name.lowercase()}")
                                ) {
                                    Column(horizontalAlignment = Alignment.Start) {
                                        Text(
                                            text = preset.title,
                                            style = MaterialTheme.typography.titleSmall,
                                            fontWeight = FontWeight.Bold,
                                            color = if (selected) SpecularWhite else MaterialTheme.colorScheme.onSurface
                                        )
                                        Text(
                                            text = preset.tag,
                                            style = MaterialTheme.typography.labelSmall,
                                            color = accent.glow
                                        )
                                    }
                                }
                            }
                        }

                        Row(
                            modifier = Modifier.fillMaxWidth(),
                            horizontalArrangement = Arrangement.SpaceBetween,
                            verticalAlignment = Alignment.CenterVertically
                        ) {
                            Column(modifier = Modifier.weight(1f).padding(end = 8.dp)) {
                                Text("Prefer Lossless Remux (When Compatible)", style = MaterialTheme.typography.titleSmall, color = SpecularWhite)
                                Text(plannedChanges.plannedSummary, style = MaterialTheme.typography.labelSmall, color = if (plannedChanges.isLosslessVideo) EmeraldOk else accent.glow)
                            }
                            Switch(checked = preferRemuxCopy, onCheckedChange = onToggleRemuxCopy)
                        }

                        if (complexityMode == UsageComplexityMode.ADVANCED) {
                            Column(
                                modifier = Modifier
                                    .fillMaxWidth()
                                    .clip(RoundedCornerShape(12.dp))
                                    .background(Color.Black.copy(alpha = 0.3f))
                                    .padding(10.dp),
                                verticalArrangement = Arrangement.spacedBy(4.dp)
                            ) {
                                Text("Planned Pipeline Changes (${plannedChanges.operationType.label}):", style = MaterialTheme.typography.labelMedium, color = accent.glow)
                                plannedChanges.changes.forEach { line ->
                                    Text("• $line", style = MaterialTheme.typography.labelSmall, color = SpecularWhite)
                                }
                            }
                        }

                        val activeWarnings = buildList {
                            plannedChanges.hdrRiskWarning?.let { add(it) }
                            addAll(validation.warnings)
                        }
                        if (activeWarnings.isNotEmpty()) {
                            Column(
                                modifier = Modifier
                                    .fillMaxWidth()
                                    .clip(RoundedCornerShape(12.dp))
                                    .background(AmberWarn.copy(alpha = 0.12f))
                                    .padding(10.dp),
                                verticalArrangement = Arrangement.spacedBy(4.dp)
                            ) {
                                activeWarnings.take(2).forEach { w ->
                                    Row(
                                        horizontalArrangement = Arrangement.spacedBy(6.dp),
                                        verticalAlignment = Alignment.Top
                                    ) {
                                        Icon(
                                            Icons.Rounded.WarningAmber,
                                            contentDescription = null,
                                            tint = AmberWarn,
                                            modifier = Modifier.size(16.dp)
                                        )
                                        Text(
                                            text = w,
                                            style = MaterialTheme.typography.bodySmall,
                                            color = AmberWarn
                                        )
                                    }
                                }
                            }
                        }
                    }
                }
            }

            // Execute / Cancel & Live Output Report
            item {
                LiquidGlassCard(highlightActive = jobState is TranscodeJobState.Completed) {
                    Column(
                        modifier = Modifier.padding(16.dp),
                        verticalArrangement = Arrangement.spacedBy(12.dp)
                    ) {
                        Row(
                            modifier = Modifier.fillMaxWidth(),
                            horizontalArrangement = Arrangement.spacedBy(8.dp)
                        ) {
                            Button(
                                onClick = onStartTranscode,
                                enabled = selectedMedia != null && validation.isValid && !isProcessing,
                                modifier = Modifier
                                    .weight(1f)
                                    .height(52.dp)
                                    .testTag("start_transcode_button")
                            ) {
                                Icon(Icons.Rounded.PlayArrow, contentDescription = stringResource(R.string.cd_start_transcode))
                                Spacer(Modifier.width(6.dp))
                                Text(if (isProcessing) "Processing..." else "Process Locally")
                            }

                            OutlinedButton(
                                onClick = onEnqueueJob,
                                enabled = selectedMedia != null && validation.isValid,
                                modifier = Modifier
                                    .height(52.dp)
                                    .testTag("enqueue_main_button")
                            ) {
                                Icon(Icons.Rounded.PlaylistAdd, contentDescription = "Add to processing queue")
                            }

                            if (isProcessing) {
                                OutlinedButton(
                                    onClick = onCancelTranscode,
                                    modifier = Modifier
                                        .height(52.dp)
                                        .testTag("cancel_transcode_button")
                                ) {
                                    Icon(Icons.Rounded.Cancel, contentDescription = stringResource(R.string.cd_cancel_transcode), tint = RoseError)
                                }
                            }
                        }

                        AnimatedVisibility(
                            visible = jobState !is TranscodeJobState.Idle,
                            enter = fadeIn(spring()) + expandVertically(),
                            exit = fadeOut() + shrinkVertically()
                        ) {
                            when (jobState) {
                                is TranscodeJobState.Inspecting -> {
                                    Text("Inspecting source container atoms & streaming SHA-256...", color = accent.glow)
                                }
                                is TranscodeJobState.Processing -> {
                                    Column(verticalArrangement = Arrangement.spacedBy(6.dp)) {
                                        LinearProgressIndicator(
                                            progress = { jobState.progress },
                                            modifier = Modifier
                                                .fillMaxWidth()
                                                .height(8.dp)
                                                .clip(RoundedCornerShape(999.dp))
                                        )
                                        Text(
                                            text = "Frame ${jobState.currentFrame}/${jobState.totalEstimatedFrames} • ${"%.1f".format(jobState.currentFps)} FPS • ${"%.1f".format(jobState.currentMbps)} Mbps • Thermal: ${jobState.thermalLabel}",
                                            style = MaterialTheme.typography.labelMedium,
                                            color = SpecularWhite
                                        )
                                    }
                                }
                                is TranscodeJobState.Completed -> {
                                    val r = jobState.report
                                    Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
                                        Row(
                                            verticalAlignment = Alignment.CenterVertically,
                                            horizontalArrangement = Arrangement.spacedBy(8.dp)
                                        ) {
                                            Icon(Icons.Rounded.CheckCircle, contentDescription = null, tint = EmeraldOk)
                                            Text(
                                                text = "${if (r.isRemuxCopy) "Remux Complete" else "Master Complete"} • ${r.outputWidth}x${r.outputHeight} @ ${r.outputFps} FPS",
                                                style = MaterialTheme.typography.titleSmall,
                                                color = EmeraldOk
                                            )
                                        }
                                        Text(
                                            text = "Encoder: ${r.encoderUsed} (${if (r.hardwareAccelerated) "HW" else "SW"}) • ${r.hdrPreservedOrApplied}\nOutput: ${"%.2f".format(r.outputSizeBytes / (1024.0 * 1024.0))} MB • Elapsed: ${r.elapsedMs} ms\nSHA-256: ${r.sha256Hex.take(24)}...",
                                            style = MaterialTheme.typography.labelSmall,
                                            color = SpecularWhite
                                        )
                                        r.notes.firstOrNull()?.let { note ->
                                            Text(
                                                text = note,
                                                style = MaterialTheme.typography.labelSmall,
                                                color = AmberWarn
                                            )
                                        }
                                        Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                                            Button(
                                                onClick = { saveOutputLauncher.launch(r.outputDisplayName) },
                                                modifier = Modifier
                                                    .weight(1f)
                                                    .height(48.dp)
                                                    .testTag("save_output_button")
                                            ) {
                                                Icon(Icons.Rounded.SaveAlt, contentDescription = stringResource(R.string.cd_save_output))
                                                Spacer(Modifier.width(6.dp))
                                                Text("Save")
                                            }
                                            OutlinedButton(
                                                onClick = {
                                                    onShareOutput()?.let { intent ->
                                                        context.startActivity(Intent.createChooser(intent, "Share to Firefox / TikTok"))
                                                    }
                                                },
                                                modifier = Modifier
                                                    .weight(1f)
                                                    .height(48.dp)
                                                    .testTag("share_output_button")
                                            ) {
                                                Icon(Icons.Rounded.Share, contentDescription = stringResource(R.string.cd_share_output))
                                                Spacer(Modifier.width(6.dp))
                                                Text("Share")
                                            }
                                        }
                                    }
                                }
                                is TranscodeJobState.Cancelled -> {
                                    Text(jobState.reason, style = MaterialTheme.typography.bodySmall, color = AmberWarn)
                                }
                                is TranscodeJobState.Error -> {
                                    Column(verticalArrangement = Arrangement.spacedBy(4.dp)) {
                                        Text(jobState.message, style = MaterialTheme.typography.bodySmall, color = RoseError)
                                        jobState.suggestion?.let {
                                            Text(it, style = MaterialTheme.typography.labelSmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
                                        }
                                    }
                                }
                                is TranscodeJobState.Idle -> Unit
                            }
                        }

                        statusMessage?.let { msg ->
                            Row(
                                modifier = Modifier.fillMaxWidth(),
                                horizontalArrangement = Arrangement.SpaceBetween,
                                verticalAlignment = Alignment.CenterVertically
                            ) {
                                Text(msg, style = MaterialTheme.typography.labelMedium, color = EmeraldOk, modifier = Modifier.weight(1f))
                                OutlinedButton(onClick = onClearStatus) { Text("OK") }
                            }
                        }
                    }
                }
            }
        }
    }
}
