package app.jrydesk.core

import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class PracticeTest {
    private val desk = PracticeDesk()
    private val view = ViewTransform().apply {
        setStage(353.0, 420.0, Insets(), 0.0)
        setVideo(PracticeDesk.WIDTH, PracticeDesk.HEIGHT)
    }
    private val g = GestureRecognizer()
    private val pointer = PointerController(desk.input, view, { PixelSize(PracticeDesk.WIDTH, PracticeDesk.HEIGHT) }, { emptyList() })
    private val done = ArrayList<PracticeDesk.Step>().also { list -> desk.onDone = { list += it } }

    private fun run(a: List<GestureAction>, t: Double) {
        a.forEach { pointer.handle(it, t) }
        desk.input.flush()
    }

    private fun swipe(ids: List<Int>, dx: Double, dy: Double, from: Double) {
        for (i in ids) run(g.down(i, 80.0 + i * 50, 200.0, from), from)
        for (k in 1..20) {
            val t = from + k * 16
            run(g.move(ids.map { GesturePoint(it, 80.0 + it * 50 + dx * k / 20, 200 + dy * k / 20) }, t), t)
        }
        for (i in ids) run(g.up(i, from + 340), from + 340)
        pointer.stopFling()
    }

    private fun tap(x: Double, y: Double, t: Double) {
        run(g.down(1, x, y, t), t)
        run(g.up(1, t + 50), t + 50)
    }

    @Test fun theWholeLessonWithRealFingers() {
        desk.begin(PracticeDesk.Step.MOVE)
        for (k in 0 until 4) if (done.isEmpty()) swipe(listOf(1), -90.0, -58.0, k * 1000.0)
        eq(listOf(PracticeDesk.Step.MOVE), done)
        desk.begin(PracticeDesk.Step.TAP)
        tap(130.0, 200.0, 10_000.0)
        assertTrue(done.last() == PracticeDesk.Step.TAP && desk.state.windowOpen)
        desk.begin(PracticeDesk.Step.DRAG)
        tap(130.0, 200.0, 20_000.0)
        swipe(listOf(1), 60.0, 60.0, 20_150.0)
        assertTrue(done.last() == PracticeDesk.Step.DRAG && desk.state.window != PracticeDesk.WINDOW_HOME && !desk.state.pressed)
        desk.begin(PracticeDesk.Step.RIGHT_CLICK)
        run(g.down(1, 100.0, 100.0, 30_000.0), 30_000.0)
        run(g.tick(30_500.0), 30_500.0)
        run(g.up(1, 30_600.0), 30_600.0)
        assertTrue(done.last() == PracticeDesk.Step.RIGHT_CLICK && desk.state.menu != null)
        desk.begin(PracticeDesk.Step.ZOOM)
        assertTrue(desk.state.menu == null)
        view.zoomAt(100.0, 200.0, 1.6)
        desk.zoomedTo(view.zoom)
        desk.begin(PracticeDesk.Step.SCROLL)
        swipe(listOf(1, 2, 3), 0.0, -110.0, 50_000.0)
        eq(PracticeDesk.Step.SCROLL, done.last())
        desk.begin(PracticeDesk.Step.MENU)
        desk.menuOpened()
        eq(PracticeDesk.Step.entries.toList(), done)
        eq(7, desk.state.stamped.size)
    }

    @Test fun aClickBesideTheFolderSaysSo() {
        desk.begin(PracticeDesk.Step.TAP)
        pointer.mode = PointerMode.TOUCH
        tap(340.0, 300.0, 0.0)
        assertTrue(desk.state.missed && done.isEmpty())
        tap(
            view.left + PracticeDesk.FOLDER.x / PracticeDesk.WIDTH * view.contentWidth,
            view.top + PracticeDesk.FOLDER.y / PracticeDesk.HEIGHT * view.contentHeight, 2000.0,
        )
        assertFalse(desk.state.missed)
        eq(listOf(PracticeDesk.Step.TAP), done)
    }

    @Test fun theDemonstrationEarnsNoStamp() {
        desk.begin(PracticeDesk.Step.SCROLL)
        desk.rehearsing = true
        swipe(listOf(1, 2, 3), 0.0, -110.0, 0.0)
        assertTrue(desk.state.scrolled > 0 && done.isEmpty() && desk.state.stamped.isEmpty())
        desk.rehearsing = false
        desk.begin(PracticeDesk.Step.SCROLL)
        eq(0.0, desk.state.scrolled)
        swipe(listOf(1, 2, 3), 0.0, -110.0, 5000.0)
        eq(listOf(PracticeDesk.Step.SCROLL), done)
    }

    @Test fun twoFingersDoNotPassTheScrollingStep() {
        desk.begin(PracticeDesk.Step.SCROLL)
        swipe(listOf(1, 2), 0.0, -150.0, 0.0)
        assertTrue(done.isEmpty() && desk.state.scrolled == 0.0)
    }
}
