package app.jrydesk.android.remote

import androidx.activity.compose.BackHandler
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.gestures.awaitEachGesture
import androidx.compose.foundation.gestures.awaitFirstDown
import androidx.compose.foundation.gestures.detectTapGestures
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.BoxScope
import androidx.compose.foundation.layout.BoxWithConstraints
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.offset
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.safeDrawingPadding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateMapOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberUpdatedState
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.alpha
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.input.pointer.PointerId
import androidx.compose.ui.input.pointer.changedToDown
import androidx.compose.ui.input.pointer.changedToUp
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.input.pointer.positionChange
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import app.jrydesk.android.AppModel
import app.jrydesk.android.ui.Choice
import app.jrydesk.android.ui.Choices
import app.jrydesk.android.ui.Field
import app.jrydesk.android.ui.Icon
import app.jrydesk.android.ui.IconButton
import app.jrydesk.android.ui.Icons
import app.jrydesk.android.ui.Kind
import app.jrydesk.android.ui.NightTheme
import app.jrydesk.android.ui.PaperButton
import app.jrydesk.android.ui.PaperCard
import app.jrydesk.android.ui.Sheet
import app.jrydesk.android.ui.Slider
import app.jrydesk.android.ui.Txt
import app.jrydesk.android.ui.paper
import app.jrydesk.android.ui.rememberConfirm
import app.jrydesk.core.InputSender
import app.jrydesk.core.MouseButton
import app.jrydesk.core.Pad
import app.jrydesk.core.PadKind
import app.jrydesk.core.PadSet
import app.jrydesk.core.Pads
import app.jrydesk.core.PointerMode
import app.jrydesk.core.t
import kotlin.math.hypot

private const val TAP_MS = 220L
private const val TAP_DP = 8f

/** Which keys are on the screen. */
@Composable
fun PadsPage(model: AppModel, host: String, onEdit: (PadSet) -> Unit, close: () -> Unit) {
    val prefs by model.store.prefs.collectAsState()
    val book = prefs.pads
    val used = book.usedWith(host)?.id
    fun use(id: Int?) = model.store.setPrefs { copy(pads = pads.use(host, id)) }
    Column(verticalArrangement = Arrangement.spacedBy(12.dp)) {
        Choices(listOf(Choice("0", t("不使用"), "")), (used ?: 0).toString()) {
            use(null)
            close()
        }
        for (s in book.sets) Row(Modifier.fillMaxWidth(), Arrangement.spacedBy(4.dp), Alignment.CenterVertically) {
            Box(Modifier.weight(1f)) {
                Choices(listOf(Choice(s.id.toString(), s.name, "")), (used ?: 0).toString()) {
                    use(s.id)
                    close()
                }
            }
            IconButton(Icons.PEN, t("編輯 {name}", "name" to s.name), {
                use(s.id)
                onEdit(s)
            })
        }
        if (book.sets.size < Pads.MAX_SETS) PaperButton(t("新增一組"), {
            val set = Pads.starter(book.nextId, t("按鍵 {n}", "n" to book.nextId))
            model.store.setPrefs { copy(pads = pads.save(set).use(host, set.id)) }
            onEdit(set)
        }, Modifier.testTag("pads-new"))
    }
}

/** Pixels of one point of a pad, in dp. */
private fun scaleOf(w: Dp, h: Dp) = (minOf(w, h).value / 400f).coerceAtMost(1.6f)

