package app.jrydesk.core

import java.io.File
import java.io.IOException
import java.net.URI
import kotlinx.coroutines.test.TestScope
import kotlinx.coroutines.test.runTest
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

private val HOME = ServerAddress.parse("https://desk.example.com")

class AccountVectorsTest {
    private val v = Fixtures.vectors("v3.json")
    private val a = v["account"] as Json.Obj

    @Test fun signsInLikeTheOthers() {
        eq(a["challenge"].text, SignIn.challengeOf(a["verifier"].text))
        eq(a["url"].text, SignIn(HOME.origin, a["verifier"].text, a["state"].text, 0).url)
        eq(a["code"].text, SignInAnswer.code(a["back"].text, a["state"].text))
        for (l in a["licences"].items) eq((l.items[1] as? Json.Str)?.value, LicenceCode.normalize(l.items[0].text), l.stringify())
        eq("ABCDE-FGHJK-MNPQR-STUVW", LicenceCode.format("ABCDEFGHJKMNPQRSTUVW"))
        val p = v["presence"] as Json.Obj
        eq(p["proof"].text, DeskCrypto.presenceProof(p["key"].text))
    }

    @Test fun refusesAnswersNobodyAskedFor() {
        val (code, state) = a["code"].text to a["state"].text
        val good = "jrydesk://signin?code=$code&state=$state"
        for (end in listOf("", "#", "&v=1#", "#_=_")) eq(code, SignInAnswer.code(good + end, state))
        for (bad in listOf(
            "jrydesk://signin?code=$code&state=${state.dropLast(1)}B", "jrydesk://signin?code=$code", "jrydesk://signin?code=${code}A&state=$state",
            "jrydesk://signin?code=${code.dropLast(1)}!&state=$state", "https://signin?code=$code&state=$state", "jrydesk://signin.evil?code=$code&state=$state",
            "jrydesk://signin/x?code=$code&state=$state", "$good&code=$code", "$good&state=x", "$good\n", "jrydesk://signin?", "", "$good&x=%zz",
        )) assertNull(bad, SignInAnswer.code(bad, state))
        eq("cancelled", SignInAnswer.problem("jrydesk://signin?error=cancelled&state=$state", state))
        assertNull(SignInAnswer.problem("jrydesk://signin?error=cancelled&state=x", state))
    }

    @Test fun readsWhatTheServerSaysAboutThisDevice() {
        val badge = "B".repeat(30) + "." + "A".repeat(86)
        fun me(text: String) = Me.parse(Json.parse(text))
        val me = me(
            """{"account":{"id":"7","name":"Ann","email":"ann@example.com","picture":"data:image/png;base64,AAAA","plan":"paid","until":5},
            "licence":null,"plan":"someday","until":null,"owner":true,"badge":"$badge","book":"X","more":1}""",
        )!!
        assertTrue(me.owner && me.plan == Plan.FREE && me.account!!.plan == Plan.PAID && me.account.until == 5L && me.licence == null)
        eq(me, Me.parse(me.json))
        eq("", me("""{"account":{"id":"7","picture":"https://evil.example/x.png"},"badge":"$badge"}""")!!.account!!.picture)
        eq("", me("""{"account":{"id":"7","picture":"data:image/svg+xml;base64,AAAA"},"badge":"$badge"}""")!!.account!!.picture)
        assertNull(me("""{"badge":"$badge.x"}"""))
        assertNull(me("{}"))
    }
}

/** What the server of JRYDesk does with accounts and books, for one person and one licence code. */
private class AccountServer(private val test: TestScope) : Http {
    val books = BookServer()
    var status: Int? = null
    var offline = false
    var signIn = true
    val log = ArrayList<String>()
    val book = SyncKey.random().text
    /** pass → what it is good for. */
    val passes = HashMap<String, MutableSet<String>>()
    var challenge = ""
    val code = DeskCrypto.randomToken()
    var online = emptySet<String>()
    val asked = ArrayList<Pair<String, String>>()
    private var badges = 0
    /** What the television hears, one after the other; then nothing new. */
    val tvAnswers = ArrayDeque<HttpAnswer>()
    var tvCodes = 0

    fun tvSays(what: String, value: String, status: Int = 200) = tvAnswers.addLast(answer(status, obj(what to value)))

