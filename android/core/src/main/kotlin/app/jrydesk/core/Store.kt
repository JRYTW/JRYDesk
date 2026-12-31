package app.jrydesk.core

import kotlin.math.max
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow

data class Prefs(
    val mode: PointerMode = PointerMode.TRACKPAD, val speed: Double = 1.0,
    /** The gesture tutorial has been shown. */
    val helpSeen: Boolean = false,
    /** For ids without an address; null means the one the app was built with. */
    val server: ServerAddress? = null,
    /** Epoch ms of the last look for a new version. */
    val updateCheckedAt: Long = 0,
    /** Pictures copied on the PC come to the clipboard of the phone by themselves. */
    val autoPictures: Boolean = true,
    val look: Look = Look(),
    /** Decode the picture in hardware where the device can. */
    val hardware: Boolean = true,
    /** The floating button during a connection; the fan also opens from the edges of the screen. */
    val ball: Boolean = true,
    /** A small ring shows where the finger has moved the pointer, ahead of the picture. */
    val aim: Boolean = true,
    /** Delay, pictures per second and route stay on the screen during a connection. */
    val showStatus: Boolean = false,
    /** Others may come back after they have left: the screen goes on being shared. Null: only a television does so. */
    val keepSharing: Boolean? = null,
    /** A television shares its screen by itself after every start, for those who know the password. */
    val unattended: Boolean = false,
    /** It is used with a remote control, from far away. Null: as it looks to the app. */
    val tv: Boolean? = null,
    /** The version that the user has been told about. */
    val updateOffered: String = "",
    /** Keys on the screen. */
    val pads: PadBook = PadBook(),
    /** What a membership brings has been shown. */
    val welcomed: Boolean = false,
)

data class KnownHost(
    val id: String,
    /** Name reported by the PC. */
    val name: String, val alias: String? = null, val favorite: Boolean = false,
    /** Epoch ms; 0: known from another device, never connected to from here. */
    val lastAt: Long,
    /** Last change that other devices should hear about. */
    val editedAt: Long = lastAt,
    /** Null: the one from the preferences. */
    val server: ServerAddress? = null, val wake: WakeInfo? = null,
    /** Key for asking whether it is online. */
    val presence: String? = null,
) {
    val displayName get() = alias ?: name
}

/** Nothing about it comes from the user of this device. */
internal fun KnownHost.isUnnamed(ids: Set<String>) = alias == null && !favorite && id in ids

internal data class StoredToken(
    val token: String, val expiresAt: Long?,
    /** Whether the chain of logins behind this token started with a password. */
    val verified: Boolean,
) {
    override fun toString() = "StoredToken"
}

internal enum class TokenKind { RESUME, TRUSTED }

/** Known computers, preferences and login tokens. Passwords are never stored. */
class Store(defaults: KeyValueStore, secure: KeyValueStore, private val clock: Clock = SystemClock) {
    private val defaults = Backed(defaults)
    private val secure = Backed(secure)
    private val resume = HashMap<String, StoredToken>()
    val deviceId: String

    private val hostList = MutableStateFlow(loadHosts(this.defaults.json(HOSTS)))
    val hosts: StateFlow<List<KnownHost>> = hostList.asStateFlow()
    private val coverMap = MutableStateFlow(hosts.value.mapNotNull { h -> this.defaults[COVER + h.id]?.let { h.id to it } }.toMap())
    /** Desktop backgrounds, base64 JPEG, by id. */
    val covers: StateFlow<Map<String, String>> = coverMap.asStateFlow()
    private val prefsNow = MutableStateFlow(loadPrefs(this.defaults.json(PREFS)))
    val prefs: StateFlow<Prefs> = prefsNow.asStateFlow()

    /** Address book sync: hears of every change by the user, and wants all computers kept. */
    internal var onEdited: (() -> Unit)? = null
    internal var onRemoved: ((KnownHost) -> Unit)? = null

