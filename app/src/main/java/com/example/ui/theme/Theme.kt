package com.example.ui.theme

import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Shapes
import androidx.compose.material3.darkColorScheme
import androidx.compose.runtime.Composable
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.staticCompositionLocalOf
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.unit.dp
import com.example.model.ThemeVariant

data class TmxAccentPalette(
    val primary: Color,
    val secondary: Color,
    val glow: Color,
    val glassFill: Color,
    val borderGlow: Color
)

val LocalTmxAccent = staticCompositionLocalOf {
    TmxAccentPalette(
        primary = ElectricViolet,
        secondary = DeepAmethyst,
        glow = OrchidGlow,
        glassFill = GlassPlum.copy(alpha = 0.68f),
        borderGlow = SubtleVioletBorder
    )
}

val TmxShapes = Shapes(
    small = RoundedCornerShape(12.dp),
    medium = RoundedCornerShape(18.dp),
    large = RoundedCornerShape(24.dp),
    extraLarge = RoundedCornerShape(32.dp)
)

@Composable
fun TMXManagerTheme(
    variant: ThemeVariant = ThemeVariant.ELECTRIC_VIOLET,
    content: @Composable () -> Unit
) {
    val accent = when (variant) {
        ThemeVariant.ELECTRIC_VIOLET -> TmxAccentPalette(
            primary = ElectricViolet,
            secondary = DeepAmethyst,
            glow = OrchidGlow,
            glassFill = GlassPlum.copy(alpha = 0.68f),
            borderGlow = Color(0x4DC084FC)
        )
        ThemeVariant.OBSIDIAN_PLUM -> TmxAccentPalette(
            primary = NeonMagenta,
            secondary = Color(0xFF4C1D95),
            glow = Color(0xFFF0ABFC),
            glassFill = Color(0xFF1A0926).copy(alpha = 0.72f),
            borderGlow = Color(0x4DE879F9)
        )
        ThemeVariant.ULTRAVIOLET_NEON -> TmxAccentPalette(
            primary = Color(0xFF8B5CF6),
            secondary = Color(0xFF3B0764),
            glow = Color(0xFFC4B5FD),
            glassFill = Color(0xFF0E0822).copy(alpha = 0.74f),
            borderGlow = Color(0x52A78BFA)
        )
    }

    val colorScheme = darkColorScheme(
        primary = accent.primary,
        onPrimary = SpecularWhite,
        primaryContainer = accent.secondary,
        onPrimaryContainer = accent.glow,
        secondary = MutedLavender,
        onSecondary = ObsidianVoid,
        secondaryContainer = GlassPlumElevated,
        onSecondaryContainer = SpecularWhite,
        background = ObsidianVoid,
        onBackground = SpecularWhite,
        surface = ObsidianSurface,
        onSurface = SpecularWhite,
        surfaceVariant = GlassPlum,
        onSurfaceVariant = MutedLavender,
        outline = accent.borderGlow,
        error = RoseError,
        onError = ObsidianVoid
    )

    CompositionLocalProvider(LocalTmxAccent provides accent) {
        MaterialTheme(
            colorScheme = colorScheme,
            typography = TmxTypography,
            shapes = TmxShapes,
            content = content
        )
    }
}
