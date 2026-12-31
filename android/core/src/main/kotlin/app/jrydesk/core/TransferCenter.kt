package app.jrydesk.core

import java.io.File
import java.io.IOException
import java.io.InputStream
import java.util.concurrent.atomic.AtomicLong
import kotlin.math.max
import kotlin.math.min
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.CoroutineDispatcher
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Deferred
import kotlinx.coroutines.Job
import kotlinx.coroutines.NonCancellable
import kotlinx.coroutines.cancelChildren
import kotlinx.coroutines.channels.Channel
import kotlinx.coroutines.coroutineScope
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.launch
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import kotlinx.coroutines.withContext
import kotlinx.coroutines.withTimeoutOrNull

data class Transfer(
    val id: Long, val kind: Kind, val purpose: Purpose, val name: String, val size: Long, val done: Long = 0, val state: State = State.QUEUED,
    val folder: Folder? = null, val error: TransferError? = null,
    /** What failed can be tried again. */
    val canRetry: Boolean = false,
    val saved: Saved? = null,
) {
    enum class Kind { DOWNLOAD, UPLOAD }
    /** Clipboard and print jobs are shown where they belong, not in the list of files. */
    enum class Purpose { FILES, CLIP, PRINT }
    /** WAITING: the link is lost; goes on by itself. */
    enum class State { QUEUED, ACTIVE, WAITING, FINISHED, FAILED }
    /** `total` is 0 until the contents are known. */
    data class Folder(val done: Int, val total: Int, val skipped: Long)

    val running get() = state != State.FINISHED && state != State.FAILED
}

data class Listing(
    val path: String, val parent: String?, val entries: List<FileEntry>,
    /** The folder holds more than the host was willing to list. */
    val truncated: Boolean,
)

data class FilesState(
    val listing: Listing? = null, val loading: Boolean = false, val listError: TransferError? = null, val transfers: List<Transfer> = emptyList(),
)

class Ticket internal constructor(
    val id: Long,
    /** Null when it failed for good or was cancelled. */
    val result: Deferred<Saved?>,
)