@Composable
private fun Face(p: Pad, w: Dp, h: Dp, alpha: Float, down: Boolean = false, picked: Boolean = false, knob: Offset? = null) {
    val scale = scaleOf(w, h)
    val size = (p.size.toFloat() * scale).dp
    val look = p.kind == PadKind.LOOK
    val shape = if (look) RoundedCornerShape(18) else CircleShape
    val ink = if (down) paper.onSun else Color.White
    Box(
        Modifier.offset(w * p.x.toFloat() - size / 2, h * p.y.toFloat() - size / 2).size(size).alpha(alpha)
            .background(if (look) Color.Transparent else if (down) paper.sun else Color(0x80141619), shape)
            .border(if (picked) 3.dp else 1.5.dp, if (picked) paper.sun else Color.White.copy(alpha = if (look) 0.45f else 0.75f), shape),
        Alignment.Center,
    ) {
        val text = (p.size.toFloat() * scale * 0.3f).coerceIn(9f, 20f).sp
        when (p.kind) {
            PadKind.KEY -> Txt(Pads.name(p.codes[0]), size = text, weight = FontWeight.Bold, color = ink, maxLines = 1)
            PadKind.MOUSE -> Icon(when (p.button) { MouseButton.LEFT -> Icons.MOUSE_LEFT; MouseButton.RIGHT -> Icons.MOUSE_RIGHT; MouseButton.MIDDLE -> Icons.MOUSE }, size = size * 0.46f, tint = ink)
            PadKind.LOOK -> Icon(Icons.EYE, Modifier.alpha(0.6f), 22.dp, Color.White)
            PadKind.STICK -> {
                p.codes.zip(listOf(Alignment.TopCenter, Alignment.CenterStart, Alignment.BottomCenter, Alignment.CenterEnd)).forEach { (code, at) ->
                    Txt(Pads.name(code), Modifier.align(at).padding(size * 0.06f), 11.sp, FontWeight.Bold, Color.White)
                }
                val far = size * 0.25f
                Box(Modifier.offset(far * (knob?.x ?: 0f), far * (knob?.y ?: 0f)).size(size * 0.38f).background(Color.White.copy(alpha = 0.8f), CircleShape))
            }
        }
    }
}

private class Finger(val pad: Pad?, val at: Long, var moved: Float = 0f)

/**
 * The keys while they are in use. It takes every finger, because a view below would see those on the keys too: next to the keys a finger
 * moves the cursor, and a tap clicks.
 */
@Composable
fun PadLayer(set: PadSet, input: InputSender, stage: RemoteStage, speed: Double) = BoxWithConstraints(Modifier.fillMaxSize().testTag("pads")) {
    val w = maxWidth
    val h = maxHeight
    val down = remember(set) { mutableStateMapOf<Int, Offset>() }
    val pace by rememberUpdatedState(speed)
    val keys = remember(set) { HashSet<String>() }
    fun press(p: Pad, on: Boolean) = if (p.kind == PadKind.MOUSE) input.button(p.button, on) else input.key(p.codes[0], on)
    fun steer(p: Pad, x: Float, y: Float) = Pads.stick(x.toDouble(), y.toDouble()).forEachIndexed { i, on ->
        val code = p.codes[i]
        if (on && keys.add(code)) input.key(code, true) else if (!on && keys.remove(code)) input.key(code, false)
    }
    DisposableEffect(set) {
        onDispose {
            keys.forEach { input.key(it, false) }
            for (p in set.pads) if (p.id in down && p.kind != PadKind.STICK && p.kind != PadKind.LOOK) press(p, false)
        }
    }
    Box(Modifier.fillMaxSize().pointerInput(set) {
        val fingers = HashMap<PointerId, Finger>()
        fun half(p: Pad) = (p.size.toFloat() * scaleOf(size.width.toDp(), size.height.toDp())).dp.toPx() / 2
        fun middle(p: Pad) = Offset(size.width * p.x.toFloat(), size.height * p.y.toFloat())
        fun push(p: Pad, at: Offset) {
            val d = (at - middle(p)) / half(p)
            val far = maxOf(1f, d.getDistance())
            down[p.id] = d / far
            steer(p, d.x / far, d.y / far)
        }
        awaitPointerEventScope {
            while (true) {
                for (c in awaitPointerEvent().changes) {
                    val f = fingers[c.id]
                    if (f == null && c.changedToDown()) {
                        // The view area is large and lies below the others.
                        val hit = set.pads.filter { (c.position - middle(it)).let { d -> hypot(d.x, d.y) } <= half(it) * (if (it.kind == PadKind.LOOK) 1.2f else 1.1f) }
                        val pad = hit.lastOrNull { it.kind != PadKind.LOOK } ?: hit.lastOrNull()
                        fingers[c.id] = Finger(pad, c.uptimeMillis)
                        when (pad?.kind) {
                            PadKind.STICK -> push(pad, c.position)
                            PadKind.KEY, PadKind.MOUSE -> if (pad.hold && pad.id in down) {
                                down.remove(pad.id)
                                press(pad, false)
                            } else {
                                down[pad.id] = Offset.Zero
                                press(pad, true)
                            }
                            else -> {}
                        }
                    } else if (f != null && (c.changedToUp() || !c.pressed)) {
                        fingers.remove(c.id)
                        val pad = f.pad
                        when (pad?.kind) {
                            PadKind.STICK -> {
                                down.remove(pad.id)
                                steer(pad, 0f, 0f)
                            }
                            PadKind.KEY, PadKind.MOUSE -> if (!pad.hold && down.remove(pad.id) != null) press(pad, false)
                            PadKind.LOOK -> {}
                            null -> if (c.uptimeMillis - f.at < TAP_MS && f.moved < TAP_DP.dp.toPx()) stage.tapAt(c.position.x, c.position.y)
                        }
                    } else if (f != null) {
                        val d = c.positionChange()
                        f.moved += d.getDistance()
                        // A finger on a mouse button aims too, as in any game for phones.
                        if (f.pad?.kind == PadKind.STICK) push(f.pad, c.position)
                        else if (f.pad?.kind != PadKind.KEY && (f.pad != null || f.moved >= TAP_DP.dp.toPx())) input.moveBy(d.x.toDp().value * 2 * pace, d.y.toDp().value * 2 * pace, raw = f.pad != null)
                    }
                    c.consume()
                }
            }
        }
    })
    for (p in set.pads) Face(p, w, h, set.opacity.toFloat(), down = p.id in down && p.kind != PadKind.STICK, knob = down[p.id])
}