    private fun me(pass: String): Json {
        val has = passes.getValue(pass)
        badges++
        return obj(
            "account" to if ("account" in has) obj("id" to "7", "name" to "Ann", "email" to "ann@example.com", "picture" to "", "plan" to "free", "until" to Json.Null) else Json.Null,
            "licence" to if ("licence" in has) obj("hint" to "STUV", "plan" to "paid", "until" to 1_900_000_000_000) else Json.Null,
            "plan" to if ("licence" in has) "paid" else "free", "until" to Json.Null, "owner" to false,
            "badge" to "b$badges".padEnd(30, '_') + "." + "A".repeat(86), "book" to if ("account" in has) book else Json.Null,
        )
    }

    private fun answer(status: Int, body: Json? = null) = HttpAnswer(status, body?.stringify()?.toByteArray() ?: ByteArray(0))
    private fun problem(status: Int, name: String) = answer(status, obj("error" to name))

    override suspend fun request(method: String, url: String, headers: Map<String, String>, body: ByteArray?, maxBytes: Int, timeoutMs: Int): HttpAnswer {
        val path = URI(url).path
        if ("/api/book/" in path) return books.request(method, url, headers, body, maxBytes, timeoutMs)
        log += "$method ${path.removePrefix("/api/account")}"
        if (offline) throw IOException("offline")
        status?.let { return HttpAnswer(it, ByteArray(0)) }
        val pass = headers["Authorization"]?.removePrefix("Bearer ")
        val has = passes[pass]
        val o = body?.let { message(String(it)) }
        fun enter(what: String): HttpAnswer {
            assertTrue(o!!["device"].let { it as Json.Obj }["kind"] == Json.Str("android"))
            val p = pass?.takeIf { it in passes } ?: DeskCrypto.randomToken()
            passes.getOrPut(p) { HashSet() } += what
            return answer(200, obj("pass" to p, "me" to me(p)))
        }
        fun leave(what: String): HttpAnswer {
            has ?: return problem(401, "signed-out")
            has -= what
            if (has.isNotEmpty()) return answer(200, me(pass!!))
            passes -= pass!!
            return answer(204)
        }
        return when ("$method $path") {
            "GET /api/account/info" -> answer(200, obj("signIn" to signIn, "limits" to true))
            "POST /api/account/token" ->
                if (o!!["code"] != Json.Str(code) || SignIn.challengeOf(o["verifier"].text) != challenge) problem(400, "expired") else enter("account")
            "POST /api/account/tv" -> {
                challenge = o!!["challenge"].text
                answer(200, obj("code" to "BCDF234${2 + tvCodes++}", "ms" to 600_000))
            }
            "POST /api/account/tv/answer" -> tvAnswers.removeFirstOrNull() ?: answer(200, obj())
            "POST /api/account/licence" -> if (o!!["code"].text.startsWith("ABCDE")) enter("licence") else problem(404, "licence-unknown")
            "GET /api/account/me" -> if (has == null) problem(401, "signed-out") else answer(200, me(pass!!))
            "POST /api/account/signout" -> leave("account")
            "POST /api/account/confirm" -> answer(200, obj("ticket" to "proof"))
            "DELETE /api/account" -> if (o?.get("ticket") != Json.Str("proof")) problem(410, "expired") else if (o["email"] != Json.Str("me@example.com")) problem(400, "bad-request") else leave("account").let { answer(204) }
            "DELETE /api/account/licence" -> leave("licence")
            "GET /api/account/devices" -> answer(200, obj("devices" to listOf(
                obj("id" to "x".repeat(20), "name" to "書房", "kind" to "windows", "hostId" to "123456789", "online" to true, "seenAt" to 9, "current" to false),
                obj("id" to "y".repeat(20), "name" to "Pixel", "kind" to "android", "hostId" to Json.Null, "online" to false, "seenAt" to 5, "current" to true),
                obj("name" to "no id"),
            )))
            "DELETE /api/account/devices/gone" -> problem(404, "not-found")
            "POST /api/status" -> {
                val hosts = o!!["hosts"].objects.map { it["id"].text to it["proof"].text }
                asked += hosts
                answer(200, obj("online" to hosts.map { it.first }.filter { it in online }))
            }
            else -> answer(404)
        }
    }

    override suspend fun download(url: String, into: File, maxBytes: Long, progress: (Long) -> Unit) = error("not used")
}

