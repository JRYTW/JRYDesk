package app.jrydesk.android.ui

import androidx.compose.ui.focus.focusProperties
import androidx.compose.foundation.focusGroup
import androidx.activity.compose.PredictiveBackHandler
import androidx.compose.animation.core.Animatable
import androidx.compose.animation.core.spring
import androidx.compose.animation.core.tween
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.gestures.Orientation
import androidx.compose.foundation.gestures.detectTapGestures
import androidx.compose.foundation.gestures.draggable
import androidx.compose.foundation.gestures.rememberDraggableState
import androidx.compose.foundation.interaction.MutableInteractionSource
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.BoxWithConstraints
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.WindowInsets
import androidx.compose.foundation.layout.WindowInsetsSides
import androidx.compose.foundation.layout.fillMaxHeight
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.ime
import androidx.compose.foundation.layout.only
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.safeDrawing
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.union
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.layout.windowInsetsPadding
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.key
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.rememberUpdatedState
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.alpha
import androidx.compose.ui.draw.clip
import androidx.compose.ui.draw.shadow
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.clearAndSetSemantics
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.onClick
import androidx.compose.ui.semantics.paneTitle
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.min
import androidx.compose.ui.unit.sp
import app.jrydesk.android.app
import app.jrydesk.core.t
import kotlin.coroutines.cancellation.CancellationException
import kotlin.math.max
import kotlinx.coroutines.launch

/**
 * A sheet from the lower edge, or from the side on a phone that lies on its side. It covers half the screen and
 * can be pulled up; `tall` pages start high. Another `page` starts at its top. `close` in the content slides it away first.
 */
@Composable
fun Sheet(title: String, onClose: () -> Unit, onBack: (() -> Unit)? = null, tall: Boolean = false, scroll: Boolean = true, page: Any = title, content: @Composable (close: () -> Unit) -> Unit) {
    val still = LocalStill.current
    val scope = rememberCoroutineScope()
    /** 0 is open, 1 is out of sight. */
    val away = remember { Animatable(if (still) 0f else 1f) }
    var high by rememberSaveable { mutableStateOf(tall) }
    val closed by rememberUpdatedState(onClose)
    LaunchedEffect(tall) { if (tall) high = true }
    LaunchedEffect(Unit) { away.animateTo(0f, spring(dampingRatio = 0.9f, stiffness = 420f)) }
    val close: () -> Unit = {
        scope.launch {
            if (!still) away.animateTo(1f, tween(180))
            closed()
        }
    }
    val back by rememberUpdatedState(onBack)
    PredictiveBackHandler { progress ->
        val inside = back
        try {
            progress.collect { if (inside == null && !still) away.snapTo(it.progress * 0.25f) }
            if (inside != null) inside() else close()
        } catch (e: CancellationException) {
            scope.launch { away.animateTo(0f) }
            throw e
        }
    }
    BoxWithConstraints(Modifier.fillMaxSize()) {
        val side = maxWidth > maxHeight
        val all = maxHeight
        val beside = min(430.dp, maxWidth * 0.62f)
        Box(
            Modifier.fillMaxSize().graphicsLayer { alpha = 1 - away.value }.background(Papers.Shade.copy(alpha = 0.5f))
                .focusProperties { canFocus = false }.clickable(remember { MutableInteractionSource() }, null, onClick = close)
                .clearAndSetSemantics {},
        )
        val insets = WindowInsets.safeDrawing.union(WindowInsets.ime)
        val shape = if (side) RoundedCornerShape(topStart = 28.dp, bottomStart = 28.dp) else RoundedCornerShape(topStart = 28.dp, topEnd = 28.dp)
        val drag = rememberDraggableState { dy -> scope.launch { away.snapTo((away.value + dy / (all.value * 1.5f)).coerceIn(-0.1f, 1f)) } }
        Column(
            (if (side) Modifier.align(Alignment.CenterEnd).fillMaxHeight().width(beside)
            else Modifier.align(Alignment.BottomCenter).widthIn(max = 640.dp).fillMaxWidth().padding(top = 40.dp).heightIn(max = if (high) all else all * 0.62f))
                .keepsFocus().focusGroup()
                .graphicsLayer { if (side) translationX = away.value * size.width else translationY = away.value * size.height }
                .shadow(12.dp, shape, clip = false).background(paper.background, shape).edged(shape)
                // What the fingers do here does not reach the picture below.
                .pointerInput(Unit) { detectTapGestures {} }
                .semantics { paneTitle = title }
                .testTag("sheet")
                .windowInsetsPadding(insets.only(WindowInsetsSides.Bottom + if (side) WindowInsetsSides.Vertical + WindowInsetsSides.End else WindowInsetsSides.Horizontal)).then(if (LocalTv.current) Modifier.padding(top = 16.dp, bottom = 16.dp, end = 26.dp) else Modifier),
        ) {
            Column(
                Modifier.fillMaxWidth().draggable(drag, Orientation.Vertical, onDragStopped = { speed ->
                    when {
                        away.value > 0.14f || speed > 1800 -> if (high && !tall && speed < 3000 && away.value < 0.4f) { high = false; away.animateTo(0f) } else close()
                        else -> {
                            if (away.value < -0.02f || speed < -600) high = true
                            away.animateTo(0f)
                        }
                    }
                }, enabled = !side),
                horizontalAlignment = Alignment.CenterHorizontally,
            ) {
                if (!side) Box(Modifier.padding(top = 9.dp).height(5.dp).fillMaxWidth(0.12f).background(paper.line, CircleShape))
                Row(Modifier.fillMaxWidth().padding(start = if (onBack == null) 20.dp else 6.dp, end = 6.dp, top = 2.dp), verticalAlignment = Alignment.CenterVertically) {
                    if (onBack != null) IconButton(Icons.BACK, t("返回"), onBack)
                    Txt(title, Modifier.weight(1f).semantics { heading() }, 19.sp, FontWeight.Bold, maxLines = 1)
                    IconButton(Icons.CLOSE, t("關閉"), close, Modifier.testTag("sheet-close"))
                }
            }
            Box(Modifier.takesFocus(page).then(if (scroll) Modifier.verticalScroll(key(page) { rememberScrollState() }) else Modifier).fillMaxWidth().padding(start = 18.dp, end = 18.dp, top = 6.dp, bottom = 20.dp)) { content(close) }
        }
    }
}
