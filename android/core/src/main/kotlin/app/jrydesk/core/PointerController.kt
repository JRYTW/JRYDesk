package app.jrydesk.core

import kotlin.math.abs
import kotlin.math.exp
import kotlin.math.hypot
import kotlin.math.max
import kotlin.math.min

enum class PointerMode(override val wire: String) : Wire { TOUCH("touch"), TRACKPAD("trackpad") }

data class PixelSize(val width: Double, val height: Double)

/** Turns recognised gestures into remote input and view changes. */
class PointerController(
    private val sender: InputSender,
    private val view: ViewTransform,
    /** Physical pixels of the active display. */
    private val displaySize: () -> PixelSize,
    /** Modifiers to hold during one click or drag. */
    private val takeModifiers: () -> List<Modifier>,
    /** Local feedback, in stage points. */
    private val onTap: ((x: Double, y: Double, button: MouseButton) -> Unit)? = null,
) {
    private class Click(val x: Double, val y: Double, val t: Double)
    private class Fling(val vx: Double, val vy: Double, val last: Double)
    private enum class Axis { X, Y }

    var mode = PointerMode.TRACKPAD
    var speed = 1.0
    /** A fling started: call frame() on every display frame while `flinging`. */
    var onNeedsFrame: (() -> Unit)? = null

    private var lastClick: Click? = null
    private var heldMods = emptyList<Modifier>()
    private var fling: Fling? = null
    private var axis: Axis? = null
    private var scrolledX = 0.0
    private var scrolledY = 0.0
    /** Where the picture was when the current pinch began. */
    private var viewBefore: ViewTransform.Place? = null
    /** Where the cursor of the host is, 0..1: the last thing it said, and what the present movement makes of it. */
    private var reported: NormPoint? = null
    private var cursor: NormPoint? = null
    private var moving = false
    /** The next movement still has the way in it that made it one. */
    private var slack = false
    private var pace: Double? = null
    /** Where the cursor will be once the host has caught up, 0..1; null while nothing moves it from here. */
    var onAim: ((NormPoint?) -> Unit)? = null

    val flinging: Boolean get() = fling != null

    fun stopFling() {
        fling = null
    }

    fun handle(a: GestureAction, now: Double) {
        when (a) {
            is GestureAction.Tap -> click(MouseButton.LEFT, a.x, a.y, now)
            is GestureAction.LongPress -> click(MouseButton.RIGHT, a.x, a.y, now)
            is GestureAction.ThreeTap -> click(MouseButton.MIDDLE, a.x, a.y, now)
            is GestureAction.Move -> {
                if (!moving) slack = true
                track(a.x, a.y, a.dx, a.dy, a.dt)
            }
            GestureAction.MoveEnd -> rest()
            is GestureAction.DragStart -> {
                slack = a.dx != 0.0 || a.dy != 0.0
                press(a, now)
            }
            is GestureAction.DragMove -> track(a.x, a.y, a.dx, a.dy, a.dt)
            is GestureAction.DragEnd -> {
                rest()
                sender.button(MouseButton.LEFT, false, if (mode == PointerMode.TOUCH && !a.cancelled) view.toNorm(a.x, a.y) else null)
                releaseModifiers()
            }
            is GestureAction.ScrollStart -> {
                axis = null
                scrolledX = 0.0
                scrolledY = 0.0
                if (mode == PointerMode.TOUCH) view.toNorm(a.x, a.y).let { sender.move(it.x, it.y) }
            }
            is GestureAction.Scroll -> scroll(a.dx, a.dy)
            is GestureAction.ScrollEnd -> {
                stopFling()
                if (hypot(a.vx, a.vy) >= 0.25) {
                    fling = Fling(a.vx, a.vy, now)
                    onNeedsFrame?.invoke()
                }
            }
            GestureAction.PinchStart -> viewBefore = view.place
            is GestureAction.Pinch -> {
                view.panBy(a.dx, a.dy)
                view.zoomAt(a.x, a.y, a.scale)
            }
            is GestureAction.PinchEnd -> {
                if (a.cancelled) viewBefore?.let(view::restore)
                viewBefore = null
            }
        }
    }

    /** Lets the scrolling glide on. Call before sender.flush(). */
    fun frame(t: Double) {
        val f = fling ?: return
        val dt = min(50.0, max(1.0, t - f.last))
        val decay = exp(-dt / 325)
        val vx = f.vx * decay
        val vy = f.vy * decay
        if (hypot(vx, vy) < 0.03) return stopFling()
        fling = Fling(vx, vy, t)
        scroll(vx * dt, vy * dt)
    }

    /** Lets go of everything; use on cancel, background and disconnect. */
    fun reset() {
        stopFling()
        heldMods = emptyList()
        lastClick = null
        viewBefore = null
        rest()
        sender.releaseAll()
    }

    private fun rest() {
        moving = false
        slack = false
        pace = null
        onAim?.invoke(null)
    }

    /** The picture follows the cursor. While the finger moves it, what the host says is late, so only a jump counts. */
    fun onHostCursor(x: Double, y: Double, inside: Boolean) {
        if (!inside) return
        reported = NormPoint(x, y)
        val c = cursor
        if (moving && c != null && max(abs(c.x - x), abs(c.y - y)) < CURSOR_JUMP) return
        cursor = reported
        if (mode == PointerMode.TRACKPAD) view.reveal(x, y)
    }

    /** Pans ahead of the answer of the host, so that the cursor never gets out of sight. */
    private fun follow(dx: Double, dy: Double) {
        if (!moving) cursor = reported
        moving = true
        val size = displaySize()
        val c = cursor
        if (c == null || size.width <= 0 || size.height <= 0) return
        val next = NormPoint((c.x + dx / size.width).coerceIn(0.0, 1.0), (c.y + dy / size.height).coerceIn(0.0, 1.0))
        cursor = next
        view.reveal(next.x, next.y)
        onAim?.invoke(next)
    }

    private fun track(x: Double, y: Double, dx: Double, dy: Double, dt: Double) {
        if (mode == PointerMode.TOUCH) {
            view.toNorm(x, y).let { sender.move(it.x, it.y) }
            return
        }
        val base = min(2.2, max(0.7, hostPxPerPoint / 2)) * speed
        val way = hypot(dx, dy)
        val now = way / dt
        val smooth = pace?.let { it + (now - it) * (1 - exp(-dt / PACE_MS)) } ?: now
        pace = smooth
        val g = gain(smooth, base) * (if (slack) max(0.0, 1 - SLOP / way) else 1.0)
        slack = false
        sender.moveBy(dx * g, dy * g)
        follow(dx * g, dy * g)
    }

    private fun click(b: MouseButton, x: Double, y: Double, now: Double) {
        if (mode == PointerMode.TOUCH && !view.contains(x, y, EDGE_MARGIN)) return
        val at = if (mode == PointerMode.TOUCH) view.toNorm(x, y) else null
        pressModifiers()
        sender.click(b, at)
        releaseModifiers()
        lastClick = if (b == MouseButton.LEFT) Click(at?.x ?: 0.0, at?.y ?: 0.0, now) else null
        onTap?.invoke(x, y, b)
    }

    private fun press(a: GestureAction.DragStart, now: Double) {
        val travel = hypot(a.dx, a.dy)
        val last = lastClick?.takeIf { travel > 0 && now - it.t < DOUBLE_CLICK_MS }
        val ux = if (travel > 0) a.dx / travel * DOUBLE_CLICK_ESCAPE_PX else 0.0
        val uy = if (travel > 0) a.dy / travel * DOUBLE_CLICK_ESCAPE_PX else 0.0
        pressModifiers()
        if (mode == PointerMode.TRACKPAD) {
            if (last != null) sender.moveBy(ux, uy)
            sender.button(MouseButton.LEFT, true)
            return
        }
        val size = displaySize()
        var at = view.toNorm(a.x, a.y)
        if (last != null && hypot((at.x - last.x) * size.width, (at.y - last.y) * size.height) < DOUBLE_CLICK_ESCAPE_PX) {
            at = NormPoint(clamp(last.x + ux / size.width, 0.0, 1.0), clamp(last.y + uy / size.height, 0.0, 1.0))
        }
        sender.button(MouseButton.LEFT, true, at)
    }

    private fun pressModifiers() {
        heldMods = takeModifiers()
        for (m in heldMods) sender.key(m.code, true)
    }

    private fun releaseModifiers() {
        for (m in heldMods.reversed()) sender.key(m.code, false)
        heldMods = emptyList()
    }

    private val hostPxPerPoint: Double get() = view.contentWidth.let { if (it > 0) displaySize().width / it else 1.0 }

    private fun scroll(dx: Double, dy: Double) {
        scrolledX += abs(dx)
        scrolledY += abs(dy)
        if (axis == null && scrolledX + scrolledY > 20) {
            if (scrolledY > scrolledX * 2) axis = Axis.Y
            else if (scrolledX > scrolledY * 2) axis = Axis.X
        }
        val k = min(4.0, max(1.5, hostPxPerPoint))
        // The content follows the fingers, so dragging up scrolls down.
        sender.wheel(if (axis == Axis.Y) 0.0 else -dx * k, if (axis == Axis.X) 0.0 else -dy * k)
    }

    companion object {
        /** Taps further than this outside the picture are ignored instead of clicking its edge. */
        private const val EDGE_MARGIN = 24.0
        /**
         * A drag starts with a press right after a click. Within Windows' double-click distance that press would count as
         * a double click (maximising the window being dragged), so it is moved out of that distance.
         */
        private const val DOUBLE_CLICK_ESCAPE_PX = 6.0
        private const val DOUBLE_CLICK_MS = 600.0
        /** Further than this from where it should be, the cursor is on another display or was moved by someone else. */
        private const val CURSOR_JUMP = 0.3

        /** Host pixels moved per point of finger travel, growing with speed (points per ms). */
        internal fun gain(speed: Double, base: Double): Double =
            base * (if (speed < AIMING) 0.5 + 0.4 * speed / AIMING else 0.9 + min(4.0, 2.4 * (speed - AIMING)))
        /** A finger goes this far before it counts as moving. The cursor must not make up for it in one leap. */
        private val SLOP = GestureConfig().slop
        /** The speed of a finger is measured unevenly, and the cursor must not feel that. */
        private const val PACE_MS = 28.0
        /** Points per ms: slower than this somebody aims. */
        private const val AIMING = 0.12
    }
}
