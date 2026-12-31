package app.jrydesk.android.host

import app.jrydesk.core.FocusStep
import android.view.View
import android.media.AudioManager
import android.graphics.Rect
import android.accessibilityservice.AccessibilityService
import android.annotation.SuppressLint
import android.content.Intent
import android.graphics.PixelFormat
import android.graphics.Point
import android.os.Build
import android.os.Bundle
import android.os.SystemClock
import android.view.Gravity
import android.view.KeyCharacterMap
import android.view.KeyEvent
import android.view.ViewGroup
import android.view.WindowManager
import android.view.accessibility.AccessibilityEvent
import android.view.accessibility.AccessibilityNodeInfo
import android.widget.ImageView
import app.jrydesk.android.R
import app.jrydesk.android.app
import app.jrydesk.core.InputMessage
import app.jrydesk.core.KeyMap
import app.jrydesk.core.MouseButton
import app.jrydesk.core.NavKey
import app.jrydesk.core.TouchPhase
import kotlinx.coroutines.Job
import kotlinx.coroutines.flow.combine
import kotlinx.coroutines.launch

/** Touches, types and presses the keys of Android for somebody who was let in. It reads nothing from the screen but the field that is typed into. */
class ControlService : AccessibilityService() {
    private val fingers by lazy { Fingers(this) }
    private val windows by lazy { getSystemService(WindowManager::class.java) }
    private val keys by lazy { KeyCharacterMap.load(KeyCharacterMap.VIRTUAL_KEYBOARD) }
    private val sound by lazy { getSystemService(AudioManager::class.java) }
    private val held = LinkedHashSet<String>()
    private var pointer: ImageView? = null
    private var x = 0f
    private var y = 0f
    private var pressed = false
    private var wheel = 0.0
    private var wheelSide = 0.0

    private val overlay by lazy { HostOverlay(this, windows) }
    private var watching: Job? = null

    override fun onServiceConnected() {
        instance = this
        val model = app.model
        model.host.controlChanged()
        watching?.cancel()
        watching = model.scope.launch { combine(model.host.state, model.front, model.store.prefs) { s, front, _ -> s to front }.collect { (s, front) -> overlay.show(s, front) } }
    }

    private fun gone() {
        watching?.cancel()
        watching = null
        overlay.close()
        if (instance === this) instance = null
        app.model.host.controlChanged()
    }

    override fun onUnbind(intent: Intent?): Boolean {
        gone()
        return super.onUnbind(intent)
    }

    override fun onDestroy() {
        if (instance === this) gone()
        super.onDestroy()
    }

    override fun onAccessibilityEvent(event: AccessibilityEvent?) = Unit
    override fun onInterrupt() = Unit

    private val size: Point
        get() = app.model.host.size

    // -------------------------------------------------------------- messages

    fun input(m: InputMessage) {
        val (w, h) = size.let { it.x.toFloat() to it.y.toFloat() }
        fun at(px: Double, py: Double) = (px * w).toFloat().coerceIn(0f, w - 1) to (py * h).toFloat().coerceIn(0f, h - 1)
        when (m) {
            is InputMessage.Touch -> {
                hidePointer()
                val (tx, ty) = at(m.x, m.y)
                fingers.touch(m.id, m.phase, tx, ty)
            }
            is InputMessage.Move -> at(m.x, m.y).let { (px, py) -> move(px, py) }
            is InputMessage.Rel -> {
                if (pointer == null) showPointer(w / 2, h / 2)
                move((x + m.dx.toFloat()).coerceIn(0f, w - 1), (y + m.dy.toFloat()).coerceIn(0f, h - 1))
            }
            is InputMessage.Button -> {
                m.at?.let { p -> at(p.x, p.y).let { (px, py) -> move(px, py) } }
                button(m.button, m.down)
            }
            is InputMessage.Wheel -> scroll(m, w, h)
            is InputMessage.Key -> key(m.code, m.down)
            is InputMessage.Text -> type(m.text)
            is InputMessage.Combo -> {
                m.codes.forEach { key(it, true) }
                m.codes.asReversed().forEach { key(it, false) }
            }
            InputMessage.Release -> {
                pressed = false
                held.clear()
                fingers.release()
                hidePointer()
            }
        }
    }

