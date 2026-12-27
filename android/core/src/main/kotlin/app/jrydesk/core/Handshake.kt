package app.jrydesk.core

import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Job
import kotlinx.coroutines.launch

internal sealed interface Credential {
    val method: AuthMethod

    data class Password(val password: String) : Credential {
        override val method get() = AuthMethod.PASSWORD
        override fun toString() = "Password"
    }
    data class Token(val token: String) : Credential {
        override val method get() = AuthMethod.TOKEN
        override fun toString() = "Token"
    }
    data object Prompt : Credential {
        override val method get() = AuthMethod.PROMPT
    }
}

/** (password, salt, iterations) → key */
internal typealias KeyDeriver = suspend (String, String, Int) -> ByteArray?

/** Client side of guide section 3.2. Knows nothing about sockets or WebRTC. */
internal class Handshake(
    hostId: String, deviceId: String, private val clientName: String, private val features: Set<Feature>,
    private val scope: CoroutineScope, private val derive: KeyDeriver, private val emit: (Event) -> Unit,
) {
    sealed interface Event {
        data class Send(val msg: PeerFromClient) : Event
        data class Challenged(val challenge: PeerFromHost.Challenge) : Event
        data object Pending : Event
        /** The password was right, and the host has proved that it knows it too; now it wants a code. */
        data class CodeWanted(val retry: Boolean) : Event
        data class Authenticated(val method: AuthMethod, val permissions: Permissions, val iceServers: List<IceServer>?) : Event
        /** After wrong credentials another authenticate() on the same challenge is allowed. */
        data class Failed(val reason: AuthFailReason, val retryAfterMs: Double?) : Event
        /** The other side is not who it should be. The session must be torn down. */
        data class Untrusted(val code: FailureCode) : Event
    }

    private enum class State { NEW, HELLO, CHALLENGED, DERIVING, WAITING, CODE, DONE, DEAD }

    private var state = State.NEW
    private var ctx = DeskCrypto.Context(hostId, AuthMethod.PROMPT, DeskCrypto.randomToken(24), "", deviceId)
    private var challenge: PeerFromHost.Challenge? = null
    private var key: ByteArray? = null
    private var session: ByteArray? = null
    private var deriving: Job? = null

    val authenticated get() = state == State.DONE
    val readyForCredential get() = state == State.CHALLENGED
    val readyForCode get() = state == State.CODE

    fun start() {
        state = State.HELLO
        emit(Event.Send(PeerFromClient.Hello(ctx.clientNonce, clientName, ctx.deviceId, features)))
    }

    fun authenticate(cred: Credential) {
        val c = challenge?.takeIf { state == State.CHALLENGED } ?: return
        // A token is tried even if not listed; a password or prompt must have been offered.
        if (cred.method != AuthMethod.TOKEN && cred.method !in c.methods) return emit(Event.Failed(AuthFailReason.METHOD_DISABLED, null))
        state = State.DERIVING
        ctx = ctx.copy(method = cred.method)
        when (cred) {
            Credential.Prompt -> sendAuth(null)
            is Credential.Token -> sendAuth(DeskCrypto.fromBase64Url(cred.token) ?: ByteArray(0))
            is Credential.Password -> deriving = scope.launch {
                // A malformed salt leaves us here until the connection times out.
                val key = derive(cred.password, c.salt, c.iterations) ?: return@launch
                if (state == State.DERIVING) sendAuth(key)
            }
        }
    }

    private fun sendAuth(key: ByteArray?) {
        this.key = key
        state = State.WAITING
        emit(Event.Send(PeerFromClient.Auth(ctx.method, key?.let { DeskCrypto.clientProof(it, ctx) } ?: "")))
    }

    fun submitCode(code: String) {
        val session = session?.takeIf { state == State.CODE } ?: return
        state = State.WAITING
        emit(Event.Send(PeerFromClient.Code(DeskCrypto.codeProof(session, code))))
    }

    fun handle(msg: PeerFromHost) {
        when (msg) {
            is PeerFromHost.Challenge -> {
                if (state != State.HELLO) return
                challenge = msg
                ctx = ctx.copy(hostNonce = msg.hostNonce)
                state = State.CHALLENGED
                emit(Event.Challenged(msg))
            }
            PeerFromHost.AuthPending -> if (state == State.WAITING) emit(Event.Pending)
            is PeerFromHost.AuthCode -> {
                if (state != State.WAITING || ctx.method != AuthMethod.PASSWORD) return
                // An impostor would only want to collect codes.
                if (!prove(msg.mac)) return
                state = State.CODE
                emit(Event.CodeWanted(msg.retry))
            }
            is PeerFromHost.AuthOk -> {
                if (state != State.WAITING) return
                if (ctx.method != AuthMethod.PROMPT && !prove(msg.mac)) return
                key = null
                state = State.DONE
                emit(Event.Authenticated(ctx.method, msg.permissions, msg.iceServers))
            }
            is PeerFromHost.AuthFail -> {
                if (state != State.WAITING) return
                key = null
                session = null
                state = State.CHALLENGED
                emit(Event.Failed(msg.reason, msg.retryAfterMs))
            }
            is PeerFromHost.Offer, is PeerFromHost.Ice -> Unit
        }
    }

    /** Checks that the host knows the key as well. Aborts when it does not. */
    private fun prove(mac: String): Boolean {
        val key = key
        if (key == null || !DeskCrypto.safeEqual(mac, DeskCrypto.hostProof(key, ctx))) {
            abort(FailureCode.HOST_UNVERIFIED)
            return false
        }
        session = DeskCrypto.sessionKey(key, ctx)
        return true
    }

    /** True only for an offer that belongs to this authenticated session. Aborts on a bad MAC. */
    fun acceptOffer(sdp: String, mac: String): Boolean {
        if (state != State.DONE) return false
        if (ctx.method == AuthMethod.PROMPT) return true
        if (session?.let { DeskCrypto.safeEqual(mac, DeskCrypto.sdpMac(it, DeskCrypto.SdpType.OFFER, sdp)) } == true) return true
        abort(FailureCode.OFFER_TAMPERED)
        return false
    }

    fun signAnswer(sdp: String): String = session?.let { DeskCrypto.sdpMac(it, DeskCrypto.SdpType.ANSWER, sdp) } ?: ""

    fun dispose() {
        state = State.DEAD
        deriving?.cancel()
        key = null
        session = null
    }

    private fun abort(code: FailureCode) {
        dispose()
        emit(Event.Untrusted(code))
    }
}
