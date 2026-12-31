package app.jrydesk.core

/** The first five are in every version; the others are new in 3.0 and count as refused when a message lacks them. */
data class Permissions(
    val input: Boolean, val clipboard: Boolean, val files: Boolean, val audio: Boolean, val system: Boolean,
    val draw: Boolean = false, val record: Boolean = false, val print: Boolean = false, val privacy: Boolean = false,
    val tunnel: Boolean = false,
) {
    internal val json
        get() = obj(
            "input" to input, "clipboard" to clipboard, "files" to files, "audio" to audio, "system" to system,
            "draw" to draw, "record" to record, "print" to print, "privacy" to privacy, "tunnel" to tunnel,
        )

    companion object {
        val NONE = Permissions(input = false, clipboard = false, files = false, audio = false, system = false)
        val ALL = Permissions(
            input = true, clipboard = true, files = true, audio = true, system = true,
            draw = true, record = true, print = true, privacy = true, tunnel = true,
        )

        internal fun parse(v: Json?): Permissions? {
            val o = v.asObject() ?: return null
            fun extra(key: String) = o[key].bool() == true
            return Permissions(
                o["input"].bool() ?: return null, o["clipboard"].bool() ?: return null, o["files"].bool() ?: return null,
                o["audio"].bool() ?: return null, o["system"].bool() ?: return null,
                extra("draw"), extra("record"), extra("print"), extra("privacy"), extra("tunnel"),
            )
        }
    }
}

/** What one side can do beyond 2.0. Neither side sends a message of a feature that the other did not list. */
enum class Feature(override val wire: String) : Wire {
    CODE("code"), CLIP("clip"), TREE("tree"), RESUME("resume"), PEOPLE("people"), DRAW("draw"), RECORD("record"),
    PRINT("print"), PRIVACY("privacy"), TUNNEL("tunnel"), DESK("desk"), SAS("sas"), AUTO("auto"), WAKE("wake"),
    WALLPAPER("wallpaper"), LAN("lan"), PRESENCE("presence"), LIMIT("limit"),
    /** The host is a phone: it takes fingers, and has keys such as Back. */
    TOUCH("touch"),
    /** Together with [TOUCH]: it is a television, with the keys of a remote control. */
    TV("tv");

    companion object {
        /** Names of a newer version are dropped, not refused. Null when the field is no list. */
        internal fun parse(v: Json?): Set<Feature>? {
            val names = (v as? Json.Arr)?.items?.take(64) ?: return null
            return entries.filter { Json.Str(it.wire) in names }.toSet()
        }
    }
}

enum class AuthMethod(override val wire: String) : Wire { PASSWORD("password"), TOKEN("token"), PROMPT("prompt") }

enum class AuthFailReason(override val wire: String) : Wire {
    WRONG_CREDENTIALS("wrong-credentials"), LOCKED("locked"), DENIED("denied"), BUSY("busy"),
    METHOD_DISABLED("method-disabled"), TIMEOUT("timeout"),
}

data class IceCandidate(val candidate: String, val sdpMid: String?, val sdpMLineIndex: Int?) {
    companion object {
        internal fun json(c: IceCandidate?): Json =
            if (c == null) Json.Null
            else obj("candidate" to c.candidate, "sdpMid" to (c.sdpMid ?: Json.Null), "sdpMLineIndex" to (c.sdpMLineIndex ?: Json.Null))

        /** A null candidate marks the end, which is not the same as a wrong one. */
        internal fun parse(v: Json?): Optional<IceCandidate>? {
            if (v == Json.Null) return Optional(null)
            val o = v.asObject() ?: return null
            val text = o["candidate"].str(2048) ?: return null
            val mid = o["sdpMid"].takeIf { it != Json.Null }
            val index = o["sdpMLineIndex"].takeIf { it != Json.Null }
            return Optional(
                IceCandidate(
                    text,
                    if (mid == null) null else mid.str(64) ?: return null,
                    if (index == null) null else index.int(0, 64)?.toInt() ?: return null,
                ),
            )
        }
    }
}

sealed interface PeerFromClient {
    data class Hello(val clientNonce: String, val clientName: String, val deviceId: String, val features: Set<Feature>? = null) : PeerFromClient
    /** `mac` is clientProof() for password and token, "" for prompt. */
    data class Auth(val method: AuthMethod, val mac: String) : PeerFromClient
    /** Answer to `auth-code`; `mac` is codeProof(). The code itself never travels. */
    data class Code(val mac: String) : PeerFromClient
    data class Answer(val sdp: String, val mac: String) : PeerFromClient
    data class Ice(val candidate: IceCandidate?) : PeerFromClient

    val json: Json
        get() = when (this) {
            is Hello -> obj(
                "t" to "hello", "clientNonce" to clientNonce, "clientName" to clientName, "deviceId" to deviceId,
                "features" to features?.toList(),
            )
            is Auth -> obj("t" to "auth", "method" to method, "mac" to mac)
            is Code -> obj("t" to "code", "mac" to mac)
            is Answer -> obj("t" to "sdp", "type" to "answer", "sdp" to sdp, "mac" to mac)
            is Ice -> obj("t" to "ice", "candidate" to IceCandidate.json(candidate))
        }