    private fun move(px: Float, py: Float) {
        x = px
        y = py
        movePointer()
        if (pressed) fingers.touch(MOUSE, TouchPhase.MOVE, x, y)
    }

    private fun button(b: MouseButton, down: Boolean) {
        when (b) {
            MouseButton.LEFT -> {
                if (down == pressed) return
                pressed = down
                fingers.touch(MOUSE, if (down) TouchPhase.DOWN else TouchPhase.UP, x, y)
            }
            MouseButton.RIGHT -> if (down) nav(NavKey.BACK)
            MouseButton.MIDDLE -> if (down) nav(NavKey.HOME)
        }
    }

    /** The wheel pushes the page like a short stroke of a finger. */
    private fun scroll(m: InputMessage.Wheel, w: Float, h: Float) {
        if (pressed) return
        wheel += m.dy
        wheelSide += m.dx
        if (fingers.any || (kotlin.math.abs(wheel) < 1 && kotlin.math.abs(wheelSide) < 1)) return
        val dy = (-wheel * h / 1000).toFloat().coerceIn(-h / 3, h / 3)
        val dx = (-wheelSide * w / 1000).toFloat().coerceIn(-w / 3, w / 3)
        wheel = 0.0
        wheelSide = 0.0
        val fromX = if (pointer == null && x == 0f) w / 2 else x
        val fromY = if (pointer == null && y == 0f) h / 2 else y
        // Away from the edges, where a stroke means Back or Home.
        val sx = fromX.coerceIn(w * .08f + maxOf(0f, -dx), w * .92f - maxOf(0f, dx))
        val sy = fromY.coerceIn(h * .08f + maxOf(0f, -dy), h * .92f - maxOf(0f, dy))
        fingers.touch(WHEEL, TouchPhase.DOWN, sx, sy)
        for (i in 1..4) fingers.touch(WHEEL, TouchPhase.MOVE, sx + dx * i / 4, sy + dy * i / 4)
        fingers.touch(WHEEL, TouchPhase.UP, sx + dx, sy + dy)
    }

    fun nav(key: NavKey): Boolean = when (key) {
        NavKey.BACK -> performGlobalAction(GLOBAL_ACTION_BACK)
        NavKey.HOME -> performGlobalAction(GLOBAL_ACTION_HOME)
        NavKey.RECENTS -> performGlobalAction(GLOBAL_ACTION_RECENTS)
        NavKey.NOTIFICATIONS -> performGlobalAction(GLOBAL_ACTION_NOTIFICATIONS)
        NavKey.UP -> arrow(key, View.FOCUS_UP)
        NavKey.DOWN -> arrow(key, View.FOCUS_DOWN)
        NavKey.LEFT -> arrow(key, View.FOCUS_LEFT)
        NavKey.RIGHT -> arrow(key, View.FOCUS_RIGHT)
        NavKey.OK -> Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU && performGlobalAction(GLOBAL_ACTION_DPAD_CENTER) || pressFocused()
        NavKey.VOLUME_UP -> volume(AudioManager.ADJUST_RAISE)
        NavKey.VOLUME_DOWN -> volume(AudioManager.ADJUST_LOWER)
        NavKey.MUTE -> volume(AudioManager.ADJUST_TOGGLE_MUTE)
        NavKey.PLAY -> {
            for (action in listOf(KeyEvent.ACTION_DOWN, KeyEvent.ACTION_UP)) sound.dispatchMediaKeyEvent(KeyEvent(action, KeyEvent.KEYCODE_MEDIA_PLAY_PAUSE))
            true
        }
        NavKey.LOCK -> Build.VERSION.SDK_INT >= Build.VERSION_CODES.P && performGlobalAction(GLOBAL_ACTION_LOCK_SCREEN)
    }

