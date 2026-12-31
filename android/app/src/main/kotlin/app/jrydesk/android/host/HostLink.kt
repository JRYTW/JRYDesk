package app.jrydesk.android.host

import android.os.Handler
import android.os.Looper
import app.jrydesk.core.ChannelLabel
import app.jrydesk.core.IceCandidate
import app.jrydesk.core.IceServer
import app.jrydesk.core.PeerState
import app.jrydesk.core.QualityPreset
import app.jrydesk.core.host.HostPeer
import java.io.IOException
import java.nio.ByteBuffer
import kotlin.coroutines.resume
import kotlin.coroutines.resumeWithException
import kotlinx.coroutines.suspendCancellableCoroutine
import org.webrtc.DataChannel
import org.webrtc.IceCandidate as NativeCandidate
import org.webrtc.MediaConstraints
import org.webrtc.MediaStream
import org.webrtc.MediaStreamTrack
import org.webrtc.PeerConnection
import org.webrtc.PeerConnectionFactory
import org.webrtc.RtpParameters
import org.webrtc.RtpSender
import org.webrtc.RtpTransceiver
import org.webrtc.SdpObserver
import org.webrtc.SessionDescription
import org.webrtc.VideoTrack

private val main = Handler(Looper.getMainLooper())

/** The link to somebody who looks at this phone: makes the offer, sends the picture, and opens the channels. */
class HostLink(private val factory: PeerConnectionFactory, iceServers: List<IceServer>, track: VideoTrack) : HostPeer, PeerConnection.Observer {
    override var onCandidate: ((IceCandidate?) -> Unit)? = null
    override var onState: ((PeerState) -> Unit)? = null
    override var onOpen: ((String) -> Unit)? = null
    override var onText: ((String, String) -> Unit)? = null

    private var connection: PeerConnection?
    private var sender: RtpSender? = null
    private val channels = LinkedHashMap<String, DataChannel>()

    init {
        val servers = iceServers.map {
            PeerConnection.IceServer.builder(it.urls).setUsername(it.username.orEmpty()).setPassword(it.credential.orEmpty()).createIceServer()
        }
        val c = factory.createPeerConnection(PeerConnection.RTCConfiguration(servers).apply {
            sdpSemantics = PeerConnection.SdpSemantics.UNIFIED_PLAN
            bundlePolicy = PeerConnection.BundlePolicy.MAXBUNDLE
            rtcpMuxPolicy = PeerConnection.RtcpMuxPolicy.REQUIRE
            continualGatheringPolicy = PeerConnection.ContinualGatheringPolicy.GATHER_ONCE
        }, this)
        connection = c
        if (c != null) {
            val t = c.addTransceiver(track, RtpTransceiver.RtpTransceiverInit(RtpTransceiver.RtpTransceiverDirection.SEND_ONLY, listOf("screen")))
            // Phones encode H.264 in hardware, and everybody can show it.
            val codecs = factory.getRtpSenderCapabilities(MediaStreamTrack.MediaType.MEDIA_TYPE_VIDEO).codecs
            t.setCodecPreferences(codecs.sortedBy { if (it.name.equals("H264", ignoreCase = true)) 0 else 1 })
            sender = t.sender
            for (label in listOf(ChannelLabel.INPUT, ChannelLabel.CONTROL, ChannelLabel.FILE)) open(c.createDataChannel(label, DataChannel.Init()), label)
        }
    }

    private fun open(channel: DataChannel, label: String) {
        channels[label] = channel
        channel.registerObserver(object : DataChannel.Observer {
            override fun onBufferedAmountChange(previous: Long) = Unit
            override fun onStateChange() {
                if (channel.state() == DataChannel.State.OPEN) forward { onOpen?.invoke(label) }
            }
            override fun onMessage(buffer: DataChannel.Buffer) {
                if (buffer.binary) return
                val text = String(ByteArray(buffer.data.remaining()).also(buffer.data::get))
                forward { onText?.invoke(label, text) }
            }
        })
    }

