package app.jrydesk.core

data class DisplayInfo(
    val id: String, val name: String,
    /** Physical pixels. */
    val width: Int, val height: Int,
    val primary: Boolean,
) {
    internal val json get() = obj("id" to id, "name" to name, "width" to width, "height" to height, "primary" to primary)

    companion object {
        internal fun parse(v: Json): DisplayInfo? {
            val o = v.asObject() ?: return null
            return DisplayInfo(
                o["id"].str(64, 1) ?: return null, o["name"].str(128) ?: return null,
                o["width"].int(1, 65535)?.toInt() ?: return null, o["height"].int(1, 65535)?.toInt() ?: return null,
                o["primary"].bool() ?: return null,
            )
        }
    }
}

enum class QualityPreset(override val wire: String) : Wire { AUTO("auto"), SMOOTH("smooth"), BALANCED("balanced"), SHARP("sharp") }

/** SAS is Ctrl+Alt+Del and needs feature `sas`. */
enum class SystemAction(override val wire: String) : Wire {
    LOCK("lock"), SLEEP("sleep"), RESTART("restart"), SHUTDOWN("shutdown"), SAS("sas"),
}

/** Keys of a phone, and those of a remote control for a host with [Feature.TV]. */
enum class NavKey(override val wire: String) : Wire {
    BACK("back"), HOME("home"), RECENTS("recents"), NOTIFICATIONS("notifications"), LOCK("lock"),
    UP("up"), DOWN("down"), LEFT("left"), RIGHT("right"), OK("ok"), VOLUME_UP("volume-up"), VOLUME_DOWN("volume-down"), MUTE("mute"), PLAY("play"),
}

enum class NoticeCode(override val wire: String) : Wire { PERMISSION_DENIED("permission-denied"), ACTION_FAILED("action-failed") }

enum class ByeReason(override val wire: String) : Wire {
    CLOSED_BY_HOST("closed-by-host"), REPLACED("replaced"), HOST_QUIT("host-quit"),
    /** The service hands over between the sign-in screen and the desktop of a user: connect again at once. */
    HANDOFF("handoff"),
    /** The free plan ends a connection after a while. */
    TIME_LIMIT("time-limit"),
    GUEST_LIMIT("guest-limit"),
}

/** Someone who is connected to the same computer. */
data class Person(val id: String, val name: String, val input: Boolean, val recording: Boolean) {
    internal val json get() = obj("id" to id, "name" to name, "input" to input, "recording" to recording)

    companion object {
        internal fun parse(v: Json): Person? {
            val o = v.asObject() ?: return null
            return Person(
                o["id"].str(64, 1) ?: return null, o["name"].str(64) ?: return null,
                o["input"].bool() ?: return null, o["recording"].bool() ?: return null,
            )
        }
    }
}

/** What the screen shows now. SECURE is a permission prompt of Windows. */
enum class DeskPlace(override val wire: String) : Wire { USER("user"), LOCK("lock"), LOGIN("login"), SECURE("secure") }

private val IPV4 = Regex("([0-9]{1,3}\\.){3}[0-9]{1,3}")
internal fun Json?.ipv4(): String? = str(15)?.takeIf { s -> IPV4.matches(s) && s.split('.').all { it.toInt() < 256 } }

/** Everything a client must remember to wake this computer later. */
data class WakeInfo(
    val macs: List<String>,
    /** Directed broadcast addresses of its networks, for clients on the same network. */
    val broadcasts: List<String>,
    /** For `client:wake`. */
    val key: String,
) {
    internal val json get() = obj("macs" to macs, "broadcasts" to broadcasts, "key" to key)

    companion object {
        /** Also for wake details that this app stored. */
        internal fun parse(v: Json?): WakeInfo? {
            val o = v.asObject() ?: return null
            val broadcasts = o["broadcasts"].list(8) { it.ipv4() }
            return WakeInfo(o["macs"].macs() ?: return null, broadcasts ?: return null, o["key"].b64(43, 43) ?: return null)
        }
    }
}

enum class OfferKind(override val wire: String) : Wire { IMAGE("image"), FILES("files"), PRINT("print") }

/** Relative path with '/'; folders have size 0. */
data class OfferItem(val rel: String, val size: Long, val dir: Boolean) {
    internal val json get() = obj("rel" to rel, "size" to size, "dir" to dir)

    companion object {
        internal fun parse(v: Json): OfferItem? {
            val o = v.asObject() ?: return null
            return OfferItem(o["rel"].relativePath() ?: return null, o["size"].size() ?: return null, o["dir"].bool() ?: return null)
        }
    }
}

