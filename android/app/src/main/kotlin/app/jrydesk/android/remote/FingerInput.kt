package app.jrydesk.android.remote

import android.os.Handler
import android.os.Looper
import android.os.SystemClock
import android.view.Choreographer
import android.view.HapticFeedbackConstants
import android.view.MotionEvent
import android.view.View
import app.jrydesk.core.GestureAction
import app.jrydesk.core.GesturePoint
import app.jrydesk.core.GestureRecognizer
import app.jrydesk.core.InputSender
import app.jrydesk.core.Pen
import app.jrydesk.core.PointerController
import app.jrydesk.core.TouchPhase
import app.jrydesk.core.ViewTransform
import kotlin.math.abs

/**
 * Leads the fingers on a view through the recogniser to the pointer, and sends merged movement once per frame. The remote
 * screen and the gesture tutorial share it, so what is learned there is exactly what works here. Counts in dp.
 */
class FingerInput(private val view: View, private val pointer: PointerController, private val input: InputSender, private val transform: ViewTransform) {
    private class Drawing(val id: Int, val at: Long)

    private val density = view.resources.displayMetrics.density
    private val gestures = GestureRecognizer()
    private val handler = Handler(Looper.getMainLooper())
    private val deadline = Runnable {
        val due = gestures.nextDeadline() ?: return@Runnable
        val t = maxOf(due, now())
        run(gestures.tick(t), t)
    }
    private var frameWanted = false
    /** The current touch only stopped a fling, so it must not click. */
    private var swallowTap = false
    /** Fingers draw instead of pointing. Two of them still zoom. */
    var pen: Pen? = null
        set(value) {
            reset()
            field = value
        }
    private var drawing: Drawing? = null
    /** The other side is a phone: fingers arrive there as they are. */
    var direct = false
        set(value) {
            if (value != field) reset()
            field = value
        }
    /** Contacts here, and their numbers there. */
    private val passed = HashMap<Int, Int>()
    /** A finger that sweeps in from the side. */
    interface Edge {
        /** From the right side or the left one, and how far down it began. */
        fun began(right: Boolean, y: Float)
        fun moved(x: Float, y: Float, t: Long)
        fun lifted(t: Long)
        fun cancelled()
    }

    /** Null: edges are nothing special. */
    var edge: Edge? = null
    /** A touch at the edge waits here until it is clear that it is no sweep, so that none of it reaches the computer. */
    private var held: MotionEvent? = null
    private var swept = false
    /** The finger that sweeps. Others mean nothing meanwhile. */
    private var sweeper = -1

    init {
        input.onNeedsFlush = ::wantFrame
        pointer.onNeedsFrame = ::wantFrame
    }

    private fun now() = SystemClock.uptimeMillis().toDouble()

    /** Ends every gesture without its effect. */
    fun reset() {
        handler.removeCallbacks(deadline)
        drop()
        gestures.cancel()
        pen?.up()
        drawing = null
        pointer.reset()
    }

    fun shutDown() {
        reset()
        input.onNeedsFlush = null
        pointer.onNeedsFrame = null
    }

    private fun wantFrame() {
        if (frameWanted) return
        frameWanted = true
        Choreographer.getInstance().postFrameCallback { ns ->
            frameWanted = false
            if (pointer.flinging) pointer.frame(ns / 1e6)
            input.flush()
            if (pointer.flinging || input.needsFlush) wantFrame()
        }
    }

    // --------------------------------------------------------------- touches

    fun onTouch(e: MotionEvent) {
        if (sweeps(e)) return
        if (direct && pen == null) return pass(e)
        when (e.actionMasked) {
            MotionEvent.ACTION_DOWN, MotionEvent.ACTION_POINTER_DOWN -> {
                // Every contact is new, yet one is still registered: its end was lost.
                if (e.actionMasked == MotionEvent.ACTION_DOWN && gestures.active) run(gestures.cancel(), e.eventTime.toDouble())
                pen?.let { penDown(it, e) }
                val i = e.actionIndex
                down(e.getPointerId(i), e.getX(i) / density, e.getY(i) / density, e.eventTime.toDouble())
            }
            MotionEvent.ACTION_MOVE -> {
                draw(e)
                move(List(e.pointerCount) { GesturePoint(e.getPointerId(it), (e.getX(it) / density).toDouble(), (e.getY(it) / density).toDouble()) }, e.eventTime.toDouble())
            }
            MotionEvent.ACTION_POINTER_UP, MotionEvent.ACTION_UP -> {
                val id = e.getPointerId(e.actionIndex)
                if (drawing?.id == id) {
                    pen?.up()
                    drawing = null
                }
                up(id, e.eventTime.toDouble())
            }
            MotionEvent.ACTION_CANCEL -> cancelled(e.eventTime.toDouble())
        }
    }

    private fun pass(e: MotionEvent) {
        fun send(i: Int, phase: TouchPhase) {
            val at = transform.toNorm((e.getX(i) / density).toDouble(), (e.getY(i) / density).toDouble())
            input.touch(passed[e.getPointerId(i)] ?: return, phase, at.x, at.y)
        }
        val i = e.actionIndex
        when (e.actionMasked) {
            MotionEvent.ACTION_DOWN, MotionEvent.ACTION_POINTER_DOWN -> {
                if (e.actionMasked == MotionEvent.ACTION_DOWN) passed.clear()
                if (!transform.contains((e.getX(i) / density).toDouble(), (e.getY(i) / density).toDouble())) return
                passed[e.getPointerId(i)] = (0..9).firstOrNull { it !in passed.values } ?: return
                send(i, TouchPhase.DOWN)
            }
            MotionEvent.ACTION_MOVE -> for (n in 0 until e.pointerCount) send(n, TouchPhase.MOVE)
            MotionEvent.ACTION_POINTER_UP, MotionEvent.ACTION_UP -> {
                send(i, TouchPhase.UP)
                passed.remove(e.getPointerId(i))
            }
            MotionEvent.ACTION_CANCEL -> {
                passed.clear()
                input.releaseAll()
            }
        }
    }

