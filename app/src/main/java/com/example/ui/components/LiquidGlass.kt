package com.example.ui.components

import android.os.Build
import androidx.compose.animation.animateColorAsState
import androidx.compose.animation.core.LinearEasing
import androidx.compose.animation.core.RepeatMode
import androidx.compose.animation.core.Spring
import androidx.compose.animation.core.animateFloat
import androidx.compose.animation.core.animateFloatAsState
import androidx.compose.animation.core.infiniteRepeatable
import androidx.compose.animation.core.rememberInfiniteTransition
import androidx.compose.animation.core.spring
import androidx.compose.animation.core.tween
import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.Canvas
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.interaction.MutableInteractionSource
import androidx.compose.foundation.interaction.collectIsPressedAsState
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.BoxScope
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.blur
import androidx.compose.ui.draw.clip
import androidx.compose.ui.draw.drawBehind
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.Path
import androidx.compose.ui.graphics.StrokeCap
import androidx.compose.ui.graphics.drawscope.Stroke
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import com.example.ui.theme.LocalTmxAccent
import com.example.ui.theme.ObsidianVoid
import com.example.ui.theme.SpecularWhite
import kotlin.math.PI
import kotlin.math.sin

/**
 * Ambient obsidian-purple Liquid Glass backdrop with optional RenderEffect blur on Android 12+ (API 31+)
 * and touch-tracking flashlight illumination.
 */
@Composable
fun LiquidGlassBackdrop(
    blurEnabled: Boolean,
    flashlightEnabled: Boolean,
    highRefreshMotion: Boolean,
    modifier: Modifier = Modifier,
    content: @Composable BoxScope.() -> Unit
) {
    val accent = LocalTmxAccent.current
    var pointerPos by remember { mutableStateOf(Offset(540f, 360f)) }

    val transition = rememberInfiniteTransition(label = "ambient_orb")
    val drift by transition.animateFloat(
        initialValue = 0f,
        targetValue = 1f,
        animationSpec = infiniteRepeatable(
            animation = tween(durationMillis = if (highRefreshMotion) 9000 else 18000, easing = LinearEasing),
            repeatMode = RepeatMode.Reverse
        ),
        label = "orb_drift"
    )

    Box(
        modifier = modifier
            .fillMaxSize()
            .background(ObsidianVoid)
            .pointerInput(flashlightEnabled) {
                if (!flashlightEnabled) return@pointerInput
                awaitPointerEventScope {
                    while (true) {
                        val event = awaitPointerEvent()
                        event.changes.firstOrNull()?.let { change ->
                            pointerPos = change.position
                        }
                    }
                }
            }
    ) {
        // Blurred ambient refraction layer (uses RenderEffect via Modifier.blur on Android 12+)
        Box(
            modifier = Modifier
                .fillMaxSize()
                .then(
                    if (blurEnabled && Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
                        Modifier.blur(46.dp)
                    } else {
                        Modifier
                    }
                )
                .drawBehind {
                    val w = size.width
                    val h = size.height
                    drawCircle(
                        brush = Brush.radialGradient(
                            colors = listOf(accent.primary.copy(alpha = 0.28f), Color.Transparent),
                            center = Offset(w * (0.2f + 0.15f * drift), h * 0.14f),
                            radius = w * 0.72f
                        )
                    )
                    drawCircle(
                        brush = Brush.radialGradient(
                            colors = listOf(accent.secondary.copy(alpha = 0.34f), Color.Transparent),
                            center = Offset(w * (0.85f - 0.15f * drift), h * 0.78f),
                            radius = w * 0.68f
                        )
                    )
                }
        )

        // Interactive flashlight spotlight beam following finger / pointer
        if (flashlightEnabled) {
            Box(
                modifier = Modifier
                    .fillMaxSize()
                    .drawBehind {
                        drawCircle(
                            brush = Brush.radialGradient(
                                colors = listOf(
                                    accent.glow.copy(alpha = 0.16f),
                                    accent.primary.copy(alpha = 0.06f),
                                    Color.Transparent
                                ),
                                center = pointerPos,
                                radius = 420f
                            )
                        )
                    }
            )
        }

        content()
    }
}

/**
 * Translucent frosted Liquid Glass panel with 1dp specular inner-glow border and depth shadow.
 */
@Composable
fun LiquidGlassCard(
    modifier: Modifier = Modifier,
    cornerRadius: Dp = 22.dp,
    highlightActive: Boolean = false,
    content: @Composable () -> Unit
) {
    val accent = LocalTmxAccent.current
    val shape = RoundedCornerShape(cornerRadius)
    val borderColor by animateColorAsState(
        targetValue = if (highlightActive) accent.glow.copy(alpha = 0.75f) else accent.borderGlow,
        animationSpec = spring(stiffness = Spring.StiffnessMediumLow),
        label = "glass_border"
    )

    Surface(
        modifier = modifier
            .fillMaxWidth()
            .border(
                width = 1.dp,
                brush = Brush.linearGradient(
                    colors = listOf(
                        SpecularWhite.copy(alpha = if (highlightActive) 0.35f else 0.18f),
                        borderColor,
                        accent.primary.copy(alpha = 0.14f)
                    )
                ),
                shape = shape
            ),
        shape = shape,
        color = accent.glassFill,
        tonalElevation = 6.dp,
        shadowElevation = 12.dp
    ) {
        Box(
            modifier = Modifier.background(
                Brush.verticalGradient(
                    colors = listOf(
                        SpecularWhite.copy(alpha = 0.05f),
                        Color.Transparent,
                        accent.secondary.copy(alpha = 0.10f)
                    )
                )
            )
        ) {
            content()
        }
    }
}

