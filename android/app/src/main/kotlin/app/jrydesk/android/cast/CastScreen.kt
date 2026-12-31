package app.jrydesk.android.cast

import android.annotation.SuppressLint
import android.graphics.Point
import android.hardware.display.DisplayManager
import android.hardware.display.VirtualDisplay
import android.media.AudioAttributes
import android.media.AudioFormat
import android.media.AudioPlaybackCaptureConfiguration
import android.media.AudioRecord
import android.media.MediaCodec
import android.media.MediaCodecInfo
import android.media.MediaFormat
import android.media.projection.MediaProjection
import android.os.Build
import android.os.Bundle
import android.os.Handler
import android.os.HandlerThread
import android.view.Surface
import app.jrydesk.core.CastLine
import java.io.IOException
import kotlin.concurrent.thread

/** Turns the screen of the phone, and what it plays, into what the computer shows. */
class CastScreen(private val projection: MediaProjection, private val line: CastLine, private val density: Int, private val sound: Boolean, private val onStop: () -> Unit) {
    private val worker = HandlerThread("cast").apply { start() }
    private val handler = Handler(worker.looper)
    private var codec: MediaCodec? = null
    private var virtual: VirtualDisplay? = null
    private var size = Point()
    /** SPS and PPS; the computer may start with any whole picture. */
    private var head = ByteArray(0)
    @Volatile private var over = false
    private val callback = object : MediaProjection.Callback() {
        override fun onStop() = this@CastScreen.onStop()
    }

    init {
        projection.registerCallback(callback, handler)
        if (sound && Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) thread(name = "cast sound", priority = Thread.MAX_PRIORITY) { listen() }
    }

    private var side = MAX_SIDE
    private var screen = Point()
    /** Since when all pictures have come out of the encoder too late. */
    private var late = 0L

    /** As the phone is held now. */
    fun show(screen: Point) = handler.post { fit(screen) }

    private fun fit(screen: Point) {
        if (over) return
        this.screen = screen
        val scale = minOf(1.0, side.toDouble() / maxOf(screen.x, screen.y))
        val now = Point((screen.x * scale).toInt() / 16 * 16, (screen.y * scale).toInt() / 16 * 16)
        if (now == size) return
        size = now
        try {
            start(now)
        } catch (_: IOException) {
            onStop()
        } catch (_: IllegalStateException) {
            // Refused by this very encoder.
            onStop()
        }
    }

    fun key() = handler.post { codec?.let(::askKey) }

    private fun askKey(c: MediaCodec) {
        try {
            c.setParameters(Bundle().apply { putInt(MediaCodec.PARAMETER_KEY_REQUEST_SYNC_FRAME, 0) })
        } catch (_: IllegalStateException) {
            // It is just being replaced.
        }
    }

    private fun start(s: Point) {
        val old = codec
        late = System.nanoTime() / 1000
        val next = MediaCodec.createEncoderByType(MediaFormat.MIMETYPE_VIDEO_AVC)
        next.setCallback(Output(), handler)
        next.configure(format(s, next), null, null, MediaCodec.CONFIGURE_FLAG_ENCODE)
        val surface = next.createInputSurface()
        line.config(s.x, s.y, if (sound) RATE else null, 2)
        next.start()
        codec = next
        val v = virtual
        // One projection may show only one display, so that one goes on with the new encoder.
        if (v == null) virtual = projection.createVirtualDisplay("JRYDesk", s.x, s.y, density, DisplayManager.VIRTUAL_DISPLAY_FLAG_AUTO_MIRROR, surface, null, handler)
        else {
            v.resize(s.x, s.y, density)
            v.surface = surface
        }
        this.surface?.release()
        this.surface = surface
        old?.release()
    }

    private var surface: Surface? = null

