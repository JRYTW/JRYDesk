package app.jrydesk.core

import java.io.ByteArrayInputStream
import java.io.File
import java.io.IOException
import kotlinx.coroutines.async
import kotlinx.coroutines.test.StandardTestDispatcher
import kotlinx.coroutines.test.TestScope
import kotlinx.coroutines.test.runTest
import org.junit.Assert.assertArrayEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

private class TransferRig(val test: TestScope, val dir: File) {
    var ch = FakeChannel("file")
    var space = Long.MAX_VALUE
    val home = File(dir, "in")
    private val scope = test.backgroundScope
    val f = TransferCenter(scope, StandardTestDispatcher(test.testScheduler), home, { test.testScheduler.currentTime * 1_000_000 }) { space }
    val received = HashMap<Long, java.io.ByteArrayOutputStream>()
    var peak = 0L
    var hold = false

    init {
        test.run()
        connect(resumes = true)
    }

    /** `late`: the PC says what it can do before the channel opens. */
    fun connect(resumes: Boolean, late: Boolean = false) {
        ch = FakeChannel("file")
        val ch = ch
        ch.take = { d ->
            val c = FileChunk.decode(d)!!
            received.getOrPut(c.id) { java.io.ByteArrayOutputStream() }.write(c.data)
            ch.bufferedAmount += d.size
            peak = maxOf(peak, ch.bufferedAmount)
            if (ch.bufferedAmount > Limits.FILE_BUFFER_HIGH && !hold) scope.after(1) {
                ch.bufferedAmount = 0
                ch.onDrain?.invoke()
            }
        }
        if (!late) f.attach(ch)
        f.resume(resumes)
        if (late) f.attach(ch)
        run()
    }
    fun drop() {
        ch.onClose!!()
        run()
    }

    fun run(ms: Long = 5) = test.run(ms)
    val sent get() = ch.file
    val list get() = f.state.value.transfers
    val first get() = list[0]
    fun deliver(m: FileFromHost) {
        ch.deliver(m)
        run()
    }
    fun chunk(id: Long, d: ByteArray) = ch.onData!!(FileChunk.encode(id, d))
    val downloads get() = sent.filterIsInstance<FileFromClient.Download>()
    val uploads get() = sent.filterIsInstance<FileFromClient.Upload>()
    /** Answers the last download, or the last one of `path`. */
    fun serve(data: ByteArray, offset: Int = 0, stamp: String = "s1", path: String = downloads.last().path) {
        val id = downloads.last { it.path == path }.id
        ch.deliver(FileFromHost.Start(id, "x", data.size.toLong(), offset.toLong(), stamp))
        for (i in offset until data.size step Limits.FILE_CHUNK_BYTES) chunk(id, data.copyOfRange(i, minOf(i + Limits.FILE_CHUNK_BYTES, data.size)))
        deliver(FileFromHost.End(id))
    }
    val leftovers get() = home.walk().count { it.isFile }
}

private fun transfers(test: TransferRig.() -> Unit) = runTest {
    val dir = kotlin.io.path.createTempDirectory("jrydesk").toFile()
    try {
        TransferRig(this, dir).test()
    } finally {
        dir.deleteRecursively()
    }
}

private fun entry(name: String, size: Int, kind: FileKind = FileKind.FILE) = FileEntry(name, "C:\\$name", kind, size.toLong(), 0.0)
private fun bytes(n: Int, k: Int = 7) = ByteArray(n) { (it * k + it / 251).toByte() }
private fun source(rel: String, data: ByteArray) = Source(rel, data.size.toLong()) { ByteArrayInputStream(data) }

/** A folder of the user that a download is written to. */
private class FolderSink(tmp: File, private val target: File) : PartSink(tmp) {
    override fun complete(rel: String, file: File) {
        val to = File(target, safePath(rel))
        to.parentFile!!.mkdirs()
        if (!file.renameTo(to)) throw IOException()
    }
    override fun mkdir(rel: String) {
        File(target, safePath(rel)).mkdirs()
    }
    override fun finish() = Saved(place = target.name)
}

class DownloadTest {
    /** The old attempt ends only after the new connection is there. */
    @Test fun goesOnWhenTheNextConnectionIsQuickerThanTheDisk() = transfers {
        f.download(entry("a.bin", 40_000))
        run()
        val data = bytes(40_000)
        val id = (sent.single() as FileFromClient.Download).id
        ch.deliver(FileFromHost.Start(id, "a.bin", 40_000, 0, "s1"))
        chunk(id, data.copyOf(Limits.FILE_CHUNK_BYTES))
        ch.onClose!!()
        connect(resumes = true)
        eq(1, sent.size)
        eq(Transfer.State.ACTIVE, first.state)
        serve(data, (sent.last() as FileFromClient.Download).offset!!.toInt())
        eq(Transfer.State.FINISHED, first.state)
        assertArrayEquals(data, first.saved!!.file!!.readBytes())
    }

    @Test fun channelMayOpenAfterTheFeaturesAreKnown() = transfers {
        drop()
        connect(resumes = true, late = true)
        f.download(entry("a.bin", 1))
        run()
        serve(bytes(1))
        eq(Transfer.State.FINISHED, first.state)
    }

