package app.jrydesk.android.link

import android.graphics.Matrix
import android.opengl.GLES20
import android.os.Handler
import android.os.HandlerThread
import android.util.Log
import android.view.Surface
import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicBoolean
import java.util.concurrent.atomic.AtomicReference
import org.webrtc.EglBase
import org.webrtc.GlRectDrawer
import org.webrtc.GlTextureFrameBuffer
import org.webrtc.GlUtil
import org.webrtc.RendererCommon
import org.webrtc.VideoFrame
import org.webrtc.VideoFrameDrawer
import org.webrtc.VideoSink

/** Where the picture goes, in pixels from the upper left corner of the surface. It may reach far beyond the surface. */
data class PicturePlace(val left: Float, val top: Float, val width: Float, val height: Float)

/**
 * Keeps the newest frame as a texture, and draws it on a surface whenever it is asked to. The frame itself goes back at
 * once, because the decoder cannot go on while somebody holds it. Everything here runs on a thread of its own.
 */
abstract class FramePainter(name: String, private val shared: EglBase.Context, private val config: IntArray) : VideoSink {
    private val thread = HandlerThread(name).apply { start() }
    protected val handler = Handler(thread.looper)
    private val pending = AtomicReference<VideoFrame>()
    private var egl: EglBase? = null
    private var gone = false
    private var surface: Surface? = null
    /** A drawer keeps the shader of one kind of texture only, so each kind has its own. */
    private val taking by lazy { GlRectDrawer() }
    private val drawer by lazy { GlRectDrawer() }
    private val frames by lazy { VideoFrameDrawer() }
    private var texture: GlTextureFrameBuffer? = null
    protected val pictureWidth get() = texture?.width ?: 0
    protected val pictureHeight get() = texture?.height ?: 0

    /** A new frame is in the texture. */
    protected abstract fun arrived()

    override fun onFrame(frame: VideoFrame) {
        frame.retain()
        // Of two frames that wait, only the newer one matters.
        val late = pending.getAndSet(frame)
        if (late != null) late.release() else if (!handler.post(::take)) pending.getAndSet(null)?.release()
    }

    private fun take() {
        val frame = pending.getAndSet(null) ?: return
        try {
            if (gone) return
            keep(frame.rotatedWidth, frame.rotatedHeight) { frames.drawFrame(frame, taking, null, 0, 0, frame.rotatedWidth, frame.rotatedHeight) }
        } catch (e: RuntimeException) {
            // One frame that the graphics chip refuses is no reason to end the app; the next one follows.
            Log.w("JRYDesk", "frame", e)
            return
        } finally {
            frame.release()
        }
        arrived()
    }

    private fun keep(width: Int, height: Int, paint: () -> Unit) {
        context().makeCurrent()
        val kept = texture ?: GlTextureFrameBuffer(GLES20.GL_RGBA).also { texture = it }
        kept.setSize(width, height)
        GLES20.glBindFramebuffer(GLES20.GL_FRAMEBUFFER, kept.frameBufferId)
        paint()
        GLES20.glBindFramebuffer(GLES20.GL_FRAMEBUFFER, 0)
        GlUtil.checkNoGLES2Error("frame")
    }

    /** Gives a new painter the picture that is here: a computer whose screen stands still sends no other for a while. */
    fun lend(other: FramePainter) {
        handler.post {
            val picture = texture
            if (gone || picture == null) return@post
            context().makeCurrent()
            GLES20.glFinish()
            // The texture has to stay as it is until the other one has copied it, or found that it comes too late for that.
            val decided = AtomicBoolean()
            val done = CountDownLatch(1)
            val asked = other.handler.post {
                try {
                    if (decided.compareAndSet(false, true)) other.borrow(picture)
                } finally {
                    done.countDown()
                }
            }
            if (asked && !done.await(LEND_MS, TimeUnit.MILLISECONDS) && !decided.compareAndSet(false, true)) done.await()
        }
    }

    private fun borrow(from: GlTextureFrameBuffer) {
        if (gone || texture != null) return
        keep(from.width, from.height) {
            drawer.drawRgb(from.textureId, RendererCommon.convertMatrixFromAndroidGraphicsMatrix(Matrix()), from.width, from.height, 0, 0, from.width, from.height)
        }
        arrived()
    }

    private fun context() = egl ?: EglBase.create(shared, config).also {
        it.createDummyPbufferSurface()
        egl = it
    }

    /** Waits when the surface goes, because it must not be used afterwards. */
    fun setSurface(next: Surface?) {
        val done = CountDownLatch(1)
        handler.post {
            if (!gone && surface !== next) {
                val egl = context()
                egl.releaseSurface()
                val ready = next != null && next.isValid && try {
                    egl.createSurface(next)
                    true
                } catch (_: RuntimeException) {
                    // It went while this was waiting for its turn.
                    false
                }
                if (!ready) egl.createDummyPbufferSurface()
                egl.makeCurrent()
                surface = next.takeIf { ready }
                attached()
            }
            done.countDown()
        }
        if (next == null) done.await(1, TimeUnit.SECONDS)
    }

    protected open fun attached() = Unit

    /** `timeNs` is for encoders; 0 leaves the time to the system. */
    protected fun draw(place: PicturePlace, red: Float, green: Float, blue: Float, timeNs: Long = 0) {
        val egl = egl ?: return
        if (surface == null) return
        val picture = texture
        val w = egl.surfaceWidth()
        val h = egl.surfaceHeight()
        GLES20.glClearColor(red, green, blue, 1f)
        GLES20.glClear(GLES20.GL_COLOR_BUFFER_BIT)
        // Only the visible part is drawn: a viewport as large as the zoomed picture is more than some phones can do.
        val left = place.left.coerceIn(0f, w.toFloat()).toInt()
        val right = (place.left + place.width).coerceIn(0f, w.toFloat()).toInt()
        val top = place.top.coerceIn(0f, h.toFloat()).toInt()
        val bottom = (place.top + place.height).coerceIn(0f, h.toFloat()).toInt()
        if (picture != null && right > left && bottom > top) {
            val part = Matrix()
            // Textures count upwards.
            part.preTranslate((left - place.left) / place.width, 1 - (bottom - place.top) / place.height)
            part.preScale((right - left) / place.width, (bottom - top) / place.height)
            drawer.drawRgb(
                picture.textureId, RendererCommon.convertMatrixFromAndroidGraphicsMatrix(part), picture.width, picture.height,
                left, h - bottom, right - left, bottom - top,
            )
        }
        if (timeNs == 0L) egl.swapBuffers() else egl.swapBuffers(timeNs)
    }

    /** Returns at once; nothing is drawn afterwards. */
    fun release() {
        handler.post {
            gone = true
            pending.getAndSet(null)?.release()
            released()
            egl?.let {
                it.makeCurrent()
                texture?.release()
                frames.release()
                taking.release()
                drawer.release()
                it.release()
            }
            egl = null
            thread.quitSafely()
        }
    }

    protected open fun released() = Unit

    private companion object {
        /** A phone that is busy may take a while to open the next screen. */
        const val LEND_MS = 3000L
    }
}
