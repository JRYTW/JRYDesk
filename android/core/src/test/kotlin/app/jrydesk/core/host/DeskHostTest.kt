package app.jrydesk.core.host

import app.jrydesk.core.*
import java.util.concurrent.Executors
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.asCoroutineDispatcher
import kotlinx.coroutines.launch
import kotlinx.coroutines.test.StandardTestDispatcher
import kotlinx.coroutines.test.TestScope
import kotlinx.coroutines.test.runTest
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.rules.TemporaryFolder

/** The server between a real host and a real client, without any network. */
private class Hub(private val scope: CoroutineScope) {
    inner class Line : SignalSocket {
        override var onOpen: (() -> Unit)? = null
        override var onText: ((String) -> Unit)? = null
        override var onClose: (() -> Unit)? = null
        var closed = false
        override fun open() = post { if (!closed) if (down) onClose?.invoke() else onOpen?.invoke() }
        override fun send(text: String) = post { if (!closed) take(this, ToServer.parse(text) ?: message(text)!!.let { if ((it["t"] as Json.Str).value == "host:sessions") return@post else error(text) }) }
        override fun close() {
            closed = true
            post { if (host === this) host = null }
        }
        fun say(m: FromServer) = post { if (!closed) onText?.invoke(m.encode()) }
    }

    var down = false
    var host: Line? = null
    var plan: HostPlan? = null
    var register: ToServer.HostRegister? = null
    val ids = HashMap<String, String>()
    private val clients = HashMap<String, Line>()

    fun post(job: () -> Unit) {
        scope.launch { job() }
    }

    private fun take(line: Line, m: ToServer) {
        when (m) {
            is ToServer.HostRegister -> {
                register = m
                if (m.hostId != null && ids[m.hostId] != m.hostSecret) return line.say(FromServer.Error(SignalErrorCode.BAD_SECRET))
                val id = m.hostId ?: "123456789".also { ids[it] = m.hostSecret }
                host = line
                line.say(FromServer.HostRegistered(id, emptyList(), plan))
            }
            is ToServer.ClientConnect -> {
                val to = host ?: return line.say(FromServer.Error(SignalErrorCode.HOST_OFFLINE))
                val session = DeskCrypto.randomToken(12)
                clients[session] = line
                line.say(FromServer.ClientConnected(session, emptyList()))
                to.say(FromServer.SessionNew(session, "1.2.3.4", emptyList()))
            }
            is ToServer.Relay -> (if (line === host) clients[m.sessionId] else host)?.say(FromServer.Relay(m.sessionId, m.data))
            is ToServer.SessionEnd -> (if (line === host) clients[m.sessionId] else host)?.say(FromServer.SessionEnd(m.sessionId, m.reason))
            else -> Unit
        }
    }
}

private class Wire(private val scope: CoroutineScope) {
    val host = HostEnd()
    class HostEnd : HostPeer {
        override var onCandidate: ((IceCandidate?) -> Unit)? = null
        override var onState: ((PeerState) -> Unit)? = null
        override var onOpen: ((String) -> Unit)? = null
        override var onText: ((String, String) -> Unit)? = null
        var closed = false
        var remote = ""
        var to: ((String, String) -> Unit)? = null
        override suspend fun offer(): String {
            onCandidate?.invoke(IceCandidate("host", "0", 0))
            return "v=0\r\noffer"
        }
        override suspend fun answer(sdp: String) {
            remote = sdp
        }
        override fun add(candidate: IceCandidate?) = Unit
        override fun send(label: String, text: String) {
            to?.invoke(label, text)
        }
        override fun quality(q: QualityPreset) = Unit
        override fun close() {
            closed = true
        }
    }

    fun join(client: FakePeer) {
        val channels = listOf(client.input, client.control, client.file)
        host.to = { label, text -> scope.launch { channels.first { it.label == label }.onText?.invoke(text) } }
        channels.forEach { client.onChannel!!(it) }
        client.onState!!(PeerState.CONNECTED)
        host.onState!!(PeerState.CONNECTED)
        host.onOpen!!("control")
        scope.launch {
            while (!host.closed) {
                kotlinx.coroutines.delay(10)
                pump(client)
            }
        }
    }

    /** What the client sends arrives. */
    private fun pump(client: FakePeer) = listOf(client.input, client.control).forEach { c ->
        c.texts.toList().also { c.texts.clear() }.forEach { host.onText?.invoke(c.label, it) }
    }
}

class DeskHostTest {
    @get:Rule val dir = TemporaryFolder()

