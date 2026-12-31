package app.jrydesk.android.remote

import android.view.HapticFeedbackConstants
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.gestures.detectTapGestures
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.WindowInsets
import androidx.compose.foundation.layout.WindowInsetsSides
import androidx.compose.foundation.layout.displayCutout
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.only
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.layout.windowInsetsPadding
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.key
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.rememberUpdatedState
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.alpha
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.platform.LocalView
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.clearAndSetSemantics
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.onClick
import androidx.compose.ui.semantics.role
import androidx.compose.ui.semantics.selected
import androidx.compose.ui.semantics.stateDescription
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.min
import androidx.compose.ui.unit.sp
import app.jrydesk.android.app
import app.jrydesk.android.ui.Icon
import app.jrydesk.android.ui.Icons
import app.jrydesk.android.ui.NightTheme
import app.jrydesk.android.ui.Txt
import app.jrydesk.android.ui.color
import app.jrydesk.android.ui.edged
import app.jrydesk.android.ui.paper
import app.jrydesk.core.Modifier as KeyModifier
import app.jrydesk.core.StickyModifiers
import app.jrydesk.core.StickyState
import app.jrydesk.core.SystemClock
import app.jrydesk.core.t
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.map
import kotlinx.coroutines.launch

const val KEY_ROW_HEIGHT = 54f

private class Key(val code: String, val label: String, val spoken: String = label, val repeats: Boolean = false)

private val LEADING = listOf(Key("Escape", "Esc"), Key("Tab", "Tab"))
private val MODIFIERS = listOf(KeyModifier.CONTROL to "Ctrl", KeyModifier.ALT to "Alt", KeyModifier.SHIFT to "Shift", KeyModifier.META to "Win")
private val TRAILING get() = listOf(
    Key("ArrowLeft", "←", t("左"), true), Key("ArrowUp", "↑", t("上"), true), Key("ArrowDown", "↓", t("下"), true), Key("ArrowRight", "→", t("右"), true),
    Key("Delete", "Del", repeats = true), Key("Home", "Home"), Key("End", "End"), Key("PageUp", "PgUp", repeats = true), Key("PageDown", "PgDn", repeats = true),
) + (1..12).map { Key("F$it", "F$it") }

/** Keys that the on-screen keyboard lacks, shown above it. */
@Composable
fun KeyRow(sticky: StickyModifiers, onPress: (String) -> Unit, onHide: () -> Unit, modifier: Modifier = Modifier) = NightTheme {
    var states by remember { mutableStateOf(sticky.snapshot) }
    val view = LocalView.current
    DisposableEffect(sticky) {
        sticky.onChange = { states = sticky.snapshot }
        onDispose { sticky.onChange = null }
    }
    Row(
        modifier.fillMaxWidth().paper(paper.surface, 0f, 1f).pointerInput(Unit) { detectTapGestures {} }
            .windowInsetsPadding(WindowInsets.displayCutout.only(WindowInsetsSides.Horizontal)).height(KEY_ROW_HEIGHT.dp).testTag("key-row"),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        Row(Modifier.weight(1f).horizontalScroll(rememberScrollState()).padding(horizontal = 6.dp), Arrangement.spacedBy(5.dp)) {
            LEADING.forEach { KeyCap(it, onPress) }
            for ((m, label) in MODIFIERS) {
                val state = states.getValue(m)
                val on = state != StickyState.OFF
                Cap(label, label, if (on) paper.sun else paper.stageKey, if (on) paper.onSun else paper.ink, state == StickyState.LOCKED, when (state) {
                    StickyState.OFF -> null
                    StickyState.ONCE -> t("下一個鍵生效")
                    StickyState.LOCKED -> t("已鎖定")
                }) {
                    sticky.tap(m, SystemClock.uptime.toDouble())
                    if (sticky.state(m) == StickyState.LOCKED) view.performHapticFeedback(HapticFeedbackConstants.LONG_PRESS)
                }
            }
            TRAILING.forEach { KeyCap(it, onPress) }
        }
        Cap("", t("收起鍵盤"), Color.Transparent, paper.ink, tag = "hide-keyboard", onClick = onHide)
    }
}

@Composable
private fun KeyCap(key: Key, onPress: (String) -> Unit) =
    Cap(key.label, key.spoken, paper.stageKey, paper.ink, repeats = key.repeats, tag = "key-${key.code}") { onPress(key.code) }

/** Pressed when the finger leaves, because the row scrolls; held down, some keys repeat. */
@Composable
private fun Cap(
    label: String, spoken: String, fill: Color, ink: Color, ring: Boolean = false, state: String? = null, repeats: Boolean = false, tag: String = "key-$spoken",
    onClick: () -> Unit,
) {
    val scope = rememberCoroutineScope()
    val act by rememberUpdatedState(onClick)
    var down by remember { mutableStateOf(false) }
    val shape = RoundedCornerShape(10.dp)
    Box(
        Modifier.height(48.dp).widthIn(min = if (label.isEmpty()) 52.dp else 48.dp).background(if (down) fill.copy(alpha = 0.6f) else fill, shape)
            .then(if (ring) Modifier.border(3.dp, paper.ink, shape) else Modifier.edged(shape))
            .testTag(tag)
            .clearAndSetSemantics {
                contentDescription = spoken
                role = Role.Button
                selected = state != null
                state?.let { stateDescription = it }
                onClick { act(); true }
            }
            .pointerInput(repeats) {
                detectTapGestures(onPress = {
                    var repeated = false
                    down = true
                    val job = if (!repeats) null else scope.launch {
                        delay(400)
                        repeated = true
                        while (true) {
                            act()
                            delay(60)
                        }
                    }
                    val released = tryAwaitRelease()
                    job?.cancel()
                    down = false
                    if (released && !repeated) act()
                })
            }
            .padding(horizontal = 10.dp),
        Alignment.Center,
    ) {
        if (label.isEmpty()) Icon(Icons.HIDE_KEYBOARD, tint = ink)
        else Txt(label, size = LocalDensity.current.fontScale.let { 15 * minOf(it, 1.3f) / it }.sp, weight = FontWeight.Medium, color = ink)
    }
}
