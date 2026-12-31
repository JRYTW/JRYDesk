package app.jrydesk.core

import kotlin.math.abs
import kotlin.math.hypot
import kotlin.math.min

/**
 * A make-believe Windows desktop for the gesture tutorial. It stands where the computer would stand, behind a real
 * InputSender, so the fingers do exactly what they do later; but there is no connection behind it.
 */
class PracticeDesk {
    enum class Step { MOVE, TAP, DRAG, RIGHT_CLICK, ZOOM, SCROLL, MENU }

    data class State(
        val step: Step = Step.MOVE,
        /** Steps that have been done right. */
        val stamped: Set<Step> = emptySet(),
        /** In desk pixels, as everything here. */
        val cursor: PaperPoint = PaperPoint(1180.0, 930.0),
        val windowOpen: Boolean = false,
        val window: PaperPoint = WINDOW_HOME,
        /** Upper left corner of the context menu. */
        val menu: PaperPoint? = null,
        val scrolled: Double = 0.0,
        val pressed: Boolean = false,
        /** A click missed what this step is about. */
        val missed: Boolean = false,
    )

    var state = State()
        private set
    var onChange: ((State) -> Unit)? = null
    /** While the app shows how it is done; that earns no stamp. */
    var rehearsing = false
    /** The current step was done right for the first time. */
    var onDone: ((Step) -> Unit)? = null
    val input = InputSender(transmit = ::receive, congested = { false })

    private var grip: PaperPoint? = null
    private var dragStart = PaperPoint(0.0, 0.0)

    /** Sets the scene for a step, also when it is skipped to or repeated. */
    fun begin(step: Step) {
        input.releaseAll()
        grip = null
        val fresh = State(step = step, stamped = state.stamped, windowOpen = step > Step.TAP)
        change {
            fresh.copy(
                cursor = when (step) {
                    Step.MOVE -> fresh.cursor
                    Step.TAP -> PaperPoint(FOLDER.x + 20, FOLDER.y + 20)
                    Step.DRAG -> PaperPoint(WINDOW_HOME.x + 300, WINDOW_HOME.y + TITLE_HEIGHT / 2)
                    Step.RIGHT_CLICK -> FOLDER
                    Step.ZOOM, Step.SCROLL, Step.MENU -> PaperPoint(WINDOW_HOME.x + 420, WINDOW_HOME.y + 380)
                },
            )
        }
    }

    /** The picture was zoomed. Computers never hear about that, so it does not arrive as a message. */
    fun zoomedTo(zoom: Double) {
        if (zoom >= ZOOM_WANTED) finish(Step.ZOOM)
    }

    fun menuOpened() = finish(Step.MENU)

    internal fun receive(m: InputMessage) {
        when (m) {
            is InputMessage.Rel -> moveCursor(PaperPoint(state.cursor.x + m.dx, state.cursor.y + m.dy))
            is InputMessage.Move -> moveCursor(PaperPoint(m.x * WIDTH, m.y * HEIGHT))
            is InputMessage.Button -> {
                m.at?.let { moveCursor(PaperPoint(it.x * WIDTH, it.y * HEIGHT)) }
                when (m.button) {
                    MouseButton.LEFT -> if (m.down) pressLeft() else releaseLeft()
                    MouseButton.RIGHT -> if (!m.down) openMenu()
                    MouseButton.MIDDLE -> {}
                }
            }
            is InputMessage.Wheel -> scroll(m.dy)
            InputMessage.Release -> releaseLeft()
            is InputMessage.Key, is InputMessage.Text, is InputMessage.Combo, is InputMessage.Touch -> {}
        }
    }

    private fun moveCursor(to: PaperPoint) {
        val p = PaperPoint(clamp(to.x, 0.0, WIDTH), clamp(to.y, 0.0, HEIGHT))
        val grip = grip
        change { s ->
            s.copy(
                cursor = p,
                window = if (grip == null) s.window
                else PaperPoint(clamp(p.x - grip.x, 120 - WINDOW_SIZE.x, WIDTH - 120), clamp(p.y - grip.y, 0.0, HEIGHT - TITLE_HEIGHT)),
            )
        }
        if (state.step == Step.MOVE && onFolder(p)) finish(Step.MOVE)
    }

    private fun pressLeft() {
        val c = state.cursor
        val w = state.window
        val onTitle = state.windowOpen && c.x >= w.x && c.x <= w.x + WINDOW_SIZE.x && c.y >= w.y && c.y <= w.y + TITLE_HEIGHT
        if (onTitle) {
            grip = PaperPoint(c.x - w.x, c.y - w.y)
            dragStart = w
        }
        change { it.copy(pressed = true, menu = null, missed = if (it.step == Step.DRAG) !onTitle else it.missed) }
    }

    private fun releaseLeft() {
        if (!state.pressed) return
        val dragged = grip != null && hypot(state.window.x - dragStart.x, state.window.y - dragStart.y) >= DRAG_WANTED
        val onFolder = grip == null && onFolder(state.cursor)
        grip = null
        change {
            it.copy(pressed = false, windowOpen = it.windowOpen || onFolder, missed = if (it.step == Step.TAP) !onFolder else it.missed)
        }
        if (onFolder) finish(Step.TAP)
        if (dragged) finish(Step.DRAG)
    }

    private fun openMenu() {
        val c = state.cursor
        change { it.copy(menu = PaperPoint(min(c.x, WIDTH - MENU_SIZE.x - 20), min(c.y, HEIGHT - MENU_SIZE.y - 20))) }
        finish(Step.RIGHT_CLICK)
    }

    private fun scroll(dy: Double) {
        if (!state.windowOpen) return
        val to = clamp(state.scrolled + dy, 0.0, MAX_SCROLL)
        change { it.copy(scrolled = to) }
        if (to >= SCROLL_WANTED) finish(Step.SCROLL)
    }

    /** Other gestures work at any time, but only the one that is asked for gets the stamp. */
    private fun finish(step: Step) {
        if (rehearsing || state.step != step || step in state.stamped) return
        change { it.copy(stamped = it.stamped + step, missed = false) }
        onDone?.invoke(step)
    }

    private fun change(body: (State) -> State) {
        val next = body(state)
        if (next == state) return
        state = next
        onChange?.invoke(next)
    }

    companion object {
        const val WIDTH = 1600.0
        const val HEIGHT = 1200.0
        val FOLDER = PaperPoint(330.0, 380.0)
        const val FOLDER_SIZE = 270.0
        val WINDOW_HOME = PaperPoint(600.0, 330.0)
        val WINDOW_SIZE = PaperPoint(840.0, 640.0)
        const val TITLE_HEIGHT = 120.0
        val MENU_SIZE = PaperPoint(430.0, 330.0)
        const val MAX_SCROLL = 900.0
        internal const val DRAG_WANTED = 150.0
        internal const val ZOOM_WANTED = 1.5
        internal const val SCROLL_WANTED = 260.0

        fun onFolder(p: PaperPoint) = abs(p.x - FOLDER.x) <= FOLDER_SIZE / 2 && abs(p.y - FOLDER.y) <= FOLDER_SIZE / 2
    }
}
