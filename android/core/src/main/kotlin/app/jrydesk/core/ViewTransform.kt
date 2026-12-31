package app.jrydesk.core

import kotlin.math.abs
import kotlin.math.max
import kotlin.math.min

data class Insets(val top: Double = 0.0, val right: Double = 0.0, val bottom: Double = 0.0, val left: Double = 0.0)

/** Unlike coerceIn, this allows bounds that crossed over; the upper one then wins. */
internal fun clamp(v: Double, lo: Double, hi: Double): Double = min(hi, max(lo, v))

/** Maps between stage points and the remote display, through letterboxing, zoom and pan. */
class ViewTransform {
    var width = 0.0
        private set
    var height = 0.0
        private set
    var videoWidth = 0.0
        private set
    var videoHeight = 0.0
        private set
    var zoom = 1.0
        private set
    var left = 0.0
        private set
    var top = 0.0
        private set
    var onChange: (() -> Unit)? = null
    private var safe = Insets()
    private var keyboard = 0.0

    /** Scale at zoom 1. The keyboard does not shrink the picture; it only limits what is visible. */
    val fit: Double
        get() {
            if (videoWidth <= 0 || videoHeight <= 0 || width <= 0 || height <= 0) return 0.0
            return max(0.0, min((width - safe.left - safe.right) / videoWidth, (height - safe.top - safe.bottom) / videoHeight))
        }
    val contentWidth: Double get() = videoWidth * fit * zoom
    val contentHeight: Double get() = videoHeight * fit * zoom

    private class Area(val x0: Double, val x1: Double, val y0: Double, val y1: Double)
    private val area get() = Area(safe.left, width - safe.right, safe.top, height - max(safe.bottom, keyboard))

    /** True when part of the picture is out of sight, so dragging should pan. */
    val pannable: Boolean
        get() = area.let { contentWidth > it.x1 - it.x0 + 1 || contentHeight > it.y1 - it.y0 + 1 }

    fun setStage(width: Double, height: Double, safe: Insets, keyboard: Double) {
        val centre = if (fit > 0) toNorm(this.width / 2, this.height / 2) else null
        val resized = width != this.width || height != this.height
        this.width = width
        this.height = height
        this.safe = safe
        this.keyboard = keyboard
        if (resized && centre != null) {
            left = width / 2 - centre.x * contentWidth
            top = height / 2 - centre.y * contentHeight
        }
        settle()
    }

    fun setVideo(width: Double, height: Double) {
        if (width <= 0 || height <= 0 || width == videoWidth && height == videoHeight) return
        val aspect = if (videoHeight > 0) videoWidth / videoHeight else 0.0
        videoWidth = width
        videoHeight = height
        // The encoder changes resolution under load; only another shape means another display.
        if (abs(aspect - width / height) > 0.02) zoom = 1.0
        settle()
    }

    /** Stage point to 0..1 of the remote display, clamped to its edges. */
    fun toNorm(x: Double, y: Double): NormPoint {
        val w = contentWidth
        val h = contentHeight
        if (w <= 0 || h <= 0) return NormPoint(0.0, 0.0)
        return NormPoint(clamp((x - left) / w, 0.0, 1.0), clamp((y - top) / h, 0.0, 1.0))
    }

    /** Whether a stage point is on the picture, give or take `margin`. */
    fun contains(x: Double, y: Double, margin: Double = 0.0): Boolean =
        fit > 0 && x >= left - margin && y >= top - margin && x <= left + contentWidth + margin && y <= top + contentHeight + margin

    fun zoomAt(x: Double, y: Double, factor: Double) {
        val next = clamp(zoom * factor, MIN_ZOOM, MAX_ZOOM)
        val k = next / zoom
        zoom = next
        left = x - (x - left) * k
        top = y - (y - top) * k
        settle()
    }

    fun panBy(dx: Double, dy: Double) {
        left += dx
        top += dy
        settle()
    }

    data class Place(val zoom: Double, val left: Double, val top: Double)

    val place: Place get() = Place(zoom, left, top)

    fun restore(p: Place) {
        zoom = p.zoom
        left = p.left
        top = p.top
        settle()
    }

    /** Pans as little as needed to keep a remote point away from the edges of the visible area. */
    fun reveal(nx: Double, ny: Double) {
        if (!pannable) return
        val a = area
        val mx = (a.x1 - a.x0) * 0.2
        val my = (a.y1 - a.y0) * 0.2
        val px = left + nx * contentWidth
        val py = top + ny * contentHeight
        val dx = clamp(px, a.x0 + mx, a.x1 - mx) - px
        val dy = clamp(py, a.y0 + my, a.y1 - my) - py
        if (dx != 0.0 || dy != 0.0) panBy(dx, dy)
    }

    private fun settle() {
        val a = area
        left = settled(left, contentWidth, a.x0, a.x1)
        top = settled(top, contentHeight, a.y0, a.y1)
        onChange?.invoke()
    }

    private fun settled(pos: Double, size: Double, lo: Double, hi: Double): Double {
        val room = hi - lo
        return if (size <= room) lo + (room - size) / 2 else clamp(pos, hi - size, lo)
    }

    companion object {
        const val MIN_ZOOM = 1.0
        const val MAX_ZOOM = 6.0
    }
}
