package app.jrydesk.android.system

import android.content.ActivityNotFoundException
import android.content.ClipData
import android.content.ContentValues
import android.content.Context
import android.content.Intent
import android.net.Uri
import android.os.Build
import android.os.ParcelFileDescriptor
import android.provider.DocumentsContract
import android.provider.DocumentsContract.Document
import android.provider.MediaStore
import android.provider.OpenableColumns
import android.webkit.MimeTypeMap
import androidx.annotation.RequiresApi
import androidx.core.content.FileProvider
import app.jrydesk.core.PartSink
import app.jrydesk.core.DeskCrypto
import app.jrydesk.core.Saved
import app.jrydesk.core.Source
import app.jrydesk.core.safeName
import app.jrydesk.core.safePath
import app.jrydesk.core.t
import java.io.File
import java.io.IOException
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import kotlinx.coroutines.withContext

private const val FOLDER = "JRYDesk"
private const val AUTHORITY = "app.jrydesk.android.files"

fun typeOf(name: String): String =
    MimeTypeMap.getSingleton().getMimeTypeFromExtension(name.substringAfterLast('.', "").lowercase()) ?: "application/octet-stream"

/** Files of this phone: downloads, folders that the user picked, and what is sent to the computer. */
class Files(private val context: Context) {
    private val resolver get() = context.contentResolver
    val transfers = File(context.cacheDir, "transfers")

    /** Android before 10 has no public folder that an app may write to without asking; there the user picks a place. */
    val hasDownloads = Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q

    // -------------------------------------------------------------- downloads