/** Something the host has ready: a picture or files on its clipboard, or a printed document. */
data class Offer(
    val id: String, val kind: OfferKind,
    /** File name of a single item, else a short title. */
    val name: String,
    val size: Long, val items: List<OfferItem>,
) {
    internal val json get() = obj("id" to id, "kind" to kind, "name" to name, "size" to size, "items" to items.map { it.json })

    companion object {
        internal fun parse(v: Json?): Offer? {
            val o = v.asObject() ?: return null
            return Offer(
                o["id"].token() ?: return null, o["kind"].oneOf() ?: return null, o["name"].str(1024, 1) ?: return null,
                o["size"].size() ?: return null,
                o["items"].list(Limits.MAX_OFFER_ITEMS, OfferItem::parse)?.takeIf { it.isNotEmpty() } ?: return null,
            )
        }
    }
}

/** Whatever else somebody may want to have decoded. */
private val JPEG = Regex("/9j/[A-Za-z0-9+/]+={0,2}")

sealed interface ControlFromHost {
    data class Welcome(
        val hostName: String, val permissions: Permissions, val displays: List<DisplayInfo>, val activeDisplayId: String,
        val quality: QualityPreset, val features: Set<Feature>? = null,
    ) : ControlFromHost
    /** Everyone who is connected, after each change. `you` is the receiver. */
    data class People(val you: String, val people: List<Person>) : ControlFromHost
    /** `service`: lock screen, sign-in and permission prompts can be seen and used. */
    data class Desk(val where: DeskPlace, val service: Boolean) : ControlFromHost
    data class Privacy(val on: Boolean) : ControlFromHost
    data class Offered(val offer: Offer) : ControlFromHost
    data class OfferGone(val id: String) : ControlFromHost
    /** Answer to ClipSet. */
    data class ClipDone(val id: String, val ok: Boolean) : ControlFromHost
    data class Wake(val wake: WakeInfo) : ControlFromHost
    data class Lan(val lan: LanInfo) : ControlFromHost
    /** For asking the server whether this computer is online. */
    data class Presence(val key: String) : ControlFromHost
    /** The connection ends in so many ms; null: it may last. */
    data class Limit(val leftMs: Long?) : ControlFromHost
    /** Small copy of the desktop background as base64 JPEG; empty when there is none. */
    data class Wallpaper(val image: String) : ControlFromHost
    data class Displays(val displays: List<DisplayInfo>, val activeDisplayId: String) : ControlFromHost
    data class PermissionsChanged(val permissions: Permissions) : ControlFromHost
    data class Quality(val quality: QualityPreset) : ControlFromHost
    /** Position on the active display; inside is false when the cursor is on another one. */
    data class Cursor(val x: Double, val y: Double, val inside: Boolean) : ControlFromHost
    data class Clipboard(val text: String) : ControlFromHost
    data class Chat(val text: String, val at: Double) : ControlFromHost
    data class Token(val token: String, val expiresAt: Double?, val persistent: Boolean) : ControlFromHost
    data class Pong(val id: Double) : ControlFromHost
    data class Notice(val code: NoticeCode, val detail: String? = null) : ControlFromHost
    data class Bye(val reason: ByeReason) : ControlFromHost

    val json: Json
        get() = when (this) {
            is Welcome -> obj(
                "t" to "welcome", "hostName" to hostName, "permissions" to permissions.json, "displays" to displays.map { it.json },
                "activeDisplayId" to activeDisplayId, "quality" to quality, "features" to features?.toList(),
            )
            is People -> obj("t" to "people", "you" to you, "people" to people.map { it.json })
            is Desk -> obj("t" to "desk", "where" to where, "service" to service)
            is Privacy -> obj("t" to "privacy", "on" to on)
            is Offered -> obj("t" to "offer", "offer" to offer.json)
            is OfferGone -> obj("t" to "offer-gone", "id" to id)
            is ClipDone -> obj("t" to "clip-done", "id" to id, "ok" to ok)
            is Lan -> obj("t" to "lan", "lan" to lan.json)
            is Wake -> obj("t" to "wake", "wake" to wake.json)
            is Presence -> obj("t" to "presence", "key" to key)
            is Limit -> obj("t" to "limit", "leftMs" to (leftMs ?: Json.Null))
            is Wallpaper -> obj("t" to "wallpaper", "image" to image)
            is Displays -> obj("t" to "displays", "displays" to displays.map { it.json }, "activeDisplayId" to activeDisplayId)
            is PermissionsChanged -> obj("t" to "permissions", "permissions" to permissions.json)
            is Quality -> obj("t" to "quality", "quality" to quality)
            is Cursor -> obj("t" to "cursor", "x" to x, "y" to y, "inside" to inside)
            is Clipboard -> obj("t" to "clipboard", "text" to text)
            is Chat -> obj("t" to "chat", "text" to text, "at" to at)
            is Token -> obj("t" to "token", "token" to token, "expiresAt" to (expiresAt ?: Json.Null), "persistent" to persistent)
            is Pong -> obj("t" to "pong", "id" to id)
            is Notice -> obj("t" to "notice", "code" to code, "detail" to detail)
            is Bye -> obj("t" to "bye", "reason" to reason)
        }

