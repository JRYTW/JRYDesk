package app.jrydesk.core

import java.io.IOException
import java.net.BindException
import java.net.InetAddress
import java.net.InetSocketAddress
import java.net.ServerSocket
import java.net.Socket
import kotlin.math.min
import kotlinx.coroutines.CoroutineDispatcher
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Job
import kotlinx.coroutines.channels.Channel
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import kotlinx.coroutines.withTimeoutOrNull

/** A port of this phone that leads to a computer on the network of the PC. */
data class TunnelRule(val id: String, val localPort: Int, val host: String, val port: Int, val on: Boolean) {
    internal val json get() = obj("id" to id, "localPort" to localPort, "host" to host, "port" to port, "on" to on)

    companion object {
        /** Lower ones belong to the system. */
        val LOCAL_PORTS = 1024..65535
        val PORTS = 1..65535
        private val HOST = Regex("[A-Za-z0-9._:-]{1,253}")

        fun isHost(s: String) = HOST.matches(s)

        internal fun parse(v: Json): TunnelRule? {
            val o = v as? Json.Obj ?: return null
            return TunnelRule(
                o["id"].str(64, 1) ?: return null, o["localPort"].port(LOCAL_PORTS) ?: return null,
                o["host"].str(253, 1)?.takeIf(::isHost) ?: return null, o["port"].port(PORTS) ?: return null, o["on"].bool() ?: return null,
            )
        }

        private fun Json?.port(range: IntRange) = int(range.first.toLong(), range.last.toLong())?.toInt()
    }
}

data class TunnelState(
    val rules: List<TunnelRule> = emptyList(), val states: Map<String, Listening> = emptyMap(),
    /** Connections that are open, by rule. */
    val open: Map<String, Int> = emptyMap(),
    /** Why the last connection through a rule did not work. */
    val problems: Map<String, TunnelCloseCode> = emptyMap(),
) {
    enum class Listening { OFF, ON, IN_USE, FAILED }
}

/**
 * Carries TCP connections between programs on this phone and the network of the PC. The windows of the protocol reach
 * from end to end: the local program is only read while the PC has room, and the PC only sends what was taken here.
 */
