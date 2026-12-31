package app.jrydesk.android.ui

import android.view.KeyEvent
import androidx.compose.animation.core.LinearEasing
import androidx.compose.animation.core.RepeatMode
import androidx.compose.animation.core.animateFloat
import androidx.compose.animation.core.infiniteRepeatable
import androidx.compose.animation.core.rememberInfiniteTransition
import androidx.compose.animation.core.tween
import androidx.compose.foundation.LocalIndication
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.combinedClickable
import androidx.compose.foundation.focusable
import androidx.compose.foundation.gestures.detectHorizontalDragGestures
import androidx.compose.foundation.gestures.detectTapGestures
import androidx.compose.foundation.interaction.MutableInteractionSource
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ColumnScope
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.RowScope
import androidx.compose.foundation.layout.defaultMinSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.selection.selectable
import androidx.compose.foundation.selection.selectableGroup
import androidx.compose.foundation.selection.toggleable
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.BasicText
import androidx.compose.foundation.text.BasicTextField
import androidx.compose.foundation.text.KeyboardActions
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.foundation.text.input.maxLength
import androidx.compose.material3.Switch
import androidx.compose.material3.SwitchDefaults
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.produceState
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.alpha
import androidx.compose.ui.draw.clip
import androidx.compose.ui.draw.drawBehind
import androidx.compose.ui.draw.drawWithContent
import androidx.compose.ui.geometry.CornerRadius
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Size
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.SolidColor
import androidx.compose.ui.graphics.compositeOver
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.input.key.onKeyEvent
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.platform.LocalSoftwareKeyboardController
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.LiveRegionMode
import androidx.compose.ui.semantics.ProgressBarRangeInfo
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.clearAndSetSemantics
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.liveRegion
import androidx.compose.ui.semantics.onClick
import androidx.compose.ui.semantics.progressBarRangeInfo
import androidx.compose.ui.semantics.role
import androidx.compose.ui.semantics.selected
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.semantics.setProgress
import androidx.compose.ui.semantics.stateDescription
import androidx.compose.ui.semantics.testTagsAsResourceId
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.input.VisualTransformation
import androidx.compose.ui.text.intl.LocaleList
import androidx.compose.ui.text.style.LineBreak
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.Density
import androidx.compose.ui.unit.TextUnit
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.min
import androidx.compose.ui.unit.sp
import androidx.compose.ui.window.Dialog
import app.jrydesk.android.Words
import app.jrydesk.android.app
import app.jrydesk.core.t
import app.jrydesk.core.text
import kotlin.math.abs
import kotlinx.coroutines.delay

// ------------------------------------------------------------------------ text

@Composable
fun Txt(
    text: String, modifier: Modifier = Modifier, size: TextUnit = 16.sp, weight: FontWeight = FontWeight.Normal, color: Color = LocalInk.current,
    align: TextAlign = TextAlign.Unspecified, maxLines: Int = Int.MAX_VALUE, digits: Boolean = false,
) = BasicText(
    text, modifier,
    TextStyle(
        color = color, fontSize = size, fontWeight = weight, textAlign = align, lineHeight = size * 1.42f, lineBreak = LineBreak.Paragraph,
        // Figures of one width, so that counting does not make them jump.
        fontFeatureSettings = if (digits) "tnum" else null,
        // Chinese and Japanese draw many of the same characters in their own way.
        localeList = LocaleList(Words.language.wire),
    ),
    maxLines = maxLines, overflow = TextOverflow.Ellipsis,
)

@Composable
fun Title(text: String, modifier: Modifier = Modifier) = Txt(text, modifier.semantics { heading() }, 18.sp, FontWeight.Bold)

@Composable
fun Muted(text: String, modifier: Modifier = Modifier, size: TextUnit = 14.sp, align: TextAlign = TextAlign.Unspecified) =
    Txt(text, modifier, size, color = paper.muted, align = align)

// --------------------------------------------------------------------- buttons

enum class Kind { MAIN, GO, PLAIN, STOP }

/** A card that can be pressed. */
@OptIn(androidx.compose.foundation.ExperimentalFoundationApi::class)
@Composable
fun PaperCard(
    onClick: () -> Unit, modifier: Modifier = Modifier, fill: Color = paper.surface, radius: Float = 14f, enabled: Boolean = true,
    selected: Boolean? = null, onLongClick: (() -> Unit)? = null, label: String? = null, content: @Composable () -> Unit,
) {
    val touch = remember { MutableInteractionSource() }
    val ripple = LocalIndication.current
    val shape = RoundedCornerShape(radius.dp)
    val click = if (selected != null) {
        Modifier.selectable(selected, touch, ripple, enabled, Role.RadioButton, onClick)
    } else {
        Modifier.combinedClickable(touch, ripple, enabled, label, Role.Button, onLongClick = onLongClick, onClick = onClick)
    }
    Box(
        modifier.ringed(shape)
            .clip(shape).background(fill).edged(shape)
            .then(click),
        propagateMinConstraints = true,
    ) { content() }
}

