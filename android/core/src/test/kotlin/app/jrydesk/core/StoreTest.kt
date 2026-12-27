package app.jrydesk.core

import java.io.File
import java.io.IOException
import kotlinx.coroutines.test.TestScope
import kotlinx.coroutines.test.runTest
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

private class FixedClock(override var now: Long = TestClock.START) : Clock {
    override val uptime get() = now
}

class StoreTest {
    private val defaults = MemoryStore()
    private val secure = MemoryStore()
    private val clock = FixedClock()
    private fun store() = Store(defaults, secure, clock)
    private val server = ServerAddress.parse("https://desk.example.com")

    @Test fun remembersEverythingButSecretsInTheOpen() {
        val s = store()
        s.setPrefs { copy(mode = PointerMode.TOUCH, speed = 1.7, helpSeen = true, server = this@StoreTest.server, updateCheckedAt = 5, autoPictures = false) }
        s.touchHost("123456789", "書房", server)
        s.setAlias("123456789", "  我的電腦 ")
        s.setFavorite("123456789", true)
        val token = DeskCrypto.randomToken()
        s.setToken(TokenKind.TRUSTED, "123456789", StoredToken(token, null, true))
        val t = store()
        eq(s.prefs.value, t.prefs.value)
        eq(s.hosts.value, t.hosts.value)
        eq("我的電腦", t.hosts.value.single().displayName)
        eq(StoredToken(token, null, true), t.token(TokenKind.TRUSTED, "123456789"))
        eq(s.deviceId, t.deviceId)
        assertFalse(token in defaults.text || s.deviceId in defaults.text)
        t.setAlias("123456789", " ")
        assertNull(t.host("123456789")?.alias)
        t.removeHost("123456789")
        assertFalse(token in secure.text)
    }

    @Test fun keepsTwentyRecentAndAllFavourites() {
        val s = store()
        for (i in 0 until 30) {
            clock.now++
            s.touchHost("${100_000_000 + i}", "", null)
            if (i < 3) s.setFavorite("${100_000_000 + i}", true)
        }
        eq(23, s.hosts.value.size)
        eq("100000029", s.hosts.value.first().id)
        eq("Windows 電腦", s.hosts.value.first().name)
    }

    @Test fun damagedDataIsIgnored() {
        for (raw in listOf("", "{", "[1,{\"id\":\"1\"},null]", "7", "{\"mode\":\"x\",\"speed\":-1}")) {
            for (key in listOf("pd.hosts", "pd.prefs", "pd.tunnels")) defaults.map[key] = raw
            for (key in listOf("pd.device", "pd.trusted", "pd.book")) secure.map[key] = raw
            val s = store()
            assertTrue(s.hosts.value.isEmpty() && s.prefs.value == Prefs() && s.tunnelRules.isEmpty() && s.deviceId.length >= 16)
            assertNull(s.token(TokenKind.TRUSTED, "123456789"))
        }
    }

    @Test fun aBrokenKeystoreOnlyCostsPersistence() {
        secure.broken = true
        val s = store()
        val t = StoredToken(DeskCrypto.randomToken(), 9, false)
        s.setToken(TokenKind.TRUSTED, "123456789", t)
        eq(t, s.token(TokenKind.TRUSTED, "123456789"))
    }

    @Test fun everyFailureHasAText() {
        val codes = (Fixtures.vectors("v3.json")["codes"] as Json.Obj).fields.entries.associate { it.key.replace(Regex("[:-]"), "_").uppercase() to "PD-${it.value.stringify()}" }
        for (e in FailureCode.entries) eq(codes[e.name], e.hint)
        for (e in TransferError.entries - TransferError.CANCELLED) assertTrue(e.name, "（${codes["FILE_${e.name}"]}）" in e.text)
        for (e in ServerAddressError.entries) eq(codes["SERVER_${e.name}"], e.text.hint)
        for (e in listOf(DeskAddressError.Empty, DeskAddressError.Id)) eq(codes["ADDRESS_${e.toString().uppercase()}"], e.text.hint)
        for (e in AccountError.entries) eq(codes["ACCOUNT_${e.name}"], e.text.hint)
        for (e in SignalErrorCode.entries) assertTrue(FailureCode.of(e).name.startsWith("SIGNAL"))
        for (e in SessionEndReason.entries) assertTrue(FailureCode.of(e).name.startsWith("END"))
        for (e in FileErrorCode.entries) eq(e.name, TransferError.of(e).name)
        for (e in AuthFailReason.entries) eq("AUTH_${e.name}", FailureCode.of(e).name)
        for (e in ByeReason.entries) eq("BYE_${e.name}", FailureCode.of(e).name)
    }

