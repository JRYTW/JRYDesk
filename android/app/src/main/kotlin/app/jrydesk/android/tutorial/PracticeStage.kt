package app.jrydesk.android.tutorial

import android.annotation.SuppressLint
import android.content.Context
import android.graphics.Bitmap
import android.graphics.Canvas
import android.graphics.Paint
import android.graphics.Path
import android.graphics.Rect
import android.graphics.RectF
import android.graphics.Typeface
import android.os.SystemClock
import android.view.Choreographer
import android.view.MotionEvent
import android.view.View
import android.view.accessibility.AccessibilityManager
import android.view.animation.OvershootInterpolator
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.asAndroidBitmap
import androidx.core.graphics.createBitmap
import androidx.core.graphics.withClip
import androidx.core.graphics.withSave
import androidx.core.graphics.withTranslation
import app.jrydesk.android.remote.FingerInput
import app.jrydesk.android.ui.Covers
import app.jrydesk.android.ui.drawSheet
import app.jrydesk.android.ui.paperPaint
import app.jrydesk.android.ui.shadow
import app.jrydesk.android.ui.color
import app.jrydesk.android.ui.toPath
import app.jrydesk.core.GesturePoint
import app.jrydesk.core.Insets
import app.jrydesk.core.PaperHand
import app.jrydesk.core.PaperHandPart
import app.jrydesk.core.PaperOutline
import app.jrydesk.core.PaperPoint
import app.jrydesk.core.PaperScene
import app.jrydesk.core.PixelSize
import app.jrydesk.core.PointerController
import app.jrydesk.core.PointerMode
import app.jrydesk.core.PracticeDesk
import app.jrydesk.core.PracticeDesk.Step
import app.jrydesk.core.ViewTransform
import app.jrydesk.core.t
import kotlin.math.abs

/** The board is drawn at a quarter of the size of the make-believe desktop. */
private const val PART = 4f
private const val BOARD_WIDTH = (PracticeDesk.WIDTH / PART).toFloat()
private const val BOARD_HEIGHT = (PracticeDesk.HEIGHT / PART).toFloat()

/**
 * A small desktop made of paper. The fingers on it go through the same recogniser and pointer as on the remote screen,
 * but behind them there is only PracticeDesk: no connection, and nothing that could reach a computer.
 */
@SuppressLint("ViewConstructor")
class PracticeStage(context: Context, private val mode: PointerMode, speed: Double, private val still: Boolean) : View(context) {
    /** The step was done right. */
    var onDone: ((Step) -> Unit)? = null
    var onShowing: ((Boolean) -> Unit)? = null
    var onMissed: ((Boolean) -> Unit)? = null
    val desk = PracticeDesk()

    private val density = resources.displayMetrics.density
    private val transform = ViewTransform()
    private val pointer = PointerController(desk.input, transform, { PixelSize(PracticeDesk.WIDTH, PracticeDesk.HEIGHT) }, { emptyList() })
    val fingers = FingerInput(this, pointer, desk.input, transform)
    private val board = PracticeBoard()
    private var script: HandScript? = null
    private var pose: HandScript.Pose? = null
    private var hands = emptyList<Bitmap>()
    private var showStart = 0L
    private var handIsDown = false
    private val again = Runnable(::startShow)
    private val frame = Choreographer.FrameCallback(::showFrame)

    init {
        contentDescription = t("練習用的桌面")
        pointer.mode = mode
        pointer.speed = speed
        transform.setVideo(PracticeDesk.WIDTH, PracticeDesk.HEIGHT)
        transform.onChange = {
            invalidate()
            desk.zoomedTo(transform.zoom)
        }
        desk.onChange = { state ->
            invalidate()
            pointer.onHostCursor(state.cursor.x / PracticeDesk.WIDTH, state.cursor.y / PracticeDesk.HEIGHT, true)
            onMissed?.invoke(state.missed && !desk.rehearsing)
        }
        desk.onDone = { step ->
            removeCallbacks(again)
            onDone?.invoke(step)
        }
    }