@Composable
fun PaperButton(
    text: String, onClick: () -> Unit, modifier: Modifier = Modifier, kind: Kind = Kind.PLAIN, enabled: Boolean = true,
    icon: Icons? = null, wide: Boolean = true,
) {
    val p = paper
    val (fill, ink) = when {
        !enabled -> p.raise to p.muted
        kind == Kind.MAIN || kind == Kind.GO -> p.accent to p.onAccent
        kind == Kind.STOP -> p.dangerBackground to p.danger
        else -> p.raise to p.accent
    }
    PaperCard(onClick, if (wide) modifier.fillMaxWidth() else modifier, fill, 14f, enabled) {
        Row(
            Modifier.heightIn(min = 50.dp).padding(horizontal = 18.dp, vertical = 8.dp),
            Arrangement.spacedBy(8.dp, Alignment.CenterHorizontally), Alignment.CenterVertically,
        ) {
            if (icon != null) Icon(icon, size = 20.dp, tint = ink)
            Txt(text, weight = FontWeight.SemiBold, color = ink, align = TextAlign.Center)
        }
    }
}

/** At least 48 dp to hit. */
@Composable
fun IconButton(icon: Icons, label: String, onClick: () -> Unit, modifier: Modifier = Modifier, tint: Color = paper.muted, enabled: Boolean = true) = Box(
    modifier.size(48.dp).ringed(CircleShape).clip(CircleShape).clickable(enabled, label, Role.Button, onClick = onClick).semantics { contentDescription = label },
    Alignment.Center,
) { Icon(icon, size = 22.dp, tint = if (enabled) tint else tint.copy(alpha = 0.35f)) }

@Composable
fun Link(text: String, onClick: () -> Unit, modifier: Modifier = Modifier, color: Color = paper.accent, enabled: Boolean = true) = Box(
    modifier.defaultMinSize(48.dp, 48.dp).ringed(CircleShape).clip(CircleShape).clickable(enabled, null, Role.Button, onClick = onClick).padding(horizontal = 10.dp),
    Alignment.Center,
) { Txt(text, size = 15.sp, weight = FontWeight.Bold, color = if (enabled) color else paper.muted, align = TextAlign.Center) }

/** One below the other, with a hairline between two. */
private class Lines : Arrangement.Vertical {
    private var tops by mutableStateOf(emptyList<Int>())

    override fun Density.arrange(totalSize: Int, sizes: IntArray, outPositions: IntArray) {
        var y = 0
        for ((i, size) in sizes.withIndex()) {
            outPositions[i] = y
            y += size
        }
        // Rows that are empty now have no line either.
        tops = sizes.indices.filter { it > 0 && sizes[it] > 0 && outPositions[it] > 0 }.map { outPositions[it] }
    }

    fun Modifier.lined(color: Color) = drawWithContent {
        drawContent()
        for (y in tops) drawLine(color, Offset(16.dp.toPx(), y.toFloat()), Offset(size.width, y.toFloat()), 0.7f * density)
    }
}

/** Rows that belong together, on one card. */
@Composable
fun Section(title: String = "", content: @Composable ColumnScope.() -> Unit) = Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
    val lines = remember { Lines() }
    if (title.isNotEmpty()) Txt(title, Modifier.padding(start = 14.dp).semantics { heading() }, 14.sp, FontWeight.Normal, paper.muted)
    Column(Modifier.fillMaxWidth().clip(RoundedCornerShape(14.dp)).background(paper.surface).edged(RoundedCornerShape(14.dp)).then(with(lines) { Modifier.lined(paper.line) }), lines, content = content)
}

/** A choice between a few, side by side. */
private val SegmentsShape = RoundedCornerShape(9.dp)
private val SegmentShape = RoundedCornerShape(7.dp)