    @Test fun aBackgroundLivesAsLongAsItsComputer() {
        val s = store()
        s.touchHost("123456789", "PC", null)
        s.setCover("123456789", "/9j/x")
        eq("/9j/x", store().covers.value["123456789"])
        s.removeHost("123456789")
        eq(emptyMap(), s.covers.value)
        s.touchHost("123456789", "PC", null)
        eq(emptyMap(), store().covers.value)
    }

    @Test fun readsStatistics() {
        fun rows(t: Double, bytes: Int, frames: Int) = listOf(
            StatsReader.Row(
                "v", "inbound-rtp", t,
                mapOf("kind" to "video", "bytesReceived" to bytes, "framesDecoded" to frames.toLong(), "frameWidth" to 1920L, "frameHeight" to 1080L, "codecId" to "c"),
            ),
            StatsReader.Row("c", "codec", t, mapOf("mimeType" to "video/H264")),
            StatsReader.Row("t", "transport", t, mapOf("selectedCandidatePairId" to "p")),
            StatsReader.Row("p", "candidate-pair", t, mapOf("currentRoundTripTime" to 0.025, "localCandidateId" to "l", "remoteCandidateId" to "r")),
            StatsReader.Row("l", "local-candidate", t, mapOf("candidateType" to "host")),
            StatsReader.Row("r", "remote-candidate", t, mapOf("candidateType" to "relay")),
        )
        val reader = StatsReader()
        val first = reader.read(rows(1000.0, 0, 0))
        assertTrue(first.kbps == null && first.fps == null && first.width == 1920 && first.codec == "H264")
        val second = reader.read(rows(2000.0, 125_000, 30))
        eq(LinkStats(25.0, 30.0, 1000.0, 1920, 1080, "H264", true, false), second)
        fun path(address: String) = StatsReader().read(rows(1000.0, 0, 0).dropLast(1) + StatsReader.Row("r", "remote-candidate", 1000.0, mapOf("candidateType" to "prflx", "address" to address))).lan
        eq(listOf(true, true, false), listOf("192.168.1.9", "fe80::1", "8.8.8.8").map(::path))
        eq(LinkStats(), StatsReader().read(emptyList()))
    }

    @Test fun noticesWhenPicturesPileUp() {
        val reader = StatsReader()
        fun wait(t: Double, delay: Double, count: Long) = reader.read(
            listOf(StatsReader.Row("v", "inbound-rtp", t, mapOf("kind" to "video", "bytesReceived" to 1L, "jitterBufferDelay" to delay, "jitterBufferEmittedCount" to count))),
        ).waitMs
        eq(listOf(null, 500.0, 500.0, 50.0, null), listOf(wait(1000.0, 1.0, 100), wait(2000.0, 11.0, 120), wait(2100.0, 99.0, 121), wait(3000.0, 12.0, 140), wait(4000.0, 12.0, 140)))
        val slow = SlowWatch()
        eq(listOf(null, null, null, 15.0, null, 15.0, null), listOf(900.0, 80.0, 900.0, 1800.0, 2700.0, 3600.0, null).map { slow.add(LinkStats(fps = 15.0, waitMs = it)) })
        eq(null, slow.add(null))
    }
}

/** What the server of JRYDesk does with books. */
class BookServer : Http {
    val books = HashMap<String, Pair<Int, ByteArray>>()
    var offline = false
    var status: Int? = null
    var beforePut: () -> Unit = {}
    val log = ArrayList<String>()

    override suspend fun request(method: String, url: String, headers: Map<String, String>, body: ByteArray?, maxBytes: Int, timeoutMs: Int): HttpAnswer {
        log += method
        if (offline) throw IOException("offline")
        status?.let { return HttpAnswer(it, ByteArray(0)) }
        assertTrue(headers["Authorization"]!!.startsWith("Bearer "))
        val id = url.substringAfter("https://desk.example.com/api/book/")
        if (method == "PUT") beforePut()
        val book = books[id]
        return when (method) {
            "GET" -> if (book == null) HttpAnswer(404, ByteArray(0)) else HttpAnswer(200, book.second, mapOf("etag" to "W/\"${book.first}\""))
            "PUT" -> {
                if (headers["If-Match"] != "\"${book?.first ?: 0}\"") return HttpAnswer(412, ByteArray(0))
                val rev = (book?.first ?: 0) + 1
                books[id] = rev to body!!
                HttpAnswer(200, ByteArray(0), mapOf("ETag" to "\"$rev\""))
            }
            else -> HttpAnswer(if (books.remove(id) == null) 404 else 204, ByteArray(0))
        }
    }
    override suspend fun download(url: String, into: File, maxBytes: Long, progress: (Long) -> Unit) = error("not used")
}