    fun shutDown() {
        removeCallbacks(again)
        Choreographer.getInstance().removeFrameCallback(frame)
        fingers.shutDown()
        transform.onChange = null
    }

    override fun onSizeChanged(w: Int, h: Int, oldw: Int, oldh: Int) {
        super.onSizeChanged(w, h, oldw, oldh)
        if (w == 0 || h == 0) return
        transform.setStage((w / density).toDouble(), (h / density).toDouble(), Insets(6.0, 6.0, 6.0, 6.0), 0.0)
        // Turning the phone in the middle of a demonstration: the hand aims at places that have moved.
        if (script != null) later(350)
    }

    // ------------------------------------------------------------------ steps

    private fun later(ms: Long) {
        removeCallbacks(again)
        postDelayed(again, ms)
    }

    fun begin(step: Step) {
        endShow()
        reset(step)
        val explored = (context.getSystemService(Context.ACCESSIBILITY_SERVICE) as AccessibilityManager).isTouchExplorationEnabled
        if (!still && !explored) later(450)
    }

    private fun wholePicture() = transform.zoomAt((width / density / 2).toDouble(), (height / density / 2).toDouble(), 0.01)

    private fun reset(step: Step) {
        fingers.reset()
        wholePicture()
        desk.begin(step)
    }

    /** Lets the paper hand do it once. */
    fun startShow() {
        endShow()
        if (!isAttachedToWindow || width == 0) return
        reset(desk.state.step)
        desk.rehearsing = true
        val left = transform.left
        val top = transform.top
        val w = transform.contentWidth
        val h = transform.contentHeight
        val next = HandScript(desk.state.step, mode, (width / density).toDouble(), (height / density).toDouble()) {
            PaperPoint(left + it.x / PracticeDesk.WIDTH * w, top + it.y / PracticeDesk.HEIGHT * h)
        }
        script = next
        handIsDown = false
        hands = when (next.step) {
            Step.ZOOM -> listOf(Hands.picture(1, true, density), Hands.picture(1, false, density))
            Step.SCROLL -> listOf(Hands.picture(3, false, density))
            else -> listOf(Hands.picture(1, false, density))
        }
        pose = next.pose(0.0)
        showStart = System.nanoTime()
        Choreographer.getInstance().postFrameCallback(frame)
        onShowing?.invoke(true)
        invalidate()
    }

    private fun showFrame(ns: Long) {
        val script = script ?: return
        val t = (ns - showStart) / 1e9
        val next = script.pose(t.coerceAtLeast(0.0))
        val arrived = script.step == Step.MOVE && !next.down && !handIsDown && t > 0.5 && PracticeDesk.onFolder(desk.state.cursor)
        if (t >= script.duration || arrived) return finishShow()
        pose = next
        invalidate()
        Choreographer.getInstance().postFrameCallback(frame)
        val now = ns / 1e6
        val points = next.tips.mapIndexed { i, p -> GesturePoint(HAND + i, p.x, p.y) }
        if (next.down && !handIsDown) {
            handIsDown = true
            for (p in points) fingers.down(p.id, p.x.toFloat(), p.y.toFloat(), now)
        } else if (next.down) {
            fingers.move(points, now)
        } else if (handIsDown) {
            handIsDown = false
            for (p in points) fingers.up(p.id, now)
        }
    }

    /** The hand is done: everything goes back to where it was, and it is the turn of the reader. */
    private fun finishShow() {
        endShow()
        reset(desk.state.step)
        later(9000)
    }

    private fun endShow() {
        removeCallbacks(again)
        Choreographer.getInstance().removeFrameCallback(frame)
        script = null
        pose = null
        invalidate()
        if (!desk.rehearsing) return
        fingers.reset()
        // Before the rehearsal is over: a layout that still finds the picture enlarged would count as the reader's zoom.
        wholePicture()
        desk.rehearsing = false
        onShowing?.invoke(false)
    }

    /** The reader does something, so the hand stops at once. */
    fun takeOver() {
        removeCallbacks(again)
        if (!desk.rehearsing) return
        endShow()
        reset(desk.state.step)
    }

