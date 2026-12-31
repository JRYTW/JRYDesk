package app.jrydesk.android.remote

import androidx.compose.foundation.border
import android.view.KeyEvent
import android.content.Context
import android.os.SystemClock
import android.view.HapticFeedbackConstants
import android.view.accessibility.AccessibilityManager
import androidx.compose.animation.core.Animatable
import androidx.compose.animation.core.animateFloatAsState
import androidx.compose.animation.core.spring
import androidx.compose.animation.core.tween
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.gestures.awaitEachGesture
import androidx.compose.foundation.gestures.awaitFirstDown
import androidx.compose.foundation.gestures.detectDragGestures
import androidx.compose.foundation.gestures.detectTapGestures
import androidx.compose.foundation.interaction.MutableInteractionSource
import androidx.compose.foundation.interaction.PressInteraction
import androidx.compose.foundation.interaction.collectIsPressedAsState
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.offset
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.wrapContentSize
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.SideEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.key
import androidx.compose.runtime.mutableFloatStateOf
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.rememberUpdatedState
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.alpha
import androidx.compose.ui.draw.clip
import androidx.compose.ui.draw.drawWithCache
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Rect
import androidx.compose.ui.geometry.Size
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.Outline
import androidx.compose.ui.graphics.Shape
import androidx.compose.ui.graphics.StrokeCap
import androidx.compose.ui.graphics.TransformOrigin
import androidx.compose.ui.graphics.asComposePath
import androidx.compose.ui.graphics.drawscope.drawIntoCanvas
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.graphics.nativeCanvas
import androidx.compose.ui.input.pointer.PointerEventPass
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.platform.LocalView
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.LiveRegionMode
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.clearAndSetSemantics
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.liveRegion
import androidx.compose.ui.semantics.onClick
import androidx.compose.ui.semantics.role
import androidx.compose.ui.semantics.selected
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.unit.Density
import androidx.compose.ui.unit.IntOffset
import androidx.compose.ui.unit.LayoutDirection
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import app.jrydesk.android.app
import app.jrydesk.android.ui.Badge
import app.jrydesk.android.ui.Icon
import app.jrydesk.android.ui.Icons
import app.jrydesk.android.ui.LocalStill
import app.jrydesk.android.ui.Logo
import app.jrydesk.android.ui.Papers
import app.jrydesk.android.ui.Txt
import app.jrydesk.android.ui.color
import app.jrydesk.android.ui.drawSheet
import app.jrydesk.android.ui.paper
import app.jrydesk.android.ui.toPath
import app.jrydesk.core.FanDrag
import app.jrydesk.core.FanLayout
import app.jrydesk.core.PaperPath
import app.jrydesk.core.PaperPoint
import app.jrydesk.core.t
import kotlin.math.abs
import kotlinx.coroutines.coroutineScope
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch

enum class Leaf { BACK, HOME, KEYBOARD, MODE, DISPLAY, QUALITY, ACTIONS, DISCONNECT, CLIPBOARD, NOTIFICATIONS }

/** `note`: the current choice, on a second line. */
class LeafContent(val leaf: Leaf, val icon: Icons, val title: String, val note: String? = null, val twigs: List<Twig> = emptyList())

/** What a finger can go on to from a leaf; a tap on the leaf shows them first. */
class Twig(val label: String, val name: String, val on: Boolean, val pick: () -> Unit)

private const val SIDE = 58f
private const val GAP = 7f

/** The floating button and the fan of paper leaves that opens from it, away from the side it is at. Counts in dp. */
class FanState {
    /** Which side, and how far down (0..1). */
    var right by mutableStateOf(true)
    var down by mutableFloatStateOf(0.7f)
    var layout by mutableStateOf<FanLayout?>(null)
        private set
    /** What the leaves may cover. */
    var area by mutableStateOf(Rect.Zero)

    val isOpen get() = layout != null

    /** Without a side, it opens where the button is. */
    fun open(count: Int, right: Boolean = this.right, y: Float = home.y) {
        if (isOpen) return
        val inset = GAP + SIDE / 2
        layout = FanLayout.of(
            count, (if (right) area.right - inset else area.left + inset).toDouble(), y.toDouble(), right,
            FanLayout.Area(area.left.toDouble(), area.top.toDouble(), area.width.toDouble(), area.height.toDouble()),
        )
    }

