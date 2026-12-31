package app.jrydesk.android.ui

import android.app.UiModeManager
import android.content.Context
import android.content.Intent
import android.content.IntentFilter
import android.content.pm.PackageManager
import android.content.res.Configuration
import android.os.BatteryManager
import android.view.KeyEvent
import androidx.compose.foundation.border
import androidx.compose.foundation.focusGroup
import androidx.compose.foundation.focusable
import androidx.compose.foundation.gestures.awaitEachGesture
import androidx.compose.foundation.gestures.awaitFirstDown
import androidx.compose.foundation.gestures.waitForUpOrCancellation
import androidx.compose.foundation.layout.WindowInsets
import androidx.compose.foundation.layout.ime
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.relocation.BringIntoViewRequester
import androidx.compose.foundation.relocation.bringIntoViewRequester
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateListOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.runtime.staticCompositionLocalOf
import androidx.compose.runtime.withFrameNanos
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.drawBehind
import androidx.compose.ui.focus.FocusDirection
import androidx.compose.ui.focus.FocusRequester
import androidx.compose.ui.focus.focusProperties
import androidx.compose.ui.focus.focusRequester
import androidx.compose.ui.focus.focusRestorer
import androidx.compose.ui.focus.onFocusChanged
import androidx.compose.ui.geometry.Size
import androidx.compose.ui.graphics.Shape
import androidx.compose.ui.graphics.drawOutline
import androidx.compose.ui.graphics.drawscope.Stroke
import androidx.compose.ui.graphics.drawscope.translate
import androidx.compose.ui.input.InputMode
import androidx.compose.ui.input.key.onPreviewKeyEvent
import androidx.compose.ui.input.pointer.PointerEventPass
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.platform.LocalFocusManager
import androidx.compose.ui.platform.LocalInputModeManager
import androidx.compose.ui.platform.LocalSoftwareKeyboardController
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp

/** A television or a projector: a remote control instead of fingers, and nobody sits close to it. */
val LocalTv = staticCompositionLocalOf { false }

/** Many projectors run the Android of a tablet and say nothing. What gives them away is that they have no battery, or no screen to touch. */
fun looksLikeTv(context: Context): Boolean {
    fun has(feature: String) = context.packageManager.hasSystemFeature(feature)
    if (context.getSystemService(UiModeManager::class.java).currentModeType == Configuration.UI_MODE_TYPE_TELEVISION || has(PackageManager.FEATURE_LEANBACK)) return true
    if (has(PackageManager.FEATURE_PC) || has("org.chromium.arc") || has(PackageManager.FEATURE_AUTOMOTIVE)) return false
    if (!has(PackageManager.FEATURE_TOUCHSCREEN)) return true
    return context.registerReceiver(null, IntentFilter(Intent.ACTION_BATTERY_CHANGED))?.getBooleanExtra(BatteryManager.EXTRA_PRESENT, true) == false
}

/** Shows where the arrow keys are. Goes before what clips. `beside`: how far the ring stands off on both sides, for what has no space of its own. */
@Composable
fun Modifier.ringed(shape: Shape, beside: Dp = 0.dp): Modifier {
    var here by remember { mutableStateOf(false) }
    val keys = LocalInputModeManager.current.inputMode == InputMode.Keyboard
    return onFocusChanged { here = it.isFocused }.then(
        when {
            !here || !keys -> Modifier
            beside == 0.dp -> Modifier.border(3.dp, paper.ink, shape)
            else -> {
                val ink = paper.ink
                Modifier.drawBehind {
                    val out = beside.toPx()
                    translate(left = -out) { drawOutline(shape.createOutline(Size(size.width + 2 * out, size.height), layoutDirection, this), ink, style = Stroke(3.dp.toPx())) }
                }
            }
        },
    )
}

/** What lies above what, by [takesFocus]. */
private val layers = mutableStateListOf<Any>()

/**
 * With a remote control something always has the focus: the first thing in the uppermost layer, or what had it last. Also when that has
 * just gone, as a button does once it is pressed. `key`: the content is another one.
 */
@Composable
fun Modifier.takesFocus(key: Any? = Unit): Modifier {
    if (!LocalTv.current) return this
    val me = remember { FocusRequester() }
    var inside by remember { mutableStateOf(false) }
    DisposableEffect(me) {
        layers += me
        onDispose { layers -= me }
    }
    val above = layers.lastOrNull() === me
    LaunchedEffect(key, above, inside) {
        if (!above || inside) return@LaunchedEffect
        // What is in here has to be laid out first.
        repeat(2) { withFrameNanos {} }
        me.requestFocus()
    }
    return onFocusChanged { inside = it.hasFocus }.focusRequester(me)
        .focusProperties { onEnter = { if (layers.lastOrNull() !== me) cancelFocusChange() } }.focusRestorer().focusGroup()
}

/** The arrow keys do not lead to what lies below. */
fun Modifier.keepsFocus() = focusProperties {
    onExit = { if (requestedFocusDirection in ARROWS) cancelFocusChange() }
}

private val ARROWS = setOf(FocusDirection.Up, FocusDirection.Down, FocusDirection.Left, FocusDirection.Right, FocusDirection.Next, FocusDirection.Previous)

/** A field that the arrow keys pass like any other thing; only a press on it leads into it and opens the keyboard. */
@Composable
fun Modifier.typedByRemote(): Modifier {
    if (!LocalTv.current) return this
    val focus = LocalFocusManager.current
    val keyboard = LocalSoftwareKeyboardController.current
    val inside = remember { FocusRequester() }
    var typing by remember { mutableStateOf(false) }
    LaunchedEffect(typing) { if (typing) inside.requestFocus() }
    val shown = remember { BringIntoViewRequester() }
    val covered = WindowInsets.ime.getBottom(LocalDensity.current)
    LaunchedEffect(typing, covered) {
        if (!typing || covered == 0) return@LaunchedEffect
        // The keyboard of a television comes at once, and the page has to become smaller first.
        repeat(2) { withFrameNanos {} }
        shown.bringIntoView()
    }
    // A finger or a mouse on the field means typing at once.
    return bringIntoViewRequester(shown).pointerInput(Unit) {
        awaitEachGesture {
            awaitFirstDown(requireUnconsumed = false, pass = PointerEventPass.Initial)
            if (waitForUpOrCancellation(PointerEventPass.Initial) != null) typing = true
        }
    }.onPreviewKeyEvent {
        val e = it.nativeKeyEvent
        when (e.keyCode) {
            KeyEvent.KEYCODE_DPAD_UP, KeyEvent.KEYCODE_DPAD_DOWN -> {
                if (!typing) return@onPreviewKeyEvent false
                if (e.action == KeyEvent.ACTION_DOWN) focus.moveFocus(if (e.keyCode == KeyEvent.KEYCODE_DPAD_UP) FocusDirection.Up else FocusDirection.Down)
            }
            KeyEvent.KEYCODE_DPAD_CENTER, KeyEvent.KEYCODE_ENTER -> {
                if (typing && e.keyCode == KeyEvent.KEYCODE_ENTER) return@onPreviewKeyEvent false
                if (e.action == KeyEvent.ACTION_UP) if (typing) keyboard?.show() else typing = true
            }
            else -> return@onPreviewKeyEvent false
        }
        true
    }.onFocusChanged { if (!it.hasFocus) typing = false }.focusable().focusProperties { canFocus = typing }.focusRequester(inside)
}

/** Some televisions cut off the edges of the picture. */
@Composable
fun Modifier.insideTv() = if (LocalTv.current) padding(horizontal = 34.dp, vertical = 22.dp) else this
