package app.jrydesk.core

import kotlin.math.abs
import kotlin.math.truncate

/** Orders and coalesces input, and remembers what is held down so that it can always be let go. */
class InputSender internal constructor(
    private val transmit: (InputMessage) -> Unit,
    /** True while the channel has a backlog; pointer movement is then held back and merged. */
    private val congested: () -> Boolean,
) {
    private var at: NormPoint? = null
    private var relX = 0.0
    private var relY = 0.0
    private var raw = false
    private var wheelX = 0.0
    private var wheelY = 0.0
    private val buttons = LinkedHashSet<MouseButton>()
    private val keys = LinkedHashSet<String>()
    /** Fingers on the screen of a phone, and where they have gone since. */
    private val touched = LinkedHashSet<Int>()
    private val fingers = LinkedHashMap<Int, NormPoint>()

    var enabled = true
        internal set

    /** Merged movement is waiting: call flush() on the next display frame. */
    var onNeedsFlush: (() -> Unit)? = null

    val holding: Boolean get() = buttons.isNotEmpty() || keys.isNotEmpty()

    val needsFlush: Boolean
        get() = at != null || fingers.isNotEmpty() || abs(relX) >= 1 || abs(relY) >= 1 || abs(wheelX) >= 1 || abs(wheelY) >= 1

    fun move(x: Double, y: Double) {
        if (!enabled || !x.isFinite() || !y.isFinite()) return
        at = NormPoint(clamp(x, 0.0, 1.0), clamp(y, 0.0, 1.0))
        schedule()
    }

    /** `raw`: for games, see InputMessage.Rel. */
    fun moveBy(dx: Double, dy: Double, raw: Boolean = false) {
        this.raw = raw
        if (!enabled || !dx.isFinite() || !dy.isFinite()) return
        relX += dx
        relY += dy
        schedule()
    }

    /** One finger on the screen of a phone. */
    fun touch(id: Int, phase: TouchPhase, x: Double, y: Double) {
        if (if (phase == TouchPhase.DOWN) !enabled else id !in touched) return
        if (phase == TouchPhase.MOVE) {
            fingers[id] = NormPoint(x, y)
            return schedule()
        }
        flush(force = true)
        if (phase == TouchPhase.DOWN) touched.add(id) else touched.remove(id)
        transmit(InputMessage.Touch(id, phase, x, y))
    }

    fun wheel(dx: Double, dy: Double) {
        if (!enabled || !dx.isFinite() || !dy.isFinite()) return
        wheelX += dx
        wheelY += dy
        schedule()
    }

    fun button(b: MouseButton, down: Boolean, at: NormPoint? = null) {
        if (down && !enabled) return
        if (!down && b !in buttons) return
        // The button carries its own position, so a pending absolute move is redundant.
        if (at != null) this.at = null
        // Movement made before the button must arrive before it, even through a backlog.
        flush(force = true)
        if (down) buttons.add(b) else buttons.remove(b)
        transmit(InputMessage.Button(b, down, at))
    }

    fun click(b: MouseButton, at: NormPoint? = null) {
        button(b, true, at)
        button(b, false, at)
    }

    fun key(code: String, down: Boolean) {
        if (down && !enabled) return
        if (!down && code !in keys) return
        flush(force = true)
        if (down) keys.add(code) else keys.remove(code)
        transmit(InputMessage.Key(code, down))
    }

    fun combo(codes: List<String>) {
        if (!enabled || codes.isEmpty()) return
        flush(force = true)
        transmit(InputMessage.Combo(codes))
    }

    fun text(s: String) {
        if (!enabled) return
        flush(force = true)
        var rest = s
        while (rest.isNotEmpty()) {
            val part = rest.cut(Limits.MAX_TEXT_CHARS)
            transmit(InputMessage.Text(part))
            rest = rest.substring(part.length)
        }
    }

    /** One key of the key row or a shortcut, with the sticky modifiers. */
    fun press(code: String, sticky: StickyModifiers) = combo(sticky.take().map { it.code } + code)

    /** What KeyboardBuffer produced, with the sticky modifiers. */
    fun apply(ops: List<KeyOp>, sticky: StickyModifiers) {
        for (op in ops) {
            when (op) {
                is KeyOp.Press -> press(op.code, sticky)
                is KeyOp.Text ->
                    if (op.text.codePointCount(0, op.text.length) > 1) text(op.text)
                    else KeyMap.comboForChar(sticky.take(), op.text)?.let(::combo) ?: text(op.text)
            }
        }
    }

    fun releaseAll() {
        dropPending()
        for (b in buttons.toList()) button(b, false)
        for (k in keys.toList().asReversed()) key(k, false)
        touched.clear()
        transmit(InputMessage.Release)
    }

    /** The channel is gone; the host lets go of everything by itself. */
    internal fun forget() {
        dropPending()
        buttons.clear()
        touched.clear()
        keys.clear()
    }

    /** Sends the merged movement, unless the link has a backlog. */
    fun flush() = flush(force = false)

    private fun dropPending() {
        at = null
        fingers.clear()
        relX = 0.0
        relY = 0.0
        wheelX = 0.0
        wheelY = 0.0
    }

    private fun schedule() {
        if (needsFlush) onNeedsFlush?.invoke()
    }

    private fun flush(force: Boolean) {
        if (!enabled) return dropPending()
        if (!force && congested()) return
        for ((id, p) in fingers) transmit(InputMessage.Touch(id, TouchPhase.MOVE, p.x, p.y))
        fingers.clear()
        at?.let { transmit(InputMessage.Move(it.x, it.y)) }
        at = null
        // Whole numbers only, keeping the remainder, so that slow movement is not lost to rounding.
        val dx = truncate(clamp(relX, -10_000.0, 10_000.0))
        val dy = truncate(clamp(relY, -10_000.0, 10_000.0))
        if (dx != 0.0 || dy != 0.0) {
            transmit(InputMessage.Rel(dx, dy, raw))
            relX -= dx
            relY -= dy
        }
        val wx = truncate(clamp(wheelX, -12_000.0, 12_000.0))
        val wy = truncate(clamp(wheelY, -12_000.0, 12_000.0))
        if (wx != 0.0 || wy != 0.0) {
            transmit(InputMessage.Wheel(wx, wy))
            wheelX -= wx
            wheelY -= wy
        }
    }
}