    fun encode(): String = json.stringify()

    companion object {
        fun parse(text: String): ControlFromHost? {
            val o = message(text) ?: return null
            fun displays() = o["displays"].list(32, DisplayInfo::parse)
            return when (o["t"].str(32)) {
                "welcome" -> Welcome(
                    o["hostName"].str(64) ?: return null, Permissions.parse(o["permissions"]) ?: return null, displays() ?: return null,
                    o["activeDisplayId"].str(64) ?: return null, o["quality"].oneOf() ?: return null, Feature.parse(o["features"]),
                )
                "people" -> People(o["you"].str(64, 1) ?: return null, o["people"].list(32, Person::parse) ?: return null)
                "desk" -> Desk(o["where"].oneOf() ?: return null, o["service"].bool() ?: return null)
                "privacy" -> Privacy(o["on"].bool() ?: return null)
                "offer" -> Offered(Offer.parse(o["offer"]) ?: return null)
                "offer-gone" -> OfferGone(o["id"].token() ?: return null)
                "clip-done" -> ClipDone(o["id"].token() ?: return null, o["ok"].bool() ?: return null)
                "lan" -> Lan(LanInfo.parse(o["lan"]) ?: return null)
                "wake" -> Wake(WakeInfo.parse(o["wake"]) ?: return null)
                "presence" -> Presence(o["key"].b64(43, 43) ?: return null)
                "limit" -> Limit(if (o["leftMs"] == Json.Null) null else o["leftMs"].int(0, 86_400_000) ?: return null)
                "wallpaper" -> Wallpaper(o["image"].str(Limits.MAX_WALLPAPER_CHARS)?.takeIf { it.isEmpty() || it.length >= 100 && JPEG.matches(it) } ?: return null)
                "displays" -> Displays(displays() ?: return null, o["activeDisplayId"].str(64) ?: return null)
                "permissions" -> PermissionsChanged(Permissions.parse(o["permissions"]) ?: return null)
                "quality" -> Quality(o["quality"].oneOf() ?: return null)
                "cursor" -> Cursor(
                    o["x"].num(0.0, 1.0) ?: return null, o["y"].num(0.0, 1.0) ?: return null, o["inside"].bool() ?: return null,
                )
                "clipboard" -> Clipboard(o["text"].str(Limits.MAX_CLIPBOARD_CHARS) ?: return null)
                "chat" -> Chat(o["text"].str(Limits.MAX_CHAT_CHARS, 1) ?: return null, o["at"].ms() ?: return null)
                "token" -> {
                    val expires = if (o["expiresAt"] == Json.Null) null else o["expiresAt"].ms() ?: return null
                    Token(o["token"].b64(43, 43) ?: return null, expires, o["persistent"].bool() ?: return null)
                }
                "pong" -> Pong(o["id"].ms() ?: return null)
                "notice" -> Notice(o["code"].oneOf() ?: return null, o["detail"].str(256))
                "bye" -> Bye(o["reason"].oneOf() ?: return null)
                else -> null
            }
        }
    }
}

