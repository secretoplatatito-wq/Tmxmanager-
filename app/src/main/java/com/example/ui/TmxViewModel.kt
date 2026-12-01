package com.example.ui

import android.app.Application
import android.content.Intent
import android.net.Uri
import androidx.lifecycle.AndroidViewModel
import androidx.lifecycle.viewModelScope
import com.example.data.AiAdvisorRepository
import com.example.data.OfflineLocalAdvisorRepository
import com.example.data.SettingsRepository
import com.example.engine.BridgeServerMediaSnapshot
import com.example.engine.CompatibilityAndHdrAnalyzer
import com.example.engine.DeviceCapabilityDetector
import com.example.engine.DiagnosticsRunner
import com.example.engine.ExtensionPackager
import com.example.engine.FfmpegCommandBuilder
import com.example.engine.ImageLabEngine
import com.example.engine.LocalTranscodeEngine
import com.example.engine.LocalhostBridgeServer
import com.example.engine.LocalhostBridgeUiState
import com.example.engine.MediaInspector
import com.example.engine.TmxTerminalEngine
import com.example.engine.UploadManagerEngine
import com.example.model.AppSettings
import com.example.model.AudioCodecType
import com.example.model.BitrateUnit
import com.example.model.ConfigValidationResult
import com.example.model.ContainerFormat
import com.example.model.DeviceHardwareProfile
import com.example.model.DiagnosticTestResult
import com.example.model.ExecutionMode
import com.example.model.HdrComparisonResult
import com.example.model.HdrMode
import com.example.model.ImageConversionResult
import com.example.model.ImageExportFormat
import com.example.model.ImageInspectionDetail
import com.example.model.JobQueueStatus
import com.example.model.MediaInputKind
import com.example.model.MediaInspectionResult
import com.example.model.PlannedChangeSummary
import com.example.model.ProcessingJobRecord
import com.example.model.ProcessingOperationType
import com.example.model.ProcessingPreset
import com.example.model.ResolutionTarget
import com.example.model.TerminalEntry
import com.example.model.ThemeVariant
import com.example.model.TmxErrorMapper
import com.example.model.TmxFailureDetail
import com.example.model.TmxHqCompatibilityReport
import com.example.model.TranscodeConfig
import com.example.model.TranscodeJobState
import com.example.model.UploadPlatformProfile
import com.example.model.UploadSessionStatus
import com.example.model.UsageComplexityMode
import com.example.model.VideoCodecType
import com.example.model.WorkspaceFileEntry
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.SharingStarted
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.combine
import kotlinx.coroutines.flow.stateIn
import kotlinx.coroutines.launch
import org.json.JSONObject
import java.io.File

class TmxViewModel(application: Application) : AndroidViewModel(application) {

    private val appContext get() = getApplication<Application>().applicationContext

    private val settingsRepo = SettingsRepository(application.applicationContext)
    private val capabilityDetector = DeviceCapabilityDetector(application.applicationContext)
    private val mediaInspector = MediaInspector(application.applicationContext)
    private val transcodeEngine = LocalTranscodeEngine(application.applicationContext, capabilityDetector)
    private val extensionPackager = ExtensionPackager(application.applicationContext)
    private val terminalEngine = TmxTerminalEngine(application.applicationContext, capabilityDetector)
    private val diagnosticsRunner = DiagnosticsRunner(capabilityDetector, transcodeEngine, extensionPackager)
    private val imageLabEngine = ImageLabEngine(application.applicationContext)
    private val uploadEngine = UploadManagerEngine(application.applicationContext)
    private val advisorRepo: AiAdvisorRepository = OfflineLocalAdvisorRepository()

    val settings: StateFlow<AppSettings> = settingsRepo.settingsFlow.stateIn(
        scope = viewModelScope,
        started = SharingStarted.WhileSubscribed(5_000),
        initialValue = AppSettings()
    )

    private val _hardwareProfile = MutableStateFlow(capabilityDetector.inspectDevice())
    val hardwareProfile: StateFlow<DeviceHardwareProfile> = _hardwareProfile.asStateFlow()

    private val _config = MutableStateFlow(TranscodeConfig.fromPreset(ProcessingPreset.BEST))
    val config: StateFlow<TranscodeConfig> = _config.asStateFlow()

