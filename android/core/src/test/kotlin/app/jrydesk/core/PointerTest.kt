package app.jrydesk.core

import kotlin.math.abs
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

private class Rig(mode: PointerMode = PointerMode.TOUCH, mods: List<Modifier> = emptyList()) {
    private var sent = ArrayList<InputMessage>()
    var congested = false
    private var now = 0.0
    val sender = InputSender({ m ->
        eq(m, InputMessage.parse(m.encode()))
        sent += m
    }, { congested })
    val view = ViewTransform().apply {
        setStage(960.0, 540.0, Insets(), 0.0)
        setVideo(1920.0, 1080.0)
    }
    val g = GestureRecognizer()
    val p = PointerController(sender, view, { PixelSize(1920.0, 1080.0) }, { mods }).also { it.mode = mode }

    fun frame() {
        now += 16
        p.frame(now)
        sender.flush()
    }
    fun run(list: List<GestureAction>, t: Double) = list.forEach { p.handle(it, t) }
    fun take(): List<InputMessage> = sent.also { sent = ArrayList() }

    /** A tap, then the finger comes down again and moves right. */
    fun tapAndDrag(to: Double) {
        run(g.down(1, 480.0, 270.0, 0.0), 0.0)
        run(g.up(1, 50.0), 50.0)
        run(g.down(1, 480.0, 270.0, 150.0), 150.0)
        run(g.move(listOf(GesturePoint(1, to, 270.0)), 170.0), 170.0)
    }
}

private fun click(b: MouseButton, at: NormPoint? = null) = listOf(InputMessage.Button(b, true, at), InputMessage.Button(b, false, at))

class PointerTest {
    @Test fun clicksWhereTouched() {
        val r = Rig()
        r.p.handle(GestureAction.Tap(480.0, 135.0, 1), 0.0)
        eq(click(MouseButton.LEFT, NormPoint(0.5, 0.25)), r.take())
        r.view.setStage(960.0, 800.0, Insets(), 0.0)
        r.p.handle(GestureAction.Tap(480.0, 10.0, 1), 0.0)
        eq(emptyList(), r.take())
    }

    @Test fun clicksAtTheCursorWithModifiersAround() {
        val r = Rig(PointerMode.TRACKPAD, listOf(Modifier.CONTROL))
        r.p.handle(GestureAction.LongPress(1.0, 1.0), 0.0)
        eq(listOf(InputMessage.Key("ControlLeft", true)) + click(MouseButton.RIGHT) + InputMessage.Key("ControlLeft", false), r.take())
    }

    @Test fun mergesMovementPerFrameAndLosesNothingToRounding() {
        val r = Rig()
        repeat(10) { r.sender.moveBy(0.45, -0.45) }
        r.frame()
        eq(listOf<InputMessage>(InputMessage.Rel(4.0, -4.0)), r.take())
        assertFalse(r.sender.needsFlush)
        r.sender.moveBy(0.5, -0.5)
        r.frame()
        eq(listOf<InputMessage>(InputMessage.Rel(1.0, -1.0)), r.take())
        r.sender.move(0.1, 0.1)
        r.sender.move(0.2, 0.2)
        assertTrue(r.sender.needsFlush)
        r.frame()
        eq(listOf<InputMessage>(InputMessage.Move(0.2, 0.2)), r.take())
    }

    @Test fun ignoresNonsenseNumbers() {
        val r = Rig()
        r.sender.move(Double.NaN, 0.0)
        r.sender.moveBy(Double.POSITIVE_INFINITY, 0.0)
        r.sender.wheel(0.0, Double.NaN)
        r.sender.moveBy(1e9, 0.0)
        r.sender.move(-3.0, 7.0)
        r.frame()
        eq(listOf(InputMessage.Move(0.0, 1.0), InputMessage.Rel(10_000.0, 0.0)), r.take())
    }

    @Test fun holdsMovementBackOnASlowLinkButNotBeforeAClick() {
        val r = Rig(PointerMode.TRACKPAD)
        r.congested = true
        repeat(2) {
            r.sender.moveBy(50.0, 0.0)
            r.frame()
        }
        eq(emptyList(), r.take())
        assertTrue(r.sender.needsFlush)
        r.sender.click(MouseButton.LEFT)
        eq(listOf(InputMessage.Rel(100.0, 0.0)) + click(MouseButton.LEFT), r.take())
    }

    @Test fun asksForAFrame() {
        val r = Rig()
        var asked = 0
        r.sender.onNeedsFlush = { asked++ }
        r.sender.moveBy(0.2, 0.0)
        eq(0, asked)
        r.sender.moveBy(3.0, 0.0)
        eq(1, asked)
        r.sender.enabled = false
        r.sender.moveBy(3.0, 0.0)
        r.frame()
        assertTrue(asked == 1 && r.take().isEmpty() && !r.sender.needsFlush)
    }