    init {
        val saved = this.secure[DEVICE]
        if (saved != null && saved.length in 16..64 && saved.all(::isBase64Url)) deviceId = saved
        else {
            deviceId = DeskCrypto.randomToken(24)
            this.secure[DEVICE] = deviceId
        }
    }

    fun setPrefs(change: Prefs.() -> Prefs) {
        val p = prefsNow.value.change()
        prefsNow.value = p
        defaults[PREFS] = obj(
            "v" to 2, "mode" to p.mode, "speed" to p.speed, "helpSeen" to p.helpSeen, "server" to p.server?.text,
            "updateCheckedAt" to p.updateCheckedAt, "autoPictures" to p.autoPictures, "look" to p.look.json, "hardware" to p.hardware, "ball" to p.ball, "aim" to p.aim, "showStatus" to p.showStatus, "keepSharing" to p.keepSharing, "unattended" to p.unattended, "tv" to p.tv, "updateOffered" to p.updateOffered, "pads" to Pads.write(p.pads), "welcomed" to p.welcomed,
        ).stringify()
    }

    // ------------------------------------------------------- known computers

    fun host(id: String): KnownHost? = hosts.value.firstOrNull { it.id == id }

    /** The clock of another device may be ahead, and the newest edit wins. */
    internal fun editedNow(last: Long = 0): Long = max(clock.now, last + 1)

    internal fun touchHost(id: String, name: String, server: ServerAddress?) {
        val now = clock.now
        val old = host(id)
        val label = name.ifEmpty { old?.name ?: t("Windows 電腦") }
        val edited = if (old == null) now else if (label == old.name) old.editedAt else editedNow(old.editedAt)
        val host = KnownHost(id, label, old?.alias, old?.favorite ?: false, now, edited, server ?: old?.server, old?.wake, old?.presence)
        save(listOf(host) + hosts.value.filter { it.id != id })
        if (label != old?.name) onEdited?.invoke()
    }

    /** This device itself, which others may control: the address book tells them. */
    fun enlist(id: String, name: String, server: ServerAddress, presence: String) {
        if (host(id)?.let { it.name == name && it.presence == presence } == true) return
        touchHost(id, name, server)
        setPresence(id, presence)
    }

    fun setAlias(id: String, alias: String?) = edit(id) { copy(alias = alias?.trim()?.ifEmpty { null }) }
    fun setFavorite(id: String, favorite: Boolean) = edit(id) { copy(favorite = favorite) }
    fun setServer(id: String, server: ServerAddress) = edit(id) { copy(server = server) }
    internal fun setWake(id: String, wake: WakeInfo) = edit(id) { copy(wake = wake) }

    internal fun setPresence(id: String, key: String) = edit(id) { copy(presence = key) }

    /** Where it is on its own network. Other devices learn that by themselves. */
    internal fun lan(id: String): LanInfo? = LanInfo.parse(defaults.json(LAN + id))
    internal fun setLan(id: String, lan: LanInfo) {
        if (host(id) != null && lan(id) != lan) defaults[LAN + id] = lan.json.stringify()
    }

    internal fun setCover(id: String, image: String) {
        if (covers.value[id].orEmpty() == image) return
        defaults[COVER + id] = image.ifEmpty { null }
        coverMap.value = if (image.isEmpty()) covers.value - id else covers.value + (id to image)
    }

    /** The computer stays in the list, but connecting needs the password again. */
    fun forgetLogin(id: String) = TokenKind.entries.forEach { setToken(it, id, null) }

    fun removeHost(id: String) {
        val old = host(id) ?: return
        forgetLogin(id)
        save(hosts.value.filter { it.id != id })
        onRemoved?.invoke(old)
    }

    private fun edit(id: String, change: KnownHost.() -> KnownHost) {
        val old = host(id) ?: return
        val new = old.change()
        if (new == old) return
        save(hosts.value.map { if (it === old) new.copy(editedAt = editedNow(old.editedAt)) else it })
        onEdited?.invoke()
    }