    @Test fun assemblesInterleavedChunksById() = transfers {
        f.download(entry("a.bin", 1))
        run()
        val id = (sent.single() as FileFromClient.Download).id
        eq(FileFromClient.Download(id, "C:\\a.bin"), sent.single())
        val data = bytes(Limits.FILE_CHUNK_BYTES + 100)
        deliver(FileFromHost.Start(id, "a.bin", data.size.toLong()))
        chunk(id, data.copyOf(Limits.FILE_CHUNK_BYTES))
        chunk(id xor 1, bytes(50, 3))
        chunk(id, data.copyOfRange(Limits.FILE_CHUNK_BYTES, data.size))
        deliver(FileFromHost.End(id))
        eq(Transfer.State.FINISHED, first.state)
        eq(data.size.toLong(), first.done)
        val file = first.saved!!.file!!
        eq("a.bin", file.name)
        assertArrayEquals(data, file.readBytes())
        f.dismiss(first.id)
        run()
        assertTrue(list.isEmpty() && leftovers == 0)
    }

    @Test fun keepsOrderOverManyChunksAndTakesEmptyFiles() = transfers {
        val data = bytes(2 * 1024 * 1024 + 77, 13)
        f.download(entry("big", 1))
        run()
        serve(data)
        assertArrayEquals(data, first.saved!!.file!!.readBytes())
        f.download(entry("empty.txt", 0))
        run()
        serve(ByteArray(0))
        assertTrue(first.state == Transfer.State.FINISHED && first.saved!!.file!!.length() == 0L)
    }

    @Test fun rejectsAWrongNumberOfBytes() = transfers {
        for (n in listOf(5, 15)) {
            f.download(entry("a", 10))
            run()
            val id = (sent.last() as FileFromClient.Download).id
            deliver(FileFromHost.Start(id, "a", 10))
            chunk(id, bytes(n))
            deliver(FileFromHost.End(id))
            assertTrue(first.state == Transfer.State.FAILED && first.error == TransferError.SIZE_MISMATCH && first.canRetry)
            eq(0, leftovers)
        }
        val id = (sent.last { it is FileFromClient.Download } as FileFromClient.Download).id
        eq(FileFromClient.Cancel(id), sent.last())
    }

    @Test fun refusesWhatDoesNotFit() = transfers {
        space = TransferCenter.RESERVE_BYTES + 1000
        f.download(entry("big", 1001))
        run()
        assertTrue(sent.isEmpty() && first.error == TransferError.TOO_LARGE)
        f.download(entry("grew", 5))
        run()
        val id = (sent.last() as FileFromClient.Download).id
        deliver(FileFromHost.Start(id, "grew", 9_007_199_254_740_991))
        eq(TransferError.TOO_LARGE, first.error)
        eq(FileFromClient.Cancel(id), sent.last())
    }

    @Test fun runsOneAtATimeAndCancellingStartsTheNext() = transfers {
        f.download(entry("a", 10))
        f.download(entry("b", 10))
        run()
        eq(1, sent.size)
        f.cancel(list[1].id)
        run()
        val a = (sent[0] as FileFromClient.Download).id
        eq(FileFromClient.Cancel(a), sent[1])
        eq("C:\\b", (sent[2] as FileFromClient.Download).path)
        assertTrue(list[1].error == TransferError.CANCELLED && !list[1].canRetry)
        eq(1, sent.count { it is FileFromClient.Cancel })
    }

    @Test fun continuesAfterTheLinkWasLost() = transfers {
        val data = bytes(100_000)
        f.download(entry("a", data.size))
        run()
        val id = (sent.single() as FileFromClient.Download).id
        deliver(FileFromHost.Start(id, "a", data.size.toLong(), 0, "s1"))
        chunk(id, data.copyOf(30_000))
        run(200)
        eq(30_000L, first.done)
        drop()
        eq(Transfer.State.WAITING, first.state)
        assertTrue(f.busy)
        connect(resumes = true)
        val again = sent.single() as FileFromClient.Download
        eq(30_000L, again.offset)
        eq("s1", again.stamp)
        serve(data, offset = 30_000)
        eq(Transfer.State.FINISHED, first.state)
        assertArrayEquals(data, first.saved!!.file!!.readBytes())
    }

    @Test fun startsOverWhenTheFileHasChanged() = transfers {
        f.download(entry("a", 1000))
        run()
        val id = (sent.single() as FileFromClient.Download).id
        deliver(FileFromHost.Start(id, "a", 1000, 0, "s1"))
        chunk(id, bytes(500, 3))
        drop()
        connect(resumes = true)
        val data = bytes(700)
        serve(data, offset = 0, stamp = "s2")
        assertArrayEquals(data, first.saved!!.file!!.readBytes())
        eq(700L, first.size)
        eq(1, leftovers)
    }

    @Test fun refusesAnOffsetItDidNotAskFor() = transfers {
        f.download(entry("a", 1000))
        run()
        val id = (sent.single() as FileFromClient.Download).id
        deliver(FileFromHost.Start(id, "a", 1000, 0, "s1"))
        chunk(id, bytes(500))
        drop()
        connect(resumes = true)
        val again = (sent.single() as FileFromClient.Download).id
        deliver(FileFromHost.Start(again, "a", 1000, 700, "s1"))
        eq(TransferError.IO, first.error)
    }