    @Test fun acceleratesWithSpeed() {
        assertTrue(PointerController.gain(0.05, 1.0) < 1)
        assertTrue(PointerController.gain(2.0, 1.0) > 3 * PointerController.gain(0.1, 1.0))
        assertTrue(PointerController.gain(100.0, 1.0) <= 5)
    }

    @Test fun threeFingerTapIsTheMiddleButton() {
        val touch = Rig()
        touch.p.handle(GestureAction.ThreeTap(480.0, 135.0), 0.0)
        eq(click(MouseButton.MIDDLE, NormPoint(0.5, 0.25)), touch.take())
        val mouse = Rig(PointerMode.TRACKPAD)
        mouse.p.handle(GestureAction.ThreeTap(1.0, 1.0), 0.0)
        eq(click(MouseButton.MIDDLE), mouse.take())
    }

    @Test fun zoomingAndPanningStayOnThePhone() {
        for (mode in PointerMode.entries) {
            val r = Rig(mode)
            r.p.handle(GestureAction.PinchStart, 0.0)
            r.p.handle(GestureAction.Pinch(480.0, 270.0, 3.0, 0.0, 0.0), 0.0)
            r.p.handle(GestureAction.Pinch(480.0, 270.0, 1.0, 25.0, 0.0), 0.0)
            r.p.handle(GestureAction.PinchEnd(false), 0.0)
            r.frame()
            eq(3.0 to 480.0 - 480 * 3 + 25, r.view.zoom to r.view.left)
            eq(emptyList(), r.take())
        }
    }

    @Test fun aThirdFingerPutsThePictureBack() {
        val r = Rig()
        r.view.zoomAt(200.0, 100.0, 2.0)
        val before = r.view.place
        r.p.handle(GestureAction.PinchStart, 0.0)
        r.p.handle(GestureAction.Pinch(480.0, 270.0, 1.3, 40.0, 9.0), 0.0)
        assertTrue(r.view.place != before)
        r.p.handle(GestureAction.PinchEnd(true), 0.0)
        eq(before, r.view.place)
    }

    @Test fun scrollsWithTheFingersAndGlidesToAStop() {
        val r = Rig(PointerMode.TRACKPAD)
        var asked = false
        r.p.onNeedsFrame = { asked = true }
        r.p.handle(GestureAction.ScrollStart(1.0, 1.0), 0.0)
        r.p.handle(GestureAction.Scroll(2.0, -30.0), 0.0)
        r.p.handle(GestureAction.ScrollEnd(0.0, -1.0), 0.0)
        assertTrue(asked && r.p.flinging)
        var n = 0
        while (n++ < 300 && (r.p.flinging || r.sender.needsFlush)) r.frame()
        val wheel = r.take().map { (it as InputMessage.Wheel).dy }
        assertTrue(wheel.size > 20 && wheel.all { it > 0 } && wheel.last() < wheel[2] && !r.p.flinging)
    }

    @Test fun dragAfterATapIsNotADoubleClick() {
        val touch = Rig()
        touch.tapAndDrag(500.0)
        eq(InputMessage.Button(MouseButton.LEFT, true, NormPoint(0.5 + 6.0 / 1920, 0.5)), touch.take()[2])
        val mouse = Rig(PointerMode.TRACKPAD)
        mouse.tapAndDrag(500.0)
        eq(listOf(InputMessage.Rel(6.0, 0.0), InputMessage.Button(MouseButton.LEFT, true)), mouse.take().subList(2, 4))
    }

    @Test fun leavesNothingPressed() {
        for (how in listOf("cancel", "reset", "permission")) {
            val r = Rig(PointerMode.TOUCH, listOf(Modifier.SHIFT))
            r.tapAndDrag(520.0)
            assertTrue(r.sender.holding)
            if (how == "permission") r.sender.enabled = false
            if (how == "reset") r.p.reset() else r.run(r.g.cancel(), 200.0)
            assertFalse(how, r.sender.holding)
            val states = r.take().mapNotNull { (it as? InputMessage.Button)?.down ?: (it as? InputMessage.Key)?.down }
            eq(states.count { it }, states.count { !it }, how)
        }
    }

    @Test fun splitsLongTextWithoutBreakingEmoji() {
        val r = Rig()
        val long = "😀".repeat(3000)
        r.sender.text(long)
        r.sender.text("")
        val parts = r.take().map { (it as InputMessage.Text).text }
        eq(2, parts.size)
        eq(long, parts.joinToString(""))
    }

    @Test fun followsTheHostCursorOnlyInTrackpadMode() {
        val r = Rig()
        r.view.zoomAt(480.0, 270.0, 3.0)
        val left = r.view.left
        r.p.onHostCursor(0.9, 0.5, true)
        eq(left, r.view.left)
        r.p.mode = PointerMode.TRACKPAD
        r.p.onHostCursor(0.9, 0.5, false)
        eq(left, r.view.left)
        r.p.onHostCursor(0.9, 0.5, true)
        assertTrue(r.view.left < left)
    }

