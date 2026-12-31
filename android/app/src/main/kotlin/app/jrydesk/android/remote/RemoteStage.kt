package app.jrydesk.android.remote

import android.annotation.SuppressLint
import android.content.Context
import android.graphics.Canvas
import android.graphics.Color as AndroidColor
import android.graphics.Paint
import android.graphics.Path
import android.os.Build
import android.os.Handler
import android.os.Looper
import android.os.SystemClock
import android.view.InputDevice
import android.view.KeyEvent
import android.view.MotionEvent
import android.view.Surface
import android.view.SurfaceHolder
import android.view.SurfaceView
import android.widget.FrameLayout
import androidx.core.graphics.toColorInt
import androidx.core.view.ViewCompat
import androidx.core.view.accessibility.AccessibilityNodeInfoCompat.AccessibilityActionCompat
import app.jrydesk.android.link.AppLinks
import app.jrydesk.android.link.FramePainter
import app.jrydesk.android.link.PicturePlace
import app.jrydesk.core.InputSender
import app.jrydesk.core.Insets
import app.jrydesk.core.KeyMap
import app.jrydesk.core.MouseButton
import app.jrydesk.core.NormPoint
import app.jrydesk.core.Pen
import app.jrydesk.core.PixelSize
import app.jrydesk.core.PointerController
import app.jrydesk.core.StickyModifiers
import app.jrydesk.core.ViewTransform
import app.jrydesk.core.t
import org.webrtc.EglBase

/** Draws the video wherever the view transform says, sharp at every zoom because the surface keeps its own size. */
private class StagePainter(links: AppLinks, @Volatile var onSize: ((Int, Int) -> Unit)?) : FramePainter("stage", links.egl.eglBaseContext, EglBase.CONFIG_PLAIN) {
    private val main = Handler(Looper.getMainLooper())
    @Volatile private var place = PicturePlace(0f, 0f, 0f, 0f)
    private var known = 0 to 0
    private val redraw = Runnable(::paint)

    fun show(place: PicturePlace) {
        this.place = place
        handler.removeCallbacks(redraw)
        handler.post(redraw)
    }

    override fun arrived() {
        val size = pictureWidth to pictureHeight
        if (size != known) {
            known = size
            main.post { onSize?.invoke(size.first, size.second) }
        }
        paint()
    }

    override fun attached() = paint()

    @Volatile var around = 0xFF111111.toInt()
        set(value) { field = value; handler.post(redraw) }

    private fun paint() = draw(place, AndroidColor.red(around) / 255f, AndroidColor.green(around) / 255f, AndroidColor.blue(around) / 255f)
}