class AccountCenterTest {
    private class Device(private val test: TestScope, val http: AccountServer, var home: ServerAddress? = HOME) {
        val clock = TestClock(test)
        val defaults = MemoryStore()
        val secure = MemoryStore()
        val store = Store(defaults, secure, clock)
        val book = BookSync(test.backgroundScope, store, http, { home }, clock)
        var badges = 0
        val center = make()
        val s get() = center.state.value

        fun make() = AccountCenter(test.backgroundScope, store, http, { home }, "Pixel", book, clock).apply { onBadge = { badges++ } }

        /** Through the browser, as far as this device sees it. */
        fun signIn(again: Boolean = false): String {
            val url = center.beginSignIn(again)!!
            http.challenge = Regex("challenge=([^&]+)").find(url)!!.groupValues[1]
            val state = Regex("state=([^&]+)").find(url)!!.groupValues[1]
            return "jrydesk://signin?code=${http.code}&state=$state"
        }
    }

    @Test fun aTelevisionIsSignedInOnAPhone() = runTest {
        val http = AccountServer(this)
        val d = Device(this, http)
        d.center.beginTv()
        run()
        eq(TvCode("BCDF-2342", "https://desk.example.com/tv?code=BCDF2342", "desk.example.com/tv"), d.s.tv)
        // Too old: another code takes its place without a word.
        http.tvSays("error", "expired", 410)
        testScheduler.advanceTimeBy(3100)
        run()
        eq("BCDF-2343", d.s.tv!!.code)
        http.tvSays("code", http.code)
        testScheduler.advanceTimeBy(6100)
        run()
        assertTrue(d.s.tv == null && d.s.me!!.account!!.name == "Ann" && d.s.error == null)

        val other = Device(this, http)
        other.center.beginTv()
        run()
        http.tvSays("error", "cancelled")
        testScheduler.advanceTimeBy(3100)
        run()
        assertTrue(other.s.tv == null && other.s.error == AccountError.CANCELLED && other.s.me == null)
        other.center.beginTv()
        run()
        other.center.endTv()
        run()
        assertTrue(other.s.tv == null && other.s.error == null)
    }

    @Test fun signsInAndSharesTheComputers() = runTest {
        val http = AccountServer(this)
        val d = Device(this, http)
        d.store.touchHost("111111111", "書房", null)
        assertFalse(d.s.visible)
        d.center.refresh()
        run()
        assertTrue(d.s.visible && d.s.info!!.signIn && d.s.me == null)
        assertTrue(d.center.finishSignIn(d.signIn()))
        run()
        assertTrue(d.s.me!!.account!!.name == "Ann" && d.s.error == null && !d.s.busy && d.badges == 1)
        eq(d.s.me!!.badge, d.center.badge)
        assertTrue(d.book.state.value.account && d.book.state.value.key == http.book && d.book.state.value.at > 0)
        // The secret stays where the tokens are, and is there after a restart.
        val pass = http.passes.keys.single()
        assertTrue(pass in d.secure.text && pass !in d.defaults.text)
        eq(d.s.me, d.make().state.value.me)
        assertTrue(d.make().state.value.visible)

        // A second device has a list of its own already, in a book of its own.
        val two = Device(this, http)
        two.store.touchHost("222222222", "客廳", null)
        two.book.create()
        run()
        two.center.finishSignIn(two.signIn())
        run()
        eq(setOf("111111111", "222222222"), two.store.hosts.value.map { it.id }.toSet())
        eq(http.book, two.book.state.value.key)

        // Signing out leaves the list.
        two.center.signOut()
        run()
        assertTrue(two.s.me == null && two.book.state.value.key == null && two.store.hosts.value.size == 2 && two.secure.map["pd.account"] == null)
        eq(1, http.passes.size)
        // The account's book was lost: it is written anew instead of stopping.
        http.books.books.clear()
        d.book.sync()
        run()
        assertTrue(d.book.state.value.error == null && http.books.books.size == 1)
    }