/** File browsing and transfers over the `file` channel. One transfer at a time in each direction, and the clipboard beside them. */
class TransferCenter(
    private val scope: CoroutineScope,
    /** Reads and writes files. */
    private val io: CoroutineDispatcher,
    /** For what is unfinished, and for downloads until the user has done something with them. Emptied at the start. */
    private val directory: File,
    nanos: () -> Long = System::nanoTime,
    private val freeSpace: () -> Long = { directory.apply { mkdirs() }.usableSpace },
) {
    private class Failure(val code: TransferError) : Exception(code.name)

    private class Part(
        val rel: String, var size: Long, val dir: Boolean, val path: String = "", val offer: OfferPart? = null, val source: Source? = null,
        /** Lets the host find what it has of this file. */
        val key: String? = null,
    ) {
        /** Copied, or given up. Set together with the end of the file on this phone, so that a cut never brings it twice. */
        @Volatile var through = false
        /** Bytes that count as progress. */
        @Volatile var got = 0L
    }

    private class Upload(val dir: String? = null, val batch: String? = null, val clip: String? = null)

    private class Work(
        var shown: Transfer, var parts: List<Part>?, val tree: String? = null, val upload: Upload? = null, val openSink: (() -> Sink)? = null,
        /** More than this ends it: nobody was asked. */
        val limit: Long? = null,
    ) {
        val result = CompletableDeferred<Saved?>()
        /** Files that could not be copied. */
        var missed = 0
        var sink: Sink? = null
        var job: Job? = null
        /** Ids of the files on the wire. */
        val wires = HashSet<Long>()
        /** The sink holds one file at a time. */
        val disk = Mutex()
        private val bytes = AtomicLong()
        val done get() = bytes.get()

        /** So much of this part is through. Called by whoever reads or writes the file. */
        fun advance(part: Part, got: Long) {
            bytes.addAndGet(got - part.got)
            part.got = got
        }

        val allowed get() = limit == null || shown.size <= limit

        fun small(part: Part) = shown.folder != null && part.size <= SMALL_BYTES

        val lane get() = shown.kind to (shown.purpose == Transfer.Purpose.FILES)
    }

    private val now = MutableStateFlow(FilesState())
    val state: StateFlow<FilesState> = now.asStateFlow()

    /** Whether the PC still lets this device have files; otherwise a folder ends at the first refusal. */
    internal var permitted = true
    private var channel: DataChannel? = null
    private var resumes = false
    private var ready = false
    /** Everything that is not finished, including what can be tried again. */
    private val works = LinkedHashMap<Long, Work>()
    private val wires = HashMap<Long, Channel<Any>>()
    private val requests = HashMap<Long, Channel<FileFromHost>>()
    private var nextId = readU32(DeskCrypto.randomBytes(4)) shr 1
    private var listReq = -1L
    /** Asked for before the channel had opened. */
    private var listLater: String? = null
    private val drained = Channel<Unit>(Channel.CONFLATED)
    private val pace = Pace(nanos)
    private var ticker: Job? = null

    init {
        scope.launch(io) { directory.deleteRecursively() }
    }

    // ------------------------------------------------------------ connection

    /** The PC may have said what it can do before this channel opens, or afterwards. */
    internal fun attach(ch: DataChannel) {
        val known = ready
        val folder = listLater
        detach()
        ready = known
        channel = ch
        ch.onText = ::onMessage
        ch.onData = ::onChunk
        ch.onDrain = { drained.trySend(Unit) }
        ch.onClose = { if (channel === ch) detach() }
        folder?.let(::list)
        pump()
    }

    /** The PC has said what it can do: transfers that waited go on. */
    internal fun resume(resumes: Boolean) {
        this.resumes = resumes
        ready = true
        for (w in works.values) if (w.shown.state == Transfer.State.WAITING) show(w) { copy(state = Transfer.State.QUEUED) }
        pump()
    }

    /** The connection is gone. What can be continued waits for the next one. */
    internal fun detach() {
        val ch = channel
        channel = null
        ready = false
        listLater = null
        ch?.onText = null
        ch?.onData = null
        ch?.onDrain = null
        ch?.onClose = null
        // What has arrived already is still read from them first, and is worth keeping.
        for (c in wires.values + requests.values) c.close(Failure(TransferError.DISCONNECTED))
        wires.clear()
        requests.clear()
        if (now.value.loading) now.value = now.value.copy(loading = false, listError = TransferError.DISCONNECTED)
    }

    /** Another computer: nothing of this one can go on. */
    internal fun reset() {
        detach()
        for (w in works.values.toList()) end(w, TransferError.CANCELLED)
        // A printed document waits for the user, also after the connection.
        val files = now.value.transfers.filter { it.purpose != Transfer.Purpose.PRINT }.mapNotNull { it.saved?.file }
        if (files.isNotEmpty()) scope.launch(io) { files.forEach(::remove) }
        now.value = FilesState()
    }

    val busy get() = now.value.transfers.any { it.purpose == Transfer.Purpose.FILES && it.running }

    // --------------------------------------------------------------- actions

    /** path "" lists drives and common folders. */
    fun list(path: String) {
        listReq = newId()
        listLater = path.takeIf { ready && channel == null }
        val sent = listLater != null || send(FileFromClient.List(listReq, path))
        now.value = now.value.copy(loading = sent, listError = if (sent) null else TransferError.DISCONNECTED)
    }

    /** Folders need `into`. */
    fun download(entry: FileEntry, into: (() -> Sink)? = null): Ticket {
        val folder = entry.kind != FileKind.FILE
        val parts = if (folder) null else listOf(Part(entry.name, entry.size, false, entry.path))
        return start(
            Transfer(newId(), Transfer.Kind.DOWNLOAD, Transfer.Purpose.FILES, entry.name, entry.size, folder = if (folder) Transfer.Folder(0, 0, 0) else null),
            parts, tree = entry.path.takeIf { folder }, openSink = into ?: ::privateSink,
        )
    }

    /** `limit`: for what comes without asking. The PC may send more than it has announced. */
    fun fetch(offer: Offer, purpose: Transfer.Purpose, into: (() -> Sink)? = null, limit: Long? = null): Ticket {
        val parts = offer.items.mapIndexed { i, item -> Part(item.rel, item.size, item.dir, offer = OfferPart(offer.id, i)) }
        return start(
            Transfer(newId(), Transfer.Kind.DOWNLOAD, purpose, offer.name, sum(offer.items.map { it.size }), folder = folder(parts)), parts,
            openSink = into ?: if (offer.kind == OfferKind.IMAGE) ::pictureSink else ::privateSink, limit = limit,
        )
    }

    fun upload(source: Source, dir: String): Ticket = upload(source.rel, listOf(source), Transfer.Purpose.FILES, Upload(dir.ifEmpty { null }))

    /** `sources` start with the folder itself; every `rel` begins with its name. */
    fun uploadFolder(name: String, sources: List<Source>, dir: String): Ticket =
        upload(name, sources, Transfer.Purpose.FILES, Upload(dir.ifEmpty { null }, batch = DeskCrypto.randomToken(12)))

    /** Into the hidden folder that ClipSet puts on the clipboard of the PC. */
    internal fun uploadClip(clip: String, name: String, sources: List<Source>): Ticket =
        upload(name, sources, Transfer.Purpose.CLIP, Upload(batch = clip.takeIf { sources.size > 1 || sources[0].dir }, clip = clip))

    private fun upload(name: String, sources: List<Source>, purpose: Transfer.Purpose, upload: Upload): Ticket {
        val parts = sources.map { Part(it.rel, it.size, it.dir, source = it, key = DeskCrypto.randomToken(12)) }
        val folder = if (upload.batch != null) folder(parts, always = true) else null
        return start(Transfer(newId(), Transfer.Kind.UPLOAD, purpose, name, sources.sumOf { it.size }, folder = folder), parts, upload = upload)
    }

    private fun folder(parts: List<Part>, always: Boolean = false) =
        if (always || parts.size > 1 || parts[0].dir) Transfer.Folder(0, parts.count { !it.dir }, 0) else null

    /** Sizes are only what the PC says, and their sum may be beyond all bounds. */
    private fun sum(sizes: List<Long>) = sizes.fold(0L) { sum, n -> if (n > Long.MAX_VALUE - sum) Long.MAX_VALUE else sum + n }

    private fun ownFolder() = File(directory, DeskCrypto.randomToken(8))
    private fun privateSink(): Sink = FileSink(ownFolder())
    private fun pictureSink(): Sink = PictureSink(ownFolder())

    private fun start(t: Transfer, parts: List<Part>?, tree: String? = null, upload: Upload? = null, openSink: (() -> Sink)? = null, limit: Long? = null): Ticket {
        val w = Work(t, parts, tree, upload, openSink, limit)
        works[t.id] = w
        now.value = now.value.copy(transfers = listOf(t) + now.value.transfers)
        pump()
        return Ticket(t.id, w.result)
    }

    fun cancel(id: Long) {
        val w = works[id] ?: return
        for (wire in w.wires) if (wires.remove(wire) != null) send(FileFromClient.Cancel(wire))
        end(w, TransferError.CANCELLED)
        pump()
    }

    /** Goes on where it stopped. */
    fun retry(id: Long) {
        val w = works[id]?.takeIf { it.shown.state == Transfer.State.FAILED } ?: return
        show(w) { copy(state = Transfer.State.QUEUED, error = null, canRetry = false) }
        pump()
    }

    /** Removes a finished or failed transfer from the list, freeing its data. */
    fun dismiss(id: Long) {
        val t = now.value.transfers.firstOrNull { it.id == id && !it.running } ?: return
        works[id]?.let(::forget)
        t.saved?.file?.let { file -> scope.launch(io) { remove(file) } }
        now.value = now.value.copy(transfers = now.value.transfers - t)
    }

    /** Every private file has a folder of its own. */
    private fun remove(file: File) {
        file.parentFile?.deleteRecursively()
    }

    // ------------------------------------------------------------- transfers

    private fun pump() {
        if (!ready || channel?.isOpen != true) return
        val busy = works.values.filter { it.shown.state == Transfer.State.ACTIVE }.mapTo(HashSet()) { it.lane }
        for (w in works.values.toList()) {
            if (w.shown.state != Transfer.State.QUEUED || !busy.add(w.lane)) continue
            show(w) { copy(state = Transfer.State.ACTIVE) }
            val previous = w.job
            w.job = scope.launch {
                // The attempt before may still be writing down what it had received.
                previous?.join()
                run(w)
                pump()
            }
        }
        watch()
    }

    private suspend fun run(w: Work) {
        try {
            val parts = w.parts ?: readTree(w).also { w.parts = it }
            if (w.shown.kind == Transfer.Kind.DOWNLOAD) {
                if (!w.allowed || w.shown.size - w.done > freeSpace() - RESERVE_BYTES) throw Failure(TransferError.TOO_LARGE)
                if (w.sink == null) w.sink = local(TransferError.UNWRITABLE) { w.openSink!!() }
            }
            // Some may have been through when another one ended the attempt before.
            w.shown.folder?.let { f -> show(w) { copy(folder = f.copy(done = parts.count { !it.dir && it.through } - w.missed)) } }
            val left = parts.filter { !it.through }
            // The first of a folder gives it its name on the PC. Large files come last, one by one, and hold up nothing.
            left.firstOrNull()?.takeIf { it.dir }?.let { move(w, it) }
            moveAll(w, left.filter { it.dir || w.small(it) }, AT_ONCE)
            moveAll(w, left, 1)
            val folder = w.shown.folder
            if (folder != null && folder.total > 0 && w.missed == folder.total) throw Failure(TransferError.DENIED)
            val saved = w.sink?.let { local(TransferError.UNWRITABLE, it::finish) }
            works.remove(w.shown.id)
            show(w) { copy(state = Transfer.State.FINISHED, done = size, saved = saved) }
            w.result.complete(saved ?: Saved())
        } catch (e: Failure) {
            end(w, e.code)
        }
    }

    private suspend fun moveAll(w: Work, parts: List<Part>, atOnce: Int) {
        val next = parts.iterator()
        var failed: Failure? = null
        // Only when all have ended may the transfer start again.
        coroutineScope {
            val all = this
            repeat(min(atOnce, parts.size)) {
                launch {
                    while (failed == null && next.hasNext()) {
                        try {
                            move(w, next.next())
                        } catch (e: Failure) {
                            if (failed != null) break
                            failed = e
                            // A lost link ends the others anyway, after what has arrived already.
                            if (e.code != TransferError.DISCONNECTED) all.coroutineContext.cancelChildren()
                        }
                    }
                }
            }
        }
        failed?.let { throw it }
    }

    private suspend fun move(w: Work, part: Part) {
        if (part.through) return
        try {
            when {
                part.dir -> makeFolder(w, part)
                w.upload != null -> sendPart(w, part)
                // It has grown so much that it waits for its turn among the large ones.
                !fetchPart(w, part) -> return
            }
            part.through = true
            w.shown.folder?.let { f -> if (!part.dir) show(w) { copy(folder = f.copy(done = f.done + 1)) } }
        } catch (e: Failure) {
            val folder = w.shown.folder
            if (folder == null || e.code !in ONE_FILE || !permitted) throw e
            part.through = true
            w.missed++
            show(w) { copy(folder = folder.copy(skipped = folder.skipped + 1)) }
        }
        w.advance(part, part.size)
    }

    /** Stops the transfer; it may wait, or be tried again. */
    private fun end(w: Work, code: TransferError) {
        if (w.shown.state == Transfer.State.FAILED && code != TransferError.CANCELLED) return
        if (code == TransferError.DISCONNECTED && (resumes || w.sink == null && w.upload == null)) {
            show(w) { copy(state = Transfer.State.WAITING) }
            // The next connection may have come while the last bytes were being written.
            if (ready) resume(resumes)
            return
        }
        // Whoever waits for a clipboard or a print job has lost interest by the time it could be tried again.
        val retry = w.shown.purpose == Transfer.Purpose.FILES && code != TransferError.CANCELLED
        show(w) { copy(state = Transfer.State.FAILED, error = code, canRetry = retry) }
        if (!retry) forget(w)
    }

    private fun forget(w: Work) {
        works.remove(w.shown.id)
        val job = w.job
        job?.cancel()
        scope.launch {
            job?.join()
            withContext(io) { w.sink?.discard() }
        }
        w.result.complete(null)
    }

    private suspend fun readTree(w: Work): List<Part> {
        val entries = ArrayList<TreeEntry>()
        var skipped = 0L
        request({ FileFromClient.Tree(it, w.tree!!) }) { msg ->
            if (msg !is FileFromHost.Tree) return@request false
            entries += msg.entries
            skipped = msg.skipped
            if (entries.size > Limits.MAX_TREE_ENTRIES) throw Failure(TransferError.TOO_LARGE)
            msg.last
        }
        show(w) { copy(size = sum(entries.map { it.size }), folder = Transfer.Folder(0, entries.count { !it.dir }, skipped)) }
        return entries.map { Part(it.rel, it.size, it.dir, it.path) }
    }

    private suspend fun makeFolder(w: Work, part: Part) {
        val upload = w.upload ?: return w.disk.withLock { local(TransferError.UNWRITABLE) { w.sink!!.mkdir(part.rel) } }
        request({ FileFromClient.Mkdir(it, part.rel, upload.batch!!, upload.dir, upload.clip) }) { it is FileFromHost.Made }
    }

    /** False when a small file turns out to be a large one. */
    private suspend fun fetchPart(w: Work, part: Part): Boolean {
        val sink = w.sink!!
        val whole = w.small(part)
        val have = if (resumes && !whole) local(TransferError.UNWRITABLE) { sink.part(part.rel) } else null
        var fits = true
        exchange(w, { FileFromClient.Download(it, part.path, have?.offset, have?.stamp, part.offer) }) { id, inbox ->
            val start = inbox.receive() as? FileFromHost.Start ?: throw Failure(TransferError.SIZE_MISMATCH)
            val offset = if (have == null) 0 else start.offset ?: 0
            if (offset != 0L && offset != have!!.offset) throw Failure(TransferError.IO)
            // The size in the listing may be out of date.
            show(w) { copy(size = size + start.size - part.size) }
            part.size = start.size
            if (!w.allowed || start.size - offset > freeSpace() - RESERVE_BYTES) throw Failure(TransferError.TOO_LARGE)
            if (whole && !w.small(part)) {
                fits = false
                wires.remove(id)
                send(FileFromClient.Cancel(id))
                return@exchange
            }
            if (whole) {
                val chunks = ArrayList<FileChunk.Part>()
                receive(w, part, inbox, 0, chunks::add)
                w.disk.withLock {
                    // Either all of it or nothing.
                    withContext(NonCancellable) {
                        store(sink, part, start, 0) { chunks.forEach(sink::write) }
                    }
                }
            } else {
                store(sink, part, start, offset) { receive(w, part, inbox, offset, sink::write) }
            }
        }
        return fits
    }

    private suspend fun receive(w: Work, part: Part, inbox: Channel<Any>, offset: Long, take: (FileChunk.Part) -> Unit) {
        w.advance(part, offset)
        while (true) {
            val m = inbox.receive()
            if (m is FileChunk.Part) {
                val got = part.got + m.length
                if (got > part.size) throw Failure(TransferError.SIZE_MISMATCH)
                take(m)
                w.advance(part, got)
            } else if (m is FileFromHost.End) break
        }
        if (part.got != part.size) throw Failure(TransferError.SIZE_MISMATCH)
    }

    private suspend fun store(sink: Sink, part: Part, start: FileFromHost.Start, offset: Long, write: suspend () -> Unit) = local(TransferError.UNWRITABLE) {
        try {
            sink.begin(part.rel, start.size, offset, start.stamp ?: "")
            write()
            // Moving a finished file to its place must not stop halfway.
            withContext(NonCancellable) {
                sink.end()
                part.through = true
            }
        } catch (e: Exception) {
            // Only what a lost link left behind is known to be good. After a cancel, `forget` clears up.
            if (e !is CancellationException && (e as? Failure)?.code != TransferError.DISCONNECTED) sink.discard()
            throw e
        }
    }

    private suspend fun sendPart(w: Work, part: Part) {
        val u = w.upload!!
        val first = { id: Long ->
            FileFromClient.Upload(
                id, part.rel.substringAfterLast('/'), part.size, u.dir, part.rel.takeIf { u.batch != null }, u.batch, part.key.takeIf { resumes }, u.clip,
            )
        }
        exchange(w, first) { id, inbox ->
            val ready = inbox.receive() as? FileFromHost.UploadReady ?: throw Failure(TransferError.IO)
            val offset = ready.offset?.takeIf { resumes && it <= part.size } ?: 0
            coroutineScope {
                // An error of the host closes the inbox, which ends both.
                val sender = launch { sendData(w, part, id, offset) }
                while (inbox.receive() !is FileFromHost.UploadDone) continue
                sender.cancel()
            }
        }
    }

    private suspend fun sendData(w: Work, part: Part, id: Long, start: Long) {
        val stream = local(TransferError.UNREADABLE) { part.source!!.open().also { it.skipFully(start) } }
        try {
            var offset = start
            while (offset < part.size) {
                val block = ByteArray(min(READ_BYTES, part.size - offset).toInt())
                local(TransferError.UNREADABLE) { if (!stream.readFully(block)) throw IOException("the file has shrunk") }
                for (i in block.indices step Limits.FILE_CHUNK_BYTES) {
                    val n = min(Limits.FILE_CHUNK_BYTES, block.size - i)
                    while (true) delay(pace.take(n).takeIf { it > 0 } ?: break)
                    val ch = room()
                    ch.send(FileChunk.encode(id, block.copyOfRange(i, i + n)))
                    w.advance(part, max(part.got, offset + i + n - ch.bufferedAmount))
                }
                offset += block.size
            }
            send(FileFromClient.UploadEnd(id))
        } finally {
            withContext(NonCancellable + io) { stream.close() }
        }
    }

    /** The channel, once it has room. */
    private suspend fun room(): DataChannel {
        while (true) {
            val ch = channel ?: throw Failure(TransferError.DISCONNECTED)
            if (ch.bufferedAmount <= Limits.FILE_BUFFER_HIGH) return ch
            // The timeout covers a channel that does not report that it drained.
            withTimeoutOrNull(DRAIN_MS) { drained.receive() }
        }
    }

    // -------------------------------------------------------------- messages

    /** One file on the wire, from its first message to its last. */
    private suspend fun exchange(w: Work, first: (Long) -> FileFromClient, talk: suspend (Long, Channel<Any>) -> Unit) {
        val id = newId()
        val inbox = Channel<Any>(Channel.UNLIMITED)
        wires[id] = inbox
        w.wires += id
        try {
            if (!send(first(id))) throw Failure(TransferError.DISCONNECTED)
            talk(id, inbox)
            wires.remove(id)
        } finally {
            w.wires -= id
            // Given up here. What came from the host, or ended with the connection, is not in the list any more.
            if (wires.remove(id) != null) send(FileFromClient.Cancel(id))
        }
    }

    /** A question with one answer, or one in pages. `on` returns true at its end. */
    private suspend fun request(first: (Long) -> FileFromClient, on: (FileFromHost) -> Boolean) {
        val req = newId()
        val inbox = Channel<FileFromHost>(Channel.UNLIMITED)
        requests[req] = inbox
        try {
            if (!send(first(req))) throw Failure(TransferError.DISCONNECTED)
            while (true) {
                val msg = inbox.receive()
                if (msg is FileFromHost.ListError) throw Failure(TransferError.of(msg.code))
                if (on(msg)) return
            }
        } finally {
            requests.remove(req)
        }
    }

    private fun onMessage(text: String) {
        when (val msg = FileFromHost.parse(text)) {
            null -> Unit
            is FileFromHost.Listing -> if (msg.req == listReq) {
                now.value = now.value.copy(listing = Listing(msg.path, msg.parent, msg.entries, msg.truncated), loading = false, listError = null)
            }
            is FileFromHost.ListError ->
                if (msg.req == listReq) now.value = now.value.copy(loading = false, listError = TransferError.of(msg.code))
                else requests[msg.req]?.trySend(msg)
            is FileFromHost.Made -> requests[msg.req]?.trySend(msg)
            is FileFromHost.Tree -> requests[msg.req]?.trySend(msg)
            is FileFromHost.Error -> wires.remove(msg.id)?.close(Failure(TransferError.of(msg.code)))
            is FileFromHost.Cancel -> wires.remove(msg.id)?.close(Failure(TransferError.CANCELLED))
            is FileFromHost.Start -> wires[msg.id]?.trySend(msg)
            is FileFromHost.End -> wires[msg.id]?.trySend(msg)
            is FileFromHost.UploadReady -> wires[msg.id]?.trySend(msg)
            is FileFromHost.UploadDone -> wires[msg.id]?.trySend(msg)
        }
    }

    private fun onChunk(buf: ByteArray) {
        val chunk = FileChunk.decode(buf) ?: return
        wires[chunk.id]?.trySend(chunk)
    }

    private fun send(msg: FileFromClient): Boolean = channel?.takeIf { it.isOpen }?.send(msg.encode()) ?: false

    private fun newId(): Long {
        nextId = nextId + 1 and U32_MAX
        return nextId
    }

    /** Runs something that touches files of this phone. */
    private suspend fun <T> local(error: TransferError, job: suspend () -> T): T = withContext(io) {
        try {
            job()
        } catch (e: CancellationException) {
            throw e
        } catch (e: Failure) {
            throw e
        } catch (_: IOException) {
            throw Failure(error)
        } catch (_: SecurityException) {
            // The app that lent the file has taken it back.
            throw Failure(error)
        }
    }

    private fun show(w: Work, change: Transfer.() -> Transfer) {
        w.shown = w.shown.copy(done = w.done).change()
        now.value = now.value.copy(transfers = now.value.transfers.map { if (it.id == w.shown.id) w.shown else it })
    }

    /** Progress comes with every 32 KiB; the screen needs it a few times a second. */
    private fun watch() {
        if (ticker?.isActive == true) return
        ticker = scope.launch {
            while (true) {
                delay(PROGRESS_MS)
                val active = works.values.filter { it.shown.state == Transfer.State.ACTIVE }
                if (active.isEmpty()) break
                for (w in active) if (w.shown.done != w.done) show(w) { this }
            }
        }
    }

    companion object {
        const val RESERVE_BYTES = 100L * 1024 * 1024
        private const val READ_BYTES = 8L * Limits.FILE_CHUNK_BYTES
        /** The files of a folder up to this size move several at a time: each needs one or two round trips, however small it is. */
        private const val SMALL_BYTES = 256L * 1024
        private const val AT_ONCE = 8
        private const val PROGRESS_MS = 150L
        private const val DRAIN_MS = 500L
        /** These concern one file; the rest of a folder may still be fine. */
        private val ONE_FILE = setOf(
            TransferError.DENIED, TransferError.NOT_FOUND, TransferError.IO, TransferError.UNREADABLE, TransferError.SIZE_MISMATCH,
        )
    }
}

private fun InputStream.skipFully(n: Long) {
    var left = n
    while (left > 0) {
        val skipped = skip(left)
        if (skipped > 0) left -= skipped
        else if (read() >= 0) left--
        else throw IOException("the file has shrunk")
    }
}

/** False when the stream ends before the block is full. */
private fun InputStream.readFully(block: ByteArray): Boolean {
    var at = 0
    while (at < block.size) {
        val n = read(block, at, block.size - at)
        if (n < 0) return false
        at += n
    }
    return true
}
