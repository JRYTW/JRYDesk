package app.jrydesk.core

enum class FileKind(override val wire: String) : Wire { FILE("file"), DIR("dir"), DRIVE("drive") }

data class FileEntry(
    val name: String,
    /** Absolute path on the PC. */
    val path: String,
    val kind: FileKind, val size: Long,
    /** Epoch ms. */
    val modified: Double,
) {
    internal val json get() = obj("name" to name, "path" to path, "kind" to kind, "size" to size, "modified" to modified)

    companion object {
        internal fun parse(v: Json): FileEntry? {
            val o = v.asObject() ?: return null
            return FileEntry(
                o["name"].str(1024, 1) ?: return null, o["path"].str(MAX_PATH, 1) ?: return null, o["kind"].oneOf() ?: return null,
                o["size"].ms()?.toLong() ?: return null, o["modified"].ms() ?: return null,
            )
        }
    }
}

data class TreeEntry(
    /** Below the folder that was asked for, with '/'. */
    val rel: String,
    /** Absolute path on the PC, for a download. */
    val path: String,
    val size: Long, val dir: Boolean,
) {
    internal val json get() = obj("rel" to rel, "path" to path, "size" to size, "dir" to dir)

    companion object {
        internal fun parse(v: Json): TreeEntry? {
            val o = v.asObject() ?: return null
            return TreeEntry(
                o["rel"].relativePath() ?: return null, o["path"].str(MAX_PATH, 1) ?: return null,
                o["size"].size() ?: return null, o["dir"].bool() ?: return null,
            )
        }
    }
}

enum class FileErrorCode(override val wire: String) : Wire {
    DENIED("denied"), NOT_FOUND("not-found"), EXISTS("exists"), TOO_LARGE("too-large"), IO("io"), BUSY("busy"), CANCELLED("cancelled"),
}

/** One part of an offer. */
data class OfferPart(val id: String, val index: Int)

sealed interface FileFromClient {
    /** path "" lists drives and common folders. */
    data class List(val req: Long, val path: String) : FileFromClient
    /** path is ignored when `offer` is given. */
    data class Download(
        val id: Long, val path: String, val offset: Long? = null, val stamp: String? = null, val offer: OfferPart? = null,
    ) : FileFromClient
    /** clip: into a hidden folder that a later ClipSet puts on the clipboard. */
    data class Upload(
        val id: Long, val name: String, val size: Long, val dir: String? = null, val rel: String? = null,
        val batch: String? = null, val key: String? = null, val clip: String? = null,
    ) : FileFromClient
    /** An empty folder. */
    data class Mkdir(val req: Long, val rel: String, val batch: String, val dir: String? = null, val clip: String? = null) : FileFromClient
    data class Tree(val req: Long, val path: String) : FileFromClient
    data class UploadEnd(val id: Long) : FileFromClient
    data class Cancel(val id: Long) : FileFromClient

    val json: Json
        get() = when (this) {
            is List -> obj("t" to "list", "req" to req, "path" to path)
            is Download -> obj(
                "t" to "download", "id" to id, "path" to path, "offset" to offset, "stamp" to stamp,
                "offer" to offer?.let { obj("id" to it.id, "index" to it.index) },
            )
            is Upload -> obj(
                "t" to "upload", "id" to id, "name" to name, "size" to size, "dir" to dir, "rel" to rel, "batch" to batch,
                "key" to key, "clip" to clip,
            )
            is Mkdir -> obj("t" to "mkdir", "req" to req, "rel" to rel, "batch" to batch, "dir" to dir, "clip" to clip)
            is Tree -> obj("t" to "tree", "req" to req, "path" to path)
            is UploadEnd -> obj("t" to "upload-end", "id" to id)
            is Cancel -> obj("t" to "file-cancel", "id" to id)
        }

    fun encode(): String = json.stringify()

    companion object {
        fun parse(text: String): FileFromClient? {
            val o = message(text) ?: return null
            val id = o["id"].u32()
            val req = o["req"].u32()
            fun dir() = o.optional("dir") { it.str(MAX_PATH, 1) }
            fun token(key: String) = o.optional(key) { it.token() }
            return when (o["t"].str(32)) {
                "list" -> List(req ?: return null, o["path"].str(MAX_PATH) ?: return null)
                "tree" -> Tree(req ?: return null, o["path"].str(MAX_PATH, 1) ?: return null)
                "mkdir" -> Mkdir(
                    req ?: return null, o["rel"].relativePath() ?: return null, o["batch"].token() ?: return null,
                    (dir() ?: return null).value, (token("clip") ?: return null).value,
                )
                "download" -> {
                    val offer = o.optional("offer") { v ->
                        val part = v.asObject()
                        val index = part?.get("index").int(0, Limits.MAX_OFFER_ITEMS - 1L)?.toInt()
                        part?.get("id").token()?.let { offer -> index?.let { OfferPart(offer, it) } }
                    } ?: return null
                    Download(
                        id ?: return null, o["path"].str(MAX_PATH, if (offer.value == null) 1 else 0) ?: return null,
                        (o.optional("offset") { it.size() } ?: return null).value,
                        (o.optional("stamp") { it.str(64, 1) } ?: return null).value, offer.value,
                    )
                }
                "upload" -> Upload(
                    id ?: return null, o["name"].str(1024, 1) ?: return null, o["size"].size() ?: return null,
                    (dir() ?: return null).value, (o.optional("rel") { it.relativePath() } ?: return null).value,
                    (token("batch") ?: return null).value, (token("key") ?: return null).value, (token("clip") ?: return null).value,
                )
                "upload-end" -> UploadEnd(id ?: return null)
                "file-cancel" -> Cancel(id ?: return null)
                else -> null
            }
        }
    }
}

