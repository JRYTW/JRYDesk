package app.jrydesk.core

import kotlin.math.abs
import kotlin.math.hypot
import kotlin.math.max

data class GesturePoint(val id: Int, val x: Double, val y: Double)

sealed interface GestureAction {
    /** Sent on touch-up without waiting; a double tap is two taps, the second with count 2 at the first one's position. */
    data class Tap(val x: Double, val y: Double, val count: Int) : GestureAction
    data class LongPress(val x: Double, val y: Double) : GestureAction
    /** Middle of the three fingers. */
    data class ThreeTap(val x: Double, val y: Double) : GestureAction
    data class Move(val x: Double, val y: Double, val dx: Double, val dy: Double, val dt: Double) : GestureAction
    data object MoveEnd : GestureAction
    /** dx/dy is the travel that triggered the drag; 0,0 when it was triggered by holding still. */
    data class DragStart(val x: Double, val y: Double, val dx: Double, val dy: Double) : GestureAction
    data class DragMove(val x: Double, val y: Double, val dx: Double, val dy: Double, val dt: Double) : GestureAction
    data class DragEnd(val x: Double, val y: Double, val cancelled: Boolean) : GestureAction
    /** Three fingers. */
    data class ScrollStart(val x: Double, val y: Double) : GestureAction
    data class Scroll(val dx: Double, val dy: Double) : GestureAction
    /** Velocity in points per ms. */
    data class ScrollEnd(val vx: Double, val vy: Double) : GestureAction
    /** Two fingers, zooming and panning at once. */
    data object PinchStart : GestureAction
    data class Pinch(val x: Double, val y: Double, val scale: Double, val dx: Double, val dy: Double) : GestureAction
    /** cancelled: a third finger arrived, so this was the beginning of something else and must be undone. */
    data class PinchEnd(val cancelled: Boolean) : GestureAction
}

data class GestureConfig(
    val slop: Double = 10.0,
    val doubleTapMs: Double = 300.0,
    val doubleTapSlop: Double = 40.0,
    val longPressMs: Double = 500.0,
    val multiTapMs: Double = 400.0,
    val scrollSlop: Double = 10.0,
    /** Change of distance from which two fingers zoom and not only pan. */
    val pinchSlop: Double = 18.0,
    /** Two fingers do nothing for this long, because a third one may be about to land. */
    val settleMs: Double = 70.0,
    /** Until this long after the second finger, a third one still turns the gesture into a three-finger one. */
    val joinMs: Double = 260.0,
)

/**
 * Touch gesture recogniser, the same as apps/client/src/input/gestures.ts. Pure: contacts and timestamps in, actions out.
 * The caller must run tick() at nextDeadline() so that a motionless finger can become a long press.
 */
class GestureRecognizer(private val cfg: GestureConfig = GestureConfig()) {
    private enum class State {
        IDLE,
        /** One finger, undecided. */
        ONE,
        /** Finger back down right after a tap, undecided. */
        SECOND,
        MOVING, DRAGGING,
        /** Several fingers, undecided. */
        MULTI,
        SCROLL, PINCH,
        /** Finished; ignore everything until all fingers are up. */
        DRAIN,
    }
    private class Contact(var x: Double, var y: Double, val sx: Double, val sy: Double, var t: Double)
    private class LastTap(val x: Double, val y: Double, val t: Double, val count: Int)
    private class Sample(val t: Double, val x: Double, val y: Double)
    private class Centre(val x: Double, val y: Double)
    private class Geometry(val centre: Centre, val dist: Double)

    private var state = State.IDLE
    /** In the order in which the fingers came down. */
    private val contacts = LinkedHashMap<Int, Contact>()
    private var primary = -1
    private var startedAt = 0.0
    private var lastTap: LastTap? = null

    private var maxFingers = 0
    private var lifted = false
    private var spoiled = false
    /** When the last finger joined. */
    private var joinedAt = 0.0
    private var startCentre = Centre(0.0, 0.0)
    private var startDist = 0.0
    private var zooming = false
    private var centre = Centre(0.0, 0.0)
    private var dist = 0.0
    private val samples = ArrayDeque<Sample>()

    val active: Boolean get() = contacts.isNotEmpty()

    fun nextDeadline(): Double? = if (state == State.ONE || state == State.SECOND) startedAt + cfg.longPressMs else null

    fun tick(t: Double): List<GestureAction> {
        val deadline = nextDeadline() ?: return emptyList()
        if (t < deadline) return emptyList()
        val c = contacts.getValue(primary)
        lastTap = null
        if (state == State.ONE) {
            state = State.DRAIN
            return listOf(GestureAction.LongPress(c.sx, c.sy))
        }
        state = State.DRAGGING
        return listOf(GestureAction.DragStart(c.sx, c.sy, 0.0, 0.0))
    }