    fun encode(): String = json.stringify()

    companion object {
        fun parse(text: String): PeerFromClient? = message(text)?.let(::parse)

        fun parse(v: Json): PeerFromClient? {
            val o = v.asObject() ?: return null
            return when (o["t"].str(32)) {
                "hello" -> Hello(
                    o["clientNonce"].b64(22, 64) ?: return null, o["clientName"].str(64) ?: return null,
                    o["deviceId"].b64(16, 64) ?: return null, Feature.parse(o["features"]),
                )
                "auth" -> Auth(o["method"].oneOf() ?: return null, o["mac"].macOrEmpty() ?: return null)
                "code" -> Code(o["mac"].b64(43, 43) ?: return null)
                "sdp" -> {
                    if (o["type"] != Json.Str("answer")) return null
                    Answer(o["sdp"].str(MAX_SDP, 1) ?: return null, o["mac"].macOrEmpty() ?: return null)
                }
                "ice" -> Ice((IceCandidate.parse(o["candidate"]) ?: return null).value)
                else -> null
            }
        }
    }
}

sealed interface PeerFromHost {
    data class Challenge(
        val hostNonce: String, val salt: String, val iterations: Int, val hostName: String, val methods: List<AuthMethod>,
    ) : PeerFromHost
    data object AuthPending : PeerFromHost
    /**
     * The password was right and the host wants the code of the authenticator app too. `mac` is hostProof(): it is
     * checked before the user is asked. Sent again with retry = true after a wrong code.
     */
    data class AuthCode(val mac: String, val retry: Boolean) : PeerFromHost
    /** `mac` is hostProof(), or "" for prompt. `iceServers`: with the credentials of the relay, which strangers do not get. */
    data class AuthOk(val mac: String, val permissions: Permissions, val iceServers: List<IceServer>? = null) : PeerFromHost
    /** After wrong-credentials the client may send another `auth` on the same challenge. */
    data class AuthFail(val reason: AuthFailReason, val retryAfterMs: Double? = null) : PeerFromHost
    data class Offer(val sdp: String, val mac: String) : PeerFromHost
    data class Ice(val candidate: IceCandidate?) : PeerFromHost

    val json: Json
        get() = when (this) {
            is Challenge -> obj(
                "t" to "challenge", "hostNonce" to hostNonce, "salt" to salt, "iterations" to iterations,
                "hostName" to hostName, "methods" to methods,
            )
            AuthPending -> obj("t" to "auth-pending")
            is AuthCode -> obj("t" to "auth-code", "mac" to mac, "retry" to retry)
            is AuthOk -> obj("t" to "auth-ok", "mac" to mac, "permissions" to permissions.json, "iceServers" to iceServers?.map { it.json })
            is AuthFail -> obj("t" to "auth-fail", "reason" to reason, "retryAfterMs" to retryAfterMs)
            is Offer -> obj("t" to "sdp", "type" to "offer", "sdp" to sdp, "mac" to mac)
            is Ice -> obj("t" to "ice", "candidate" to IceCandidate.json(candidate))
        }

    fun encode(): String = json.stringify()

    companion object {
        fun parse(text: String): PeerFromHost? = message(text)?.let(::parse)

        fun parse(v: Json): PeerFromHost? {
            val o = v.asObject() ?: return null
            return when (o["t"].str(32)) {
                // The iteration cap stops a hostile server from freezing the phone; the floor stops a weak-KDF downgrade.
                "challenge" -> Challenge(
                    o["hostNonce"].b64(22, 64) ?: return null, o["salt"].b64(22, 64) ?: return null,
                    o["iterations"].int(50_000, 1_000_000)?.toInt() ?: return null, o["hostName"].str(64) ?: return null,
                    o["methods"].list(3) { it.oneOf<AuthMethod>() } ?: return null,
                )
                "auth-pending" -> AuthPending
                "auth-code" -> AuthCode(o["mac"].b64(43, 43) ?: return null, o["retry"].bool() ?: return null)
                "auth-ok" -> AuthOk(
                    o["mac"].macOrEmpty() ?: return null, Permissions.parse(o["permissions"]) ?: return null,
                    (o.optional("iceServers") { it.list(16, IceServer::parse) } ?: return null).value,
                )
                "auth-fail" -> AuthFail(o["reason"].oneOf() ?: return null, o["retryAfterMs"].num(0.0, 86_400_000.0))
                "sdp" -> {
                    if (o["type"] != Json.Str("offer")) return null
                    Offer(o["sdp"].str(MAX_SDP, 1) ?: return null, o["mac"].macOrEmpty() ?: return null)
                }
                "ice" -> Ice((IceCandidate.parse(o["candidate"]) ?: return null).value)
                else -> null
            }
        }
    }
}