/** Moves the keys around, and says what they are. */
@Composable
fun PadEditor(model: AppModel, start: PadSet, onClose: () -> Unit) = NightTheme {
    var set by remember { mutableStateOf(start) }
    var picked by remember { mutableStateOf<Int?>(null) }
    var choosing by remember { mutableStateOf(false) }
    val pad = set.pads.find { it.id == picked }
    fun change(id: Int, how: Pad.() -> Pad) { set = set.copy(pads = set.pads.map { if (it.id == id) it.how() else it }) }
    fun done() {
        model.store.setPrefs { copy(pads = pads.save(set.copy(name = set.name.trim().ifEmpty { start.name }))) }
        onClose()
    }
    val remove = rememberConfirm {
        model.store.setPrefs { copy(pads = pads.drop(set.id)) }
        onClose()
    }
    BackHandler(onBack = ::done)
    BoxWithConstraints(Modifier.fillMaxSize().background(Color.Black.copy(alpha = 0.35f)).testTag("pad-editor")) {
        val w = maxWidth
        val h = maxHeight
        for (p in set.pads) Face(p, w, h, set.opacity.toFloat().coerceAtLeast(0.7f), picked = p.id == picked)
        Box(Modifier.fillMaxSize().pointerInput(Unit) {
            awaitEachGesture {
                val first = awaitFirstDown()
                fun half(p: Pad) = (p.size.toFloat() * scaleOf(size.width.toDp(), size.height.toDp())).dp.toPx() / 2
                val hit = set.pads.filter { (first.position - Offset(size.width * it.x.toFloat(), size.height * it.y.toFloat())).getDistance() <= half(it) * 1.1f }
                val chosen = (hit.lastOrNull { it.kind != PadKind.LOOK } ?: hit.lastOrNull())?.id
                picked = chosen
                val (across, tall) = size
                do {
                    val e = awaitPointerEvent()
                    val c = e.changes.firstOrNull { it.id == first.id } ?: break
                    val d = c.positionChange()
                    if (chosen != null && d != Offset.Zero) change(chosen) { copy(x = (x + d.x / across).coerceIn(0.0, 1.0), y = (y + d.y / tall).coerceIn(0.0, 1.0)) }
                    c.consume()
                } while (c.pressed)
            }
        })
        Bar {
            if (pad != null) {
                when (pad.kind) {
                    PadKind.STICK -> Small(pad.codes.joinToString(" ") { Pads.name(it) }) { change(pad.id) { copy(codes = if (codes == Pads.WASD) Pads.ARROWS else Pads.WASD) } }
                    PadKind.MOUSE -> Small(when (pad.button) { MouseButton.LEFT -> t("左鍵"); MouseButton.RIGHT -> t("右鍵"); MouseButton.MIDDLE -> t("中鍵") }) {
                        change(pad.id) { copy(button = MouseButton.entries[(button.ordinal + 1) % 3]) }
                    }
                    PadKind.KEY -> Small(Pads.name(pad.codes[0])) { choosing = true }
                    PadKind.LOOK -> {}
                }
                if (pad.kind == PadKind.KEY || pad.kind == PadKind.MOUSE) Small(t("按住"), pad.hold) { change(pad.id) { copy(hold = !hold) } }
                Slider(pad.size.toFloat(), { change(pad.id) { copy(size = it.toDouble()) } }, Pads.MIN_SIZE.toFloat()..Pads.MAX_SIZE.toFloat(), t("大小"), Modifier.width(130.dp))
                IconButton(Icons.TRASH, t("刪除"), { set = set.copy(pads = set.pads - pad) }, tint = paper.ink)
            } else {
                if (set.pads.size < Pads.MAX_PADS) for ((kind, name) in listOf(PadKind.KEY to t("按鍵"), PadKind.STICK to t("搖桿"), PadKind.LOOK to t("視角"), PadKind.MOUSE to t("滑鼠"))) Small("+ $name") {
                    val p = Pad(Pads.nextId(set.pads), kind, 0.5, 0.45)
                    set = set.copy(pads = set.pads + p)
                    picked = p.id
                }
                Field(set.name, { set = set.copy(name = it) }, t("名稱"), Modifier.width(130.dp), maxLength = Pads.MAX_NAME)
                Slider(set.opacity.toFloat(), { set = set.copy(opacity = it.toDouble()) }, 0.2f..1f, t("不透明度"), Modifier.width(120.dp))
                IconButton(Icons.TRASH, if (remove.asking) t("再按一次刪除") else t("刪除這一組"), remove.tap, tint = if (remove.asking) paper.danger else paper.ink)
            }
            PaperButton(t("完成"), ::done, Modifier.testTag("pads-done"), Kind.GO, wide = false)
        }
    }
    if (choosing && pad != null) Sheet(t("選擇按鍵"), { choosing = false }) { close ->
        FlowRow(horizontalArrangement = Arrangement.spacedBy(8.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
            for (code in Pads.CODES) Small(Pads.name(code), code == pad.codes[0]) {
                change(pad.id) { copy(codes = listOf(code)) }
                close()
            }
        }
    }
}

@Composable
private fun BoxScope.Bar(content: @Composable () -> Unit) = FlowRow(
    Modifier.align(Alignment.TopCenter).safeDrawingPadding().padding(8.dp).paper(paper.surface, 16f, 1.2f).pointerInput(Unit) { detectTapGestures {} }.padding(horizontal = 10.dp, vertical = 6.dp),
    Arrangement.spacedBy(8.dp, Alignment.CenterHorizontally), Arrangement.spacedBy(4.dp), itemVerticalAlignment = Alignment.CenterVertically,
) { content() }

@Composable
private fun Small(text: String, on: Boolean = false, onClick: () -> Unit) = PaperCard(onClick, Modifier.semantics { contentDescription = text }, if (on) paper.accent else paper.raise, 10f, selected = on) {
    Box(Modifier.padding(horizontal = 14.dp, vertical = 11.dp), Alignment.Center) { Txt(text, size = 15.sp, weight = FontWeight.SemiBold, color = if (on) paper.onAccent else paper.ink, maxLines = 1) }
}