    /**
     * What the other devices know. `home` is the server of computers that have none of their own. A computer keeps the
     * address that this device uses, and takes the newest name from any; those in `unnamed` take every name.
     */
    internal fun applyBook(items: List<BookItem>, home: ServerAddress?, unnamed: Set<String> = emptySet()) {
        val before = hosts.value.mapTo(HashSet()) { it.id }
        val all = hosts.value.associateByTo(LinkedHashMap()) { it.id }
        for (item in items) {
            val server = ServerAddress.parseOrNull(item.server) ?: continue
            val old = all[item.hostId]
            if (item.deleted) {
                if (old == null || (old.server ?: home) != server) continue
                all.remove(item.hostId)
                forgetLogin(item.hostId)
            } else {
                val same = old != null && (old.server ?: home) == server
                val place = if (same || item.hostId in before) old?.server else server.takeIf { it != home }
                val mine = old != null && !old.isUnnamed(unnamed) && (old.editedAt > item.editedAt || !same && old.editedAt == item.editedAt)
                all[item.hostId] = if (mine) old.copy(server = place) else KnownHost(
                    item.hostId, item.name, item.alias.ifEmpty { null }, item.favorite, old?.lastAt ?: 0, item.editedAt, place, item.wake ?: old?.wake,
                    item.presence ?: old?.presence,
                )
            }
        }
        if (all.values.toList() != hosts.value) save(all.values.toList())
    }

    private fun save(list: List<KnownHost>) {
        // Whoever stops syncing keeps the whole list.
        val most = if (onRemoved == null) max(MAX_RECENT, hosts.value.count { !it.favorite }) else Book.MAX_ITEMS
        var recent = 0
        val kept = list.sortedByDescending { it.lastAt }.filter { it.favorite || ++recent <= most }
        for (h in hosts.value) if (kept.none { it.id == h.id }) defaults[LAN + h.id] = null
        hostList.value = kept
        for (id in covers.value.keys - kept.mapTo(HashSet()) { it.id }) setCover(id, "")
        defaults[HOSTS] = json(
            kept.map { h ->
                obj(
                    "id" to h.id, "name" to h.name, "alias" to h.alias, "favorite" to h.favorite, "lastAt" to h.lastAt, "editedAt" to h.editedAt,
                    "server" to h.server?.text, "wake" to h.wake?.json, "presence" to h.presence,
                )
            },
        ).stringify()
    }

    private fun loadHosts(raw: Json?): List<KnownHost> = (raw as? Json.Arr)?.items.orEmpty().mapNotNull { v ->
        val o = v as? Json.Obj
        val at = o?.get("lastAt").size()
        val id = o?.get("id").hostId()
        val name = o?.get("name").str(1024)
        if (o == null || id == null || name == null || at == null) null
        else KnownHost(
            id, name, o["alias"].str(1024, 1), o["favorite"].bool() == true, at, o["editedAt"].size() ?: at, server(o["server"]), WakeInfo.parse(o["wake"]),
            o["presence"].b64(43, 43),
        )
    }

    private fun loadPrefs(raw: Json?): Prefs {
        val o = raw as? Json.Obj ?: return Prefs()
        val d = Prefs()
        return Prefs(
            mode = o["mode"].oneOf<PointerMode>() ?: d.mode, speed = o["speed"].num(0.1, 10.0) ?: d.speed,
            helpSeen = o["helpSeen"].bool() ?: d.helpSeen, server = server(o["server"]),
            updateCheckedAt = o["updateCheckedAt"].size() ?: 0, autoPictures = o["autoPictures"].bool() ?: d.autoPictures,
            look = Look.parse(o["look"]), hardware = o["hardware"].bool() ?: d.hardware, ball = o["ball"].bool() ?: d.ball, aim = o["aim"].bool() ?: d.aim, showStatus = o["showStatus"].bool() ?: d.showStatus, keepSharing = o["keepSharing"].bool(), unattended = o["unattended"].bool() ?: d.unattended, tv = o["tv"].bool(), updateOffered = o["updateOffered"].str(64) ?: d.updateOffered, pads = Pads.read(o["pads"]), welcomed = o["welcomed"].bool() ?: false,
        )
    }

