package app.jrydesk.android.host

import android.os.SystemClock
import android.os.Build
import android.accessibilityservice.AccessibilityService
import android.accessibilityservice.GestureDescription
import android.accessibilityservice.GestureDescription.StrokeDescription
import android.graphics.Path
import app.jrydesk.core.TouchPhase

/**
 * Fingers that somebody else moves. Android only takes finished strokes, so a finger is made of short ones that go on where the
 * last one ended; what comes in meanwhile waits for the next.
 */
class Fingers(private val service: AccessibilityService) {
    private class Finger(var x: Float, var y: Float) {
        val way = ArrayList<Pair<Float, Float>>()
        var stroke: StrokeDescription? = null
        var up = false
        val since = SystemClock.uptimeMillis()
    }

    private val fingers = LinkedHashMap<Int, Finger>()
    private var busy = false

    val any get() = fingers.isNotEmpty()

    fun touch(id: Int, phase: TouchPhase, x: Float, y: Float) {
        val f = fingers[id]
        when (phase) {
            TouchPhase.DOWN -> {
                // The same finger again before its last stroke is over: that one has to end first.
                val key = if (f == null) id else ended(id, f)
                if (fingers.size < GestureDescription.getMaxStrokeCount()) fingers[key] = Finger(x, y).also { it.way += x to y }
            }
            TouchPhase.MOVE -> if (f != null && !f.up) f.way += x to y
            TouchPhase.UP -> if (f != null) {
                f.way += x to y
                f.up = true
            }
        }
        go()
    }

    /** A double tap is quicker than the strokes: the old finger goes on under another number. */
    private fun ended(id: Int, f: Finger): Int {
        fingers.remove(id)
        f.up = true
        fingers[(100..Int.MAX_VALUE).first { it !in fingers }] = f
        return id
    }

    fun release() {
        fingers.values.forEach { it.up = true }
        go()
    }

    private fun go() {
        if (busy) return
        val moving = fingers.values.any { it.up || it.way.isNotEmpty() }
        if (!moving) return
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.O) return whole()
        val gesture = GestureDescription.Builder()
        val used = ArrayList<Pair<Int, Finger>>()
        // Beside fingers that are down already a new one has to come a moment later, or Android gives up all of them.
        val beside = if (fingers.values.any { it.stroke != null }) 1L else 0L
        for ((id, f) in fingers) {
            val path = Path().apply { moveTo(f.x, f.y) }
            for ((x, y) in f.way) if (x != f.x || y != f.y) {
                path.lineTo(x, y)
                f.x = x
                f.y = y
            }
            f.way.clear()
            val before = f.stroke
            // A tap has to last long enough for apps to see it.
            val ms = if (before == null && f.up) TAP_MS else STEP_MS
            val stroke = before?.continueStroke(path, 0, ms, !f.up) ?: StrokeDescription(path, beside, ms, !f.up)
            f.stroke = stroke
            gesture.addStroke(stroke)
            used += id to f
        }
        busy = service.dispatchGesture(gesture.build(), object : AccessibilityService.GestureResultCallback() {
            override fun onCompleted(done: GestureDescription) = next(used, false)
            /** The user has touched the screen. */
            override fun onCancelled(gone: GestureDescription) = next(used, true)
        }, null)
        if (!busy) fingers.clear()
    }

    private fun next(used: List<Pair<Int, Finger>>, cancelled: Boolean) {
        busy = false
        if (cancelled) fingers.clear()
        // Those that were lifted in the stroke that is over. One lifted since then still needs its last.
        else if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) used.forEach { (_, f) -> if (f.stroke?.willContinue() == false) fingers.values.remove(f) }
        go()
    }

    /** Android 7 cannot go on with a stroke: each finger is drawn in one go once it is up. */
    private fun whole() {
        val (id, f) = fingers.entries.firstOrNull { it.value.up } ?: return
        val path = Path().apply { moveTo(f.x, f.y) }
        for ((x, y) in f.way) path.lineTo(x, y)
        fingers.remove(id)
        val ms = (SystemClock.uptimeMillis() - f.since).coerceIn(TAP_MS, GestureDescription.getMaxGestureDuration())
        busy = service.dispatchGesture(GestureDescription.Builder().addStroke(StrokeDescription(path, 0, ms)).build(), object : AccessibilityService.GestureResultCallback() {
            override fun onCompleted(done: GestureDescription) = next(emptyList(), false)
            override fun onCancelled(gone: GestureDescription) = next(emptyList(), true)
        }, null)
        if (!busy) fingers.clear()
    }

    private companion object {
        const val STEP_MS = 16L
        const val TAP_MS = 50L
    }
}
