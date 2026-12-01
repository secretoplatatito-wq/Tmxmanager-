package com.example.ui.screens

import android.content.ClipData
import android.content.ClipboardManager
import android.content.Context
import android.content.Intent
import androidx.activity.compose.BackHandler
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.PickVisualMediaRequest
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
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.rounded.ArrowBack
import androidx.compose.material.icons.rounded.Cancel
import androidx.compose.material.icons.rounded.CloudUpload
import androidx.compose.material.icons.rounded.ContentCopy
import androidx.compose.material.icons.rounded.Download
import androidx.compose.material.icons.rounded.HdrOn
import androidx.compose.material.icons.rounded.Memory
import androidx.compose.material.icons.rounded.QrCode2
import androidx.compose.material.icons.rounded.Refresh
import androidx.compose.material.icons.rounded.Share
import androidx.compose.material.icons.rounded.Verified
import androidx.compose.material.icons.rounded.VideoFile
import androidx.compose.material.icons.rounded.WarningAmber
import androidx.compose.material3.Button
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.LinearProgressIndicator
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Switch
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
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
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import com.example.engine.ExtensionPackager
import com.example.engine.LocalhostBridgeUiState
import com.example.model.CodecAccelerationType
import com.example.model.DeviceHardwareProfile
import com.example.model.HdrComparisonResult
import com.example.model.HdrMetadataStatus
import com.example.model.MediaInputKind
import com.example.model.MediaInspectionResult
import com.example.model.PlannedChangeSummary
import com.example.model.TmxHqCompatibilityReport
import com.example.model.TranscodeConfig
import com.example.model.TranscodeJobState
import com.example.model.UploadPlatformProfile
import com.example.model.UploadSessionStatus
import com.example.model.UploadTransferState
import com.example.ui.components.LiquidGlassCard
import com.example.ui.components.SpringGlassPill
import com.example.ui.theme.AmberWarn
import com.example.ui.theme.EmeraldOk
import com.example.ui.theme.LocalTmxAccent
import com.example.ui.theme.RoseError
import com.example.ui.theme.SpecularWhite
import kotlinx.coroutines.launch

@Composable
fun TmxSecondaryTopBar(
    title: String,
    subtitle: String,
    onBack: () -> Unit,
    modifier: Modifier = Modifier
) {
    BackHandler { onBack() }
    val accent = LocalTmxAccent.current
    LiquidGlassCard(modifier = modifier, cornerRadius = 18.dp) {
        Row(
            modifier = Modifier
                .fillMaxWidth()
                .padding(horizontal = 8.dp, vertical = 6.dp),
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(8.dp)
        ) {
            IconButton(
                onClick = onBack,
                modifier = Modifier
                    .size(48.dp)
                    .testTag("secondary_back_button")
            ) {
                Icon(
                    imageVector = Icons.AutoMirrored.Rounded.ArrowBack,
                    contentDescription = "Navigate back",
                    tint = SpecularWhite
                )
            }
            Column(modifier = Modifier.weight(1f)) {
                Text(title, style = MaterialTheme.typography.titleMedium, color = SpecularWhite, maxLines = 1, overflow = TextOverflow.Ellipsis)
                Text(subtitle, style = MaterialTheme.typography.labelSmall, color = accent.glow, maxLines = 1, overflow = TextOverflow.Ellipsis)
            }
        }
    }
}

internal fun copyTextToClipboard(context: Context, label: String, text: String) {
    val cb = context.getSystemService(Context.CLIPBOARD_SERVICE) as? ClipboardManager ?: return
    cb.setPrimaryClip(ClipData.newPlainText(label, text))
}