/**
 * Tactile spring-animated interactive glass pill/chip with >= 48dp touch target.
 */
@Composable
fun SpringGlassPill(
    selected: Boolean,
    onClick: () -> Unit,
    modifier: Modifier = Modifier,
    content: @Composable () -> Unit
) {
    val accent = LocalTmxAccent.current
    val interactionSource = remember { MutableInteractionSource() }
    val pressed by interactionSource.collectIsPressedAsState()

    val scale by animateFloatAsState(
        targetValue = when {
            pressed -> 0.95f
            selected -> 1.02f
            else -> 1f
        },
        animationSpec = spring(
            dampingRatio = Spring.DampingRatioMediumBouncy,
            stiffness = Spring.StiffnessMedium
        ),
        label = "pill_scale"
    )

    val bgColor by animateColorAsState(
        targetValue = if (selected) accent.primary.copy(alpha = 0.34f) else Color.White.copy(alpha = 0.04f),
        animationSpec = spring(stiffness = Spring.StiffnessMediumLow),
        label = "pill_bg"
    )

    Surface(
        modifier = modifier
            .graphicsLayer {
                scaleX = scale
                scaleY = scale
            }
            .clip(RoundedCornerShape(16.dp))
            .clickable(
                interactionSource = interactionSource,
                indication = androidx.compose.material3.ripple(color = accent.glow),
                role = Role.Button,
                onClick = onClick
            ),
        shape = RoundedCornerShape(16.dp),
        color = bgColor,
        border = BorderStroke(
            width = 1.dp,
            color = if (selected) accent.glow.copy(alpha = 0.8f) else accent.borderGlow.copy(alpha = 0.45f)
        )
    ) {
        Box(
            modifier = Modifier.padding(horizontal = 12.dp, vertical = 10.dp),
            contentAlignment = Alignment.Center
        ) {
            content()
        }
    }
}

/**
 * 120fps Vsync-aware Canvas motion graphic visualizing real-time media pipeline throughput.
 */
@Composable
fun EnginePipelineVisualizer(
    isProcessing: Boolean,
    progress: Float,
    stageLabel: String,
    fpsLabel: String,
    mbpsLabel: String,
    modifier: Modifier = Modifier
) {
    val accent = LocalTmxAccent.current
    val infiniteTransition = rememberInfiniteTransition(label = "pipeline_wave")
    val phase by infiniteTransition.animateFloat(
        initialValue = 0f,
        targetValue = (2f * PI).toFloat(),
        animationSpec = infiniteRepeatable(
            animation = tween(durationMillis = if (isProcessing) 1200 else 3200, easing = LinearEasing)
        ),
        label = "wave_phase"
    )

    LiquidGlassCard(
        modifier = modifier,
        highlightActive = isProcessing
    ) {
        Column(modifier = Modifier.padding(14.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
            Row(
                modifier = Modifier.fillMaxWidth(),
                horizontalArrangement = Arrangement.spacedBy(10.dp),
                verticalAlignment = Alignment.CenterVertically
            ) {
                Text(
                    text = if (isProcessing) "ENGINE ACTIVE • $stageLabel" else "PIPELINE STANDBY • $stageLabel",
                    style = MaterialTheme.typography.labelMedium,
                    color = accent.glow,
                    maxLines = 1,
                    overflow = TextOverflow.Ellipsis,
                    modifier = Modifier.weight(1f)
                )
                Text(
                    text = "$fpsLabel • $mbpsLabel",
                    style = MaterialTheme.typography.labelMedium,
                    color = SpecularWhite,
                    maxLines = 1,
                    softWrap = false
                )
            }

            Canvas(
                modifier = Modifier
                    .fillMaxWidth()
                    .height(64.dp)
            ) {
                val w = size.width
                val h = size.height
                val midY = h * 0.5f
                val amp = if (isProcessing) h * 0.32f else h * 0.14f

                val path1 = Path()
                val path2 = Path()
                val steps = 48
                for (i in 0..steps) {
                    val t = i.toFloat() / steps.toFloat()
                    val x = t * w
                    val y1 = midY + sin(t * 9f + phase) * amp * (0.4f + 0.6f * sin(t * PI).toFloat())
                    val y2 = midY + sin(t * 6f - phase * 1.3f) * (amp * 0.65f)
                    if (i == 0) {
                        path1.moveTo(x, y1)
                        path2.moveTo(x, y2)
                    } else {
                        path1.lineTo(x, y1)
                        path2.lineTo(x, y2)
                    }
                }

                drawPath(
                    path = path2,
                    brush = Brush.horizontalGradient(listOf(accent.secondary, accent.primary.copy(alpha = 0.4f))),
                    style = Stroke(width = 3f, cap = StrokeCap.Round)
                )
                drawPath(
                    path = path1,
                    brush = Brush.horizontalGradient(listOf(accent.primary, accent.glow, accent.primary)),
                    style = Stroke(width = 4.5f, cap = StrokeCap.Round)
                )

                // Pipeline nodes: DEMUX -> GL/SURFACE -> CODEC -> HDR10 -> MUX
                val nodes = 5
                for (n in 0 until nodes) {
                    val nx = w * (0.08f + n * 0.21f)
                    val activeNode = !isProcessing || (n.toFloat() / (nodes - 1)) <= progress.coerceAtLeast(0.1f)
                    drawCircle(
                        color = if (activeNode) accent.glow else accent.secondary.copy(alpha = 0.5f),
                        radius = if (activeNode) 7f else 5f,
                        center = Offset(nx, midY)
                    )
                }
            }
        }
    }
}
