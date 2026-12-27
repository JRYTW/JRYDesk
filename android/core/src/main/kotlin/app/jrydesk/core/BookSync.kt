package app.jrydesk.core

import java.io.IOException
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Job
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.launch

enum class BookError(private val say: () -> String, private val number: Int) {
    OFFLINE({ t("連不上伺服器") }, 801),
    NOT_FOUND({ t("找不到這個同步碼") }, 802),
    DAMAGED({ t("無法解開同步資料") }, 803),
    REFUSED({ t("同步碼無效") }, 804),
    BUSY({ t("伺服器忙碌中") }, 805),
    GONE({ t("同步已停止") }, 807),
    BAD_KEY({ t("同步碼不正確") }, 808),
    NO_SERVER({ t("尚未連上伺服器") }, 810);

    val text get() = FailureText(say(), number).line
}

data class BookState(
    /** Null: not syncing. */
    val key: String? = null, val link: String? = null, val server: ServerAddress? = null, val busy: Boolean = false,
    /** Epoch ms of the last success. */
    val at: Long = 0, val error: BookError? = null,
    /** It belongs to the account, which looks after it. */
    val account: Boolean = false,
)

/** Keeps the computers of this device equal to those of the user's other devices. The server only sees sealed data. */
class BookSync(
    private val scope: CoroutineScope, private val store: Store, private val http: Http,
    /** The server for new books, and of computers that have none of their own. */
    private val home: () -> ServerAddress?, private val clock: Clock = SystemClock,
) {
    private class Kept(
        val key: SyncKey, val server: ServerAddress,
        /** Revision seen last; null before the first contact. */
        val rev: String? = null,
        /** The book as it was then, with deletions. */
        val items: List<BookItem> = emptyList(),
        val at: Long = 0,
        val account: Boolean = false,
    )

    private class Failure(val code: BookError) : Exception(code.name)

    private var kept: Kept? = load()
    private val now = MutableStateFlow(view())
    val state: StateFlow<BookState> = now.asStateFlow()
    private var running: Job? = null
    private var timer: Job? = null
    private var looks: Job? = null
    /** What the server had last, to notice edits. */
    private var synced: List<BookItem>? = null

    init {
        watch()
    }

    /** Call once, when the app starts. */
    fun start() {
        scope.launch {
            while (true) {
                sync()
                delay(EVERY_MS)
            }
        }
    }

    // ---------------------------------------------------------------- on/off

    /** A new book with the computers of this device. */
    fun create() = adopt(SyncKey.random(), home(), mustExist = false)

    /** Joins the book of another device: its sync code, or the whole link of its QR code. */
    fun join(text: String) {
        val link = SyncKey.parseLink(text)
        val key = link?.second ?: SyncKey.parse(text) ?: return fail(BookError.BAD_KEY)
        adopt(key, link?.first ?: home(), mustExist = true)
    }

    private fun adopt(key: SyncKey, server: ServerAddress?, mustExist: Boolean) {
        if (server == null) return fail(BookError.NO_SERVER)
        work { keep(exchange(Kept(key, server), mustExist)) }
    }

    /** The book of the account, or null without one. What a book of the user's own had goes into it. */
    internal fun follow(key: SyncKey?, server: ServerAddress?) {
        val k = kept
        if (key == null || server == null) return if (k?.account == true) stop() else Unit
        if (k?.account == true && k.key == key && k.server == server) return
        running?.cancel()
        running = null
        keep(Kept(key, server, items = k?.items.orEmpty(), account = true))
        now.value = view()
        sync()
    }

    /** Only this device stops; its list of computers stays. */
    fun stop() {
        running?.cancel()
        keep(null)
        now.value = view()
    }

    /** Removes the book from the server; the other devices stop when they notice. */
    fun erase() {
        val k = kept ?: return
        running?.cancel()
        work {
            val r = request(k, "DELETE")
            if (!r.ok && r.status != 404) throw failure(r)
            keep(null)
        }
    }

    /** While somebody sees the list, a device that has just signed in should appear at once. Quiet as long as nothing changed. */
    fun watchList(on: Boolean) {
        looks?.cancel()
        looks = if (!on) null else scope.launch {
            while (true) {
                delay(LOOK_MS)
                val k = kept?.takeIf { it.rev != null } ?: continue
                if (running?.isActive == true || timer?.isActive == true || now.value.error != null) continue
                val r = try {
                    request(k, "GET")
                } catch (_: IOException) {
                    continue
                }
                if (r.status != 429 && (!r.ok || revision(r) != k.rev) && kept === k) sync()
            }
        }
    }

    // ------------------------------------------------------------------ sync

    fun sync() {
        val k = kept ?: return
        if (running?.isActive == true) return
        work { keep(exchange(k, mustExist = false)) }
    }

    private fun work(job: suspend () -> Unit) {
        timer?.cancel()
        timer = null
        now.value = now.value.copy(busy = true, error = null)
        running = scope.launch {
            val error = try {
                job()
                null
            } catch (e: Failure) {
                e.code
            } catch (_: IOException) {
                BookError.OFFLINE
            }
            if (error == BookError.GONE) keep(null)
            now.value = view().copy(error = error)
            running = null
            // Something may have been edited meanwhile.
            changed()
        }
    }

    /** Read, merge, write; again when another device was faster. */
    private suspend fun exchange(k: Kept, mustExist: Boolean): Kept {
        repeat(TRIES) {
            val got = request(k, "GET")
            val remote = when {
                got.ok -> Book.merge(k.key.open(got.body) ?: throw Failure(BookError.DAMAGED), emptyList(), clock.now)
                got.status != 404 -> throw failure(got)
                mustExist -> throw Failure(BookError.NOT_FOUND)
                // It was there once, so someone deleted it. Writing it again would undo that.
                k.rev != null && !k.account -> throw Failure(BookError.GONE)
                else -> emptyList()
            }
            var rev = if (got.ok) revision(got) ?: "0" else "0"
            // Before the first contact, a computer without a mark of the user's says less than what the others know about it.
            val known = if (k.rev == null) remote.filter { !it.deleted }.mapTo(HashSet()) { it.hostId } else emptySet()
            val merged = mine(k.items + remote, known)
            if (!got.ok || merged != remote) {
                val put = request(k, "PUT", k.key.seal(merged), rev)
                if (put.status == 412) return@repeat
                if (!put.ok) throw failure(put)
                rev = revision(put) ?: rev
            }
            synced = merged
            // Edits made while this was on its way are newer, and go out with the next one.
            val items = mine(merged + kept?.items.orEmpty(), known)
            store.applyBook(items, home(), known)
            return Kept(k.key, k.server, rev, items, clock.now, k.account)
        }
        throw Failure(BookError.BUSY)
    }

    /** `items` and what this device has. Computers in `known` only count when they have a name or a star from here. */
    private fun mine(items: List<BookItem>, known: Set<String> = emptySet()): List<BookItem> {
        val home = home()
        val own = store.hosts.value.filterNot { it.isUnnamed(known) }.mapNotNull { h ->
            val server = h.server ?: home ?: return@mapNotNull null
            BookItem(h.id, server.origin, h.name.take(64), h.alias.orEmpty().take(40), h.favorite, h.wake, h.presence, h.editedAt)
        }
        return Book.merge(items, own, clock.now)
    }

    private fun changed() {
        val k = kept ?: return
        if (running?.isActive == true && now.value.busy || timer?.isActive == true) return
        if (mine(k.items) == synced) return
        timer = scope.after(if (now.value.error == null) EDIT_MS else AFTER_ERROR_MS) {
            timer = null
            sync()
        }
    }

    private fun removed(host: KnownHost) {
        val k = kept ?: return
        val server = host.server ?: home() ?: return
        // Under every address: it must not come back by another one.
        val same = k.items.filter { it.hostId == host.id && !it.deleted }
        val at = store.editedNow(same.maxOfOrNull { it.editedAt }.let { maxOf(it ?: 0, host.editedAt) })
        val gone = (same.map { it.server } + server.origin).distinct().map { BookItem(host.id, it, "", "", false, editedAt = at, deleted = true) }
        val keys = gone.mapTo(HashSet()) { it.key }
        keep(Kept(k.key, k.server, k.rev, k.items.filter { it.key !in keys } + gone, k.at, k.account))
        changed()
    }

    // ---------------------------------------------------------------- server

    private suspend fun request(k: Kept, method: String, body: ByteArray? = null, rev: String? = null): HttpAnswer {
        val headers = HashMap<String, String>()
        headers["Authorization"] = "Bearer ${k.key.bookAuth}"
        if (body != null) {
            headers["Content-Type"] = "application/octet-stream"
            headers["If-Match"] = "\"$rev\""
        }
        return http.request(method, k.server.url(Book.PATH + k.key.bookId), headers, body, maxBytes = Book.MAX_BYTES)
    }

    private fun failure(r: HttpAnswer) = Failure(if (r.status == 401 || r.status == 403) BookError.REFUSED else BookError.BUSY)

    /** Proxies that compress mark the tag as weak. */
    private fun revision(r: HttpAnswer) = r.header("ETag")?.let { REVISION.matchEntire(it)?.groupValues?.get(1) }

    // ----------------------------------------------------------------- state

    private fun load(): Kept? {
        val o = store.book as? Json.Obj ?: return null
        return Kept(
            o["key"].str(64)?.let(SyncKey::parse) ?: return null, o["server"].str(4096)?.let(ServerAddress::parseOrNull) ?: return null,
            o["rev"].str(64, 1), (o["items"] as? Json.Arr)?.items.orEmpty().mapNotNull(BookItem::parse), o["at"].size() ?: 0,
            o["account"].bool() == true,
        )
    }

    private fun keep(k: Kept?) {
        kept = k
        store.book = k?.let {
            obj("key" to k.key.text, "server" to k.server.origin, "rev" to k.rev, "items" to k.items.map { it.json }, "at" to k.at, "account" to k.account)
        }
        watch()
    }

    private fun watch() {
        store.onRemoved = if (kept == null) null else ::removed
        store.onEdited = if (kept == null) null else ::changed
    }

    private fun view() = BookState(kept?.key?.text, kept?.let { it.key.link(it.server) }, kept?.server, at = kept?.at ?: 0, account = kept?.account == true)

    private fun fail(error: BookError) {
        now.value = now.value.copy(error = error)
    }

    private companion object {
        const val EDIT_MS = 2000L
        const val AFTER_ERROR_MS = 60_000L
        const val EVERY_MS = 15 * 60_000L
        const val LOOK_MS = 10_000L
        const val TRIES = 5
        val REVISION = Regex("(?:W/)?\"([^\"]+)\"")
    }
}