class TunnelClient internal constructor(
    private val scope: CoroutineScope,
    /** Threads that may block, as many as there are connections. */
    private val blocking: CoroutineDispatcher,
    private val store: Store,
) {
    private inner class Conn(val id: Long, val rule: String, val socket: Socket) {
        /** Bytes that the PC still has room for. */
        val room = MutableStateFlow(0)
        /** What the PC sent; null is the end. */
        val incoming = Channel<ByteArray?>(Channel.UNLIMITED)
        var reader: Job? = null
        var writer: Job? = null
        var opened = false
        var ends = 0
        /** Bytes that came and were not credited yet. */
        var held = 0
    }

    private val now = MutableStateFlow(TunnelState(rules = store.tunnelRules))
    val state: StateFlow<TunnelState> = now.asStateFlow()

    private var channel: DataChannel? = null
    private var allowed = false
    private val conns = HashMap<Long, Conn>()
    private var nextId = 1L
    /** Frames that the channel has no room for. */
    private val queue = ArrayDeque<ByteArray>()
    private val servers = HashMap<Int, Pair<ServerSocket, Job>>()
    /** One change after the other. */
    private val changes = Channel<Unit>(Channel.CONFLATED)

    init {
        scope.launch { for (change in changes) listen() }
    }

    val active get() = servers.isNotEmpty()

    // ----------------------------------------------------------------- rules

    fun setRules(rules: List<TunnelRule>) {
        store.tunnelRules = rules
        now.value = now.value.copy(rules = rules, problems = emptyMap())
        // Who turns a rule off wants its connections gone as well.
        for (c in conns.values.toList()) if (rules.none { it.on && it.id == c.rule }) close(c, TunnelCloseCode.DONE)
        changes.trySend(Unit)
    }

    /** Whether the PC lets this device use tunnels. */
    internal fun allow(on: Boolean) {
        if (on == allowed) return
        allowed = on
        if (!on) closeAll()
        changes.trySend(Unit)
    }

    /** Listens on exactly the ports of the rules that are on. */
    private suspend fun listen() {
        val up = allowed && channel != null
        val rules = now.value.rules
        val wanted = if (up) rules.filter { it.on }.map { it.localPort }.toSet() else emptySet()
        for (port in servers.keys - wanted) servers.remove(port)?.let { (server, job) ->
            withContext(blocking) { server.close() }
            job.join()
        }
        val states = HashMap<String, TunnelState.Listening>()
        for (r in rules) states[r.id] = when {
            !up || !r.on -> TunnelState.Listening.OFF
            r.localPort in servers -> TunnelState.Listening.ON
            else -> bind(r.localPort)
        }
        now.value = now.value.copy(states = states)
    }

    private suspend fun bind(port: Int): TunnelState.Listening {
        val server = try {
            withContext(blocking) {
                ServerSocket().apply {
                    reuseAddress = true
                    // Nobody else on the network of the phone may use it.
                    bind(InetSocketAddress(LOOPBACK, port))
                }
            }
        } catch (_: BindException) {
            return TunnelState.Listening.IN_USE
        } catch (_: IOException) {
            return TunnelState.Listening.FAILED
        }
        servers[port] = server to scope.launch {
            while (true) {
                val socket = try {
                    withContext(blocking) { server.accept() }
                } catch (_: IOException) {
                    break
                }
                accept(socket, port)
            }
        }
        return TunnelState.Listening.ON
    }

    // --------------------------------------------------------------- channel

    internal fun attach(ch: DataChannel) {
        channel = ch
        ch.onData = ::onFrame
        ch.onDrain = ::drain
        ch.onClose = { if (channel === ch) detach() }
        changes.trySend(Unit)
    }

    internal fun detach() {
        val ch = channel ?: return
        ch.onData = null
        ch.onDrain = null
        ch.onClose = null
        closeAll()
        channel = null
        queue.clear()
        changes.trySend(Unit)
    }

    private fun closeAll() {
        for (c in conns.values.toList()) {
            send(c, TunnelOp.CLOSE, ascii(TunnelCloseCode.DONE))
            drop(c)
        }
    }

    private fun accept(socket: Socket, port: Int) {
        val rule = now.value.rules.firstOrNull { it.on && it.localPort == port }
        if (rule == null || !allowed || channel?.isOpen != true || conns.size >= TunnelFrame.MAX_CONNECTIONS) return quietly { socket.close() }
        val c = Conn(nextId, rule.id, socket)
        nextId = nextId + 1 and U32_MAX
        conns[c.id] = c
        count(rule.id, 1)
        send(c, TunnelOp.OPEN, obj("host" to rule.host, "port" to rule.port).stringify().toByteArray())
        c.reader = scope.launch { toPC(c) }
        c.writer = scope.launch { fromPC(c) }
    }

    private suspend fun toPC(c: Conn) {
        val buf = ByteArray(TunnelFrame.DATA_BYTES)
        try {
            while (true) {
                val room = c.room.first { it > 0 }
                val n = withContext(blocking) { c.socket.getInputStream().read(buf, 0, min(room, buf.size)) }
                if (n < 0) break
                c.room.value -= n
                send(c, TunnelOp.DATA, buf.copyOf(n))
            }
            send(c, TunnelOp.END)
            ended(c)
        } catch (_: IOException) {
            close(c, TunnelCloseCode.DONE)
        }
    }

    private suspend fun fromPC(c: Conn) {
        var owed = 0
        try {
            for (data in c.incoming) {
                withContext(blocking) { if (data == null) c.socket.shutdownOutput() else c.socket.getOutputStream().write(data) }
                if (data == null) return ended(c)
                owed += data.size
                // Telling the PC about every block would double the messages.
                if (owed < TunnelFrame.WINDOW / 4) continue
                c.held -= owed
                send(c, TunnelOp.CREDIT, ByteArray(4).also { putU32(it, owed.toLong()) })
                owed = 0
            }
        } catch (_: IOException) {
            close(c, TunnelCloseCode.ERROR)
        }
    }

    /** Both directions are through. */
    private fun ended(c: Conn) {
        if (++c.ends == 2) close(c, TunnelCloseCode.DONE)
    }

    private fun close(c: Conn, code: TunnelCloseCode) {
        if (conns[c.id] !== c) return
        send(c, TunnelOp.CLOSE, ascii(code))
        drop(c)
    }

    private fun drop(c: Conn) {
        if (conns.remove(c.id) == null) return
        count(c.rule, -1)
        // Also ends a read or write that is waiting.
        scope.launch(blocking) { quietly { c.socket.close() } }
        c.reader?.cancel()
        c.writer?.cancel()
    }

    private fun count(rule: String, by: Int) {
        now.value = now.value.copy(open = now.value.open + (rule to (now.value.open[rule] ?: 0) + by))
    }

    private fun onFrame(buf: ByteArray) {
        val frame = TunnelFrame.decode(buf) ?: return
        val c = conns[frame.id] ?: return
        when (frame.op) {
            TunnelOp.OPEN -> Unit
            TunnelOp.OPENED -> if (!c.opened) {
                c.opened = true
                c.room.value = TunnelFrame.WINDOW
            }
            TunnelOp.DATA -> {
                c.held += frame.payload.size
                // It ignores the credits, and would fill the memory of this phone.
                if (c.held > TunnelFrame.WINDOW) close(c, TunnelCloseCode.ERROR) else c.incoming.trySend(frame.payload)
            }
            TunnelOp.END -> c.incoming.trySend(null)
            // More than a whole window can never be owed.
            TunnelOp.CREDIT -> if (frame.payload.size == 4) {
                c.room.value = min(c.room.value + readU32(frame.payload), TunnelFrame.WINDOW.toLong()).toInt()
            }
            TunnelOp.CLOSE -> {
                val text = String(frame.payload)
                val code = TunnelCloseCode.entries.firstOrNull { it.wire == text } ?: TunnelCloseCode.ERROR
                if (code != TunnelCloseCode.DONE) now.value = now.value.copy(problems = now.value.problems + (c.rule to code))
                finish(c)
            }
        }
    }

    /** What the PC sent before it closed still goes to the program. */
    private fun finish(c: Conn) {
        conns.remove(c.id)
        count(c.rule, -1)
        c.incoming.close()
        scope.launch {
            withTimeoutOrNull(FLUSH_MS) { c.writer?.join() }
            withContext(blocking) { quietly { c.socket.close() } }
            c.reader?.cancel()
            c.writer?.cancel()
        }
    }

    private fun send(c: Conn, op: TunnelOp, payload: ByteArray = ByteArray(0)) {
        if (channel == null || conns[c.id] !== c) return
        queue += TunnelFrame(c.id, op, payload).encode()
        drain()
    }

    private fun drain() {
        val ch = channel ?: return
        while (queue.isNotEmpty() && ch.isOpen && ch.bufferedAmount < Limits.FILE_BUFFER_HIGH) ch.send(queue.removeFirst())
    }

    private fun ascii(code: TunnelCloseCode) = code.wire.toByteArray()

    private inline fun quietly(job: () -> Unit) {
        try {
            job()
        } catch (_: IOException) {
            // It was closed already.
        }
    }

    private companion object {
        const val FLUSH_MS = 10_000L
        val LOOPBACK: InetAddress = InetAddress.getByAddress(byteArrayOf(127, 0, 0, 1))
    }
}