    override suspend fun offer(): String {
        val c = connection ?: throw IOException("no connection")
        val made = suspendCancellableCoroutine { done ->
            c.createOffer(object : SdpObserver {
                override fun onCreateSuccess(sdp: SessionDescription) = post { if (done.isActive) done.resume(sdp) }
                override fun onCreateFailure(error: String?) = post { if (done.isActive) done.resumeWithException(IOException(error)) }
                override fun onSetSuccess() = Unit
                override fun onSetFailure(error: String?) = Unit
            }, MediaConstraints())
        }
        describe { connection?.setLocalDescription(it, made) ?: throw IOException("closed") }
        return connection?.localDescription?.description ?: throw IOException("no description")
    }

    override suspend fun answer(sdp: String) {
        describe { connection?.setRemoteDescription(it, SessionDescription(SessionDescription.Type.ANSWER, sdp)) ?: throw IOException("closed") }
        quality(QualityPreset.AUTO)
    }

    private suspend fun describe(start: (SdpObserver) -> Unit) = suspendCancellableCoroutine { done ->
        start(object : SdpObserver {
            override fun onSetSuccess() = post { if (done.isActive) done.resume(Unit) }
            override fun onSetFailure(error: String?) = post { if (done.isActive) done.resumeWithException(IOException(error)) }
            override fun onCreateSuccess(sdp: SessionDescription) = Unit
            override fun onCreateFailure(error: String?) = Unit
        })
    }

    override fun add(candidate: IceCandidate?) {
        if (candidate != null) connection?.addIceCandidate(NativeCandidate(candidate.sdpMid.orEmpty(), candidate.sdpMLineIndex ?: 0, candidate.candidate))
    }

    override fun send(label: String, text: String) {
        channels[label]?.takeIf { connection != null && it.state() == DataChannel.State.OPEN }?.send(DataChannel.Buffer(ByteBuffer.wrap(text.toByteArray()), false))
    }

    override fun quality(q: QualityPreset) {
        val s = sender ?: return
        if (connection == null) return
        val p = s.parameters
        // A scrolling list has to flow; WebRTC takes from the size when the line gets slow, except where letters matter most.
        p.degradationPreference = if (q == QualityPreset.SHARP) RtpParameters.DegradationPreference.MAINTAIN_RESOLUTION else RtpParameters.DegradationPreference.BALANCED
        for (e in p.encodings) {
            e.maxBitrateBps = when (q) {
                QualityPreset.SMOOTH -> 3_000_000
                QualityPreset.BALANCED -> 8_000_000
                else -> 16_000_000
            }
            e.maxFramerate = if (q == QualityPreset.SHARP) 30 else 60
            e.scaleResolutionDownBy = if (q == QualityPreset.SMOOTH) 1.5 else 1.0
        }
        s.parameters = p
    }

    override fun close() {
        val c = connection ?: return
        connection = null
        // The last words have to get out first.
        main.postDelayed({
            channels.values.forEach { it.unregisterObserver() }
            c.dispose()
            channels.values.forEach { it.dispose() }
        }, 200)
    }

    private fun post(job: () -> Unit) {
        main.post(job)
    }

    private fun forward(job: () -> Unit) = post { if (connection != null) job() }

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
        forward { onCandidate?.invoke(found) }
    }

    override fun onIceGatheringChange(newState: PeerConnection.IceGatheringState) {
        if (newState == PeerConnection.IceGatheringState.COMPLETE) forward { onCandidate?.invoke(null) }
    }

    override fun onDataChannel(channel: DataChannel) = Unit
    override fun onSignalingChange(newState: PeerConnection.SignalingState) = Unit
    override fun onIceConnectionChange(newState: PeerConnection.IceConnectionState) = Unit
    override fun onIceConnectionReceivingChange(receiving: Boolean) = Unit
    override fun onIceCandidatesRemoved(candidates: Array<out NativeCandidate>) = Unit
    override fun onAddStream(stream: MediaStream) = Unit
    override fun onRemoveStream(stream: MediaStream) = Unit
    override fun onRenegotiationNeeded() = Unit
}