@Composable
fun <T> Segments(items: List<Triple<T, String, String>>, value: T, onPick: (T) -> Unit, modifier: Modifier = Modifier, wide: Boolean = true) =
    Row(modifier.selectableGroup().clip(SegmentsShape).background(paper.raise).padding(2.dp)) {
        for ((id, label, tag) in items) {
            val on = id == value
            Box(
                (if (wide) Modifier.weight(1f) else Modifier).ringed(SegmentShape).clip(SegmentShape).background(if (on) (if (LocalDark.current) paper.line.compositeOver(paper.raise) else paper.surface) else Color.Transparent)
                    .selectable(on, role = Role.RadioButton) { onPick(id) }.testTag(tag).heightIn(min = if (wide) 40.dp else 34.dp).padding(horizontal = 12.dp, vertical = 5.dp),
                Alignment.Center,
            ) { Txt(label, size = 14.sp, weight = if (on) FontWeight.SemiBold else FontWeight.Medium, color = paper.ink, align = TextAlign.Center) }
        }
    }

/** One line of a page that does something. */
@Composable
fun PaperRow(icon: Icons, title: String, onClick: () -> Unit, note: String = "", danger: Boolean = false, filled: Boolean = false, tag: String = "") {
    val p = paper
    PaperCard(onClick, Modifier.fillMaxWidth().then(if (tag.isEmpty()) Modifier else Modifier.testTag(tag)), p.surface) {
        Row(Modifier.heightIn(min = 54.dp).padding(horizontal = 16.dp, vertical = 10.dp), Arrangement.spacedBy(14.dp), Alignment.CenterVertically) {
            Icon(icon, size = 22.dp, tint = if (danger) p.danger else p.accent, filled = filled)
            Column(Modifier.weight(1f)) {
                Txt(title, weight = FontWeight.SemiBold, color = if (danger) p.danger else p.ink)
                if (note.isNotEmpty()) Muted(note, size = 13.sp)
            }
        }
    }
}

/** A question of its own, for what costs somebody more than a tap to undo. */
@Composable
fun Ask(question: String, yes: String, onYes: () -> Unit, onClose: () -> Unit) = Dialog(onClose) {
    Column(Modifier.widthIn(max = 320.dp).clip(RoundedCornerShape(26.dp)).background(paper.background).padding(20.dp).semantics { testTagsAsResourceId = true }.testTag("ask"), Arrangement.spacedBy(18.dp), Alignment.CenterHorizontally) {
        Txt(question, Modifier.padding(top = 4.dp), 17.sp, FontWeight.SemiBold, align = TextAlign.Center)
        Row(horizontalArrangement = Arrangement.spacedBy(10.dp)) {
            PaperButton(t("取消"), onClose, Modifier.weight(1f))
            PaperButton(yes, { onClose(); onYes() }, Modifier.weight(1f).testTag("ask-yes"), Kind.STOP)
        }
    }
}

/** A question answered by a second tap within three seconds. */
class Confirm(val asking: Boolean, val tap: () -> Unit)

@Composable
fun rememberConfirm(action: () -> Unit): Confirm {
    var asking by remember { mutableStateOf(false) }
    LaunchedEffect(asking) {
        if (!asking) return@LaunchedEffect
        delay(3000)
        asking = false
    }
    return Confirm(asking) {
        if (asking) action()
        asking = !asking
    }
}

// ---------------------------------------------------------------------- fields

@Composable
fun Field(
    value: String, onChange: (String) -> Unit, label: String, modifier: Modifier = Modifier, hint: String = "", options: KeyboardOptions = KeyboardOptions.Default,
    onDone: (() -> Unit)? = null, maxLength: Int = 2000, lines: Int = 1, style: TextStyle = TextStyle(fontSize = 17.sp),
    hide: VisualTransformation = VisualTransformation.None, tag: String = "", tail: (@Composable () -> Unit)? = null,
) {
    val p = paper
    val tv = LocalTv.current
    val keyboard = LocalSoftwareKeyboardController.current
    BasicTextField(
        value, { onChange(it.take(maxLength)) },
        modifier.fillMaxWidth().ringed(RoundedCornerShape(12.dp)).typedByRemote().then(if (tag.isEmpty()) Modifier else Modifier.testTag(tag)).semantics { contentDescription = label },
        textStyle = style.copy(color = p.ink), singleLine = lines == 1, minLines = lines, maxLines = if (lines == 1) 1 else 6,
        keyboardOptions = options, keyboardActions = KeyboardActions {
            // On a television it takes the arrow keys as long as it is open.
            if (tv) keyboard?.hide()
            onDone?.invoke()
        }, cursorBrush = SolidColor(p.accent), visualTransformation = hide,
        decorationBox = { inner -> Well(hint.takeIf { value.isEmpty() }, style, tail, inner = inner) },
    )
}

