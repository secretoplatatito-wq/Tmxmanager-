package com.example

import android.os.Bundle
import androidx.activity.ComponentActivity
import androidx.activity.compose.setContent
import androidx.activity.enableEdgeToEdge
import androidx.compose.animation.core.Spring
import androidx.compose.animation.core.spring
import androidx.compose.animation.fadeIn
import androidx.compose.animation.fadeOut
import androidx.compose.foundation.layout.BoxWithConstraints
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.WindowInsets
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.navigationBarsPadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.safeDrawing
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.outlined.Build
import androidx.compose.material.icons.outlined.Home
import androidx.compose.material.icons.outlined.Info
import androidx.compose.material.icons.outlined.Settings
import androidx.compose.material.icons.outlined.Tune
import androidx.compose.material.icons.rounded.Build
import androidx.compose.material.icons.rounded.Home
import androidx.compose.material.icons.rounded.Info
import androidx.compose.material.icons.rounded.Settings
import androidx.compose.material.icons.rounded.Tune
import androidx.compose.material3.Icon
import androidx.compose.material3.NavigationBar
import androidx.compose.material3.NavigationBarItem
import androidx.compose.material3.NavigationBarItemDefaults
import androidx.compose.material3.NavigationRail
import androidx.compose.material3.NavigationRailItem
import androidx.compose.material3.NavigationRailItemDefaults
import androidx.compose.material3.Scaffold
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.unit.dp
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import androidx.lifecycle.viewmodel.compose.viewModel
import androidx.navigation.NavGraph.Companion.findStartDestination
import androidx.navigation.compose.NavHost
import androidx.navigation.compose.composable
import androidx.navigation.compose.currentBackStackEntryAsState
import androidx.navigation.compose.rememberNavController
import com.example.ui.TmxViewModel
import com.example.ui.components.LiquidGlassBackdrop
import com.example.ui.screens.AboutScreen
import com.example.ui.screens.CodecLaboratoryScreen
import com.example.ui.screens.CustomScreen
import com.example.ui.screens.DiagnosticsScreen
import com.example.ui.screens.FileManagerScreen
import com.example.ui.screens.HardwareIntelligenceScreen
import com.example.ui.screens.HdrLabScreen
import com.example.ui.screens.ImageLabScreen
import com.example.ui.screens.MainScreen
import com.example.ui.screens.MediaLabScreen
import com.example.ui.screens.ProcessingQueueScreen
import com.example.ui.screens.ServicesScreen
import com.example.ui.screens.SettingsScreen
import com.example.ui.screens.TikTokBridgeScreen
import com.example.ui.theme.GlassPlum
import com.example.ui.theme.LocalTmxAccent
import com.example.ui.theme.MutedLavender
import com.example.ui.theme.SpecularWhite
import com.example.ui.theme.TMXManagerTheme

object TmxRoutes {
    const val MAIN = "main"
    const val CUSTOM = "custom"
    const val SERVICES = "services"
    const val SETTINGS = "settings"
    const val ABOUT = "about"
    const val MEDIA_LAB = "media_lab"
    const val TIKTOK_BRIDGE = "tiktok_bridge"
    const val HARDWARE_INTEL = "hardware_intel"
    const val CODEC_LAB = "codec_lab"
    const val HDR_LAB = "hdr_lab"
    const val QUEUE = "queue"
    const val DIAGNOSTICS = "diagnostics"
    const val FILE_MANAGER = "file_manager"
    const val IMAGE_LAB = "image_lab"
}

private data class TmxNavItem(
    val route: String,
    val labelRes: Int,
    val selectedIcon: ImageVector,
    val unselectedIcon: ImageVector,
    val testTag: String
)