@OptIn(ExperimentalLayoutApi::class)
@Composable
fun MediaLabScreen(
    selectedMedia: MediaInspectionResult?,
    selectedProfile: UploadPlatformProfile,
    compatibilityReport: TmxHqCompatibilityReport?,
    plannedChanges: PlannedChangeSummary,
    preferRemuxCopy: Boolean,
    onBack: () -> Unit,
    onInspectMedia: (android.net.Uri, MediaInputKind?) -> Unit,
    onSelectPlatformProfile: (UploadPlatformProfile) -> Unit,
    onToggleRemuxCopy: (Boolean) -> Unit
) {
    val context = LocalContext.current
    val accent = LocalTmxAccent.current
    var copyFeedback by remember { mutableStateOf<String?>(null) }

    val pickVideoLauncher = rememberLauncherForActivityResult(
        contract = ActivityResultContracts.PickVisualMedia()
    ) { uri -> uri?.let { onInspectMedia(it, MediaInputKind.VIDEO) } }

    val openAnyLauncher = rememberLauncherForActivityResult(
        contract = ActivityResultContracts.OpenDocument()
    ) { uri -> uri?.let { onInspectMedia(it, null) } }

    Box(modifier = Modifier.fillMaxSize(), contentAlignment = Alignment.TopCenter) {
        LazyColumn(
            modifier = Modifier
                .fillMaxSize()
                .widthIn(max = 700.dp)
                .testTag("media_lab_list"),
            contentPadding = PaddingValues(horizontal = 16.dp, vertical = 14.dp),
            verticalArrangement = Arrangement.spacedBy(14.dp)
        ) {
            item {
                TmxSecondaryTopBar(
                    title = "Media Laboratory",
                    subtitle = "ISOBMFF/EBML Binary Atoms • Codec Profiles • Compatibility",
                    onBack = onBack
                )
            }

            item {
                LiquidGlassCard {
                    Column(modifier = Modifier.padding(16.dp), verticalArrangement = Arrangement.spacedBy(10.dp)) {
                        Text("Inspect Source Container", style = MaterialTheme.typography.titleMedium, color = SpecularWhite)
                        Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                            Button(
                                onClick = { pickVideoLauncher.launch(PickVisualMediaRequest(ActivityResultContracts.PickVisualMedia.VideoOnly)) },
                                modifier = Modifier.weight(1f).height(48.dp)
                            ) {
                                Icon(Icons.Rounded.VideoFile, contentDescription = null)
                                Spacer(Modifier.width(6.dp))
                                Text("Pick Video")
                            }
                            OutlinedButton(
                                onClick = { openAnyLauncher.launch(arrayOf("video/*", "image/*", "application/octet-stream")) },
                                modifier = Modifier.weight(1f).height(48.dp)
                            ) {
                                Text("Browse SAF")
                            }
                        }

                        if (selectedMedia != null) {
                            val parsed = selectedMedia.parsedContainer
                            Text(
                                text = buildString {
                                    appendLine("File       : ${selectedMedia.displayName} (${"%.2f".format(selectedMedia.fileSizeBytes / (1024.0 * 1024.0))} MB)")
                                    appendLine("Container  : ${selectedMedia.containerFormat ?: parsed?.containerFormat ?: "Unavailable"} (brand: ${parsed?.majorBrand ?: "N/A"})")
                                    appendLine("Resolution : ${selectedMedia.width}x${selectedMedia.height} • FPS: ${selectedMedia.fps ?: parsed?.fps ?: "Unavailable"}")
                                    appendLine("Video      : ${selectedMedia.videoCodec ?: "Unavailable"} • Profile: ${selectedMedia.videoProfile ?: parsed?.videoProfile ?: "Unavailable"}")
                                    appendLine("Color/HDR  : ${selectedMedia.bitDepth ?: parsed?.bitDepth ?: 8}-bit • ${selectedMedia.chromaSubsampling ?: "4:2:0"} • ${selectedMedia.hdrFormat ?: "SDR"}")
                                    appendLine("Audio      : ${selectedMedia.audioCodec ?: "None"} • ${selectedMedia.audioSampleRateHz ?: 0} Hz • ${selectedMedia.audioChannels ?: 0} ch")
                                    appendLine("GOP / Keys : Keyframes=${parsed?.keyframeCount ?: "N/A"} • Avg GOP=${parsed?.avgGopFrames ?: "N/A"}")
                                    append("SHA-256    : ${selectedMedia.sha256Hex}")
                                },
                                style = MaterialTheme.typography.labelSmall.copy(fontFamily = FontFamily.Monospace),
                                color = SpecularWhite
                            )
                        } else {
                            Text(
                                text = "Select a local video or image to inspect binary boxes (ftyp, hvcC, avcC, dvcC, colr, clli, mdcv) and full SHA-256.",
                                style = MaterialTheme.typography.bodySmall,
                                color = MaterialTheme.colorScheme.onSurfaceVariant
                            )
                        }
                    }
                }
            }

            item {
                LiquidGlassCard {
                    Column(modifier = Modifier.padding(16.dp), verticalArrangement = Arrangement.spacedBy(10.dp)) {
                        Row(
                            modifier = Modifier.fillMaxWidth(),
                            horizontalArrangement = Arrangement.SpaceBetween,
                            verticalAlignment = Alignment.CenterVertically
                        ) {
                            Column(modifier = Modifier.weight(1f).padding(end = 8.dp)) {
                                Text("Lossless Stream Copy (Remux Preference)", style = MaterialTheme.typography.titleSmall, color = SpecularWhite)
                                Text(
                                    text = plannedChanges.plannedSummary,
                                    style = MaterialTheme.typography.bodySmall,
                                    color = if (plannedChanges.isLosslessVideo) EmeraldOk else AmberWarn
                                )
                            }
                            Switch(checked = preferRemuxCopy, onCheckedChange = onToggleRemuxCopy)
                        }
                        plannedChanges.hdrRiskWarning?.let { warn ->
                            Text(warn, style = MaterialTheme.typography.labelSmall, color = AmberWarn)
                        }
                    }
                }
            }

            item {
                LiquidGlassCard {
                    Column(modifier = Modifier.padding(16.dp), verticalArrangement = Arrangement.spacedBy(10.dp)) {
                        Text("Target Platform Compatibility", style = MaterialTheme.typography.titleMedium, color = SpecularWhite)
                        FlowRow(horizontalArrangement = Arrangement.spacedBy(8.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
                            UploadPlatformProfile.entries.forEach { profile ->
                                SpringGlassPill(
                                    selected = selectedProfile == profile,
                                    onClick = { onSelectPlatformProfile(profile) }
                                ) {
                                    Text(
                                        text = if (profile.isVerifiedSpec) profile.title else "${profile.title} (Unverified)",
                                        style = MaterialTheme.typography.labelSmall
                                    )
                                }
                            }
                        }

                        Text(
                            text = selectedProfile.verifiedNote,
                            style = MaterialTheme.typography.bodySmall,
                            color = MaterialTheme.colorScheme.onSurfaceVariant
                        )

                        if (compatibilityReport != null) {
                            Box(
                                modifier = Modifier
                                    .fillMaxWidth()
                                    .clip(RoundedCornerShape(14.dp))
                                    .background(Color.Black.copy(alpha = 0.5f))
                                    .padding(12.dp)
                            ) {
                                Text(
                                    text = compatibilityReport.formattedTextReport,
                                    style = MaterialTheme.typography.labelSmall.copy(fontFamily = FontFamily.Monospace),
                                    color = accent.glow
                                )
                            }
                            OutlinedButton(
                                onClick = {
                                    copyTextToClipboard(context, "TMX Compatibility Report", compatibilityReport.formattedTextReport)
                                    copyFeedback = "Copied TMX HQ Compatibility Report."
                                },
                                modifier = Modifier.height(48.dp)
                            ) {
                                Icon(Icons.Rounded.ContentCopy, contentDescription = null)
                                Spacer(Modifier.width(6.dp))
                                Text("Copy Compatibility Report")
                            }
                            copyFeedback?.let {
                                Text(it, style = MaterialTheme.typography.labelSmall, color = EmeraldOk)
                            }
                        }
                    }
                }
            }

            val atoms = selectedMedia?.parsedContainer?.atoms.orEmpty()
            if (atoms.isNotEmpty()) {
                item {
                    LiquidGlassCard {
                        Column(modifier = Modifier.padding(16.dp), verticalArrangement = Arrangement.spacedBy(6.dp)) {
                            Text("Parsed Container Atom Tree (${atoms.size} boxes)", style = MaterialTheme.typography.titleMedium, color = SpecularWhite)
                            val treeText = atoms.take(40).joinToString("\n") { atom ->
                                "${"  ".repeat(atom.depth)}${atom.type} @ 0x${atom.offset.toString(16)} (${atom.size} B)"
                            }
                            Text(treeText, style = MaterialTheme.typography.labelSmall.copy(fontFamily = FontFamily.Monospace), color = SpecularWhite)
                        }
                    }
                }
            }
        }
    }
}