    @SuppressLint("ClickableViewAccessibility")
    override fun onTouchEvent(e: MotionEvent): Boolean {
        if (e.actionMasked == MotionEvent.ACTION_DOWN) takeOver()
        fingers.onTouch(e)
        return true
    }

    // ---------------------------------------------------------------- drawing

    override fun onDraw(canvas: Canvas) {
        val k = (transform.contentWidth * density).toFloat() / BOARD_WIDTH
        if (k <= 0) return
        // Worked out here: a canvas has a density of its own.
        val x = (transform.left * density).toFloat()
        val y = (transform.top * density).toFloat()
        // Enlarged, the board ends where the stage does; the hand may reach beyond.
        canvas.withClip(0, 0, width, height) {
            translate(x, y)
            if (board.draw(this, k, desk.state, still)) postInvalidateOnAnimation()
        }
        val pose = pose ?: return
        // Above the glass the hand is a little further away from its shadow.
        val high = if (pose.down) 0f else 12f
        fun put(hand: Bitmap, x: Double, y: Double) =
            canvas.drawBitmap(hand, (x.toFloat() + high * 0.6f) * density - hand.width / 2f, (y.toFloat() + high) * density - Hands.TOP * density, null)
        if (hands.size == pose.tips.size) for ((hand, tip) in hands.zip(pose.tips)) put(hand, tip.x, tip.y)
        // Three fingers of one hand, whose position is that of the middle one.
        else put(hands[0], pose.tips[pose.tips.size / 2].x, pose.tips[pose.tips.size / 2].y)
    }

    private companion object {
        const val HAND = 9000
    }
}

/** A cut-out hand with one or three stretched fingers, as a picture with the tip in the middle of its width. */
private object Hands {
    private const val WIDTH = 230f
    private const val HEIGHT = 250f
    const val TOP = 24f
    private const val SCALE = 0.82f

    fun picture(fingers: Int, mirrored: Boolean, density: Float): Bitmap {
        val bitmap = createBitmap((WIDTH * density).toInt(), (HEIGHT * density).toInt())
        val canvas = Canvas(bitmap)
        canvas.translate(bitmap.width / 2f, TOP * density)
        if (mirrored) canvas.scale(-1f, 1f)
        for (part in PaperHand.parts(fingers)) {
            val fill = when (part.tone) {
                PaperHandPart.Tone.SKIN -> 0xFFFFF6E4
                PaperHandPart.Tone.SHADE -> 0xFFEAD9BA
                PaperHandPart.Tone.NAIL -> 0xFFFFD9C4
                PaperHandPart.Tone.CUFF -> 0xFFFF8552
                PaperHandPart.Tone.CUFF2 -> 0xFFFFF8E9
            }
            canvas.drawSheet(part.path.toPath(SCALE * density), Color(fill), if (part.tone == PaperHandPart.Tone.NAIL) 0f else 0.7f, density)
        }
        return bitmap
    }
}

/** Draws the state of the make-believe desktop, `k` pixels for each of its 400 by 300 units. */
private class PracticeBoard {
    private var scale = 0f
    private var ground: Bitmap? = null
    private var shown: PracticeDesk.State? = null
    /** When the window and the menu stood up, in ms. */
    private var albumSince = 0L
    private var menuSince = 0L
    private val smooth = Paint(Paint.FILTER_BITMAP_FLAG)
    private val pictures = List(18) { Covers.of("${100_000_037 + it * 7_654_321}").asAndroidBitmap() }

    private fun sheet(w: Float, h: Float, radius: Float, wander: Float, seed: Int, k: Float, x: Float = 0f, y: Float = 0f): Path =
        PaperOutline.path(w.toDouble(), h.toDouble(), radius.toDouble(), wander.toDouble(), seed.toUInt()).toPath(k, x * k, y * k)

    private fun label(canvas: Canvas, text: String, size: Float, ink: Long, x: Float, y: Float, k: Float, align: Paint.Align = Paint.Align.CENTER) {
        val paint = Paint(Paint.ANTI_ALIAS_FLAG).apply {
            color = ink.toInt()
            textSize = size * k
            typeface = Typeface.DEFAULT_BOLD
            textAlign = align
        }
        canvas.drawText(text, x * k, y * k - (paint.ascent() + paint.descent()) / 2, paint)
    }

