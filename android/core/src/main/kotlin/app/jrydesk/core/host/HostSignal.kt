package app.jrydesk.core.host

import app.jrydesk.core.FromServer
import app.jrydesk.core.PeerFromHost
import app.jrydesk.core.SessionEndReason
import app.jrydesk.core.SessionNote
import app.jrydesk.core.SignalErrorCode
import app.jrydesk.core.SignalSocket
import app.jrydesk.core.ToServer
import app.jrydesk.core.after
import kotlin.math.min
import kotlin.random.Random
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Job

/** Keeps this device registered at the server, and comes back when the line breaks. */
internal class HostSignal(
    private val scope: CoroutineScope, private val socket: () -> SignalSocket, private val register: () -> ToServer.HostRegister, private val events: Events,
) {
    interface Events {
        fun online(registered: FromServer.HostRegistered)
        fun offline()
        fun problem(code: SignalErrorCode)
        fun message(m: FromServer)
    }

    private var ws: SignalSocket? = null
    private var retry: Job? = null
    private var deadline: Job? = null
    private var attempts = 0
    private var patient = false
    private var watched = false
    private var people = emptyList<SessionNote>()
    private var told: List<SessionNote>? = null
    private var stopped = true
    var registered = false
        private set

    fun start() {
        if (!stopped) return
        stopped = false
        connect()
    }

    fun stop() {
        stopped = true
        retry?.cancel()
        retry = null
        drop()
    }

    /** The network or what the server should know has changed. */
    fun again() {
        if (stopped) return
        attempts = 0
        retry?.cancel()
        retry = null
        drop()
        connect()
    }

    fun relay(session: String, m: PeerFromHost) = send(ToServer.Relay(session, m.json))
    fun end(session: String, reason: SessionEndReason) = send(ToServer.SessionEnd(session, reason))

    fun report(people: List<SessionNote>) {
        this.people = people.take(32)
        if (!registered || !watched || this.people == told) return
        told = this.people
        send(ToServer.HostSessions(this.people))
    }

    private fun send(m: ToServer) {
        ws?.send(m.encode())
    }

    private fun connect() {
        val s = socket()
        ws = s
        s.onOpen = { if (ws === s) send(register()) }
        s.onText = { text -> if (ws === s) FromServer.parse(text)?.let(::receive) }
        s.onClose = { if (ws === s) lost() }
        deadline = scope.after(REGISTER_MS) { if (ws === s && !registered) lost() }
        s.open()
    }

    private fun receive(m: FromServer) {
        when (m) {
            is FromServer.HostRegistered -> {
                registered = true
                attempts = 0
                patient = false
                deadline?.cancel()
                watched = m.watch
                told = null
                events.online(m)
                report(people)
            }
            is FromServer.Error -> {
                if (registered) return
                patient = m.code == SignalErrorCode.SERVER_KEY || m.code == SignalErrorCode.BLOCKED
                events.problem(m.code)
                lost()
            }
            else -> events.message(m)
        }
    }

    private fun drop() {
        deadline?.cancel()
        val s = ws ?: return
        ws = null
        s.close()
        if (registered) {
            registered = false
            events.offline()
        }
    }

    private fun lost() {
        drop()
        if (stopped || retry?.isActive == true) return
        val wait = if (patient) 60_000L else (min(30_000L, 1000L shl min(attempts++, 10)) * Random.nextDouble(0.75, 1.25)).toLong()
        retry = scope.after(wait) {
            retry = null
            if (!stopped) connect()
        }
    }

    private companion object {
        const val REGISTER_MS = 15_000L
    }
}