    @Test fun anOldHostMakesItFailAndTryAgainFromTheStart() = transfers {
        connect(resumes = false)
        f.download(entry("a", 10))
        run()
        val id = (sent.single() as FileFromClient.Download).id
        deliver(FileFromHost.Start(id, "a", 10))
        chunk(id, bytes(5))
        drop()
        assertTrue(first.error == TransferError.DISCONNECTED && first.canRetry)
        f.retry(first.id)
        eq(Transfer.State.QUEUED, first.state)
        connect(resumes = false)
        assertNull((sent.single() as FileFromClient.Download).offset)
        serve(bytes(10))
        assertArrayEquals(bytes(10), first.saved!!.file!!.readBytes())
    }

    @Test fun hostErrorsMoveOnToTheNext() = transfers {
        f.download(entry("a", 10))
        f.download(entry("b", 10))
        run()
        deliver(FileFromHost.Error((sent[0] as FileFromClient.Download).id, FileErrorCode.NOT_FOUND))
        eq(TransferError.NOT_FOUND, list[1].error)
        eq(2, sent.size)
        f.reset()
        run()
        assertTrue(list.isEmpty() && leftovers == 0)
    }

    @Test fun aStorageThatFailsIsReported() = transfers {
        val broken = object : Sink {
            override fun part(rel: String): Sink.Part? = null
            override fun begin(rel: String, size: Long, offset: Long, stamp: String) = throw IOException("full")
            override fun write(chunk: FileChunk.Part) = Unit
            override fun end() = Unit
            override fun mkdir(rel: String) = Unit
            override fun finish() = Saved()
            override fun discard() = Unit
        }
        f.download(entry("a", 10)) { broken }
        run()
        serve(bytes(10))
        eq(TransferError.UNWRITABLE, first.error)
        assertTrue(sent.last() is FileFromClient.Cancel)
    }

    @Test fun namesCannotLeaveTheFolder() {
        val cases = mapOf(
            "..\\..\\x.txt" to "_.._x.txt", "/etc/passwd" to "_etc_passwd", ".." to "file", "." to "file", "..." to "file", " a. " to "a",
            "a\u0000b\n.txt" to "ab.txt", "" to "file", "照片 1.jpg" to "照片 1.jpg", "gpj\u202E.exe" to "gpj.exe", "C:x" to "C_x",
        )
        for ((name, want) in cases) eq(want, safeName(name))
        val long = safeName("字".repeat(1000) + ".jpeg")
        assertTrue(long.toByteArray().size <= 200 && long.endsWith("字.jpeg"))
        val emoji = safeName("😀".repeat(300))
        assertTrue(emoji.toByteArray().size <= 200 && !emoji.last().isHighSurrogate())
        eq("a_b/c/file", safePath("a:b/c/..") )
    }
}

class FolderTest {
    private fun TransferRig.target() = File(dir, "out").apply { mkdirs() }

    private fun TransferRig.tree(vararg entries: TreeEntry, skipped: Long = 0, last: Boolean = true) {
        deliver(FileFromHost.Tree((sent.last { it is FileFromClient.Tree } as FileFromClient.Tree).req, entries.toList(), last, skipped))
    }

    @Test fun copiesEverything() = transfers {
        val out = target()
        f.download(entry("相片", 0, FileKind.DIR)) { FolderSink(File(dir, "tmp"), out) }
        run()
        eq("C:\\相片", (sent.single() as FileFromClient.Tree).path)
        tree(TreeEntry("空", "C:\\相片\\空", 0, true), last = false)
        tree(TreeEntry("a.txt", "C:\\相片\\a.txt", 3, false), TreeEntry("sub/b.txt", "C:\\相片\\sub\\b.txt", 5, false), skipped = 2)
        eq(Transfer.Folder(0, 2, 2), first.folder)
        eq(8L, first.size)
        // The order of the answers does not matter.
        serve(bytes(5), path = "C:\\相片\\sub\\b.txt")
        eq(1, first.folder!!.done)
        eq(5L, first.done)
        serve(bytes(3), path = "C:\\相片\\a.txt")
        eq(Transfer.State.FINISHED, first.state)
        eq(8L, first.done)
        assertTrue(File(out, "空").isDirectory && File(out, "a.txt").length() == 3L && File(out, "sub/b.txt").length() == 5L)
        assertTrue(File(dir, "tmp").listFiles()!!.isEmpty())
    }

    @Test fun leavesOutWhatCannotBeRead() = transfers {
        val out = target()
        f.download(entry("d", 0, FileKind.DIR)) { FolderSink(File(dir, "tmp"), out) }
        run()
        tree(TreeEntry("a", "C:\\a", 3, false), TreeEntry("b", "C:\\b", 5, false))
        deliver(FileFromHost.Error(downloads[0].id, FileErrorCode.DENIED))
        serve(bytes(5))
        assertTrue(first.state == Transfer.State.FINISHED && first.folder == Transfer.Folder(1, 2, 1))
    }

    @Test fun endsWhenThePermissionIsGone() = transfers {
        f.download(entry("d", 0, FileKind.DIR)) { FolderSink(File(dir, "tmp"), target()) }
        run()
        tree(TreeEntry("a", "C:\\a", 3, false), TreeEntry("b", "C:\\b", 5, false))
        f.permitted = false
        deliver(FileFromHost.Error((sent.last() as FileFromClient.Download).id, FileErrorCode.DENIED))
        assertTrue(first.state == Transfer.State.FAILED && first.error == TransferError.DENIED)
    }

