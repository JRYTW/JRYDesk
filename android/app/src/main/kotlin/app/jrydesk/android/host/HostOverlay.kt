package app.jrydesk.android.host

import android.view.KeyEvent
import android.accessibilityservice.AccessibilityService
import android.annotation.SuppressLint
import android.content.res.Configuration
import android.graphics.PixelFormat
import android.graphics.Typeface
import android.graphics.drawable.GradientDrawable
import android.graphics.drawable.RippleDrawable
import android.content.res.ColorStateList
import android.os.Build
import android.text.TextUtils
import android.view.Gravity
import android.view.MotionEvent
import android.view.View
import android.view.ViewGroup
import android.view.WindowManager
import android.widget.LinearLayout
import android.widget.TextView
import app.jrydesk.android.app
import app.jrydesk.core.LookColors
import app.jrydesk.core.SessionLevel
import app.jrydesk.core.Theme
import app.jrydesk.core.host.HostState
import app.jrydesk.core.host.Way
import app.jrydesk.core.t
import kotlin.math.abs

/** Above all apps: who controls this phone, with the way to end it, and the question whether somebody may. In the colours of the app. */
class HostOverlay(private val service: AccessibilityService, private val windows: WindowManager) {
    private var pill: View? = null
    private var card: View? = null
    private var shown = ""
    private var pillY = 0

    private val look: LookColors
        get() = service.app.model.store.prefs.value.look.let {
            it.colors(when (it.theme) {
                Theme.LIGHT -> false
                Theme.DARK -> true
                Theme.SYSTEM -> service.resources.configuration.uiMode and Configuration.UI_MODE_NIGHT_MASK == Configuration.UI_MODE_NIGHT_YES
            })
        }

    private val tv get() = service.app.model.tv.value

    private fun dp(v: Number) = (v.toFloat() * service.resources.displayMetrics.density + 0.5f).toInt()

    /** `inApp`: the app itself is in front and asks there. */
    fun show(s: HostState, inApp: Boolean) {
        val knock = s.knock?.takeIf { !inApp }
        val names = s.guests.joinToString("、") { it.name }
        val now = "${knock?.id}|$names|${look.accent}|${look.surface}"
        if (now == shown) return
        shown = now
        hide()
        if (names.isNotEmpty()) pill = pill(names).also { windows.addView(it, place(Gravity.TOP or Gravity.END, ViewGroup.LayoutParams.WRAP_CONTENT).apply { y = if (pillY > 0) pillY else dp(96); x = dp(8) }) }
        if (knock != null) card = card(knock.name, s.levels.getValue(Way.PROMPT)).also { windows.addView(it, place(Gravity.CENTER, minOf(dp(340), service.resources.displayMetrics.widthPixels - dp(40))).apply {
            // Without fingers the arrow keys have to get to it.
            if (tv) flags = flags and WindowManager.LayoutParams.FLAG_NOT_FOCUSABLE.inv()
        }) }
    }

    fun close() {
        shown = ""
        hide()
    }

    private fun hide() {
        listOfNotNull(pill, card).forEach(windows::removeView)
        pill = null
        card = null
    }

    private fun place(where: Int, width: Int) = WindowManager.LayoutParams(
        width, ViewGroup.LayoutParams.WRAP_CONTENT, WindowManager.LayoutParams.TYPE_ACCESSIBILITY_OVERLAY,
        WindowManager.LayoutParams.FLAG_NOT_FOCUSABLE or WindowManager.LayoutParams.FLAG_NOT_TOUCH_MODAL or WindowManager.LayoutParams.FLAG_LAYOUT_IN_SCREEN, PixelFormat.TRANSLUCENT,
    ).apply { gravity = where }

    private fun paper(fill: Int, radius: Int, line: Int? = null) = GradientDrawable().apply {
        setColor(fill)
        cornerRadius = dp(radius).toFloat()
        if (line != null) setStroke(dp(1), line)
    }

    private fun text(what: String, size: Float, colour: Int, bold: Boolean = false) = TextView(service).apply {
        text = what
        textSize = size
        setTextColor(colour)
        if (bold) typeface = Typeface.create("sans-serif-medium", Typeface.NORMAL)
    }

    private fun button(what: String, fill: Int, ink: Int, radius: Int = 14, tap: () -> Unit) = text(what, 15f, ink, true).apply {
        gravity = Gravity.CENTER
        minHeight = dp(46)
        setPadding(dp(14), 0, dp(14), 0)
        background = RippleDrawable(ColorStateList.valueOf(ink and 0xFFFFFF or 0x33000000), paper(fill, radius), null)
        setOnClickListener { tap() }
        if (tv) setOnFocusChangeListener { v, on -> v.foreground = if (on) paper(0, radius).apply { setStroke(dp(3), look.ink.toInt()) } else null }
    }