    private val _preferRemuxCopy = MutableStateFlow(true)
    val preferRemuxCopy: StateFlow<Boolean> = _preferRemuxCopy.asStateFlow()

    private val _selectedMedia = MutableStateFlow<MediaInspectionResult?>(null)
    val selectedMedia: StateFlow<MediaInspectionResult?> = _selectedMedia.asStateFlow()

    private val _selectedPlatformProfile = MutableStateFlow(UploadPlatformProfile.TIKTOK)
    val selectedPlatformProfile: StateFlow<UploadPlatformProfile> = _selectedPlatformProfile.asStateFlow()

    private val _jobState = MutableStateFlow<TranscodeJobState>(TranscodeJobState.Idle)
    val jobState: StateFlow<TranscodeJobState> = _jobState.asStateFlow()

    private val _queueJobs = MutableStateFlow<List<ProcessingJobRecord>>(emptyList())
    val queueJobs: StateFlow<List<ProcessingJobRecord>> = _queueJobs.asStateFlow()

    private val _recentFailures = MutableStateFlow<List<TmxFailureDetail>>(emptyList())
    val recentFailures: StateFlow<List<TmxFailureDetail>> = _recentFailures.asStateFlow()

    private val _uploadStatus = MutableStateFlow(UploadSessionStatus())
    val uploadStatus: StateFlow<UploadSessionStatus> = _uploadStatus.asStateFlow()

    private val _workspaceFiles = MutableStateFlow<List<WorkspaceFileEntry>>(emptyList())
    val workspaceFiles: StateFlow<List<WorkspaceFileEntry>> = _workspaceFiles.asStateFlow()

    private val _imageDetail = MutableStateFlow<ImageInspectionDetail?>(null)
    val imageDetail: StateFlow<ImageInspectionDetail?> = _imageDetail.asStateFlow()

    private val _imageResult = MutableStateFlow<ImageConversionResult?>(null)
    val imageResult: StateFlow<ImageConversionResult?> = _imageResult.asStateFlow()

    private val _imageBusy = MutableStateFlow(false)
    val imageBusy: StateFlow<Boolean> = _imageBusy.asStateFlow()

    private val _terminalHistory = MutableStateFlow(
        listOf(
            TerminalEntry(
                id = 1L,
                command = "tmx version",
                output = "TMXManager 2.0 Engine ready (Local MediaCodec + EGL14 + ISOBMFF Atom Lab). Type 'tmx help' for commands."
            )
        )
    )
    val terminalHistory: StateFlow<List<TerminalEntry>> = _terminalHistory.asStateFlow()

    private val _diagnostics = MutableStateFlow<List<DiagnosticTestResult>>(emptyList())
    val diagnostics: StateFlow<List<DiagnosticTestResult>> = _diagnostics.asStateFlow()

    private val _extensionStatusMessage = MutableStateFlow<String?>(null)
    val extensionStatusMessage: StateFlow<String?> = _extensionStatusMessage.asStateFlow()

    private val _extensionHashInfo = MutableStateFlow("Calculating...")
    val extensionHashInfo: StateFlow<String> = _extensionHashInfo.asStateFlow()

    private val _localhostBridgeState = MutableStateFlow(LocalhostBridgeUiState())
    val localhostBridgeState: StateFlow<LocalhostBridgeUiState> = _localhostBridgeState.asStateFlow()

    private val localhostBridgeServer = LocalhostBridgeServer(
        context = application.applicationContext,
        mediaProvider = { buildBridgeMediaSnapshot() },
        onStateChanged = { st -> _localhostBridgeState.value = st },
        onFeedbackReceived = { fb ->
            val dims = if (fb.width != null && fb.height != null) "${fb.width}x${fb.height}" else "Live"
            _extensionStatusMessage.value = "Extension [${fb.route}]: ${fb.statusLabel} ($dims)"
        }
    )

    val validationResult: StateFlow<ConfigValidationResult> = combine(
        _config,
        _hardwareProfile,
        settings
    ) { cfg, hw, appSet ->
        capabilityDetector.validateConfig(cfg, hw, appSet.executionMode)
    }.stateIn(
        scope = viewModelScope,
        started = SharingStarted.WhileSubscribed(5_000),
        initialValue = capabilityDetector.validateConfig(_config.value, _hardwareProfile.value, ExecutionMode.AUTO)
    )