    private fun volume(change: Int): Boolean {
        sound.adjustSuggestedStreamVolume(change, AudioManager.STREAM_MUSIC, AudioManager.FLAG_SHOW_UI)
        return true
    }

    // -------------------------------------------------------- remote control

    private fun arrow(key: NavKey, direction: Int): Boolean {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
            val action = when (key) {
                NavKey.UP -> GLOBAL_ACTION_DPAD_UP
                NavKey.DOWN -> GLOBAL_ACTION_DPAD_DOWN
                NavKey.LEFT -> GLOBAL_ACTION_DPAD_LEFT
                else -> GLOBAL_ACTION_DPAD_RIGHT
            }
            if (performGlobalAction(action)) return true
        }
        return stepFocus(key, direction)
    }

    /** Android before 13 lets nobody press the arrow keys, so the focus is moved to where they would lead. */
    private fun stepFocus(key: NavKey, direction: Int): Boolean {
        val root = rootInActiveWindow ?: return false
        val from = root.findFocus(AccessibilityNodeInfo.FOCUS_INPUT)
        if (from != null) {
            // The app knows its own order best.
            val next = from.focusSearch(direction)
            if (next != null && next != from && next.performAction(AccessibilityNodeInfo.ACTION_FOCUS)) return true
        }
        val all = ArrayList<AccessibilityNodeInfo>()
        gather(root, all)
        if (from == null) return all.firstOrNull()?.performAction(AccessibilityNodeInfo.ACTION_FOCUS) == true
        val to = FocusStep.pick(boxOf(from), all.map(::boxOf), key)
        if (to != null && all[to].performAction(AccessibilityNodeInfo.ACTION_FOCUS)) return true
        // Nothing more in sight: what lies further on has to be scrolled to.
        var around: AccessibilityNodeInfo? = from
        while (around != null && !around.isScrollable) around = around.parent
        around?.performAction(if (key == NavKey.DOWN || key == NavKey.RIGHT) AccessibilityNodeInfo.ACTION_SCROLL_FORWARD else AccessibilityNodeInfo.ACTION_SCROLL_BACKWARD)
        // Being at the end is no failure.
        return true
    }

    private fun gather(node: AccessibilityNodeInfo, into: MutableList<AccessibilityNodeInfo>) {
        if (into.size >= MOST_NODES || !node.isVisibleToUser) return
        if (node.isFocusable && node.isEnabled) into += node
        for (i in 0 until node.childCount) gather(node.getChild(i) ?: continue, into)
    }

    private fun boxOf(node: AccessibilityNodeInfo) = Rect().also(node::getBoundsInScreen).let { FocusStep.Box(it.left, it.top, it.right, it.bottom) }

    private fun pressFocused(): Boolean {
        var node = rootInActiveWindow?.findFocus(AccessibilityNodeInfo.FOCUS_INPUT) ?: return stepFocus(NavKey.DOWN, View.FOCUS_DOWN)
        while (!node.isClickable) node = node.parent ?: return false
        return node.performAction(AccessibilityNodeInfo.ACTION_CLICK)
    }

    /** Somebody writes, so the arrows belong to the text. */
    private val writing: Boolean
        get() = Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU && inputMethod?.currentInputStarted == true && inputMethod?.currentInputConnection != null || field() != null

    // ---------------------------------------------------------------- typing

    private fun key(code: String, down: Boolean) {
        val key = KeyMap.keyCodeOf(code) ?: return
        if (KeyEvent.isModifierKey(key)) {
            if (down) held += code else held -= code
            return
        }
        if (!down) return
        if (held.any { it.startsWith("Meta") }) return
        if (key == KeyEvent.KEYCODE_ESCAPE) return nav(NavKey.BACK).let {}
        var meta = 0
        if (held.any { it.startsWith("Shift") }) meta = meta or KeyEvent.META_SHIFT_ON or KeyEvent.META_SHIFT_LEFT_ON
        val control = held.any { it.startsWith("Control") }
        val alt = held.any { it.startsWith("Alt") }
        if (control) meta = meta or KeyEvent.META_CTRL_ON or KeyEvent.META_CTRL_LEFT_ON
        if (alt) meta = meta or KeyEvent.META_ALT_ON or KeyEvent.META_ALT_LEFT_ON
        val letter = if (control || alt) 0 else keys.get(key, meta)
        if (letter > 0 && key != KeyEvent.KEYCODE_ENTER && key != KeyEvent.KEYCODE_TAB) return type(String(Character.toChars(letter)))
        press(key, meta)
    }

    private fun type(text: String) {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
            val line = inputMethod?.currentInputConnection
            if (line != null && inputMethod?.currentInputStarted == true) return line.commitText(text, 1, null)
        }
        edit { before, from, to -> before.replaceRange(from, to, text) to from + text.length }
    }

    private fun press(key: Int, meta: Int) {
        if (meta == 0 && app.model.tv.value) REMOTE[key]?.let { if (!writing) return nav(it).let {} }
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
            val line = inputMethod?.currentInputConnection
            if (line != null && inputMethod?.currentInputStarted == true) {
                val action = inputMethod?.currentInputEditorInfo?.let { it.imeOptions and (android.view.inputmethod.EditorInfo.IME_MASK_ACTION or android.view.inputmethod.EditorInfo.IME_FLAG_NO_ENTER_ACTION) } ?: 0
                if (key == KeyEvent.KEYCODE_ENTER && meta == 0 && action in 2..7) return line.performEditorAction(action)
                val now = SystemClock.uptimeMillis()
                line.sendKeyEvent(KeyEvent(now, now, KeyEvent.ACTION_DOWN, key, 0, meta))
                return line.sendKeyEvent(KeyEvent(now, now, KeyEvent.ACTION_UP, key, 0, meta))
            }
        }
        val field = field() ?: return
        when (key) {
            KeyEvent.KEYCODE_DEL -> edit { b, from, to -> if (from < to) b.removeRange(from, to) to from else if (from > 0) b.removeRange(from - 1, from) to from - 1 else b to 0 }
            KeyEvent.KEYCODE_FORWARD_DEL -> edit { b, from, to -> if (from < to) b.removeRange(from, to) to from else if (from < b.length) b.removeRange(from, from + 1) to from else b to from }
            KeyEvent.KEYCODE_ENTER -> if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R && !field.isMultiLine) field.performAction(AccessibilityNodeInfo.AccessibilityAction.ACTION_IME_ENTER.id) else type("\n")
            KeyEvent.KEYCODE_DPAD_LEFT -> edit { b, from, _ -> b to (from - 1).coerceAtLeast(0) }
            KeyEvent.KEYCODE_DPAD_RIGHT -> edit { b, _, to -> b to (to + 1).coerceAtMost(b.length) }
            KeyEvent.KEYCODE_V -> if (meta and KeyEvent.META_CTRL_ON != 0) field.performAction(AccessibilityNodeInfo.ACTION_PASTE)
            KeyEvent.KEYCODE_C -> if (meta and KeyEvent.META_CTRL_ON != 0) field.performAction(AccessibilityNodeInfo.ACTION_COPY)
            KeyEvent.KEYCODE_X -> if (meta and KeyEvent.META_CTRL_ON != 0) field.performAction(AccessibilityNodeInfo.ACTION_CUT)
            KeyEvent.KEYCODE_A -> if (meta and KeyEvent.META_CTRL_ON != 0) select(field, 0, field.text?.length ?: 0)
        }
    }

    private fun field(): AccessibilityNodeInfo? = findFocus(AccessibilityNodeInfo.FOCUS_INPUT)?.takeIf { it.isEditable }

    /** Android before 13 has no way to type, only to replace what a field contains. */
    private fun edit(change: (text: String, from: Int, to: Int) -> Pair<String, Int>) {
        val field = field() ?: return
        val hint = Build.VERSION.SDK_INT >= Build.VERSION_CODES.O && field.isShowingHintText
        val text = if (hint) "" else field.text?.toString().orEmpty()
        val a = field.textSelectionStart.takeIf { it in 0..text.length } ?: text.length
        val b = field.textSelectionEnd.takeIf { it in 0..text.length } ?: text.length
        val (new, at) = change(text, minOf(a, b), maxOf(a, b))
        if (new != text) field.performAction(AccessibilityNodeInfo.ACTION_SET_TEXT, Bundle().apply { putCharSequence(AccessibilityNodeInfo.ACTION_ARGUMENT_SET_TEXT_CHARSEQUENCE, new) })
        select(field, at, at)
    }

    private fun select(field: AccessibilityNodeInfo, from: Int, to: Int) {
        field.performAction(AccessibilityNodeInfo.ACTION_SET_SELECTION, Bundle().apply {
            putInt(AccessibilityNodeInfo.ACTION_ARGUMENT_SELECTION_START_INT, from)
            putInt(AccessibilityNodeInfo.ACTION_ARGUMENT_SELECTION_END_INT, to)
        })
    }

    // --------------------------------------------------------------- pointer

    /** For whoever moves a pointer without seeing one of their own. */
    @SuppressLint("RtlHardcoded")
    private fun place() = WindowManager.LayoutParams(
        ViewGroup.LayoutParams.WRAP_CONTENT, ViewGroup.LayoutParams.WRAP_CONTENT, x.toInt(), y.toInt(), WindowManager.LayoutParams.TYPE_ACCESSIBILITY_OVERLAY,
        WindowManager.LayoutParams.FLAG_NOT_FOCUSABLE or WindowManager.LayoutParams.FLAG_NOT_TOUCHABLE or WindowManager.LayoutParams.FLAG_LAYOUT_NO_LIMITS or WindowManager.LayoutParams.FLAG_LAYOUT_IN_SCREEN,
        PixelFormat.TRANSLUCENT,
    ).apply {
        gravity = Gravity.TOP or Gravity.LEFT
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) {
            fitInsetsTypes = 0
            layoutInDisplayCutoutMode = WindowManager.LayoutParams.LAYOUT_IN_DISPLAY_CUTOUT_MODE_ALWAYS
        }
    }

    private fun showPointer(px: Float, py: Float) {
        x = px
        y = py
        pointer = ImageView(this).apply { setImageResource(R.drawable.pointer) }.also { windows.addView(it, place()) }
    }

    private fun movePointer() {
        pointer?.let { windows.updateViewLayout(it, place()) }
    }

    private fun hidePointer() {
        pointer?.let(windows::removeView)
        pointer = null
    }

    companion object {
        /** Null: the user has not allowed it in the settings of Android, or it was destroyed. */
        @SuppressLint("StaticFieldLeak")
        var instance: ControlService? = null
            private set
        private const val MOUSE = 90
        private const val MOST_NODES = 400
        /** Keys of a keyboard that move about on a television. */
        private val REMOTE = mapOf(
            KeyEvent.KEYCODE_DPAD_UP to NavKey.UP, KeyEvent.KEYCODE_DPAD_DOWN to NavKey.DOWN, KeyEvent.KEYCODE_DPAD_LEFT to NavKey.LEFT,
            KeyEvent.KEYCODE_DPAD_RIGHT to NavKey.RIGHT, KeyEvent.KEYCODE_ENTER to NavKey.OK, KeyEvent.KEYCODE_NUMPAD_ENTER to NavKey.OK,
        )
        private const val WHEEL = 91
    }
}