    @Test fun goesOnInTheMiddleOfAFolderAndKeepsWhatIsThereWhenCancelled() = transfers {
        val out = target()
        val (a, b) = bytes(50_000) to bytes(300_000, 3)
        f.download(entry("d", 0, FileKind.DIR)) { FolderSink(File(dir, "tmp"), out) }
        run()
        tree(TreeEntry("a", "C:\\a", 50_000, false), TreeEntry("b", "C:\\b", 300_000, false), TreeEntry("c", "C:\\c", 300_000, false))
        serve(a)
        val id = (sent.last() as FileFromClient.Download).id
        deliver(FileFromHost.Start(id, "b", 300_000, 0, "sb"))
        chunk(id, b.copyOf(20_000))
        drop()
        eq(Transfer.State.WAITING, first.state)
        connect(resumes = true)
        eq(FileFromClient.Download((sent.single() as FileFromClient.Download).id, "C:\\b", 20_000, "sb"), sent.single())
        serve(b, offset = 20_000)
        assertArrayEquals(b, File(out, "b").readBytes())
        f.cancel(first.id)
        run()
        assertTrue(File(out, "a").exists() && File(out, "b").exists() && !File(out, "c").exists())
        eq(TransferError.CANCELLED, first.error)
        assertTrue(File(dir, "tmp").listFiles()!!.isEmpty())
    }

    @Test fun aLostLinkWhileListingWaits() = transfers {
        f.download(entry("d", 0, FileKind.DIR)) { FolderSink(File(dir, "tmp"), target()) }
        run()
        drop()
        eq(Transfer.State.WAITING, first.state)
        connect(resumes = true)
        assertTrue(sent.single() is FileFromClient.Tree)
        deliver(FileFromHost.ListError((sent.single() as FileFromClient.Tree).req, FileErrorCode.NOT_FOUND))
        eq(TransferError.NOT_FOUND, first.error)
    }

    @Test fun refusesTooManyEntries() = transfers {
        f.download(entry("d", 0, FileKind.DIR)) { FolderSink(File(dir, "tmp"), target()) }
        run()
        repeat(5) { n -> tree(*Array(4001) { TreeEntry("$n-$it", "C:\\x", 0, false) }, last = false) }
        eq(TransferError.TOO_LARGE, first.error)
    }

    @Test fun uploadsAFolderInOneBatch() = transfers {
        val data = bytes(70_000)
        f.uploadFolder("相片", listOf(Source.folder("相片"), Source.folder("相片/空"), source("相片/a.bin", data)), "D:\\")
        run()
        val top = sent.single() as FileFromClient.Mkdir
        eq("相片" to "D:\\", top.rel to top.dir)
        // Nothing else goes before it, because it settles what the folder is called on the PC.
        deliver(FileFromHost.Made(top.req))
        deliver(FileFromHost.Made(sent.filterIsInstance<FileFromClient.Mkdir>().last().req))
        val up = uploads.single()
        eq(listOf("a.bin", "相片/a.bin", top.batch, "D:\\"), listOf(up.name, up.rel, up.batch, up.dir))
        assertTrue(up.key != null)
        deliver(FileFromHost.UploadReady(up.id))
        eq(FileFromClient.UploadEnd(up.id), sent.last())
        assertArrayEquals(data, received[up.id]!!.toByteArray())
        deliver(FileFromHost.UploadDone(up.id, "D:\\相片\\a.bin"))
        assertTrue(first.state == Transfer.State.FINISHED && first.folder == Transfer.Folder(1, 1, 0))
    }
}

/** Several small files of a folder at a time. */
class SmallFilesTest {
    private fun TransferRig.start(entries: List<TreeEntry>): File {
        val out = File(dir, "out").apply { mkdirs() }
        f.download(entry("d", 0, FileKind.DIR)) { FolderSink(File(dir, "tmp"), out) }
        run()
        deliver(FileFromHost.Tree((sent.single() as FileFromClient.Tree).req, entries, true, 0))
        return out
    }

    private fun file(name: String, size: Int) = TreeEntry(name, "C:\\$name", size.toLong(), false)

    @Test fun eightAtATimeAndTheLargeOnesLastOneByOne() = transfers {
        val large = 256 * 1024 + 1
        val out = start(listOf(file("big1", large)) + List(20) { file("s$it", 100 + it) } + file("big2", large))
        eq(8, downloads.size)
        val answered = HashSet<Long>()
        while (answered.size < 20) {
            val open = downloads.filter { it.id !in answered }
            assertTrue(open.size <= 8 && open.all { it.path.startsWith("C:\\s") })
            val d = open.last()
            answered += d.id
            serve(bytes(100 + d.path.removePrefix("C:\\s").toInt()), path = d.path)
        }
        eq(listOf("C:\\big1"), downloads.drop(20).map { it.path })
        serve(bytes(large))
        eq(listOf("C:\\big1", "C:\\big2"), downloads.drop(20).map { it.path })
        serve(bytes(large, 3))
        eq(Transfer.State.FINISHED, first.state)
        eq(Transfer.Folder(22, 22, 0), first.folder)
        eq(first.size, first.done)
        for (i in 0 until 20) assertArrayEquals(bytes(100 + i), File(out, "s$i").readBytes())
    }