    fun downloads(): PartSink = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) DownloadsSink() else throw IOException("no public folder")

    /** Into 下載/JRYDesk, folders included. */
    @RequiresApi(Build.VERSION_CODES.Q)
    private inner class DownloadsSink : PartSink(File(transfers, DeskCrypto.randomToken(8))) {
        private var only: Uri? = null
        private var count = 0

        override fun complete(rel: String, file: File) {
            val path = safePath(rel)
            only = publish(file, path.substringBeforeLast('/', ""), path.substringAfterLast('/'))
            count++
            file.delete()
        }

        override fun mkdir(rel: String) = Unit
        override fun finish() = Saved(place = "${t("下載")}/$FOLDER", link = only?.toString().takeIf { count == 1 })
    }

    /** A copy of a private file in 下載/JRYDesk. */
    fun keep(name: String, file: File): Saved {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.Q) throw IOException("no public folder")
        return Saved(place = "${t("下載")}/$FOLDER", link = publish(file, "", safeName(name)).toString())
    }

    @RequiresApi(Build.VERSION_CODES.Q)
    private fun publish(file: File, dir: String, name: String): Uri {
        val uri = create(MediaStore.Downloads.EXTERNAL_CONTENT_URI, "Download/$FOLDER" + if (dir.isEmpty()) "" else "/$dir", name)
        try {
            copy(file, uri)
            show(uri, name)
        } catch (e: IOException) {
            resolver.delete(uri, null, null)
            throw e
        }
        return uri
    }

    @RequiresApi(Build.VERSION_CODES.Q)
    private fun create(collection: Uri, dir: String, name: String): Uri =
        safely { resolver.insert(collection, entry(dir, name)) ?: throw IOException("cannot create $name") }

    @RequiresApi(Build.VERSION_CODES.Q)
    private fun entry(dir: String, name: String) = ContentValues().apply {
        put(MediaStore.MediaColumns.DISPLAY_NAME, name)
        put(MediaStore.MediaColumns.MIME_TYPE, typeOf(name))
        put(MediaStore.MediaColumns.RELATIVE_PATH, dir)
        put(MediaStore.MediaColumns.IS_PENDING, 1)
    }

    /**
     * Until now nobody else could see it, and it had a name of its own. One that exists gets a number from the system,
     * but only 31 times; after that the time makes it unique.
     */
    @RequiresApi(Build.VERSION_CODES.Q)
    private fun show(uri: Uri, name: String) {
        fun show(name: String) = safely {
            resolver.update(uri, ContentValues().apply { put(MediaStore.MediaColumns.DISPLAY_NAME, name); put(MediaStore.MediaColumns.IS_PENDING, 0) }, null, null)
        }
        try {
            show(name)
        } catch (_: IOException) {
            val dot = name.lastIndexOf('.').takeIf { it > 0 } ?: name.length
            show("${name.take(dot)} ${System.currentTimeMillis()}${name.drop(dot)}")
        }
    }

    /** Makes the folder `name` in one that the user picked. Names that exist get a number from the system. */
    fun treeSink(tree: Uri, name: String): PartSink = object : PartSink(File(transfers, DeskCrypto.randomToken(8))) {
        private val root by lazy { create(DocumentsContract.buildDocumentUriUsingTree(tree, DocumentsContract.getTreeDocumentId(tree)), Document.MIME_TYPE_DIR, safeName(name)) }
        private val dirs = HashMap<String, Uri>()

        private fun dir(rel: String): Uri = if (rel.isEmpty()) root else dirs.getOrPut(rel) {
            create(dir(rel.substringBeforeLast('/', "")), Document.MIME_TYPE_DIR, rel.substringAfterLast('/'))
        }

        private fun create(parent: Uri, type: String, name: String): Uri = safely {
            DocumentsContract.createDocument(resolver, parent, type, name) ?: throw IOException("cannot create $name")
        }

        override fun complete(rel: String, file: File) {
            val path = safePath(rel)
            val name = path.substringAfterLast('/')
            val uri = create(dir(path.substringBeforeLast('/', "")), typeOf(name), name)
            copy(file, uri)
            file.delete()
        }

        override fun mkdir(rel: String) {
            dir(safePath(rel))
        }

        // The root is made here if nothing was in the folder.
        override fun finish() = root.let { Saved(place = "${treeName(tree)}/$name") }
    }

    fun treeName(tree: Uri): String = DocumentsContract.getTreeDocumentId(tree).substringAfterLast(':').substringAfterLast('/').ifEmpty { t("內部儲存空間") }

    /** A copy of a private file, where the user wants it. */
    fun copy(file: File, to: Uri) = safely { resolver.openOutputStream(to, "wt")!!.use { out -> file.inputStream().use { it.copyTo(out) } } }

    /** Providers are other apps, and what they throw is their affair. */
    private fun <T> safely(job: () -> T): T = try {
        job()
    } catch (e: SecurityException) {
        throw IOException(e)
    } catch (e: IllegalArgumentException) {
        throw IOException(e)
    } catch (e: IllegalStateException) {
        throw IOException(e)
    } catch (e: UnsupportedOperationException) {
        throw IOException(e)
    } catch (e: NullPointerException) {
        throw IOException(e)
    }

    // -------------------------------------------------------------- clipboard

    private val pasted = File(context.cacheDir, "clipboard")
    private val pasting = Mutex()

    /**
     * Hands `put` the address of a copy of `picture`. The clipboard only holds the address, and the picture itself goes
     * as soon as the PC copies something else; the copy stays until the next one.
     */
    suspend fun lend(picture: File, put: (Uri) -> Unit) = pasting.withLock {
        withContext(Dispatchers.IO) {
            val dir = File(pasted, DeskCrypto.randomToken(8)).apply { mkdirs() }
            try {
                put(share(picture.copyTo(File(dir, picture.name))))
            } catch (e: IOException) {
                dir.deleteRecursively()
                throw e
            }
            pasted.listFiles().orEmpty().filter { it != dir }.forEach { it.deleteRecursively() }
        }
    }

    /** One that is still on the clipboard after a restart can be pasted, but none is kept for long. */
    fun clearOld() {
        for (dir in pasted.listFiles().orEmpty()) if (System.currentTimeMillis() - dir.lastModified() > DAY_MS) dir.deleteRecursively()
    }

    // ------------------------------------------------------------- recordings

    /** Where a recording is written. It appears in 影片/JRYDesk once it is complete. */
    inner class Video(val name: String) {
        private val file = if (hasDownloads) null else File(context.getExternalFilesDir(null) ?: context.filesDir, name)
        val uri: Uri
        private val opened: ParcelFileDescriptor

        init {
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
                uri = create(MediaStore.Video.Media.EXTERNAL_CONTENT_URI, "Movies/$FOLDER", name)
                opened = resolver.openFileDescriptor(uri, "rw") ?: throw IOException("cannot open $name")
            } else {
                uri = share(file!!)
                opened = ParcelFileDescriptor.open(file, ParcelFileDescriptor.MODE_READ_WRITE or ParcelFileDescriptor.MODE_CREATE)
            }
        }

        val descriptor get() = opened.fileDescriptor

        fun close(keep: Boolean) {
            opened.close()
            when {
                !keep -> if (file != null) file.delete() else resolver.delete(uri, null, null)
                Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q -> show(uri, name)
            }
        }
    }

    // ---------------------------------------------------------------- uploads

    /** Blocking: some documents only tell their size when they have been read. */
    fun source(uri: Uri): Source {
        var name = t("檔案")
        var size = -1L
        safely {
            resolver.query(uri, arrayOf(OpenableColumns.DISPLAY_NAME, OpenableColumns.SIZE), null, null, null)?.use { c ->
                if (c.moveToFirst()) {
                    c.getString(0)?.let { name = it }
                    if (!c.isNull(1)) size = c.getLong(1)
                }
            }
        }
        return source(uri, safeName(name), size)
    }

    private fun source(uri: Uri, rel: String, size: Long): Source {
        if (size >= 0) return Source(rel, size) { safely { resolver.openInputStream(uri) ?: throw IOException("cannot open $rel") } }
        val copy = File(File(transfers, "out").apply { mkdirs() }, DeskCrypto.randomToken(8))
        safely { resolver.openInputStream(uri)!!.use { input -> copy.outputStream().use { input.copyTo(it) } } }
        return Source.of(copy, rel)
    }

    /** Blocking. Everything in a picked folder, which comes first itself. */
    fun folder(tree: Uri): Pair<String, List<Source>> {
        val root = DocumentsContract.getTreeDocumentId(tree)
        val top = safeName(treeName(tree))
        val found = ArrayList<Source>()
        fun walk(id: String, rel: String) {
            found += Source.folder(rel)
            if (found.size > MAX_ITEMS) throw IOException("too many files")
            val inside = ArrayList<Pair<String, String>>()
            safely {
                resolver.query(
                    DocumentsContract.buildChildDocumentsUriUsingTree(tree, id),
                    arrayOf(Document.COLUMN_DOCUMENT_ID, Document.COLUMN_DISPLAY_NAME, Document.COLUMN_MIME_TYPE, Document.COLUMN_SIZE), null, null, null,
                )?.use { c ->
                    while (c.moveToNext()) {
                        val child = "$rel/${safeName(c.getString(1) ?: t("檔案"))}"
                        if (c.getString(2) == Document.MIME_TYPE_DIR) inside += c.getString(0) to child
                        else found += source(DocumentsContract.buildDocumentUriUsingTree(tree, c.getString(0)), child, if (c.isNull(3)) -1 else c.getLong(3))
                    }
                }
            }
            for ((next, child) in inside) walk(next, child)
        }
        walk(root, top)
        return top to found
    }

    // ---------------------------------------------------------- to other apps

    /** An address of a private file that other apps may read when they are given it. */
    fun share(file: File): Uri = FileProvider.getUriForFile(context, AUTHORITY, file)

    fun uri(saved: Saved): Uri? = saved.link?.let(Uri::parse) ?: saved.file?.let(::share)

    /** False when no app can. */
    fun open(from: Context, uri: Uri): Boolean = start(from, Intent(Intent.ACTION_VIEW).setDataAndType(uri, resolver.getType(uri)))

    fun send(from: Context, uri: Uri): Boolean = start(
        from,
        Intent.createChooser(
            Intent(Intent.ACTION_SEND).setType(resolver.getType(uri)).putExtra(Intent.EXTRA_STREAM, uri).apply {
                clipData = ClipData.newRawUri(null, uri)
                addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION)
            },
            null,
        ),
    )

    private fun start(from: Context, intent: Intent): Boolean = try {
        from.startActivity(intent.addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK))
        true
    } catch (_: ActivityNotFoundException) {
        false
    }

    private companion object {
        const val MAX_ITEMS = 20_000
        const val DAY_MS = 86_400_000L
    }
}