    private inner class Rig(val test: TestScope) : HostPlatform {
        val clock = TestClock(test)
        val scope = test.backgroundScope
        val hub = Hub(scope)
        val wires = ArrayList<Wire>()
        val secure = MemoryStore()
        val typed = ArrayList<InputMessage>()
        val keys = ArrayList<NavKey>()
        var clip = ""
        override var controllable = true
        override val display = DisplayInfo("0", "1", 1080, 2400, true)
        override fun socket(url: String) = hub.Line()
        override fun peer(iceServers: List<IceServer>) = Wire(scope).also { wires += it }.host
        override fun input(m: InputMessage) {
            typed += m
        }
        override fun nav(key: NavKey) = keys.add(key)
        override fun clipboard(text: String) {
            clip = text
        }
        override suspend fun person(badge: String): String? = null

        fun host() = DeskHost(scope, secure, this, { ServerAddress.parse("192.168.1.5") }, { null }, "Pixel", "6.0.0", StandardTestDispatcher(test.testScheduler), clock)
        val host = host()

        inner class Client {
            val peers = ArrayList<FakePeer>()
            val c = SessionController(
                Store(MemoryStore(), MemoryStore(), clock),
                object : LinkFactory {
                    override fun makeSocket(url: String) = hub.Line()
                    override fun makePeer(iceServers: List<IceServer>) = FakePeer(false).also { peers += it }
                },
                "平板", scope, TransferCenter(scope, StandardTestDispatcher(test.testScheduler), dir.newFolder()) { Long.MAX_VALUE }, clock, StandardTestDispatcher(test.testScheduler),
                Executors.newCachedThreadPool { Thread(it).apply { isDaemon = true } }.asCoroutineDispatcher(),
            )
            init {
                c.derive = { p, s, i -> DeskCrypto.deriveKey(p, s, i) }
                c.ownNetworks = { emptyList() }
            }
            val s get() = c.state.value
            fun connect(password: String?) {
                c.connect(ServerAddress.parse("192.168.1.5"), host.state.value.hostId!!, password)
                run(200)
            }
            fun up() {
                until("answer") { wires.lastOrNull()?.host?.remote?.isNotEmpty() == true }
                wires.last().join(peers.last())
                until("connected") { s.phase == Phase.CONNECTED }
            }
        }

        fun run(ms: Long = 50) = test.run(ms)
        fun until(what: String, ok: () -> Boolean) {
            repeat(400) {
                if (ok()) return
                run(5)
            }
            error("not reached: $what")
        }
        fun start() {
            host.start()
            until("online") { host.state.value.status == HostStatus.ONLINE }
            run()
        }
    }

    private fun rig(job: Rig.() -> Unit) = runTest { Rig(this).job() }

    @Test fun aClientWithThePasswordComesInAndControls() = rig {
        start()
        val password = host.state.value.password
        val a = Client()
        a.connect(password)
        a.up()
        assertEquals(listOf("平板"), host.state.value.guests.map { it.name })
        assertEquals(true, Feature.TOUCH in a.s.features)
        val w = wires.last()
        w.host.onText!!("input", InputMessage.Touch(1, TouchPhase.DOWN, 0.5, 0.25).encode())
        w.host.onText!!("control", ControlFromClient.Nav(NavKey.BACK).encode())
        w.host.onText!!("control", ControlFromClient.Clipboard("嗨").encode())
        assertEquals(InputMessage.Touch(1, TouchPhase.DOWN, 0.5, 0.25), typed.last())
        assertEquals(listOf(NavKey.BACK), keys)
        assertEquals("嗨", clip)
        w.host.onText!!("control", ControlFromClient.Bye.encode())
        assertTrue(w.host.closed)
        assertEquals(emptyList<Guest>(), host.state.value.guests)
        // Whoever was connected could read it.
        assertNotEquals(password, host.state.value.password)
    }

    @Test fun aWrongPasswordStaysOutside() = rig {
        start()
        val a = Client()
        a.connect("aaaaaaaa")
        until("refused") { a.s.error != null || a.s.phase != Phase.CONNECTED && a.s.phase != Phase.CONNECTING }
        assertEquals(0, wires.size)
        assertEquals(0, host.state.value.guests.size)
    }

    @Test fun withoutThePermissionOneMayOnlyWatch() = rig {
        controllable = false
        start()
        val a = Client()
        a.connect(host.state.value.password)
        a.up()
        wires.last().host.onText!!("input", InputMessage.Touch(1, TouchPhase.DOWN, 0.5, 0.25).encode())
        assertEquals(0, typed.count { it is InputMessage.Touch })
        assertFalse(a.s.permissions.input)
        controllable = true
        host.changed()
        run()
        assertTrue(a.s.permissions.input)
    }

    @Test fun theIdStaysAndAnotherServerDataGivesANewOne() = rig {
        start()
        val secret = hub.register!!.hostSecret
        host.stop()
        run()
        val again = host()
        again.start()
        until("online again") { again.state.value.status == HostStatus.ONLINE }
        assertEquals("123456789", hub.register!!.hostId)
        assertEquals(secret, hub.register!!.hostSecret)
        hub.ids["123456789"] = "x"
        again.stop()
        run()
        again.start()
        test.run(5000)
        assertNull(hub.register!!.hostId)
        assertEquals(HostStatus.ONLINE, again.state.value.status)
    }

    @Test fun freePlanOnePersonAndTenMinutes() = rig {
        hub.plan = HostPlan(Plan.FREE, true, DeskCrypto.randomToken(), true)
        start()
        val a = Client()
        a.connect(host.state.value.password)
        a.up()
        val b = Client()
        b.connect(host.state.value.password)
        assertEquals(1, wires.size)
        test.run(HostLimits.FREE_MS - 60_000)
        assertEquals(1, host.state.value.guests.size)
        test.run(70_000)
        assertEquals(0, host.state.value.guests.size)
    }