    @Test fun aCutBringsNothingTwiceAndLosesNothing() = transfers {
        val out = start(List(10) { file("s$it", 40_000) })
        val (whole, half, silent) = downloads
        // All of the first is on this phone when the link is cut, but nobody has looked at it yet.
        for (d in listOf(whole, half)) ch.deliver(FileFromHost.Start(d.id, "x", 40_000, 0, "s"))
        chunk(whole.id, bytes(40_000).copyOf(32_768))
        chunk(whole.id, bytes(40_000).copyOfRange(32_768, 40_000))
        ch.deliver(FileFromHost.End(whole.id))
        chunk(half.id, bytes(100))
        drop()
        eq(Transfer.State.WAITING, first.state)
        assertArrayEquals(bytes(40_000), File(out, "s0").readBytes())
        connect(resumes = true)
        eq(8, downloads.size)
        assertTrue(downloads.none { it.path == whole.path } && listOf(half, silent).all { h -> downloads.any { it.path == h.path && it.offset == null } })
        while (first.running) serve(bytes(40_000), path = downloads.first { d -> !File(out, d.path.substringAfterLast('\\')).exists() }.path)
        eq(Transfer.State.FINISHED, first.state)
        eq(Transfer.Folder(10, 10, 0), first.folder)
        eq(400_000L, first.done)
        eq(10, out.listFiles()!!.size)
    }

    @Test fun aGrownFileWaitsForItsTurn() = transfers {
        val grown = bytes(700_000)
        val out = start(listOf(file("log", 10), file("a", 5)))
        val id = downloads[0].id
        deliver(FileFromHost.Start(id, "log", grown.size.toLong(), 0, "s"))
        eq(FileFromClient.Cancel(id), sent.last())
        eq(2, downloads.size)
        serve(bytes(5), path = "C:\\a")
        eq(3, downloads.size)
        serve(grown, path = "C:\\log")
        assertArrayEquals(grown, File(out, "log").readBytes())
        assertTrue(first.state == Transfer.State.FINISHED && first.size == 700_005L && first.done == 700_005L && first.folder == Transfer.Folder(2, 2, 0))
    }

    @Test fun aFullDiskEndsAllOfThem() = transfers {
        start(List(9) { file("s$it", 100) })
        serve(bytes(100), path = "C:\\s3")
        space = 0
        val before = downloads.size
        deliver(FileFromHost.Start(downloads[0].id, "s0", 100, 0, "s"))
        eq(TransferError.TOO_LARGE, first.error)
        // The PC does not go on sending any of them.
        val stopped = sent.filterIsInstance<FileFromClient.Cancel>().map { it.id }.toSet()
        eq(downloads.map { it.id }.toSet() - downloads.first { it.path == "C:\\s3" }.id, stopped)
        eq(before, downloads.size)
        // With room again it goes on, without the one that is there.
        space = Long.MAX_VALUE
        f.retry(first.id)
        run()
        assertTrue(downloads.drop(before).let { d -> d.size == 8 && d.none { it.path == "C:\\s3" } })
        for (d in downloads.drop(before)) serve(bytes(100), path = d.path)
        eq(Transfer.State.FINISHED, first.state)
        eq(Transfer.Folder(9, 9, 0), first.folder)
    }

    @Test fun cancellingStopsAllOnTheWire() = transfers {
        val out = start(List(9) { file("s$it", 100) })
        serve(bytes(100), path = "C:\\s0")
        f.cancel(first.id)
        run()
        eq(8, sent.filterIsInstance<FileFromClient.Cancel>().size)
        eq(listOf("s0"), out.list()!!.toList())
        assertTrue(File(dir, "tmp").listFiles()!!.isEmpty())
    }

    @Test fun uploadsSmallFilesTogether() = transfers {
        val files = List(12) { source("d/s$it", bytes(1000 + it)) }
        f.uploadFolder("d", listOf(Source.folder("d")) + source("d/big", bytes(300_000)) + files, "")
        run()
        deliver(FileFromHost.Made((sent.single() as FileFromClient.Mkdir).req))
        eq(8, uploads.size)
        var n = 0
        while (first.running) {
            val up = uploads[n++]
            assertTrue(uploads.size - n < 8)
            deliver(FileFromHost.UploadReady(up.id))
            run(20)
            assertArrayEquals(if (up.name == "big") bytes(300_000) else bytes(1000 + up.name.drop(1).toInt()), received[up.id]!!.toByteArray())
            deliver(FileFromHost.UploadDone(up.id, "x"))
        }
        assertTrue(first.state == Transfer.State.FINISHED && n == 13 && uploads.last().name == "big")
    }
}

class UploadTest {
    @Test fun waitsForReadyRespectsTheHighWaterMarkAndFinishes() = transfers {
        val data = bytes(3 * 1024 * 1024 + 5)
        f.upload(source("照片.jpg", data), "C:\\x")
        run()
        val up = sent.single() as FileFromClient.Upload
        eq(FileFromClient.Upload(up.id, "照片.jpg", data.size.toLong(), "C:\\x", key = up.key), up)
        assertTrue(received.isEmpty())
        deliver(FileFromHost.UploadReady(up.id))
        run(100)
        eq(FileFromClient.UploadEnd(up.id), sent.last())
        assertTrue(peak <= Limits.FILE_BUFFER_HIGH + Limits.FILE_CHUNK_BYTES + 4)
        assertArrayEquals(data, received[up.id]!!.toByteArray())
        eq(Transfer.State.ACTIVE, first.state)
        deliver(FileFromHost.UploadDone(up.id, "C:\\x\\照片.jpg"))
        assertTrue(first.state == Transfer.State.FINISHED && first.done == data.size.toLong())
    }

