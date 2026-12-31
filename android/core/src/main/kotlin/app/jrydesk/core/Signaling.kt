package app.jrydesk.core

object Limits {
    const val PROTOCOL_VERSION = 1
    const val DEFAULT_PORT = 8470
    const val MAX_SIGNAL_BYTES = 256 * 1024
    const val MAX_CLIPBOARD_CHARS = 60_000
    const val MAX_WALLPAPER_CHARS = 90_000
    const val MAX_CHAT_CHARS = 2_000
    const val MAX_TEXT_CHARS = 4_000
    /** Numbers in one `draw` message; x and y count separately. */
    const val MAX_DRAW_NUMBERS = 400
    const val MAX_OFFER_ITEMS = 500
    const val MAX_TREE_ENTRIES = 20_000
    /** Pictures up to this size are fetched without asking. */
    const val AUTO_CLIP_BYTES = 12L * 1024 * 1024
    const val FILE_CHUNK_BYTES = 32 * 1024
    const val FILE_BUFFER_HIGH = 1024L * 1024
    const val FILE_BUFFER_LOW = 256L * 1024
}

data class IceServer(val urls: List<String>, val username: String? = null, val credential: String? = null) {
    internal val json get() = obj("urls" to urls, "username" to username, "credential" to credential)

    companion object {
        private val SCHEMES = listOf("stun:", "stuns:", "turn:", "turns:")

        internal fun parse(v: Json): IceServer? {
            val o = v.asObject() ?: return null
            val urls = o["urls"].list(8) { u -> u.str(512)?.takeIf { s -> SCHEMES.any(s::startsWith) } } ?: return null
            return IceServer(urls, o["username"].str(512), o["credential"].str(512))
        }
    }
}

enum class SignalErrorCode(override val wire: String) : Wire {
    BAD_VERSION("bad-version"), BAD_MESSAGE("bad-message"), BAD_SECRET("bad-secret"),
    HOST_OFFLINE("host-offline"), HOST_BUSY("host-busy"), RATE_LIMITED("rate-limited"),
    /** Only hosts get this one: the server wants a key from them. */
    SERVER_KEY("server-key"),
    /** Nobody on the network of the sleeping computer is online to wake it. */
    NO_HELPER("no-helper"),
    BLOCKED("blocked"),
}

enum class SessionEndReason(override val wire: String) : Wire {
    CLIENT_LEFT("client-left"), HOST_LEFT("host-left"), CLOSED_BY_HOST("closed-by-host"), AUTH_FAILED("auth-failed"),
    BUSY("busy"), REPLACED("replaced"), TIMEOUT("timeout"), ERROR("error"),
}

/** Kept by the server while the host sleeps, so that a neighbour can send it a magic packet. */
data class WakeRecord(val macs: List<String>, val net: String, val proof: String) {
    internal val json get() = obj("macs" to macs, "net" to net, "proof" to proof)

    companion object {
        internal fun parse(v: Json): WakeRecord? {
            val o = v.asObject() ?: return null
            val macs = o["macs"].macs() ?: return null
            return WakeRecord(macs, o["net"].b64(43, 43) ?: return null, o["proof"].b64(43, 43) ?: return null)
        }
    }
}

private val MAC = Regex("([0-9a-f]{2}:){5}[0-9a-f]{2}")

internal fun Json?.macs(): List<String>? = list(4) { v -> v.str(17)?.takeIf(MAC::matches) }?.takeIf { it.isNotEmpty() }

/** Messages a host or client sends to the server. */
sealed interface ToServer {
    data class HostRegister(
        val v: Int, val hostId: String?, val hostSecret: String, val name: String,
        val serverKey: String? = null, val wake: WakeRecord? = null, val pass: String? = null, val presence: String? = null,
        val app: String? = null,
    ) : ToServer
    /** After HostRegistered.watch: everyone who is connected, every time that changes. */
    data class HostSessions(val sessions: List<SessionNote>) : ToServer
    /** pass: tells the server who asks. The computer itself never hears it. */
    data class ClientConnect(val v: Int, val hostId: String, val pass: String? = null) : ToServer
    /** To the way in that a computer keeps open on its own network: is it really that computer? */
    data class ClientProve(val v: Int, val hostId: String, val nonce: String) : ToServer
    data class ClientWake(val v: Int, val hostId: String, val key: String, val pass: String? = null) : ToServer
    data class Relay(val sessionId: String, val data: Json) : ToServer
    data class SessionEnd(val sessionId: String, val reason: SessionEndReason) : ToServer

