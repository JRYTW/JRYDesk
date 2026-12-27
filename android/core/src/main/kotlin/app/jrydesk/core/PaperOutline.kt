package app.jrydesk.core

import kotlin.math.PI
import kotlin.math.cos
import kotlin.math.floor
import kotlin.math.max
import kotlin.math.min
import kotlin.math.sin

/**
 * The edge of a sheet or button: a rounded rectangle cut by hand. The same size and seed always give the same edge,
 * so nothing wobbles while the screen is redrawn.
 */
object PaperOutline {
    /** `wander` is how far the edge strays from the straight line at most, to either side. */
    fun path(width: Double, height: Double, radius: Double, wander: Double, seed: UInt): PaperPath {
        if (!(width > 1 && height > 1 && width.isFinite() && height.isFinite())) return PaperPath.rect(0.0, 0.0, max(0.0, width), max(0.0, height))
        val r = max(2.0, min(radius, min(width / 2, height / 2)))
        val sideX = width - 2 * r
        val sideY = height - 2 * r
        val arc = r * PI / 2
        val total = 2 * (sideX + sideY) + 4 * arc
        // Shorter steps would look torn, longer ones would look drawn with a ruler.
        val step = min(17.0, max(7.0, total / 24))

        val rnd = PaperRandom(seed)
        val slow = Wave(total, 46.0, rnd)
        val fast = Wave(total, 15.0, rnd)
        val out = ArrayList<PaperPoint>()
        var walked = 0.0
        fun add(x: Double, y: Double, nx: Double, ny: Double, s: Double) {
            val off = (slow.at(s) * 0.68 + fast.at(s) * 0.32) * wander
            out += PaperPoint(x + nx * off, y + ny * off)
        }
        // Clockwise from the end of the upper left corner: a side, then the corner after it.
        val corners = listOf(Triple(width - r, r, -PI / 2), Triple(width - r, height - r, 0.0), Triple(r, height - r, PI / 2), Triple(r, r, PI))
        for ((i, corner) in corners.withIndex()) {
            val (cx, cy, from) = corner
            val length = if (i % 2 == 0) sideX else sideY
            val nx = cos(from)
            val ny = sin(from)
            val n = max(1, Math.round(length / step).toInt())
            if (length > 0.5) {
                for (k in 0 until n) {
                    val back = length * (1 - k.toDouble() / n)
                    // Along the side towards the corner; the normal points outwards.
                    add(cx + nx * r + ny * back, cy + ny * r - nx * back, nx, ny, walked + length - back)
                }
            }
            walked += length
            val m = max(2, Math.round(arc / step).toInt())
            for (k in 0 until m) {
                val t = k.toDouble() / m
                val a = from + t * PI / 2
                add(cx + cos(a) * r, cy + sin(a) * r, cos(a), sin(a), walked + arc * t)
            }
            walked += arc
        }
        return PaperPath.closed(out)
    }

    /** Smooth noise from -1 to 1 that closes at the end of the outline. */
    private class Wave(private val length: Double, period: Double, rnd: PaperRandom) {
        private val knots = List(max(3, Math.round(length / period).toInt())) { rnd.next() * 2 - 1 }

        fun at(s: Double): Double {
            val p = s / length * knots.size
            val i = floor(p).toInt()
            val t = p - i
            val k = t * t * (3 - 2 * t)
            return knots[i % knots.size] * (1 - k) + knots[(i + 1) % knots.size] * k
        }
    }
}