    /** What never changes: landscape, folder and taskbar. */
    private fun ground(k: Float): Bitmap = createBitmap((BOARD_WIDTH * k).toInt(), (BOARD_HEIGHT * k).toInt()).also { bitmap ->
        val canvas = Canvas(bitmap)
        // The landscape without its frames.
        val scene = PaperScene.make(BOARD_WIDTH.toDouble(), BOARD_HEIGHT.toDouble(), 3u, PaperScene.Motif.BOAT, open = 2.4)
        for (s in scene.sheets) {
            val depth = s.depth.toFloat()
            canvas.drawPath(s.toPath(k), paperPaint(scene.palette.color(s.ink)).apply { if (depth > 0) shadow((1 + depth * 5) * k, (0.5f + depth * 3.4f) * k, 0.42f) })
        }
        val x = (PracticeDesk.FOLDER.x / PART).toFloat() - 34
        val y = (PracticeDesk.FOLDER.y / PART).toFloat() - 34
        canvas.drawSheet(sheet(26f, 14f, 4f, 0.6f, 92, k, x + 6, y - 2), Color(0xFFE8A32E), 0.3f, k)
        canvas.drawSheet(sheet(60f, 40f, 5f, 1f, 91, k, x + 4, y + 4), Color(0xFFE8A32E), 0.6f, k)
        canvas.drawSheet(sheet(62f, 34f, 5f, 1f, 93, k, x + 3, y + 12), Color(0xFFFFC24D), 0.4f, k)
        canvas.drawSheet(sheet(40f, 16f, 4f, 0.7f, 94, k, x + 14, y + 50), Color(0xFFFFFAF0), 0.2f, k)
        label(canvas, t("相片"), 11f, 0xFF15302D, x + 34, y + 58, k)
        canvas.drawSheet(Path().apply { addRect(-10 * k, (BOARD_HEIGHT - 19) * k, (BOARD_WIDTH + 10) * k, (BOARD_HEIGHT + 21) * k, Path.Direction.CW) }, Color(0xFF15302D), 0.4f, k)
        listOf(0xFF6FD0B4, 0xFFFFC24D, 0xFFFF8552, 0xFFFFFAF0).forEachIndexed { i, c ->
            canvas.drawSheet(sheet(11f, 11f, 3f, 0.5f, 95 + i, k, BOARD_WIDTH / 2 - 38 + i * 20, BOARD_HEIGHT - 15), Color(c), 0f, k)
        }
    }

    /** True while something is still moving. */
    fun draw(canvas: Canvas, k: Float, state: PracticeDesk.State, still: Boolean): Boolean {
        val now = SystemClock.uptimeMillis()
        val before = shown
        shown = state
        // What a click opens stands up from the paper; what a step begins with is simply there.
        val same = before != null && before.step == state.step && !still
        if (state.windowOpen && before?.windowOpen != true) albumSince = if (same) now else 0
        if (state.menu != null && before?.menu == null) menuSince = if (same) now else 0
        if (ground == null || abs(scale / k - 1) > 0.01f && scale < SHARPEST) {
            scale = minOf(k, SHARPEST)
            ground = ground(scale)
        }
        val rim = sheet(BOARD_WIDTH, BOARD_HEIGHT, 12f, 1.6f, 90, k)
        canvas.drawPath(rim, paperPaint(Color(0xFF15302D)).apply { shadow(4 * k, 4 * k, 0.35f) })
        canvas.withClip(rim) {
            // The rim strays a little to either side.
            drawBitmap(ground!!, null, RectF(-2 * k, -2 * k, (BOARD_WIDTH + 2) * k, (BOARD_HEIGHT + 2) * k), smooth)
            if (state.windowOpen) pop(this, albumSince, now, (state.window.x + PracticeDesk.WINDOW_SIZE.x / 2) / PART * k, (state.window.y + PracticeDesk.WINDOW_SIZE.y / 2) / PART * k) {
                album(this, k, state)
            }
            state.menu?.let { at ->
                pop(this, menuSince, now, (at.x + PracticeDesk.MENU_SIZE.x / 2) / PART * k, (at.y + PracticeDesk.MENU_SIZE.y / 2) / PART * k) { menu(this, k, at) }
            }
            cursor(this, k, state)
        }
        return now - maxOf(albumSince, menuSince) < POP_MS
    }

