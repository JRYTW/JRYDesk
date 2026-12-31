package app.jrydesk.android.host

import android.content.Context
import android.hardware.display.DisplayManager
import android.hardware.display.VirtualDisplay
import android.media.projection.MediaProjection
import android.os.Handler
import android.os.Looper
import android.view.Surface
import org.webrtc.EglBase
import org.webrtc.SurfaceTextureHelper
import org.webrtc.VideoFrame
import org.webrtc.VideoSource

/** The screen of this phone as pictures for WebRTC. Costs nothing while nobody looks. */
class ScreenSource(context: Context, private val projection: MediaProjection, egl: EglBase.Context, private val video: VideoSource, onStop: () -> Unit) {
    private val density = context.resources.configuration.densityDpi
    private val helper = SurfaceTextureHelper.create("screen", egl)
    private val main = Handler(Looper.getMainLooper())
    private val surface = Surface(helper.surfaceTexture)
    private var virtual: VirtualDisplay? = null
    private var size = 0 to 0
    private var watched = false
    private val callback = object : MediaProjection.Callback() {
        override fun onStop() = onStop()
    }

    /** Only on the thread of the helper. */
    private var sentAt = 0L
    private val repeat = object : Runnable {
        /** A screen that stands still sends nothing, but somebody new needs a picture, and a blurred one gets sharp. */
        override fun run() {
            // Not by keeping the last picture: the next one only comes when this one has been given back.
            if (System.nanoTime() - sentAt > STILL_NS) helper.forceFrame()
            helper.handler.postDelayed(this, STILL_MS)
        }
    }

    init {
        projection.registerCallback(callback, main)
        video.capturerObserver.onCapturerStarted(true)
        helper.startListening { frame ->
            sentAt = System.nanoTime()
            video.capturerObserver.onFrameCaptured(VideoFrame(frame.buffer, 0, sentAt))
        }
    }

    /** `width` and `height` as the display is held now. */
    fun show(width: Int, height: Int) {
        // Some encoders refuse odd sizes, and few phones encode more than this fluently.
        val scale = minOf(1.0, MAX_SIDE.toDouble() / maxOf(width, height))
        val new = (width * scale).toInt() / 16 * 16 to (height * scale).toInt() / 2 * 2
        if (new == size && watched) return
        size = new
        watched = true
        helper.setTextureSize(size.first, size.second)
        val v = virtual
        if (v == null) {
            virtual = projection.createVirtualDisplay("JRYDesk", size.first, size.second, density, DisplayManager.VIRTUAL_DISPLAY_FLAG_AUTO_MIRROR, surface, null, main)
        } else {
            v.resize(size.first, size.second, density)
            v.surface = surface
        }
        helper.handler.removeCallbacks(repeat)
        helper.handler.postDelayed(repeat, STILL_MS)
    }

    fun rest() {
        watched = false
        virtual?.surface = null
        helper.handler.removeCallbacks(repeat)
    }

    fun close() {
        rest()
        projection.unregisterCallback(callback)
        virtual?.release()
        projection.stop()
        helper.stopListening()
        helper.handler.post {
            surface.release()
            helper.dispose()
        }
        video.capturerObserver.onCapturerStopped()
    }

    private companion object {
        const val MAX_SIDE = 1920
        const val STILL_MS = 250L
        const val STILL_NS = 200_000_000L
    }
}