    val compatibilityReport: StateFlow<TmxHqCompatibilityReport?> = combine(
        _selectedMedia,
        _selectedPlatformProfile
    ) { media, profile ->
        media?.let { mediaInspector.buildCompatibilityReport(it, profile) }
    }.stateIn(viewModelScope, SharingStarted.WhileSubscribed(5_000), null)

    val plannedChanges: StateFlow<PlannedChangeSummary> = combine(
        _selectedMedia,
        _config,
        _hardwareProfile,
        _preferRemuxCopy
    ) { media, cfg, hw, remux ->
        CompatibilityAndHdrAnalyzer.buildPlannedChangeSummary(media, cfg, hw, remux)
    }.stateIn(
        viewModelScope,
        SharingStarted.WhileSubscribed(5_000),
        CompatibilityAndHdrAnalyzer.buildPlannedChangeSummary(null, _config.value, _hardwareProfile.value, true)
    )

    val hdrComparison: StateFlow<HdrComparisonResult> = combine(
        _selectedMedia,
        _config,
        _jobState
    ) { media, cfg, job ->
        val completedReport = (job as? TranscodeJobState.Completed)?.report
        CompatibilityAndHdrAnalyzer.compareHdr(media, cfg, completedReport)
    }.stateIn(
        viewModelScope,
        SharingStarted.WhileSubscribed(5_000),
        CompatibilityAndHdrAnalyzer.compareHdr(null, _config.value, null)
    )

    private var activeTranscodeJob: Job? = null
    private var activeUploadJob: Job? = null

    init {
        viewModelScope.launch {
            runCatching {
                val (xpiSize, xpiSha) = extensionPackager.getAssetSizeAndHash(ExtensionPackager.XPI_ASSET_NAME)
                _extensionHashInfo.value = "XPI ${xpiSize / 1024} KB • SHA-256 ${xpiSha.take(16)}..."
            }.onFailure {
                _extensionHashInfo.value = "Extension bundle error: ${it.localizedMessage}"
            }
            refreshWorkspaceFiles()
        }
        viewModelScope.launch(Dispatchers.Default) {
            while (true) {
                delay(4_000L)
                _hardwareProfile.value = capabilityDetector.inspectDevice()
            }
        }
    }

    fun selectPreset(preset: ProcessingPreset) {
        _config.value = TranscodeConfig.fromPreset(preset)
    }

    fun setPreferRemuxCopy(enabled: Boolean) {
        _preferRemuxCopy.value = enabled
    }

    fun setPlatformProfile(profile: UploadPlatformProfile) {
        _selectedPlatformProfile.value = profile
    }

    fun updateConfig(transform: (TranscodeConfig) -> TranscodeConfig) {
        _config.value = transform(_config.value).copy(preset = null)
    }

    fun setBitrateInput(raw: String) = updateConfig { it.copy(bitrateInputRaw = raw) }
    fun setBitrateUnit(unit: BitrateUnit) = updateConfig { it.copy(bitrateUnit = unit) }
    fun setFps(fps: Int) = updateConfig { it.copy(fps = fps.coerceIn(1, 240)) }
    fun setResolutionTarget(res: ResolutionTarget) = updateConfig { it.copy(resolutionTarget = res) }
    fun setCustomDimensions(w: Int, h: Int) = updateConfig {
        it.copy(resolutionTarget = ResolutionTarget.CUSTOM, customWidth = w, customHeight = h)
    }
    fun setCodec(codec: VideoCodecType) = updateConfig { it.copy(codec = codec) }
    fun setContainer(container: ContainerFormat) = updateConfig { it.copy(container = container) }
    fun setHdrMode(hdr: HdrMode) = updateConfig { it.copy(hdrMode = hdr) }
    fun setDolbyVisionCompat(enabled: Boolean) = updateConfig { it.copy(dolbyVisionCompat = enabled) }
    fun setPeakNits(nits: Int) = updateConfig { it.copy(peakNits = nits.coerceIn(50, 10000)) }
    fun setMaxFallNits(nits: Int) = updateConfig { it.copy(maxFallNits = nits.coerceIn(10, 10000)) }
    fun setAudioCodec(audio: AudioCodecType) = updateConfig { it.copy(audioCodec = audio) }
    fun setAudioBitrate(kbps: Int) = updateConfig { it.copy(audioBitrateKbps = kbps.coerceIn(64, 512)) }
    fun setImageDuration(sec: Int) = updateConfig { it.copy(imageDurationSeconds = sec.coerceIn(1, 60)) }
    fun setImageMotion(enabled: Boolean) = updateConfig { it.copy(imageMotionBoost = enabled) }
    fun setSuperbrightGain(gain: Float) = updateConfig { it.copy(superbrightGain = gain.coerceIn(0.8f, 1.8f)) }

