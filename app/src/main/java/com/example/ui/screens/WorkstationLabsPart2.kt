package com.example.ui.screens

import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.PickVisualMediaRequest
import androidx.activity.result.contract.ActivityResultContracts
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
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.rounded.ArrowUpward
import androidx.compose.material.icons.rounded.BugReport
import androidx.compose.material.icons.rounded.Cancel
import androidx.compose.material.icons.rounded.CheckCircle
import androidx.compose.material.icons.rounded.CleaningServices
import androidx.compose.material.icons.rounded.Delete
import androidx.compose.material.icons.rounded.Error
import androidx.compose.material.icons.rounded.Folder
import androidx.compose.material.icons.rounded.Image
import androidx.compose.material.icons.rounded.PlayArrow
import androidx.compose.material.icons.rounded.PlaylistAdd
import androidx.compose.material.icons.rounded.Refresh
import androidx.compose.material.icons.rounded.SaveAlt
import androidx.compose.material3.Button
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.LinearProgressIndicator
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Slider
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableFloatStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import com.example.model.DiagnosticTestResult
import com.example.model.ImageConversionResult
import com.example.model.ImageExportFormat
import com.example.model.ImageInspectionDetail
import com.example.model.JobQueueStatus
import com.example.model.MediaInspectionResult
import com.example.model.ProcessingJobRecord
import com.example.model.TmxFailureDetail
import com.example.model.WorkspaceFileEntry
import com.example.ui.components.LiquidGlassCard
import com.example.ui.components.SpringGlassPill
import com.example.ui.theme.AmberWarn
import com.example.ui.theme.EmeraldOk
import com.example.ui.theme.LocalTmxAccent
import com.example.ui.theme.RoseError
import com.example.ui.theme.SpecularWhite

