package app.jrydesk.core

import java.io.IOException
import java.util.concurrent.Executors
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.asCoroutineDispatcher
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import kotlinx.coroutines.test.TestScope
import kotlinx.coroutines.test.runTest
import org.junit.Assert.fail

/** Epoch time that only passes with the pretend time of the test. */
class TestClock(private val scope: TestScope) : Clock {
    override val now get() = START + scope.testScheduler.currentTime
    override val uptime get() = scope.testScheduler.currentTime + 100_000_000

    companion object {
        const val START = 1_766_400_000_000
    }
}

fun TestScope.run(ms: Long = 20) {
    testScheduler.advanceTimeBy(ms)
    testScheduler.runCurrent()
}

class MemoryStore : KeyValueStore {
    val map = HashMap<String, String>()
    var broken = false
    val text get() = map.toString()
    override fun get(key: String): String? = map[key]
    override fun set(key: String, value: String?) {
        if (broken) return
        if (value == null) map.remove(key) else map[key] = value
    }
}

class FakeChannel(override val label: String) : DataChannel {
    override var isOpen = true
    override var bufferedAmount = 0L
    override var onText: ((String) -> Unit)? = null
    override var onData: ((ByteArray) -> Unit)? = null
    override var onClose: (() -> Unit)? = null
    override var onDrain: (() -> Unit)? = null
    val texts = ArrayList<String>()
    var take: (ByteArray) -> Unit = {}

    override fun send(text: String): Boolean {
        texts += text
        return true
    }
    override fun send(data: ByteArray): Boolean {
        take(data)
        return true
    }
    val input get() = texts.map { InputMessage.parse(it) ?: error("client sent an invalid message: $it") }
    val control get() = texts.map { ControlFromClient.parse(it) ?: error("client sent an invalid message: ${it.take(80)}") }
    val file get() = texts.map { FileFromClient.parse(it) ?: error("client sent an invalid message: ${it.take(80)}") }
    fun deliver(m: ControlFromHost) = onText!!(m.encode())
    fun deliver(m: FileFromHost) = onText!!(m.encode())
}

class FakePeer(private val refuse: Boolean) : PeerLink {
    override var onLocalCandidate: ((IceCandidate?) -> Unit)? = null
    override var onState: ((PeerState) -> Unit)? = null
    override var onChannel: ((DataChannel) -> Unit)? = null
    val log = ArrayList<String>()
    var audio = false
    var closed = false
    val control = FakeChannel("control")
    val input = FakeChannel("input")
    val file = FakeChannel("file")
    val tunnel = FakeChannel("tunnel")

    override suspend fun accept(offer: String): String {
        delay(5)
        if (refuse) throw IOException("no")
        log += "remote $offer"
        onLocalCandidate?.invoke(IceCandidate("local", "0", 0))
        return "answer/sdp\r\n"
    }
    override suspend fun add(candidate: IceCandidate?) {
        log += "ice ${candidate?.candidate ?: "end"}"
    }
    override fun setAudioEnabled(enabled: Boolean) {
        audio = enabled
    }
    override suspend fun stats() = LinkStats(fps = 60.0)
    override fun close() {
        closed = true
    }

    fun open(
        permissions: Permissions = Permissions.ALL, displays: List<DisplayInfo> = listOf(DISPLAY),
        features: Set<Feature>? = null, quality: QualityPreset = QualityPreset.BALANCED,
    ) {
        onChannel!!(input)
        onChannel!!(control)
        onChannel!!(file)
        if (features?.contains(Feature.TUNNEL) == true) onChannel!!(tunnel)
        control.deliver(ControlFromHost.Welcome("書房電腦", permissions, displays, "a", quality, features))
    }

    companion object {
        val DISPLAY = DisplayInfo("a", "1", 1920, 1080, true)
    }
}

class FakeSocket(private val host: FakeHost) : SignalSocket {
    override var onOpen: (() -> Unit)? = null
    override var onText: ((String) -> Unit)? = null
    override var onClose: (() -> Unit)? = null
    var closed = false

    override fun open() = host.post { if (!closed) if (host.unreachable) onClose?.invoke() else onOpen?.invoke() }
    override fun send(text: String) = host.post { host.receive(this, text) }
    override fun close() {
        closed = true
    }
}