    fun getFfmpegPreview(): String {
        val media = _selectedMedia.value
        return FfmpegCommandBuilder.buildCommand(
            config = _config.value,
            inputKind = media?.kind ?: MediaInputKind.VIDEO,
            inputName = media?.displayName ?: "source_media.mp4"
        )
    }

    fun getLocalAdvisorSummary(): String {
        return advisorRepo.buildLocalAdvisoryNotice(_config.value, _selectedMedia.value, _hardwareProfile.value)
    }

    fun inspectSelectedMedia(uri: Uri, hintKind: MediaInputKind? = null) {
        viewModelScope.launch {
            _jobState.value = TranscodeJobState.Inspecting
            try {
                val inspected = mediaInspector.inspectUri(uri, hintKind)
                _selectedMedia.value = inspected
                _jobState.value = TranscodeJobState.Idle
            } catch (e: Exception) {
                val failure = TmxErrorMapper.mapThrowable(e, "Media Inspection", "Metadata Extraction")
                recordFailure(failure)
                _jobState.value = TranscodeJobState.Error(
                    message = "${failure.errorCode.code}: ${failure.technicalExplanation}",
                    suggestion = failure.suggestedAction,
                    failureDetail = failure
                )
            }
        }
    }

    fun startTranscode() {
        val media = _selectedMedia.value ?: return
        val op = if (media.kind == MediaInputKind.IMAGE) {
            ProcessingOperationType.IMAGE_TO_VIDEO
        } else {
            plannedChanges.value.operationType
        }
        val jobRecord = ProcessingJobRecord(
            sourceName = media.displayName,
            sourceUri = media.uri,
            destinationLabel = "tmx_outputs/${media.displayName.substringBeforeLast('.')}.${_config.value.container.extension}",
            operationType = op,
            configSnapshot = _config.value,
            status = JobQueueStatus.INITIALIZING,
            startedAtMs = System.currentTimeMillis(),
            logs = listOf("Initialized ${op.label} (${_config.value.codec.displayName} / ${_config.value.hdrMode.label})")
        )
        _queueJobs.value = listOf(jobRecord) + _queueJobs.value.take(19)
        executeJobRecord(jobRecord, media)
    }

    fun enqueueCurrentMedia() {
        val media = _selectedMedia.value ?: return
        val op = if (media.kind == MediaInputKind.IMAGE) {
            ProcessingOperationType.IMAGE_TO_VIDEO
        } else {
            plannedChanges.value.operationType
        }
        val record = ProcessingJobRecord(
            sourceName = media.displayName,
            sourceUri = media.uri,
            destinationLabel = "tmx_outputs/${media.displayName.substringBeforeLast('.')}.${_config.value.container.extension}",
            operationType = op,
            configSnapshot = _config.value,
            status = JobQueueStatus.PENDING,
            logs = listOf("Queued ${op.label} at ${System.currentTimeMillis()}")
        )
        _queueJobs.value = _queueJobs.value + record
        _extensionStatusMessage.value = "Queued job [${record.id}] for ${media.displayName}."
    }

    fun startQueueJob(jobId: String) {
        val job = _queueJobs.value.firstOrNull { it.id == jobId } ?: return
        viewModelScope.launch {
            val media = _selectedMedia.value?.takeIf { it.uri == job.sourceUri }
                ?: runCatching { mediaInspector.inspectUri(job.sourceUri, null) }.getOrNull()
            if (media == null) {
                val failure = TmxErrorMapper.mapThrowable(IllegalStateException("Source URI unavailable"), "Queue Job", "Inspect")
                updateQueueJob(jobId) { it.copy(status = JobQueueStatus.FAILED, failure = failure) }
                recordFailure(failure)
                return@launch
            }
            executeJobRecord(job, media)
        }
    }