    fun close() {
        letGo()
        layout = null
        at = null
        grown = null
        branches = emptyMap()
    }

    /** Where the twigs of each leaf that has some are, and the leaf whose twigs are out. */
    internal var branches: Map<Int, List<PaperPoint>> = emptyMap()
    internal var grown by mutableStateOf<Int?>(null)
    internal var tip by mutableStateOf<Int?>(null)
        private set
    internal var onTwig: ((leaf: Int, twig: Int) -> Unit)? = null

    // The finger that opened the fan goes on to a leaf.

    private var drag: FanDrag? = null
    var dragging by mutableStateOf(false)
        private set
    /** The leaf that letting go would pick. */
    var hot by mutableStateOf<Int?>(null)
        private set
    internal var onDropped: ((Int) -> Unit)? = null

    fun move(x: Float, y: Float, t: Long) {
        // The keyboard may still have to make room.
        val layout = layout ?: return
        val drag = drag ?: FanDrag(layout, x.toDouble(), y.toDouble(), t, branches).also {
            drag = it
            dragging = true
        }
        drag.move(x.toDouble(), y.toDouble(), t)
        look(drag)
    }

    private fun look(drag: FanDrag) {
        hot = drag.hot
        tip = drag.tip
        if (drag.grown != null || drag.hot != null) grown = drag.grown
    }

    internal fun tick(t: Long) {
        drag?.let { it.tick(t); look(it) }
    }

    /** Without a leaf under it, the fan stays open. */
    fun drop(t: Long) {
        val leaf = drag?.pick(t)
        val twig = drag?.tip
        letGo()
        if (leaf == null) return
        if (twig != null) onTwig?.invoke(leaf, twig)
        // Its twigs are out, and wait for a tap.
        else if (grown != leaf) onDropped?.invoke(leaf)
    }

    /** Where the arrow keys of a remote control are: a leaf, or [MORE] for the button. */
    var at by mutableStateOf<Int?>(null)
        private set

    /** With the fan open. True: used up. */
    fun onKey(e: KeyEvent, more: () -> Unit): Boolean {
        val count = layout?.leaves?.size ?: return false
        val now = at ?: 0
        val next = when (e.keyCode) {
            KeyEvent.KEYCODE_DPAD_UP -> if (now == MORE) count / 2 else (now - 1).coerceAtLeast(0)
            KeyEvent.KEYCODE_DPAD_DOWN -> if (now == MORE) count / 2 else (now + 1).coerceAtMost(count - 1)
            KeyEvent.KEYCODE_DPAD_LEFT -> if (right) count / 2 else MORE
            KeyEvent.KEYCODE_DPAD_RIGHT -> if (right) MORE else count / 2
            KeyEvent.KEYCODE_DPAD_CENTER, KeyEvent.KEYCODE_ENTER, KeyEvent.KEYCODE_NUMPAD_ENTER, KeyEvent.KEYCODE_BUTTON_A -> {
                if (e.action == KeyEvent.ACTION_UP && at != null) if (now == MORE) more() else onDropped?.invoke(now)
                return true
            }
            else -> return false
        }
        // The first press only shows where it is.
        if (e.action == KeyEvent.ACTION_DOWN) at = if (at == null) 0 else if (now != MORE && next != MORE && (e.keyCode == KeyEvent.KEYCODE_DPAD_LEFT || e.keyCode == KeyEvent.KEYCODE_DPAD_RIGHT)) now else next
        return true
    }

    fun start() {
        at = 0
    }

    fun letGo() {
        drag = null
        dragging = false
        hot = null
        tip = null
    }

    /** For fingers on a view whose corner is at `corner`. */
    fun edge(corner: () -> Pair<Float, Float> = { 0f to 0f }, open: (right: Boolean, y: Float) -> Unit) = object : FingerInput.Edge {
        override fun began(right: Boolean, y: Float) = open(right, y + corner().second)
        override fun moved(x: Float, y: Float, t: Long) = corner().let { move(x + it.first, y + it.second, t) }
        override fun lifted(t: Long) = drop(t)
        override fun cancelled() = letGo()
    }