class BookSyncTest {
    private class Device(val test: TestScope, http: Http, aheadMs: Long = 0) {
        val clock: Clock = TestClock(test).let { right ->
            object : Clock by right {
                override val now get() = right.now + aheadMs
            }
        }
        val secure = MemoryStore()
        val defaults = MemoryStore()
        val store = Store(defaults, secure, clock)
        val sync = BookSync(test.backgroundScope, store, http, { HOME }, clock)
        val s get() = sync.state.value
        val hosts get() = store.hosts.value
    }

    private val a = "111111111"
    private val b = "222222222"
    private val wake = WakeInfo(listOf("00:11:22:33:44:55"), emptyList(), DeskCrypto.randomToken())

    @Test fun twoDevicesShareTheirComputers() = runTest {
        val http = BookServer()
        val one = Device(this, http)
        val two = Device(this, http)
        one.store.touchHost(a, "書房", null)
        two.store.touchHost(b, "客廳", ServerAddress.parse("192.168.1.9"))
        one.sync.create()
        run()
        assertTrue(one.s.key != null && one.s.at > 0 && one.s.error == null && !one.s.busy)
        two.sync.join(one.s.link!!)
        run()
        eq(setOf(a, b), two.hosts.map { it.id }.toSet())
        assertTrue(two.store.host(a)!!.lastAt == 0L && two.store.host(a)!!.server == null)
        one.sync.sync()
        run()
        eq("192.168.1.9", one.store.host(b)!!.server!!.shortText.substringBefore(':'))
        // An edit goes out by itself.
        run(10)
        one.store.setAlias(a, "工作")
        one.store.setWake(a, wake)
        run(2100)
        two.sync.sync()
        run()
        eq("工作", two.store.host(a)!!.alias)
        eq(wake, two.store.host(a)!!.wake)
        // So does a removal.
        two.store.removeHost(a)
        run(2100)
        one.sync.sync()
        run()
        eq(listOf(b), one.hosts.map { it.id })
        for (d in listOf(one, two)) assertFalse(d.s.key!! in d.defaults.text)
        assertFalse(http.books.values.any { String(it.second).contains("書房") })
        // Nothing to say, nothing written.
        http.log.clear()
        run(10_000)
        assertTrue(http.log.isEmpty())
    }

    @Test fun stillKnowsHowToWakeWhenTheOthersDoNot() = runTest {
        val http = BookServer()
        val one = Device(this, http)
        val two = Device(this, http)
        for (d in listOf(one, two)) d.store.touchHost(a, "書房", null)
        two.store.setWake(a, wake)
        run(100)
        one.store.setAlias(a, "老家")
        one.sync.create()
        run()
        two.sync.join(one.s.key!!)
        run(5000)
        one.sync.sync()
        run(5000)
        for (d in listOf(one, two)) eq("老家" to wake, d.store.host(a)!!.let { it.alias to it.wake })
    }

    @Test fun mergesWhenAnotherDeviceWasFaster() = runTest {
        val http = BookServer()
        val one = Device(this, http)
        val two = Device(this, http)
        one.sync.create()
        run()
        two.sync.join(one.s.key!!.lowercase())
        run()
        one.store.touchHost(a, "書房", null)
        two.store.touchHost(b, "客廳", null)
        http.beforePut = {
            http.beforePut = {}
            two.sync.sync()
            run()
        }
        one.sync.sync()
        run()
        eq(setOf(a, b), one.hosts.map { it.id }.toSet())
        assertTrue("PUT" in http.log)
    }

    @Test fun stoppingAndErasing() = runTest {
        val http = BookServer()
        val one = Device(this, http)
        val two = Device(this, http)
        one.store.touchHost(a, "書房", null)
        one.sync.create()
        run()
        two.sync.join(one.s.key!!)
        run()
        two.sync.stop()
        assertTrue(two.s.key == null && two.hosts.size == 1 && http.books.size == 1)
        two.sync.join(one.s.key!!)
        run()
        two.sync.erase()
        run()
        assertTrue(two.s.key == null && http.books.isEmpty())
        one.sync.sync()
        run()
        assertTrue(one.s.key == null && one.s.error == BookError.GONE && one.hosts.size == 1)
        assertNull(one.secure.map["pd.book"])
    }

