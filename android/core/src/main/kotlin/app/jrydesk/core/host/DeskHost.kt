package app.jrydesk.core.host

import app.jrydesk.core.AuthFailReason
import app.jrydesk.core.AuthMethod
import app.jrydesk.core.ByeReason
import app.jrydesk.core.ChannelLabel
import app.jrydesk.core.Clock
import app.jrydesk.core.ControlFromClient
import app.jrydesk.core.ControlFromHost
import app.jrydesk.core.DeskCrypto
import app.jrydesk.core.DisplayInfo
import app.jrydesk.core.Feature
import app.jrydesk.core.FromServer
import app.jrydesk.core.HostPlan
import app.jrydesk.core.IceCandidate
import app.jrydesk.core.IceServer
import app.jrydesk.core.InputMessage
import app.jrydesk.core.Json
import app.jrydesk.core.KeyValueStore
import app.jrydesk.core.Limits
import app.jrydesk.core.NavKey
import app.jrydesk.core.NoticeCode
import app.jrydesk.core.PeerFromClient
import app.jrydesk.core.PeerFromHost
import app.jrydesk.core.PeerState
import app.jrydesk.core.Permissions
import app.jrydesk.core.Person
import app.jrydesk.core.QualityPreset
import app.jrydesk.core.ServerAddress
import app.jrydesk.core.SessionEndReason
import app.jrydesk.core.SessionLevel
import app.jrydesk.core.SessionNote
import app.jrydesk.core.SignalErrorCode
import app.jrydesk.core.SignalSocket
import app.jrydesk.core.SystemAction
import app.jrydesk.core.SystemClock
import app.jrydesk.core.ToServer
import app.jrydesk.core.after
import app.jrydesk.core.b64
import app.jrydesk.core.cut
import app.jrydesk.core.hostId
import app.jrydesk.core.json
import app.jrydesk.core.message
import app.jrydesk.core.num
import app.jrydesk.core.obj
import app.jrydesk.core.str
import app.jrydesk.core.t
import kotlinx.coroutines.CoroutineDispatcher
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext

/** The link to one client, seen from the side that shows its screen. */
interface HostPeer {
    var onCandidate: ((IceCandidate?) -> Unit)?
    var onState: ((PeerState) -> Unit)?
    var onOpen: ((label: String) -> Unit)?
    var onText: ((label: String, text: String) -> Unit)?
    suspend fun offer(): String
    suspend fun answer(sdp: String)
    fun add(candidate: IceCandidate?)
    fun send(label: String, text: String)
    fun quality(q: QualityPreset)
    fun close()
}

interface HostPlatform {
    fun socket(url: String): SignalSocket
    fun peer(iceServers: List<IceServer>): HostPeer
    val display: DisplayInfo
    /** Input is possible: the user has allowed it in the settings of Android. */
    val controllable: Boolean
    /** It has the keys of a remote control. */
    val tv: Boolean get() = false
    fun input(m: InputMessage)
    fun nav(key: NavKey): Boolean
    fun clipboard(text: String)
    /** Whose device it is, says the server. */
    suspend fun person(badge: String): String?
}

enum class HostStatus { OFF, CONNECTING, ONLINE, OFFLINE, BLOCKED }

/** Somebody who controls this device. */
data class Guest(val id: String, val name: String, val since: Long, val input: Boolean, val level: SessionLevel = SessionLevel.FULL)

/** A device that is refused without a question. `until` in epoch ms; [FOREVER]: for good. */
data class Blocked(val deviceId: String, val name: String, val until: Long)
/** The largest number that JSON keeps exactly. */
const val FOREVER = 9_007_199_254_740_991L

/** Somebody who asks to be let in without a password. */
data class Knock(val id: String, val name: String)

data class HostState(
    val status: HostStatus = HostStatus.OFF, val hostId: String? = null, val password: String = "",
    val guests: List<Guest> = emptyList(), val knock: Knock? = null, val hasUnattended: Boolean = false, val trusted: List<Trusted> = emptyList(),
    val blocked: List<Blocked> = emptyList(),
    /** What somebody gets who comes in this way. */
    val levels: Map<Way, SessionLevel> = Way.entries.associateWith { SessionLevel.FULL },
)

