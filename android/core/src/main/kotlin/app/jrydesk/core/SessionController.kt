package app.jrydesk.core

import java.io.IOException
import java.util.concurrent.Executors
import kotlin.math.max
import kotlinx.coroutines.CoroutineDispatcher
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.asCoroutineDispatcher
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext

enum class Phase {
    IDLE, CONNECTING,
    /** Password form. */
    AUTH,
    VERIFYING,
    /** Form for the code of the authenticator app. */
    CODE,
    /** Magic packets are on their way, trying until it answers. */
    WAKING,
    /** Someone must press Accept on the PC. */
    PENDING,
    /** Authenticated, waiting for the picture. */
    STARTING,
    CONNECTED, RECONNECTING, ENDED,
}

data class ChatItem(val id: Long, val mine: Boolean, val text: String, val at: Double)

data class ToastAction(val label: String, val run: () -> Unit)

data class Toast(
    val id: Long, val text: String,
    /** Offers to copy this text. */
    val copy: String? = null, val actions: List<ToastAction> = emptyList(),
    /** Until the user closes it. */
    val stay: Boolean = false,
    /** Takes the place of the last one with this key. */
    val key: String? = null,
)

data class ClipboardItem(val text: String, val at: Long)

/** `inside` is false while the cursor is on another display. */
data class RemoteCursor(val x: Double, val y: Double, val inside: Boolean)

/** What the screen shows when it is not the desktop. `service`: it can be seen and used from here. */
data class DeskState(val where: DeskPlace = DeskPlace.USER, val service: Boolean = false)

data class SessionState(
    val phase: Phase = Phase.IDLE, val server: ServerAddress? = null, val hostId: String = "", val hostName: String = "",
    val methods: List<AuthMethod> = emptyList(), val error: FailureCode? = null,
    /** Epoch ms until which the host refuses passwords. */
    val lockedUntil: Long = 0,
    /** Epoch ms until which the host shows no further accept dialog. */
    val promptBlockedUntil: Long = 0,
    /** False when nothing proved the identity of the host (prompt login). */
    val verified: Boolean = false,
    val permissions: Permissions = Permissions.NONE, val displays: List<DisplayInfo> = emptyList(), val activeDisplayId: String = "",
    val quality: QualityPreset = QualityPreset.BALANCED, val audio: Boolean = false, val unstable: Boolean = false, val rttMs: Double? = null,
    val chat: List<ChatItem> = emptyList(), val unread: Int = 0, val clipboard: ClipboardItem? = null, val toasts: List<Toast> = emptyList(),
    /** What both sides can do beyond 2.0. */
    val features: Set<Feature> = emptySet(),
    /** Everyone at this PC, with this device. */
    val people: List<Person> = emptyList(), val you: String = "", val desk: DeskState = DeskState(),
    /** The screen of the PC is black for the people in front of it. */
    val privacy: Boolean = false, val clip: ClipState = ClipState(),
    /** Epoch ms at which the recording began. */
    val recordingSince: Long? = null,
    /** Windows has just been signed in to: the connection moves to the desktop of the user. */
    val handoff: Boolean = false,
    /** Epoch ms at which the free plan ends this connection; null: it may last. */
    val limitUntil: Long? = null,
    /** Epoch ms until which a sleeping PC gets the chance to answer. */
    val wakeUntil: Long = 0,
) {
    val activeDisplay get() = displays.firstOrNull { it.id == activeDisplayId }

    /** Both sides have the feature, and the PC lets this device use it. */
    fun can(feature: Feature, permission: (Permissions) -> Boolean = { true }) = feature in features && permission(permissions)
}

interface Recording {
    /** Returns when everything has been written. Throws when nothing playable came of it. */
    suspend fun stop()
}

/** What the app adds to a session. */
interface SessionPlatform {
    /** Records what `peer` receives. `failed` may be called from this thread later, when it cannot go on. */
    suspend fun record(peer: PeerLink, width: Int, height: Int, sound: Boolean, failed: () -> Unit): Recording
    /** Something was copied on the PC: it can be fetched, is here, or could not be fetched. */
    fun clipArrived(offer: ClipState.Offered)
    fun printArrived(offer: Offer, saved: Saved)
}