    @Test fun takesNoAnswerThatItDidNotAskFor() = runTest {
        val http = AccountServer(this)
        val d = Device(this, http)
        assertFalse(d.center.finishSignIn("jrydesk://signin?code=${http.code}&state=${"s".repeat(22)}"))
        val link = d.signIn()
        assertFalse(d.center.finishSignIn("jrydesk://signin?code=${http.code}&state=${"s".repeat(22)}"))
        assertTrue(http.log.isEmpty() && d.s.error == null)
        // Survives the end of the app, works once, and not for ever.
        assertTrue(d.make().finishSignIn(link))
        run()
        assertFalse(d.center.finishSignIn(link))
        val late = d.signIn()
        run(16 * 60_000)
        assertFalse(d.center.finishSignIn(late))
        // The person said no.
        val state = d.signIn().substringAfter("state=")
        assertTrue(d.center.finishSignIn("jrydesk://signin?error=cancelled&state=$state"))
        eq(AccountError.CANCELLED, d.s.error)
        // A code that another app has caught is worth nothing without the verifier.
        val caught = d.signIn()
        http.challenge = SignIn.challengeOf(DeskCrypto.randomToken())
        d.center.finishSignIn(caught)
        run()
        assertTrue(d.s.error == AccountError.EXPIRED && d.s.me == null)
    }

    @Test fun aLicenceWithoutAnAccount() = runTest {
        val http = AccountServer(this).apply { signIn = false }
        val d = Device(this, http)
        d.center.enterLicence("nope")
        assertTrue(d.s.error == AccountError.LICENCE_UNKNOWN && http.log.isEmpty())
        d.center.enterLicence("zzzzz-fghjk-mnpqr-stuvw")
        run()
        assertTrue(d.s.error == AccountError.LICENCE_UNKNOWN && d.s.me == null)
        d.center.enterLicence("abcde-fghjk-mnpqr-stuvw")
        run()
        assertTrue(d.s.me!!.plan == Plan.PAID && d.s.me!!.licence!!.hint == "STUV" && d.s.me!!.account == null && d.s.error == null)
        assertFalse(d.book.state.value.account)
        // The account comes to the same pass, and may leave alone.
        d.center.finishSignIn(d.signIn())
        run()
        assertTrue(http.passes.size == 1 && d.s.me!!.account != null && d.s.me!!.licence != null)
        d.center.deleteAccount("me@example.com")
        run()
        assertTrue(d.s.me!!.account != null && !d.s.sure && d.s.error == AccountError.EXPIRED)
        d.center.finishSignIn(d.signIn(again = true))
        run()
        assertTrue(d.s.me!!.account != null && d.s.sure && d.s.error == null)
        d.center.deleteAccount("you@example.com")
        run()
        assertTrue(d.s.me!!.account != null && d.s.sure && d.s.error == AccountError.BAD_REQUEST)
        d.center.deleteAccount("me@example.com")
        run()
        assertFalse(d.s.sure)
        assertTrue(d.s.me!!.account == null && d.s.me!!.licence != null && !d.book.state.value.account)
        d.center.removeLicence()
        run()
        assertTrue(d.s.me == null && http.passes.isEmpty())
    }

    @Test fun keepsWhatItKnowsWhileTheServerIsAway() = runTest {
        val http = AccountServer(this)
        val d = Device(this, http)
        d.center.finishSignIn(d.signIn())
        run()
        d.center.start()
        run()
        val badge = d.center.badge
        http.offline = true
        run(6 * 3600_000L + 100)
        assertTrue(d.s.me != null && d.s.error == null && d.center.badge == badge)
        d.center.signOut()
        run()
        assertTrue(d.s.error == AccountError.UNREACHABLE && d.s.me != null)
        http.offline = false
        run(6 * 3600_000L)
        assertNotEquals(badge, d.center.badge)
        // Another device has signed this one out.
        http.passes.clear()
        d.center.refresh()
        run()
        assertTrue(d.s.me == null && d.s.error == null && !d.book.state.value.account)
    }

    @Test fun anotherServerNeverSeesThePass() = runTest {
        val http = AccountServer(this)
        val d = Device(this, http)
        d.center.finishSignIn(d.signIn())
        run()
        http.status = 404
        d.home = ServerAddress.parse("https://other.example.com")
        d.center.serverChanged()
        run()
        assertTrue(!d.s.visible && d.center.badge == null)
        eq("GET /info", http.log.last())
        http.status = null
        d.home = HOME
        d.center.serverChanged()
        run()
        assertTrue(d.s.visible && d.s.me != null)
    }