    val json: Json
        get() = when (this) {
            is HostRegister -> obj(
                "t" to "host:register", "v" to v, "hostId" to hostId, "hostSecret" to hostSecret, "name" to name,
                "serverKey" to serverKey, "wake" to wake?.json, "pass" to pass, "presence" to presence, "app" to app,
            )
            is HostSessions -> obj("t" to "host:sessions", "sessions" to sessions.map { it.json })
            is ClientConnect -> obj("t" to "client:connect", "v" to v, "hostId" to hostId, "pass" to pass)
            is ClientProve -> obj("t" to "client:prove", "v" to v, "hostId" to hostId, "nonce" to nonce)
            is ClientWake -> obj("t" to "client:wake", "v" to v, "hostId" to hostId, "key" to key, "pass" to pass)
            is Relay -> obj("t" to "relay", "sessionId" to sessionId, "data" to data)
            is SessionEnd -> obj("t" to "session:end", "sessionId" to sessionId, "reason" to reason)
        }

    fun encode(): String = json.stringify()

    companion object {
        fun parse(text: String): ToServer? = message(text)?.let(::parse)

        internal fun parse(o: Json.Obj): ToServer? {
            val v = o["v"].int(0, 1_000_000)?.toInt()
            return when (o["t"].str(32)) {
                "host:register" -> HostRegister(
                    v ?: return null,
                    (o.optional("hostId") { it.hostId() } ?: return null).value,
                    o["hostSecret"].b64(43, 43) ?: return null,
                    o["name"].str(64) ?: return null,
                    (o.optional("serverKey") { it.str(128, 1) } ?: return null).value,
                    (o.optional("wake", WakeRecord::parse) ?: return null).value,
                    (o.optional("pass") { it.str(0) ?: it.b64(43, 43) } ?: return null).value,
                    (o.optional("presence") { it.b64(43, 43) } ?: return null).value,
                    (o.optional("app") { it.str(32, 1) } ?: return null).value,
                )
                "client:connect" -> ClientConnect(v ?: return null, o["hostId"].hostId() ?: return null, (o.optional("pass") { it.b64(43, 43) } ?: return null).value)
                "client:prove" -> ClientProve(v ?: return null, o["hostId"].hostId() ?: return null, o["nonce"].b64(22, 64) ?: return null)
                "client:wake" -> ClientWake(
                    v ?: return null, o["hostId"].hostId() ?: return null, o["key"].b64(43, 43) ?: return null,
                    (o.optional("pass") { it.b64(43, 43) } ?: return null).value,
                )
                "relay" -> Relay(o["sessionId"].str(64, 1) ?: return null, o["data"] ?: return null)
                "session:end" -> SessionEnd(o["sessionId"].str(64, 1) ?: return null, o["reason"].oneOf() ?: return null)
                else -> null
            }
        }
    }
}

/** What the owner of the server lets a connection do. */
enum class SessionLevel(override val wire: String) : Wire { FULL("full"), STANDARD("standard"), VIEW("view") }

/** A connection as the host tells it to the server. */
data class SessionNote(val id: String, val name: String, val since: Long, val level: SessionLevel) {
    internal val json get() = obj("id" to id, "name" to name, "since" to since, "level" to level)
}

/** What the server tells a computer about its plan. */
data class HostPlan(val plan: Plan, val limits: Boolean, val badgeKey: String, val signedIn: Boolean = false) {
    internal val json get() = obj("plan" to plan, "limits" to limits, "badgeKey" to badgeKey, "signedIn" to signedIn)

