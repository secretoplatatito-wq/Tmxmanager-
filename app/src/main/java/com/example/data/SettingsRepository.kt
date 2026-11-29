package com.example.data

import android.content.Context
import androidx.datastore.preferences.core.booleanPreferencesKey
import androidx.datastore.preferences.core.edit
import androidx.datastore.preferences.core.stringPreferencesKey
import androidx.datastore.preferences.preferencesDataStore
import com.example.model.AppSettings
import com.example.model.ExecutionMode
import com.example.model.ThemeVariant
import com.example.model.UsageComplexityMode
import kotlinx.coroutines.flow.Flow
import kotlinx.coroutines.flow.map

private val Context.tmxDataStore by preferencesDataStore(name = "tmx_settings")

class SettingsRepository(private val context: Context) {

    private object Keys {
        val EXECUTION_MODE = stringPreferencesKey("execution_mode")
        val COMPLEXITY_MODE = stringPreferencesKey("complexity_mode")
        val PRESERVE_ORIGINAL = booleanPreferencesKey("preserve_original")
        val AUTO_VERIFY_SHA256 = booleanPreferencesKey("auto_verify_sha256")
        val THERMAL_GUARD = booleanPreferencesKey("thermal_guard")
        val GLASS_BLUR = booleanPreferencesKey("glass_blur")
        val FLASHLIGHT_EFFECT = booleanPreferencesKey("flashlight_effect")
        val HIGH_REFRESH_MOTION = booleanPreferencesKey("high_refresh_motion")
        val THEME_VARIANT = stringPreferencesKey("theme_variant")
    }

    val settingsFlow: Flow<AppSettings> = context.tmxDataStore.data.map { prefs ->
        AppSettings(
            executionMode = prefs[Keys.EXECUTION_MODE]?.let { name ->
                ExecutionMode.entries.firstOrNull { it.name == name }
            } ?: ExecutionMode.AUTO,
            complexityMode = prefs[Keys.COMPLEXITY_MODE]?.let { name ->
                UsageComplexityMode.entries.firstOrNull { it.name == name }
            } ?: UsageComplexityMode.SIMPLE,
            preserveOriginalMedia = prefs[Keys.PRESERVE_ORIGINAL] ?: true,
            autoVerifySha256 = prefs[Keys.AUTO_VERIFY_SHA256] ?: true,
            thermalGuardEnabled = prefs[Keys.THERMAL_GUARD] ?: true,
            liquidGlassBlurEnabled = prefs[Keys.GLASS_BLUR] ?: true,
            flashlightEffectEnabled = prefs[Keys.FLASHLIGHT_EFFECT] ?: true,
            highRefreshMotionEnabled = prefs[Keys.HIGH_REFRESH_MOTION] ?: true,
            themeVariant = prefs[Keys.THEME_VARIANT]?.let { name ->
                ThemeVariant.entries.firstOrNull { it.name == name }
            } ?: ThemeVariant.ELECTRIC_VIOLET
        )
    }

    suspend fun updateSettings(transform: (AppSettings) -> AppSettings) {
        context.tmxDataStore.edit { prefs ->
            val current = AppSettings(
                executionMode = prefs[Keys.EXECUTION_MODE]?.let { n ->
                    ExecutionMode.entries.firstOrNull { it.name == n }
                } ?: ExecutionMode.AUTO,
                complexityMode = prefs[Keys.COMPLEXITY_MODE]?.let { n ->
                    UsageComplexityMode.entries.firstOrNull { it.name == n }
                } ?: UsageComplexityMode.SIMPLE,
                preserveOriginalMedia = prefs[Keys.PRESERVE_ORIGINAL] ?: true,
                autoVerifySha256 = prefs[Keys.AUTO_VERIFY_SHA256] ?: true,
                thermalGuardEnabled = prefs[Keys.THERMAL_GUARD] ?: true,
                liquidGlassBlurEnabled = prefs[Keys.GLASS_BLUR] ?: true,
                flashlightEffectEnabled = prefs[Keys.FLASHLIGHT_EFFECT] ?: true,
                highRefreshMotionEnabled = prefs[Keys.HIGH_REFRESH_MOTION] ?: true,
                themeVariant = prefs[Keys.THEME_VARIANT]?.let { n ->
                    ThemeVariant.entries.firstOrNull { it.name == n }
                } ?: ThemeVariant.ELECTRIC_VIOLET
            )
            val updated = transform(current)
            prefs[Keys.EXECUTION_MODE] = updated.executionMode.name
            prefs[Keys.COMPLEXITY_MODE] = updated.complexityMode.name
            prefs[Keys.PRESERVE_ORIGINAL] = updated.preserveOriginalMedia
            prefs[Keys.AUTO_VERIFY_SHA256] = updated.autoVerifySha256
            prefs[Keys.THERMAL_GUARD] = updated.thermalGuardEnabled
            prefs[Keys.GLASS_BLUR] = updated.liquidGlassBlurEnabled
            prefs[Keys.FLASHLIGHT_EFFECT] = updated.flashlightEffectEnabled
            prefs[Keys.HIGH_REFRESH_MOTION] = updated.highRefreshMotionEnabled
            prefs[Keys.THEME_VARIANT] = updated.themeVariant.name
        }
    }
}
