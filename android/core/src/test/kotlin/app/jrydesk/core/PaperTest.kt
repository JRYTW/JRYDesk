package app.jrydesk.core

import kotlin.math.abs
import kotlin.math.cos
import kotlin.math.hypot
import kotlin.math.max
import kotlin.math.min
import kotlin.math.sin
import org.junit.Assert.assertTrue
import org.junit.Test

/** Compares with paper.json, written by ios/JRYDeskCore/scripts/paper.mjs with the TypeScript original. */
class PaperTest {
    private val fixture = Fixtures.swift("paper.json")

    /** SVG path text of the original as steps; one string can hold several outlines. */
    private fun steps(d: String): List<PaperStep> = Regex("([MLCZ])([^MLCZ]*)").findAll(d).map { m ->
        val n = m.groupValues[2].trim().split(' ').filter { it.isNotEmpty() }.map { it.toDouble() }
        when (m.groupValues[1]) {
            "M" -> PaperStep.Move(PaperPoint(n[0], n[1]))
            "L" -> PaperStep.Line(PaperPoint(n[0], n[1]))
            "C" -> PaperStep.Curve(PaperPoint(n[0], n[1]), PaperPoint(n[2], n[3]), PaperPoint(n[4], n[5]))
            else -> PaperStep.Close
        }
    }.toList()

    /** Sines may differ in the last bit between the two languages, which can tip the rounding to a tenth. */
    private fun same(a: PaperPath, b: List<PaperStep>): Boolean =
        a.steps.map { it.javaClass } == b.map { it.javaClass } &&
            a.points.zip(PaperPath(b).points).all { (p, q) -> abs(p.x - q.x) < 0.11 && abs(p.y - q.y) < 0.11 }

    private fun compare(scene: PaperScene, want: List<Json.Obj>, name: String) {
        eq(want.size, scene.sheets.size, name)
        for ((i, pair) in scene.sheets.zip(want).withIndex()) {
            val (s, w) = pair
            val path = PaperPath(s.path.steps + s.opening?.reversed?.steps.orEmpty())
            assertTrue("$name, sheet $i", same(path, steps(w["d"].text)))
            assertTrue("$name, sheet $i", s.ink.wire == w["ink"].text && abs(s.depth - w["depth"].number) < 1e-9)
            eq(w["hole"], Json.Bool(s.opening != null), name)
            eq(w["sun"], Json.Bool(s.isSun), name)
        }
    }

    private fun samePalette(p: PaperPalette, v: Json?) {
        for (ink in PaperInk.entries) eq((v as Json.Obj)[ink.wire].text, "#%06x".format(p[ink]), ink.wire)
    }

    @Test fun countsTheSameRandomNumbers() {
        for (v in fixture["seeds"].objects) {
            val seed = PaperSeed.of(v["id"].text)
            eq(v["seed"].number, seed.toDouble())
            val r = PaperRandom(seed)
            for (n in v["random"].items) eq(n.number, r.next())
        }
    }

    @Test fun givesEveryComputerTheSamePicture() {
        val list = fixture["hosts"].objects
        eq(9, list.size)
        for (v in list) {
            val scene = PaperScene.of(v["id"].text, v["w"].number, v["h"].number)
            compare(scene, v["sheets"].objects, v["id"].text)
            samePalette(scene.palette, v["palette"])
        }
    }

    @Test fun drawsEveryMotif() {
        val list = fixture["scenes"].objects
        eq(18, list.size)
        for (v in list) {
            val motif = PaperScene.Motif.entries.first { it.wire == v["motif"].text }
            compare(PaperScene.make(v["w"].number, v["h"].number, v["seed"].number.toUInt(), motif, v["open"].number), v["sheets"].objects, motif.wire)
        }
    }

    @Test fun hasTheSameColours() {
        eq(fixture["palettes"].items.size, PaperPalette.DAY.size)
        for ((p, v) in PaperPalette.DAY.zip(fixture["palettes"].items)) samePalette(p, v)
        samePalette(PaperPalette.NIGHT, fixture["night"])
    }

