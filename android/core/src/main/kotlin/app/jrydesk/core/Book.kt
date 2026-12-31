package app.jrydesk.core

import java.security.GeneralSecurityException
import javax.crypto.Cipher
import javax.crypto.spec.GCMParameterSpec
import javax.crypto.spec.SecretKeySpec

/** One computer of the address book that travels between the devices of a person. Passwords and tokens never go in here. */
data class BookItem(
    val hostId: String,
    /** Origin of the server that knows the computer. */
    val server: String,
    val name: String, val alias: String, val favorite: Boolean, val wake: WakeInfo? = null,
    /** Key for asking whether it is online. */
    val presence: String? = null,
    /** Epoch ms of the last change by a person; the newest wins. */
    val editedAt: Long,
    val deleted: Boolean = false,
) {
    val key: String get() = "$server|$hostId"

    // The order of the fields decides ties between equal edits, so it is the one of book.ts.
    internal val json
        get() = obj(
            "hostId" to hostId, "server" to server, "name" to name, "alias" to alias, "favorite" to favorite, "wake" to wake?.json,
            "presence" to presence, "editedAt" to editedAt, "deleted" to if (deleted) true else null,
        )

    companion object {
        private val ORIGIN = Regex("https?://[^/\\s]{1,255}")

        internal fun parse(v: Json): BookItem? {
            val o = v as? Json.Obj ?: return null
            fun text(key: String, max: Int) = (o[key] as? Json.Str)?.value?.take(max) ?: ""
            return BookItem(
                o["hostId"].hostId() ?: return null, (o["server"] as? Json.Str)?.value?.takeIf(ORIGIN::matches)?.let(ServerAddress::current) ?: return null,
                text("name", 64), text("alias", 40), o["favorite"].bool() == true, WakeInfo.parse(o["wake"]), o["presence"].b64(43, 43),
                o["editedAt"].size() ?: return null, o["deleted"].bool() == true,
            )
        }
    }
}

/** 20 random bytes from which the address of the book, the right to it and its encryption come. */
class SyncKey private constructor(internal val bytes: ByteArray) {
    /** XXXX-XXXX-… , 32 letters and digits. */
    val text: String get() = Base32.encode(bytes).chunked(4).joinToString("-")
    val bookId: String by lazy { DeskCrypto.toBase64Url(derive("id", 16)) }
    val bookAuth: String by lazy { DeskCrypto.toBase64Url(derive("auth", 32)) }

    /** For a QR code: also tells the new device which server to use. */
    fun link(server: ServerAddress): String = SCHEME + server.origin + "#" + text

    private fun derive(info: String, length: Int): ByteArray {
        val inner = DeskCrypto.hmac(ByteArray(32)).doFinal(bytes)
        // One block of HKDF is as much as is ever asked for.
        return DeskCrypto.hmac(inner).doFinal("palmdesk/1 book $info".toByteArray() + 1).copyOf(length)
    }

    private fun cipher(mode: Int, nonce: ByteArray): Cipher = Cipher.getInstance("AES/GCM/NoPadding").apply {
        init(mode, SecretKeySpec(derive("data", 32), "AES"), GCMParameterSpec(128, nonce))
        updateAAD(bookId.toByteArray())
    }

    /** 12 bytes nonce, then AES-256-GCM of the JSON, bound to the id. */
    fun seal(items: List<BookItem>, nonce: ByteArray = DeskCrypto.randomBytes(12)): ByteArray =
        nonce + cipher(Cipher.ENCRYPT_MODE, nonce).doFinal(obj("v" to 1, "items" to items.map { it.json }).stringify().toByteArray())

    /** Null when the data was changed, belongs to another key, or is no book. */
    fun open(data: ByteArray): List<BookItem>? {
        if (data.size < 28 || data.size > Book.MAX_BYTES) return null
        val plain = try {
            cipher(Cipher.DECRYPT_MODE, data.copyOf(12)).doFinal(data, 12, data.size - 12)
        } catch (_: GeneralSecurityException) {
            return null
        }
        val book = message(String(plain)) ?: return null
        if (book["v"] != Json.Num(1.0)) return null
        return (book["items"] as? Json.Arr)?.items?.take(Book.MAX_ITEMS)?.mapNotNull(BookItem::parse)
    }

    override fun equals(other: Any?) = other is SyncKey && other.bytes.contentEquals(bytes)
    override fun hashCode() = bytes.contentHashCode()

    companion object {
        private const val SIZE = 20
        private const val SCHEME = "jrydesk-sync:"
        private val LINK = Regex("jrydesk-sync:(https?://[^#\\s/]+)#([A-Za-z2-7-]+)")

        fun random() = SyncKey(DeskCrypto.randomBytes(SIZE))
        fun parse(text: String): SyncKey? = Base32.decode(text)?.takeIf { it.size == SIZE }?.let(::SyncKey)

        fun parseLink(text: String): Pair<ServerAddress, SyncKey>? {
            val parts = LINK.matchEntire(text.trim())?.groupValues ?: return null
            val server = ServerAddress.parseOrNull(parts[1]) ?: return null
            return server to (parse(parts[2]) ?: return null)
        }
    }
}

object Book {
    const val PATH = "/api/book/"
    const val MAX_BYTES = 256 * 1024
    const val MAX_ITEMS = 1000
    /** Deleted entries are kept this long, so that a device that was off learns about them. */
    const val TOMBSTONE_MS = 90L * 24 * 3600 * 1000

    /** Same result in every order: newest edit wins, at the same moment a deletion, then the greater JSON. Sorted by key. */
    fun merge(a: List<BookItem>, b: List<BookItem>, now: Long): List<BookItem> {
        val out = HashMap<String, BookItem>()
        for (item in a + b) {
            val old = out[item.key]
            if (old == null || wins(item, old)) out[item.key] = item
        }
        return out.values.filter { !it.deleted || now - it.editedAt < TOMBSTONE_MS }.sortedBy { it.key }.take(MAX_ITEMS)
    }

    private fun wins(x: BookItem, y: BookItem): Boolean = when {
        x.editedAt != y.editedAt -> x.editedAt > y.editedAt
        x.deleted != y.deleted -> x.deleted
        else -> x.json.stringify() > y.json.stringify()
    }
}