private val NAV_ITEMS = listOf(
    TmxNavItem(TmxRoutes.MAIN, R.string.nav_main, Icons.Rounded.Home, Icons.Outlined.Home, "nav_main"),
    TmxNavItem(TmxRoutes.CUSTOM, R.string.nav_custom, Icons.Rounded.Tune, Icons.Outlined.Tune, "nav_custom"),
    TmxNavItem(TmxRoutes.SERVICES, R.string.nav_services, Icons.Rounded.Build, Icons.Outlined.Build, "nav_services"),
    TmxNavItem(TmxRoutes.SETTINGS, R.string.nav_settings, Icons.Rounded.Settings, Icons.Outlined.Settings, "nav_settings"),
    TmxNavItem(TmxRoutes.ABOUT, R.string.nav_about, Icons.Rounded.Info, Icons.Outlined.Info, "nav_about")
)

class MainActivity : ComponentActivity() {
    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        enableEdgeToEdge()
        setContent {
            val viewModel: TmxViewModel = viewModel()
            TmxManagerApp(viewModel = viewModel)
        }
    }
}

@Composable
fun TmxManagerApp(viewModel: TmxViewModel) {
    val settings by viewModel.settings.collectAsStateWithLifecycle()
    val hardwareProfile by viewModel.hardwareProfile.collectAsStateWithLifecycle()
    val config by viewModel.config.collectAsStateWithLifecycle()
    val validation by viewModel.validationResult.collectAsStateWithLifecycle()
    val selectedMedia by viewModel.selectedMedia.collectAsStateWithLifecycle()
    val jobState by viewModel.jobState.collectAsStateWithLifecycle()
    val terminalHistory by viewModel.terminalHistory.collectAsStateWithLifecycle()
    val diagnostics by viewModel.diagnostics.collectAsStateWithLifecycle()
    val statusMessage by viewModel.extensionStatusMessage.collectAsStateWithLifecycle()
    val extensionHashInfo by viewModel.extensionHashInfo.collectAsStateWithLifecycle()
    val preferRemuxCopy by viewModel.preferRemuxCopy.collectAsStateWithLifecycle()
    val selectedPlatformProfile by viewModel.selectedPlatformProfile.collectAsStateWithLifecycle()
    val compatibilityReport by viewModel.compatibilityReport.collectAsStateWithLifecycle()
    val plannedChanges by viewModel.plannedChanges.collectAsStateWithLifecycle()
    val hdrComparison by viewModel.hdrComparison.collectAsStateWithLifecycle()
    val queueJobs by viewModel.queueJobs.collectAsStateWithLifecycle()
    val recentFailures by viewModel.recentFailures.collectAsStateWithLifecycle()
    val uploadStatus by viewModel.uploadStatus.collectAsStateWithLifecycle()
    val workspaceFiles by viewModel.workspaceFiles.collectAsStateWithLifecycle()
    val imageDetail by viewModel.imageDetail.collectAsStateWithLifecycle()
    val imageResult by viewModel.imageResult.collectAsStateWithLifecycle()
    val imageBusy by viewModel.imageBusy.collectAsStateWithLifecycle()
    val localhostBridgeState by viewModel.localhostBridgeState.collectAsStateWithLifecycle()

    TMXManagerTheme(variant = settings.themeVariant) {
        val navController = rememberNavController()
        val backStackEntry by navController.currentBackStackEntryAsState()
        val currentRoute = backStackEntry?.destination?.route ?: TmxRoutes.MAIN
        val accent = LocalTmxAccent.current

        val navigateTopTab: (String) -> Unit = { route ->
            navController.navigate(route) {
                popUpTo(navController.graph.findStartDestination().id) {
                    saveState = true
                }
                launchSingleTop = true
                restoreState = true
            }
        }

        val navigateSecondary: (String) -> Unit = { route ->
            navController.navigate(route) {
                launchSingleTop = true
            }
        }

        LiquidGlassBackdrop(
            blurEnabled = settings.liquidGlassBlurEnabled,
            flashlightEnabled = settings.flashlightEffectEnabled,
            highRefreshMotion = settings.highRefreshMotionEnabled
        ) {
            BoxWithConstraints(modifier = Modifier.fillMaxSize()) {
                val useRail = maxWidth >= 680.dp

                Scaffold(
                    containerColor = Color.Transparent,
                    contentWindowInsets = WindowInsets.safeDrawing,
                    bottomBar = {
                        if (!useRail) {
                            NavigationBar(
                                containerColor = GlassPlum.copy(alpha = 0.86f),
                                modifier = Modifier.navigationBarsPadding()
                            ) {
                                NAV_ITEMS.forEach { item ->
                                    val selected = currentRoute == item.route
                                    val label = stringResource(item.labelRes)
                                    NavigationBarItem(
                                        selected = selected,
                                        onClick = { navigateTopTab(item.route) },
                                        icon = {
                                            Icon(
                                                imageVector = if (selected) item.selectedIcon else item.unselectedIcon,
                                                contentDescription = label
                                            )
                                        },
                                        label = { Text(label, maxLines = 1) },
                                        modifier = Modifier.testTag(item.testTag),
                                        colors = NavigationBarItemDefaults.colors(
                                            selectedIconColor = SpecularWhite,
                                            selectedTextColor = accent.glow,
                                            indicatorColor = accent.primary.copy(alpha = 0.35f),
                                            unselectedIconColor = MutedLavender,
                                            unselectedTextColor = MutedLavender
                                        )
                                    )
                                }
                            }
                        }
                    }
                ) { innerPadding ->
                    Row(
                        modifier = Modifier
                            .fillMaxSize()
                            .padding(innerPadding)
                    ) {
                        if (useRail) {
                            NavigationRail(
                                containerColor = GlassPlum.copy(alpha = 0.80f)
                            ) {
                                NAV_ITEMS.forEach { item ->
                                    val selected = currentRoute == item.route
                                    val label = stringResource(item.labelRes)
                                    NavigationRailItem(
                                        selected = selected,
                                        onClick = { navigateTopTab(item.route) },
                                        icon = {
                                            Icon(
                                                imageVector = if (selected) item.selectedIcon else item.unselectedIcon,
                                                contentDescription = label
                                            )
                                        },
                                        label = { Text(label, maxLines = 1) },
                                        modifier = Modifier.testTag(item.testTag),
                                        colors = NavigationRailItemDefaults.colors(
                                            selectedIconColor = SpecularWhite,
                                            selectedTextColor = accent.glow,
                                            indicatorColor = accent.primary.copy(alpha = 0.35f),
                                            unselectedIconColor = MutedLavender,
                                            unselectedTextColor = MutedLavender
                                        )
                                    )
                                }
                            }
                        }

                        NavHost(
                            navController = navController,
                            startDestination = TmxRoutes.MAIN,
                            modifier = Modifier.weight(1f),
                            enterTransition = { fadeIn(spring(stiffness = Spring.StiffnessMedium)) },
                            exitTransition = { fadeOut(spring(stiffness = Spring.StiffnessMedium)) }
                        ) {
                            composable(TmxRoutes.MAIN) {
                                MainScreen(
                                    selectedMedia = selectedMedia,
                                    config = config,
                                    validation = validation,
                                    hardwareProfile = hardwareProfile,
                                    jobState = jobState,
                                    complexityMode = settings.complexityMode,
                                    preferRemuxCopy = preferRemuxCopy,
                                    plannedChanges = plannedChanges,
                                    activeQueueCount = queueJobs.size,
                                    statusMessage = statusMessage,
                                    onInspectMedia = viewModel::inspectSelectedMedia,
                                    onSelectPreset = viewModel::selectPreset,
                                    onSetComplexityMode = viewModel::setComplexityMode,
                                    onToggleRemuxCopy = viewModel::setPreferRemuxCopy,
                                    onStartTranscode = viewModel::startTranscode,
                                    onEnqueueJob = viewModel::enqueueCurrentMedia,
                                    onCancelTranscode = viewModel::cancelTranscode,
                                    onSaveOutput = viewModel::saveCompletedOutputToUri,
                                    onShareOutput = viewModel::createShareOutputIntent,
                                    onNavigateRoute = navigateSecondary,
                                    onClearStatus = viewModel::clearStatusMessage
                                )
                            }
                            composable(TmxRoutes.CUSTOM) {
                                CustomScreen(
                                    config = config,
                                    validation = validation,
                                    ffmpegPreview = viewModel.getFfmpegPreview(),
                                    localAdvisorSummary = viewModel.getLocalAdvisorSummary(),
                                    onBitrateChange = viewModel::setBitrateInput,
                                    onBitrateUnitChange = viewModel::setBitrateUnit,
                                    onFpsChange = viewModel::setFps,
                                    onResolutionChange = viewModel::setResolutionTarget,
                                    onCustomDimensionsChange = viewModel::setCustomDimensions,
                                    onCodecChange = viewModel::setCodec,
                                    onContainerChange = viewModel::setContainer,
                                    onHdrModeChange = viewModel::setHdrMode,
                                    onDolbyVisionToggle = viewModel::setDolbyVisionCompat,
                                    onPeakNitsChange = viewModel::setPeakNits,
                                    onMaxFallNitsChange = viewModel::setMaxFallNits,
                                    onAudioCodecChange = viewModel::setAudioCodec,
                                    onAudioBitrateChange = viewModel::setAudioBitrate,
                                    onImageDurationChange = viewModel::setImageDuration,
                                    onImageMotionToggle = viewModel::setImageMotion,
                                    onSuperbrightGainChange = viewModel::setSuperbrightGain
                                )
                            }
                            composable(TmxRoutes.SERVICES) {
                                ServicesScreen(
                                    hardwareProfile = hardwareProfile,
                                    terminalHistory = terminalHistory,
                                    extensionHashInfo = extensionHashInfo,
                                    statusMessage = statusMessage,
                                    onRefreshHardware = viewModel::refreshHardware,
                                    onRunCommand = viewModel::runTerminalCommand,
                                    onExportExtension = viewModel::exportExtensionToUri,
                                    onBuildShareIntent = viewModel::buildShareExtensionIntent,
                                    onNavigateRoute = navigateSecondary,
                                    onClearStatus = viewModel::clearStatusMessage
                                )
                            }
                            composable(TmxRoutes.SETTINGS) {
                                SettingsScreen(
                                    settings = settings,
                                    onComplexityModeChange = viewModel::setComplexityMode,
                                    onExecutionModeChange = viewModel::updateExecutionMode,
                                    onPreserveOriginalChange = viewModel::togglePreserveOriginal,
                                    onAutoSha256Change = viewModel::toggleAutoSha256,
                                    onThermalGuardChange = viewModel::toggleThermalGuard,
                                    onGlassBlurChange = viewModel::toggleGlassBlur,
                                    onFlashlightChange = viewModel::toggleFlashlightEffect,
                                    onHighRefreshMotionChange = viewModel::toggleHighRefreshMotion,
                                    onThemeVariantChange = viewModel::updateThemeVariant
                                )
                            }
                            composable(TmxRoutes.ABOUT) {
                                AboutScreen(
                                    hardwareProfile = hardwareProfile,
                                    diagnostics = diagnostics,
                                    onRunDiagnostics = viewModel::runSelfTests
                                )
                            }
                            composable(TmxRoutes.MEDIA_LAB) {
                                MediaLabScreen(
                                    selectedMedia = selectedMedia,
                                    selectedProfile = selectedPlatformProfile,
                                    compatibilityReport = compatibilityReport,
                                    plannedChanges = plannedChanges,
                                    preferRemuxCopy = preferRemuxCopy,
                                    onBack = { navController.popBackStack() },
                                    onInspectMedia = viewModel::inspectSelectedMedia,
                                    onSelectPlatformProfile = viewModel::setPlatformProfile,
                                    onToggleRemuxCopy = viewModel::setPreferRemuxCopy
                                )
                            }
                            composable(TmxRoutes.TIKTOK_BRIDGE) {
                                TikTokBridgeScreen(
                                    selectedMedia = selectedMedia,
                                    jobState = jobState,
                                    uploadStatus = uploadStatus,
                                    pairingJson = viewModel.buildExtensionPairingJson(),
                                    localhostBridgeState = localhostBridgeState,
                                    extensionHashInfo = extensionHashInfo,
                                    statusMessage = statusMessage,
                                    onBack = { navController.popBackStack() },
                                    onStartLocalhostBridge = viewModel::startLocalhostBridge,
                                    onStopLocalhostBridge = viewModel::stopLocalhostBridge,
                                    onRotateLocalhostToken = viewModel::rotateLocalhostBridgeToken,
                                    onStartUpload = viewModel::startAuthorizedUpload,
                                    onCancelUpload = viewModel::cancelAuthorizedUpload,
                                    onExportExtension = viewModel::exportExtensionToUri,
                                    onBuildShareIntent = viewModel::buildShareExtensionIntent,
                                    onClearStatus = viewModel::clearStatusMessage
                                )
                            }
                            composable(TmxRoutes.HARDWARE_INTEL) {
                                HardwareIntelligenceScreen(
                                    hardwareProfile = hardwareProfile,
                                    onRefresh = viewModel::refreshHardware,
                                    onBack = { navController.popBackStack() }
                                )
                            }
                            composable(TmxRoutes.CODEC_LAB) {
                                CodecLaboratoryScreen(
                                    hardwareProfile = hardwareProfile,
                                    onBack = { navController.popBackStack() }
                                )
                            }
                            composable(TmxRoutes.HDR_LAB) {
                                HdrLabScreen(
                                    selectedMedia = selectedMedia,
                                    config = config,
                                    hdrComparison = hdrComparison,
                                    hardwareProfile = hardwareProfile,
                                    onBack = { navController.popBackStack() }
                                )
                            }
                            composable(TmxRoutes.QUEUE) {
                                ProcessingQueueScreen(
                                    queueJobs = queueJobs,
                                    selectedMedia = selectedMedia,
                                    onBack = { navController.popBackStack() },
                                    onEnqueueCurrent = viewModel::enqueueCurrentMedia,
                                    onStartJob = viewModel::startQueueJob,
                                    onCancelActive = viewModel::cancelTranscode,
                                    onMoveUp = viewModel::moveQueueJobUp,
                                    onRemoveJob = viewModel::removeQueueJob
                                )
                            }
                            composable(TmxRoutes.DIAGNOSTICS) {
                                DiagnosticsScreen(
                                    diagnostics = diagnostics,
                                    recentFailures = recentFailures,
                                    onBack = { navController.popBackStack() },
                                    onRunDiagnostics = viewModel::runSelfTests
                                )
                            }
                            composable(TmxRoutes.FILE_MANAGER) {
                                FileManagerScreen(
                                    files = workspaceFiles,
                                    availableStorageMb = hardwareProfile.availableStorageMb,
                                    onBack = { navController.popBackStack() },
                                    onRefresh = viewModel::refreshWorkspaceFiles,
                                    onExportFileToUri = viewModel::saveWorkspaceFileToUri,
                                    onDeleteFile = viewModel::deleteWorkspaceFile,
                                    onClearTempCache = viewModel::clearTempExports
                                )
                            }
                            composable(TmxRoutes.IMAGE_LAB) {
                                ImageLabScreen(
                                    detail = imageDetail,
                                    result = imageResult,
                                    busy = imageBusy,
                                    onBack = { navController.popBackStack() },
                                    onInspectImage = viewModel::inspectImageForLab,
                                    onConvertImage = viewModel::convertImageInLab,
                                    onExportResultToUri = viewModel::saveWorkspaceFileToUri
                                )
                            }
                        }
                    }
                }
            }
        }
    }
}
