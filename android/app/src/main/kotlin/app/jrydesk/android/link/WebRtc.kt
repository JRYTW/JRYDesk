package app.jrydesk.android.link

import android.content.Context
import android.media.AudioAttributes
import android.os.Handler
import android.os.Looper
import app.jrydesk.core.DataChannel
import app.jrydesk.core.IceCandidate
import app.jrydesk.core.IceServer
import app.jrydesk.core.LinkFactory
import app.jrydesk.core.LinkStats
import app.jrydesk.core.PeerLink
import app.jrydesk.core.PeerState
import app.jrydesk.core.StatsReader
import java.io.IOException
import java.nio.ByteBuffer
import kotlin.coroutines.resume
import kotlin.coroutines.resumeWithException
import kotlinx.coroutines.suspendCancellableCoroutine
import org.webrtc.AudioTrack
import org.webrtc.DataChannel as NativeChannel
import org.webrtc.DefaultVideoDecoderFactory
import org.webrtc.EglBase
import org.webrtc.IceCandidate as NativeCandidate
import org.webrtc.AddIceObserver
import org.webrtc.MediaConstraints
import org.webrtc.MediaStream
import org.webrtc.PeerConnection
import org.webrtc.PeerConnectionFactory
import org.webrtc.PlatformSoftwareVideoDecoderFactory
import org.webrtc.RtpTransceiver
import org.webrtc.SdpObserver
import org.webrtc.SessionDescription
import org.webrtc.SoftwareVideoDecoderFactory
import org.webrtc.SoftwareVideoEncoderFactory
import org.webrtc.VideoCodecInfo
import org.webrtc.VideoDecoder
import org.webrtc.VideoDecoderFactory
import org.webrtc.VideoSink
import org.webrtc.VideoTrack
import org.webrtc.audio.JavaAudioDeviceModule

private val main = Handler(Looper.getMainLooper())

/** Hands the callbacks of WebRTC, which come on its own threads, to the main thread in their order. */
private fun onMain(job: () -> Unit) {
    main.post(job)
}

/** Makes sockets and peers for the core. The factory is expensive and lives as long as the app. */
class AppLinks(private val context: Context, private val hardware: () -> Boolean) : LinkFactory {
    /** Sound of the computer as it is played, for recordings. Called on the thread that plays. */
    @Volatile var onSound: ((JavaAudioDeviceModule.AudioSamples) -> Unit)? = null
    /** The picture of the newest peer. A lost connection leaves the last one. */
    var video: VideoTrack? = null
        private set
    private val sinks = LinkedHashSet<VideoSink>()
    private var kept: FramePainter? = null

    val egl: EglBase by lazy { EglBase.create() }
    private var newest: WebRtcPeer? = null

    private val library by lazy { PeerConnectionFactory.initialize(PeerConnectionFactory.InitializationOptions.builder(context).createInitializationOptions()) }

    /** For the side that shows this phone. */
    fun prepare(): EglBase.Context {
        library
        return egl.eglBaseContext
    }

    private val factory by lazy {
        library
        // Only plays: the microphone is never opened, and the app has no permission for it.
        val audio = JavaAudioDeviceModule.builder(context)
            .setUseStereoOutput(true)
            .setOutputSampleRate(Recorder.RATE)
            .setAudioAttributes(
                AudioAttributes.Builder().setUsage(AudioAttributes.USAGE_MEDIA).setContentType(AudioAttributes.CONTENT_TYPE_MOVIE).build(),
            )
            .setPlaybackSamplesReadyCallback { onSound?.invoke(it) }
            .createAudioDeviceModule()
        PeerConnectionFactory.builder()
            .setAudioDeviceModule(audio)
            .setVideoDecoderFactory(Decoders(egl.eglBaseContext, hardware))
            .setVideoEncoderFactory(SoftwareVideoEncoderFactory())
            .createPeerConnectionFactory()
    }

    override fun makeSocket(url: String) = WebSocketLink(url, ::onMain)

    override fun makePeer(iceServers: List<IceServer>): PeerLink {
        val peer = WebRtcPeer { peer, track -> if (peer === newest) show(track) }
        newest = peer
        peer.open(factory, iceServers)
        return peer
    }

    fun addSink(sink: VideoSink) {
        val shown = sinks.firstNotNullOfOrNull { it as? FramePainter }
        if (!sinks.add(sink)) return
        video?.addSink(sink)
        if (sink is FramePainter) shown?.lend(sink)
    }

    fun removeSink(sink: VideoSink) {
        if (sinks.remove(sink)) video?.removeSink(sink)
    }

    /** The screen of this painter closes while the session goes on: the next one gets its picture. */
    fun keep(painter: FramePainter) {
        forget()
        kept = painter
        if (sinks.any { it !== painter && it is FramePainter && it !is Recorder }) forget()
    }

    fun forget() {
        kept?.let {
            removeSink(it)
            it.release()
        }
        kept = null
    }

