package app.jrydesk.core

import kotlin.math.hypot
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Job

data class PenStyle(
    /** #rrggbb */
    val color: String,
    /** Fraction of the display height. */
    val width: Double,
) {
    /** The PC draws it translucent. */
    val highlighter get() = width >= HIGHLIGHTER_WIDTH

    companion object {
        const val HIGHLIGHTER_WIDTH = 0.02
    }
}

class InkStroke(val style: PenStyle, val points: List<NormPoint>)

/**
 * Strokes on the shared screen: collects points, sends them in batches, and remembers them for a moment, so that the
 * page can show them until the PC's own picture of them arrives.
 */
class Pen(var style: PenStyle, private val scope: CoroutineScope, private val clock: Clock, private val send: (ControlFromClient) -> Unit) {
    private class Point(val at: NormPoint, val t: Long)
    private class Stroke(val id: Long, val style: PenStyle) {
        val points = ArrayList<Point>()
    }

    private var stroke: Stroke? = null
    private val recent = ArrayList<Stroke>()
    private val unsent = ArrayList<Double>()
    private var sentAny = false
    private var timer: Job? = null
    private var nextId = readU32(DeskCrypto.randomBytes(4))

    /** There is something to show. */
    var onInk: (() -> Unit)? = null
    val drawing get() = stroke != null

    fun down(x: Double, y: Double) {
        up()
        nextId = nextId + 1 and U32_MAX
        stroke = Stroke(nextId, style).also(recent::add)
        sentAny = false
        add(x, y)
    }

    fun move(x: Double, y: Double) {
        val last = stroke?.points?.last()?.at ?: return
        if (hypot(x - last.x, y - last.y) >= MIN_STEP) add(x, y)
    }

    fun up() {
        if (stroke == null) return
        flush(end = true)
        stroke = null
    }

    /** It was the beginning of something else, such as two fingers. */
    fun cancel() {
        val s = stroke ?: return
        val sent = sentAny
        if (sent) flush(end = true)
        timer?.cancel()
        timer = null
        unsent.clear()
        stroke = null
        recent.remove(s)
        if (sent) send(ControlFromClient.DrawUndo)
        onInk?.invoke()
    }

    fun undo() = wipe(ControlFromClient.DrawUndo)
    fun clear() = wipe(ControlFromClient.DrawClear)

    private fun wipe(msg: ControlFromClient) {
        up()
        recent.clear()
        send(msg)
        onInk?.invoke()
    }

    /** What the video cannot show yet: everything drawn within the last `ms`. */
    fun echo(ms: Long): List<InkStroke> {
        val from = clock.uptime - ms
        recent.removeAll { it !== stroke && it.points.last().t <= from }
        return recent.mapNotNull { s ->
            val first = s.points.indexOfFirst { it.t > from }
            // One point more, so that the line joins what is in the video already.
            if (first < 0) null else InkStroke(s.style, s.points.drop((first - 1).coerceAtLeast(0)).map { it.at })
        }
    }

    private fun add(x: Double, y: Double) {
        val p = NormPoint(unit(x), unit(y))
        stroke!!.points += Point(p, clock.uptime)
        unsent += p.x
        unsent += p.y
        if (unsent.size >= Limits.MAX_DRAW_NUMBERS) flush(end = false)
        else if (timer == null) timer = scope.after(BATCH_MS) { flush(end = false) }
        onInk?.invoke()
    }

    private fun flush(end: Boolean) {
        timer?.cancel()
        timer = null
        val s = stroke ?: return
        if (!end && unsent.isEmpty()) return
        send(ControlFromClient.Draw(s.id, s.style.color, s.style.width, unsent.toList(), end))
        unsent.clear()
        sentAny = true
    }

    private fun unit(v: Double) = Math.round(v.coerceIn(0.0, 1.0) * 1e5) / 1e5

    private companion object {
        const val BATCH_MS = 40L
        /** Points closer than this say nothing new. */
        const val MIN_STEP = 0.0004
    }
}