    @Test fun aStrangerAsksAndIsLetIn() = rig {
        start()
        val a = Client()
        a.connect(null)
        until("password page") { a.s.phase != Phase.CONNECTING }
        a.c.requestAccept()
        until("knock") { host.state.value.knock != null }
        host.answer(true)
        a.up()
        assertNull(host.state.value.knock)
        assertEquals(1, host.state.value.guests.size)
    }

    @Test fun whoeverMayOnlyWatchStaysThatWayAfterABrokenLink() = rig {
        start()
        val a = Client()
        a.connect(null)
        until("password page") { a.s.phase != Phase.CONNECTING }
        a.c.requestAccept()
        until("knock") { host.state.value.knock != null }
        host.answer(true, level = SessionLevel.VIEW)
        a.up()
        run()
        assertEquals(SessionLevel.VIEW, host.state.value.guests.single().level)
        fun tries() {
            val w = wires.last().host
            typed.clear()
            clip = ""
            w.onText!!("input", InputMessage.Touch(1, TouchPhase.DOWN, 0.5, 0.25).encode())
            w.onText!!("control", ControlFromClient.Clipboard("x").encode())
            w.onText!!("control", ControlFromClient.System(SystemAction.LOCK).encode())
            w.onText!!("control", ControlFromClient.Nav(NavKey.BACK).encode())
        }
        tries()
        assertEquals(listOf(0, 0, 0), listOf(typed.size, clip.length, keys.size))
        val before = wires.size
        wires.last().host.onState!!(PeerState.FAILED)
        a.peers.last().onState!!(PeerState.FAILED)
        until("back") { wires.size > before }
        a.up()
        run()
        assertEquals(SessionLevel.VIEW, host.state.value.guests.single().level)
        assertFalse(a.s.permissions.input)
        // The user changes their mind.
        host.grant(host.state.value.guests.single().id, SessionLevel.STANDARD)
        run()
        assertEquals(listOf(true, true, false, false), a.s.permissions.run { listOf(input, clipboard, system, record) })
        tries()
        assertEquals(listOf(1, 1, 1), listOf(typed.size, clip.length, keys.size))
    }

    @Test fun eachWayInHasItsLevel() = rig {
        host.setLevel(Way.ONE_TIME, SessionLevel.VIEW)
        start()
        val a = Client()
        a.connect(host.state.value.password)
        a.up()
        run()
        assertFalse(a.s.permissions.input)
        // It follows, as nothing was chosen for this one alone.
        host.setLevel(Way.ONE_TIME, SessionLevel.FULL)
        run()
        assertTrue(a.s.permissions.system)
        // The server can only take away.
        hub.host!!.say(FromServer.LevelSet(host.state.value.guests.single().id, SessionLevel.VIEW))
        run()
        assertFalse(a.s.permissions.input)
        host.setLevel(Way.PROMPT, SessionLevel.STANDARD)
        assertEquals(mapOf(Way.ONE_TIME to SessionLevel.FULL, Way.PROMPT to SessionLevel.STANDARD, Way.UNATTENDED to SessionLevel.FULL), host().state.value.levels)
    }

    @Test fun whoeverIsBlockedDoesNotEvenAsk() = rig {
        start()
        val a = Client()
        a.connect(null)
        until("password page") { a.s.phase != Phase.CONNECTING }
        a.c.requestAccept()
        until("knock") { host.state.value.knock != null }
        host.answer(false, 600_000)
        until("refused") { a.s.phase != Phase.CONNECTING && host.state.value.knock == null }
        assertEquals(listOf("平板"), host.state.value.blocked.map { it.name })
        // Also after the app was started again.
        val again = host()
        again.unblock("nobody")
        assertEquals(1, again.state.value.blocked.size)
        // The right password does not help either.
        a.connect(host.state.value.password)
        until("away") { a.s.promptBlockedUntil > clock.now + 500_000 }
        assertTrue(host.state.value.guests.isEmpty())
        assertNull(host.state.value.knock)
        host.unblock(host.state.value.blocked[0].deviceId)
        assertTrue(host.state.value.blocked.isEmpty())
    }

    @Test fun tellsAGoodbyeFromABrokenLink() = rig {
        start()
        val seen = ArrayList<Pair<Boolean, Boolean>>()
        host.onGuests = { any, over -> seen += any to over }
        val a = Client()
        a.connect(host.state.value.password)
        a.up()
        a.c.disconnect()
        until("gone") { host.state.value.guests.isEmpty() }
        val b = Client()
        b.connect(host.state.value.password)
        b.up()
        wires.last().host.onState!!(PeerState.FAILED)
        until("lost") { host.state.value.guests.isEmpty() }
        assertEquals(listOf(true, false, true, false), seen.map { it.first })
        assertEquals(listOf(true, false), listOf(seen[1].second, seen[3].second))
    }
}