/** The one session of this app: login, tokens, reconnecting, and everything the screens show. */
class SessionController(
    private val store: Store, private val links: LinkFactory, clientName: String, private val scope: CoroutineScope,
    val transfers: TransferCenter, private val clock: Clock = SystemClock, private val io: CoroutineDispatcher = Dispatchers.IO,
    /** Threads for connections of tunnels, which each block one or two. */
    tunnelThreads: CoroutineDispatcher = Executors.newCachedThreadPool { Thread(it, "tunnel").apply { isDaemon = true } }.asCoroutineDispatcher(),
) {
    private val clientName = clientName.cut(64)
    internal var derive: KeyDeriver = { password, salt, iterations ->
        withContext(Dispatchers.Default) { DeskCrypto.deriveKey(password, salt, iterations) }
    }
    internal var ownNetworks: () -> List<OwnNetwork> = OwnNetwork::all
    private var noDoorUntil = 0L
    internal var wakeNearby: suspend (WakeInfo) -> Unit = { withContext(io) { Waker.wakeNearby(it) } }

    private val now = MutableStateFlow(SessionState())
    val state: StateFlow<SessionState> = now.asStateFlow()
    private val s get() = now.value
    private fun set(change: SessionState.() -> SessionState) {
        now.value = now.value.change()
    }

    var platform: SessionPlatform? = null
    /** What shows the plan of this device to a computer. */
    var badge: () -> String? = { null }
    /** What lets this device through to the computers of that server. */
    var pass: (ServerAddress) -> String? = { null }
    /** Host cursor, many times a second. */
    var onCursor: ((RemoteCursor) -> Unit)? = null
    /** Takes a text that was copied on the PC, if both clipboards are to be equal. */
    var onClipboard: ((String) -> Unit)? = null
    var cursor: RemoteCursor? = null
        private set

    private var conn: HostConnection? = null
    /** Waits for the challenge; dropped as soon as it has been used. */
    private var credential: Credential? = null
    private var usedToken: TokenKind? = null
    private var trustWanted = false
    private var trustAskedAt = 0L
    private var wantedDisplay: String? = null
    private var wantedQuality: QualityPreset? = null

    private var lostAt = 0L
    private var attempt = 0
    private var attempts = emptyList<Long>()
    private var retryTimer: Job? = null
    private var pingTimer: Job? = null
    private var watchTimer: Job? = null
    private var probeTimer: Job? = null
    private var limitTimer: Job? = null
    /** The fewest minutes that have been announced as left. */
    private var limitTold = Int.MAX_VALUE
    private val pings = HashMap<Double, Long>()
    private var nextId = 1L
    private var chatOpen = false
    private var recording: Recording? = null
    private var recordingJob: Job? = null
    private var wakeSocket: SignalSocket? = null

    val input = InputSender(transmit = { conn?.sendInput(it) }, congested = { conn?.inputCongested ?: false }).apply { enabled = false }
    val tunnel = TunnelClient(scope, tunnelThreads, store)
    val clip = ClipLink(
        scope, transfers,
        object : ClipLink.Owner {
            override fun send(msg: ControlFromClient) = conn?.sendControl(msg) ?: false
            override fun changed(state: ClipState) = set { copy(clip = state) }
            override val auto get() = store.prefs.value.autoPictures
            override fun arrived(offer: ClipState.Offered) = platform?.clipArrived(offer) ?: Unit
            override fun printed(offer: Offer, saved: Saved) = platform?.printArrived(offer, saved) ?: Unit
            override fun printGone(id: String) = dismissKey(printKey(id))
        },
    )

    // ----------------------------------------------------------------- login

    fun connect(server: ServerAddress, hostId: String, password: String? = null) {
        begin(server, hostId)
        credential = if (password.isNullOrEmpty()) pickToken() else Credential.Password(password)
        open()
    }

    private fun begin(server: ServerAddress, hostId: String) {
        val id = HostId.normalize(hostId) ?: hostId
        // Transfers wait for the same computer, and for no other.
        val again = s.hostId == id && s.server == server
        leave()
        trustWanted = false
        limitTold = Int.MAX_VALUE
        wantedDisplay = null
        wantedQuality = null
        if (!again) transfers.reset()
        set { SessionState(Phase.CONNECTING, server, id, store.host(id)?.displayName ?: "", toasts = toasts) }
        usedToken = null
    }

    /** After a failure: the same computer again, with the credential if it was never used. */
    fun retry() {
        connect(s.server ?: return, s.hostId, (credential as? Credential.Password)?.password)
    }

    fun submitPassword(password: String, trust: Boolean) {
        trustWanted = trust
        login(Credential.Password(password))
    }

    fun submitCode(code: String) {
        val conn = conn
        if (conn?.readyForCode != true) return showForm(FailureCode.AUTH_TIMEOUT)
        set { copy(phase = Phase.VERIFYING, error = null) }
        conn.submitCode(code)
    }

    fun requestAccept() {
        trustWanted = false
        login(Credential.Prompt)
    }

    private fun login(cred: Credential) {
        usedToken = null
        set { copy(error = null) }
        if (conn?.readyForCredential == true) return use(cred)
        credential = cred
        set { copy(phase = Phase.CONNECTING) }
        open()
    }

    /** Back to the home screen, ending the session for good. */
    fun disconnect() {
        val id = s.hostId
        leave()
        if (id.isNotEmpty()) store.setToken(TokenKind.RESUME, id, null)
        transfers.reset()
        set { SessionState(toasts = toasts.filter { it.stay }) }
    }

    private fun leave() {
        retryTimer?.cancel()
        closeWakeSocket()
        credential = null
        input.releaseAll()
        dropConnection(intended = true)
    }

    private fun dropConnection(intended: Boolean) {
        stopRecording()
        clip.reset()
        // The next welcome says it anew.
        tunnel.allow(false)
        tunnel.detach()
        pingTimer?.cancel()
        watchTimer?.cancel()
        probeTimer?.cancel()
        limitTimer?.cancel()
        pings.clear()
        cursor = null
        val old = conn
        conn = null
        old?.close(if (intended) SessionEndReason.CLIENT_LEFT else SessionEndReason.ERROR, sayBye = intended)
        input.enabled = false
        input.forget()
        transfers.detach()
    }

    private fun pickToken(): Credential? {
        for (kind in TokenKind.entries) {
            val t = store.token(kind, s.hostId) ?: continue
            if (t.expiresAt != null && t.expiresAt < clock.now) {
                store.setToken(kind, s.hostId, null)
                continue
            }
            usedToken = kind
            return Credential.Token(t.token)
        }
        usedToken = null
        return null
    }

    private fun open() {
        val server = s.server ?: return
        dropConnection(intended = s.phase != Phase.RECONNECTING)
        attempts = attempts + clock.now
        lateinit var c: HostConnection
        c = HostConnection(s.hostId, store.deviceId, clientName, OFFERED, server.webSocketUrl, pass(server), doorTo(s.hostId), links, scope, derive) { if (conn === c) onEvent(it) }
        conn = c
        c.start()
    }

    /** One that just failed gets a rest: the way through the server works everywhere. */
    private fun doorTo(id: String) = if (clock.now < noDoorUntil) null else store.lan(id)?.door(ownNetworks())

    private fun onEvent(e: HostConnection.Event) {
        when (e) {
            is HostConnection.Event.Challenged -> onChallenge(e.challenge)
            HostConnection.Event.Pending -> set { copy(phase = Phase.PENDING) }
            is HostConnection.Event.CodeWanted -> set { copy(phase = Phase.CODE, error = if (e.retry) FailureCode.WRONG_CODE else null) }
            is HostConnection.Event.Authenticated -> onAuthenticated(e.method, e.permissions)
            is HostConnection.Event.AuthFailed -> onAuthFailed(e.reason, e.retryAfterMs?.toLong())
            is HostConnection.Event.Control -> onControl(e.msg)
            is HostConnection.Event.FileChannel -> transfers.attach(e.channel)
            is HostConnection.Event.TunnelChannel -> tunnel.attach(e.channel)
            is HostConnection.Event.Unstable -> set { copy(unstable = e.value) }
            HostConnection.Event.DoorMissed -> noDoorUntil = clock.now + DOOR_REST_MS
            is HostConnection.Event.Closed -> {
                if (conn?.direct == true && (e.code == FailureCode.WEBRTC_FAILED || e.code == FailureCode.NO_RESPONSE)) noDoorUntil = clock.now + DOOR_REST_MS
                onClosed(e.code)
            }
        }
    }

    private fun use(cred: Credential) {
        if (s.phase != Phase.RECONNECTING) set { copy(phase = Phase.VERIFYING) }
        conn?.authenticate(cred)
    }

    private fun onChallenge(c: PeerFromHost.Challenge) {
        set { copy(methods = c.methods, hostName = hostName.ifEmpty { c.hostName }) }
        val cred = credential
        credential = null
        if (cred != null) use(cred) else showForm(null)
    }

    private fun showForm(error: FailureCode?) {
        retryTimer?.cancel()
        set { copy(phase = Phase.AUTH, error = error, wakeUntil = 0) }
    }

    private fun onAuthenticated(method: AuthMethod, permissions: Permissions) {
        val verified = method == AuthMethod.PASSWORD ||
            method == AuthMethod.TOKEN && usedToken?.let { store.token(it, s.hostId)?.verified } == true
        set {
            copy(
                verified = verified, permissions = permissions, error = null, lockedUntil = 0,
                phase = if (phase == Phase.RECONNECTING) phase else Phase.STARTING,
            )
        }
        store.touchHost(s.hostId, store.host(s.hostId)?.name ?: s.hostName, s.server)
    }

    private fun onAuthFailed(reason: AuthFailReason, retryAfterMs: Long?) {
        val phase = s.phase
        if (reason == AuthFailReason.WRONG_CREDENTIALS) {
            val used = usedToken ?: return showForm(FailureCode.AUTH_WRONG_CREDENTIALS)
            store.setToken(used, s.hostId, null)
            return pickToken()?.let(::use) ?: showForm(FailureCode.TOKEN_REJECTED)
        }
        dropConnection(intended = false)
        if (reason == AuthFailReason.TIMEOUT && phase == Phase.RECONNECTING) return scheduleRetry(FailureCode.AUTH_TIMEOUT)
        if (reason == AuthFailReason.LOCKED) set { copy(lockedUntil = clock.now + (retryAfterMs ?: 60_000)) }
        if (reason == AuthFailReason.DENIED && retryAfterMs != null) set { copy(promptBlockedUntil = clock.now + retryAfterMs) }
        showForm(FailureCode.of(reason))
    }

    private fun onClosed(code: FailureCode) {
        val phase = s.phase
        dropConnection(intended = false)
        when {
            // The host stopped waiting while the password was being typed; submitting opens a new connection.
            phase == Phase.AUTH -> Unit
            phase == Phase.CODE -> showForm(FailureCode.AUTH_TIMEOUT)
            clock.now < s.wakeUntil && code in ASLEEP -> {
                set { copy(phase = Phase.WAKING) }
                retryIn(WAKE_EVERY_MS)
            }
            (phase == Phase.CONNECTED || phase == Phase.RECONNECTING) && code in TRANSIENT -> scheduleRetry(code)
            else -> {
                if (phase == Phase.CONNECTED || phase == Phase.RECONNECTING) store.setToken(TokenKind.RESUME, s.hostId, null)
                endWith(if (s.wakeUntil > 0 && code in ASLEEP) FailureCode.WAKE_FAILED else code)
            }
        }
    }

    private fun endWith(code: FailureCode) = set { copy(phase = Phase.ENDED, error = code, wakeUntil = 0, limitUntil = null) }

    // ---------------------------------------------------------------- waking

    /** Asks for magic packets, here and from its neighbours, and tries to connect until it answers. */
    fun wake(server: ServerAddress, hostId: String) {
        begin(server, hostId)
        val wake = store.host(s.hostId)?.wake ?: return endWith(FailureCode.WAKE_FAILED)
        set { copy(phase = Phase.WAKING, wakeUntil = clock.now + WAKE_MS) }
        scope.launch {
            try {
                wakeNearby(wake)
            } catch (_: IOException) {
                // Not on a network at all; the neighbours are asked anyway.
            }
        }
        askNeighbours(server, wake)
        retryIn(WAKE_EVERY_MS)
    }

    private fun askNeighbours(server: ServerAddress, wake: WakeInfo) {
        val socket = links.makeSocket(server.webSocketUrl)
        wakeSocket = socket
        socket.onOpen = { socket.send(ToServer.ClientWake(Limits.PROTOCOL_VERSION, s.hostId, wake.key, pass(server)).encode()) }
        socket.onText = { text ->
            // Without a helper, the packets of this phone may still do it.
            val msg = FromServer.parse(text)
            if (msg is FromServer.ClientWoken || msg is FromServer.Error) closeWakeSocket()
        }
        socket.open()
    }

    private fun closeWakeSocket() {
        val socket = wakeSocket ?: return
        wakeSocket = null
        socket.onOpen = null
        socket.onText = null
        socket.close()
    }

    // ---------------------------------------------------------- reconnecting

    private fun scheduleRetry(code: FailureCode) {
        if (s.phase != Phase.RECONNECTING) {
            lostAt = clock.now
            attempt = 0
            set {
                copy(
                    phase = Phase.RECONNECTING, unstable = false, rttMs = null, handoff = code == FailureCode.BYE_HANDOFF,
                    people = emptyList(), desk = DeskState(), limitUntil = null,
                )
            }
        }
        if (clock.now - lostAt > RECONNECT_WINDOW_MS) return endWith(FailureCode.CONNECTION_LOST)
        val backoff = BACKOFF_MS[attempt.coerceAtMost(BACKOFF_MS.lastIndex)]
        attempt++
        retryIn(
            when (code) {
                FailureCode.SIGNAL_RATE_LIMITED -> RATE_LIMIT_WAIT_MS
                FailureCode.BYE_HANDOFF -> 0
                else -> backoff
            },
        )
    }

    private fun retryIn(ms: Long) {
        retryTimer?.cancel()
        attempts = attempts.filter { clock.now - it < 60_000 }
        val max = if (s.phase == Phase.WAKING) MAX_WAKE_ATTEMPTS_PER_MINUTE else MAX_ATTEMPTS_PER_MINUTE
        val oldest = attempts.getOrNull(attempts.size - max)
        val wait = maxOf(ms, if (oldest == null) 0 else oldest + 60_000 - clock.now)
        retryTimer = scope.after(wait) {
            if (s.phase != Phase.RECONNECTING && s.phase != Phase.WAKING || conn != null) return@after
            credential = pickToken()
            if (credential != null || s.phase == Phase.WAKING) open() else showForm(FailureCode.TOKEN_REJECTED)
        }
    }

    fun retryNow() {
        when (s.phase) {
            Phase.RECONNECTING, Phase.WAKING -> if (conn == null) retryIn(0)
            Phase.ENDED -> retry()
            else -> Unit
        }
    }

    /** The phone may have kept this app from running. */
    fun willEnterForeground() {
        if (s.phase == Phase.RECONNECTING || s.phase == Phase.WAKING) {
            attempt = 0
            return retryNow()
        }
        val conn = conn
        if (s.phase != Phase.CONNECTED || conn == null) return
        if (!conn.alive) return onClosed(FailureCode.CONNECTION_LOST)
        // Earlier unanswered pings say nothing, and a new one shall not have to wait.
        pings.clear()
        probeTimer?.cancel()
        val probe = ping()
        // Only this one counts: the next of the heartbeat may just be on its way.
        probeTimer = scope.after(RESUME_PROBE_MS) { if (probe in pings) onClosed(FailureCode.CONNECTION_LOST) }
    }

    fun didEnterBackground() = input.releaseAll()

    private fun ping(): Double {
        val id = (nextId++).toDouble()
        if (conn?.sendControl(ControlFromClient.Ping(id)) == true) pings[id] = clock.uptime
        return id
    }

    private fun heartbeat() {
        pingTimer?.cancel()
        pingTimer = scope.launch {
            ping()
            while (true) {
                delay(PING_MS)
                if (pings.size >= 3) onClosed(FailureCode.CONNECTION_LOST) else ping()
            }
        }
    }

    private fun watchPictures() {
        watchTimer?.cancel()
        if (!s.can(Feature.AUTO)) return
        val slow = SlowWatch()
        watchTimer = scope.launch {
            while (true) {
                delay(WATCH_MS)
                slow.add(stats())?.let { conn?.sendControl(ControlFromClient.Behind(it)) }
            }
        }
    }

    // -------------------------------------------------------------- messages

    private fun onControl(msg: ControlFromHost) {
        when (msg) {
            is ControlFromHost.Welcome -> onWelcome(msg)
            is ControlFromHost.Displays -> set { copy(displays = msg.displays, activeDisplayId = msg.activeDisplayId) }
            is ControlFromHost.PermissionsChanged -> onPermissions(msg.permissions)
            is ControlFromHost.Quality -> set { copy(quality = msg.quality) }
            is ControlFromHost.Cursor -> RemoteCursor(msg.x, msg.y, msg.inside).let {
                cursor = it
                onCursor?.invoke(it)
            }
            is ControlFromHost.Clipboard -> if (msg.text.isNotEmpty()) {
                clip.dropOffer()
                set { copy(clipboard = ClipboardItem(msg.text, clock.now)) }
                onClipboard?.takeIf { store.prefs.value.autoPictures }?.invoke(msg.text) ?: toast(t("電腦剪貼簿有新內容"), copy = msg.text)
            }
            is ControlFromHost.Chat -> {
                addChat(false, msg.text, msg.at)
                // In a group the text begins with the name of the sender already.
                if (!chatOpen) toast("${s.hostName}：${msg.text.cut(80)}")
            }
            is ControlFromHost.Token -> onToken(msg)
            is ControlFromHost.Pong -> {
                val sent = pings[msg.id] ?: return
                pings.clear()
                set { copy(rttMs = (clock.uptime - sent).toDouble()) }
            }
            is ControlFromHost.Notice -> onNotice(msg)
            is ControlFromHost.People -> onPeople(msg)
            is ControlFromHost.Desk -> set { copy(desk = DeskState(msg.where, msg.service)) }
            is ControlFromHost.Privacy -> set { copy(privacy = msg.on) }
            is ControlFromHost.Offered -> clip.onOffer(msg.offer)
            is ControlFromHost.OfferGone -> clip.onGone(msg.id)
            is ControlFromHost.ClipDone -> clip.onDone(msg.id, msg.ok)
            is ControlFromHost.Lan -> store.setLan(s.hostId, msg.lan)
            is ControlFromHost.Wake -> store.setWake(s.hostId, msg.wake)
            is ControlFromHost.Presence -> store.setPresence(s.hostId, msg.key)
            is ControlFromHost.Limit -> onLimit(msg.leftMs)
            is ControlFromHost.Wallpaper -> store.setCover(s.hostId, msg.image)
            is ControlFromHost.Bye -> Unit
        }
    }

    /** Also when the plan has changed meanwhile. */
    fun showBadge() {
        if (s.phase != Phase.CONNECTED || !s.can(Feature.LIMIT)) return
        badge()?.let { conn?.sendControl(ControlFromClient.Badge(it)) }
    }

    private fun onLimit(leftMs: Long?) {
        limitTimer?.cancel()
        set { copy(limitUntil = leftMs?.let { clock.now + it }) }
        if (leftMs == null) {
            limitTold = Int.MAX_VALUE
            return dismissKey(LIMIT_KEY)
        }
        val end = clock.uptime + leftMs
        limitTimer = scope.launch {
            for (minutes in LIMIT_NOTICES) {
                delay(max(0, end - clock.uptime - minutes * 60_000L))
                val left = ((end - clock.uptime + 59_999) / 60_000).toInt()
                // Late to the party: only the last of the missed ones is still true.
                if (left < 1 || minutes >= limitTold || LIMIT_NOTICES.any { it in left..<minutes }) continue
                limitTold = minutes
                toast(t("連線在 {n} 分鐘後結束", "n" to left), key = LIMIT_KEY)
            }
        }
    }

    private fun onPermissions(new: Permissions) {
        val lostInput = s.permissions.input && !new.input
        set { copy(permissions = new) }
        input.enabled = new.input
        if (lostInput) input.forget()
        if (!new.audio && s.audio) {
            conn?.peer?.setAudioEnabled(false)
            set { copy(audio = false) }
        }
        if (s.recordingSince != null && !new.record) {
            stopRecording()
            toast(t("錄影已停止並存檔"))
        }
        applyPermissions()
    }

    private fun applyPermissions() {
        transfers.permitted = s.permissions.files
        tunnel.allow(s.can(Feature.TUNNEL) { it.tunnel })
    }

    private fun onNotice(msg: ControlFromHost.Notice) {
        if (msg.code == NoticeCode.ACTION_FAILED) return toast(msg.detail?.ifEmpty { null } ?: FailureText(t("無法完成"), 703).line)
        if (trustAskedAt > 0 && clock.now - trustAskedAt < TRUST_REPLY_MS) {
            trustAskedAt = 0
            return toast(FailureText(t("無法信任這台裝置"), 701).line)
        }
        // detail is either a permission key or a sentence meant for the user.
        toast(msg.detail?.takeIf { it.isNotEmpty() && Permissions.ALL.json[it] == null } ?: FailureText(t("沒有這項權限"), 702).line)
    }

    private fun onPeople(msg: ControlFromHost.People) {
        val before = s.people.associateBy { it.id }
        set { copy(you = msg.you, people = msg.people) }
        // Who was here first needs no announcement.
        if (before.isEmpty()) return
        for (p in msg.people) {
            if (p.id == msg.you) continue
            val old = before[p.id]
            if (old == null) toast(t("{name} 也連上了這台電腦", "name" to p.name))
            else if (p.recording && !old.recording) toast(t("{name} 開始錄影", "name" to p.name))
        }
    }

    private fun onWelcome(msg: ControlFromHost.Welcome) {
        val hadPrivacy = s.privacy
        conn?.markEstablished()
        attempt = 0
        store.touchHost(s.hostId, msg.hostName, s.server)
        input.enabled = msg.permissions.input
        set {
            copy(
                phase = Phase.CONNECTED, hostName = store.host(hostId)?.displayName ?: msg.hostName, permissions = msg.permissions,
                displays = msg.displays, activeDisplayId = msg.activeDisplayId, quality = msg.quality, unstable = false, error = null,
                audio = audio && msg.permissions.audio, features = OFFERED.intersect(msg.features.orEmpty()), desk = DeskState(), privacy = false,
                handoff = false, wakeUntil = 0, limitUntil = null,
            )
        }
        applyPermissions()
        showBadge()
        transfers.resume(s.can(Feature.RESUME))
        if (hadPrivacy) toast(t("黑屏已解除"))
        // A new connection starts from the host's defaults; bring back what was chosen before the drop.
        if (s.audio) setAudio(true)
        val quality = wantedQuality ?: if (s.can(Feature.AUTO)) QualityPreset.AUTO else msg.quality
        if (quality != msg.quality && (quality != QualityPreset.AUTO || s.can(Feature.AUTO))) sendQuality(quality)
        wantedDisplay?.takeIf { id -> id != msg.activeDisplayId && msg.displays.any { it.id == id } }?.let(::setDisplay)
        if (trustWanted) {
            trustAskedAt = clock.now
            conn?.sendControl(ControlFromClient.Trust)
        }
        heartbeat()
        watchPictures()
    }

    private fun onToken(msg: ControlFromHost.Token) {
        // Nothing is stored for good unless the user asked for it.
        val keep = msg.persistent && trustWanted
        store.setToken(if (keep) TokenKind.TRUSTED else TokenKind.RESUME, s.hostId, StoredToken(msg.token, msg.expiresAt?.toLong(), s.verified))
        if (!keep) return
        trustWanted = false
        trustAskedAt = 0
        toast(t("已信任此裝置"))
    }

    // --------------------------------------------------------------- actions

    fun setDisplay(id: String) {
        wantedDisplay = id
        conn?.sendControl(ControlFromClient.SetDisplay(id))
    }

    fun setQuality(quality: QualityPreset) {
        wantedQuality = quality
        sendQuality(quality)
    }

    private fun sendQuality(quality: QualityPreset) {
        if (conn?.sendControl(ControlFromClient.SetQuality(quality)) == true) set { copy(quality = quality) }
    }

    fun setAudio(enabled: Boolean) {
        val conn = conn ?: return
        if (!conn.sendControl(ControlFromClient.SetAudio(enabled))) return
        conn.peer?.setAudioEnabled(enabled)
        set { copy(audio = enabled) }
    }

    fun sendClipboard(text: String): Boolean = conn?.sendControl(ControlFromClient.Clipboard(text.cut(Limits.MAX_CLIPBOARD_CHARS))) ?: false

    fun sendChat(text: String): Boolean {
        val body = text.trim().cut(Limits.MAX_CHAT_CHARS)
        val at = clock.now.toDouble()
        if (body.isEmpty() || conn?.sendControl(ControlFromClient.Chat(body, at)) != true) return false
        addChat(true, body, at)
        return true
    }

    fun setChatOpen(open: Boolean) {
        chatOpen = open
        if (open && s.unread > 0) set { copy(unread = 0) }
    }

    /** A key of the phone on the other side. */
    fun nav(key: NavKey) {
        conn?.sendControl(ControlFromClient.Nav(key))
    }

    fun system(action: SystemAction) {
        conn?.sendControl(ControlFromClient.System(action))
    }

    /** The PC answers with `privacy` when its screen really is black. */
    fun setPrivacy(on: Boolean) {
        conn?.sendControl(ControlFromClient.Privacy(on))
    }

    fun makePen(style: PenStyle) = Pen(style, scope, clock) { conn?.sendControl(it) }

    fun startRecording() {
        val peer = conn?.peer ?: return
        val platform = platform ?: return
        if (recording != null || recordingJob?.isActive == true || !s.can(Feature.RECORD) { it.record }) return
        val display = s.activeDisplay
        // Everyone is told before the first picture is kept.
        conn?.sendControl(ControlFromClient.Recording(true))
        set { copy(recordingSince = clock.now) }
        recordingJob = scope.launch {
            try {
                val r = platform.record(peer, display?.width ?: 1920, display?.height ?: 1080, s.permissions.audio) {
                    stopRecording()
                    toast(t("錄影中斷，已存檔"))
                }
                // It may have been stopped before it had begun.
                if (s.recordingSince != null) recording = r else finish(r)
            } catch (_: IOException) {
                if (s.recordingSince == null) return@launch
                set { copy(recordingSince = null) }
                conn?.sendControl(ControlFromClient.Recording(false))
                toast(t("無法開始錄影"))
            }
        }
    }

    fun stopRecording() {
        if (s.recordingSince == null) return
        set { copy(recordingSince = null) }
        conn?.sendControl(ControlFromClient.Recording(false))
        val r = recording ?: return
        recording = null
        scope.launch { finish(r) }
    }

    private suspend fun finish(r: Recording) = try {
        r.stop()
    } catch (_: IOException) {
        toast(t("錄影存檔失敗"))
    }

    suspend fun stats(): LinkStats? = conn?.peer?.stats()

    // ---------------------------------------------------------------- toasts

    fun toast(text: String, copy: String? = null, actions: List<ToastAction> = emptyList(), stay: Boolean = false, key: String? = null) {
        val toast = Toast(nextId++, text, copy, actions, stay, key)
        val others = s.toasts.filter { key == null || it.key != key }
        set { copy(toasts = others.filter { it.stay }.takeLast(MAX_WAITING_TOASTS) + others.filterNot { it.stay }.takeLast(1) + toast) }
        if (!stay) scope.after(if (copy != null || actions.isNotEmpty()) 6000 else 4000) { dismissToast(toast.id) }
    }

    fun dismissToast(id: Long) = set { copy(toasts = toasts.filter { it.id != id }) }
    private fun dismissKey(key: String) = set { copy(toasts = toasts.filter { it.key != key }) }

    private fun addChat(mine: Boolean, text: String, at: Double) {
        val item = ChatItem(nextId++, mine, text, at)
        set { copy(chat = chat.takeLast(MAX_CHAT - 1) + item, unread = if (mine || chatOpen) 0 else unread + 1) }
    }

    companion object {
        /** Features this client has. */
        val OFFERED: Set<Feature> = Feature.entries.toSet()

        private const val LIMIT_KEY = "limit"
        private val LIMIT_NOTICES = listOf(5, 1)

        fun printKey(id: String) = "print $id"

        internal val BACKOFF_MS = longArrayOf(400, 1500, 3000, 6000, 10_000, 15_000)
        private const val RATE_LIMIT_WAIT_MS = 20_000L
        /** The server allows 20 connects a minute per address, which other devices may share. */
        private const val MAX_ATTEMPTS_PER_MINUTE = 10
        private const val MAX_WAKE_ATTEMPTS_PER_MINUTE = 18
        /** Resume tokens live for ten minutes after a drop. */
        private const val RECONNECT_WINDOW_MS = 10 * 60_000L
        private const val PING_MS = 3000L
        private const val WATCH_MS = 1000L
        private const val RESUME_PROBE_MS = 2500L
        private const val TRUST_REPLY_MS = 5000L
        private const val DOOR_REST_MS = 5 * 60_000L
        private const val WAKE_MS = 90_000L
        private const val WAKE_EVERY_MS = 3000L
        private const val MAX_CHAT = 500
        /** Each may hold the only copy of a printed document, so there is room for many. */
        private const val MAX_WAITING_TOASTS = 30

        /** Failures that a later attempt may get past. */
        private val TRANSIENT = setOf(
            FailureCode.SIGNAL_HOST_OFFLINE, FailureCode.SIGNAL_HOST_BUSY, FailureCode.SIGNAL_RATE_LIMITED, FailureCode.SERVER_UNREACHABLE,
            FailureCode.SIGNAL_LOST, FailureCode.NO_RESPONSE, FailureCode.WEBRTC_FAILED, FailureCode.CONNECTION_LOST, FailureCode.END_HOST_LEFT,
            FailureCode.END_TIMEOUT, FailureCode.END_ERROR, FailureCode.END_CLIENT_LEFT, FailureCode.AUTH_TIMEOUT, FailureCode.BYE_HANDOFF,
        )
        /** What a PC that is still starting looks like from here. */
        private val ASLEEP = setOf(
            FailureCode.SIGNAL_HOST_OFFLINE, FailureCode.SIGNAL_RATE_LIMITED, FailureCode.SERVER_UNREACHABLE, FailureCode.SIGNAL_LOST,
            FailureCode.NO_RESPONSE,
        )
    }
}