    fun removeQueueJob(jobId: String) {
        _queueJobs.value = _queueJobs.value.filterNot { it.id == jobId }
    }

    fun moveQueueJobUp(jobId: String) {
        val list = _queueJobs.value.toMutableList()
        val idx = list.indexOfFirst { it.id == jobId }
        if (idx > 0) {
            val item = list.removeAt(idx)
            list.add(idx - 1, item)
            _queueJobs.value = list
        }
    }

    private fun executeJobRecord(job: ProcessingJobRecord, media: MediaInspectionResult) {
        activeTranscodeJob?.cancel()
        activeTranscodeJob = viewModelScope.launch {
            _hardwareProfile.value = capabilityDetector.inspectDevice()
            val currentSettings = settings.value
            updateQueueJob(job.id) {
                it.copy(
                    status = JobQueueStatus.RUNNING,
                    startedAtMs = System.currentTimeMillis(),
                    failure = null
                )
            }
            try {
                val report = transcodeEngine.transcode(
                    source = media,
                    config = job.configSnapshot,
                    hardwareProfile = _hardwareProfile.value,
                    executionMode = currentSettings.executionMode,
                    thermalGuardEnabled = currentSettings.thermalGuardEnabled,
                    preferRemuxCopy = _preferRemuxCopy.value,
                    onProgress = { progressState ->
                        _jobState.value = progressState
                        updateQueueJob(job.id) {
                            it.copy(status = JobQueueStatus.RUNNING, progress = progressState.progress)
                        }
                    }
                )
                updateQueueJob(job.id) {
                    it.copy(
                        status = JobQueueStatus.COMPLETED,
                        progress = 1f,
                        completedAtMs = System.currentTimeMillis(),
                        report = report,
                        logs = it.logs + "Verified output SHA-256: ${report.sha256Hex.take(16)}..."
                    )
                }
                _jobState.value = TranscodeJobState.Completed(report)
                refreshWorkspaceFiles()
            } catch (ce: CancellationException) {
                updateQueueJob(job.id) {
                    it.copy(status = JobQueueStatus.CANCELLED, completedAtMs = System.currentTimeMillis())
                }
                _jobState.value = TranscodeJobState.Cancelled("Processing interrupted cleanly; original file preserved untouched.")
                throw ce
            } catch (e: Exception) {
                val failure = TmxErrorMapper.mapThrowable(e, job.operationType.label, "MediaCodec / Muxer")
                recordFailure(failure)
                updateQueueJob(job.id) {
                    it.copy(
                        status = JobQueueStatus.FAILED,
                        completedAtMs = System.currentTimeMillis(),
                        failure = failure,
                        logs = it.logs + "${failure.errorCode.code}: ${failure.technicalExplanation}"
                    )
                }
                _jobState.value = TranscodeJobState.Error(
                    message = "${failure.errorCode.code}: ${failure.technicalExplanation}",
                    suggestion = failure.suggestedAction,
                    failureDetail = failure
                )
            }
        }
    }

    private fun updateQueueJob(jobId: String, transform: (ProcessingJobRecord) -> ProcessingJobRecord) {
        _queueJobs.value = _queueJobs.value.map { if (it.id == jobId) transform(it) else it }
    }

    private fun recordFailure(detail: TmxFailureDetail) {
        _recentFailures.value = (listOf(detail) + _recentFailures.value).take(20)
    }

    fun cancelTranscode() {
        activeTranscodeJob?.cancel()
        _jobState.value = TranscodeJobState.Cancelled("Cancelled by user. Original source file preserved untouched.")
    }

    fun startAuthorizedUpload(httpsUrl: String, chunkSizeMb: Int) {
        val media = _selectedMedia.value ?: return
        activeUploadJob?.cancel()
        activeUploadJob = viewModelScope.launch {
            try {
                uploadEngine.uploadUriChunked(
                    uri = media.uri,
                    fileName = media.displayName,
                    totalBytes = media.fileSizeBytes,
                    mimeType = media.mimeType,
                    httpsUploadUrl = httpsUrl.trim(),
                    chunkSizeBytes = chunkSizeMb.coerceIn(5, 64) * 1024L * 1024L,
                    onStatusUpdate = { status ->
                        _uploadStatus.value = status
                        status.failure?.let { recordFailure(it) }
                    }
                )
            } catch (_: CancellationException) {
                // Handled by UploadManagerEngine
            }
        }
    }

