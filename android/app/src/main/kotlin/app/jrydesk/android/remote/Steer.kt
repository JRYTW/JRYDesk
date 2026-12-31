package app.jrydesk.android.remote

import android.os.SystemClock
import android.view.Choreographer
import android.view.InputDevice
import android.view.KeyEvent
import app.jrydesk.core.InputSender
import app.jrydesk.core.MouseButton
import app.jrydesk.core.NormPoint

/**
 * The remote control of a television as a mouse. The arrows push the pointer, faster the longer they are held, and past the upper or
 * lower edge they scroll. OK clicks; held it is the right button, or a long press on a phone; held together with an arrow it drags.
 */
class Steer(private val input: InputSender, private val show: (NormPoint?) -> Unit, private val clicked: (NormPoint) -> Unit) {
    /** The other side is a phone or a television. */
    var phone = false
    var speed = 1.0
    /** Width by height of the picture. */
    var shape: () -> Double = { 16.0 / 9 }

    private var at = NormPoint(0.5, 0.5)
    private val ways = LinkedHashSet<Int>()
    private var since = 0L
    private var last = 0L
    private var pressedAt = 0L
    /** The left button is down over there. */
    private var holding = false
    private var used = false
    private var running = false
    private val frame = Choreographer.FrameCallback { tick() }

    /** Where the pointer of the computer is, while nothing moves it from here. */
    fun follow(x: Double, y: Double) {
        if (ways.isEmpty() && pressedAt == 0L) at = NormPoint(x, y)
    }

    /** True: used up. */
    fun onKey(e: KeyEvent): Boolean {
        val down = e.action == KeyEvent.ACTION_DOWN
        when (e.keyCode) {
            in ARROWS -> {
                if (down && e.repeatCount == 0) {
                    if (ways.isEmpty()) since = SystemClock.uptimeMillis()
                    ways += e.keyCode
                    if (pressedAt != 0L && !holding && !used) hold()
                    // A short press is for the last few steps.
                    push(TAP)
                    run()
                } else if (!down) {
                    ways -= e.keyCode
                    if (ways.isEmpty() && !phone) show(null)
                }
            }
            KeyEvent.KEYCODE_DPAD_CENTER, KeyEvent.KEYCODE_BUTTON_A -> press(e, down)
            // A real keyboard has an Enter key that means Enter.
            KeyEvent.KEYCODE_ENTER, KeyEvent.KEYCODE_NUMPAD_ENTER -> if (e.device?.keyboardType == InputDevice.KEYBOARD_TYPE_ALPHABETIC) return false else press(e, down)
            KeyEvent.KEYCODE_CHANNEL_UP, KeyEvent.KEYCODE_PAGE_UP -> if (down) input.wheel(0.0, -PAGE)
            KeyEvent.KEYCODE_CHANNEL_DOWN, KeyEvent.KEYCODE_PAGE_DOWN -> if (down) input.wheel(0.0, PAGE)
            KeyEvent.KEYCODE_MENU -> if (down && e.repeatCount == 0) input.click(MouseButton.RIGHT, at)
            else -> return false
        }
        return true
    }

    private fun press(e: KeyEvent, down: Boolean) {
        if (down) {
            if (e.repeatCount > 0) return
            pressedAt = SystemClock.uptimeMillis()
            used = false
            if (ways.isNotEmpty()) hold() else run()
            return
        }
        if (pressedAt == 0L) return
        pressedAt = 0
        if (holding) input.button(MouseButton.LEFT, false, at)
        else if (!used) {
            input.click(MouseButton.LEFT, at)
            clicked(at)
        }
        holding = false
    }

    private fun hold() {
        holding = true
        input.button(MouseButton.LEFT, true, at)
    }

    private fun run() {
        if (running) return
        running = true
        last = SystemClock.uptimeMillis()
        Choreographer.getInstance().postFrameCallback(frame)
    }

    private fun tick() {
        running = false
        val now = SystemClock.uptimeMillis()
        if (pressedAt != 0L && !holding && !used && now - pressedAt >= LONG_MS) {
            clicked(at)
            if (phone) hold() else {
                used = true
                input.click(MouseButton.RIGHT, at)
            }
        }
        if (ways.isNotEmpty()) {
            val held = ((now - since - 150) / 1100.0).coerceIn(0.0, 1.0)
            push((SLOW + (FAST - SLOW) * held * held) * (now - last).coerceIn(1, 50) / 1000)
        }
        last = now
        if (ways.isEmpty() && (pressedAt == 0L || holding || used)) return
        running = true
        Choreographer.getInstance().postFrameCallback(frame)
    }

    /** `by`: parts of the width of the picture. */
    private fun push(by: Double) {
        val way = by * speed
        val dx = way * ((if (KeyEvent.KEYCODE_DPAD_RIGHT in ways) 1 else 0) - (if (KeyEvent.KEYCODE_DPAD_LEFT in ways) 1 else 0))
        val dy = way * shape() * ((if (KeyEvent.KEYCODE_DPAD_DOWN in ways) 1 else 0) - (if (KeyEvent.KEYCODE_DPAD_UP in ways) 1 else 0))
        val y = at.y + dy
        if (!holding && (y < 0 || y > 1)) input.wheel(0.0, (if (y < 0) y else y - 1) * WHEEL)
        at = NormPoint((at.x + dx).coerceIn(0.0, 1.0), y.coerceIn(0.0, 1.0))
        input.move(at.x, at.y)
        show(at)
    }

    /** Lets go of everything. `away`: the pointer is not shown any more either. */
    fun stop(away: Boolean) {
        ways.clear()
        if (holding) input.button(MouseButton.LEFT, false, at)
        pressedAt = 0
        holding = false
        show(at.takeIf { phone && !away })
    }

    private companion object {
        val ARROWS = setOf(KeyEvent.KEYCODE_DPAD_UP, KeyEvent.KEYCODE_DPAD_DOWN, KeyEvent.KEYCODE_DPAD_LEFT, KeyEvent.KEYCODE_DPAD_RIGHT)
        const val TAP = 0.004
        /** Parts of the width in a second. */
        const val SLOW = 0.05
        const val FAST = 0.75
        const val LONG_MS = 550L
        const val WHEEL = 3000.0
        const val PAGE = 480.0
    }
}
