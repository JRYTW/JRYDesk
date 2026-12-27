package app.jrydesk.core

import kotlin.math.abs
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

/** Every touch of packages/protocol/vectors/gestures.json, compared with what the TypeScript original made of it. */
class GestureVectorsTest {
    private val file = Fixtures.vectors("gestures.json")

    private fun json(a: GestureAction): Json.Obj = when (a) {
        is GestureAction.Tap -> obj("t" to "tap", "x" to a.x, "y" to a.y, "count" to a.count)
        is GestureAction.LongPress -> obj("t" to "longpress", "x" to a.x, "y" to a.y)
        is GestureAction.ThreeTap -> obj("t" to "three-tap", "x" to a.x, "y" to a.y)
        is GestureAction.Move -> obj("t" to "move", "x" to a.x, "y" to a.y, "dx" to a.dx, "dy" to a.dy, "dt" to a.dt)
        GestureAction.MoveEnd -> obj("t" to "move-end")
        is GestureAction.DragStart -> obj("t" to "drag-start", "x" to a.x, "y" to a.y, "dx" to a.dx, "dy" to a.dy)
        is GestureAction.DragMove -> obj("t" to "drag-move", "x" to a.x, "y" to a.y, "dx" to a.dx, "dy" to a.dy, "dt" to a.dt)
        is GestureAction.DragEnd -> obj("t" to "drag-end", "x" to a.x, "y" to a.y, "cancelled" to a.cancelled)
        is GestureAction.ScrollStart -> obj("t" to "scroll-start", "x" to a.x, "y" to a.y)
        is GestureAction.Scroll -> obj("t" to "scroll", "dx" to a.dx, "dy" to a.dy)
        is GestureAction.ScrollEnd -> obj("t" to "scroll-end", "vx" to a.vx, "vy" to a.vy)
        GestureAction.PinchStart -> obj("t" to "pinch-start")
        is GestureAction.Pinch -> obj("t" to "pinch", "x" to a.x, "y" to a.y, "scale" to a.scale, "dx" to a.dx, "dy" to a.dy)
        is GestureAction.PinchEnd -> obj("t" to "pinch-end", "cancelled" to a.cancelled)
    }

    private fun same(want: Json, got: Json): Boolean = when (want) {
        is Json.Num -> got is Json.Num && abs(want.value - got.value) < 2e-6
        is Json.Arr -> got is Json.Arr && want.items.size == got.items.size && want.items.indices.all { same(want.items[it], got.items[it]) }
        is Json.Obj -> got is Json.Obj && want.fields.keys == got.fields.keys && want.fields.all { (k, v) -> same(v, got.fields.getValue(k)) }
        else -> want == got
    }

    private fun check(want: Json, got: Json, where: String) =
        assertTrue("$where\nexpected ${want.stringify()}\n     got ${got.stringify()}", same(want, got))

    @Test fun usesTheSameLimits() {
        val c = file["config"] as Json.Obj
        fun n(key: String) = c[key].number
        eq(
            GestureConfig(n("slop"), n("doubleTapMs"), n("doubleTapSlop"), n("longPressMs"), n("multiTapMs"), n("scrollSlop"), n("pinchSlop"), n("settleMs"), n("joinMs")),
            GestureConfig(),
        )
    }

    @Test fun doesTheSameWithEveryTouch() {
        val stage = file["stage"] as Json.Obj
        val safe = stage["safe"] as Json.Obj
        val (videoWidth, videoHeight) = stage["video"].items.map { it.number }
        val (zoomX, zoomY, factor) = stage["zoom"].items.map { it.number }
        val traces = file["traces"].objects
        assertTrue(traces.size > 120)
        for (trace in traces) for (mode in PointerMode.entries) {
            val name = "${trace["name"].text}, ${mode.wire}"
            val want = trace[mode.wire] as Json.Obj
            val mods = trace["mods"].items.map { m -> Modifier.entries.first { it.code == m.text } }
            val sent = ArrayList<Json>()
            val sender = InputSender({ sent += it.json }, { false })
            val view = ViewTransform()
            view.setStage(
                stage["width"].number, stage["height"].number,
                Insets(safe["top"].number, safe["right"].number, safe["bottom"].number, safe["left"].number), 0.0,
            )
            view.setVideo(videoWidth, videoHeight)
            view.zoomAt(zoomX, zoomY, factor)
            val pointer = PointerController(sender, view, { PixelSize(videoWidth, videoHeight) }, { mods })
            pointer.mode = mode
            val g = GestureRecognizer()
            for (step in want["steps"].items.map { it.items }) {
                val t = step[1].number
                val actions = when (step[0].text) {
                    "down" -> g.down(step[2].number.toInt(), step[3].number, step[4].number, t)
                    "move" -> g.move(step[2].items.map { p -> p.items.let { GesturePoint(it[0].number.toInt(), it[1].number, it[2].number) } }, t)
                    "up" -> g.up(step[2].number.toInt(), t)
                    "cancel" -> g.cancel()
                    "timer" -> {
                        eq(t, g.nextDeadline(), name)
                        g.tick(t)
                    }
                    else -> {
                        pointer.frame(t)
                        sender.flush()
                        continue
                    }
                }
                check(step.last(), Json.Arr(actions.map(::json)), "$name at $t")
                actions.forEach { pointer.handle(it, t) }
            }
            check(want["sent"]!!, Json.Arr(sent), "$name, sent")
            check(want["view"]!!, obj("zoom" to view.zoom, "left" to view.left, "top" to view.top), "$name, view")
            assertFalse(name, pointer.flinging || sender.needsFlush || sender.holding)
        }
    }
}