/** Signaling server and host in one, behind a pretend WebSocket. */
class FakeHost(private val scope: CoroutineScope) : LinkFactory {
    val id = "123456789"
    var tokens = emptyList<String>()
    var methods = AuthMethod.entries.toList()
    /** Answers connects with this error. */
    var refuse: SignalErrorCode? = null
    /** Fails every login with this. */
    var failWith: Pair<AuthFailReason, Double?>? = null
    /** An impostor that accepts any login without knowing the password. */
    var forgeProof = false
    /** A man in the middle that changes the offer. */
    var tamperOffer = false
    var unreachable = false
    var refusePeer = false
    /** Asked for after the password. */
    var code: String? = null
    /** Answer to `client:wake`; no answer when null. */
    var woken: FromServer? = FromServer.ClientWoken(1)
    /** Lets a test change what is relayed to the client. */
    var rewrite: (PeerFromHost) -> PeerFromHost = { it }

    val peers = ArrayList<FakePeer>()
    val received = ArrayList<PeerFromClient>()
    val ended = ArrayList<SessionEndReason>()
    val wakes = ArrayList<ToServer.ClientWake>()
    val urls = ArrayList<String>()
    var connects = 0
    /** Whoever answers on the own network proves itself with this; null: nobody answers. */
    var doorKey: String? = null
    var socket: FakeSocket? = null
    var session: ByteArray? = null
    var sessionId = ""
    private var ctx: DeskCrypto.Context? = null
    private var key: ByteArray? = null
    private val salt = DeskCrypto.toBase64Url(ByteArray(16) { 5 })

    fun post(job: () -> Unit) {
        scope.launch { job() }
    }

    override fun makeSocket(url: String): SignalSocket {
        urls += url
        return FakeSocket(this)
    }
    val ice = mutableListOf<List<IceServer>>()
    override fun makePeer(iceServers: List<IceServer>) = FakePeer(refusePeer).also {
        peers += it
        ice += iceServers
    }

    val types get() = received.map { it.javaClass.simpleName }
    val answers get() = received.filterIsInstance<PeerFromClient.Answer>()

    fun emit(msg: FromServer, to: FakeSocket? = socket) = post { if (to?.closed == false) to.onText?.invoke(msg.encode()) }
    fun relay(msg: PeerFromHost) = emit(FromServer.Relay(sessionId, rewrite(msg).json))
    fun offer(sdp: String) {
        val mac = session?.let { DeskCrypto.sdpMac(it, DeskCrypto.SdpType.OFFER, sdp) } ?: ""
        relay(PeerFromHost.Offer(if (tamperOffer) "$sdp\r\na=fingerprint:evil" else sdp, mac))
    }
    fun dropSocket() {
        val s = socket ?: return
        s.closed = true
        s.onClose?.invoke()
    }

    fun receive(s: FakeSocket, text: String) {
        when (val msg = ToServer.parse(text)) {
            is ToServer.ClientConnect -> {
                connects++
                socket = s
                refuse?.let { return emit(FromServer.Error(it)) }
                if (msg.hostId != id) return emit(FromServer.Error(SignalErrorCode.HOST_OFFLINE))
                sessionId = DeskCrypto.randomToken(12)
                session = null
                emit(FromServer.ClientConnected(sessionId, emptyList()))
            }
            is ToServer.ClientProve -> doorKey?.let { emit(FromServer.ClientProof(DeskCrypto.lanProof(it, msg.hostId, msg.nonce)), s) }
            is ToServer.ClientWake -> {
                wakes += msg
                woken?.let { emit(it, s) }
            }
            is ToServer.Relay -> {
                val peer = PeerFromClient.parse(msg.data) ?: return fail("client sent an invalid peer message")
                received += peer
                onPeer(peer)
            }
            is ToServer.SessionEnd -> ended += msg.reason
            is ToServer.HostRegister, is ToServer.HostSessions, null -> fail("client sent an invalid message: ${text.take(80)}")
        }
    }

    private fun onPeer(msg: PeerFromClient) {
        when (msg) {
            is PeerFromClient.Hello -> {
                val c = DeskCrypto.Context(id, AuthMethod.PASSWORD, msg.clientNonce, DeskCrypto.randomToken(24), msg.deviceId)
                ctx = c
                relay(PeerFromHost.Challenge(c.hostNonce, salt, 50_000, "書房電腦", methods))
            }
            is PeerFromClient.Auth -> onAuth(msg)
            is PeerFromClient.Code -> {
                if (DeskCrypto.safeEqual(msg.mac, DeskCrypto.codeProof(session!!, code!!))) accept()
                else relay(PeerFromHost.AuthCode(DeskCrypto.hostProof(key!!, ctx!!), retry = true))
            }
            is PeerFromClient.Answer, is PeerFromClient.Ice -> Unit
        }
    }