    private fun server(v: Json?) = v.str(4096)?.let(ServerAddress::parseOrNull)

    // ---------------------------------------------------------------- tokens

    fun remembers(id: String): Boolean = TokenKind.entries.any { token(it, id) != null }

    /** RESUME lives as long as the app, TRUSTED until it is revoked. */
    internal fun token(kind: TokenKind, id: String): StoredToken? {
        if (kind == TokenKind.RESUME) return resume[id]
        val o = (secure.json(TRUSTED) as? Json.Obj)?.get(id) as? Json.Obj
        val token = o?.get("token").b64(43, 43) ?: return null
        return StoredToken(token, o?.get("expiresAt").size(), o?.get("verified").bool() == true)
    }

    internal fun setToken(kind: TokenKind, id: String, token: StoredToken?) {
        if (kind == TokenKind.RESUME) {
            if (token == null) resume.remove(id) else resume[id] = token
            return
        }
        val all = (secure.json(TRUSTED) as? Json.Obj)?.fields.orEmpty().toMutableMap()
        if (token == null && id !in all) return
        if (token == null) all.remove(id)
        else all[id] = obj("token" to token.token, "expiresAt" to (token.expiresAt ?: Json.Null), "verified" to token.verified)
        secure[TRUSTED] = if (all.isEmpty()) null else Json.Obj(all).stringify()
    }

    // ----------------------------------------------- rules and address book

    internal var tunnelRules: List<TunnelRule>
        get() = (defaults.json(TUNNELS) as? Json.Arr)?.items.orEmpty().mapNotNull(TunnelRule::parse)
        set(rules) {
            defaults[TUNNELS] = json(rules.map { it.json }).stringify()
        }

    /** Its key opens the book on the server, so it is kept where the tokens are. */
    internal var book: Json?
        get() = secure.json(BOOK)
        set(value) {
            secure[BOOK] = value?.stringify()
        }

    // --------------------------------------------------------------- account

    /** With the pass of this device, so it is kept where the tokens are. */
    internal var account: Json.Obj?
        get() = secure.json(ACCOUNT) as? Json.Obj
        set(value) {
            secure[ACCOUNT] = value?.stringify()
        }

    /** A sign-in that is under way in the browser. */
    internal var signIn: Json.Obj?
        get() = secure.json(SIGN_IN) as? Json.Obj
        set(value) {
            secure[SIGN_IN] = value?.stringify()
        }

    internal var accountInfo: Json.Obj?
        get() = defaults.json(ACCOUNT_INFO) as? Json.Obj
        set(value) {
            defaults[ACCOUNT_INFO] = value?.stringify()
        }

    internal companion object {
        const val MAX_RECENT = 20
        const val DEVICE = "pd.device"
        const val HOSTS = "pd.hosts"
        const val TRUSTED = "pd.trusted"
        const val PREFS = "pd.prefs"
        const val TUNNELS = "pd.tunnels"
        const val BOOK = "pd.book"
        const val ACCOUNT = "pd.account"
        const val SIGN_IN = "pd.signin"
        const val ACCOUNT_INFO = "pd.server"
        /** Followed by the id of the computer. */
        const val LAN = "pd.lan."
        const val COVER = "pd.cover."
    }
}

/** Remembers what was written, so that a Keystore that refuses to work only costs persistence. */
private class Backed(private val store: KeyValueStore) {
    private val written = HashMap<String, String?>()

    operator fun get(key: String): String? = if (key in written) written[key] else store[key]
    operator fun set(key: String, value: String?) {
        written[key] = value
        store[key] = value
    }
    fun json(key: String): Json? = this[key]?.let(Json::parse)
}