    @Test fun cutsTheSameHandsAndLeaves() {
        for ((i, v) in fixture["hands"].items.withIndex()) {
            val parts = PaperHand.parts(i + 1)
            eq(v.objects.size, parts.size)
            for ((p, w) in parts.zip(v.objects)) assertTrue("hand ${i + 1}", same(p.path, steps(w["d"].text)) && p.tone.wire == w["tone"].text)
        }
        assertTrue(same(PaperPath.leaf(158.0, 80.0), steps(fixture["leaf"].text)))
        assertTrue(same(PaperPath.capsule(3.0, 4.0, 3.0, 4.0, 5.0), steps(fixture["capsule"].text)))
    }

    private fun ends(path: PaperPath) = path.steps.mapNotNull {
        when (it) {
            is PaperStep.Move -> it.to
            is PaperStep.Line -> it.to
            is PaperStep.Curve -> it.to
            PaperStep.Close -> null
        }
    }

    /** Twice the signed area of the polygon through the end points: its sign is the direction. */
    private fun turn(path: PaperPath): Double {
        val p = ends(path)
        return p.indices.sumOf { i -> p[(i + 1) % p.size].let { q -> p[i].x * q.y - q.x * p[i].y } }
    }

    @Test fun openingsRunAgainstTheirFrame() {
        for (s in PaperScene.of("482915037", 240.0, 150.0).sheets) s.opening?.let { assertTrue(turn(s.path) * turn(it) < 0) }
        val leaf = PaperPath.leaf(100.0, 40.0)
        eq(leaf, leaf.reversed.reversed)
    }

    @Test fun cutsAGentleEdge() {
        for ((w, h, r) in listOf(Triple(335.0, 180.0, 22.0), Triple(60.0, 60.0, 30.0), Triple(120.0, 44.0, 12.0), Triple(44.0, 300.0, 40.0), Triple(900.0, 50.0, 14.0))) {
            for (seed in 1u..20u) {
                val path = PaperOutline.path(w, h, r, 2.5, seed)
                eq(path, PaperOutline.path(w, h, r, 2.5, seed))
                val round = min(r, min(w / 2, h / 2))
                val off = ends(path).drop(1).map { p ->
                    // Distance to the straight rounded rectangle.
                    val qx = abs(p.x - w / 2) - w / 2 + round
                    val qy = abs(p.y - h / 2) - h / 2 + round
                    hypot(max(qx, 0.0), max(qy, 0.0)) + min(max(qx, qy), 0.0) - round
                }
                assertTrue(off.all { abs(it) <= 2.6 } && off.max() - off.min() > 0.8)
                // No tears: neighbours never differ by more than the paper wanders.
                for (i in off.indices) assertTrue(abs(off[i] - off[(i + 1) % off.size]) < 3.2)
                assertTrue(turn(path) > 0)
            }
        }
        eq(5, PaperOutline.path(0.0, 0.0, 5.0, 2.0, 1u).steps.size)
    }
}

class FanTest {
    /** Safe areas of real screens: small and large phones, a tablet, in both orientations, and a split window. */
    private val screens = listOf(
        FanLayout.Area(0.0, 24.0, 360.0, 592.0), FanLayout.Area(0.0, 0.0, 640.0, 360.0), FanLayout.Area(0.0, 48.0, 412.0, 819.0), FanLayout.Area(48.0, 0.0, 819.0, 388.0),
        FanLayout.Area(0.0, 24.0, 800.0, 1210.0), FanLayout.Area(0.0, 24.0, 1280.0, 730.0), FanLayout.Area(0.0, 24.0, 320.0, 1136.0),
    )