    @Test fun pansWithTheCursorWithoutWaitingForTheHost() {
        val r = Rig()
        r.p.mode = PointerMode.TRACKPAD
        r.view.zoomAt(480.0, 270.0, 3.0)
        r.p.onHostCursor(0.5, 0.5, true)
        val left = r.view.left
        repeat(80) { r.p.handle(GestureAction.Move(100.0, 100.0, 20.0, 0.0, 16.0), it * 16.0) }
        val edge = r.view.left
        assertTrue(edge < left)
        assertTrue(kotlin.math.abs(edge + r.view.contentWidth - r.view.width) < 0.01)
        // What the host says about a moment ago does not pull the picture back; another display does.
        r.p.onHostCursor(0.85, 0.5, true)
        eq(edge, r.view.left)
        r.p.onHostCursor(0.02, 0.5, true)
        assertTrue(kotlin.math.abs(r.view.left) < 0.01)
    }
}

class ViewTest {
    private fun make(w: Double = 400.0, h: Double = 800.0, safe: Insets = Insets(), keyboard: Double = 0.0) = ViewTransform().apply {
        setStage(w, h, safe, keyboard)
        setVideo(1600.0, 900.0)
    }
    private fun near(a: Double, b: Double) = assertEquals(a, b, 0.005)

    @Test fun letterboxesAndCentres() {
        val v = make()
        eq(listOf(400.0, 225.0, 0.0, 287.5), listOf(v.contentWidth, v.contentHeight, v.left, v.top))
        eq(NormPoint(0.5, 0.5), v.toNorm(200.0, 400.0))
        eq(NormPoint(0.0, 0.0), v.toNorm(0.0, 287.5))
        eq(NormPoint(0.25, 0.0), v.toNorm(100.0, 0.0))
        eq(NormPoint(1.0, 1.0), v.toNorm(999.0, 999.0))
        assertTrue(v.contains(100.0, 280.0, 24.0))
        assertFalse(v.contains(100.0, 100.0, 24.0))
    }

    @Test fun safeBeforeTheFirstFrame() {
        val v = ViewTransform()
        eq(NormPoint(0.0, 0.0), v.toNorm(5.0, 5.0))
        assertFalse(v.contains(5.0, 5.0) || v.pannable)
        v.setVideo(0.0, 0.0)
        eq(0.0, v.fit)
    }

    @Test fun keepsThePointUnderThePinchCentre() {
        val v = make(800.0, 450.0)
        val before = v.toNorm(120.0, 350.0)
        v.zoomAt(120.0, 350.0, 4.0)
        val after = v.toNorm(120.0, 350.0)
        assertTrue(abs(before.x - after.x) < 1e-6 && abs(before.y - after.y) < 1e-6)
    }

    @Test fun limitsZoomAndPanning() {
        val v = make()
        v.zoomAt(100.0, 300.0, 100.0)
        eq(6.0, v.zoom)
        v.zoomAt(100.0, 300.0, 0.001)
        eq(listOf(1.0, 0.0, 287.5), listOf(v.zoom, v.left, v.top))
        v.zoomAt(200.0, 400.0, 2.0)
        v.panBy(5000.0, 0.0)
        eq(0.0, v.left)
        v.panBy(-5000.0, 0.0)
        eq(-400.0, v.left)
        eq(1.0, v.toNorm(400.0, 400.0).x)
    }

    @Test fun avoidsSafeAreas() {
        val v = make(844.0, 390.0, Insets(right = 47.0, bottom = 21.0, left = 47.0))
        near(369.0, v.contentHeight)
        v.zoomAt(422.0, 180.0, 3.0)
        v.panBy(9999.0, 9999.0)
        eq(47.0 to 0.0, v.left to v.top)
    }

    @Test fun makesTheHiddenPartReachableAboveTheKeyboard() {
        val v = make(844.0, 390.0, keyboard = 300.0)
        assertTrue(v.contentHeight == 390.0 && v.pannable)
        v.reveal(0.5, 1.0)
        eq(90.0, v.top + v.contentHeight)
    }

    @Test fun followsTheCursorOnlyAsFarAsNeeded() {
        val v = make(800.0, 450.0)
        v.zoomAt(400.0, 225.0, 3.0)
        val left = v.left
        v.reveal(0.5, 0.5)
        eq(left, v.left)
        v.reveal(0.9, 0.5)
        near(640.0, v.left + 0.9 * v.contentWidth)
    }

    @Test fun survivesRotationAndResolutionChanges() {
        val v = make()
        v.zoomAt(200.0, 400.0, 3.0)
        v.setVideo(1280.0, 720.0)
        eq(3.0, v.zoom)
        val c = v.toNorm(200.0, 400.0)
        v.setStage(800.0, 400.0, Insets(), 0.0)
        near(c.x, v.toNorm(400.0, 200.0).x)
        v.setVideo(1080.0, 1920.0)
        eq(1.0, v.zoom)
    }
}
