package app.jrydesk.core

import kotlin.math.IEEErem
import kotlin.math.PI
import kotlin.math.abs
import kotlin.math.asin
import kotlin.math.atan2
import kotlin.math.cos
import kotlin.math.hypot
import kotlin.math.max
import kotlin.math.min
import kotlin.math.sin

/** Where the leaves of the fan menu go: a half circle that opens away from the side of the screen the palm is at. */
data class FanLayout(
    /** Where the palm stands while the fan is open. Near the top or bottom it moves in, so that every leaf has room. */
    val origin: PaperPoint,
    val leaves: List<Leaf>,
    val length: Double,
    val width: Double,
) {
    data class Leaf(
        /** Clockwise turn of a leaf that points up, in radians. */
        val angle: Double,
        /** Middle of the icon and its text, which stay upright. */
        val label: PaperPoint,
    )

    /** The leaf in the direction of a finger. */
    fun leafAt(x: Double, y: Double): Int? {
        val dx = x - origin.x
        val dy = y - origin.y
        if (hypot(dx, dy) !in length * NEAR..length * FAR) return null
        val angle = atan2(dx, -dy)
        val off = leaves.map { abs((it.angle - angle).IEEErem(2 * PI)) }
        val index = off.indices.minByOrNull { off[it] } ?: return null
        val half = if (leaves.size > 1) SPREAD / (leaves.size - 1) else SPREAD
        return index.takeIf { off[it] <= half + MARGIN }
    }

    data class Area(val x: Double, val y: Double, val width: Double, val height: Double)

    /** Middles of `count` small sheets on an arc beyond the tip of a leaf: what can be chosen there. The first is always on top. */
    fun twigs(count: Int, on: Int, right: Boolean): List<PaperPoint> {
        val leaf = leaves.getOrNull(on) ?: return emptyList()
        val n = min(count, MOST_TWIGS)
        val radius = length + 34
        val step = 2 * asin(min(1.0, (TWIG_SIDE / 2 + 3) / radius))
        return List(n) { i ->
            val turn = (i - (n - 1) / 2.0) * step
            val angle = leaf.angle + if (right) -turn else turn
            PaperPoint(origin.x + sin(angle) * radius, origin.y - cos(angle) * radius)
        }
    }

    companion object {
        const val TWIG_SIDE = 46.0
        const val MOST_TWIGS = 6
        /** The one under a finger, or next to it. */
        internal fun twigAt(all: List<PaperPoint>, x: Double, y: Double): Int? =
            all.indices.minByOrNull { hypot(x - all[it].x, y - all[it].y) }?.takeIf { hypot(x - all[it].x, y - all[it].y) < TWIG_SIDE * 0.8 }

        const val LEAF_LENGTH = 158.0
        const val LEAF_WIDTH = 76.0
        const val LABEL_AT = 0.7
        /** From the middle leaf to the outermost one. */
        private const val SPREAD = 80.0 * PI / 180
        /** From where to where along a leaf, in parts of its length, a finger is on it. Past its tip it is off the fan again. */
        private const val NEAR = 0.28
        private const val FAR = 1.35
        /** Beyond the edge of the outermost leaves. */
        private const val MARGIN = 12.0 * PI / 180

        /** `area` is what the leaves may cover; `x` and `y` are the middle of the palm; `right` is the side it is at. */
        fun of(count: Int, x: Double, y: Double, right: Boolean, area: Area): FanLayout {
            val reach = LEAF_LENGTH + 6
            val scale = max(0.5, min(1.0, min(area.height / 2 / reach, area.width / (reach + 40))))
            val length = LEAF_LENGTH * scale
            val room = reach * scale
            val top = area.y + room
            val bottom = area.y + area.height - room
            val centre = PaperPoint(x, if (top > bottom) area.y + area.height / 2 else clamp(y, top, bottom))
            val at = length * LABEL_AT
            val leaves = List(count) { i ->
                // From the top to the bottom on either side.
                val fromMiddle = if (count > 1) (i.toDouble() / (count - 1) * 2 - 1) * SPREAD else 0.0
                val angle = if (right) -PI / 2 - fromMiddle else PI / 2 + fromMiddle
                Leaf(angle, PaperPoint(centre.x + sin(angle) * at, centre.y - cos(angle) * at))
            }
            return FanLayout(centre, leaves, length, LEAF_WIDTH * scale)
        }
    }
}

/** The finger that opened the fan goes on to a leaf, and picks it by letting go. Times in ms. */
class FanDrag(private val layout: FanLayout, private val x: Double, private val y: Double, private val since: Long, private val branches: Map<Int, List<PaperPoint>> = emptyMap()) {
    /** The leaf that would be picked now. */
    var hot: Int? = null
        private set
    /** The twig of `hot` that would be picked. */
    var tip: Int? = null
        private set
    /** The leaf whose twigs are out. */
    var grown: Int? = null
        private set
    private var nowX = x
    private var nowY = y
    private var moved = false
    /** Where it was a moment ago, and since then. */
    private val trail = ArrayDeque(listOf(Triple(x, y, since)))

    /** Also to be called once FLICK_MS are over, for a finger that already rests. */
    fun tick(t: Long) {
        while (trail.size > 1 && trail[1].third <= t - TRAIL_MS) trail.removeFirst()
        tip = null
        hot = null
        if (!moved || t - since < FLICK_MS) return
        grown?.let { leaf ->
            tip = FanLayout.twigAt(branches[leaf].orEmpty(), nowX, nowY)
            if (tip != null) {
                hot = leaf
                return
            }
        }
        hot = layout.leafAt(nowX, nowY)
        hot?.let { leaf -> grown = leaf.takeIf { it in branches } }
    }

    fun move(x: Double, y: Double, t: Long) {
        nowX = x
        nowY = y
        if (hypot(x - this.x, y - this.y) >= LEAST_MOVE) moved = true
        trail.addLast(Triple(x, y, t))
        tick(t)
    }

    /** The leaf that letting go picks. A finger that is still rushing along only opened the fan. */
    fun pick(t: Long): Int? {
        tick(t)
        val (fromX, fromY, at) = trail.first()
        return hot.takeIf { hypot(nowX - fromX, nowY - fromY) <= RUSH * max(t - at, 1) }
    }

    companion object {
        /** Sooner than this it was only a flick to open the fan, which stays open. */
        const val FLICK_MS = 220L
        private const val TRAIL_MS = 80L
        /** dp per ms. */
        private const val RUSH = 0.4
        /** The palm may have moved in under the finger, so that alone chooses nothing. */
        private const val LEAST_MOVE = 24.0
    }
}