    @Test fun listsTheDevices() = runTest {
        val http = AccountServer(this)
        val d = Device(this, http)
        d.center.finishSignIn(d.signIn())
        run()
        d.center.loadDevices()
        run()
        eq(listOf("Pixel", "書房"), d.s.devices!!.map { it.name })
        assertTrue(d.s.devices!!.let { it[0].current && it[1].hostId == "123456789" && it[1].kind == DeviceKind.WINDOWS })
        d.center.removeDevice("gone")
        run()
        assertTrue(d.s.error == null && "DELETE /devices/gone" in http.log)
    }

    // -------------------------------------------------------------- presence

    @Test fun asksWhoIsOnline() = runTest {
        val http = AccountServer(this)
        val store = Store(MemoryStore(), MemoryStore(), TestClock(this))
        val watch = PresenceWatch(backgroundScope, store, http, { HOME }, TestClock(this))
        val keys = List(2) { DeskCrypto.randomToken() }
        for ((i, k) in keys.withIndex()) {
            store.touchHost("11111111${i + 1}", "PC", null)
            store.setPresence("11111111${i + 1}", k)
        }
        // One that only told how to wake it, in an older version, and one that nothing is known about.
        store.touchHost("222222222", "old", null)
        store.setWake("222222222", WakeInfo(listOf("00:11:22:33:44:55"), emptyList(), DeskCrypto.randomToken()))
        store.touchHost("333333333", "new", null)
        http.online = setOf("111111111", "999999999")
        watch.watch(true)
        run()
        eq(mapOf("111111111" to true, "111111112" to false), watch.state.value)
        assertTrue(("111111111" to DeskCrypto.presenceProof(keys[0])) in http.asked && http.asked.none { it.first == "333333333" })
        assertFalse(http.asked.any { it.second in keys })
        http.online = setOf("222222222")
        run(30_000)
        eq(mapOf("111111111" to false, "111111112" to false, "222222222" to true), watch.state.value)
        // Known at once when it becomes known here.
        store.setPresence("333333333", DeskCrypto.randomToken())
        run()
        eq(false, watch.state.value["333333333"])
        // The server is away: nobody knows, and it is left alone more and more.
        http.offline = true
        run(30_000)
        assertTrue(watch.state.value.isEmpty())
        val before = http.log.size
        run(300_000)
        assertTrue(http.log.size - before in 2..4)
        watch.watch(false)
        run(3_600_000)
        assertTrue(http.log.size - before in 2..4)
    }

    @Test fun thePresenceKeyTravelsWithTheBook() {
        val item = BookItem("111111111", "https://desk.example.com", "n", "", false, WakeInfo(listOf("00:11:22:33:44:55"), emptyList(), DeskCrypto.randomToken()), DeskCrypto.randomToken(), 5)
        eq(item, BookItem.parse(item.json))
        eq(listOf("hostId", "server", "name", "alias", "favorite", "wake", "presence", "editedAt"), item.json.fields.keys.toList())
        eq(null, BookItem.parse(Json.Obj(item.json.fields + ("presence" to Json.Str("short"))))!!.presence)
    }
}

class LimitTest {
    private val badge = "B".repeat(30) + "." + "A".repeat(86)
    private val all = Feature.entries.toSet()
    private fun SessionRig.left() = s.toasts.map { it.text }

    /** Time passes, and the computer answers. */
    private fun SessionRig.pass(pc: FakePeer, ms: Long) {
        var rest = ms
        while (rest > 0) {
            run(minOf(rest, 1000))
            rest -= 1000
            (pc.control.control.last { it is ControlFromClient.Ping } as ControlFromClient.Ping).let { pc.control.deliver(ControlFromHost.Pong(it.id)) }
        }
    }

    @Test fun showsThePlanAndSaysWhenTimeIsRunningOut() = session {
        c.badge = { badge }
        val pc = connected(features = all)
        run()
        assertTrue(ControlFromClient.Badge(badge) in pc.control.control)
        pc.control.deliver(ControlFromHost.Limit(30 * 60_000))
        eq(clock.now + 30 * 60_000, s.limitUntil)
        pass(pc, 24 * 60_000)
        assertTrue(left().isEmpty())
        pass(pc, 60_100)
        eq(listOf("連線在 5 分鐘後結束"), left())
        // Said again by the computer, it is no news.
        pc.control.deliver(ControlFromHost.Limit(4 * 60_000 + 50_000))
        pass(pc, 10_000)
        assertTrue(left().isEmpty())
        pass(pc, 3 * 60_000 + 40_100)
        eq(listOf("連線在 1 分鐘後結束"), left())
        pc.control.deliver(ControlFromHost.Bye(ByeReason.TIME_LIMIT))
        phase(Phase.ENDED)
        assertTrue(s.error == FailureCode.BYE_TIME_LIMIT && s.limitUntil == null && s.error!!.hint == "PD-311")
        run(60_000)
        eq(Phase.ENDED, s.phase)
    }