    /** Where the middle of the button may be. */
    val room: Rect
        get() {
            val m = GAP + SIDE / 2
            return Rect(area.left + m, area.top + m, maxOf(area.left + m, area.right - m), maxOf(area.top + m, area.bottom - m))
        }

    val home get() = room.let { Offset(if (right) it.right else it.left, it.top + down * it.height) }

    companion object {
        const val MORE = -1
        /** Kept while the app runs. */
        val shared = FanState()
    }
}

/** Without `ball`, the button is only there while the fan is open, or for somebody who has the screen read out and cannot swipe in from an edge. */
@Composable
fun Fan(state: FanState, contents: List<LeafContent>, unread: Int, onOpen: () -> Unit, onMore: () -> Unit, ball: Boolean = true, onPick: (Leaf) -> Unit) {
    val layout = state.layout
    // The last fan stays for the moment in which it folds.
    var shown by remember { mutableStateOf(layout) }
    val still = LocalStill.current
    LaunchedEffect(layout) {
        if (layout == null && !still) delay(170)
        shown = layout
    }
    val fan = layout ?: shown
    if (fan != null) Leaves(state, fan, contents, open = layout != null, onPick, state::close)
    val context = LocalContext.current
    val read = remember { (context.getSystemService(Context.ACCESSIBILITY_SERVICE) as AccessibilityManager).isTouchExplorationEnabled }
    if (ball || read || fan != null) BallButton(state, unread, onOpen, onMore)
}

// ---------------------------------------------------------------------- leaves

private class LeafShape(private val length: Double, private val width: Double) : Shape {
    override fun createOutline(size: Size, layoutDirection: LayoutDirection, density: Density): Outline =
        Outline.Generic(PaperPath.leaf(length, width).toPath(density.density, size.width / 2, size.height).asComposePath())
}

@Composable
private fun Leaves(state: FanState, fan: FanLayout, contents: List<LeafContent>, open: Boolean, onPick: (Leaf) -> Unit, onClose: () -> Unit) {
    val still = LocalStill.current
    val shade by animateFloatAsState(if (open) 0.42f else 0f, tween(if (still) 0 else 160), label = "shade")
    var asking by remember { mutableStateOf(false) }
    LaunchedEffect(asking) {
        if (!asking) return@LaunchedEffect
        delay(3000)
        asking = false
    }
    val click by rememberUpdatedState { leaf: Leaf -> 
        val i = contents.indexOfFirst { it.leaf == leaf }
        if (leaf == Leaf.DISCONNECT && !asking) asking = true
        else if (contents[i].twigs.isNotEmpty() && state.grown != i) state.grown = i
        else onPick(leaf)
    }
    val now by rememberUpdatedState(contents)
    val scope = rememberCoroutineScope()
    DisposableEffect(state) {
        state.onDropped = { i ->
            now.getOrNull(i)?.leaf?.let { leaf ->
                click(leaf)
                // Everything in one movement: the fan does not wait for another tap, unless there is a question.
                if (state.isOpen && leaf != Leaf.DISCONNECT) scope.launch {
                    delay(700)
                    if (!state.dragging) state.close()
                }
            }
        }
        state.onTwig = { leaf, i -> now.getOrNull(leaf)?.twigs?.getOrNull(i)?.takeUnless { it.on }?.pick?.invoke() }
        onDispose {
            state.onDropped = null
            state.onTwig = null
        }
    }
    LaunchedEffect(state.dragging) {
        if (!state.dragging) return@LaunchedEffect
        delay(FanDrag.FLICK_MS)
        state.tick(SystemClock.uptimeMillis())
    }
    val view = LocalView.current
    LaunchedEffect(state.hot, state.tip) { if (state.hot != null) view.performHapticFeedback(HapticFeedbackConstants.CLOCK_TICK) }
    // Covers the whole screen, so that no touch reaches the picture while it is open.
    Box(Modifier.fillMaxSize().testTag("fan").background(Papers.Shade.copy(alpha = shade)).pointerInput(Unit) { detectTapGestures(onPress = { onClose() }) }) {
        // The middle one on top, like the fronds of a palm.
        for (i in contents.indices.sortedByDescending { abs(it - contents.size / 2) }) {
            val c = contents[i]
            val warning = c.leaf == Leaf.DISCONNECT && asking
            LeafView(fan, i, if (warning) LeafContent(c.leaf, c.icon, t("確定中斷？")) else c, warning, open, state.hot ?: state.at?.takeIf { it >= 0 }) { click(c.leaf) }
        }
        val branches = remember(fan, contents.map { it.twigs.size }) {
            contents.withIndex().filter { it.value.twigs.isNotEmpty() }.associate { (i, c) -> i to fan.twigs(c.twigs.size, i, state.right) }
        }
        SideEffect { if (open) state.branches = branches }
        state.grown?.takeIf { open }?.let { leaf ->
            contents[leaf].twigs.zip(branches[leaf].orEmpty()).forEachIndexed { i, (twig, place) -> key(leaf, i) { TwigView(twig, place, i, state.tip == i) } }
        }
    }
}