    private fun cancelled(t: Double) {
        pen?.up()
        drawing = null
        run(gestures.cancel(), t)
        input.releaseAll()
    }

    /** True while the touch may be, or was, a sweep from the side. */
    private fun sweeps(e: MotionEvent): Boolean {
        // On the whiteboard the edges are nothing special.
        val edge = edge?.takeIf { pen == null } ?: return false
        if (e.actionMasked == MotionEvent.ACTION_DOWN) {
            swept = false
            drop()
            if (e.x > EDGE * density && e.x < view.width - EDGE * density) return false
            held = MotionEvent.obtain(e)
            return true
        }
        if (swept) {
            follow(edge, e)
            return true
        }
        val start = held ?: return false
        val dx = (e.x - start.x) / density
        val dy = (e.y - start.y) / density
        val right = start.x > view.width / 2
        val inward = if (right) -dx else dx
        when {
            e.actionMasked == MotionEvent.ACTION_MOVE && inward > SWEEP && inward > abs(dy) * 1.2f -> {
                swept = true
                drop()
                view.performHapticFeedback(HapticFeedbackConstants.VIRTUAL_KEY)
                sweeper = e.getPointerId(0)
                edge.began(right, start.y / density)
                follow(edge, e)
                return true
            }
            e.actionMasked == MotionEvent.ACTION_MOVE && maxOf(abs(dx), abs(dy)) <= SWEEP && e.eventTime - start.eventTime < HOLD_MS -> return true
        }
        // It is something else: what was held back happens now.
        held = null
        onTouch(start)
        start.recycle()
        return false
    }

    private fun follow(edge: Edge, e: MotionEvent) {
        val i = e.findPointerIndex(sweeper)
        if (i < 0) return
        val up = e.actionMasked == MotionEvent.ACTION_UP || e.actionMasked == MotionEvent.ACTION_POINTER_UP && e.actionIndex == i
        if (e.actionMasked == MotionEvent.ACTION_CANCEL) edge.cancelled()
        else {
            edge.moved(e.getX(i) / density, e.getY(i) / density, e.eventTime)
            if (up) edge.lifted(e.eventTime)
        }
        if (up || e.actionMasked == MotionEvent.ACTION_CANCEL) sweeper = -1
    }

    private fun drop() {
        held?.recycle()
        held = null
    }

    // ---------------------------------------------------------------- drawing

    private fun penDown(pen: Pen, e: MotionEvent) {
        val before = drawing
        if (e.pointerCount == 1) {
            drawing = Drawing(e.getPointerId(0), e.eventTime)
            val at = transform.toNorm((e.x / density).toDouble(), (e.y / density).toDouble())
            pen.down(at.x, at.y)
        } else if (before != null) {
            // A line that has been going on for a while is meant; what a pinch began with is not.
            if (e.eventTime - before.at < JOIN_MS) pen.cancel() else pen.up()
            drawing = null
        }
    }

    private fun draw(e: MotionEvent) {
        val pen = pen ?: return
        val i = e.findPointerIndex(drawing?.id ?: return)
        if (i < 0) return
        fun add(x: Float, y: Float) = transform.toNorm((x / density).toDouble(), (y / density).toDouble()).let { pen.move(it.x, it.y) }
        for (h in 0 until e.historySize) add(e.getHistoricalX(i, h), e.getHistoricalY(i, h))
        add(e.getX(i), e.getY(i))
    }

    // ---------------------------- contacts, also those of the hand that shows a gesture

    fun down(id: Int, x: Float, y: Float, t: Double) {
        if (!gestures.active) swallowTap = pointer.flinging
        pointer.stopFling()
        run(gestures.down(id, x.toDouble(), y.toDouble(), t), t)
    }

    fun move(points: List<GesturePoint>, t: Double) = run(gestures.move(points, t), t)

    fun up(id: Int, t: Double) = run(gestures.up(id, t), t)

    private fun run(actions: List<GestureAction>, t: Double) {
        for (a in actions) {
            if (pen != null && a !is GestureAction.Pinch && a !is GestureAction.PinchEnd && a != GestureAction.PinchStart) continue
            when (a) {
                is GestureAction.Tap, is GestureAction.ThreeTap -> if (swallowTap) continue
                is GestureAction.LongPress -> view.performHapticFeedback(HapticFeedbackConstants.LONG_PRESS)
                is GestureAction.DragStart -> view.performHapticFeedback(HapticFeedbackConstants.VIRTUAL_KEY)
                else -> Unit
            }
            pointer.handle(a, t)
        }
        handler.removeCallbacks(deadline)
        gestures.nextDeadline()?.let { handler.postDelayed(deadline, (it - now()).toLong().coerceAtLeast(0) + 1) }
    }

    private companion object {
        /** Width of the strip where a sweep begins, and how far it has to go. */
        const val EDGE = 20f
        const val SWEEP = 14f
        const val HOLD_MS = 180L
        /** A second finger this soon means that the first one was not going to draw. */
        const val JOIN_MS = 150L
    }
}