    private fun onAuth(msg: PeerFromClient.Auth) {
        val c = ctx!!.copy(method = msg.method)
        ctx = c
        failWith?.let { return relay(PeerFromHost.AuthFail(it.first, it.second)) }
        if (msg.method == AuthMethod.PROMPT) {
            relay(PeerFromHost.AuthPending)
            scope.after(1) {
                relay(PeerFromHost.AuthOk("", Permissions.ALL))
                offer("v=0\r\noffer")
            }
            return
        }
        val keys = if (msg.method == AuthMethod.PASSWORD) listOf(derive("correct", salt)) else tokens.map { DeskCrypto.fromBase64Url(it)!! }
        val key = keys.firstOrNull { DeskCrypto.safeEqual(DeskCrypto.clientProof(it, c), msg.mac) }
            ?: (if (forgeProof) ByteArray(32) else null)
            ?: return relay(PeerFromHost.AuthFail(AuthFailReason.WRONG_CREDENTIALS))
        this.key = key
        session = DeskCrypto.sessionKey(key, c)
        if (code != null && msg.method == AuthMethod.PASSWORD) relay(PeerFromHost.AuthCode(DeskCrypto.hostProof(key, c), retry = false)) else accept()
    }

    private fun accept() {
        relay(PeerFromHost.AuthOk(DeskCrypto.hostProof(key!!, ctx!!), Permissions.ALL))
        offer("v=0\r\noffer")
    }

    companion object {
        /** Stands in for PBKDF2, which has tests of its own. */
        fun derive(password: String, salt: String): ByteArray =
            DeskCrypto.sessionKey(password.toByteArray(), DeskCrypto.Context(salt, AuthMethod.PASSWORD, "", "", ""))
    }
}

class SessionRig(val test: TestScope, dir: java.io.File) {
    val clock = TestClock(test)
    private val scope = test.backgroundScope
    private val main = test.testScheduler.let { kotlinx.coroutines.test.StandardTestDispatcher(it) }
    val host = FakeHost(scope)
    val defaults = MemoryStore()
    val secure = MemoryStore()
    val store = Store(defaults, secure, clock)
    val files = TransferCenter(scope, main, dir) { Long.MAX_VALUE }
    val threads = Executors.newCachedThreadPool { Thread(it).apply { isDaemon = true } }.asCoroutineDispatcher()
    val c = SessionController(store, host, "Pixel", scope, files, clock, main, threads)
    val server = ServerAddress.parse("192.168.1.5")
    val phases = ArrayList<Phase>()
    val nearby = ArrayList<WakeInfo>()
    internal var own = listOf(OwnNetwork("192.168.7.20", 24))
    val s get() = c.state.value

    init {
        c.derive = { password, salt, _ -> FakeHost.derive(password, salt) }
        c.wakeNearby = { nearby += it }
        c.ownNetworks = { own }
        scope.launch(kotlinx.coroutines.test.UnconfinedTestDispatcher(test.testScheduler)) {
            c.state.collect { if (phases.lastOrNull() != it.phase) phases += it.phase }
        }
    }

    val saved get() = defaults.text + secure.text
    val toast get() = s.toasts.last().text
    fun run(ms: Long = 20) = test.run(ms)
    fun connect(password: String? = null) = c.connect(server, host.id, password)

    /** Lets everything happen that needs no waiting. */
    fun until(what: String, ok: () -> Boolean) {
        repeat(500) {
            if (ok()) return
            run(1)
        }
        fail("never happened: $what, phase ${s.phase}, error ${s.error}")
    }
    fun phase(p: Phase) = until("$p") { s.phase == p }
    fun error(e: FailureCode) = until("$e") { s.error == e }
    fun peer(n: Int = 1): FakePeer {
        until("answer $n") { host.answers.size >= n }
        return host.peers.last()
    }
    fun connected(token: String? = null, trust: Boolean = false, features: Set<Feature>? = null): FakePeer {
        if (token != null) host.tokens = listOf(token)
        connect()
        phase(Phase.AUTH)
        c.submitPassword("correct", trust)
        val p = peer()
        p.open(features = features)
        if (token != null && !trust) p.control.deliver(ControlFromHost.Token(token, null, false))
        return p
    }
}

fun session(test: SessionRig.() -> Unit) = runTest {
    val dir = kotlin.io.path.createTempDirectory("jrydesk").toFile()
    val rig = SessionRig(this, dir)
    try {
        rig.test()
    } finally {
        dir.deleteRecursively()
        rig.threads.close()
    }
}