    private fun show(track: VideoTrack?) {
        if (track === video) return
        // A track whose peer is closed no longer exists, and nothing may be taken from it.
        video = track
        track?.let { next -> sinks.forEach(next::addSink) }
    }
}

/** Hardware first, and what it cannot do in software; or software alone when the user wants that. Asked anew for every connection. */
private class Decoders(egl: EglBase.Context, private val hardware: () -> Boolean) : VideoDecoderFactory {
    private val best = DefaultVideoDecoderFactory(egl)
    private val library = SoftwareVideoDecoderFactory()
    /** H.264 is not in the library, but every Android has a decoder in software for it. */
    private val system = PlatformSoftwareVideoDecoderFactory(egl)

    override fun createDecoder(info: VideoCodecInfo): VideoDecoder? =
        if (hardware()) best.createDecoder(info) else library.createDecoder(info) ?: system.createDecoder(info)

    override fun getSupportedCodecs(): Array<VideoCodecInfo> =
        if (hardware()) best.supportedCodecs else (library.supportedCodecs + system.supportedCodecs).distinct().toTypedArray()
}

/** One attempt. The host makes the offer; this side only answers and only receives. */
private class WebRtcPeer(private val onVideo: (WebRtcPeer, VideoTrack?) -> Unit) : PeerLink, PeerConnection.Observer {
    override var onLocalCandidate: ((IceCandidate?) -> Unit)? = null
    override var onState: ((PeerState) -> Unit)? = null
    override var onChannel: ((DataChannel) -> Unit)? = null

    private var connection: PeerConnection? = null
    private val channels = ArrayList<WebRtcChannel>()
    private val reader = StatsReader()
    private var sound: AudioTrack? = null
    private var soundOn = false

    fun open(factory: PeerConnectionFactory, iceServers: List<IceServer>) {
        val servers = iceServers.map {
            PeerConnection.IceServer.builder(it.urls).setUsername(it.username.orEmpty()).setPassword(it.credential.orEmpty()).createIceServer()
        }
        val config = PeerConnection.RTCConfiguration(servers).apply {
            sdpSemantics = PeerConnection.SdpSemantics.UNIFIED_PLAN
            bundlePolicy = PeerConnection.BundlePolicy.MAXBUNDLE
            rtcpMuxPolicy = PeerConnection.RtcpMuxPolicy.REQUIRE
            continualGatheringPolicy = PeerConnection.ContinualGatheringPolicy.GATHER_ONCE
        }
        connection = factory.createPeerConnection(config, this)
    }

    override suspend fun accept(offer: String): String {
        val c = connection ?: throw IOException("no connection")
        describe { c.setRemoteDescription(it, SessionDescription(SessionDescription.Type.OFFER, offer)) }
        alive()
        for (t in c.transceivers) when (val track = t.receiver.track()) {
            is VideoTrack -> onVideo(this, track)
            is AudioTrack -> sound = track.also { it.setEnabled(soundOn) }
        }
        val answer = suspendCancellableCoroutine { done ->
            c.createAnswer(object : SdpObserver {
                override fun onCreateSuccess(sdp: SessionDescription) = onMain { if (done.isActive) done.resume(sdp) }
                override fun onCreateFailure(error: String?) = onMain { if (done.isActive) done.resumeWithException(IOException(error)) }
                override fun onSetSuccess() = Unit
                override fun onSetFailure(error: String?) = Unit
            }, MediaConstraints())
        }
        alive()
        describe { c.setLocalDescription(it, answer) }
        alive()
        return c.localDescription?.description ?: throw IOException("no description")
    }

    private fun alive() {
        if (connection == null) throw IOException("closed")
    }

    private suspend fun describe(start: (SdpObserver) -> Unit) = suspendCancellableCoroutine { done ->
        start(object : SdpObserver {
            override fun onSetSuccess() = onMain { if (done.isActive) done.resume(Unit) }
            override fun onSetFailure(error: String?) = onMain { if (done.isActive) done.resumeWithException(IOException(error)) }
            override fun onCreateSuccess(sdp: SessionDescription) = Unit
            override fun onCreateFailure(error: String?) = Unit
        })
    }

    override suspend fun add(candidate: IceCandidate?) {
        // The native library has no marker for the end of the candidates.
        val c = connection ?: return
        if (candidate == null) return
        suspendCancellableCoroutine { done ->
            // One unusable candidate does not doom the others.
            c.addIceCandidate(
                NativeCandidate(candidate.sdpMid.orEmpty(), candidate.sdpMLineIndex ?: 0, candidate.candidate),
                object : AddIceObserver {
                    override fun onAddSuccess() = onMain { if (done.isActive) done.resume(Unit) }
                    override fun onAddFailure(error: String?) = onAddSuccess()
                },
            )
        }
    }

    override fun setAudioEnabled(enabled: Boolean) {
        soundOn = enabled
        if (connection != null) sound?.setEnabled(enabled)
    }