    fun down(id: Int, x: Double, y: Double, t: Double): List<GestureAction> {
        // The same id again means its touch-up was lost.
        val out = (if (id in contacts) cancel() else tick(t)).toMutableList()
        contacts[id] = Contact(x, y, x, y, t)
        when (state) {
            State.IDLE -> {
                val last = lastTap
                val again = last != null && t - last.t <= cfg.doubleTapMs && hypot(x - last.x, y - last.y) <= cfg.doubleTapSlop
                if (!again) lastTap = null
                state = if (again) State.SECOND else State.ONE
                primary = id
                startedAt = t
            }
            State.ONE, State.SECOND -> enterMulti(t, false)
            State.MOVING -> {
                out += GestureAction.MoveEnd
                enterMulti(t, true)
            }
            State.MULTI -> if (lifted) state = State.DRAIN else enterMulti(t, spoiled)
            // Three fingers rarely land together; two of them may already have looked like a zoom.
            State.PINCH -> if (contacts.size == 3 && t - joinedAt <= cfg.joinMs) {
                out += GestureAction.PinchEnd(cancelled = true)
                enterMulti(t, true)
            }
            // An extra finger never disturbs a drag or scroll that is under way.
            State.DRAGGING, State.SCROLL, State.DRAIN -> {}
        }
        return out
    }

    /** All contacts that moved in one event go in one call, or the geometry of several fingers would be judged half-updated. */
    fun move(points: List<GesturePoint>, t: Double): List<GestureAction> {
        val out = tick(t).toMutableList()
        val first = contacts[primary]
        val before = first?.let { Contact(it.x, it.y, it.sx, it.sy, it.t) }
        for (p in points) {
            val c = contacts[p.id] ?: continue
            c.x = p.x
            c.y = p.y
            c.t = t
        }
        when (state) {
            State.ONE, State.SECOND -> if (first != null) leaveSlop(first, t, out)
            State.MOVING, State.DRAGGING -> if (first != null && before != null && (first.x != before.x || first.y != before.y)) {
                val dx = first.x - before.x
                val dy = first.y - before.y
                val dt = max(1.0, t - before.t)
                out += if (state == State.MOVING) GestureAction.Move(first.x, first.y, dx, dy, dt)
                else GestureAction.DragMove(first.x, first.y, dx, dy, dt)
            }
            State.MULTI -> {
                if (contacts.values.any { hypot(it.x - it.sx, it.y - it.sy) > cfg.slop * 1.5 }) spoiled = true
                if (!lifted) decide(out, t)
            }
            State.SCROLL -> updateScroll(out, t)
            State.PINCH -> updatePinch(out)
            State.IDLE, State.DRAIN -> {}
        }
        return out
    }

    private fun leaveSlop(c: Contact, t: Double, out: MutableList<GestureAction>) {
        val dx = c.x - c.sx
        val dy = c.y - c.sy
        if (hypot(dx, dy) <= cfg.slop) return
        val dt = max(1.0, t - startedAt)
        lastTap = null
        if (state == State.SECOND) {
            state = State.DRAGGING
            out += GestureAction.DragStart(c.sx, c.sy, dx, dy)
            out += GestureAction.DragMove(c.x, c.y, dx, dy, dt)
        } else {
            state = State.MOVING
            out += GestureAction.Move(c.x, c.y, dx, dy, dt)
        }
    }

    fun up(id: Int, t: Double): List<GestureAction> {
        val out = tick(t).toMutableList()
        val index = contacts.keys.indexOf(id)
        val c = contacts.remove(id) ?: return out
        when (state) {
            State.ONE -> {
                lastTap = LastTap(c.sx, c.sy, t, 1)
                out += GestureAction.Tap(c.sx, c.sy, 1)
            }
            State.SECOND -> {
                val last = lastTap ?: LastTap(c.sx, c.sy, t, 0)
                lastTap = LastTap(last.x, last.y, t, last.count + 1)
                out += GestureAction.Tap(last.x, last.y, last.count + 1)
            }
            State.MOVING -> out += GestureAction.MoveEnd
            State.DRAGGING -> {
                if (id != primary) return out
                out += GestureAction.DragEnd(c.x, c.y, cancelled = false)
            }
            State.MULTI -> {
                lifted = true
                if (contacts.isNotEmpty()) return out
                if (maxFingers == 3 && !spoiled && t - joinedAt <= cfg.multiTapMs) out += GestureAction.ThreeTap(startCentre.x, startCentre.y)
            }
            State.SCROLL -> {
                if (index > 2) return out
                out += velocity(t)
            }
            State.PINCH -> {
                // Extra fingers do not count; it ends with one of the two that zoom.
                if (index > 1) return out
                out += GestureAction.PinchEnd(cancelled = false)
            }
            State.IDLE, State.DRAIN -> {}
        }
        state = if (contacts.isEmpty()) State.IDLE else State.DRAIN
        return out
    }