sealed interface ControlFromClient {
    data class SetDisplay(val id: String) : ControlFromClient
    data class SetQuality(val quality: QualityPreset) : ControlFromClient
    /** Feature `auto`. Pictures pile up here: this client decodes only `fps` of them per second. Repeated while that lasts. */
    data class Behind(val fps: Double) : ControlFromClient
    data class SetAudio(val enabled: Boolean) : ControlFromClient
    data class Clipboard(val text: String) : ControlFromClient
    data class Chat(val text: String, val at: Double) : ControlFromClient
    data class System(val action: SystemAction) : ControlFromClient
    /** Feature `touch`. */
    data class Nav(val key: NavKey) : ControlFromClient
    data class Privacy(val on: Boolean) : ControlFromClient
    /** This client started or stopped recording; everyone and the PC itself are told. */
    data class Recording(val on: Boolean) : ControlFromClient
    /** A stroke on the shared screen: x,y pairs 0..1. The same id continues it. `width` is a fraction of the display height. */
    data class Draw(val id: Long, val color: String, val width: Double, val points: List<Double>, val end: Boolean) : ControlFromClient
    data object DrawUndo : ControlFromClient
    data object DrawClear : ControlFromClient
    /** Everything uploaded with `clip: id` goes on the clipboard of the PC. */
    data class ClipSet(val id: String, val kind: OfferKind) : ControlFromClient
    /** Asks for a persistent token. The host refuses unless the unattended password was used. */
    data object Trust : ControlFromClient
    /** Feature `limit`: shows the plan of this device, see Me.badge. */
    data class Badge(val badge: String) : ControlFromClient
    data class Ping(val id: Double) : ControlFromClient
    data object Bye : ControlFromClient

    val json: Json
        get() = when (this) {
            is SetDisplay -> obj("t" to "set-display", "id" to id)
            is SetQuality -> obj("t" to "set-quality", "quality" to quality)
            is Behind -> obj("t" to "behind", "fps" to fps)
            is SetAudio -> obj("t" to "set-audio", "enabled" to enabled)
            is Clipboard -> obj("t" to "clipboard", "text" to text)
            is Chat -> obj("t" to "chat", "text" to text, "at" to at)
            is System -> obj("t" to "system", "action" to action)
            is Nav -> obj("t" to "nav", "key" to key)
            is Privacy -> obj("t" to "privacy", "on" to on)
            is Recording -> obj("t" to "recording", "on" to on)
            is Draw -> obj("t" to "draw", "id" to id, "color" to color, "width" to width, "points" to points, "end" to end)
            DrawUndo -> obj("t" to "draw-undo")
            DrawClear -> obj("t" to "draw-clear")
            is ClipSet -> obj("t" to "clip-set", "id" to id, "kind" to kind)
            Trust -> obj("t" to "trust")
            is Badge -> obj("t" to "badge", "badge" to badge)
            is Ping -> obj("t" to "ping", "id" to id)
            Bye -> obj("t" to "bye")
        }

    fun encode(): String = json.stringify()

    companion object {
        private val COLOR = Regex("#[0-9a-f]{6}")

        fun parse(text: String): ControlFromClient? {
            val o = message(text) ?: return null
            return when (o["t"].str(32)) {
                "set-display" -> SetDisplay(o["id"].str(64, 1) ?: return null)
                "set-quality" -> SetQuality(o["quality"].oneOf() ?: return null)
                "behind" -> Behind(o["fps"].num(0.0, 1000.0) ?: return null)
                "set-audio" -> SetAudio(o["enabled"].bool() ?: return null)
                "clipboard" -> Clipboard(o["text"].str(Limits.MAX_CLIPBOARD_CHARS) ?: return null)
                "chat" -> Chat(o["text"].str(Limits.MAX_CHAT_CHARS, 1) ?: return null, o["at"].ms() ?: return null)
                "system" -> System(o["action"].oneOf() ?: return null)
                "nav" -> Nav(o["key"].oneOf() ?: return null)
                "privacy" -> Privacy(o["on"].bool() ?: return null)
                "recording" -> Recording(o["on"].bool() ?: return null)
                "draw" -> Draw(
                    o["id"].u32() ?: return null, o["color"].str(7)?.takeIf(COLOR::matches) ?: return null,
                    o["width"].num(0.0005, 0.1) ?: return null,
                    o["points"].list(Limits.MAX_DRAW_NUMBERS) { it.num(0.0, 1.0) }?.takeIf { it.size % 2 == 0 } ?: return null,
                    o["end"].bool() ?: return null,
                )
                "draw-undo" -> DrawUndo
                "draw-clear" -> DrawClear
                "clip-set" -> {
                    val kind = o["kind"].oneOf<OfferKind>()?.takeIf { it != OfferKind.PRINT } ?: return null
                    ClipSet(o["id"].token() ?: return null, kind)
                }
                "trust" -> Trust
                "badge" -> Badge((o["badge"] as? Json.Str)?.value?.takeIf(Me.BADGE::matches) ?: return null)
                "ping" -> Ping(o["id"].ms() ?: return null)
                "bye" -> Bye
                else -> null
            }
        }
    }
}
