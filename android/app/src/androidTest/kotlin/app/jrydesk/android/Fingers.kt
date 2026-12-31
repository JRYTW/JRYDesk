package app.jrydesk.android

import android.os.SystemClock
import android.view.InputDevice
import android.view.MotionEvent
import androidx.test.platform.app.InstrumentationRegistry

/** Real touches of up to ten fingers, injected into the system. Positions are pixels of the screen. */
object Fingers {
    class Path(val from: Pair<Float, Float>, val to: Pair<Float, Float> = from, val via: Pair<Float, Float>? = null) {
        fun at(t: Float): Pair<Float, Float> {
            fun between(a: Pair<Float, Float>, b: Pair<Float, Float>, t: Float) = (a.first + (b.first - a.first) * t) to (a.second + (b.second - a.second) * t)
            return if (via == null) between(from, to, t) else if (t < 0.5f) between(from, via, t * 2) else between(via, to, t * 2 - 1)
        }
    }

    private val ui get() = InstrumentationRegistry.getInstrumentation().uiAutomation

    /** When the last touch ended. */
    private var ended = 0L

    private fun send(action: Int, start: Long, at: List<Pair<Float, Float>>, time: Long = SystemClock.uptimeMillis()) {
        val properties = Array(at.size) { MotionEvent.PointerProperties().apply { id = it; toolType = MotionEvent.TOOL_TYPE_FINGER } }
        val places = Array(at.size) { MotionEvent.PointerCoords().apply { x = at[it].first; y = at[it].second; pressure = 1f; size = 1f } }
        val e = MotionEvent.obtain(start, time, action, at.size, properties, places, 0, 0, 1f, 1f, 0, 0, InputDevice.SOURCE_TOUCHSCREEN, 0)
        check(ui.injectInputEvent(e, true))
        e.recycle()
    }

    /**
     * All fingers go down, stay for `rest`, move along their paths in `ms`, stay for `pause`, and go up. With `gap` they come
     * that soon after the last touch. The touches say themselves when they were, as a slow emulator takes its time to hand them on.
     */
    fun play(vararg paths: Path, ms: Long = 200, rest: Long = 0, pause: Long = 0, gap: Long? = null) {
        if (gap != null) Thread.sleep(maxOf(0, ended + gap - SystemClock.uptimeMillis()))
        val start = if (gap != null) ended + gap else SystemClock.uptimeMillis()
        val from = paths.map { it.from }
        for (i in paths.indices) send(if (i == 0) MotionEvent.ACTION_DOWN else MotionEvent.ACTION_POINTER_DOWN or (i shl MotionEvent.ACTION_POINTER_INDEX_SHIFT), start, from.take(i + 1), start)
        Thread.sleep(rest)
        val moves = paths.any { it.from != it.to }
        val began = SystemClock.uptimeMillis()
        var at = from
        var last = began
        while (moves) {
            last = SystemClock.uptimeMillis()
            val t = ((last - began).toFloat() / ms).coerceAtMost(1f)
            at = paths.map { it.at(t) }
            send(MotionEvent.ACTION_MOVE, start, at, last)
            if (t == 1f) break
            Thread.sleep(8)
        }
        Thread.sleep(pause)
        ended = minOf(SystemClock.uptimeMillis(), if (moves) last + pause + 8 else start + rest + pause + 40)
        for (i in paths.indices.reversed()) send(if (i == 0) MotionEvent.ACTION_UP else MotionEvent.ACTION_POINTER_UP or (i shl MotionEvent.ACTION_POINTER_INDEX_SHIFT), start, at.take(i + 1), ended)
    }

    fun tap(x: Float, y: Float, fingers: Int = 1, gap: Long? = null) = play(*Array(fingers) { Path(x + it * 150 to y) }, gap = gap)
}
