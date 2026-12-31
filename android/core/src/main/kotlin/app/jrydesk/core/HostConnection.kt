package app.jrydesk.core

import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Job
import kotlinx.coroutines.channels.Channel
import kotlinx.coroutines.launch

/** One attempt: signaling, authentication, WebRTC. Never reused; reconnecting makes a new one. */
internal class HostConnection(
    private val hostId: String, deviceId: String, clientName: String, features: Set<Feature>, private val url: String, private val pass: String?, private val door: Door?,
    private val links: LinkFactory, private val scope: CoroutineScope, derive: KeyDeriver, private val onEvent: (Event) -> Unit,
) {
    sealed interface Event {
        data class Challenged(val challenge: PeerFromHost.Challenge) : Event
        data object Pending : Event
        data class CodeWanted(val retry: Boolean) : Event
        data class Authenticated(val method: AuthMethod, val permissions: Permissions) : Event
        data class AuthFailed(val reason: AuthFailReason, val retryAfterMs: Double?) : Event
        data class Control(val msg: ControlFromHost) : Event
        class FileChannel(val channel: DataChannel) : Event
        class TunnelChannel(val channel: DataChannel) : Event
        /** ICE lost contact; it may still come back. */
        data class Unstable(val value: Boolean) : Event
        /** The computer did not answer on this network; it goes on through the server. */
        data object DoorMissed : Event
        /** Final. Sent once; the connection is closed. */
        data class Closed(val code: FailureCode) : Event
    }

    private val handshake = Handshake(hostId, deviceId, clientName, features, scope, derive, ::onHandshake)
    private var socket: SignalSocket? = null
    private var socketOpen = false
    private var sessionId: String? = null
    private var iceServers = emptyList<IceServer>()
    private var closed = false
    private var established = false
    private var timer: Job? = null
    private var unstableTimer: Job? = null
    private var doorTimer: Job? = null
    /** Without the server, from one device to the other. */
    var direct = false
        private set

    private var input: DataChannel? = null
    private var control: DataChannel? = null
    private var remoteReady = false
    private var answerSent = false
    private var candidates = 0
    private val remoteIce = mutableListOf<IceCandidate?>()
    private val localIce = mutableListOf<IceCandidate?>()
    /** Offers and candidates are applied strictly one after the other. */
    private val jobs = Channel<suspend () -> Unit>(Channel.UNLIMITED)
    private var worker: Job? = null
    var peer: PeerLink? = null
        private set
    private var peerState = PeerState.CONNECTING

    /** True while the host waits for (another) password. */
    val readyForCredential get() = !closed && handshake.readyForCredential
    val readyForCode get() = !closed && handshake.readyForCode

    fun start() {
        worker = scope.launch {
            for (job in jobs) {
                try {
                    job()
                } catch (e: CancellationException) {
                    throw e
                } catch (_: Exception) {
                    fail(FailureCode.WEBRTC_FAILED)
                }
            }
        }
        if (door == null) enter() else knock(door)
    }

    /** First at the computer itself. Whatever goes wrong there leads to the server. */
    private fun knock(door: Door) {
        val nonce = DeskCrypto.randomToken(16)
        var proven = false
        val s = links.makeSocket(door.url)
        socket = s
        fun miss() {
            if (closed || direct || socket !== s) return
            doorTimer?.cancel()
            dropSocket()
            onEvent(Event.DoorMissed)
            enter()
        }
        doorTimer = scope.after(DOOR_MS) { miss() }
        s.onOpen = {
            socketOpen = true
            sendServer(ToServer.ClientProve(Limits.PROTOCOL_VERSION, hostId, nonce))
        }
        s.onClose = { miss() }
        s.onText = { text ->
            val msg = FromServer.parse(text)
            when {
                // Anything but the proof: someone else has this address here.
                !proven -> if (msg is FromServer.ClientProof && DeskCrypto.safeEqual(msg.mac, DeskCrypto.lanProof(door.key, hostId, nonce))) {
                    proven = true
                    sendServer(ToServer.ClientConnect(Limits.PROTOCOL_VERSION, hostId))
                } else miss()
                msg is FromServer.ClientConnected -> {
                    doorTimer?.cancel()
                    direct = true
                    s.onText = ::onServer
                    s.onClose = ::onSocketClosed
                    onServer(text)
                }
                else -> miss()
            }
        }
        s.open()
    }

    private fun enter() {
        arm(SERVER_TIMEOUT_MS, FailureCode.SERVER_UNREACHABLE)
        val s = links.makeSocket(url)
        socket = s
        s.onOpen = {
            socketOpen = true
            sendServer(ToServer.ClientConnect(Limits.PROTOCOL_VERSION, hostId, pass))
        }
        s.onText = ::onServer
        s.onClose = ::onSocketClosed
        s.open()
    }

    private fun onSocketClosed() {
        val opened = socketOpen
        socket = null
        socketOpen = false
        // Picture and input do not pass through the server, so an established session goes on without it.
        if (!established) fail(if (opened) FailureCode.SIGNAL_LOST else FailureCode.SERVER_UNREACHABLE)
    }

    private fun dropSocket() {
        val s = socket ?: return
        socket = null
        socketOpen = false
        s.onOpen = null
        s.onText = null
        s.onClose = null
        s.close()
    }

    fun authenticate(cred: Credential) {
        if (!readyForCredential) return
        arm(if (cred.method == AuthMethod.PROMPT) PROMPT_TIMEOUT_MS else AUTH_TIMEOUT_MS, FailureCode.NO_RESPONSE)
        handshake.authenticate(cred)
    }

    fun submitCode(code: String) {
        arm(AUTH_TIMEOUT_MS, FailureCode.NO_RESPONSE)
        handshake.submitCode(code)
    }

    /** Called once the host's welcome has arrived: from here on only the peer connection matters. */
    fun markEstablished() {
        established = true
        timer?.cancel()
    }

    fun sendInput(msg: InputMessage): Boolean = input?.takeIf { it.isOpen }?.send(msg.encode()) ?: false
    fun sendControl(msg: ControlFromClient): Boolean = control?.takeIf { it.isOpen }?.send(msg.encode()) ?: false
    val inputCongested get() = (input?.bufferedAmount ?: 0) > INPUT_BACKLOG_BYTES

    /** False when the peer connection is already known to be dead. */
    val alive get() = !closed && peer != null && control?.isOpen == true && peerState in setOf(PeerState.CONNECTING, PeerState.CONNECTED)

    /** Ends the session on purpose, without a `Closed` event. */
    fun close(reason: SessionEndReason = SessionEndReason.CLIENT_LEFT, sayBye: Boolean = true) {
        if (closed) return
        val bye = sayBye && sendControl(ControlFromClient.Bye)
        shutdown(reason, if (bye) 200 else 0)
    }

    private fun fail(code: FailureCode, reason: SessionEndReason = SessionEndReason.ERROR) {
        if (closed) return
        shutdown(reason, 0)
        onEvent(Event.Closed(code))
    }

    private fun shutdown(reason: SessionEndReason, delayMs: Long) {
        closed = true
        timer?.cancel()
        unstableTimer?.cancel()
        doorTimer?.cancel()
        worker?.cancel()
        handshake.dispose()
        sessionId?.let { sendServer(ToServer.SessionEnd(it, reason)) }
        dropSocket()
        val p = peer ?: return
        p.onLocalCandidate = null
        p.onState = null
        p.onChannel = null
        for (ch in listOf(input, control)) {
            ch?.onClose = null
            ch?.onText = null
        }
        // A moment for `bye` and the last button releases to leave.
        if (delayMs > 0) scope.after(delayMs) { p.close() } else p.close()
    }

    private fun arm(ms: Long, code: FailureCode) {
        timer?.cancel()
        timer = scope.after(ms) { fail(code, SessionEndReason.TIMEOUT) }
    }

    private fun sendServer(msg: ToServer) {
        if (socketOpen) socket?.send(msg.encode())
    }

    private fun relay(msg: PeerFromClient) {
        sessionId?.let { sendServer(ToServer.Relay(it, msg.json)) }
    }

    private fun onHandshake(e: Handshake.Event) {
        when (e) {
            is Handshake.Event.Send -> relay(e.msg)
            is Handshake.Event.Challenged -> {
                timer?.cancel()
                onEvent(Event.Challenged(e.challenge))
            }
            Handshake.Event.Pending -> {
                arm(PROMPT_TIMEOUT_MS, FailureCode.AUTH_TIMEOUT)
                onEvent(Event.Pending)
            }
            is Handshake.Event.CodeWanted -> {
                timer?.cancel()
                onEvent(Event.CodeWanted(e.retry))
            }
            is Handshake.Event.Authenticated -> {
                e.iceServers?.let { iceServers = it }
                arm(MEDIA_TIMEOUT_MS, FailureCode.WEBRTC_FAILED)
                onEvent(Event.Authenticated(e.method, e.permissions))
            }
            is Handshake.Event.Failed -> {
                timer?.cancel()
                onEvent(Event.AuthFailed(e.reason, e.retryAfterMs))
            }
            is Handshake.Event.Untrusted -> fail(e.code, SessionEndReason.AUTH_FAILED)
        }
    }

    private fun onServer(text: String) {
        if (closed) return
        when (val msg = FromServer.parse(text)) {
            is FromServer.ClientConnected -> {
                if (sessionId != null) return
                sessionId = msg.sessionId
                iceServers = msg.iceServers
                arm(CHALLENGE_TIMEOUT_MS, FailureCode.NO_RESPONSE)
                handshake.start()
            }
            is FromServer.Error -> if (!established) fail(FailureCode.of(msg.code))
            is FromServer.SessionEnd -> if (msg.sessionId == sessionId) onSessionEnd(msg.reason)
            is FromServer.Relay -> if (msg.sessionId == sessionId) onPeer(msg.data)
            else -> Unit
        }
    }

    private fun onSessionEnd(reason: SessionEndReason) {
        sessionId = null
        // Only explicit decisions end a running session; `host-left` just means the host lost the server.
        val decided = reason == SessionEndReason.CLOSED_BY_HOST || reason == SessionEndReason.REPLACED || reason == SessionEndReason.BUSY
        if (!established || decided) fail(FailureCode.of(reason))
    }

    private fun onPeer(data: Json) {
        when (val msg = PeerFromHost.parse(data)) {
            null -> Unit
            is PeerFromHost.Offer -> if (handshake.acceptOffer(msg.sdp, msg.mac)) jobs.trySend { answer(msg.sdp) }
            is PeerFromHost.Ice -> {
                if (!handshake.authenticated || candidates >= MAX_CANDIDATES) return
                candidates++
                jobs.trySend { if (remoteReady) peer?.add(msg.candidate) else remoteIce += msg.candidate }
            }
            else -> handshake.handle(msg)
        }
    }

    private suspend fun answer(sdp: String) {
        val pc = peer ?: createPeer()
        val local = pc.accept(sdp)
        remoteReady = true
        for (c in remoteIce.toList()) pc.add(c)
        remoteIce.clear()
        // The MAC must cover exactly the text that is sent.
        relay(PeerFromClient.Answer(local, handshake.signAnswer(local)))
        answerSent = true
        for (c in localIce) relay(PeerFromClient.Ice(c))
        localIce.clear()
    }

    private fun createPeer(): PeerLink {
        val pc = links.makePeer(iceServers)
        peer = pc
        pc.onLocalCandidate = { found ->
            val c = found?.takeIf { it.candidate.isNotEmpty() }
            if (answerSent) relay(PeerFromClient.Ice(c)) else localIce += c
        }
        pc.onChannel = ::adopt
        pc.onState = ::onState
        return pc
    }

    private fun onState(s: PeerState) {
        if (closed) return
        peerState = s
        unstableTimer?.cancel()
        when (s) {
            PeerState.FAILED -> fail(if (established) FailureCode.CONNECTION_LOST else FailureCode.WEBRTC_FAILED)
            PeerState.CLOSED -> fail(FailureCode.CONNECTION_LOST)
            PeerState.DISCONNECTED -> {
                onEvent(Event.Unstable(true))
                unstableTimer = scope.after(UNSTABLE_LIMIT_MS) { fail(FailureCode.CONNECTION_LOST) }
            }
            PeerState.CONNECTED -> onEvent(Event.Unstable(false))
            PeerState.CONNECTING -> Unit
        }
    }

    private fun adopt(ch: DataChannel) {
        if (closed) return
        when (ch.label) {
            ChannelLabel.INPUT -> input = ch
            ChannelLabel.CONTROL -> {
                control = ch
                ch.onClose = { fail(FailureCode.CONNECTION_LOST) }
                ch.onText = { text ->
                    val msg = if (closed) null else ControlFromHost.parse(text)
                    if (msg is ControlFromHost.Bye) fail(FailureCode.of(msg.reason), SessionEndReason.CLIENT_LEFT)
                    else if (msg != null) onEvent(Event.Control(msg))
                }
            }
            ChannelLabel.FILE -> onEvent(Event.FileChannel(ch))
            ChannelLabel.TUNNEL -> onEvent(Event.TunnelChannel(ch))
        }
    }

    companion object {
        /** On the same network the answer is a matter of milliseconds. */
        const val DOOR_MS = 800L
        const val SERVER_TIMEOUT_MS = 10_000L
        const val CHALLENGE_TIMEOUT_MS = 10_000L
        const val AUTH_TIMEOUT_MS = 20_000L
        const val PROMPT_TIMEOUT_MS = 45_000L
        const val MEDIA_TIMEOUT_MS = 25_000L
        const val UNSTABLE_LIMIT_MS = 6_000L
        const val INPUT_BACKLOG_BYTES = 8 * 1024L
        /** Candidates are not authenticated, so a hostile server must not be able to pile them up. */
        const val MAX_CANDIDATES = 500
    }
}