@Composable
fun TikTokBridgeScreen(
    selectedMedia: MediaInspectionResult?,
    jobState: TranscodeJobState,
    uploadStatus: UploadSessionStatus,
    pairingJson: String?,
    localhostBridgeState: LocalhostBridgeUiState,
    extensionHashInfo: String,
    statusMessage: String?,
    onBack: () -> Unit,
    onStartLocalhostBridge: () -> Unit,
    onStopLocalhostBridge: () -> Unit,
    onRotateLocalhostToken: () -> Unit,
    onStartUpload: (String, Int) -> Unit,
    onCancelUpload: () -> Unit,
    onExportExtension: (String, android.net.Uri) -> Unit,
    onBuildShareIntent: suspend (String) -> Intent,
    onClearStatus: () -> Unit
) {
    val context = LocalContext.current
    val scope = rememberCoroutineScope()
    val accent = LocalTmxAccent.current
    var uploadUrl by remember { mutableStateOf("") }
    var chunkSizeMb by remember { mutableIntStateOf(10) }
    var pairingFeedback by remember { mutableStateOf<String?>(null) }

    val savePairingLauncher = rememberLauncherForActivityResult(
        contract = ActivityResultContracts.CreateDocument("application/json")
    ) { uri ->
        if (uri != null && pairingJson != null) {
            runCatching {
                context.contentResolver.openOutputStream(uri)?.use { out ->
                    out.write(pairingJson.toByteArray(Charsets.UTF_8))
                }
                pairingFeedback = "Saved TMX handoff JSON for Firefox Bridge."
            }.onFailure {
                pairingFeedback = "Failed to save JSON: ${it.localizedMessage}"
            }
        }
    }

    val saveXpiLauncher = rememberLauncherForActivityResult(
        contract = ActivityResultContracts.CreateDocument("application/x-xpinstall")
    ) { uri -> uri?.let { onExportExtension(ExtensionPackager.XPI_ASSET_NAME, it) } }

    val completedReport = (jobState as? TranscodeJobState.Completed)?.report

    Box(modifier = Modifier.fillMaxSize(), contentAlignment = Alignment.TopCenter) {
        LazyColumn(
            modifier = Modifier
                .fillMaxSize()
                .widthIn(max = 700.dp)
                .testTag("tiktok_bridge_list"),
            contentPadding = PaddingValues(horizontal = 16.dp, vertical = 14.dp),
            verticalArrangement = Arrangement.spacedBy(14.dp)
        ) {
            item {
                TmxSecondaryTopBar(
                    title = "TikTok HQ Bridge",
                    subtitle = "Authorized Chunked Transfer • 4-Stage Report • Firefox Handoff",
                    onBack = onBack
                )
            }

            item {
                LiquidGlassCard {
                    Column(modifier = Modifier.padding(16.dp), verticalArrangement = Arrangement.spacedBy(10.dp)) {
                        Row(
                            modifier = Modifier.fillMaxWidth(),
                            horizontalArrangement = Arrangement.SpaceBetween,
                            verticalAlignment = Alignment.CenterVertically
                        ) {
                            Text(
                                text = "Localhost Bridge Server (127.0.0.1)",
                                style = MaterialTheme.typography.titleMedium,
                                color = SpecularWhite,
                                modifier = Modifier.weight(1f)
                            )
                            Text(
                                text = if (localhostBridgeState.running) "LIVE :${localhostBridgeState.port}" else "STOPPED",
                                style = MaterialTheme.typography.labelSmall.copy(fontWeight = FontWeight.Bold),
                                color = if (localhostBridgeState.running) EmeraldOk else AmberWarn
                            )
                        }
                        Text(
                            text = "Host a loopback HTTP bridge inside TMXManager so you can copy the localhost URL and paste it into the browser extension (Chrome, Lemur, Firefox) to pull prepared 1080p/4K files directly with Range streaming and receive /tiktokstudio/content scan feedback.",
                            style = MaterialTheme.typography.bodySmall,
                            color = MaterialTheme.colorScheme.onSurfaceVariant
                        )

                        if (localhostBridgeState.running && localhostBridgeState.pairingUrl != null) {
                            Box(
                                modifier = Modifier
                                    .fillMaxWidth()
                                    .clip(RoundedCornerShape(12.dp))
                                    .background(Color.Black.copy(alpha = 0.55f))
                                    .padding(12.dp)
                            ) {
                                Text(
                                    text = localhostBridgeState.pairingUrl,
                                    style = MaterialTheme.typography.labelSmall.copy(fontFamily = FontFamily.Monospace),
                                    color = accent.glow,
                                    modifier = Modifier.testTag("localhost_pairing_url_text")
                                )
                            }
                            Text(
                                text = "Token: ${localhostBridgeState.sessionTokenPreview ?: "—"} • Requests: ${localhostBridgeState.requestsServed} • Streamed: ${localhostBridgeState.bytesStreamed / 1024} KB • ${localhostBridgeState.lastClientStatus}",
                                style = MaterialTheme.typography.labelSmall,
                                color = SpecularWhite
                            )
                        } else {
                            Text(
                                text = localhostBridgeState.lastClientStatus,
                                style = MaterialTheme.typography.labelSmall,
                                color = MaterialTheme.colorScheme.onSurfaceVariant
                            )
                        }

                        Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                            Button(
                                onClick = {
                                    if (localhostBridgeState.running) onStopLocalhostBridge() else onStartLocalhostBridge()
                                },
                                modifier = Modifier
                                    .weight(1f)
                                    .height(48.dp)
                                    .testTag("toggle_localhost_bridge_button")
                            ) {
                                Text(if (localhostBridgeState.running) "Stop Server" else "Start Localhost")
                            }
                            OutlinedButton(
                                onClick = {
                                    localhostBridgeState.pairingUrl?.let { url ->
                                        copyTextToClipboard(context, "TMX Localhost Bridge URL", url)
                                        pairingFeedback = "Copied localhost bridge URL. Paste it into the TMX browser extension."
                                    }
                                },
                                enabled = localhostBridgeState.running && localhostBridgeState.pairingUrl != null,
                                modifier = Modifier
                                    .weight(1f)
                                    .height(48.dp)
                                    .testTag("copy_localhost_url_button")
                            ) {
                                Icon(Icons.Rounded.ContentCopy, contentDescription = null)
                                Spacer(Modifier.width(4.dp))
                                Text("Copy URL")
                            }
                        }

                        if (localhostBridgeState.running) {
                            OutlinedButton(
                                onClick = onRotateLocalhostToken,
                                modifier = Modifier
                                    .fillMaxWidth()
                                    .height(48.dp)
                                    .testTag("rotate_localhost_token_button")
                            ) {
                                Icon(Icons.Rounded.Refresh, contentDescription = null)
                                Spacer(Modifier.width(6.dp))
                                Text("Rotate Session Token")
                            }
                        }

                        if (localhostBridgeState.feedbackHistory.isNotEmpty()) {
                            Text("Latest Extension Feedback", style = MaterialTheme.typography.titleSmall, color = accent.glow)
                            localhostBridgeState.feedbackHistory.take(4).forEach { fb ->
                                val spec = buildString {
                                    append("[${fb.statusLabel}] ${fb.route}")
                                    if (fb.width != null && fb.height != null) append(" • ${fb.width}x${fb.height}")
                                    if (fb.fps != null) append(" @ ${fb.fps.toInt()}fps")
                                    append(" — ${fb.message}")
                                }
                                Text(
                                    text = spec,
                                    style = MaterialTheme.typography.labelSmall.copy(fontFamily = FontFamily.Monospace),
                                    color = if (fb.statusLabel.contains("720", ignoreCase = true) || fb.statusLabel.contains("LOW", ignoreCase = true)) AmberWarn else EmeraldOk
                                )
                            }
                        }
                    }
                }
            }

            item {
                LiquidGlassCard {
                    Column(modifier = Modifier.padding(16.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
                        Text("Honest Platform & Integrity Guarantees", style = MaterialTheme.typography.titleMedium, color = SpecularWhite)
                        Text(
                            text = "• Local Byte Integrity: Original media bytes remain untouched and SHA-256 verified.\n• Server Notice: TikTok performs server-side transcoding after upload; TMXManager never claims to disable remote server compression.",
                            style = MaterialTheme.typography.bodySmall,
                            color = MaterialTheme.colorScheme.onSurfaceVariant
                        )
                        val stageA = selectedMedia?.let { "${it.width}x${it.height} • ${it.videoCodec ?: it.mimeType} • ${it.sha256Hex.take(12)}..." } ?: "Not selected"
                        val stageB = completedReport?.let { "${it.outputWidth}x${it.outputHeight} @ ${it.outputFps} FPS • ${it.sha256Hex.take(12)}..." } ?: "Using original file directly"
                        val stageC = if (uploadStatus.verifiedCompletion) "Confirmed HTTP completion (${uploadStatus.bytesTransferred} B)" else uploadStatus.state.name
                        val stageD = localhostBridgeState.feedbackHistory.firstOrNull { it.width != null && it.height != null }?.let { fb ->
                            "${fb.width}x${fb.height} (${fb.statusLabel})"
                        } ?: "Inspect on /tiktokstudio/content with extension"
                        Text(
                            text = "A. Original   : $stageA\nB. Prepared   : $stageB\nC. Transferred: $stageC\nD. Published  : $stageD",
                            style = MaterialTheme.typography.labelSmall.copy(fontFamily = FontFamily.Monospace),
                            color = SpecularWhite
                        )
                    }
                }
            }

            item {
                LiquidGlassCard {
                    Column(modifier = Modifier.padding(16.dp), verticalArrangement = Arrangement.spacedBy(10.dp)) {
                        Text("Authorized HTTPS Chunked Upload", style = MaterialTheme.typography.titleMedium, color = SpecularWhite)
                        OutlinedTextField(
                            value = uploadUrl,
                            onValueChange = { uploadUrl = it },
                            label = { Text("Authorized HTTPS Upload URL (Content Posting API)") },
                            singleLine = true,
                            modifier = Modifier.fillMaxWidth().testTag("upload_url_input")
                        )
                        Row(horizontalArrangement = Arrangement.spacedBy(8.dp), verticalAlignment = Alignment.CenterVertically) {
                            Text("Chunk:", style = MaterialTheme.typography.labelMedium, color = SpecularWhite)
                            listOf(5, 10, 16, 32).forEach { mb ->
                                SpringGlassPill(selected = chunkSizeMb == mb, onClick = { chunkSizeMb = mb }) {
                                    Text("${mb}M", style = MaterialTheme.typography.labelSmall)
                                }
                            }
                        }

                        val isTransferring = uploadStatus.state == UploadTransferState.TRANSFERRING
                        val progressFrac = if (uploadStatus.totalBytes > 0) {
                            (uploadStatus.bytesTransferred.toFloat() / uploadStatus.totalBytes.toFloat()).coerceIn(0f, 1f)
                        } else 0f

                        if (isTransferring || uploadStatus.bytesTransferred > 0L) {
                            LinearProgressIndicator(progress = { progressFrac }, modifier = Modifier.fillMaxWidth().height(8.dp))
                        }

                        Text(
                            text = "${uploadStatus.state.name}: ${uploadStatus.detailMessage}",
                            style = MaterialTheme.typography.labelSmall,
                            color = when (uploadStatus.state) {
                                UploadTransferState.COMPLETED -> EmeraldOk
                                UploadTransferState.FAILED -> RoseError
                                else -> accent.glow
                            }
                        )

                        Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                            Button(
                                onClick = { onStartUpload(uploadUrl, chunkSizeMb) },
                                enabled = selectedMedia != null && uploadUrl.startsWith("https://") && !isTransferring,
                                modifier = Modifier.weight(1f).height(48.dp).testTag("start_chunk_upload_button")
                            ) {
                                Icon(Icons.Rounded.CloudUpload, contentDescription = null)
                                Spacer(Modifier.width(6.dp))
                                Text("Upload Chunks")
                            }
                            if (isTransferring) {
                                OutlinedButton(
                                    onClick = onCancelUpload,
                                    modifier = Modifier.height(48.dp)
                                ) {
                                    Icon(Icons.Rounded.Cancel, contentDescription = null, tint = RoseError)
                                    Spacer(Modifier.width(4.dp))
                                    Text("Cancel", color = RoseError)
                                }
                            }
                        }
                    }
                }
            }

            item {
                LiquidGlassCard {
                    Column(modifier = Modifier.padding(16.dp), verticalArrangement = Arrangement.spacedBy(10.dp)) {
                        Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                            Icon(Icons.Rounded.QrCode2, contentDescription = null, tint = accent.glow)
                            Text("Android → Firefox Handoff Manifest & .XPI", style = MaterialTheme.typography.titleMedium, color = SpecularWhite)
                        }
                        Text("Archive: $extensionHashInfo", style = MaterialTheme.typography.labelSmall, color = accent.glow)
                        Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                            Button(
                                onClick = {
                                    if (pairingJson != null) {
                                        copyTextToClipboard(context, "TMX Handoff JSON", pairingJson)
                                        pairingFeedback = "Copied Android→Firefox handoff JSON."
                                    }
                                },
                                enabled = pairingJson != null,
                                modifier = Modifier.weight(1f).height(48.dp)
                            ) {
                                Icon(Icons.Rounded.ContentCopy, contentDescription = null)
                                Spacer(Modifier.width(4.dp))
                                Text("Copy Handoff")
                            }
                            OutlinedButton(
                                onClick = { savePairingLauncher.launch("tmx-handoff-pairing.json") },
                                enabled = pairingJson != null,
                                modifier = Modifier.weight(1f).height(48.dp)
                            ) {
                                Text("Save JSON")
                            }
                        }
                        Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                            OutlinedButton(
                                onClick = { saveXpiLauncher.launch(ExtensionPackager.XPI_ASSET_NAME) },
                                modifier = Modifier.weight(1f).height(48.dp)
                            ) {
                                Icon(Icons.Rounded.Download, contentDescription = null)
                                Spacer(Modifier.width(4.dp))
                                Text("Save .XPI")
                            }
                            OutlinedButton(
                                onClick = {
                                    scope.launch {
                                        val share = onBuildShareIntent(ExtensionPackager.XPI_ASSET_NAME)
                                        context.startActivity(Intent.createChooser(share, "Share TMX TikTok HQ Bridge"))
                                    }
                                },
                                modifier = Modifier.weight(1f).height(48.dp)
                            ) {
                                Icon(Icons.Rounded.Share, contentDescription = null)
                                Spacer(Modifier.width(4.dp))
                                Text("Share .XPI")
                            }
                        }
                        pairingFeedback?.let { Text(it, style = MaterialTheme.typography.labelSmall, color = EmeraldOk) }
                        statusMessage?.let { msg ->
                            Row(modifier = Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.SpaceBetween, verticalAlignment = Alignment.CenterVertically) {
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

@Composable
fun HardwareIntelligenceScreen(
    hardwareProfile: DeviceHardwareProfile,
    onRefresh: () -> Unit,
    onBack: () -> Unit
) {
    val accent = LocalTmxAccent.current
    Box(modifier = Modifier.fillMaxSize(), contentAlignment = Alignment.TopCenter) {
        LazyColumn(
            modifier = Modifier
                .fillMaxSize()
                .widthIn(max = 700.dp)
                .testTag("hardware_intel_list"),
            contentPadding = PaddingValues(horizontal = 16.dp, vertical = 14.dp),
            verticalArrangement = Arrangement.spacedBy(14.dp)
        ) {
            item {
                TmxSecondaryTopBar(
                    title = "Hardware Intelligence",
                    subtitle = "Verified Android Hardware, GLES, Storage & Thermal Telemetry",
                    onBack = onBack
                )
            }
            item {
                LiquidGlassCard {
                    Column(modifier = Modifier.padding(16.dp), verticalArrangement = Arrangement.spacedBy(10.dp)) {
                        Row(modifier = Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.SpaceBetween, verticalAlignment = Alignment.CenterVertically) {
                            Row(horizontalArrangement = Arrangement.spacedBy(8.dp), verticalAlignment = Alignment.CenterVertically) {
                                Icon(Icons.Rounded.Memory, contentDescription = null, tint = accent.glow)
                                Text("System & SoC Telemetry", style = MaterialTheme.typography.titleMedium, color = SpecularWhite)
                            }
                            OutlinedButton(onClick = onRefresh, modifier = Modifier.height(48.dp)) {
                                Icon(Icons.Rounded.Refresh, contentDescription = "Refresh telemetry")
                            }
                        }
                        Text(
                            text = buildString {
                                appendLine("Android OS       : ${hardwareProfile.androidVersion} (API ${hardwareProfile.sdkInt})")
                                appendLine("SoC / Board      : ${hardwareProfile.socModel}")
                                appendLine("CPU Cores / ABIs : ${hardwareProfile.cpuCores} cores (${hardwareProfile.cpuAbis.joinToString()})")
                                appendLine("GPU Renderer     : ${hardwareProfile.gpuRenderer} (${hardwareProfile.gpuVendor})")
                                appendLine("OpenGL ES        : ${hardwareProfile.glesVersion} (${hardwareProfile.glesExtensionsCount} extensions)")
                                appendLine("System RAM       : ${hardwareProfile.availableRamMb} MB free / ${hardwareProfile.totalRamMb} MB total")
                                appendLine("Internal Storage : ${hardwareProfile.availableStorageMb} MB free / ${hardwareProfile.totalStorageMb} MB total")
                                appendLine("Battery          : ${hardwareProfile.batteryPercent?.let { "$it%" } ?: "Unavailable"} (Charging: ${hardwareProfile.batteryCharging})")
                                appendLine("Thermal Status   : ${hardwareProfile.thermalStatusLabel} (Code ${hardwareProfile.thermalStatusCode})")
                                appendLine("Display HDR      : ${hardwareProfile.displayHdrTypes.ifEmpty { listOf("SDR Only") }.joinToString()}")
                                appendLine("NNAPI Available  : ${hardwareProfile.nnapiAvailable}")
                                appendLine("Encoders / Dec   : ${hardwareProfile.hardwareEncodersCount} HW / ${hardwareProfile.softwareEncodersCount} SW Encoders • ${hardwareProfile.hardwareDecodersCount} HW Decoders")
                                append("External Bridges : Termux=${hardwareProfile.termuxInstalled} • Shizuku=${hardwareProfile.shizukuInstalled} • Firefox=${hardwareProfile.firefoxInstalled}")
                            },
                            style = MaterialTheme.typography.labelSmall.copy(fontFamily = FontFamily.Monospace),
                            color = SpecularWhite
                        )
                    }
                }
            }
            item {
                LiquidGlassCard {
                    Column(modifier = Modifier.padding(16.dp), verticalArrangement = Arrangement.spacedBy(6.dp)) {
                        Text("Restricted OS Metrics (Not Fabricated)", style = MaterialTheme.typography.titleSmall, color = AmberWarn)
                        Text(
                            text = "• Real-time per-core CPU MHz, GPU utilization %, and NPU utilization % are UNAVAILABLE inside standard unprivileged Android app sandboxes.\n• Root/Shizuku is never assumed active unless explicitly authorized.",
                            style = MaterialTheme.typography.bodySmall,
                            color = MaterialTheme.colorScheme.onSurfaceVariant
                        )
                    }
                }
            }
        }
    }
}

@OptIn(ExperimentalLayoutApi::class)
@Composable
fun CodecLaboratoryScreen(
    hardwareProfile: DeviceHardwareProfile,
    onBack: () -> Unit
) {
    val accent = LocalTmxAccent.current
    var showEncodersOnly by remember { mutableStateOf(true) }
    var accelFilter by remember { mutableStateOf<CodecAccelerationType?>(null) }

    val filtered = remember(hardwareProfile.codecs, showEncodersOnly, accelFilter) {
        hardwareProfile.codecs.filter { c ->
            (!showEncodersOnly || c.isEncoder) &&
                (accelFilter == null || c.accelerationType == accelFilter)
        }
    }

    Box(modifier = Modifier.fillMaxSize(), contentAlignment = Alignment.TopCenter) {
        LazyColumn(
            modifier = Modifier
                .fillMaxSize()
                .widthIn(max = 700.dp)
                .testTag("codec_lab_list"),
            contentPadding = PaddingValues(horizontal = 16.dp, vertical = 14.dp),
            verticalArrangement = Arrangement.spacedBy(12.dp)
        ) {
            item {
                TmxSecondaryTopBar(
                    title = "Codec Laboratory",
                    subtitle = "MediaCodecList (${hardwareProfile.codecs.size} detected components)",
                    onBack = onBack
                )
            }
            item {
                LiquidGlassCard {
                    Column(modifier = Modifier.padding(14.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
                        FlowRow(horizontalArrangement = Arrangement.spacedBy(8.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
                            SpringGlassPill(selected = showEncodersOnly, onClick = { showEncodersOnly = !showEncodersOnly }) {
                                Text(if (showEncodersOnly) "Encoders Only" else "Encoders + Decoders", style = MaterialTheme.typography.labelSmall)
                            }
                            SpringGlassPill(selected = accelFilter == null, onClick = { accelFilter = null }) {
                                Text("All", style = MaterialTheme.typography.labelSmall)
                            }
                            SpringGlassPill(selected = accelFilter == CodecAccelerationType.HARDWARE, onClick = { accelFilter = CodecAccelerationType.HARDWARE }) {
                                Text("Hardware", style = MaterialTheme.typography.labelSmall)
                            }
                            SpringGlassPill(selected = accelFilter == CodecAccelerationType.SOFTWARE, onClick = { accelFilter = CodecAccelerationType.SOFTWARE }) {
                                Text("Software", style = MaterialTheme.typography.labelSmall)
                            }
                        }
                    }
                }
            }
            items(filtered, key = { "${it.name}_${it.mimeType}_${it.isEncoder}" }) { codec ->
                LiquidGlassCard {
                    Column(modifier = Modifier.padding(14.dp), verticalArrangement = Arrangement.spacedBy(4.dp)) {
                        Row(modifier = Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.SpaceBetween, verticalAlignment = Alignment.CenterVertically) {
                            Text(codec.name, style = MaterialTheme.typography.titleSmall, color = SpecularWhite, modifier = Modifier.weight(1f), maxLines = 1, overflow = TextOverflow.Ellipsis)
                            Text(
                                text = "${codec.accelerationType.label.uppercase()} • ${if (codec.isEncoder) "ENC" else "DEC"}",
                                style = MaterialTheme.typography.labelSmall,
                                color = if (codec.isHardwareAccelerated) EmeraldOk else AmberWarn
                            )
                        }
                        Text(
                            text = "MIME: ${codec.mimeType} • Max: ${codec.maxWidth ?: "?"}x${codec.maxHeight ?: "?"} @ ${codec.maxFps ?: "?"} FPS • 10-bit HDR: ${codec.supports10BitHdr}",
                            style = MaterialTheme.typography.labelSmall,
                            color = accent.glow
                        )
                        if (codec.profileNames.isNotEmpty()) {
                            Text("Profiles: ${codec.profileNames.joinToString()}", style = MaterialTheme.typography.labelSmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
                        }
                        if (codec.colorFormatNames.isNotEmpty()) {
                            Text("Formats: ${codec.colorFormatNames.joinToString()}", style = MaterialTheme.typography.labelSmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
                        }
                        if (codec.selectionRationale.isNotBlank()) {
                            Text(codec.selectionRationale, style = MaterialTheme.typography.labelSmall, color = SpecularWhite)
                        }
                    }
                }
            }
        }
    }
}

@Composable
fun HdrLabScreen(
    selectedMedia: MediaInspectionResult?,
    config: TranscodeConfig,
    hdrComparison: HdrComparisonResult,
    hardwareProfile: DeviceHardwareProfile,
    onBack: () -> Unit
) {
    val accent = LocalTmxAccent.current
    Box(modifier = Modifier.fillMaxSize(), contentAlignment = Alignment.TopCenter) {
        LazyColumn(
            modifier = Modifier
                .fillMaxSize()
                .widthIn(max = 700.dp)
                .testTag("hdr_lab_list"),
            contentPadding = PaddingValues(horizontal = 16.dp, vertical = 14.dp),
            verticalArrangement = Arrangement.spacedBy(14.dp)
        ) {
            item {
                TmxSecondaryTopBar(
                    title = "HDR & Colorimetry Lab",
                    subtitle = "BT.2020 • SMPTE ST 2084 (PQ) • HLG • MaxCLL • ST.2086",
                    onBack = onBack
                )
            }
            item {
                LiquidGlassCard {
                    Column(modifier = Modifier.padding(16.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
                        Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                            Icon(Icons.Rounded.HdrOn, contentDescription = null, tint = accent.glow)
                            Text("Source vs Output Colorimetry", style = MaterialTheme.typography.titleMedium, color = SpecularWhite)
                        }
                        Text(
                            text = buildString {
                                appendLine("Status        : ${hdrComparison.metadataStatus.label}")
                                appendLine("Color Space   : ${hdrComparison.sourceColorSpace}  →  ${hdrComparison.outputColorSpace}")
                                appendLine("Transfer Func : ${hdrComparison.sourceTransfer}  →  ${hdrComparison.outputTransfer}")
                                appendLine("Bit Depth     : ${hdrComparison.sourceBitDepth}  →  ${hdrComparison.outputBitDepth}")
                                appendLine("Source Atoms  : MaxCLL=${selectedMedia?.maxCllNits ?: "N/A"} nits • MaxFALL=${selectedMedia?.maxFallNits ?: "N/A"} nits • DV=${selectedMedia?.dolbyVisionProfile ?: "None"}")
                                appendLine("Target Master : Peak=${config.peakNits} nits • MaxFALL=${config.maxFallNits} nits • Mode=${config.hdrMode.label}")
                                append("Device HW     : HEVC HDR10=${hardwareProfile.supportsHevcHdr10} • Dolby Vision=${hardwareProfile.supportsDolbyVision}")
                            },
                            style = MaterialTheme.typography.labelSmall.copy(fontFamily = FontFamily.Monospace),
                            color = SpecularWhite
                        )
                        hdrComparison.notes.forEach { note ->
                            Row(horizontalArrangement = Arrangement.spacedBy(6.dp), verticalAlignment = Alignment.Top) {
                                Icon(
                                    imageVector = if (hdrComparison.metadataStatus == HdrMetadataStatus.MODIFIED) Icons.Rounded.WarningAmber else Icons.Rounded.Verified,
                                    contentDescription = null,
                                    tint = if (hdrComparison.metadataStatus == HdrMetadataStatus.MODIFIED) AmberWarn else EmeraldOk,
                                    modifier = Modifier.size(16.dp)
                                )
                                Text(note, style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
                            }
                        }
                    }
                }
            }
            item {
                LiquidGlassCard {
                    Column(modifier = Modifier.padding(16.dp), verticalArrangement = Arrangement.spacedBy(6.dp)) {
                        Text("HDR Pipeline Limitations & Honesty Rule", style = MaterialTheme.typography.titleSmall, color = AmberWarn)
                        Text(
                            text = "• Android EGL14 standard RGBA8888 surfaces process 8-bit SDR frames.\n• When transcoding HDR sources on devices without a 10-bit EGL P010 + Dolby Vision hardware encoder, TMXManager never fabricates synthetic Dolby Vision RPU layers and warns before potential HDR-to-SDR tone conversion.\n• Use Lossless Stream Copy (Remux) whenever your goal is preserving original 10-bit HDR10/Dolby Vision atoms intact.",
                            style = MaterialTheme.typography.bodySmall,
                            color = MaterialTheme.colorScheme.onSurfaceVariant
                        )
                    }
                }
            }
        }
    }
}
