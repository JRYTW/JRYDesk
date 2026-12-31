package app.jrydesk.core

import kotlin.math.PI
import kotlin.math.cos
import kotlin.math.floor
import kotlin.math.hypot
import kotlin.math.max
import kotlin.math.min
import kotlin.math.sin

data class PaperPoint(val x: Double, val y: Double)

sealed interface PaperStep {
    data class Move(val to: PaperPoint) : PaperStep
    data class Line(val to: PaperPoint) : PaperStep
    data class Curve(val a: PaperPoint, val b: PaperPoint, val to: PaperPoint) : PaperStep
    data object Close : PaperStep
}

private fun tenth(v: Double) = floor(v * 10 + 0.5) / 10
private fun p(x: Double, y: Double) = PaperPoint(tenth(x), tenth(y))

/** Port of packages/paper/src/shapes.ts: the same numbers, rounded to a tenth in the same way, as steps instead of text. */
data class PaperPath(val steps: List<PaperStep>) {
    private class Pen {
        val steps = ArrayList<PaperStep>()
        fun move(x: Double, y: Double) = apply { steps += PaperStep.Move(p(x, y)) }
        fun line(x: Double, y: Double) = apply { steps += PaperStep.Line(p(x, y)) }
        fun curve(x1: Double, y1: Double, x2: Double, y2: Double, x: Double, y: Double) =
            apply { steps += PaperStep.Curve(p(x1, y1), p(x2, y2), p(x, y)) }
        fun catmull(p0: PaperPoint, p1: PaperPoint, p2: PaperPoint, p3: PaperPoint) = curve(
            p1.x + (p2.x - p0.x) / 6, p1.y + (p2.y - p0.y) / 6, p2.x - (p3.x - p1.x) / 6, p2.y - (p3.y - p1.y) / 6, p2.x, p2.y,
        )
        fun closed() = PaperPath(steps.apply { add(PaperStep.Close) })
    }

    /** Every point of the path, control points included; the outline lies inside their box. */
    val points: List<PaperPoint>
        get() = steps.flatMap {
            when (it) {
                is PaperStep.Move -> listOf(it.to)
                is PaperStep.Line -> listOf(it.to)
                is PaperStep.Curve -> listOf(it.a, it.b, it.to)
                PaperStep.Close -> emptyList()
            }
        }

    /** The same single closed outline, walked the other way round. */
    val reversed: PaperPath
        get() {
            val ends = steps.mapNotNull {
                when (it) {
                    is PaperStep.Move -> it.to
                    is PaperStep.Line -> it.to
                    is PaperStep.Curve -> it.to
                    PaperStep.Close -> null
                }
            }
            if (ends.isEmpty()) return PaperPath(emptyList())
            val out = ArrayList<PaperStep>()
            out += PaperStep.Move(ends.last())
            var i = ends.lastIndex
            for (s in steps.asReversed()) {
                if (i == 0) break
                when (s) {
                    is PaperStep.Line -> out += PaperStep.Line(ends[i - 1])
                    is PaperStep.Curve -> out += PaperStep.Curve(s.b, s.a, ends[i - 1])
                    is PaperStep.Move, PaperStep.Close -> continue
                }
                i--
            }
            out += PaperStep.Close
            return PaperPath(out)
        }