    fun cancelAuthorizedUpload() {
        activeUploadJob?.cancel()
    }

    fun inspectImageForLab(uri: Uri) {
        viewModelScope.launch {
            _imageBusy.value = true
            runCatching {
                imageLabEngine.inspectImage(uri)
            }.onSuccess {
                _imageDetail.value = it
                _imageResult.value = null
            }.onFailure {
                val failure = TmxErrorMapper.mapThrowable(it, "Image Lab", "EXIF / Decode")
                recordFailure(failure)
                _extensionStatusMessage.value = "${failure.errorCode.code}: ${failure.technicalExplanation}"
            }
            _imageBusy.value = false
        }
    }

    fun convertImageInLab(format: ImageExportFormat, quality: Int, targetW: Int?, targetH: Int?) {
        val detail = _imageDetail.value ?: return
        viewModelScope.launch {
            _imageBusy.value = true
            runCatching {
                imageLabEngine.convertImage(detail, format, quality, targetW, targetH)
            }.onSuccess {
                _imageResult.value = it
                refreshWorkspaceFiles()
            }.onFailure {
                val failure = TmxErrorMapper.mapThrowable(it, "Image Conversion", format.label)
                recordFailure(failure)
                _extensionStatusMessage.value = "${failure.errorCode.code}: ${failure.technicalExplanation}"
            }
            _imageBusy.value = false
        }
    }

    fun refreshWorkspaceFiles() {
        viewModelScope.launch(Dispatchers.IO) {
            val outDir = File(appContext.filesDir, "tmx_outputs")
            val cacheDir = File(appContext.cacheDir, "tmx_exports")
            val entries = mutableListOf<WorkspaceFileEntry>()
            outDir.listFiles()?.forEach { f ->
                entries += WorkspaceFileEntry(f.name, f.absolutePath, f.length(), f.lastModified(), false)
            }
            cacheDir.listFiles()?.forEach { f ->
                entries += WorkspaceFileEntry(f.name, f.absolutePath, f.length(), f.lastModified(), true)
            }
            _workspaceFiles.value = entries.sortedByDescending { it.lastModifiedMs }
        }
    }

    fun deleteWorkspaceFile(path: String) {
        viewModelScope.launch(Dispatchers.IO) {
            runCatching { File(path).delete() }
            refreshWorkspaceFiles()
        }
    }

    fun clearTempExports() {
        viewModelScope.launch(Dispatchers.IO) {
            File(appContext.cacheDir, "tmx_exports").listFiles()?.forEach { it.delete() }
            refreshWorkspaceFiles()
            _extensionStatusMessage.value = "Cleared temporary export cache safely; original media untouched."
        }
    }

    fun buildExtensionPairingJson(): String? {
        val media = _selectedMedia.value
        val completed = (_jobState.value as? TranscodeJobState.Completed)?.report
        val name = completed?.outputDisplayName ?: media?.displayName ?: return null
        val size = completed?.outputSizeBytes ?: media?.fileSizeBytes ?: return null
        val sha = completed?.sha256Hex ?: media?.sha256Hex ?: return null
        return JSONObject().apply {
            put("bridgeProtocol", "tmx-handoff-v2")
            put("fileName", name)
            put("byteLength", size)
            put("sha256", sha)
            put("hdrSummary", completed?.hdrPreservedOrApplied ?: media?.hdrFormat ?: "SDR")
            localhostBridgeServer.getPairingUrl()?.let { put("localhostBridgeUrl", it) }
            put("generatedAtMs", System.currentTimeMillis())
        }.toString(2)
    }