/** Lets others see and control this device. Everything runs on the thread of `scope`. */
class DeskHost(
    private val scope: CoroutineScope, private val secure: KeyValueStore, private val platform: HostPlatform, private val home: () -> ServerAddress?,
    /** Of this device at the server; null when nobody is signed in. */
    private val pass: () -> String?, private val name: String, private val version: String,
    private val crunch: CoroutineDispatcher = Dispatchers.Default, private val clock: Clock = SystemClock,
) {
    private class Pending(val id: String, val ice: List<IceServer>, var timer: Job) {
        var hello: PeerFromClient.Hello? = null
        val nonce = DeskCrypto.randomToken()
        var failures = 0
        var asking = false
    }

    private inner class Seat(val id: String, val hello: PeerFromClient.Hello, val way: Way, val key: ByteArray?, val peer: HostPeer, var granted: SessionLevel, var chosen: Boolean) {
        var permissions = rights(granted, SessionLevel.FULL)
        var name = clean(hello.clientName)
        val since = clock.now
        var timer: Job? = null
        var linked = false
        var ready = false
        var answered = false
        var recording = false
        /** The most that the owner of the server leaves to it. */
        var level = SessionLevel.FULL
        val early = ArrayList<IceCandidate?>()
        val notices = HashMap<String, Long>()
        var chats = ArrayDeque<Long>()

        fun has(f: Feature) = hello.features?.contains(f) == true
        fun say(m: ControlFromHost) {
            if (ready) peer.send(ChannelLabel.CONTROL, m.encode())
        }

        fun notice(code: NoticeCode, detail: String) {
            if (clock.now - (notices[detail] ?: 0) < 3000) return
            notices[detail] = clock.now
            say(ControlFromHost.Notice(code, detail))
        }
    }

    private val now = MutableStateFlow(HostState())
    val state: StateFlow<HostState> = now.asStateFlow()

    private class Identity(val server: String, val hostId: String?, val secret: String)

    private var identity: Identity? = null
    private var status = HostStatus.OFF
    private var plan: HostPlan? = null
    private val pending = LinkedHashMap<String, Pending>()
    private val seats = LinkedHashMap<String, Seat>()
    private val gate = PromptGate(clock)
    private val stored = Json.parse(secure[STORE] ?: "") as? Json.Obj
    private val auth = HostAuth(stored?.get("salt").b64(22, 64) ?: DeskCrypto.randomToken(16), clock)
    private val presence = stored?.get("presence").b64(43, 43) ?: DeskCrypto.randomToken()
    private var used: Json? = stored?.get("used")
    private val blocked = (stored?.get("blocked") as? Json.Arr)?.items.orEmpty().mapNotNull { v ->
        val o = v as? Json.Obj ?: return@mapNotNull null
        Blocked(o["id"].b64(16, 64) ?: return@mapNotNull null, o["name"].str(64) ?: "", o["until"].num(0.0, FOREVER.toDouble())?.toLong() ?: return@mapNotNull null)
    }.toMutableList()
    private val levels = (stored?.get("levels") as? Json.Obj).let { o -> Way.entries.associateWith { way -> SessionLevel.entries.firstOrNull { it.wire == o?.get(way.name).str(16) } ?: SessionLevel.FULL } }.toMutableMap()
    private var turn = 0
    private val limits = HostLimits(scope, clock, { plan }, used, { used = it }, { id, guest ->
        close(id, if (guest) ByeReason.GUEST_LIMIT else ByeReason.TIME_LIMIT)
    }) { id -> seats[id]?.let(::sayLimit) }
    /** Somebody is connected now, or nobody any more. `over`: the last one left or was sent away; otherwise the link broke. */
    var onGuests: (any: Boolean, over: Boolean) -> Unit = { _, _ -> }
    private var over = false

    private val signal = HostSignal(scope, { platform.socket(home()?.webSocketUrl ?: "") }, ::register, object : HostSignal.Events {
        override fun online(registered: FromServer.HostRegistered) {
            identity = identity?.let { Identity(it.server, registered.hostId, it.secret) }
            save()
            plan = registered.plan
            limits.update()
            show(HostStatus.ONLINE)
        }

        override fun offline() {
            // The server forgot every session, but an established link does not need it.
            pending.keys.toList().forEach(::forget)
            seats.values.filter { !it.linked }.forEach { close(it.id, null) }
            show(HostStatus.OFFLINE)
        }

        override fun problem(code: SignalErrorCode) {
            // The data of the server was reset: take a new id.
            if (code == SignalErrorCode.BAD_SECRET) identity = identity?.let { Identity(it.server, null, it.secret) }
            show(if (code == SignalErrorCode.BLOCKED || code == SignalErrorCode.SERVER_KEY) HostStatus.BLOCKED else HostStatus.OFFLINE)
        }

        override fun message(m: FromServer) = receive(m)
    })

    init {
        auth.load(stored?.get("unattended").b64(43, 43)?.let(DeskCrypto::fromBase64Url), (stored?.get("trusted") as? Json.Arr)?.items.orEmpty().mapNotNull { v ->
            val o = v as? Json.Obj ?: return@mapNotNull null
            Trusted(o["id"].b64(16, 64) ?: return@mapNotNull null, o["name"].str(64) ?: "", o["token"].b64(43, 43) ?: return@mapNotNull null)
        })
        auth.onTrusted = {
            save()
            show()
        }
        show()
    }

    // -------------------------------------------------------------- the user

    /** Also after another server was chosen. */
    fun start() {
        val server = home() ?: return
        if (identity?.server != server.origin) {
            signal.stop()
            val o = (stored?.get("ids") as? Json.Obj)?.get(server.origin) as? Json.Obj ?: (Json.parse(secure[STORE] ?: "") as? Json.Obj)?.let { (it["ids"] as? Json.Obj)?.get(server.origin) as? Json.Obj }
            identity = Identity(server.origin, o?.get("id").hostId(), o?.get("secret").b64(43, 43) ?: DeskCrypto.randomToken())
            save()
        }
        if (auth.password.isEmpty()) rotate()
        if (status == HostStatus.OFF) show(HostStatus.CONNECTING)
        signal.start()
    }

    fun stop() {
        if (status == HostStatus.OFF) return
        pending.keys.toList().forEach {
            forget(it)
            signal.end(it, SessionEndReason.HOST_LEFT)
        }
        seats.keys.toList().forEach { close(it, ByeReason.HOST_QUIT) }
        signal.stop()
        show(HostStatus.OFF)
    }

    /** The account or the network is another one. */
    fun refresh() {
        if (status != HostStatus.OFF && status != HostStatus.CONNECTING) signal.again()
    }

    /** There is a network again. `other`: not the one from before, so what still seems to be connected is not. */
    fun network(other: Boolean) {
        if (status != HostStatus.OFF && (other || !signal.registered)) signal.again()
    }

    fun rotate() {
        val turn = ++turn
        val password = HostAuth.password()
        auth.useOneTime(password, null)
        show()
        scope.launch {
            val key = withContext(crunch) { DeskCrypto.deriveKey(password, auth.salt, HostAuth.ITERATIONS) }
            if (turn == this@DeskHost.turn) auth.useOneTime(password, key)
        }
    }

    /** Null removes it. */
    fun setUnattended(password: String?) {
        scope.launch {
            auth.useUnattended(password?.let { withContext(crunch) { DeskCrypto.deriveKey(it, auth.salt, HostAuth.ITERATIONS) } })
            save()
            show()
        }
    }

    fun forgetDevice(deviceId: String) {
        auth.forget(deviceId)
        seats.values.filter { it.hello.deviceId == deviceId }.forEach { close(it.id, ByeReason.CLOSED_BY_HOST) }
    }

    /** `blockMs`: do not ask again for so long. `level`: what the user gives; null: what is usual. */
    fun answer(allow: Boolean, blockMs: Long? = null, level: SessionLevel? = null) {
        val p = now.value.knock?.let { pending[it.id] } ?: return
        if (!allow && blockMs != null) block(p.hello!!, blockMs)
        settle(p, allow, AuthFailReason.DENIED, level)
    }

    /** From now on, also for whoever came in this way and got nothing of their own. */
    fun setLevel(way: Way, level: SessionLevel) {
        levels[way] = level
        save()
        for (s in seats.values.filter { it.way == way && !it.chosen }) {
            s.granted = level
            allow(s)
        }
        show()
    }

    /** Somebody who is connected may do more or less than before. */
    fun grant(id: String, level: SessionLevel) {
        val s = seats[id] ?: return
        s.granted = level
        s.chosen = true
        auth.keep(s.hello.deviceId, level)
        allow(s)
        show()
    }

    private fun block(hello: PeerFromClient.Hello, ms: Long) {
        blocked.removeAll { it.deviceId == hello.deviceId }
        if (blocked.size >= MAX_BLOCKED) blocked.removeAt(0)
        blocked += Blocked(hello.deviceId, clean(hello.clientName).cut(64), if (ms == FOREVER) ms else System.currentTimeMillis() + ms)
        save()
    }

    fun unblock(deviceId: String) {
        blocked.removeAll { it.deviceId == deviceId }
        save()
        show()
    }

    /** Null: everybody. */
    fun disconnect(id: String? = null) = (id?.let(::listOf) ?: seats.keys.toList()).forEach { close(it, ByeReason.CLOSED_BY_HOST) }

    /** Something was copied on this device. */
    fun copied(text: String) {
        if (text.length > Limits.MAX_CLIPBOARD_CHARS) return
        for (s in seats.values) if (s.permissions.clipboard) s.say(ControlFromHost.Clipboard(text))
    }

    /** It was turned, or the permission to control it has changed. */
    fun changed() {
        for (s in seats.values) {
            s.say(ControlFromHost.Displays(listOf(platform.display), platform.display.id))
            allow(s)
        }
        show()
    }

    // --------------------------------------------------------------- stored

    private fun save() {
        val before = (Json.parse(secure[STORE] ?: "") as? Json.Obj)?.get("ids") as? Json.Obj
        val ids = LinkedHashMap(before?.fields.orEmpty())
        identity?.let { ids[it.server] = obj("id" to it.hostId, "secret" to it.secret) }
        secure[STORE] = obj(
            "salt" to auth.salt, "presence" to presence, "ids" to Json.Obj(ids), "unattended" to auth.unattended?.let(DeskCrypto::toBase64Url),
            "trusted" to auth.trusted.map { obj("id" to it.deviceId, "name" to it.name, "token" to it.token) }, "used" to used,
            "blocked" to blocked.map { obj("id" to it.deviceId, "name" to it.name, "until" to it.until) },
            "levels" to obj(*levels.map { (way, level) -> way.name to level }.toTypedArray()),
        ).stringify()
    }

    /** How others find out whether this device is online, for the address book. */
    val presenceKey: String get() = presence

    private fun register(): ToServer.HostRegister {
        val me = identity!!
        return ToServer.HostRegister(Limits.PROTOCOL_VERSION, me.hostId, me.secret, name.cut(64), pass = pass() ?: "", presence = DeskCrypto.presenceProof(presence), app = version)
    }

    private fun show(status: HostStatus = this.status) {
        this.status = status
        val guests = seats.values.filter { it.linked }.map { Guest(it.id, it.name, it.since, it.permissions.input, it.granted) }
        val before = now.value.guests.isNotEmpty()
        now.value = HostState(status, identity?.hostId, auth.password, guests, pending.values.firstOrNull { it.asking }?.let { Knock(it.id, clean(it.hello!!.clientName)) }, auth.unattended != null, auth.trusted, blocked.filter { it.until > System.currentTimeMillis() }, levels.toMap())
        signal.report(seats.values.filter { it.linked }.map { SessionNote(it.id, it.name.cut(64), it.since, it.level) })
        if (before != guests.isNotEmpty()) onGuests(guests.isNotEmpty(), over)
    }

    // ------------------------------------------------------------ handshake

    private fun receive(m: FromServer) {
        when (m) {
            is FromServer.HostPlanChanged -> {
                plan = m.plan
                limits.update()
            }
            is FromServer.SessionNew -> {
                if (m.sessionId in pending || m.sessionId in seats) return
                if (pending.size >= MAX_PENDING) return signal.end(m.sessionId, SessionEndReason.BUSY)
                pending[m.sessionId] = Pending(m.sessionId, m.iceServers, deadline(m.sessionId, HANDSHAKE_MS))
            }
            is FromServer.Relay -> PeerFromClient.parse(m.data)?.let { relay(m.sessionId, it) }
            is FromServer.SessionEnd -> {
                forget(m.sessionId)
                // A live link decides for itself.
                if (seats[m.sessionId]?.linked == false) close(m.sessionId, null)
            }
            is FromServer.SessionStop -> close(m.sessionId, ByeReason.CLOSED_BY_HOST)
            is FromServer.LevelSet -> seats[m.sessionId]?.let {
                it.level = m.level
                allow(it)
                show()
            }
            else -> Unit
        }
    }

    private fun relay(id: String, m: PeerFromClient) {
        seats[id]?.let { s ->
            when (m) {
                is PeerFromClient.Answer -> answered(s, m)
                is PeerFromClient.Ice -> if (s.answered) s.peer.add(m.candidate) else if (s.early.size < 64) s.early.add(m.candidate)
                else -> Unit
            }
            return
        }
        val p = pending[id] ?: return
        when (m) {
            is PeerFromClient.Hello -> {
                if (p.hello != null) return
                p.hello = m
                signal.relay(id, PeerFromHost.Challenge(p.nonce, auth.salt, HostAuth.ITERATIONS, t("Android 裝置"), listOf(AuthMethod.PASSWORD, AuthMethod.TOKEN, AuthMethod.PROMPT)))
            }
            is PeerFromClient.Auth -> p.hello?.let { authenticate(p, it, m) }
            else -> Unit
        }
    }

    private fun authenticate(p: Pending, hello: PeerFromClient.Hello, m: PeerFromClient.Auth) {
        val hostId = identity?.hostId ?: return
        if (p.asking) return
        blocked.firstOrNull { it.deviceId == hello.deviceId }?.let { b ->
            val left = b.until - System.currentTimeMillis()
            if (left > 0) return reject(p, AuthFailReason.DENIED, minOf(left, MAX_WAIT_MS))
        }
        if (full(hello.deviceId)) return reject(p, AuthFailReason.BUSY)
        if (m.method == AuthMethod.PROMPT) {
            if (gate.open) return reject(p, AuthFailReason.BUSY)
            if (gate.waitMs > 0) return reject(p, AuthFailReason.DENIED, gate.waitMs)
            gate.ask()
            p.asking = true
            p.timer.cancel()
            p.timer = scope.after(PROMPT_MS) { if (pending[p.id] === p) settle(p, false, AuthFailReason.TIMEOUT) }
            signal.relay(p.id, PeerFromHost.AuthPending)
            return show()
        }
        val ctx = DeskCrypto.Context(hostId, m.method, hello.clientNonce, p.nonce, hello.deviceId)
        when (val v = auth.check(ctx, m.mac)) {
            is Verdict.Let -> accept(p, hello, v.way, DeskCrypto.sessionKey(v.key, ctx), v.proof, v.resumed, v.level)
            Verdict.Wrong -> refuse(p, AuthFailReason.WRONG_CREDENTIALS, null)
            is Verdict.Locked -> refuse(p, AuthFailReason.LOCKED, v.retryAfterMs)
        }
    }

    private fun settle(p: Pending, allow: Boolean, why: AuthFailReason, level: SessionLevel? = null) {
        p.asking = false
        gate.done(allow)
        if (!allow) reject(p, why) else if (full(p.hello!!.deviceId)) reject(p, AuthFailReason.BUSY) else accept(p, p.hello!!, Way.PROMPT, null, "", false, level ?: levels.getValue(Way.PROMPT))
        show()
    }

    /** The same device takes the place of its own session, so that one does not count. */
    private fun full(deviceId: String) = seats.values.count { it.hello.deviceId != deviceId } >= if (limits.free) 1 else MAX_GUESTS

    private fun refuse(p: Pending, reason: AuthFailReason, retryAfterMs: Long?) {
        if (++p.failures >= MAX_TRIES) return reject(p, reason, retryAfterMs)
        signal.relay(p.id, PeerFromHost.AuthFail(reason, retryAfterMs?.toDouble()))
    }

    private fun reject(p: Pending, reason: AuthFailReason, retryAfterMs: Long? = null) {
        signal.relay(p.id, PeerFromHost.AuthFail(reason, retryAfterMs?.toDouble()))
        forget(p.id)
        signal.end(p.id, if (reason == AuthFailReason.BUSY) SessionEndReason.BUSY else if (reason == AuthFailReason.TIMEOUT) SessionEndReason.TIMEOUT else SessionEndReason.AUTH_FAILED)
    }

    private fun deadline(id: String, ms: Long) = scope.after(ms) { pending[id]?.let { reject(it, AuthFailReason.TIMEOUT) } }

    private fun forget(id: String) {
        val p = pending.remove(id) ?: return
        p.timer.cancel()
        if (p.asking) {
            gate.done(false)
            show()
        }
    }

    /** What both the user of this device and the owner of the server allow. */
    private fun rights(granted: SessionLevel, most: SessionLevel): Permissions {
        val level = maxOf(granted, most)
        val use = level != SessionLevel.VIEW
        val all = level == SessionLevel.FULL
        return Permissions(input = use && platform.controllable, clipboard = use, files = false, audio = false, system = all && platform.controllable, record = all)
    }

    private fun accept(p: Pending, hello: PeerFromClient.Hello, way: Way, key: ByteArray?, proof: String, resumed: Boolean, level: SessionLevel?) {
        pending.remove(p.id)?.timer?.cancel()
        seats.values.filter { it.hello.deviceId == hello.deviceId }.forEach { close(it.id, ByeReason.REPLACED) }
        val s = Seat(p.id, hello, way, key, platform.peer(p.ice), level ?: levels.getValue(way), level != null)
        seats[p.id] = s
        s.timer = scope.after(CONNECT_MS) { if (!s.linked) close(s.id, null) }
        signal.relay(p.id, PeerFromHost.AuthOk(proof, s.permissions, p.ice.ifEmpty { null }))
        limits.came(p.id, hello.deviceId, resumed)
        s.peer.onState = { state ->
            when (state) {
                PeerState.CONNECTED -> {
                    s.timer?.cancel()
                    s.linked = true
                    people()
                    show()
                }
                PeerState.DISCONNECTED -> {
                    platform.input(InputMessage.Release)
                    s.timer?.cancel()
                    s.timer = scope.after(LOST_MS) { close(s.id, null) }
                }
                PeerState.FAILED, PeerState.CLOSED -> close(s.id, null)
                PeerState.CONNECTING -> Unit
            }
        }
        s.peer.onOpen = { label -> if (label == ChannelLabel.CONTROL) welcome(s) }
        s.peer.onText = { label, text -> if (seats[s.id] === s) if (label == ChannelLabel.INPUT) input(s, text) else if (label == ChannelLabel.CONTROL) control(s, text) }
        val early = ArrayList<IceCandidate?>()
        var offered = false
        s.peer.onCandidate = { if (offered) signal.relay(s.id, PeerFromHost.Ice(it)) else early.add(it) }
        scope.launch {
            val sdp = try {
                s.peer.offer()
            } catch (_: java.io.IOException) {
                return@launch close(s.id, null)
            }
            if (seats[s.id] !== s) return@launch
            signal.relay(s.id, PeerFromHost.Offer(sdp, key?.let { DeskCrypto.sdpMac(it, DeskCrypto.SdpType.OFFER, sdp) } ?: ""))
            offered = true
            early.forEach { signal.relay(s.id, PeerFromHost.Ice(it)) }
        }
    }

    private fun answered(s: Seat, m: PeerFromClient.Answer) {
        if (s.answered) return
        // A wrong MAC means someone between the two ends changed the fingerprint.
        if (!DeskCrypto.safeEqual(s.key?.let { DeskCrypto.sdpMac(it, DeskCrypto.SdpType.ANSWER, m.sdp) } ?: "", m.mac)) return close(s.id, null)
        s.answered = true
        scope.launch {
            try {
                s.peer.answer(m.sdp)
            } catch (_: java.io.IOException) {
                return@launch close(s.id, null)
            }
            s.early.forEach(s.peer::add)
            s.early.clear()
        }
    }

    // -------------------------------------------------------------- session

    private fun welcome(s: Seat) {
        if (s.ready || seats[s.id] !== s) return
        s.ready = true
        s.say(ControlFromHost.Welcome(name.cut(64), s.permissions, listOf(platform.display), platform.display.id, QualityPreset.AUTO, if (platform.tv) FEATURES + Feature.TV else FEATURES))
        s.say(ControlFromHost.Token(auth.issueResume(s.hello.deviceId, s.way, s.granted.takeIf { s.chosen }), null, false))
        sayLimit(s)
        if (s.has(Feature.PRESENCE)) s.say(ControlFromHost.Presence(presence))
        if (!platform.controllable && s.granted != SessionLevel.VIEW) s.notice(NoticeCode.ACTION_FAILED, t("對方尚未開啟控制權限，目前只能觀看（PD-716）"))
        people()
    }

    private fun sayLimit(s: Seat) {
        if (s.has(Feature.LIMIT)) s.say(ControlFromHost.Limit(limits.leftMs(s.id)))
    }

    private fun people() {
        val all = seats.values.filter { it.linked }
        val list = all.map { Person(it.id, it.name, it.permissions.input, it.recording) }
        for (s in all) if (s.has(Feature.PEOPLE)) s.say(ControlFromHost.People(s.id, list))
    }

    private fun allow(s: Seat) {
        val rights = rights(s.granted, s.level)
        if (rights == s.permissions) return
        s.permissions = rights
        if (!rights.input) platform.input(InputMessage.Release)
        if (!rights.record) s.recording = false
        s.say(ControlFromHost.PermissionsChanged(rights))
        people()
    }

    private fun input(s: Seat, text: String) {
        val m = InputMessage.parse(text) ?: return
        if (m == InputMessage.Release || s.permissions.input) platform.input(m) else s.notice(NoticeCode.PERMISSION_DENIED, "input")
    }

    private fun control(s: Seat, text: String) {
        when (val m = ControlFromClient.parse(text) ?: return) {
            is ControlFromClient.SetDisplay -> s.say(ControlFromHost.Displays(listOf(platform.display), platform.display.id))
            is ControlFromClient.SetQuality -> {
                s.peer.quality(m.quality)
                s.say(ControlFromHost.Quality(m.quality))
            }
            is ControlFromClient.Clipboard -> if (s.permissions.clipboard) platform.clipboard(m.text) else s.notice(NoticeCode.PERMISSION_DENIED, "clipboard")
            is ControlFromClient.Nav -> nav(s, m.key)
            is ControlFromClient.System -> if (!s.permissions.system) s.notice(NoticeCode.PERMISSION_DENIED, "system") else if (m.action == SystemAction.LOCK) nav(s, NavKey.LOCK) else s.notice(NoticeCode.ACTION_FAILED, t("無法執行（PD-708）"))
            is ControlFromClient.Recording -> {
                s.recording = m.on && s.permissions.record
                people()
            }
            is ControlFromClient.Badge -> if (limits.badge(s.id, m.badge) != null) meet(s, m.badge)
            is ControlFromClient.Trust -> {
                val token = auth.trust(s.hello.deviceId, s.name, s.way)
                if (token != null) s.say(ControlFromHost.Token(token, null, true)) else s.notice(NoticeCode.PERMISSION_DENIED, t("無法信任這台裝置（PD-701）"))
            }
            is ControlFromClient.Ping -> s.say(ControlFromHost.Pong(m.id))
            is ControlFromClient.Bye -> close(s.id, null, left = true)
            else -> Unit
        }
    }

    /** Somebody who is signed in is shown with their name and what their device calls itself. */
    private fun meet(s: Seat, badge: String) = scope.launch {
        val person = platform.person(badge) ?: return@launch
        if (seats[s.id] !== s) return@launch
        s.name = clean(t("{name}的{device}", "name" to person, "device" to clean(s.hello.clientName))).cut(64)
        people()
        show()
    }

    private fun nav(s: Seat, key: NavKey) {
        if (!s.permissions.input) s.notice(NoticeCode.PERMISSION_DENIED, "input")
        else if (!platform.nav(key)) s.notice(NoticeCode.ACTION_FAILED, t("無法執行（PD-708）"))
    }

    /** `bye` null: the link broke, or the other side left. */
    private fun close(id: String, bye: ByeReason?, left: Boolean = false) {
        val s = seats.remove(id) ?: return
        over = left || bye != null
        s.timer?.cancel()
        platform.input(InputMessage.Release)
        if (bye != null) s.say(ControlFromHost.Bye(if ((bye == ByeReason.TIME_LIMIT || bye == ByeReason.GUEST_LIMIT) && !s.has(Feature.LIMIT)) ByeReason.CLOSED_BY_HOST else bye))
        if (bye == ByeReason.CLOSED_BY_HOST) auth.dropResume(s.hello.deviceId) else auth.parkResume(s.hello.deviceId)
        limits.left(id, cut = bye == null && !left)
        s.peer.onState = null
        s.peer.onText = null
        s.peer.onOpen = null
        s.peer.onCandidate = null
        s.peer.close()
        signal.end(id, when {
            left -> SessionEndReason.CLIENT_LEFT
            bye == ByeReason.HOST_QUIT -> SessionEndReason.HOST_LEFT
            bye == ByeReason.REPLACED -> SessionEndReason.REPLACED
            bye != null -> SessionEndReason.CLOSED_BY_HOST
            else -> SessionEndReason.ERROR
        })
        // Whoever was connected could read the password on the screen.
        if (s.linked) rotate()
        save()
        people()
        show()
    }

    companion object {
        /** In the secure store. */
        private const val STORE = "pd.host"
        private const val HANDSHAKE_MS = 60_000L
        private const val PROMPT_MS = 30_000L
        private const val CONNECT_MS = 30_000L
        private const val LOST_MS = 8_000L
        private const val MAX_PENDING = 16
        private const val MAX_TRIES = 5
        private const val MAX_BLOCKED = 50
        /** What others hear about how long; not for how long it really is. */
        private const val MAX_WAIT_MS = 3_600_000L
        const val MAX_GUESTS = 5
        val FEATURES = setOf(Feature.PEOPLE, Feature.RECORD, Feature.AUTO, Feature.PRESENCE, Feature.LIMIT, Feature.TOUCH)

        /** The name comes from a stranger and is shown in a security question. */
        internal fun clean(raw: String): String =
            raw.map { if (it.isISOControl() || Character.getType(it) == Character.FORMAT.toInt()) ' ' else it }.joinToString("").replace(Regex("\\s+"), " ").trim().ifEmpty { t("未命名裝置") }
    }
}
