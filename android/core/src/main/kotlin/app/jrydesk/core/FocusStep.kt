package app.jrydesk.core

import kotlin.math.abs

/** Which of several things on a screen an arrow key leads to, where the system does not say. */
object FocusStep {
    data class Box(val left: Int, val top: Int, val right: Int, val bottom: Int) {
        val x get() = (left + right) / 2.0
        val y get() = (top + bottom) / 2.0
    }

    /** The place in `boxes`, or null when nothing lies there. */
    fun pick(from: Box, boxes: List<Box>, key: NavKey): Int? {
        fun ahead(b: Box) = when (key) {
            NavKey.UP -> from.y - b.y
            NavKey.DOWN -> b.y - from.y
            NavKey.LEFT -> from.x - b.x
            NavKey.RIGHT -> b.x - from.x
            else -> 0.0
        }
        val upright = key == NavKey.UP || key == NavKey.DOWN
        /** How far beside the way; nothing while both share a part of it. */
        fun aside(b: Box) = if (upright) gap(from.left, from.right, b.left, b.right) else gap(from.top, from.bottom, b.top, b.bottom)
        fun inside(b: Box) = b == from || b.left <= from.left && b.top <= from.top && b.right >= from.right && b.bottom >= from.bottom
        return boxes.indices.filter { ahead(boxes[it]) > 0 && !inside(boxes[it]) }.minByOrNull {
            val b = boxes[it]
            ahead(b) + 3.0 * aside(b) + 0.2 * if (upright) abs(b.x - from.x) else abs(b.y - from.y)
        }
    }

    private fun gap(a1: Int, a2: Int, b1: Int, b2: Int) = maxOf(0, b1 - a2, a1 - b2)
}