/** The remote picture with everything that fingers, mice and hardware keyboards do to it. */
@SuppressLint("ViewConstructor")
class RemoteStage(
    context: Context, private val links: AppLinks, private val input: InputSender, private val sticky: StickyModifiers, displaySize: () -> PixelSize?,
    private val onPicture: () -> Unit,
) : FrameLayout(context) {
    private class Ripple(val x: Float, val y: Float, val color: Int, val at: Long)

    private val density = resources.displayMetrics.density
    val transform = ViewTransform()
    /** Colours of the look. */
    var around: Int
        get() = painter.around
        set(value) { painter.around = value }
    var accent = AndroidColor.WHITE
    val pointer = PointerController(
        input, transform,
        displaySize = { displaySize() ?: PixelSize(transform.videoWidth.takeIf { it > 0 } ?: 1920.0, transform.videoHeight.takeIf { it > 0 } ?: 1080.0) },
        takeModifiers = sticky::take,
        onTap = ::showRipple,
    )
    /** A tap beside the keys on the screen. */
    fun tapAt(x: Float, y: Float) {
        if (pointer.mode != app.jrydesk.core.PointerMode.TOUCH) return input.click(MouseButton.LEFT)
        val at = transform.toNorm((x / density).toDouble(), (y / density).toDouble())
        input.click(MouseButton.LEFT, at)
    }
    val fingers = FingerInput(this, pointer, input, transform)
    private val painter = StagePainter(links) { w, h ->
        transform.setVideo(w.toDouble(), h.toDouble())
        onPicture()
    }
    private var safe = Insets()
    /** Height covered by the keyboard, key row included. */
    private var covered = 0.0
    private val ripples = ArrayList<Ripple>()
    /** Where the pointer is going, while the picture still shows where it was. */
    private var aim: NormPoint? = null
    /** The pointer of a remote control: large enough to be seen from a sofa. */
    var pointed: NormPoint? = null
        set(p) {
            field = p
            invalidate()
        }

    /** The user can do without it. */
    var showsAim = true
        set(on) {
            field = on
            if (!on && aim != null) {
                aim = null
                invalidate()
            }
        }
    private val stroke = Paint(Paint.ANTI_ALIAS_FLAG).apply { style = Paint.Style.STROKE; strokeCap = Paint.Cap.ROUND; strokeJoin = Paint.Join.ROUND }
    private val keyRepeat = Handler(Looper.getMainLooper())
    private var buttons = emptySet<MouseButton>()
    /** Keys of the hardware keyboard that are down. */
    private val heldKeys = HashMap<Int, String>()
    /** How long the video needs to show what was drawn. */
    var echoMs: () -> Long = { 300 }

    init {
        contentDescription = t("遠端畫面")
        isFocusable = true
        isFocusableInTouchMode = true
        // The system would draw a frame around the whole picture.
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) defaultFocusHighlightEnabled = false
        val surface = SurfaceView(context)
        surface.holder.addCallback(object : SurfaceHolder.Callback {
            override fun surfaceCreated(holder: SurfaceHolder) = attach(holder.surface)
            override fun surfaceChanged(holder: SurfaceHolder, format: Int, width: Int, height: Int) = paint()
            override fun surfaceDestroyed(holder: SurfaceHolder) = painter.setSurface(null)
        })
        addView(surface, LayoutParams(LayoutParams.MATCH_PARENT, LayoutParams.MATCH_PARENT))
        transform.onChange = ::paint
        pointer.onAim = { p ->
            val next = p.takeIf { showsAim }
            if (next != aim) {
                aim = next
                invalidate()
            }
        }
        links.addSink(painter)
        // Its picture is on the way to the new painter.
        links.forget()
        setWillNotDraw(false)
        offerActions()
    }

    /** For the menu and the keyboard, which lie outside of this view. */
    var onMenu: (() -> Unit)? = null
    var onKeyboard: (() -> Unit)? = null

    /** Everything that takes a gesture, for screen readers and switches. */
    private fun offerActions() {
        // Not isClickable: then the Enter key would click as well.
        ViewCompat.replaceAccessibilityAction(this, AccessibilityActionCompat.ACTION_CLICK, t("左鍵")) { _, _ -> input.click(MouseButton.LEFT); true }
        fun offer(label: String, act: () -> Unit) {
            ViewCompat.addAccessibilityAction(this, label) { _, _ -> act(); true }
        }
        fun zoom(factor: Double) = transform.zoomAt(width / density / 2.0, height / density / 2.0, factor)
        offer(t("開啟選單")) { onMenu?.invoke() }
        offer(t("鍵盤")) { onKeyboard?.invoke() }
        offer(t("雙擊")) { repeat(2) { input.click(MouseButton.LEFT) } }
        offer(t("右鍵")) { input.click(MouseButton.RIGHT) }
        offer(t("中鍵")) { input.click(MouseButton.MIDDLE) }
        for ((label, x, y) in listOf(Triple(t("游標往左"), -1, 0), Triple(t("游標往右"), 1, 0), Triple(t("游標往上"), 0, -1), Triple(t("游標往下"), 0, 1)))
            offer(label) { input.moveBy(x * STEP, y * STEP) }
        offer(t("往上捲動")) { input.wheel(0.0, -3.0 * NOTCH) }
        offer(t("往下捲動")) { input.wheel(0.0, 3.0 * NOTCH) }
        offer(t("放大")) { zoom(1.5) }
        offer(t("縮小")) { zoom(1 / 1.5) }
    }

    private fun attach(surface: Surface) = painter.setSurface(surface)

    /** `goesOn`: the session does, so the picture is kept for the next stage. */
    fun shutDown(goesOn: Boolean) {
        releaseAll()
        fingers.shutDown()
        transform.onChange = null
        painter.onSize = null
        links.keep(painter)
        if (!goesOn) links.forget()
    }

    /** Ends every gesture and lets go of every key and button. */
    fun releaseAll() {
        keyRepeat.removeCallbacksAndMessages(null)
        buttons = emptySet()
        heldKeys.clear()
        fingers.reset()
    }

    fun setPen(pen: Pen?) {
        fingers.pen?.onInk = null
        fingers.pen = pen
        pen?.onInk = ::postInvalidateOnAnimation
        invalidate()
    }

    // ----------------------------------------------------------------- layout

    fun setInsets(safe: Insets, covered: Double) {
        this.safe = safe
        this.covered = covered
        updateStage()
    }

    override fun onSizeChanged(w: Int, h: Int, oldw: Int, oldh: Int) {
        super.onSizeChanged(w, h, oldw, oldh)
        updateStage()
    }

    private fun updateStage() {
        if (width > 0 && height > 0) transform.setStage((width / density).toDouble(), (height / density).toDouble(), safe, covered)
    }

    private fun paint() {
        painter.show(
            PicturePlace(
                (transform.left * density).toFloat(), (transform.top * density).toFloat(),
                (transform.contentWidth * density).toFloat(), (transform.contentHeight * density).toFloat(),
            ),
        )
        if (fingers.pen != null) invalidate()
    }

    /** Somebody pressed OK there. */
    fun showClick(p: NormPoint) = showRipple(transform.left + p.x * transform.contentWidth, transform.top + p.y * transform.contentHeight, MouseButton.LEFT)

    private fun showRipple(x: Double, y: Double, button: MouseButton) {
        val color = when (button) {
            MouseButton.LEFT -> accent.toLong()
            MouseButton.RIGHT -> 0xFFFFCB66
            MouseButton.MIDDLE -> 0xFFF2F3E6
        }
        ripples += Ripple(x.toFloat() * density, y.toFloat() * density, color.toInt(), SystemClock.uptimeMillis())
        invalidate()
    }

    /** Above the picture. */
    override fun onDrawForeground(canvas: Canvas) {
        super.onDrawForeground(canvas)
        drawInk(canvas)
        pointed?.let { p ->
            val x = ((transform.left + p.x * transform.contentWidth) * density).toFloat()
            val y = ((transform.top + p.y * transform.contentHeight) * density).toFloat()
            stroke.color = 0x99000000.toInt()
            stroke.strokeWidth = 6 * density
            canvas.drawCircle(x, y, 11 * density, stroke)
            stroke.color = accent
            stroke.strokeWidth = 3.4f * density
            canvas.drawCircle(x, y, 11 * density, stroke)
            stroke.color = AndroidColor.WHITE
            stroke.strokeWidth = 5 * density
            canvas.drawPoint(x, y, stroke)
        }
        aim?.let { p ->
            val x = ((transform.left + p.x * transform.contentWidth) * density).toFloat()
            val y = ((transform.top + p.y * transform.contentHeight) * density).toFloat()
            stroke.color = 0x99000000.toInt()
            stroke.strokeWidth = 3.4f * density
            canvas.drawCircle(x, y, 6 * density, stroke)
            stroke.color = AndroidColor.WHITE
            stroke.strokeWidth = 1.6f * density
            canvas.drawCircle(x, y, 6 * density, stroke)
        }
        val now = SystemClock.uptimeMillis()
        ripples.removeAll { now - it.at >= RIPPLE_MS }
        for (r in ripples) {
            val part = (now - r.at).toFloat() / RIPPLE_MS
            val eased = 1 - (1 - part) * (1 - part)
            stroke.color = r.color
            stroke.alpha = ((1 - eased) * 255).toInt()
            stroke.strokeWidth = 3 * density
            canvas.drawCircle(r.x, r.y, 18 * density * (0.35f + 0.8f * eased), stroke)
        }
        if (ripples.isNotEmpty()) postInvalidateOnAnimation()
    }

    /** Fresh strokes, until the video shows them. */
    private fun drawInk(canvas: Canvas) {
        val strokes = fingers.pen?.echo(echoMs()) ?: return
        val left = transform.left * density
        val top = transform.top * density
        val w = transform.contentWidth * density
        val h = transform.contentHeight * density
        for (s in strokes) {
            stroke.color = s.style.color.toColorInt()
            stroke.alpha = if (s.style.highlighter) 102 else 255
            stroke.strokeWidth = maxOf(1f, (s.style.width * h).toFloat())
            val path = Path()
            s.points.forEachIndexed { i, p ->
                val x = (left + p.x * w).toFloat()
                val y = (top + p.y * h).toFloat()
                if (i == 0) path.moveTo(x, y)
                // A dot is a line to where it already is.
                if (i > 0 || s.points.size == 1) path.lineTo(x + if (s.points.size == 1) 0.01f else 0f, y)
            }
            canvas.drawPath(path, stroke)
        }
        if (strokes.isNotEmpty()) postInvalidateOnAnimation()
    }

    // --------------------------------------------------------- fingers and mouse

    @SuppressLint("ClickableViewAccessibility")
    override fun onTouchEvent(e: MotionEvent): Boolean {
        if (e.actionMasked == MotionEvent.ACTION_DOWN) requestFocus()
        if (e.isFromSource(InputDevice.SOURCE_MOUSE)) onMouse(e) else fingers.onTouch(e)
        return true
    }

    override fun onInterceptTouchEvent(e: MotionEvent) = true

    override fun onGenericMotionEvent(e: MotionEvent): Boolean {
        if (!e.isFromSource(InputDevice.SOURCE_CLASS_POINTER)) return false
        when (e.actionMasked) {
            MotionEvent.ACTION_HOVER_MOVE, MotionEvent.ACTION_HOVER_ENTER -> input.move(at(e).x, at(e).y)
            MotionEvent.ACTION_BUTTON_PRESS, MotionEvent.ACTION_BUTTON_RELEASE -> onMouse(e)
            MotionEvent.ACTION_SCROLL -> {
                val zoom = e.metaState and KeyEvent.META_CTRL_ON != 0 && !heldKeys.containsValue("ControlLeft") && !heldKeys.containsValue("ControlRight")
                val dy = e.getAxisValue(MotionEvent.AXIS_VSCROLL)
                if (zoom) transform.zoomAt((e.x / density).toDouble(), (e.y / density).toDouble(), Math.exp(dy * 0.25))
                else input.wheel((e.getAxisValue(MotionEvent.AXIS_HSCROLL) * NOTCH).toDouble(), (-dy * NOTCH).toDouble())
            }
            else -> return false
        }
        return true
    }

    private fun at(e: MotionEvent) = transform.toNorm((e.x / density).toDouble(), (e.y / density).toDouble())

    private fun onMouse(e: MotionEvent) {
        val at = at(e)
        if (e.actionMasked == MotionEvent.ACTION_MOVE) input.move(at.x, at.y)
        val over = e.actionMasked == MotionEvent.ACTION_UP || e.actionMasked == MotionEvent.ACTION_CANCEL
        val now = if (over) emptySet() else BUTTONS.filterKeys { e.buttonState and it != 0 }.values.toSet()
        for (b in buttons - now) input.button(b, false, at)
        for (b in now - buttons) input.button(b, true, at)
        buttons = now
    }

    // -------------------------------------------------------- hardware keyboard

    /** Sends keys as keys. False for those that are not for the computer, or that the text field has to turn into text. */
    fun onKey(e: KeyEvent, typing: Boolean, composing: Boolean, before: () -> Unit): Boolean {
        // Those of the on-screen keyboard belong to its text field.
        if (e.flags and KeyEvent.FLAG_SOFT_KEYBOARD != 0) return false
        val key = e.scanCode shl 16 or e.keyCode
        if (e.action == KeyEvent.ACTION_UP) {
            val code = heldKeys.remove(key) ?: return false
            if (!KeyMap.isModifier(code)) keyRepeat.removeCallbacksAndMessages(null)
            if (code !in heldKeys.values) input.key(code, false)
            return true
        }
        val code = KeyMap.codeOf(e.scanCode, e.keyCode) ?: return false
        if (!input.enabled || !KeyMap.isPhysicalKey(code, e.isCtrlPressed, e.isMetaPressed, composing, typing)) return false
        // The system repeats at its own pace; Windows expects a steady one.
        if (e.repeatCount > 0) return true
        before()
        heldKeys[key] = code
        input.key(code, true)
        if (!KeyMap.isModifier(code)) repeat(code, FIRST_REPEAT_MS)
        return true
    }

    private fun repeat(code: String, ms: Long) {
        keyRepeat.removeCallbacksAndMessages(null)
        keyRepeat.postDelayed({
            input.key(code, true)
            repeat(code, REPEAT_MS)
        }, ms)
    }

    private companion object {
        const val RIPPLE_MS = 350L
        const val FIRST_REPEAT_MS = 400L
        const val REPEAT_MS = 40L
        /** What one step of a wheel is worth on Windows. */
        const val NOTCH = 120
        /** How far the cursor goes at once, in pixels of the computer. */
        const val STEP = 40.0
        val BUTTONS = mapOf(
            MotionEvent.BUTTON_PRIMARY to MouseButton.LEFT, MotionEvent.BUTTON_SECONDARY to MouseButton.RIGHT, MotionEvent.BUTTON_TERTIARY to MouseButton.MIDDLE,
        )
    }
}