    companion object {
        internal fun parse(v: Json?): HostPlan? {
            val o = v as? Json.Obj ?: return null
            return HostPlan(o["plan"].oneOf() ?: return null, o["limits"].bool() ?: return null, o["badgeKey"].b64(43, 43) ?: return null, o["signedIn"].bool() == true)
        }
    }
}

/** Messages the server sends. */
sealed interface FromServer {
    data class HostRegistered(val hostId: String, val iceServers: List<IceServer>, val plan: HostPlan? = null, val watch: Boolean = false) : FromServer
    data class HostPlanChanged(val plan: HostPlan) : FromServer
    /** The owner of the server ends a connection, or allows it less. */
    data class SessionStop(val sessionId: String) : FromServer
    data class LevelSet(val sessionId: String, val level: SessionLevel) : FromServer
    data class ClientConnected(val sessionId: String, val iceServers: List<IceServer>) : FromServer
    /** Magic packets are being sent by this many computers. */
    data class ClientProof(val mac: String) : FromServer
    data class ClientWoken(val helpers: Int) : FromServer
    data class HostWake(val macs: List<String>) : FromServer
    data class SessionNew(val sessionId: String, val ip: String, val iceServers: List<IceServer>) : FromServer
    data class Relay(val sessionId: String, val data: Json) : FromServer
    data class SessionEnd(val sessionId: String, val reason: SessionEndReason) : FromServer
    data class Error(val code: SignalErrorCode, val message: String? = null) : FromServer

    val json: Json
        get() = when (this) {
            is HostRegistered -> obj("t" to "host:registered", "hostId" to hostId, "iceServers" to iceServers.map { it.json }, "plan" to plan?.json, "watch" to if (watch) true else null)
            is SessionStop -> obj("t" to "session:stop", "sessionId" to sessionId)
            is LevelSet -> obj("t" to "session:level", "sessionId" to sessionId, "level" to level)
            is HostPlanChanged -> obj("t" to "host:plan", "plan" to plan.json)
            is ClientConnected -> obj("t" to "client:connected", "sessionId" to sessionId, "iceServers" to iceServers.map { it.json })
            is ClientProof -> obj("t" to "client:proof", "mac" to mac)
            is ClientWoken -> obj("t" to "client:woken", "helpers" to helpers)
            is HostWake -> obj("t" to "host:wake", "macs" to macs)
            is SessionNew -> obj("t" to "session:new", "sessionId" to sessionId, "ip" to ip, "iceServers" to iceServers.map { it.json })
            is Relay -> ToServer.Relay(sessionId, data).json
            is SessionEnd -> ToServer.SessionEnd(sessionId, reason).json
            is Error -> obj("t" to "error", "code" to code, "message" to message)
        }

    fun encode(): String = json.stringify()

    companion object {
        fun parse(text: String): FromServer? {
            val o = message(text) ?: return null
            val session = o["sessionId"].str(64, 1)
            val ice = o["iceServers"].list(16, IceServer::parse)
            return when (o["t"].str(32)) {
                "host:registered" -> HostRegistered(o["hostId"].hostId() ?: return null, ice ?: return null, HostPlan.parse(o["plan"]), o["watch"].bool() == true)
                "session:stop" -> SessionStop(session ?: return null)
                "session:level" -> LevelSet(session ?: return null, o["level"].oneOf() ?: return null)
                "host:plan" -> HostPlanChanged(HostPlan.parse(o["plan"]) ?: return null)
                "client:connected" -> ClientConnected(session ?: return null, ice ?: return null)
                "client:proof" -> ClientProof(o["mac"].b64(43, 43) ?: return null)
                "client:woken" -> ClientWoken(o["helpers"].int(0, 1000)?.toInt() ?: return null)
                "host:wake" -> HostWake(o["macs"].macs() ?: return null)
                "session:new" -> SessionNew(session ?: return null, o["ip"].str(64) ?: return null, ice ?: return null)
                "relay" -> Relay(session ?: return null, o["data"] ?: return null)
                "session:end" -> SessionEnd(session ?: return null, o["reason"].oneOf() ?: return null)
                "error" -> Error(o["code"].oneOf() ?: return null, o["message"].str(512))
                else -> null
            }
        }
    }
}