    @Test fun everyLeafStaysOnTheScreen() {
        for (s in screens) for (right in listOf(false, true)) for (tenth in 0..10) {
            val x = if (right) s.x + s.width - 36 else s.x + 36
            val fan = FanLayout.of(5, x, s.y + 36 + tenth / 10.0 * (s.height - 72), right, s)
            eq(FanLayout.LEAF_LENGTH, fan.length)
            for (l in fan.leaves) {
                for (p in PaperPath.leaf(fan.length, fan.width).points) {
                    val px = fan.origin.x + p.x * cos(l.angle) - p.y * sin(l.angle)
                    val py = fan.origin.y + p.x * sin(l.angle) + p.y * cos(l.angle)
                    assertTrue("$s $right $tenth", px >= s.x - 0.5 && px <= s.x + s.width + 0.5 && py >= s.y - 0.5 && py <= s.y + s.height + 0.5)
                }
                // Room for a target of 48 points around the text.
                assertTrue(l.label.x >= s.x + 32 && l.label.x <= s.x + s.width - 32)
            }
            for ((a, b) in fan.leaves.zipWithNext()) {
                assertTrue(a.label.y < b.label.y && hypot(a.label.x - b.label.x, a.label.y - b.label.y) > 68)
            }
        }
    }

    @Test fun shrinksWhereThereIsNoRoom() {
        val fan = FanLayout.of(5, 600.0, 100.0, true, FanLayout.Area(0.0, 0.0, 640.0, 240.0))
        assertTrue(fan.length < 125 && fan.origin.y == 120.0)
    }

    @Test fun aFingerPicksTheLeafItIsOn() {
        for (right in listOf(false, true)) {
            val fan = FanLayout.of(5, if (right) 324.0 else 36.0, 330.0, right, screens[0])
            fun at(i: Int, far: Double, turn: Double = 0.0): Int? {
                val a = fan.leaves[i].angle + Math.toRadians(turn)
                return fan.leafAt(fan.origin.x + sin(a) * fan.length * far, fan.origin.y - cos(a) * fan.length * far)
            }
            for (i in 0..4) {
                for (hit in listOf(at(i, 0.4), at(i, 0.7), at(i, 1.2), at(i, 0.7, 18.0), at(i, 0.7, -18.0))) eq(i, hit)
                eq(null, at(i, 0.2))
                eq(null, at(i, 1.5))
            }
            // Behind the palm.
            eq(null, fan.leafAt(fan.origin.x + if (right) 60 else -60, fan.origin.y))
        }
    }

    @Test fun dragging() {
        val fan = FanLayout.of(5, 36.0, 330.0, false, screens[0])
        val drag = FanDrag(fan, 20.0, 330.0, 0)
        // A flick only opens the fan.
        drag.move(146.0, 330.0, 100)
        eq(null, drag.hot)
        // The finger rests there, or goes on.
        drag.tick(220)
        eq(2, drag.hot)
        drag.move(fan.leaves[0].label.x, fan.leaves[0].label.y, 300)
        eq(0, drag.hot)
        drag.move(40.0, 330.0, 400)
        eq(null, drag.hot)
    }

    @Test fun aFingerThatRushesOnOnlyOpensTheFan() {
        val fan = FanLayout.of(5, 36.0, 330.0, false, screens[0])
        fun sweep(ms: Long, rest: Long): Int? {
            val drag = FanDrag(fan, 20.0, 330.0, 0)
            for (t in 0..ms step 10) drag.move(20 + 130.0 * t / ms, 330.0, t)
            return drag.pick(ms + rest)
        }
        eq(listOf(null, null, 2, 2), listOf(sweep(180, 5), sweep(240, 10), sweep(240, 90), sweep(500, 5)))
    }

    @Test fun aPalmThatMovesInUnderAStillFingerPicksNothing() {
        val fan = FanLayout.of(5, 36.0, 30.0, false, screens[0])
        assertTrue(fan.leafAt(34.0, 30.0) != null)
        val drag = FanDrag(fan, 34.0, 30.0, 0)
        drag.tick(500)
        drag.move(40.0, 36.0, 600)
        eq(null, drag.hot)
        drag.move(100.0, 100.0, 700)
        assertTrue(drag.hot != null)
    }
}
