package app.jrydesk.android.tutorial

import app.jrydesk.core.PaperHand
import app.jrydesk.core.PaperPoint
import app.jrydesk.core.PointerMode
import app.jrydesk.core.PracticeDesk
import app.jrydesk.core.PracticeDesk.Step

/** What the paper hand does to show one step: where its finger tips are at a moment, and whether they touch the glass. In dp. */
class HandScript(
    val step: Step, private val mode: PointerMode, private val width: Double, private val height: Double,
    /** Where a point of the make-believe desktop is on the stage. */
    private val onStage: (PaperPoint) -> PaperPoint,
) {
    class Pose(val tips: List<PaperPoint>, val down: Boolean)

    /** Seconds. Moving the cursor takes several strokes; the stage stops them once it is there. */
    val duration: Double
        get() = when (step) {
            Step.MOVE -> if (mode == PointerMode.TRACKPAD) 4.4 else 2.0
            Step.TAP -> 1.4
            Step.DRAG, Step.ZOOM, Step.SCROLL -> 2.3
            Step.RIGHT_CLICK -> 2.0
            Step.MENU -> 1.7
        }

    fun pose(t: Double): Pose {
        val middle = PaperPoint(width * 0.58, height * 0.5)
        val touch = mode == PointerMode.TOUCH
        return when (step) {
            Step.MOVE -> if (touch) {
                Pose(listOf(mix(PaperPoint(middle.x + 70, middle.y + 60), onStage(PracticeDesk.FOLDER), part(t, 0.35, 1.5))), t > 0.3 && t < 1.7)
            } else {
                val beat = t % 1.1
                val start = PaperPoint(middle.x + 40, middle.y + 36)
                // Forward on the glass, back above it.
                val along = if (beat < 0.75) part(beat, 0.2, 0.68) else 1 - part(beat, 0.8, 1.1)
                Pose(listOf(mix(start, PaperPoint(start.x - 105, start.y - 68), along)), beat > 0.15 && beat < 0.75)
            }
            Step.TAP -> Pose(listOf(if (touch) onStage(PracticeDesk.FOLDER) else middle), t > 0.45 && t < 0.55)
            Step.DRAG -> {
                val start = if (touch) onStage(PaperPoint(PracticeDesk.WINDOW_HOME.x + 300, PracticeDesk.WINDOW_HOME.y + 60)) else middle
                val moved = part(t, 0.75, 1.5)
                Pose(listOf(PaperPoint(start.x - 74 * moved, start.y + 46 * moved)), t > 0.35 && t < 0.43 || t > 0.58 && t < 1.6)
            }
            Step.RIGHT_CLICK -> Pose(listOf(if (touch) onStage(PracticeDesk.FOLDER) else middle), t > 0.35 && t < 1.2)
            Step.ZOOM -> {
                val apart = 26 + 62 * part(t, 0.55, 1.4)
                val y = height * 0.42
                Pose(listOf(PaperPoint(width / 2 - apart, y + apart * 0.3), PaperPoint(width / 2 + apart, y - apart * 0.3)), t > 0.35 && t < 1.6)
            }
            Step.SCROLL -> {
                val y = height * 0.62 - 120 * part(t, 0.5, 1.05)
                Pose(PaperHand.tips(3).map { PaperPoint(width * 0.55 + it.x, y + it.y) }, t > 0.35 && t < 1.05)
            }
            // Only shown: the menu itself would cover what the text says.
            Step.MENU -> Pose(listOf(PaperPoint(width - 4 - 120 * part(t, 0.4, 1.0), height * 0.4)), false)
        }
    }

    /** 0..1 between two moments, soft at both ends. */
    private fun part(t: Double, from: Double, to: Double): Double {
        val x = ((t - from) / (to - from)).coerceIn(0.0, 1.0)
        return x * x * (3 - 2 * x)
    }

    private fun mix(a: PaperPoint, b: PaperPoint, t: Double) = PaperPoint(a.x + (b.x - a.x) * t, a.y + (b.y - a.y) * t)
}