    override suspend fun stats(): LinkStats? {
        val c = connection ?: return null
        val report = suspendCancellableCoroutine { done -> c.getStats { r -> onMain { if (done.isActive) done.resume(r) } } }
        if (connection == null) return null
        return reader.read(report.statsMap.values.map { StatsReader.Row(it.id, it.type, it.timestampUs / 1000, it.members) })
    }

    override fun close() {
        val c = connection ?: return
        connection = null
        onLocalCandidate = null
        onState = null
        onChannel = null
        sound = null
        channels.forEach(WebRtcChannel::detach)
        onVideo(this, null)
        // Waits for the threads of WebRTC, which in turn never wait for this one.
        c.dispose()
        channels.forEach(WebRtcChannel::free)
        channels.clear()
    }

    // ------------------------------------------------- on the signaling thread

    private fun forward(job: () -> Unit) = onMain { if (connection != null) job() }

    override fun onConnectionChange(newState: PeerConnection.PeerConnectionState) {
        val state = when (newState) {
            PeerConnection.PeerConnectionState.NEW -> return
            PeerConnection.PeerConnectionState.CONNECTING -> PeerState.CONNECTING
            PeerConnection.PeerConnectionState.CONNECTED -> PeerState.CONNECTED
            PeerConnection.PeerConnectionState.DISCONNECTED -> PeerState.DISCONNECTED
            PeerConnection.PeerConnectionState.FAILED -> PeerState.FAILED
            PeerConnection.PeerConnectionState.CLOSED -> PeerState.CLOSED
        }
        forward { onState?.invoke(state) }
    }

    override fun onIceCandidate(candidate: NativeCandidate) {
        val found = IceCandidate(candidate.sdp, candidate.sdpMid, candidate.sdpMLineIndex)
        forward { onLocalCandidate?.invoke(found) }
    }

    override fun onIceGatheringChange(newState: PeerConnection.IceGatheringState) {
        if (newState == PeerConnection.IceGatheringState.COMPLETE) forward { onLocalCandidate?.invoke(null) }
    }

    override fun onDataChannel(channel: NativeChannel) {
        // The observer is set within this callback, so that no message is missed.
        val link = WebRtcChannel(channel) { opened -> forward { onChannel?.invoke(opened) } }
        onMain { if (connection != null) channels += link else link.free() }
        link.listen()
    }

    override fun onSignalingChange(newState: PeerConnection.SignalingState) = Unit
    override fun onIceConnectionChange(newState: PeerConnection.IceConnectionState) = Unit
    override fun onIceConnectionReceivingChange(receiving: Boolean) = Unit
    override fun onIceCandidatesRemoved(candidates: Array<out NativeCandidate>) = Unit
    override fun onAddStream(stream: MediaStream) = Unit
    override fun onRemoveStream(stream: MediaStream) = Unit
    override fun onRenegotiationNeeded() = Unit
    override fun onTrack(transceiver: RtpTransceiver) = Unit
}

private class WebRtcChannel(private val channel: NativeChannel, private val announce: (WebRtcChannel) -> Unit) : DataChannel, NativeChannel.Observer {
    override val label: String = channel.label()
    override var onText: ((String) -> Unit)? = null
    override var onData: ((ByteArray) -> Unit)? = null
    override var onClose: (() -> Unit)? = null
    override var onDrain: (() -> Unit)? = null
    /** Read and written on the main thread. */
    private var finished = false
    /** Used on the signaling thread. */
    private var announced = false

    fun listen() {
        channel.registerObserver(this)
        onStateChange()
    }

    override val isOpen get() = !finished && channel.state() == NativeChannel.State.OPEN
    override val bufferedAmount get() = if (finished) 0 else channel.bufferedAmount()
    override fun send(text: String) = send(text.toByteArray(), false)
    override fun send(data: ByteArray) = send(data, true)

    private fun send(data: ByteArray, binary: Boolean) = isOpen && channel.send(NativeChannel.Buffer(ByteBuffer.wrap(data), binary))

    /** No callbacks after this. */
    fun detach() {
        if (!finished) channel.unregisterObserver()
        finished = true
        onText = null
        onData = null
        onClose = null
        onDrain = null
    }

    fun free() {
        detach()
        channel.dispose()
    }

    override fun onStateChange() {
        val state = channel.state()
        if (state == NativeChannel.State.OPEN && !announced) {
            announced = true
            announce(this)
        }
        if (state == NativeChannel.State.CLOSING || state == NativeChannel.State.CLOSED) onMain {
            val closed = onClose
            onClose = null
            if (!finished) closed?.invoke()
        }
    }

    override fun onMessage(buffer: NativeChannel.Buffer) {
        // The memory belongs to the library and is gone after this call.
        val data = ByteArray(buffer.data.remaining()).also(buffer.data::get)
        if (buffer.binary) onMain { onData?.invoke(data) } else onMain { onText?.invoke(String(data)) }
    }

    override fun onBufferedAmountChange(previous: Long) = onMain { onDrain?.invoke() }
}
