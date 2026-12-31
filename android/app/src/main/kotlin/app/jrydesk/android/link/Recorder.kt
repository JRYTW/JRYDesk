package app.jrydesk.android.link

import android.media.MediaCodec
import android.media.MediaCodecInfo
import android.media.MediaFormat
import android.media.MediaMuxer
import android.os.Build
import android.os.ParcelFileDescriptor
import app.jrydesk.core.Recording
import java.io.FileDescriptor
import java.io.IOException
import java.nio.ByteBuffer
import kotlin.math.max
import kotlin.math.min
import kotlin.math.roundToInt
import kotlinx.coroutines.CompletableDeferred
import org.webrtc.EglBase
import org.webrtc.audio.JavaAudioDeviceModule.AudioSamples

/**
 * Records what the computer shows and plays into an MP4 file. The picture has one size for the whole recording, because
 * the video changes its own with the network and with every switch of the display, which players cannot cope with.
 */
class Recorder private constructor(
    private val links: AppLinks, private val file: FileDescriptor, private val width: Int, private val height: Int, sound: Boolean,
    /** Called once, on the thread of the recorder, when it cannot go on. */
    private val failed: () -> Unit,
) : FramePainter("recorder", links.egl.eglBaseContext, EglBase.CONFIG_RECORDABLE), Recording {
    private class Track(val codec: MediaCodec) {
        var index = -1
        val format get() = codec.outputFormat
    }

    private class Sample(val track: Track, val data: ByteBuffer, val info: MediaCodec.BufferInfo)

    private val video = Track(MediaCodec.createEncoderByType(VIDEO))
    private val audio = if (sound) Track(MediaCodec.createEncoderByType(SOUND)) else null
    private var muxer: MediaMuxer? = null
    private var muxing = false
    /** Encoded before both formats were known. */
    private val early = ArrayList<Sample>()
    private val startedAt = System.nanoTime()
    private var drawnAt = 0L
    /** Frames of sound that were handed to the encoder. */
    private var heard = 0L
    private var broken = false
    private val ended = CompletableDeferred<Boolean>()
    private val elapsedUs get() = (System.nanoTime() - startedAt) / 1000

    /** Android 7 only takes a path. */
    private fun open() = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) MediaMuxer(file, MediaMuxer.OutputFormat.MUXER_OUTPUT_MPEG_4)
    else ParcelFileDescriptor.dup(file).use { MediaMuxer("/proc/self/fd/${it.fd}", MediaMuxer.OutputFormat.MUXER_OUTPUT_MPEG_4) }

    private fun start() {
        muxer = open()
        video.codec.configure(
            MediaFormat.createVideoFormat(VIDEO, width, height).apply {
                setInteger(MediaFormat.KEY_COLOR_FORMAT, MediaCodecInfo.CodecCapabilities.COLOR_FormatSurface)
                setInteger(MediaFormat.KEY_BIT_RATE, max(1_500_000, width * height * 3))
                setInteger(MediaFormat.KEY_FRAME_RATE, FPS)
                setInteger(MediaFormat.KEY_I_FRAME_INTERVAL, 2)
            },
            null, null, MediaCodec.CONFIGURE_FLAG_ENCODE,
        )
        val surface = video.codec.createInputSurface()
        video.codec.start()
        audio?.codec?.run {
            configure(
                MediaFormat.createAudioFormat(SOUND, RATE, 2).apply {
                    setInteger(MediaFormat.KEY_AAC_PROFILE, MediaCodecInfo.CodecProfileLevel.AACObjectLC)
                    setInteger(MediaFormat.KEY_BIT_RATE, 128_000)
                    setInteger(MediaFormat.KEY_MAX_INPUT_SIZE, 16 * 1024)
                },
                null, null, MediaCodec.CONFIGURE_FLAG_ENCODE,
            )
            start()
        }
        setSurface(surface)
        if (audio != null) links.onSound = { samples -> handler.post { guarded { hear(samples) } } }
        links.addSink(this)
        tick()
    }

    /** A still screen sends no frames and a quiet one no sound, but their time has to pass in the recording too. */
    private fun tick() {
        handler.postDelayed({
            guarded {
                if (elapsedUs - drawnAt > STILL_US) paint()
                silence()
                drain(end = false)
            }
            if (!broken) tick()
        }, TICK_MS)
    }

    /** It could not start: the encoders are few, and the next try may need them. */
    private fun giveUp() {
        broken = true
        release()
    }

    private fun guarded(job: () -> Unit) {
        if (broken || ended.isCompleted) return
        try {
            job()
        } catch (_: IllegalStateException) {
            broken = true
            failed()
        } catch (_: IOException) {
            broken = true
            failed()
        }
    }

    // ----------------------------------------------------------------- picture

    override fun arrived() = guarded {
        if (elapsedUs - drawnAt >= MIN_GAP_US) paint()
        drain(end = false)
    }

    private fun paint() {
        if (pictureWidth == 0) return
        val scale = min(width.toFloat() / pictureWidth, height.toFloat() / pictureHeight)
        val w = pictureWidth * scale
        val h = pictureHeight * scale
        drawnAt = elapsedUs
        draw(PicturePlace((width - w) / 2, (height - h) / 2, w, h), 0f, 0f, 0f, timeNs = max(1, drawnAt * 1000))
    }

    // ------------------------------------------------------------------- sound

    private fun hear(samples: AudioSamples) {
        if (samples.sampleRate != RATE) return
        val data = if (samples.channelCount == 2) samples.data else twice(samples.data)
        silence()
        feed(data)
        drain(end = false)
    }

    private fun twice(mono: ByteArray) = ByteArray(mono.size * 2) { i -> mono[i / 4 * 2 + i % 2] }

    private fun silence() {
        if (audio == null) return
        val missing = elapsedUs * RATE / 1_000_000 - heard
        if (missing > RATE / 1000 * LATE_MS) feed(ByteArray((missing - RATE / 1000 * LATE_MS / 2).toInt() * FRAME))
    }

    private fun feed(data: ByteArray) {
        val codec = audio?.codec ?: return
        var at = 0
        while (at < data.size) {
            val index = codec.dequeueInputBuffer(WAIT_US)
            if (index < 0) {
                drain(end = false)
                continue
            }
            val buffer = codec.getInputBuffer(index)!!
            val n = min(buffer.remaining() / FRAME * FRAME, data.size - at)
            buffer.put(data, at, n)
            codec.queueInputBuffer(index, 0, n, heard * 1_000_000 / RATE, 0)
            heard += n / FRAME
            at += n
        }
    }

    // ------------------------------------------------------------------ writing

    private fun drain(end: Boolean) = listOfNotNull(video, audio).forEach { track ->
        val info = MediaCodec.BufferInfo()
        var patience = 50
        while (true) {
            val index = track.codec.dequeueOutputBuffer(info, if (end) 20_000 else 0)
            when {
                index == MediaCodec.INFO_OUTPUT_FORMAT_CHANGED -> known(track)
                index >= 0 -> {
                    val config = info.flags and MediaCodec.BUFFER_FLAG_CODEC_CONFIG != 0
                    if (info.size > 0 && !config) write(track, track.codec.getOutputBuffer(index)!!, info)
                    track.codec.releaseOutputBuffer(index, false)
                    if (info.flags and MediaCodec.BUFFER_FLAG_END_OF_STREAM != 0) return@forEach
                }
                !end || patience-- == 0 -> return@forEach
            }
        }
    }

    private fun known(track: Track) {
        val muxer = muxer!!
        track.index = muxer.addTrack(track.format)
        if (video.index < 0 || audio?.index == -1) return
        muxer.start()
        muxing = true
        early.sortedBy { it.info.presentationTimeUs }.forEach { muxer.writeSampleData(it.track.index, it.data, it.info) }
        early.clear()
    }

    private fun write(track: Track, data: ByteBuffer, info: MediaCodec.BufferInfo) {
        if (muxing) return muxer!!.writeSampleData(track.index, data, info)
        val copy = ByteBuffer.allocate(info.size)
        data.position(info.offset)
        data.limit(info.offset + info.size)
        copy.put(data).flip()
        early += Sample(track, copy, MediaCodec.BufferInfo().apply { set(0, info.size, info.presentationTimeUs, info.flags) })
    }

    override suspend fun stop() {
        links.removeSink(this)
        links.onSound = null
        release()
        if (!ended.await()) throw IOException("nothing was recorded")
    }

    /** After a failure too: what was written before it stays playable. */
    override fun released() {
        val playable = try {
            if (!broken) {
                paint()
                silence()
                video.codec.signalEndOfInputStream()
                audio?.codec?.run {
                    val index = dequeueInputBuffer(100_000)
                    if (index >= 0) queueInputBuffer(index, 0, 0, heard * 1_000_000 / RATE, MediaCodec.BUFFER_FLAG_END_OF_STREAM)
                }
                drain(end = true)
            }
            muxer?.stop()
            muxing
        } catch (_: IllegalStateException) {
            false
        }
        listOfNotNull(video, audio).forEach { it.codec.release() }
        muxer?.release()
        ended.complete(playable)
    }

    companion object {
        private const val VIDEO = MediaFormat.MIMETYPE_VIDEO_AVC
        private const val SOUND = MediaFormat.MIMETYPE_AUDIO_AAC
        private const val MAX_EDGE = 1920
        private const val FPS = 30
        private const val MIN_GAP_US = 30_000L
        private const val STILL_US = 500_000L
        private const val TICK_MS = 100L
        /** What the sound may lag behind before silence takes its place. */
        private const val LATE_MS = 300
        private const val WAIT_US = 10_000L
        const val RATE = 48_000
        /** Bytes of one sample for both ears. */
        private const val FRAME = 4

        /** Throws IOException when this phone cannot encode. */
        fun start(links: AppLinks, file: FileDescriptor, width: Int, height: Int, sound: Boolean, failed: () -> Unit): Recorder {
            val scale = min(1f, MAX_EDGE.toFloat() / max(width, height))
            // Encoders want even numbers.
            fun edge(n: Int) = (n * scale / 2).roundToInt().coerceAtLeast(64) * 2
            var recorder: Recorder? = null
            try {
                return Recorder(links, file, edge(width), edge(height), sound, failed).also { recorder = it }.apply { start() }
            } catch (e: IllegalStateException) {
                recorder?.giveUp()
                throw IOException(e)
            } catch (e: IllegalArgumentException) {
                recorder?.giveUp()
                throw IOException(e)
            }
        }
    }
}