@Composable
fun ProcessingQueueScreen(
    queueJobs: List<ProcessingJobRecord>,
    selectedMedia: MediaInspectionResult?,
    onBack: () -> Unit,
    onEnqueueCurrent: () -> Unit,
    onStartJob: (String) -> Unit,
    onCancelActive: () -> Unit,
    onMoveUp: (String) -> Unit,
    onRemoveJob: (String) -> Unit
) {
    val accent = LocalTmxAccent.current
    Box(modifier = Modifier.fillMaxSize(), contentAlignment = Alignment.TopCenter) {
        LazyColumn(
            modifier = Modifier
                .fillMaxSize()
                .widthIn(max = 700.dp)
                .testTag("queue_list"),
            contentPadding = PaddingValues(horizontal = 16.dp, vertical = 14.dp),
            verticalArrangement = Arrangement.spacedBy(12.dp)
        ) {
            item {
                TmxSecondaryTopBar(
                    title = "Processing Queue",
                    subtitle = "${queueJobs.size} recorded job(s) • Sequential Queue & Integrity Logs",
                    onBack = onBack
                )
            }

            item {
                LiquidGlassCard {
                    Row(
                        modifier = Modifier.fillMaxWidth().padding(14.dp),
                        horizontalArrangement = Arrangement.spacedBy(8.dp)
                    ) {
                        Button(
                            onClick = onEnqueueCurrent,
                            enabled = selectedMedia != null,
                            modifier = Modifier.weight(1f).height(48.dp).testTag("enqueue_current_button")
                        ) {
                            Icon(Icons.Rounded.PlaylistAdd, contentDescription = null)
                            Spacer(Modifier.width(6.dp))
                            Text(selectedMedia?.let { "Queue ${it.displayName.take(14)}" } ?: "Select Media First")
                        }
                        OutlinedButton(
                            onClick = onCancelActive,
                            modifier = Modifier.height(48.dp)
                        ) {
                            Icon(Icons.Rounded.Cancel, contentDescription = null, tint = RoseError)
                            Spacer(Modifier.width(4.dp))
                            Text("Stop Active", color = RoseError)
                        }
                    }
                }
            }

            if (queueJobs.isEmpty()) {
                item {
                    LiquidGlassCard {
                        Text(
                            text = "No jobs in queue yet. Select media on Main/Media Lab and enqueue or run a processing job.",
                            style = MaterialTheme.typography.bodySmall,
                            color = MaterialTheme.colorScheme.onSurfaceVariant,
                            modifier = Modifier.padding(16.dp)
                        )
                    }
                }
            } else {
                items(queueJobs, key = { it.id }) { job ->
                    LiquidGlassCard(highlightActive = job.status == JobQueueStatus.RUNNING) {
                        Column(modifier = Modifier.padding(14.dp), verticalArrangement = Arrangement.spacedBy(6.dp)) {
                            Row(modifier = Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.SpaceBetween, verticalAlignment = Alignment.CenterVertically) {
                                Text(
                                    text = "[${job.id}] ${job.sourceName}",
                                    style = MaterialTheme.typography.titleSmall,
                                    color = SpecularWhite,
                                    maxLines = 1,
                                    overflow = TextOverflow.Ellipsis,
                                    modifier = Modifier.weight(1f)
                                )
                                Text(
                                    text = job.status.label,
                                    style = MaterialTheme.typography.labelSmall,
                                    color = when (job.status) {
                                        JobQueueStatus.COMPLETED -> EmeraldOk
                                        JobQueueStatus.FAILED -> RoseError
                                        JobQueueStatus.RUNNING -> accent.glow
                                        else -> AmberWarn
                                    }
                                )
                            }
                            Text(
                                text = "${job.operationType.label} → ${job.destinationLabel}",
                                style = MaterialTheme.typography.labelSmall,
                                color = MaterialTheme.colorScheme.onSurfaceVariant
                            )
                            if (job.status == JobQueueStatus.RUNNING) {
                                LinearProgressIndicator(progress = { job.progress }, modifier = Modifier.fillMaxWidth().height(6.dp))
                            }
                            job.failure?.let { fail ->
                                Text("${fail.errorCode.code}: ${fail.technicalExplanation}", style = MaterialTheme.typography.labelSmall, color = RoseError)
                            }
                            job.logs.lastOrNull()?.let { log ->
                                Text(log, style = MaterialTheme.typography.labelSmall, color = accent.glow)
                            }
                            Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                                if (job.status == JobQueueStatus.PENDING || job.status == JobQueueStatus.FAILED || job.status == JobQueueStatus.CANCELLED) {
                                    OutlinedButton(onClick = { onStartJob(job.id) }, modifier = Modifier.height(48.dp)) {
                                        Icon(Icons.Rounded.PlayArrow, contentDescription = null)
                                        Spacer(Modifier.width(4.dp))
                                        Text("Run")
                                    }
                                }
                                IconButton(onClick = { onMoveUp(job.id) }, modifier = Modifier.height(48.dp)) {
                                    Icon(Icons.Rounded.ArrowUpward, contentDescription = "Move priority up", tint = SpecularWhite)
                                }
                                IconButton(onClick = { onRemoveJob(job.id) }, modifier = Modifier.height(48.dp)) {
                                    Icon(Icons.Rounded.Delete, contentDescription = "Remove job", tint = RoseError)
                                }
                            }
                        }
                    }
                }
            }
        }
    }
}

