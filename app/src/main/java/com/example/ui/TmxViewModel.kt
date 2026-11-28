package com.example.ui

import android.app.Application
import android.content.Intent
import android.net.Uri
import androidx.lifecycle.AndroidViewModel
import androidx.lifecycle.viewModelScope
import com.example.data.AiAdvisorRepository
import com.example.data.OfflineLocalAdvisorRepository
import com.example.data.SettingsRepository
import com.example.engine.DeviceCapabilityDetector
import com.example.engine.DiagnosticsRunner
import com.example.engine.ExtensionPackager
import com.example.engine.FfmpegCommandBuilder
import com.example.engine.LocalTranscodeEngine
import com.example.engine.MediaInspector
import com.example.engine.TmxTerminalEngine
import com.example.model.AppSettings
import com.example.model.AudioCodecType
import com.example.model.BitrateUnit
import com.example.model.ConfigValidationResult
import com.example.model.ContainerFormat
import com.example.model.DeviceHardwareProfile
import com.example.model.DiagnosticTestResult
import com.example.model.ExecutionMode
import com.example.model.HdrMode
import com.example.model.MediaInputKind
import com.example.model.MediaInspectionResult
import com.example.model.ProcessingPreset
import com.example.model.ResolutionTarget
import com.example.model.TerminalEntry
import com.example.model.ThemeVariant
import com.example.model.TranscodeConfig
import com.example.model.TranscodeJobState
import com.example.model.VideoCodecType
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
import java.io.File

class TmxViewModel(application: Application) : AndroidViewModel(application) {

    private val context = application.applicationContext
    private val settingsRepo = SettingsRepository(context)
    private val capabilityDetector = DeviceCapabilityDetector(context)
    private val mediaInspector = MediaInspector(context)
    private val transcodeEngine = LocalTranscodeEngine(context, capabilityDetector)
    private val extensionPackager = ExtensionPackager(context)
    private val terminalEngine = TmxTerminalEngine(context, capabilityDetector)
    private val diagnosticsRunner = DiagnosticsRunner(capabilityDetector, transcodeEngine, extensionPackager)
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

    private val _selectedMedia = MutableStateFlow<MediaInspectionResult?>(null)
    val selectedMedia: StateFlow<MediaInspectionResult?> = _selectedMedia.asStateFlow()

    private val _jobState = MutableStateFlow<TranscodeJobState>(TranscodeJobState.Idle)
    val jobState: StateFlow<TranscodeJobState> = _jobState.asStateFlow()

    private val _terminalHistory = MutableStateFlow(
        listOf(
            TerminalEntry(
                id = 1L,
                command = "tmx-init",
                output = "TMXManager Beta Engine ready (Local MediaCodec + EGL14). Type 'help' for commands."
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

    private var activeTranscodeJob: Job? = null

    init {
        viewModelScope.launch {
            runCatching {
                val (xpiSize, xpiSha) = extensionPackager.getAssetSizeAndHash(ExtensionPackager.XPI_ASSET_NAME)
                _extensionHashInfo.value = "XPI ${xpiSize / 1024} KB • SHA-256 ${xpiSha.take(16)}..."
            }.onFailure {
                _extensionHashInfo.value = "Extension bundle error: ${it.localizedMessage}"
            }
        }
        // Periodic lightweight thermal & RAM telemetry refresh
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
                _jobState.value = TranscodeJobState.Error(
                    message = e.localizedMessage ?: "Failed to inspect selected media.",
                    suggestion = "Verify the file is a valid image or video format accessible via Android Photo Picker / SAF."
                )
            }
        }
    }

    fun startTranscode() {
        val media = _selectedMedia.value ?: return
        activeTranscodeJob?.cancel()
        activeTranscodeJob = viewModelScope.launch {
            _hardwareProfile.value = capabilityDetector.inspectDevice()
            val currentSettings = settings.value
            try {
                val report = transcodeEngine.transcode(
                    source = media,
                    config = _config.value,
                    hardwareProfile = _hardwareProfile.value,
                    executionMode = currentSettings.executionMode,
                    thermalGuardEnabled = currentSettings.thermalGuardEnabled,
                    onProgress = { progressState ->
                        _jobState.value = progressState
                    }
                )
                _jobState.value = TranscodeJobState.Completed(report)
            } catch (ce: CancellationException) {
                _jobState.value = TranscodeJobState.Cancelled("Processing interrupted cleanly; original file preserved untouched.")
                throw ce
            } catch (e: Exception) {
                _jobState.value = TranscodeJobState.Error(
                    message = e.localizedMessage ?: "Local transcode failed.",
                    suggestion = "Try switching Execution Mode to Software or lowering resolution/FPS if hardware encoder rejected the profile."
                )
            }
        }
    }

    fun cancelTranscode() {
        activeTranscodeJob?.cancel()
        _jobState.value = TranscodeJobState.Cancelled("Cancelled by user. Original source file preserved untouched.")
    }

    fun saveCompletedOutputToUri(destinationUri: Uri) {
        val completed = _jobState.value as? TranscodeJobState.Completed ?: return
        viewModelScope.launch(Dispatchers.IO) {
            runCatching {
                val srcFile = File(completed.report.outputFilePath)
                context.contentResolver.openOutputStream(destinationUri)?.use { out ->
                    srcFile.inputStream().use { input -> input.copyTo(out) }
                } ?: error("Unable to open destination file stream.")
            }.onSuccess {
                _extensionStatusMessage.value = "Saved ${completed.report.outputDisplayName} cleanly."
            }.onFailure {
                _extensionStatusMessage.value = "Save failed: ${it.localizedMessage}"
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
                "TMXManager Beta Output • ${completed.report.outputWidth}x${completed.report.outputHeight} @ ${completed.report.outputFps}FPS • SHA-256: ${completed.report.sha256Hex.take(16)}..."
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
            val (out, isErr) = terminalEngine.execute(trimmed, hw, _selectedMedia.value, _config.value)
            val entry = TerminalEntry(
                id = System.nanoTime(),
                command = trimmed,
                output = out,
                isError = isErr
            )
            _terminalHistory.value = (_terminalHistory.value + entry).takeLast(40)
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