    private fun pop(canvas: Canvas, since: Long, now: Long, x: Double, y: Double, draw: () -> Unit) {
        val part = ((now - since).toFloat() / POP_MS).coerceIn(0f, 1f)
        val size = 0.6f + 0.4f * OvershootInterpolator(1.4f).getInterpolation(part)
        canvas.withSave {
            scale(size, size, x.toFloat(), y.toFloat())
            draw()
        }
    }

    private fun album(canvas: Canvas, k: Float, state: PracticeDesk.State) {
        val w = (PracticeDesk.WINDOW_SIZE.x / PART).toFloat()
        val h = (PracticeDesk.WINDOW_SIZE.y / PART).toFloat()
        val bar = (PracticeDesk.TITLE_HEIGHT / PART).toFloat()
        canvas.withTranslation((state.window.x / PART * k).toFloat(), (state.window.y / PART * k).toFloat()) {
            drawSheet(sheet(w, h, 7f, 1.2f, 96, k), Color(0xFFFFFAF0), 1.4f, k)
            withClip(0f, bar * k, w * k, (h - 5) * k) {
                // A gallery that is longer than the album.
                val wide = (w - 40) / 3
                val high = wide * 0.625f
                pictures.forEachIndexed { i, picture ->
                    val x = 10 + i % 3 * (wide + 10)
                    val y = bar + 10 + i / 3 * (high + 10) - (state.scrolled / PART).toFloat()
                    drawBitmap(picture, null as Rect?, RectF(x * k, y * k, (x + wide) * k, (y + high) * k), smooth)
                }
            }
            drawSheet(sheet(w, bar, 7f, 1f, 97, k), Color(0xFF0F6A58), 0.4f, k)
            label(this, t("相片"), 12f, 0xFFFFFFFF, w / 2, bar / 2, k)
        }
    }

    private fun menu(canvas: Canvas, k: Float, at: PaperPoint) = canvas.withTranslation((at.x / PART * k).toFloat(), (at.y / PART * k).toFloat()) {
        drawSheet(sheet((PracticeDesk.MENU_SIZE.x / PART).toFloat(), (PracticeDesk.MENU_SIZE.y / PART).toFloat(), 7f, 1.1f, 98, k), Color(0xFFFFFAF0), 1.6f, k)
        listOf(t("開啟"), t("複製"), t("內容")).forEachIndexed { i, text -> label(this, text, 12f, 0xFF15302D, 14f, 17f + i * 24, k, Paint.Align.LEFT) }
    }

    private fun cursor(canvas: Canvas, k: Float, state: PracticeDesk.State) {
        val size = k * if (state.pressed) 0.86f else 1f
        val path = Path()
        CURSOR.forEachIndexed { i, (x, y) -> if (i == 0) path.moveTo(x * size, y * size) else path.lineTo(x * size, y * size) }
        path.close()
        canvas.withTranslation((state.cursor.x / PART * k).toFloat(), (state.cursor.y / PART * k).toFloat()) {
            drawPath(path, paperPaint(Color.White).apply { shadow(1.6f * k, 1.6f * k, 0.5f) })
            drawPath(path, paperPaint(Color(0xFF15302D)).apply { style = Paint.Style.STROKE; strokeWidth = 1.4f * k; strokeJoin = Paint.Join.ROUND })
        }
    }

    private companion object {
        const val POP_MS = 280L
        /** Pixels per unit of the picture of the ground; it is enlarged beyond that. */
        const val SHARPEST = 5f
        val CURSOR = listOf(0f to 0f, 0f to 17f, 4f to 13.4f, 6.8f to 19.4f, 9.8f to 18f, 7f to 12.2f, 12.4f to 12f)
    }
}