@Composable
fun DiagnosticsScreen(
    diagnostics: List<DiagnosticTestResult>,
    recentFailures: List<TmxFailureDetail>,
    onBack: () -> Unit,
    onRunDiagnostics: () -> Unit
) {
    val accent = LocalTmxAccent.current
    Box(modifier = Modifier.fillMaxSize(), contentAlignment = Alignment.TopCenter) {
        LazyColumn(
            modifier = Modifier
                .fillMaxSize()
                .widthIn(max = 700.dp)
                .testTag("diagnostics_list"),
            contentPadding = PaddingValues(horizontal = 16.dp, vertical = 14.dp),
            verticalArrangement = Arrangement.spacedBy(12.dp)
        ) {
            item {
                TmxSecondaryTopBar(
                    title = "Diagnostics & Error Ledger",
                    subtitle = "On-Device Verification Checks & Structured TMX Failure History",
                    onBack = onBack
                )
            }
            item {
                LiquidGlassCard {
                    Column(modifier = Modifier.padding(16.dp), verticalArrangement = Arrangement.spacedBy(10.dp)) {
                        Row(modifier = Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.SpaceBetween, verticalAlignment = Alignment.CenterVertically) {
                            Text("System Verification Suite", style = MaterialTheme.typography.titleMedium, color = SpecularWhite)
                            Button(onClick = onRunDiagnostics, modifier = Modifier.height(48.dp).testTag("diag_run_suite_button")) {
                                Icon(Icons.Rounded.BugReport, contentDescription = null)
                                Spacer(Modifier.width(6.dp))
                                Text("Run Suite")
                            }
                        }
                        if (diagnostics.isEmpty()) {
                            Text(
                                text = "Run diagnostics to verify Android API guards, MediaCodec capabilities, SHA-256 NIST vector integrity, free storage threshold, and Firefox extension archive checksums.",
                                style = MaterialTheme.typography.bodySmall,
                                color = MaterialTheme.colorScheme.onSurfaceVariant
                            )
                        } else {
                            diagnostics.forEach { d ->
                                Row(horizontalArrangement = Arrangement.spacedBy(8.dp), verticalAlignment = Alignment.Top) {
                                    Icon(
                                        imageVector = if (d.passed) Icons.Rounded.CheckCircle else Icons.Rounded.Error,
                                        contentDescription = null,
                                        tint = if (d.passed) EmeraldOk else RoseError
                                    )
                                    Column {
                                        Text(d.name, style = MaterialTheme.typography.titleSmall, color = SpecularWhite)
                                        Text(d.detail, style = MaterialTheme.typography.labelSmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
                                    }
                                }
                            }
                        }
                    }
                }
            }
            item {
                LiquidGlassCard {
                    Column(modifier = Modifier.padding(16.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
                        Text("Recent Structured Failures (${recentFailures.size})", style = MaterialTheme.typography.titleMedium, color = SpecularWhite)
                        if (recentFailures.isEmpty()) {
                            Text("No recorded TMX failures in the current session.", style = MaterialTheme.typography.bodySmall, color = EmeraldOk)
                        } else {
                            recentFailures.forEach { fail ->
                                Column(verticalArrangement = Arrangement.spacedBy(2.dp)) {
                                    Text("[${fail.errorCode.code}] ${fail.operation} • ${fail.failedStage}", style = MaterialTheme.typography.titleSmall, color = RoseError)
                                    Text(fail.technicalExplanation, style = MaterialTheme.typography.labelSmall, color = SpecularWhite)
                                    Text("Fix: ${fail.suggestedAction}", style = MaterialTheme.typography.labelSmall, color = accent.glow)
                                }
                            }
                        }
                    }
                }
            }
        }
    }
}

@Composable
fun FileManagerScreen(
    files: List<WorkspaceFileEntry>,
    availableStorageMb: Long,
    onBack: () -> Unit,
    onRefresh: () -> Unit,
    onExportFileToUri: (String, android.net.Uri) -> Unit,
    onDeleteFile: (String) -> Unit,
    onClearTempCache: () -> Unit
) {
    val accent = LocalTmxAccent.current
    var pendingSavePath by remember { mutableStateOf<String?>(null) }

    val saveDocLauncher = rememberLauncherForActivityResult(
        contract = ActivityResultContracts.CreateDocument("*/*")
    ) { uri ->
        val path = pendingSavePath
        if (uri != null && path != null) {
            onExportFileToUri(path, uri)
        }
        pendingSavePath = null
    }

    Box(modifier = Modifier.fillMaxSize(), contentAlignment = Alignment.TopCenter) {
        LazyColumn(
            modifier = Modifier
                .fillMaxSize()
                .widthIn(max = 700.dp)
                .testTag("file_manager_list"),
            contentPadding = PaddingValues(horizontal = 16.dp, vertical = 14.dp),
            verticalArrangement = Arrangement.spacedBy(12.dp)
        ) {
            item {
                TmxSecondaryTopBar(
                    title = "Workspace File Manager",
                    subtitle = "$availableStorageMb MB free • Scoped App Storage (No Broad Storage Permissions)",
                    onBack = onBack
                )
            }
            item {
                LiquidGlassCard {
                    Row(
                        modifier = Modifier.fillMaxWidth().padding(14.dp),
                        horizontalArrangement = Arrangement.spacedBy(8.dp)
                    ) {
                        Button(onClick = onRefresh, modifier = Modifier.weight(1f).height(48.dp)) {
                            Icon(Icons.Rounded.Refresh, contentDescription = null)
                            Spacer(Modifier.width(6.dp))
                            Text("Refresh")
                        }
                        OutlinedButton(onClick = onClearTempCache, modifier = Modifier.weight(1f).height(48.dp)) {
                            Icon(Icons.Rounded.CleaningServices, contentDescription = null, tint = AmberWarn)
                            Spacer(Modifier.width(6.dp))
                            Text("Clear Temp Cache", color = AmberWarn)
                        }
                    }
                }
            }
            if (files.isEmpty()) {
                item {
                    LiquidGlassCard {
                        Row(modifier = Modifier.padding(16.dp), horizontalArrangement = Arrangement.spacedBy(8.dp), verticalAlignment = Alignment.CenterVertically) {
                            Icon(Icons.Rounded.Folder, contentDescription = null, tint = accent.glow)
                            Text("No generated outputs in workspace yet.", style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
                        }
                    }
                }
            } else {
                items(files, key = { it.absolutePath }) { entry ->
                    LiquidGlassCard {
                        Row(
                            modifier = Modifier.fillMaxWidth().padding(14.dp),
                            horizontalArrangement = Arrangement.SpaceBetween,
                            verticalAlignment = Alignment.CenterVertically
                        ) {
                            Column(modifier = Modifier.weight(1f)) {
                                Text(entry.name, style = MaterialTheme.typography.titleSmall, color = SpecularWhite, maxLines = 1, overflow = TextOverflow.Ellipsis)
                                Text(
                                    text = "${"%.2f".format(entry.sizeBytes / (1024.0 * 1024.0))} MB • ${if (entry.isTemporary) "Temp Cache" else "Output Master"}",
                                    style = MaterialTheme.typography.labelSmall,
                                    color = accent.glow
                                )
                            }
                            Row {
                                IconButton(
                                    onClick = {
                                        pendingSavePath = entry.absolutePath
                                        saveDocLauncher.launch(entry.name)
                                    },
                                    modifier = Modifier.height(48.dp)
                                ) {
                                    Icon(Icons.Rounded.SaveAlt, contentDescription = "Save via SAF", tint = SpecularWhite)
                                }
                                IconButton(
                                    onClick = { onDeleteFile(entry.absolutePath) },
                                    modifier = Modifier.height(48.dp)
                                ) {
                                    Icon(Icons.Rounded.Delete, contentDescription = "Delete workspace file", tint = RoseError)
                                }
                            }
                        }
                    }
                }
            }
        }
    }
}

@OptIn(ExperimentalLayoutApi::class)
@Composable
fun ImageLabScreen(
    detail: ImageInspectionDetail?,
    result: ImageConversionResult?,
    busy: Boolean,
    onBack: () -> Unit,
    onInspectImage: (android.net.Uri) -> Unit,
    onConvertImage: (ImageExportFormat, Int, Int?, Int?) -> Unit,
    onExportResultToUri: (String, android.net.Uri) -> Unit
) {
    val accent = LocalTmxAccent.current
    var selectedFormat by remember { mutableStateOf(ImageExportFormat.PNG) }
    var quality by remember { mutableFloatStateOf(95f) }
    var targetWidthText by remember { mutableStateOf("") }
    var targetHeightText by remember { mutableStateOf("") }

    val pickImageLauncher = rememberLauncherForActivityResult(
        contract = ActivityResultContracts.PickVisualMedia()
    ) { uri -> uri?.let(onInspectImage) }

    val saveImageLauncher = rememberLauncherForActivityResult(
        contract = ActivityResultContracts.CreateDocument(result?.format?.mimeType ?: "image/png")
    ) { uri ->
        if (uri != null && result != null) {
            onExportResultToUri(result.outputFilePath, uri)
        }
    }

    Box(modifier = Modifier.fillMaxSize(), contentAlignment = Alignment.TopCenter) {
        LazyColumn(
            modifier = Modifier
                .fillMaxSize()
                .widthIn(max = 700.dp)
                .testTag("image_lab_list"),
            contentPadding = PaddingValues(horizontal = 16.dp, vertical = 14.dp),
            verticalArrangement = Arrangement.spacedBy(12.dp)
        ) {
            item {
                TmxSecondaryTopBar(
                    title = "Image Processing Lab",
                    subtitle = "EXIF Inspector • PNG / WebP Lossless / WebP Lossy / JPEG • Resize",
                    onBack = onBack
                )
            }
            item {
                LiquidGlassCard {
                    Column(modifier = Modifier.padding(16.dp), verticalArrangement = Arrangement.spacedBy(10.dp)) {
                        Button(
                            onClick = { pickImageLauncher.launch(PickVisualMediaRequest(ActivityResultContracts.PickVisualMedia.ImageOnly)) },
                            enabled = !busy,
                            modifier = Modifier.fillMaxWidth().height(48.dp).testTag("imagelab_pick_button")
                        ) {
                            Icon(Icons.Rounded.Image, contentDescription = null)
                            Spacer(Modifier.width(6.dp))
                            Text(if (busy) "Working..." else "Pick Source Image")
                        }
                        if (detail != null) {
                            val exifLines = detail.exifSummary.entries.joinToString("\n") { "${it.key}: ${it.value}" }
                            Text(
                                text = "${detail.displayName} • ${detail.width}x${detail.height} • ${detail.mimeType}\nSize: ${detail.fileSizeBytes / 1024} KB • Color: ${detail.colorSpace}\nSHA-256: ${detail.sha256Hex.take(24)}...\n" +
                                    if (exifLines.isNotBlank()) "EXIF:\n$exifLines" else "EXIF: None recorded",
                                style = MaterialTheme.typography.labelSmall.copy(fontFamily = FontFamily.Monospace),
                                color = SpecularWhite
                            )
                        }
                    }
                }
            }
            item {
                LiquidGlassCard {
                    Column(modifier = Modifier.padding(16.dp), verticalArrangement = Arrangement.spacedBy(10.dp)) {
                        Text("Conversion & Resize Options", style = MaterialTheme.typography.titleMedium, color = SpecularWhite)
                        FlowRow(horizontalArrangement = Arrangement.spacedBy(8.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
                            ImageExportFormat.entries.forEach { fmt ->
                                SpringGlassPill(selected = selectedFormat == fmt, onClick = { selectedFormat = fmt }) {
                                    Text(fmt.label, style = MaterialTheme.typography.labelSmall)
                                }
                            }
                        }
                        if (!selectedFormat.supportsLossless) {
                            Text("Quality: ${quality.toInt()}%", style = MaterialTheme.typography.labelMedium, color = accent.glow)
                            Slider(value = quality, onValueChange = { quality = it }, valueRange = 40f..100f)
                        }
                        Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                            OutlinedTextField(
                                value = targetWidthText,
                                onValueChange = { targetWidthText = it.filter(Char::isDigit) },
                                label = { Text("Width (optional)") },
                                keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Number),
                                singleLine = true,
                                modifier = Modifier.weight(1f)
                            )
                            OutlinedTextField(
                                value = targetHeightText,
                                onValueChange = { targetHeightText = it.filter(Char::isDigit) },
                                label = { Text("Height (optional)") },
                                keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Number),
                                singleLine = true,
                                modifier = Modifier.weight(1f)
                            )
                        }
                        Button(
                            onClick = {
                                onConvertImage(
                                    selectedFormat,
                                    quality.toInt(),
                                    targetWidthText.toIntOrNull(),
                                    targetHeightText.toIntOrNull()
                                )
                            },
                            enabled = detail != null && !busy,
                            modifier = Modifier.fillMaxWidth().height(48.dp).testTag("imagelab_convert_button")
                        ) {
                            Text("Convert & Verify SHA-256")
                        }
                        if (result != null) {
                            Text(
                                text = "Converted: ${result.outputName} (${result.outputWidth}x${result.outputHeight})\nSize: ${result.sourceSizeBytes / 1024} KB → ${result.outputSizeBytes / 1024} KB in ${result.elapsedMs} ms\nSHA-256: ${result.sha256Hex.take(24)}...",
                                style = MaterialTheme.typography.labelSmall,
                                color = EmeraldOk
                            )
                            OutlinedButton(
                                onClick = { saveImageLauncher.launch(result.outputName) },
                                modifier = Modifier.fillMaxWidth().height(48.dp)
                            ) {
                                Icon(Icons.Rounded.SaveAlt, contentDescription = null)
                                Spacer(Modifier.width(6.dp))
                                Text("Save Converted Image")
                            }
                        }
                    }
                }
            }
        }
    }
}