@Composable
fun Well(hint: String?, style: TextStyle, tail: (@Composable () -> Unit)? = null, fill: Color? = paper.raise, inner: @Composable () -> Unit) = Row(
    (if (fill == null) Modifier else Modifier.well(fill)).heightIn(min = 50.dp).padding(start = 14.dp, end = if (tail == null) 14.dp else 3.dp),
    verticalAlignment = Alignment.CenterVertically,
) {
    Box(Modifier.weight(1f).padding(vertical = 8.dp), Alignment.CenterStart) {
        if (hint != null) BasicText(hint, Modifier.clearAndSetSemantics {}, style.copy(color = paper.muted), maxLines = 2)
        inner()
    }
    tail?.invoke()
}

@Composable
fun Labelled(label: String, content: @Composable ColumnScope.() -> Unit) = Column(verticalArrangement = Arrangement.spacedBy(6.dp)) {
    Txt(label, Modifier.clearAndSetSemantics {}, 15.sp, FontWeight.Bold)
    content()
}

/** Something that is on or off. */
@Composable
fun Check(checked: Boolean, onChange: (Boolean) -> Unit, title: String, note: String = "", tag: String = "") {
    val p = paper
    Row(
        Modifier.fillMaxWidth().ringed(RoundedCornerShape(10.dp), 10.dp).toggleable(checked, remember { MutableInteractionSource() }, null, role = Role.Switch, onValueChange = onChange)
            .then(if (tag.isEmpty()) Modifier else Modifier.testTag(tag)).heightIn(min = 54.dp).padding(vertical = 6.dp),
        Arrangement.spacedBy(12.dp), Alignment.CenterVertically,
    ) {
        Column(Modifier.weight(1f)) {
            Txt(title)
            if (note.isNotEmpty()) Muted(note, size = 13.sp)
        }
        Switch(
            checked, null,
            colors = SwitchDefaults.colors(
                checkedThumbColor = p.onAccent, checkedTrackColor = p.accent, uncheckedThumbColor = p.muted, uncheckedTrackColor = p.raise, uncheckedBorderColor = p.muted,
            ),
        )
    }
}

@Composable
fun Slider(value: Float, onChange: (Float) -> Unit, range: ClosedFloatingPointRange<Float>, label: String, modifier: Modifier = Modifier) {
    val p = paper
    val part = (value - range.start) / (range.endInclusive - range.start)
    fun at(x: Float, width: Int, inset: Float) = onChange(range.start + ((x - inset) / (width - 2 * inset)).coerceIn(0f, 1f) * (range.endInclusive - range.start))
    Box(
        modifier.fillMaxWidth().height(48.dp).ringed(RoundedCornerShape(12.dp))
            .onKeyEvent {
                val by = when (it.nativeKeyEvent.keyCode) {
                    KeyEvent.KEYCODE_DPAD_LEFT -> -1
                    KeyEvent.KEYCODE_DPAD_RIGHT -> 1
                    else -> return@onKeyEvent false
                }
                if (it.nativeKeyEvent.action == KeyEvent.ACTION_DOWN) onChange((value + by * (range.endInclusive - range.start) / 15).coerceIn(range))
                true
            }.focusable()
            .semantics {
                contentDescription = label
                progressBarRangeInfo = ProgressBarRangeInfo(value, range)
                setProgress { onChange(it.coerceIn(range)); true }
                stateDescription = "%.1f×".format(value)
            }
            .pointerInput(range) { detectTapGestures { at(it.x, size.width, 14.dp.toPx()) } }
            .pointerInput(range) { detectHorizontalDragGestures { change, _ -> at(change.position.x, size.width, 14.dp.toPx()) } }
            .drawBehind {
                val inset = 14.dp.toPx()
                val y = size.height / 2
                val x = inset + part * (size.width - 2 * inset)
                val thick = 8.dp.toPx()
                drawRoundRect(p.line, Offset(inset, y - thick / 2), Size(size.width - 2 * inset, thick), CornerRadius(thick / 2))
                drawRoundRect(p.accent, Offset(inset, y - thick / 2), Size(x - inset, thick), CornerRadius(thick / 2))
                drawCircle(Papers.Shade.copy(alpha = 0.25f), 14.dp.toPx(), Offset(x, y + 2.dp.toPx()))
                drawCircle(p.accent, 13.dp.toPx(), Offset(x, y))
            },
    )
}

class Choice(val id: String, val label: String, val note: String)