    @SuppressLint("ClickableViewAccessibility")
    private fun pill(names: String): View {
        val c = look
        val row = LinearLayout(service).apply {
            gravity = Gravity.CENTER_VERTICAL
            setPadding(dp(14), dp(4), dp(4), dp(4))
            background = paper(c.surface.toInt(), 24, c.edge.toInt())
            elevation = dp(6).toFloat()
        }
        row.addView(text(names, 13f, c.ink.toInt(), true).apply {
            maxLines = 1
            maxWidth = dp(150)
            ellipsize = TextUtils.TruncateAt.END
            setPadding(0, 0, dp(10), 0)
        })
        row.addView(button(t("中斷"), c.dangerBackground.toInt(), c.danger.toInt(), 18) { service.app.model.host.stop() }.apply { minHeight = dp(36); textSize = 13f; isFocusable = false })
        // Out of the way, if it covers something.
        var from = 0f
        var start = 0
        row.setOnTouchListener { v, e ->
            val p = v.layoutParams as WindowManager.LayoutParams
            when (e.action) {
                MotionEvent.ACTION_DOWN -> { from = e.rawY; start = p.y }
                MotionEvent.ACTION_MOVE -> if (abs(e.rawY - from) > dp(4)) {
                    p.y = (start + e.rawY - from).toInt().coerceIn(dp(30), service.resources.displayMetrics.heightPixels - dp(80))
                    pillY = p.y
                    windows.updateViewLayout(v, p)
                }
            }
            true
        }
        return row
    }

    private fun card(name: String, usual: SessionLevel): View {
        val c = look
        val host = service.app.model.host
        val all = object : LinearLayout(service) {
            override fun dispatchKeyEvent(e: KeyEvent): Boolean {
                if (e.keyCode != KeyEvent.KEYCODE_BACK) return super.dispatchKeyEvent(e)
                if (e.action == KeyEvent.ACTION_UP) host.answer(false)
                return true
            }
        }.apply {
            orientation = LinearLayout.VERTICAL
            setPadding(dp(20), dp(20), dp(20), dp(16))
            background = paper(c.surface.toInt(), 24, c.edge.toInt())
            elevation = dp(16).toFloat()
        }
        fun row(vararg views: View) = LinearLayout(service).also { r ->
            views.forEachIndexed { i, v -> r.addView(v, LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f).apply { if (i > 0) marginStart = dp(10) }) }
        }
        fun add(v: View, top: Int) = all.addView(v, LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT).apply { topMargin = dp(top) })
        add(text(name, 19f, c.ink.toInt(), true).apply { maxLines = 3; ellipsize = TextUtils.TruncateAt.END }, 0)
        add(text(t("想要連線"), 14f, c.muted.toInt()), 4)
        var level = usual
        val may = text("", 13f, c.muted.toInt())
        val choices = levels().map { (l, name) -> l to button(name, 0, c.ink.toInt(), 10) {}.apply { textSize = 13f; minHeight = dp(40); setPadding(dp(4), 0, dp(4), 0); maxLines = 2 } }
        fun choose(to: SessionLevel) {
            level = to
            may.text = levelText(to, true, tv)
            for ((l, b) in choices) {
                b.isSelected = l == to
                b.background = paper(if (l == to) c.accent.toInt() else c.raise.toInt(), 10)
                b.setTextColor(if (l == to) c.onAccent.toInt() else c.ink.toInt())
            }
        }
        for ((l, b) in choices) b.setOnClickListener { choose(l) }
        choose(usual)
        add(row(*choices.map { it.second }.toTypedArray()), 16)
        add(may, 8)
        add(row(button(t("拒絕"), c.raise.toInt(), c.ink.toInt()) { host.answer(false) }.apply { if (tv) post { requestFocus() } }, button(t("允許"), c.accent.toInt(), c.onAccent.toInt()) { host.answer(true, level = level) }), 18)
        val times = LinearLayout(service).apply { orientation = LinearLayout.VERTICAL; visibility = View.GONE }
        for (pair in BLOCK_TIMES.chunked(2)) times.addView(row(*pair.map { (label, ms) -> button(t(label), c.raise.toInt(), c.ink.toInt()) { host.answer(false, ms) } }.toTypedArray()), LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT).apply { topMargin = dp(8) })
        val open = text(t("封鎖這台裝置"), 14f, c.danger.toInt(), true).apply {
            gravity = Gravity.CENTER
            minHeight = dp(44)
        }
        if (tv) open.setOnFocusChangeListener { v, on -> v.foreground = if (on) paper(0, 14).apply { setStroke(dp(3), c.ink.toInt()) } else null }
        open.setOnClickListener {
            open.text = t("封鎖多久？")
            times.visibility = View.VISIBLE
        }
        add(open, 6)
        add(times, 0)
        return all
    }
}