    @Test fun aPlanLiftsTheLimit() = session {
        val pc = connected(features = all)
        run()
        assertTrue(pc.control.control.none { it is ControlFromClient.Badge })
        pc.control.deliver(ControlFromHost.Limit(3 * 60_000 - 5000))
        run()
        eq(listOf("連線在 3 分鐘後結束"), left())
        c.badge = { badge }
        c.showBadge()
        assertTrue(ControlFromClient.Badge(badge) in pc.control.control)
        pc.control.deliver(ControlFromHost.Limit(null))
        assertTrue(s.limitUntil == null && left().isEmpty())
        pass(pc, 600_000)
        assertTrue(left().isEmpty())
    }

    @Test fun olderComputersHearNothingOfIt() = session {
        c.badge = { badge }
        val pc = connected(features = all - Feature.LIMIT)
        run()
        assertTrue(pc.control.control.none { it is ControlFromClient.Badge })
        val key = DeskCrypto.randomToken()
        pc.control.deliver(ControlFromHost.Presence(key))
        eq(key, Store(defaults, secure, clock).host(host.id)?.presence)
    }
}

class LookTest {
    @Test fun everyTextCanBeRead() {
        for (p in LookPalette.entries) for (dark in listOf(false, true)) for (high in listOf(false, true)) {
            val c = Look(palette = p, contrast = high).colors(dark)
            val need = if (high) 7.0 else 4.5
            val pairs = buildMap {
                for ((name, ground) in mapOf("background" to c.background, "surface" to c.surface, "raise" to c.raise, "tonal" to c.tonal)) {
                    put("ink on $name", c.ink to ground)
                    put("muted on $name", c.muted to ground)
                    put("accent on $name", c.accent to ground)
                }
                put("onAccent", c.onAccent to c.accent)
                put("onLive", c.onLive to c.live)
                put("onSun", c.onLive to c.sun)
                put("danger on surface", c.danger to c.surface)
                put("danger on its own", c.danger to c.dangerBackground)
                put("ink on danger", c.ink to c.dangerBackground)
                put("ink on warning", c.ink to c.warnBackground)
            }
            for ((name, pair) in pairs) {
                val got = LookColors.contrast(pair.first, pair.second)
                assertTrue("$p dark=$dark high=$high $name: %.2f".format(got), got >= need)
            }
        }
        eq(21.0, LookColors.contrast(0xFF000000, 0xFFFFFFFF))
    }

    @Test fun isRemembered() {
        val defaults = MemoryStore()
        val look = Look(Theme.DARK, LookPalette.PLUM, 130, contrast = true, calm = true, language = "ja")
        Store(defaults, MemoryStore()).setPrefs { copy(look = look, hardware = false, ball = false, updateOffered = "4.0.0") }
        Store(defaults, MemoryStore()).prefs.value.let { assertTrue(it.look == look && !it.hardware && !it.ball && it.updateOffered == "4.0.0") }
        eq(Look(), Look.parse(Json.parse("""{"theme":"neon","palette":5,"size":101,"contrast":1,"language":"tlh"}""")))
        eq(Look(), Look.parse(null))
    }

    @Test fun picksTheLanguage() {
        fun pick(vararg tags: String) = Language.pick("system", tags.toList())
        eq(Language.JA, Language.pick("ja", listOf("en-US")))
        eq(listOf(Language.HANT, Language.HANS, Language.HANS, Language.HANT, Language.EN, Language.JA, Language.EN, Language.EN),
            listOf(pick("zh-TW"), pick("zh-CN"), pick("zh-Hans-TW"), pick("zh-Hant-CN"), pick("en-GB"), pick("ja-JP"), pick("fr"), pick("fr", "en")))
        try {
            Texts.words = { Language.words("""{"還有 {n} 個":"{n} more","x":5}""") }
            eq("3 more", t("還有 {n} 個", "n" to 3))
            eq("{n} more", t("還有 {n} 個", "m" to 3))
            eq("沒有", t("沒有"))
        } finally {
            Texts.words = { emptyMap() }
        }
    }
}