    private fun buildBridgeMediaSnapshot(): BridgeServerMediaSnapshot {
        val media = _selectedMedia.value
        val completed = (_jobState.value as? TranscodeJobState.Completed)?.report
        if (completed != null) {
            val f = File(completed.outputFilePath)
            if (f.exists()) {
                return BridgeServerMediaSnapshot(
                    hasMedia = true,
                    fileName = completed.outputDisplayName,
                    mimeType = "video/mp4",
                    byteLength = f.length(),
                    sha256Hex = completed.sha256Hex,
                    width = completed.outputWidth,
                    height = completed.outputHeight,
                    fps = completed.outputFps.toDouble(),
                    hdrSummary = completed.hdrPreservedOrApplied,
                    file = f,
                    uri = null
                )
            }
        }
        if (media != null) {
            val (dispW, dispH) = CompatibilityAndHdrAnalyzer.effectiveDisplayDimensions(
                media.width,
                media.height,
                media.rotationDegrees
            )
            return BridgeServerMediaSnapshot(
                hasMedia = true,
                fileName = media.displayName,
                mimeType = media.mimeType.ifBlank { "video/mp4" },
                byteLength = media.fileSizeBytes,
                sha256Hex = media.sha256Hex,
                width = dispW,
                height = dispH,
                fps = media.fps?.toDouble(),
                hdrSummary = media.hdrFormat ?: "SDR",
                file = null,
                uri = media.uri
            )
        }
        return BridgeServerMediaSnapshot(
            hasMedia = false,
            fileName = null,
            mimeType = "video/mp4",
            byteLength = 0L,
            sha256Hex = null,
            width = 0,
            height = 0,
            fps = null,
            hdrSummary = "None",
            file = null,
            uri = null
        )
    }

    fun startLocalhostBridge() {
        viewModelScope.launch(Dispatchers.IO) {
            runCatching {
                localhostBridgeServer.start()
            }.onSuccess { st ->
                _extensionStatusMessage.value = "Localhost Bridge live on 127.0.0.1:${st.port}. Copy link and paste into extension."
            }.onFailure { err ->
                _extensionStatusMessage.value = "Failed to start localhost bridge: ${err.localizedMessage}"
            }
        }
    }

    fun stopLocalhostBridge() {
        viewModelScope.launch(Dispatchers.IO) {
            localhostBridgeServer.stop()
            _extensionStatusMessage.value = "Localhost Bridge stopped."
        }
    }

    fun rotateLocalhostBridgeToken() {
        viewModelScope.launch(Dispatchers.IO) {
            localhostBridgeServer.rotateToken()
            _extensionStatusMessage.value = "Rotated session token. Copy the updated localhost link."
        }
    }

    override fun onCleared() {
        super.onCleared()
        localhostBridgeServer.shutdown()
    }

    fun saveCompletedOutputToUri(destinationUri: Uri) {
        val completed = _jobState.value as? TranscodeJobState.Completed ?: return
        viewModelScope.launch(Dispatchers.IO) {
            runCatching {
                val srcFile = File(completed.report.outputFilePath)
                appContext.contentResolver.openOutputStream(destinationUri)?.use { out ->
                    srcFile.inputStream().use { input -> input.copyTo(out) }
                } ?: error("Unable to open destination file stream.")
            }.onSuccess {
                _extensionStatusMessage.value = "Saved ${completed.report.outputDisplayName} cleanly."
            }.onFailure {
                _extensionStatusMessage.value = "Save failed: ${it.localizedMessage}"
            }
        }
    }

    fun saveWorkspaceFileToUri(filePath: String, destinationUri: Uri) {
        viewModelScope.launch(Dispatchers.IO) {
            runCatching {
                val src = File(filePath)
                appContext.contentResolver.openOutputStream(destinationUri)?.use { out ->
                    src.inputStream().use { it.copyTo(out) }
                } ?: error("Unable to open destination URI.")
            }.onSuccess {
                _extensionStatusMessage.value = "Exported ${File(filePath).name} cleanly."
            }.onFailure {
                _extensionStatusMessage.value = "Export failed: ${it.localizedMessage}"
            }
        }
    }