sealed interface FileFromHost {
    /** truncated: the folder holds more than fits in one message. */
    data class Listing(
        val req: Long, val path: String, val parent: String?, val entries: List<FileEntry>, val truncated: Boolean,
    ) : FileFromHost
    data class ListError(val req: Long, val code: FileErrorCode) : FileFromHost
    data class Made(val req: Long) : FileFromHost
    /** Pages of one answer, in order. `skipped` counts what could not be read or was beyond the limit. */
    data class Tree(val req: Long, val entries: List<TreeEntry>, val last: Boolean, val skipped: Long) : FileFromHost
    data class Start(val id: Long, val name: String, val size: Long, val offset: Long? = null, val stamp: String? = null) : FileFromHost
    data class End(val id: Long) : FileFromHost
    data class UploadReady(val id: Long, val offset: Long? = null) : FileFromHost
    data class UploadDone(val id: Long, val path: String) : FileFromHost
    data class Error(val id: Long, val code: FileErrorCode) : FileFromHost
    data class Cancel(val id: Long) : FileFromHost

    val json: Json
        get() = when (this) {
            is Listing -> obj(
                "t" to "listing", "req" to req, "path" to path, "parent" to (parent ?: Json.Null), "entries" to entries.map { it.json },
                "truncated" to truncated,
            )
            is ListError -> obj("t" to "list-error", "req" to req, "code" to code)
            is Made -> obj("t" to "made", "req" to req)
            is Tree -> obj("t" to "tree", "req" to req, "entries" to entries.map { it.json }, "last" to last, "skipped" to skipped)
            is Start -> obj("t" to "file-start", "id" to id, "name" to name, "size" to size, "offset" to offset, "stamp" to stamp)
            is End -> obj("t" to "file-end", "id" to id)
            is UploadReady -> obj("t" to "upload-ready", "id" to id, "offset" to offset)
            is UploadDone -> obj("t" to "upload-done", "id" to id, "path" to path)
            is Error -> obj("t" to "file-error", "id" to id, "code" to code)
            is Cancel -> obj("t" to "file-cancel", "id" to id)
        }

    fun encode(): String = json.stringify()

    companion object {
        fun parse(text: String): FileFromHost? {
            val o = message(text) ?: return null
            val id = o["id"].u32()
            val req = o["req"].u32()
            return when (o["t"].str(32)) {
                "listing" -> Listing(
                    req ?: return null, o["path"].str(MAX_PATH) ?: return null,
                    if (o["parent"] == Json.Null) null else o["parent"].str(MAX_PATH) ?: return null,
                    o["entries"].list(5000, FileEntry::parse) ?: return null, o["truncated"].bool() ?: return null,
                )
                "list-error" -> ListError(req ?: return null, o["code"].oneOf() ?: return null)
                "made" -> Made(req ?: return null)
                "tree" -> Tree(
                    req ?: return null, o["entries"].list(5000, TreeEntry::parse) ?: return null, o["last"].bool() ?: return null,
                    o["skipped"].size() ?: return null,
                )
                "file-start" -> {
                    val size = o["size"].size() ?: return null
                    Start(id ?: return null, o["name"].str(1024, 1) ?: return null, size, o["offset"].int(0, size), o["stamp"].str(64, 1))
                }
                "file-end" -> End(id ?: return null)
                "upload-ready" -> UploadReady(id ?: return null, o["offset"].size())
                "upload-done" -> UploadDone(id ?: return null, o["path"].str(MAX_PATH, 1) ?: return null)
                "file-error" -> Error(id ?: return null, o["code"].oneOf() ?: return null)
                "file-cancel" -> Cancel(id ?: return null)
                else -> null
            }
        }
    }
}

/** Four bytes of big-endian transfer id, then up to 32 KiB of data. */
object FileChunk {
    class Part(val id: Long, val bytes: ByteArray, val offset: Int, val length: Int) {
        val data: ByteArray get() = bytes.copyOfRange(offset, offset + length)
    }

    fun encode(id: Long, data: ByteArray, length: Int = data.size): ByteArray {
        val out = ByteArray(4 + length)
        putU32(out, id)
        data.copyInto(out, 4, 0, length)
        return out
    }

    fun decode(buf: ByteArray): Part? =
        if (buf.size < 4 || buf.size > 4 + Limits.FILE_CHUNK_BYTES) null else Part(readU32(buf), buf, 4, buf.size - 4)
}

internal fun putU32(out: ByteArray, value: Long, at: Int = 0) {
    for (i in 0 until 4) out[at + i] = (value shr (24 - 8 * i)).toByte()
}

internal fun readU32(buf: ByteArray, at: Int = 0): Long {
    var v = 0L
    for (i in 0 until 4) v = v shl 8 or (buf[at + i].toLong() and 0xFF)
    return v
}
