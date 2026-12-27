package app.jrydesk.android.ui

import android.graphics.Canvas
import android.graphics.Paint
import android.graphics.Path
import androidx.compose.animation.core.Animatable
import androidx.compose.animation.core.tween
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.remember
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.shadow
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.Shape
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.graphics.toArgb
import androidx.compose.ui.unit.dp
import app.jrydesk.core.PaperPath
import app.jrydesk.core.PaperPoint
import app.jrydesk.core.PaperSheet
import app.jrydesk.core.PaperStep
import kotlinx.coroutines.delay

// Paths of the core count in dp; `k` turns them into pixels.

fun PaperPath.addTo(path: Path, k: Float, dx: Float = 0f, dy: Float = 0f) {
    fun x(p: PaperPoint) = p.x.toFloat() * k + dx
    fun y(p: PaperPoint) = p.y.toFloat() * k + dy
    for (step in steps) when (step) {
        is PaperStep.Move -> path.moveTo(x(step.to), y(step.to))
        is PaperStep.Line -> path.lineTo(x(step.to), y(step.to))
        is PaperStep.Curve -> path.cubicTo(x(step.a), y(step.a), x(step.b), y(step.b), x(step.to), y(step.to))
        PaperStep.Close -> path.close()
    }
}

fun PaperPath.toPath(k: Float, dx: Float = 0f, dy: Float = 0f) = Path().also { addTo(it, k, dx, dy) }

/** The sheet with its opening. */
fun PaperSheet.toPath(k: Float, dx: Float = 0f, dy: Float = 0f) = path.toPath(k, dx, dy).also { opening?.addTo(it, k, dx, dy) }

fun paperPaint(fill: Color) = Paint(Paint.ANTI_ALIAS_FLAG).apply { color = fill.toArgb() }

/** Android before 9 draws no soft shadows for shapes; there the sharp edge below the paper is all there is. */
fun Paint.shadow(radius: Float, dy: Float, alpha: Float) = apply {
    if (alpha > 0) setShadowLayer(radius.coerceAtLeast(0.1f), 0f, dy, Papers.Shade.copy(alpha = alpha).toArgb()) else clearShadowLayer()
}

/** A drawn thing with its shadow, the light coming from above. */
fun Canvas.drawSheet(path: Path, fill: Color, lift: Float, k: Float) {
    if (lift > 0) drawPath(path, paperPaint(fill).shadow(6 * lift * k, 3 * lift * k, 0.28f))
    drawPath(path, paperPaint(fill))
}

/** A line around it in high contrast. */
@Composable
fun Modifier.edged(shape: Shape): Modifier = paper.edge?.let { border(it, shape) } ?: this

/** A plain card behind the content. `lift` above 0 floats over what is below. */
@Composable
fun Modifier.paper(fill: Color, radius: Float = 16f, lift: Float = 0f): Modifier {
    val shape = RoundedCornerShape(radius.dp)
    return (if (lift > 0) shadow((lift * 6).dp, shape, clip = false) else this).background(fill, shape).edged(shape)
}

/** For fields. */
@Composable
fun Modifier.well(fill: Color, radius: Float = 12f) = background(fill, RoundedCornerShape(radius.dp)).edged(RoundedCornerShape(radius.dp))

/** Fades in from a little below. */
@Composable
fun Modifier.standsUp(delayMs: Long = 0): Modifier {
    if (LocalStill.current) return this
    val up = remember { Animatable(0f) }
    LaunchedEffect(Unit) {
        delay(delayMs)
        up.animateTo(1f, tween(220))
    }
    return graphicsLayer {
        translationY = (1 - up.value) * 16 * density
        alpha = up.value
    }
}
