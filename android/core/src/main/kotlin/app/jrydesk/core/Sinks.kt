package app.jrydesk.core

import java.io.File
import java.io.IOException
import java.io.InputStream
import java.io.OutputStream
import kotlin.math.max

/** What came of a download. */
data class Saved(
    /** Private to the app, until the transfer is dismissed. */
    val file: File? = null,
    /** Where the user finds it, as text for the screen. */
    val place: String? = null,
    /** Address of what was saved, for opening and sharing. */
    val link: String? = null,
)

/** Something to upload. */
class Source(
    /** Path inside the folder that is uploaded, starting with its name; the file name for a single file. */
    val rel: String,
    val size: Long, val dir: Boolean = false,
    /** Blocking. */
    val open: () -> InputStream = { throw IOException("a folder has no data") },
) {
    companion object {
        fun of(file: File, rel: String = file.name) = Source(rel, file.length()) { file.inputStream() }
        fun folder(rel: String) = Source(rel, 0, dir = true)
    }
}

/** Where a download goes: a file, or a folder whose files come one after the other. All calls may block. */
interface Sink {
    class Part(val offset: Long, val stamp: String)

    /** What is there of a file from an attempt before. */
    fun part(rel: String): Part?
    fun begin(rel: String, size: Long, offset: Long, stamp: String)
    fun write(chunk: FileChunk.Part)
    /** Throws when data is missing. */
    fun end()
    fun mkdir(rel: String)
    fun finish(): Saved
    /** Removes the unfinished file. */
    fun discard()
}

/** Collects one file at a time in a private folder and hands it on when it is complete. */
abstract class PartSink(private val dir: File) : Sink {
    private class Open(val rel: String, val stamp: String, val size: Long, val file: File) {
        var written = 0L
        var out: OutputStream? = null
    }

    private var open: Open? = null

    protected abstract fun complete(rel: String, file: File)

    override fun part(rel: String): Sink.Part? = open?.takeIf { it.rel == rel && it.stamp.isNotEmpty() }?.let { Sink.Part(it.written, it.stamp) }

    override fun begin(rel: String, size: Long, offset: Long, stamp: String) {
        val old = open
        if (offset > 0) {
            if (old?.rel != rel || old.written != offset || old.size != size) throw IOException("wrong offset")
            return
        }
        discard()
        dir.mkdirs()
        val file = File.createTempFile("part", null, dir)
        open = Open(rel, stamp, size, file).also { it.out = file.outputStream() }
    }

    override fun write(chunk: FileChunk.Part) {
        val o = open ?: throw IOException("no file")
        o.out!!.write(chunk.bytes, chunk.offset, chunk.length)
        o.written += chunk.length
    }

    override fun end() {
        val o = open ?: throw IOException("no file")
        o.out!!.close()
        if (o.written != o.size) throw IOException("incomplete")
        complete(o.rel, o.file)
        open = null
    }

    override fun discard() {
        val o = open ?: return
        open = null
        o.out?.close()
        o.file.delete()
    }
}

/** One file in a folder of its own, so that it can keep its name. */
open class FileSink(private val dir: File) : PartSink(dir) {
    private var file: File? = null

    /** What the file is called here. */
    protected open fun name(rel: String, file: File) = safeName(rel)

    override fun complete(rel: String, file: File) {
        val named = File(dir, name(rel, file))
        if (!file.renameTo(named)) throw IOException("cannot rename")
        this.file = named
    }

    override fun mkdir(rel: String) = Unit
    override fun finish() = Saved(file = file ?: throw IOException("no file"))
    override fun discard() {
        super.discard()
        dir.deleteRecursively()
    }
}

/** A copied picture opens as what it is, not as what the PC calls it: under the name of a program it would start the installer. */
class PictureSink(dir: File) : FileSink(dir) {
    override fun name(rel: String, file: File): String {
        val head = ByteArray(12)
        val size = file.inputStream().use { it.read(head) }
        return t("圖片") + "." + (pictureType(head.copyOf(max(0, size))) ?: throw IOException("no picture"))
    }
}

/** The extension that belongs to the first bytes of a picture. */
internal fun pictureType(head: ByteArray): String? {
    val text = String(head, Charsets.ISO_8859_1)
    return when {
        text.startsWith("\u0089PNG\r\n\u001a\n") -> "png"
        text.startsWith("\u00ff\u00d8\u00ff") -> "jpg"
        text.startsWith("GIF8") -> "gif"
        text.startsWith("RIFF") && text.endsWith("WEBP") -> "webp"
        text.startsWith("BM") -> "bmp"
        else -> null
    }
}

/** A name that Android and other programs accept and that cannot lead out of a folder, whatever the PC sends. */
fun safeName(name: String): String {
    val clean = StringBuilder()
    for (c in name) when {
        c in "/\\:*?\"<>|" -> clean.append('_')
        c.isISOControl() || Character.getType(c) == Character.FORMAT.toInt() -> Unit
        else -> clean.append(c)
    }
    val text = clean.trim { it == ' ' || it == '.' }.toString().takeIf { it.isNotEmpty() } ?: return "file"
    val dot = text.lastIndexOf('.')
    val extension = if (dot > 0 && text.length - dot <= 12) text.substring(dot) else ""
    val stem = text.substring(0, text.length - extension.length)
    return stem.cutBytes(MAX_NAME_BYTES - extension.toByteArray().size) + extension
}

/** `rel` with every part made safe. */
fun safePath(rel: String): String = rel.split('/').joinToString("/", transform = ::safeName)

private const val MAX_NAME_BYTES = 200

private fun String.cutBytes(max: Int): String {
    var n = length
    while (n > 0 && substring(0, n).toByteArray().size > max) n = cut(n - 1).length
    return substring(0, n)
}