    companion object {
        /** A smooth closed curve through the points (Catmull-Rom turned into Béziers). */
        fun closed(points: List<PaperPoint>): PaperPath {
            if (points.isEmpty()) return PaperPath(emptyList())
            fun at(i: Int) = points[(i + points.size) % points.size]
            val d = Pen().move(at(0).x, at(0).y)
            for (i in points.indices) d.catmull(at(i - 1), at(i), at(i + 1), at(i + 2))
            return d.closed()
        }

        fun polygon(points: List<PaperPoint>): PaperPath {
            val d = Pen()
            points.forEachIndexed { i, q -> if (i == 0) d.move(q.x, q.y) else d.line(q.x, q.y) }
            return d.closed()
        }

        fun rect(x: Double, y: Double, w: Double, h: Double): PaperPath =
            polygon(listOf(PaperPoint(x, y), PaperPoint(x + w, y), PaperPoint(x + w, y + h), PaperPoint(x, y + h)))

        fun ellipse(cx: Double, cy: Double, rx: Double, ry: Double = rx): PaperPath {
            val k = 0.5523
            return Pen().move(cx - rx, cy)
                .curve(cx - rx, cy - ry * k, cx - rx * k, cy - ry, cx, cy - ry)
                .curve(cx + rx * k, cy - ry, cx + rx, cy - ry * k, cx + rx, cy)
                .curve(cx + rx, cy + ry * k, cx + rx * k, cy + ry, cx, cy + ry)
                .curve(cx - rx * k, cy + ry, cx - rx, cy + ry * k, cx - rx, cy)
                .closed()
        }

        /** Hand-cut opening: an ellipse whose edge wanders. */
        internal fun blob(cx: Double, cy: Double, rx: Double, ry: Double, wobble: Double, points: Int, rnd: PaperRandom): PaperPath {
            val start = rnd.next() * PI * 2
            return closed(List(points) { i ->
                val a = start + i.toDouble() / points * PI * 2
                val r = 1 + (rnd.next() * 2 - 1) * wobble
                PaperPoint(cx + cos(a) * rx * r, cy + sin(a) * ry * r)
            })
        }

        /** Land or water: a wavy upper edge, straight down to the bottom. */
        internal fun ridge(w: Double, h: Double, top: Double, swing: Double, bumps: Int, rnd: PaperRandom): PaperPath {
            val pts = List(bumps + 3) { i -> PaperPoint((i - 1).toDouble() / bumps * w, top + (rnd.next() * 2 - 1) * swing) }
            val d = Pen().move(pts[0].x, h + 40).line(pts[0].x, pts[0].y)
            for (i in 0 until pts.lastIndex) d.catmull(pts[max(0, i - 1)], pts[i], pts[i + 1], pts[min(pts.lastIndex, i + 2)])
            return d.line(pts.last().x, h + 40).closed()
        }

        /** A thick line with round ends: fingers, trunks, bars. */
        fun capsule(x1: Double, y1: Double, x2: Double, y2: Double, r1: Double, r2: Double = r1): PaperPath {
            val length = hypot(x2 - x1, y2 - y1)
            val len = if (length == 0.0) 1.0 else length
            val ux = (x2 - x1) / len
            val uy = (y2 - y1) / len
            val px = -uy
            val py = ux
            val a = r1 * 4 / 3
            val b = r2 * 4 / 3
            return Pen().move(x1 + px * r1, y1 + py * r1)
                .curve(x1 + px * r1 - ux * a, y1 + py * r1 - uy * a, x1 - px * r1 - ux * a, y1 - py * r1 - uy * a, x1 - px * r1, y1 - py * r1)
                .line(x2 - px * r2, y2 - py * r2)
                .curve(x2 - px * r2 + ux * b, y2 - py * r2 + uy * b, x2 + px * r2 + ux * b, y2 + py * r2 + uy * b, x2 + px * r2, y2 + py * r2)
                .closed()
        }

        /** Palm frond with cut notches: from the root (x, y), `angle` in radians, drooping by `bend`. */
        fun frond(x: Double, y: Double, length: Double, width: Double, angle: Double, bend: Double, notches: Int = 6): PaperPath {
            fun spine(t: Double) = (angle + bend * t).let { PaperPoint(x + cos(it) * length * t, y + sin(it) * length * t) }
            fun side(s: Double): List<PaperPoint> = (1..notches).flatMap { i ->
                val t = i.toDouble() / (notches + 1)
                val half = sin(PI * min(1.0, t * 0.92 + 0.08)) * width
                val a = angle + bend * t * 1.6
                val c = spine(t)
                val px = -sin(a) * s
                val py = cos(a) * s
                // Out to the tip of the leaflet, then back towards the rib.
                listOf(
                    PaperPoint(c.x + px * half + cos(a) * width * 0.35, c.y + py * half + sin(a) * width * 0.35),
                    PaperPoint(c.x + px * half * 0.42 + cos(a) * width * 0.3, c.y + py * half * 0.42 + sin(a) * width * 0.3),
                )
            }
            return polygon(listOf(PaperPoint(x, y)) + side(-1.0) + spine(1.0) + side(1.0).reversed())
        }

        /** One leaf of the fan menu: root at (0, 0), pointing up. */
        fun leaf(length: Double, width: Double): PaperPath {
            val w = width / 2
            val l = length
            return Pen().move(0.0, 0.0)
                .curve(-w * 0.5, -l * 0.16, -w, -l * 0.36, -w, -l * 0.62)
                .curve(-w, -l * 0.86, -w * 0.5, -l, 0.0, -l)
                .curve(w * 0.5, -l, w, -l * 0.86, w, -l * 0.62)
                .curve(w, -l * 0.36, w * 0.5, -l * 0.16, 0.0, 0.0)
                .closed()
        }
    }
}

/** mulberry32, as in shapes.ts. */
internal class PaperRandom(seed: UInt) {
    private var a = seed

    fun next(): Double {
        a += 0x6D2B79F5u
        var t = a
        t = (t xor (t shr 15)) * (t or 1u)
        t = t xor (t + (t xor (t shr 7)) * (t or 61u))
        return (t xor (t shr 14)).toDouble() / 4_294_967_296.0
    }
}

object PaperSeed {
    /** FNV-1a over the UTF-16 units of an id. */
    fun of(text: String): UInt = text.fold(0x811C9DC5u) { h, c -> (h xor c.code.toUInt()) * 0x01000193u }
}