/** One of the numbers beyond the tip of a leaf. */
@Composable
private fun TwigView(twig: Twig, place: PaperPoint, index: Int, under: Boolean) {
    // The one that is there already cannot be picked.
    val hot = under && !twig.on
    val still = LocalStill.current
    val there = remember { Animatable(if (still) 1f else 0f) }
    LaunchedEffect(Unit) {
        delay(index * 18L)
        there.animateTo(1f, tween(if (still) 0 else 150))
    }
    val grown by animateFloatAsState(if (hot) 1.2f else 1f, tween(if (still) 0 else 90), label = "twig")
    val side = FanLayout.TWIG_SIDE
    val fill = if (hot) paper.sun else if (twig.on) paper.accent else paper.surface
    val ink = if (hot) paper.onSun else if (twig.on) paper.onAccent else paper.ink
    Box(
        Modifier.offset((place.x - side / 2).dp, (place.y - side / 2).dp).size(side.dp)
            .graphicsLayer {
                alpha = there.value
                scaleX = (0.5f + 0.5f * there.value) * grown
                scaleY = scaleX
            }
            .paper(fill, (side / 2).toFloat(), 1.3f).clip(CircleShape).clickable(enabled = !twig.on, role = Role.Button, onClick = twig.pick).testTag("twig-${twig.label}")
            .semantics {
                contentDescription = twig.name
                selected = twig.on
            },
        Alignment.Center,
    ) { Txt(twig.label, Modifier.clearAndSetSemantics {}, (18 / LocalDensity.current.fontScale).sp, FontWeight.ExtraBold, ink) }
}