@Composable
fun Choices(items: List<Choice>, value: String, onPick: (String) -> Unit) = Column(Modifier.selectableGroup(), Arrangement.spacedBy(12.dp)) {
    val p = paper
    for (item in items) {
        val on = item.id == value
        PaperCard({ onPick(item.id) }, Modifier.fillMaxWidth(), if (on) p.accent else p.surface, selected = on) {
            Row(Modifier.heightIn(min = 58.dp).padding(horizontal = 16.dp, vertical = 10.dp), verticalAlignment = Alignment.CenterVertically) {
                Column(Modifier.weight(1f)) {
                    Txt(item.label, weight = FontWeight.Bold, color = if (on) p.onAccent else p.ink)
                    if (item.note.isNotEmpty()) Txt(item.note, size = 13.sp, color = if (on) p.onAccent else p.muted)
                }
                if (on) Icon(Icons.CHECK, tint = p.onAccent)
            }
        }
    }
}

// ----------------------------------------------------------------------- notes

/** Three dots that take turns. */
@Composable
fun Waiting(modifier: Modifier = Modifier, color: Color = paper.accent) {
    val still = LocalStill.current
    val turn = if (still) null else rememberInfiniteTransition(label = "waiting").animateFloat(0f, 3f, infiniteRepeatable(tween(1100, easing = LinearEasing), RepeatMode.Restart), "turn")
    Row(modifier.clearAndSetSemantics {}, Arrangement.spacedBy(5.dp)) {
        repeat(3) { i ->
            Box(Modifier.size(9.dp).graphicsLayer {
                val now = turn?.value ?: 1f
                val near = (1 - minOf(kotlin.math.abs(now - i), kotlin.math.abs(now - i - 3))).coerceAtLeast(0f)
                translationY = -5 * density * near
                alpha = 0.45f + 0.55f * near
            }.background(color, CircleShape))
        }
    }
}

@Composable
fun BusyLine(text: String, modifier: Modifier = Modifier) = Row(
    modifier.heightIn(min = 48.dp).semantics(mergeDescendants = true) { liveRegion = LiveRegionMode.Polite },
    Arrangement.spacedBy(12.dp), Alignment.CenterVertically,
) {
    Waiting()
    Txt(text)
}

@Composable
fun Notice(title: String, modifier: Modifier = Modifier, hint: String = "", danger: Boolean = true, action: @Composable RowScope.() -> Unit = {}) {
    val p = paper
    Row(
        modifier.fillMaxWidth().paper(if (danger) p.dangerBackground else p.warnBackground).padding(14.dp)
            .semantics(mergeDescendants = true) { liveRegion = LiveRegionMode.Polite },
        verticalAlignment = Alignment.CenterVertically,
    ) {
        Column(Modifier.weight(1f)) {
            Txt(title, size = 15.sp, weight = FontWeight.SemiBold, color = if (danger) p.danger else p.ink)
            if (hint.isNotEmpty()) Txt(hint, size = 15.sp)
        }
        action()
    }
}

@Composable
fun Bar(value: Float, modifier: Modifier = Modifier) {
    val p = paper
    Box(
        modifier.fillMaxWidth().padding(top = 6.dp).height(6.dp).clip(CircleShape).background(p.line)
            .semantics { progressBarRangeInfo = ProgressBarRangeInfo(value.coerceIn(0f, 1f), 0f..1f) }
            .drawBehind { drawRoundRect(p.accent, size = Size(size.width * value.coerceIn(0f, 1f), size.height), cornerRadius = CornerRadius(size.height / 2)) },
    )
}

@Composable
fun Badge(count: Int, modifier: Modifier = Modifier) = Box(
    modifier.defaultMinSize(20.dp, 20.dp).background(paper.live, CircleShape).padding(horizontal = 6.dp), Alignment.Center,
) { Txt(if (count > 99) "99+" else "$count", size = 12.sp, weight = FontWeight.Bold, color = paper.onLive, digits = true) }

/** Whole seconds until then, counting down. */
@Composable
fun rememberCountdown(until: Long): Int {
    fun left() = ((until - System.currentTimeMillis() + 999) / 1000).coerceAtLeast(0).toInt()
    val seconds by produceState(left(), until) {
        value = left()
        while (value > 0) {
            delay(250)
            value = left()
        }
    }
    return seconds
}

/** The current time once a second, while `on`. */
@Composable
fun rememberNow(on: Boolean = true): Long {
    val now by produceState(System.currentTimeMillis(), on) {
        while (on) {
            value = System.currentTimeMillis()
            delay(1000)
        }
    }
    return now
}

fun elapsed(ms: Long): String {
    val s = (ms / 1000).coerceAtLeast(0)
    fun two(n: Long) = n.toString().padStart(2, '0')
    return "${if (s >= 3600) "${s / 3600}:" else ""}${two(s / 60 % 60)}:${two(s % 60)}"
}