    @Test fun continuesWhereTheHostHasIt() = transfers {
        val data = bytes(500_000)
        hold = true
        f.upload(source("a", data), "")
        run()
        val up = sent.single() as FileFromClient.Upload
        drop()
        eq(Transfer.State.WAITING, first.state)
        connect(resumes = true)
        val again = sent.single() as FileFromClient.Upload
        eq(up.key, again.key)
        deliver(FileFromHost.UploadReady(again.id, 123_456))
        run(20)
        assertArrayEquals(data.copyOfRange(123_456, data.size), received[again.id]!!.toByteArray())
    }

    @Test fun stopsWhenCancelled() = transfers {
        hold = true
        f.upload(source("a", bytes(3 * 1024 * 1024)), "")
        f.upload(source("b", bytes(3)), "")
        run()
        val a = (sent.single() as FileFromClient.Upload).id
        deliver(FileFromHost.UploadReady(a))
        run(100)
        // Nothing drains, so it has to stay there.
        assertTrue(ch.bufferedAmount in Limits.FILE_BUFFER_HIGH..Limits.FILE_BUFFER_HIGH + Limits.FILE_CHUNK_BYTES + 4)
        f.cancel(list[1].id)
        val n = received[a]!!.size()
        run(1000)
        eq(n, received[a]!!.size())
        val b = sent.last() as FileFromClient.Upload
        eq(FileFromClient.Cancel(a), sent[sent.size - 2])
        eq(TransferError.CANCELLED, list[1].error)
        ch.bufferedAmount = 0
        deliver(FileFromHost.UploadReady(b.id))
        assertArrayEquals(bytes(3), received[b.id]!!.toByteArray())
    }

    @Test fun keepsGoingWhenNoDrainIsReported() = transfers {
        hold = true
        f.upload(source("a", bytes(1_300_000)), "")
        run()
        val id = (sent.single() as FileFromClient.Upload).id
        deliver(FileFromHost.UploadReady(id))
        ch.bufferedAmount = 0
        run(501)
        eq(FileFromClient.UploadEnd(id), sent.last())
        eq(1_300_000, received[id]!!.size())
    }

    @Test fun reportsUnreadableAndShrunkFiles() = transfers {
        val bad = listOf(
            Source("missing", 5) { throw IOException("gone") }, Source("taken back", 5) { throw SecurityException("no access") },
            Source("shrunk", 1000) { ByteArrayInputStream(bytes(10)) },
        )
        for (s in bad) {
            f.upload(s, "")
            run()
            val id = (sent.last() as FileFromClient.Upload).id
            deliver(FileFromHost.UploadReady(id))
            eq(TransferError.UNREADABLE, first.error)
            eq(FileFromClient.Cancel(id), sent.last())
        }
    }

    @Test fun sendsAnEmptyFile() = transfers {
        f.upload(source("empty", ByteArray(0)), "")
        run()
        val id = (sent.single() as FileFromClient.Upload).id
        deliver(FileFromHost.UploadReady(id))
        eq(FileFromClient.UploadEnd(id), sent.last())
    }

    @Test fun uploadsAndDownloadsRunSideBySide() = transfers {
        f.upload(source("a", bytes(3)), "")
        f.download(entry("b", 3))
        run()
        eq(2, sent.size)
    }
}

class ListingTest {
    @Test fun passesATruncatedListingOnAndDropsOldReplies() = transfers {
        f.list("C:\\")
        f.list("D:\\")
        val (old, new) = sent.map { (it as FileFromClient.List).req }
        assertTrue(f.state.value.loading)
        deliver(FileFromHost.Listing(new, "D:\\", "", listOf(entry("a", 1)), true))
        deliver(FileFromHost.Listing(old, "C:\\", "", emptyList(), false))
        eq(Listing("D:\\", "", listOf(entry("a", 1)), true), f.state.value.listing)
        assertFalse(f.state.value.loading)
        f.list("E:\\")
        deliver(FileFromHost.ListError((sent.last() as FileFromClient.List).req, FileErrorCode.DENIED))
        assertTrue(f.state.value.listError == TransferError.DENIED && f.state.value.listing?.path == "D:\\")
        // Between the welcome and the opening of the channel it only has to wait.
        drop()
        f.list("Q:\\")
        eq(TransferError.DISCONNECTED, f.state.value.listError)
        f.resume(true)
        f.list("F:\\")
        assertTrue(f.state.value.loading && f.state.value.listError == null)
        connect(resumes = true)
        eq("F:\\", (sent.single() as FileFromClient.List).path)
        ch.isOpen = false
        f.list("")
        assertTrue(f.state.value.listError == TransferError.DISCONNECTED && !f.state.value.loading)
    }
}