/** Its base is at the palm; the words on it stay upright. */
@Composable
private fun LeafView(fan: FanLayout, index: Int, content: LeafContent, warning: Boolean, open: Boolean, hot: Int?, onClick: () -> Unit) {
    val still = LocalStill.current
    val unfolded = remember { Animatable(if (still) 1f else 0f) }
    LaunchedEffect(open) {
        if (still) return@LaunchedEffect
        if (open) {
            delay(index * 30L)
            unfolded.animateTo(1f, spring(dampingRatio = 0.68f, stiffness = 700f))
        } else {
            unfolded.animateTo(0f, tween(150))
        }
    }
    // The leaf turns over when it says something else.
    val turned = remember { Animatable(1f) }
    var front by remember { mutableStateOf(content) }
    var alarm by remember { mutableStateOf(warning) }
    LaunchedEffect(content.title, content.note, warning) {
        if (front.title == content.title && front.note == content.note && alarm == warning) return@LaunchedEffect
        if (!still) turned.animateTo(0f, tween(130))
        front = content
        alarm = warning
        turned.animateTo(1f, tween(if (still) 0 else 130))
    }
    val touch = remember { MutableInteractionSource() }
    val pressed by touch.collectIsPressedAsState()
    // The one under the finger comes forward, and the others step back.
    val grown by animateFloatAsState(if (hot == index) 1.13f else 1f, tween(if (still) 0 else 110), label = "grown")
    val faint by animateFloatAsState(if (hot != null && hot != index) 0.55f else 1f, tween(if (still) 0 else 110), label = "faint")
    val angle = Math.toDegrees(fan.leaves[index].angle).toFloat()
    val scale = (fan.length / FanLayout.LEAF_LENGTH).toFloat()
    val width = fan.width.toFloat()
    val length = fan.length.toFloat()
    val leaving = content.leaf == Leaf.DISCONNECT
    val fill = when {
        leaving -> if (alarm) Color(0xFFB3301F) else paper.dangerBackground
        index % 2 == 0 -> paper.surface
        else -> paper.raise
    }
    val ink = if (!leaving) paper.ink else if (alarm) Color.White else paper.danger
    val shape = remember(length, width) { LeafShape(fan.length, fan.width) }
    Box(
        Modifier
            .offset((fan.origin.x - width / 2).dp, (fan.origin.y - length).dp)
            .size(width.dp, length.dp)
            .graphicsLayer {
                val u = unfolded.value
                transformOrigin = TransformOrigin(0.5f, 1f)
                rotationZ = angle * (0.8f + 0.2f * u)
                scaleX = (0.12f + 0.88f * u) * turned.value.coerceAtLeast(0.02f) * grown
                scaleY = (0.12f + 0.88f * u) * grown
                alpha = u.coerceIn(0f, 1f) * faint
            }
            .drawWithCache {
                val path = PaperPath.leaf(fan.length, fan.width).toPath(density, size.width / 2, size.height)
                onDrawBehind {
                    drawIntoCanvas { it.nativeCanvas.drawSheet(path, if (pressed) fill.copy(alpha = 0.85f) else fill, 1.3f, density) }
                }
            },
    ) {
        Box(
            Modifier.fillMaxSize().clip(shape).clickable(touch, null, open, role = Role.Button, onClick = onClick).testTag("leaf-${content.leaf.name.lowercase()}")
                .semantics {
                    contentDescription = content.title + (content.note?.let { ", $it" } ?: "")
                    if (warning) liveRegion = LiveRegionMode.Assertive
                },
        )
        Column(
            Modifier.offset(y = (length * (0.5f - FanLayout.LABEL_AT.toFloat())).dp).align(Alignment.Center).wrapContentSize(unbounded = true)
                .graphicsLayer { rotationZ = -angle }.clearAndSetSemantics {},
            horizontalAlignment = Alignment.CenterHorizontally,
        ) {
            // Words of a fixed size: a leaf does not grow with the font.
            val grown = LocalDensity.current.fontScale
            Icon(front.icon, size = (24 * scale).dp, tint = if (leaving) ink else paper.accent)
            Txt(front.title, size = (maxOf(11f, 13.5f * scale) / grown).sp, weight = FontWeight.Bold, color = ink, align = TextAlign.Center)
            front.note?.let { Txt(it, size = (maxOf(10f, 11.5f * scale) / grown).sp, weight = FontWeight.SemiBold, color = ink) }
        }
    }
}

// ---------------------------------------------------------------------- button