    /** Touch cancelled, background, disconnect: ends whatever is running and forgets every contact. */
    fun cancel(): List<GestureAction> {
        val c = contacts[primary]
        val out = when (state) {
            State.MOVING -> listOf(GestureAction.MoveEnd)
            State.DRAGGING -> listOf(GestureAction.DragEnd(c?.x ?: 0.0, c?.y ?: 0.0, cancelled = true))
            State.SCROLL -> listOf(GestureAction.ScrollEnd(0.0, 0.0))
            State.PINCH -> listOf(GestureAction.PinchEnd(cancelled = false))
            else -> emptyList()
        }
        contacts.clear()
        lastTap = null
        state = State.IDLE
        return out
    }

    /** Also called for every further finger, which starts the measuring over. */
    private fun enterMulti(t: Double, spoiled: Boolean) {
        state = State.MULTI
        lastTap = null
        maxFingers = contacts.size
        lifted = false
        this.spoiled = spoiled
        joinedAt = t
        val g = geometry()
        startCentre = g.centre
        startDist = g.dist
    }

    /** Middle of the first two or three contacts, and the distance between the first two. Later ones are ignored. */
    private fun geometry(): Geometry {
        val used = contacts.values.take(if (maxFingers == 2) 2 else 3)
        if (used.size < 2) return Geometry(centre, dist)
        val middle = Centre(used.sumOf { it.x } / used.size, used.sumOf { it.y } / used.size)
        return Geometry(middle, max(10.0, hypot(used[0].x - used[1].x, used[0].y - used[1].y)))
    }

    private fun decide(out: MutableList<GestureAction>, t: Double) {
        val g = geometry()
        val travel = hypot(g.centre.x - startCentre.x, g.centre.y - startCentre.y)
        if (maxFingers == 3) {
            if (travel <= cfg.scrollSlop) return
            state = State.SCROLL
            samples.clear()
            centre = startCentre
            out += GestureAction.ScrollStart(startCentre.x, startCentre.y)
            updateScroll(out, t)
        } else if (maxFingers == 2 && t - joinedAt >= cfg.settleMs) {
            if (travel <= cfg.scrollSlop && abs(g.dist - startDist) <= cfg.pinchSlop) return
            state = State.PINCH
            zooming = false
            centre = startCentre
            out += GestureAction.PinchStart
            updatePinch(out)
        }
    }

    private fun updateScroll(out: MutableList<GestureAction>, t: Double) {
        val g = geometry()
        val dx = g.centre.x - centre.x
        val dy = g.centre.y - centre.y
        samples.addLast(Sample(t, g.centre.x, g.centre.y))
        while (samples.size > 2 && t - samples.first().t > VELOCITY_WINDOW_MS) samples.removeFirst()
        if (dx != 0.0 || dy != 0.0) out += GestureAction.Scroll(dx, dy)
        centre = g.centre
    }

    private fun updatePinch(out: MutableList<GestureAction>) {
        val g = geometry()
        val dx = g.centre.x - centre.x
        val dy = g.centre.y - centre.y
        // Fingers that only pan never keep their distance exactly; the picture must not breathe with them.
        if (!zooming && abs(g.dist - startDist) > cfg.pinchSlop) {
            zooming = true
            dist = g.dist
        }
        val scale = if (zooming) g.dist / dist else 1.0
        if (dx != 0.0 || dy != 0.0 || scale != 1.0) out += GestureAction.Pinch(g.centre.x, g.centre.y, scale, dx, dy)
        centre = g.centre
        dist = g.dist
    }

    private fun velocity(t: Double): GestureAction.ScrollEnd {
        val first = samples.firstOrNull()
        val last = samples.lastOrNull()
        // Fingers that rested before lifting do not fling.
        if (first == null || last == null || last.t <= first.t || t - last.t > 50) return GestureAction.ScrollEnd(0.0, 0.0)
        val dt = last.t - first.t
        return GestureAction.ScrollEnd((last.x - first.x) / dt, (last.y - first.y) / dt)
    }

    private companion object {
        const val VELOCITY_WINDOW_MS = 80.0
    }
}