class ClipTest {
    private class Seen : SessionPlatform {
        val arrived = ArrayList<ClipState.Offered>()
        val printed = ArrayList<Pair<Offer, Saved>>()
        override suspend fun record(peer: PeerLink, width: Int, height: Int, sound: Boolean, failed: () -> Unit): Recording = throw IOException()
        override fun clipArrived(offer: ClipState.Offered) {
            arrived += offer
        }
        override fun printArrived(offer: Offer, saved: Saved) {
            printed += offer to saved
        }
    }

    private fun offer(kind: OfferKind, size: Long, vararg items: OfferItem) =
        Offer(DeskCrypto.randomToken(12), kind, "x.png", size, items.toList().ifEmpty { listOf(OfferItem("x.png", size, false)) })

    private fun SessionRig.start(token: String? = null): Pair<FakePeer, Seen> {
        val seen = Seen()
        c.platform = seen
        return connected(token, features = Feature.entries.toSet()) to seen
    }

    private fun SessionRig.serve(pc: FakePeer, data: ByteArray) {
        run()
        val id = (pc.file.file.last() as FileFromClient.Download).id
        pc.file.deliver(FileFromHost.Start(id, "x", data.size.toLong(), 0, "s"))
        pc.file.onData!!(FileChunk.encode(id, data))
        pc.file.deliver(FileFromHost.End(id))
        run()
    }

    /** Whatever the PC calls it: a program among the pictures would start the installer. */
    @Test fun aPictureIsNamedAfterWhatItIs() = session {
        val (pc, seen) = start()
        val png = byteArrayOf(0x89.toByte(), 0x50, 0x4e, 0x47, 13, 10, 26, 10) + bytes(20)
        pc.control.deliver(ControlFromHost.Offered(Offer(DeskCrypto.randomToken(12), OfferKind.IMAGE, "x.apk", png.size.toLong(), listOf(OfferItem("x.apk", png.size.toLong(), false)))))
        serve(pc, png)
        eq("圖片.png", seen.arrived.last().saved!!.file!!.name)
        // And what is none does not arrive.
        pc.control.deliver(ControlFromHost.Offered(offer(OfferKind.IMAGE, 5)))
        serve(pc, "PK345".toByteArray())
        eq(ClipState.Step.FAILED, seen.arrived.last().step)
        for ((type, head) in listOf("jpg" to "\u00ff\u00d8\u00ff\u00e0", "gif" to "GIF89a", "webp" to "RIFF1234WEBP", "bmp" to "BM12", null to "", null to "PK"))
            eq(type, pictureType(head.toByteArray(Charsets.ISO_8859_1)))
    }

    @Test fun picturesComeByThemselves() = session {
        val (pc, seen) = start()
        val o = offer(OfferKind.IMAGE, 5)
        pc.control.deliver(ControlFromHost.Offered(o))
        eq(ClipState.Step.COMING, s.clip.offer?.step)
        serve(pc, "GIF89".toByteArray())
        eq(ClipState.Step.READY, seen.arrived.single().step)
        eq(5L, seen.arrived.single().saved!!.file!!.length())
        eq(OfferPart(o.id, 0), (pc.file.file.single() as FileFromClient.Download).offer)
        // It is not shown among the files.
        assertTrue(files.state.value.transfers.all { it.purpose == Transfer.Purpose.CLIP })
        pc.control.deliver(ControlFromHost.OfferGone(o.id))
        eq(ClipState.Step.READY, s.clip.offer?.step)
        pc.control.deliver(ControlFromHost.Clipboard("text"))
        assertNull(s.clip.offer)
        assertTrue(files.state.value.transfers.isEmpty())
    }

    @Test fun whatIsLargeWaitsForTheUser() = session {
        val (pc, seen) = start()
        pc.control.deliver(ControlFromHost.Offered(offer(OfferKind.IMAGE, Limits.AUTO_CLIP_BYTES + 1)))
        eq(ClipState.Step.THERE, seen.arrived.last().step)
        pc.control.deliver(ControlFromHost.Offered(offer(OfferKind.FILES, Limits.AUTO_CLIP_BYTES + 1)))
        run()
        assertTrue(pc.file.texts.isEmpty() && seen.arrived.size == 2)
        c.clip.fetch()
        serve(pc, bytes(5))
        eq(ClipState.Step.READY, s.clip.offer?.step)
        store.setPrefs { copy(autoPictures = false) }
        pc.control.deliver(ControlFromHost.Offered(offer(OfferKind.IMAGE, 5)))
        eq(ClipState.Step.THERE, s.clip.offer?.step)
        c.clip.fetch()
        run()
        pc.file.deliver(FileFromHost.Error((pc.file.file.last() as FileFromClient.Download).id, FileErrorCode.NOT_FOUND))
        run()
        eq(ClipState.Step.FAILED, seen.arrived.last().step)
    }