    @Test fun problemsAreNamedAndChangeNothing() = runTest {
        val http = BookServer()
        val d = Device(this, http)
        d.store.touchHost(a, "書房", null)
        d.sync.join("nonsense")
        eq(BookError.BAD_KEY, d.s.error)
        d.sync.join(SyncKey.random().text)
        run()
        assertTrue(d.s.error == BookError.NOT_FOUND && d.s.key == null)
        d.sync.create()
        run()
        val key = d.s.key!!
        http.offline = true
        d.sync.sync()
        run()
        assertTrue(d.s.error == BookError.OFFLINE && d.s.key == key)
        http.offline = false
        for ((status, want) in listOf(403 to BookError.REFUSED, 429 to BookError.BUSY, 500 to BookError.BUSY)) {
            http.status = status
            d.sync.sync()
            run()
            eq(want, d.s.error)
        }
        http.status = null
        val id = http.books.keys.single()
        http.books[id] = 9 to ByteArray(100)
        d.sync.sync()
        run()
        assertTrue(d.s.error == BookError.DAMAGED && d.hosts.size == 1 && d.s.key == key)
        // It goes on after a restart.
        eq(key, BookSync(backgroundScope, d.store, http, { HOME }, d.clock).state.value.key)
    }

    @Test fun newComputersAppearWhileTheListIsShown() = runTest {
        val http = BookServer()
        val one = Device(this, http)
        val two = Device(this, http)
        one.store.touchHost(a, "書房", null)
        one.sync.create()
        run()
        two.sync.join(one.s.key!!)
        run()
        two.sync.watchList(true)
        run(10_000)
        assertTrue(two.hosts.size == 1 && !two.s.busy)
        one.store.touchHost(b, "客廳", null)
        run(2100)
        run(10_000)
        eq(setOf(a, b), two.hosts.map { it.id }.toSet())
        two.sync.watchList(false)
        one.store.touchHost("333333333", "三", null)
        run(60_000)
        eq(2, two.hosts.size)
    }

    @Test fun joiningKeepsTheNamesOfTheOthers() = runTest {
        val http = BookServer()
        val one = Device(this, http)
        val two = Device(this, http)
        one.store.touchHost(a, "書房", null)
        one.store.setAlias(a, "老家")
        one.store.setFavorite(a, true)
        one.sync.create()
        run(1000)
        // It has connected later, once by another address.
        two.store.touchHost(a, "書房", ServerAddress.parse("192.168.1.9"))
        two.store.setWake(a, wake)
        two.sync.join(one.s.key!!)
        run(5000)
        two.store.host(a)!!.let { assertTrue(it.alias == "老家" && it.favorite && it.server?.host == "192.168.1.9") }
        one.sync.sync()
        run(5000)
        one.store.host(a)!!.let { assertTrue(it.alias == "老家" && it.favorite && it.server == null) }
    }

    @Test fun aComputerWithTwoAddressesIsOne() = runTest {
        val http = BookServer()
        val one = Device(this, http)
        val two = Device(this, http)
        val lan = ServerAddress.parse("192.168.1.9")
        one.store.touchHost(a, "書房", null)
        one.sync.create()
        run()
        two.sync.join(one.s.key!!)
        run()
        two.store.touchHost(a, "書房", lan)
        run(100)
        two.store.setAlias(a, "老家")
        run(5000)
        two.store.host(a)!!.let { assertTrue(it.alias == "老家" && it.server == lan) }
        one.sync.sync()
        run(5000)
        one.store.host(a)!!.let { assertTrue(it.alias == "老家" && it.server == null) }
        // Both are of one mind now.
        http.log.clear()
        run(10_000)
        assertTrue(http.log.isEmpty())
        two.store.removeHost(a)
        run(5000)
        one.sync.sync()
        run(5000)
        assertTrue(one.hosts.isEmpty() && two.hosts.isEmpty())
    }

    @Test fun theLastEditWinsAlthoughAClockIsAhead() = runTest {
        val http = BookServer()
        val one = Device(this, http)
        val ahead = Device(this, http, aheadMs = 3_600_000)
        ahead.store.touchHost(a, "書房", null)
        ahead.store.touchHost(b, "客廳", null)
        ahead.sync.create()
        run()
        one.sync.join(ahead.s.key!!)
        run()
        one.store.setAlias(a, "老家")
        one.store.removeHost(b)
        run(2100)
        ahead.sync.sync()
        run()
        for (d in listOf(one, ahead)) assertTrue(d.store.host(a)!!.alias == "老家" && d.hosts.size == 1)
    }

    @Test fun aLongListStaysWhenItStops() = runTest {
        val one = Device(this, BookServer())
        one.sync.create()
        run()
        for (i in 0 until 30) one.store.touchHost("${100_000_000 + i}", "x", null)
        one.sync.stop()
        one.store.setAlias("100000000", "erster")
        eq(30, one.hosts.size)
    }

    private companion object {
        val HOME = ServerAddress.parse("https://desk.example.com")
    }
}