    fun createShareOutputIntent(): Intent? {
        val completed = _jobState.value as? TranscodeJobState.Completed ?: return null
        val file = File(completed.report.outputFilePath)
        if (!file.exists()) return null
        val shareUri = extensionPackager.getShareUriForFile(file)
        return Intent(Intent.ACTION_SEND).apply {
            type = "video/mp4"
            putExtra(Intent.EXTRA_STREAM, shareUri)
            putExtra(
                Intent.EXTRA_TEXT,
                "TMXManager 2.0 Output • ${completed.report.outputWidth}x${completed.report.outputHeight} @ ${completed.report.outputFps}FPS • SHA-256: ${completed.report.sha256Hex.take(16)}..."
            )
            addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION)
        }
    }

    fun runTerminalCommand(rawCommand: String) {
        val trimmed = rawCommand.trim()
        if (trimmed.equals("clear", ignoreCase = true)) {
            _terminalHistory.value = emptyList()
            return
        }
        viewModelScope.launch(Dispatchers.Default) {
            val hw = capabilityDetector.inspectDevice()
            _hardwareProfile.value = hw
            val (out, isErr) = terminalEngine.execute(
                rawCommand = trimmed,
                hardware = hw,
                currentMedia = _selectedMedia.value,
                config = _config.value,
                queueJobs = _queueJobs.value,
                diagnostics = _diagnostics.value
            )
            val entry = TerminalEntry(
                id = System.nanoTime(),
                command = trimmed,
                output = out,
                isError = isErr
            )
            _terminalHistory.value = (_terminalHistory.value + entry).takeLast(50)
        }
    }

    fun exportExtensionToUri(assetName: String, destinationUri: Uri) {
        viewModelScope.launch {
            runCatching {
                val bytes = extensionPackager.copyAssetToUri(assetName, destinationUri)
                "Exported $assetName (${bytes / 1024} KB). Load in Firefox Nightly/Fennec or Desktop about:debugging."
            }.onSuccess {
                _extensionStatusMessage.value = it
            }.onFailure {
                _extensionStatusMessage.value = "Extension export failed: ${it.localizedMessage}"
            }
        }
    }

    suspend fun buildShareExtensionIntent(assetName: String): Intent {
        val uri = extensionPackager.stageAssetForShare(assetName)
        val mime = if (assetName.endsWith(".xpi")) "application/x-xpinstall" else "application/zip"
        return Intent(Intent.ACTION_SEND).apply {
            type = mime
            putExtra(Intent.EXTRA_STREAM, uri)
            putExtra(Intent.EXTRA_SUBJECT, "TMX TikTok HQ Bridge Firefox Extension")
            addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION)
        }
    }

    fun clearStatusMessage() {
        _extensionStatusMessage.value = null
    }

    fun runSelfTests() {
        viewModelScope.launch(Dispatchers.Default) {
            _diagnostics.value = diagnosticsRunner.runAllChecks()
        }
    }

    fun refreshHardware() {
        viewModelScope.launch(Dispatchers.Default) {
            _hardwareProfile.value = capabilityDetector.inspectDevice()
        }
    }

    fun setComplexityMode(mode: UsageComplexityMode) {
        viewModelScope.launch { settingsRepo.updateSettings { it.copy(complexityMode = mode) } }
    }

    fun updateExecutionMode(mode: ExecutionMode) {
        viewModelScope.launch { settingsRepo.updateSettings { it.copy(executionMode = mode) } }
    }

    fun togglePreserveOriginal(enabled: Boolean) {
        viewModelScope.launch { settingsRepo.updateSettings { it.copy(preserveOriginalMedia = enabled) } }
    }

    fun toggleAutoSha256(enabled: Boolean) {
        viewModelScope.launch { settingsRepo.updateSettings { it.copy(autoVerifySha256 = enabled) } }
    }

    fun toggleThermalGuard(enabled: Boolean) {
        viewModelScope.launch { settingsRepo.updateSettings { it.copy(thermalGuardEnabled = enabled) } }
    }

    fun toggleGlassBlur(enabled: Boolean) {
        viewModelScope.launch { settingsRepo.updateSettings { it.copy(liquidGlassBlurEnabled = enabled) } }
    }

    fun toggleFlashlightEffect(enabled: Boolean) {
        viewModelScope.launch { settingsRepo.updateSettings { it.copy(flashlightEffectEnabled = enabled) } }
    }

    fun toggleHighRefreshMotion(enabled: Boolean) {
        viewModelScope.launch { settingsRepo.updateSettings { it.copy(highRefreshMotionEnabled = enabled) } }
    }

    fun updateThemeVariant(variant: ThemeVariant) {
        viewModelScope.launch { settingsRepo.updateSettings { it.copy(themeVariant = variant) } }
    }
}