class GestureTest {
    private val g = GestureRecognizer()

    private fun p(id: Int, x: Int, y: Int) = GesturePoint(id, x.toDouble(), y.toDouble())
    private fun down(id: Int, x: Int, y: Int, t: Int) = g.down(id, x.toDouble(), y.toDouble(), t.toDouble())
    private fun move(t: Int, vararg points: GesturePoint) = g.move(points.asList(), t.toDouble())
    private fun up(id: Int, t: Int) = g.up(id, t.toDouble())
    private fun kinds(a: List<GestureAction>) = a.map { it.javaClass.simpleName }
    private val nothing = emptyList<GestureAction>()

    @Test fun tapsImmediatelyOnTouchUp() {
        eq(nothing, down(1, 100, 50, 0))
        eq(nothing, move(30, p(1, 104, 52)))
        eq(listOf(GestureAction.Tap(100.0, 50.0, 1)), up(1, 80))
        assertNull(g.nextDeadline())
    }

    @Test fun longPressFiresOnceWhileDown() {
        down(1, 10, 20, 1000)
        eq(1500.0, g.nextDeadline())
        eq(nothing, g.tick(1499.0))
        eq(listOf(GestureAction.LongPress(10.0, 20.0)), g.tick(1500.0))
        eq(nothing, move(1600, p(1, 90, 90)))
        eq(nothing, up(1, 1700))
    }

    @Test fun aSecondTapPressesWhenItMovesAndIsOneClickLessElsewhere() {
        down(1, 100, 100, 0)
        up(1, 50)
        down(1, 102, 100, 150)
        eq(listOf(GestureAction.DragStart(102.0, 100.0, 20.0, 0.0), GestureAction.DragMove(122.0, 100.0, 20.0, 0.0, 30.0)), move(180, p(1, 122, 100)))
        eq(listOf(GestureAction.DragEnd(122.0, 100.0, true)), g.cancel())
        eq(nothing, up(1, 200))
        eq(nothing, g.cancel())
    }

    @Test fun aSwipeWithThreeFingersFlingsUnlessTheyRest() {
        for ((liftAt, vy) in listOf(104 to -1.0, 400 to 0.0)) {
            for (id in 1..3) down(id, id * 100, 100, 0)
            for (i in 1..5) move(20 + i * 16, p(1, 100, 100 - i * 16), p(2, 200, 100 - i * 16), p(3, 300, 100 - i * 16))
            eq(listOf(GestureAction.ScrollEnd(0.0, vy)), up(1, liftAt))
            up(2, liftAt)
            up(3, liftAt)
            assertFalse(g.active)
        }
    }

    @Test fun randomSequencesPairStartsWithEnds() {
        var seed = 7L
        fun rnd(n: Int): Int {
            seed = seed * 48271 % 2_147_483_647
            return (seed % n).toInt()
        }
        var t = 0
        val open = HashSet<String>()
        val down = HashSet<Int>()
        fun check(list: List<GestureAction>) {
            for (kind in kinds(list)) {
                if (kind.endsWith("Start")) assertTrue(kind, open.isEmpty() && open.add(kind.removeSuffix("Start")))
                else if (kind.endsWith("End") && kind != "MoveEnd") assertTrue(kind, open.remove(kind.removeSuffix("End")))
            }
        }
        for (i in 0 until 20_000) {
            t += rnd(if (i % 50 == 0) 800 else 60)
            val id = rnd(4)
            val op = rnd(20)
            val size = if (i % 7 == 0) 400 else 60
            when {
                op == 0 -> {
                    check(g.cancel())
                    down.clear()
                }
                op < 6 -> {
                    check(down(id, rnd(size), rnd(size), t))
                    down += id
                }
                op < 11 -> {
                    check(up(id, t))
                    down -= id
                }
                else -> check(move(t, p(id, rnd(size), rnd(size))))
            }
            if (down.isEmpty()) assertTrue(open.isEmpty() && !g.active)
        }
    }
}