    private fun format(s: Point, c: MediaCodec) = MediaFormat.createVideoFormat(MediaFormat.MIMETYPE_VIDEO_AVC, s.x, s.y).apply {
        val can = c.codecInfo.getCapabilitiesForType(MediaFormat.MIMETYPE_VIDEO_AVC)
        setInteger(MediaFormat.KEY_COLOR_FORMAT, MediaCodecInfo.CodecCapabilities.COLOR_FormatSurface)
        setInteger(MediaFormat.KEY_BIT_RATE, (s.x * s.y * BITS).toInt())
        setInteger(MediaFormat.KEY_FRAME_RATE, 60)
        setInteger(MediaFormat.KEY_I_FRAME_INTERVAL, 10)
        setInteger(MediaFormat.KEY_PRIORITY, 0)
        // A screen that stands still gets sharp.
        setLong(MediaFormat.KEY_REPEAT_PREVIOUS_FRAME_AFTER, 100_000)
        if (can.encoderCapabilities?.isBitrateModeSupported(MediaCodecInfo.EncoderCapabilities.BITRATE_MODE_CBR) == true) setInteger(MediaFormat.KEY_BITRATE_MODE, MediaCodecInfo.EncoderCapabilities.BITRATE_MODE_CBR)
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) setInteger(MediaFormat.KEY_MAX_B_FRAMES, 0)
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R && can.isFeatureSupported(MediaCodecInfo.CodecCapabilities.FEATURE_LowLatency)) setInteger(MediaFormat.KEY_LOW_LATENCY, 1)
    }

    private inner class Output : MediaCodec.Callback() {
        override fun onInputBufferAvailable(c: MediaCodec, index: Int) = Unit
        override fun onOutputFormatChanged(c: MediaCodec, format: MediaFormat) = Unit
        override fun onError(c: MediaCodec, e: MediaCodec.CodecException) {
            if (c === codec) onStop()
        }

        override fun onOutputBufferAvailable(c: MediaCodec, index: Int, info: MediaCodec.BufferInfo) {
            if (c !== codec) return
            val data = try {
                ByteArray(info.size).also {
                    c.getOutputBuffer(index)!!.run {
                        position(info.offset)
                        get(it)
                    }
                    c.releaseOutputBuffer(index, false)
                }
            } catch (_: IllegalStateException) {
                return
            }
            if (info.flags and MediaCodec.BUFFER_FLAG_CODEC_CONFIG != 0) {
                head = data
                return
            }
            if (data.isEmpty()) return
            // An encoder that cannot keep up falls further behind with every picture: smaller ones are better than old ones.
            val now = System.nanoTime() / 1000
            if (now - info.presentationTimeUs !in LATE_US..MAX_US) late = now
            if (now - late > PATIENCE_US && side > LEAST_SIDE) {
                side = side * 2 / 3
                handler.post { fit(screen) }
            }
            val whole = info.flags and MediaCodec.BUFFER_FLAG_KEY_FRAME != 0
            if (!line.video(whole, info.presentationTimeUs, if (whole) head + data else data)) askKeySoon(c)
        }
    }

    private var askedAt = 0L
    private fun askKeySoon(c: MediaCodec) {
        val now = System.nanoTime()
        if (now - askedAt < 200_000_000) return
        askedAt = now
        askKey(c)
    }

    /** The microphone stays off: this is only what other apps play, and only when they let others hear it. */
    @SuppressLint("NewApi", "MissingPermission")
    private fun listen() {
        val what = AudioPlaybackCaptureConfiguration.Builder(projection).addMatchingUsage(AudioAttributes.USAGE_MEDIA).addMatchingUsage(AudioAttributes.USAGE_GAME).addMatchingUsage(AudioAttributes.USAGE_UNKNOWN).build()
        val format = AudioFormat.Builder().setEncoding(AudioFormat.ENCODING_PCM_16BIT).setSampleRate(RATE).setChannelMask(AudioFormat.CHANNEL_IN_STEREO).build()
        val record = try {
            AudioRecord.Builder().setAudioFormat(format).setBufferSizeInBytes(maxOf(PIECE * 4, AudioRecord.getMinBufferSize(RATE, AudioFormat.CHANNEL_IN_STEREO, AudioFormat.ENCODING_PCM_16BIT))).setAudioPlaybackCaptureConfig(what).build()
        } catch (_: UnsupportedOperationException) {
            return
        } catch (_: SecurityException) {
            return
        }
        try {
            record.startRecording()
            val piece = ByteArray(PIECE)
            while (!over) {
                val n = record.read(piece, 0, PIECE)
                if (n < 0) break
                // Silence is not worth the way.
                if (n > 0 && (0 until n).any { piece[it] != 0.toByte() }) line.sound(System.nanoTime() / 1000, piece, n)
            }
        } catch (_: IllegalStateException) {
            // Another app has the sound; the picture goes on.
        } finally {
            record.release()
        }
    }

    fun close() {
        if (over) return
        over = true
        handler.post {
            projection.unregisterCallback(callback)
            virtual?.release()
            projection.stop()
            codec?.release()
            codec = null
            surface?.release()
            worker.quitSafely()
        }
    }

    private companion object {
        const val MAX_SIDE = 1920
        const val LEAST_SIDE = 900
        const val LATE_US = 150_000L
        const val PATIENCE_US = 1_200_000L
        /** Later than that: the clock of the encoder is another one. */
        const val MAX_US = 10_000_000L
        const val RATE = 48_000
        /** 10 ms. */
        const val PIECE = RATE / 100 * 4
        /** For each point of the picture: about 9 Mbit/s for a usual phone. */
        const val BITS = 5.5
    }
}