    @Test fun nothingLargeComesWithoutAsking() = session {
        val (pc, seen) = start()
        val lie = offer(OfferKind.IMAGE, 5).let { o -> o.copy(items = o.items.map { it.copy(size = Limits.AUTO_CLIP_BYTES + 1) }) }
        pc.control.deliver(ControlFromHost.Offered(lie))
        run()
        eq(ClipState.Step.FAILED, seen.arrived.last().step)
        assertTrue(pc.file.texts.isEmpty())
        pc.control.deliver(ControlFromHost.Offered(offer(OfferKind.IMAGE, 5)))
        run()
        val id = (pc.file.file.single() as FileFromClient.Download).id
        pc.file.deliver(FileFromHost.Start(id, "x", Limits.AUTO_CLIP_BYTES + 1, 0, "s"))
        run()
        eq(ClipState.Step.FAILED, seen.arrived.last().step)
        eq(FileFromClient.Cancel(id), pc.file.file.last())
        eq(TransferError.TOO_LARGE, files.state.value.transfers.first().error)
        pc.control.deliver(ControlFromHost.Offered(offer(OfferKind.PRINT, ClipLink.MAX_PRINT_BYTES + 1)))
        run()
        files.state.value.transfers.first().let { assertTrue(it.purpose == Transfer.Purpose.PRINT && it.error == TransferError.TOO_LARGE) }
        assertTrue(pc.file.file.size == 2 && seen.printed.isEmpty())
    }

    @Test fun aPrintedDocumentOutlivesTheConnection() = session {
        val (pc, seen) = start()
        pc.control.deliver(ControlFromHost.Offered(offer(OfferKind.PRINT, 5)))
        serve(pc, bytes(5))
        c.disconnect()
        run()
        assertTrue(bytes(5).contentEquals(seen.printed.single().second.file!!.readBytes()))
        for (i in 0 until 12) c.toast("文件 $i", stay = true, key = "print $i")
        c.toast("訊息")
        eq(13, s.toasts.size)
    }

    @Test fun printsOnceEvenWhenOfferedAgain() = session {
        val (pc, seen) = start()
        val o = offer(OfferKind.PRINT, 5)
        pc.control.deliver(ControlFromHost.Offered(o))
        pc.control.deliver(ControlFromHost.Offered(o))
        serve(pc, bytes(5))
        eq(o, seen.printed.single().first)
        eq(1, pc.file.file.size)
        assertNull(s.clip.offer)
        c.toast("列印", stay = true, key = SessionController.printKey(o.id))
        pc.control.deliver(ControlFromHost.OfferGone(o.id))
        assertTrue(s.toasts.isEmpty())
    }

    @Test fun putsFilesOnTheClipboardOfThePC() = session {
        val (pc) = start()
        val done = test.backgroundScope.async { c.clip.put(OfferKind.FILES, "a.txt", listOf(source("a.txt", bytes(3)))) }
        run()
        assertTrue(s.clip.sending?.name == "a.txt")
        val up = pc.file.file.single() as FileFromClient.Upload
        assertTrue(up.clip != null && up.batch == null)
        pc.file.deliver(FileFromHost.UploadReady(up.id))
        run()
        assertFalse(pc.control.control.any { it is ControlFromClient.ClipSet })
        pc.file.deliver(FileFromHost.UploadDone(up.id, "x"))
        run()
        eq(ControlFromClient.ClipSet(up.clip!!, OfferKind.FILES), pc.control.control.last())
        pc.control.deliver(ControlFromHost.ClipDone("otherother", true))
        run()
        assertFalse(done.isCompleted)
        pc.control.deliver(ControlFromHost.ClipDone(up.clip, true))
        run()
        eq(true, done.getCompleted())
        assertTrue(s.clip.sending == null && files.state.value.transfers.isEmpty())
    }

    @Test fun aSecondPictureReplacesTheFirstAndALostLinkEndsIt() = session {
        val (pc) = start(DeskCrypto.randomToken())
        val one = test.backgroundScope.async { c.clip.put(OfferKind.IMAGE, "1", listOf(source("1.png", bytes(3)))) }
        run()
        val two = test.backgroundScope.async { c.clip.put(OfferKind.IMAGE, "2", listOf(source("2.png", bytes(3)))) }
        run()
        assertNull(one.getCompleted())
        val ids = pc.file.file.filterIsInstance<FileFromClient.Upload>().map { it.clip }
        assertNotEquals(ids[0], ids[1])
        pc.onState!!(PeerState.FAILED)
        run()
        assertNull(two.getCompleted())
        assertNull(s.clip.sending)
    }

    @Test fun transfersGoOnAfterReconnecting() = session {
        val (pc) = start(DeskCrypto.randomToken())
        val data = bytes(5000)
        c.transfers.download(entry("a", 5000))
        run()
        val id = (pc.file.file.single() as FileFromClient.Download).id
        pc.file.deliver(FileFromHost.Start(id, "a", 5000, 0, "s"))
        pc.file.onData!!(FileChunk.encode(id, data.copyOf(2000)))
        pc.onState!!(PeerState.FAILED)
        run()
        eq(Transfer.State.WAITING, files.state.value.transfers.single().state)
        val next = peer(2)
        next.open(features = Feature.entries.toSet())
        run()
        val again = next.file.file.single() as FileFromClient.Download
        eq(2000L, again.offset)
        next.file.deliver(FileFromHost.Start(again.id, "a", 5000, 2000, "s"))
        next.file.onData!!(FileChunk.encode(again.id, data.copyOfRange(2000, 5000)))
        next.file.deliver(FileFromHost.End(again.id))
        run()
        assertArrayEquals(data, files.state.value.transfers.single().saved!!.file!!.readBytes())
        // Another computer has nothing to do with them.
        c.connect(server, "987654321")
        assertTrue(files.state.value.transfers.isEmpty())
    }
}