/** Opens the fan. Drag to move it; it settles at the nearest side and fades while nobody needs it. */
@Composable
private fun BallButton(state: FanState, unread: Int, onOpen: () -> Unit, onMore: () -> Unit) {
    val still = LocalStill.current
    val scope = rememberCoroutineScope()
    val density = LocalDensity.current.density
    val view = LocalView.current
    val open = state.layout
    val target = open?.origin?.let { Offset(it.x.toFloat(), it.y.toFloat()) } ?: state.home
    val x = remember { Animatable(target.x) }
    val y = remember { Animatable(target.y) }
    var dragging by remember { mutableStateOf(false) }
    var touched by remember { mutableIntStateOf(0) }
    var idle by remember { mutableStateOf(false) }
    /** Held until the fan opened: the finger now goes for a leaf. */
    var held by remember { mutableStateOf(false) }
    val touch = remember { MutableInteractionSource() }
    val pressed by touch.collectIsPressedAsState()
    LaunchedEffect(target, dragging) {
        if (dragging) return@LaunchedEffect
        if (still) {
            x.snapTo(target.x)
            y.snapTo(target.y)
        } else coroutineScope {
            launch { x.animateTo(target.x, tween(240)) }
            launch { y.animateTo(target.y, tween(240)) }
        }
    }
    LaunchedEffect(touched, open, dragging, pressed) {
        idle = false
        if (open != null || dragging || pressed) return@LaunchedEffect
        delay(3500)
        idle = true
    }
    val fade by animateFloatAsState(if (idle) 0.55f else 1f, tween(if (idle) 500 else 100), label = "idle")
    val act by rememberUpdatedState {
        touched++
        if (open != null) onMore() else onOpen()
    }
    val label = (if (open != null) t("更多功能") else t("開啟選單")).let { if (unread > 0) t("{label}，{badge} 則未讀", "label" to it, "badge" to unread) else it }
    Box(
        Modifier
            .offset { IntOffset(((x.value - SIDE / 2) * density).toInt(), ((y.value - SIDE / 2) * density).toInt()) }
            .size(SIDE.dp)
            .graphicsLayer {
                alpha = fade
                scaleX = if (pressed) 0.94f else 1f
                scaleY = scaleX
            }
            .testTag("palm")
            .semantics {
                contentDescription = label
                role = Role.Button
                onClick { act(); true }
            }
            .pointerInput(Unit) {
                // Before the other two, which take nothing for a movement that is not theirs.
                awaitEachGesture {
                    val id = awaitFirstDown(requireUnconsumed = false, pass = PointerEventPass.Initial).id
                    held = false
                    while (true) {
                        val c = awaitPointerEvent(PointerEventPass.Initial).changes.firstOrNull { it.id == id } ?: break
                        if (held) {
                            // The button itself moves to where the fan has room.
                            if (c.pressed || !c.isConsumed) state.move(x.value - SIDE / 2 + c.position.x / density, y.value - SIDE / 2 + c.position.y / density, c.uptimeMillis)
                            if (!c.pressed) if (c.isConsumed) state.letGo() else state.drop(c.uptimeMillis)
                            c.consume()
                        }
                        if (!c.pressed) break
                    }
                    held = false
                }
            }
            .pointerInput(Unit) {
                detectDragGestures(
                    onDragStart = { dragging = !state.isOpen },
                    onDragEnd = {
                        if (dragging) {
                            val room = state.room
                            state.right = x.value > room.center.x
                            state.down = if (room.height > 0) ((y.value - room.top) / room.height).coerceIn(0f, 1f) else 0f
                        }
                        dragging = false
                    },
                    onDragCancel = { dragging = false },
                ) { _, by ->
                    if (!dragging) return@detectDragGestures
                    val room = state.room
                    scope.launch {
                        x.snapTo((x.value + by.x / density).coerceIn(room.left, room.right))
                        y.snapTo((y.value + by.y / density).coerceIn(room.top, room.bottom))
                    }
                }
            }
            .pointerInput(Unit) {
                detectTapGestures(
                    onPress = {
                        val press = PressInteraction.Press(it)
                        touch.emit(press)
                        tryAwaitRelease()
                        touch.emit(PressInteraction.Release(press))
                    },
                    onLongPress = {
                        if (!state.isOpen) {
                            held = true
                            view.performHapticFeedback(HapticFeedbackConstants.LONG_PRESS)
                            act()
                        }
                    },
                ) { act() }
            },
        Alignment.Center,
    ) {
        // The same cream paper by day and night: it lies on the picture of another computer.
        Box(Modifier.size((SIDE - 4).dp).then(if (state.at == FanState.MORE) Modifier.border(4.dp, paper.accent, CircleShape) else Modifier).paper(Color.White, 27f, 1.2f), Alignment.Center) {
            if (open != null) Txt(t("更多"), Modifier.clearAndSetSemantics {}, (15 / LocalDensity.current.fontScale).sp, FontWeight.Bold, Color(0xFF111111))
            else Logo(size = 30.dp, ink = Color(0xFF0A0A0A))
        }
        if (unread > 0) Badge(unread, Modifier.align(Alignment.TopEnd).offset(3.dp, (-3).dp).clearAndSetSemantics {})
    }
}
