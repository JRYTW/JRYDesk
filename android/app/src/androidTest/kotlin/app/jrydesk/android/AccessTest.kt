package app.jrydesk.android

import android.view.KeyEvent
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.uiautomator.By
import androidx.test.uiautomator.Until
import app.jrydesk.android.link.WebHttp
import app.jrydesk.android.system.PlainStore
import app.jrydesk.android.system.UpdateCenter
import app.jrydesk.android.system.UpdateState
import app.jrydesk.core.FileEntry
import app.jrydesk.core.FileKind
import app.jrydesk.core.PartSink
import app.jrydesk.core.Phase
import app.jrydesk.core.Plan
import app.jrydesk.core.Saved
import app.jrydesk.core.ServerAddress
import app.jrydesk.core.Source
import app.jrydesk.core.Transfer
import app.jrydesk.core.TransferError
import app.jrydesk.core.UpdateKey
import java.io.File
import org.json.JSONArray
import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Rule
import org.junit.Test
import org.junit.rules.TestWatcher
import org.junit.runner.Description
import org.junit.runner.RunWith

/** The ways in, what the person at the PC allows, and what needs a server. Started by live/run.mjs; skipped otherwise. */
private class Plain(private val into: File) : PartSink(File(into, ".part")) {
    override fun complete(rel: String, file: File) = check(file.renameTo(File(into, rel).also { it.parentFile!!.mkdirs() }))
    override fun mkdir(rel: String) {
        File(into, rel).mkdirs()
    }
    override fun finish() = Saved()
}

@RunWith(AndroidJUnit4::class)
class AccessTest {
    private val live by lazy { Live(Bridge.orSkip()) }
    private val pc get() = live.pc
    private val host get() = until("host", 20_000) { pc.call("ready") as JSONObject? }
    private val address get() = host.let { "${it.getString("id")}@10.0.2.2:${it.getInt("port")}" }

    @get:Rule
    val watcher = object : TestWatcher() {
        override fun failed(e: Throwable, description: Description) {
            live.evidence(description.methodName)
            println("LIVE ${description.methodName}: ${live.state} ${live.session.transfers.state.value.let { it.copy(listing = it.listing?.copy(entries = emptyList())) }}")
        }
        override fun finished(description: Description) = live.main { live.session.disconnect() }
    }

    @Before
    fun home() {
        Bridge.orSkip()
        live.launch()
        live.main {
            live.model.store.setPrefs { copy(helpSeen = true, server = null) }
            live.session.disconnect()
            live.model.store.hosts.value.forEach { live.model.store.removeHost(it.id) }
        }
        assertNotNull(host)
    }

    private fun main(js: String) = pc.eval("main", "jrydesk.$js")
    private fun open(to: String = address) {
        live.main { live.model.connect(to) }
        untilTrue("answer of the PC") { live.state.phase != Phase.CONNECTING }
    }

    private fun type(tag: String, text: String) {
        live.see(tag)!!.text = text
        Thread.sleep(200)
    }

    private fun connected() = untilTrue("connection", 20_000) { live.state.phase == Phase.CONNECTED && live.state.activeDisplay != null }

    // ----------------------------------------------------------------- login

    @Test
    fun wrongPasswordAndThenTheRightOne() {
        open()
        type("password", "wrong-one")
        live.tap("login")
        assertTrue(live.hasText("密碼不正確"))
        assertEquals(Phase.AUTH, live.state.phase)
        type("password", host.getString("password"))
        live.tap("login")
        connected()
    }

    @Test
    fun somebodyAtThePcAccepts() {
        open()
        live.tap("prompt")
        assertTrue(live.hasText("請在電腦上按「接受」"))
        // The button works only after a moment, so that nobody accepts by accident.
        untilTrue("question on the PC") { pc.eval("prompt", "!document.getElementById('no').disabled && document.visibilityState === 'visible'") == true }
        pc.eval("prompt", "document.getElementById('no').click()")
        assertTrue(live.hasText("對方拒絕了連線"))
        until("next question") { live.find(By.res("prompt"))?.takeIf { it.isEnabled } ?: live.find(By.res("retry")) }
        // Asking again at once is refused, for that is how one would wear somebody down.
        assertTrue(live.state.promptBlockedUntil > System.currentTimeMillis() || live.state.phase == Phase.AUTH || live.state.phase == Phase.ENDED)
    }

    @Test
    fun acceptedConnectionWorks() {
        open()
        live.tap("prompt")
        untilTrue("question on the PC") { pc.eval("prompt", "!document.getElementById('yes').disabled") == true }
        pc.eval("prompt", "document.getElementById('yes').click()")
        connected()
    }

    @Test
    fun trustedDeviceNeedsNoPasswordUntilRevoked() {
        assertEquals(null, main("setUnattended('unattended pass 1')"))
        try {
            open()
            type("password", "unattended pass 1")
            live.tap("trust")
            live.tap("login")
            connected()
            untilTrue("the trust of the PC") { live.state.toasts.any { "已信任此裝置" in it.text } }
            live.main { live.session.disconnect() }
            // From the list on the home screen, the way people do it.
            live.tap("host-${host.getString("id")}")
            connected()
            live.main { live.session.disconnect() }
            main("getState().then((s) => Promise.all(s.trusted.map((t) => jrydesk.revoke(t.deviceId))))")
            open()
            assertTrue(live.hasText("信任"))
            assertEquals(Phase.AUTH, live.state.phase)
        } finally {
            main("setUnattended('')")
        }
    }

    @Test
    fun twoSteps() {
        main("setUnattended('unattended pass 3')")
        val key = main("offerTwoFactor().then((o) => o.key)") as String
        val recovery = JSONArray(main("confirmTwoFactor('${pc.call("totp", "key" to key)}').then((c) => JSON.stringify(c))") as String)
        try {
            open()
            type("password", "unattended pass 3")
            live.tap("login")
            assertNotNull(live.see("code"))
            type("code", "000000")
            assertTrue(live.hasText("驗證碼"))
            untilTrue("second try") { live.state.phase == Phase.CODE && live.state.error != null }
            // Its own code has been used for switching it on, and each counts once.
            type("code", pc.call("totp", "key" to key, "step" to 1) as String)
            connected()

            live.main { live.session.disconnect() }
            open()
            type("password", "unattended pass 3")
            live.tap("login")
            live.tapText("使用復原碼")
            type("code", recovery.getString(0))
            live.tap("submit-code")
            connected()
        } finally {
            main("disableTwoFactor()")
            main("setUnattended('')")
        }
    }

    // ------------------------------------------------------- while connected

    /** Killed, not closed: only a trusted device can come back on its own then. */
    @Test
    fun theHostCrashes() {
        main("setUnattended('unattended pass 2')")
        try {
            open()
            type("password", "unattended pass 2")
            live.tap("trust")
            live.tap("login")
            connected()
            untilTrue("the PC keeping whom it trusts", 20_000) { pc.call("trusted") == 1 }
            pc.call("stop")
            untilTrue("the app noticing", 30_000) { live.state.phase == Phase.RECONNECTING }
            assertTrue(live.hasText("重新連線"))
            pc.call("start")
            untilTrue("connection without a password", 60_000) { live.state.phase == Phase.CONNECTED }
            // Keys count again once the notice in front of the picture has gone.
            untilTrue("the picture") { live.find(By.textContains("重新連線")) == null }
            val from = pc.mark()
            live.key(KeyEvent.KEYCODE_ESCAPE)
            pc.line(from, "INPUT ")
        } finally {
            pc.call("start")
            until("window") { main("getState().then((s) => s.hostId)") }
            main("setUnattended('')")
        }
    }

    @Test
    fun whatThePcTakesAway() {
        live.connect()
        val id = main("getState().then((s) => s.sessions[0].id)") as String
        fun allow(key: String, on: Boolean) = main("setSessionPermission('$id', '$key', $on)")

        live.tap("palm")
        live.tap("leaf-keyboard")
        assertNotNull(live.see("key-row"))
        allow("input", false)
        untilTrue("keyboard closed") { live.find(By.res("key-row")) == null }
        val from = pc.mark()
        live.key(KeyEvent.KEYCODE_ESCAPE)
        Fingers.tap(500f, 1200f)
        assertEquals(emptyList<String>(), live.settled(from).brief())
        allow("input", true)
        untilTrue("input again") { live.state.permissions.input }

        allow("files", false)
        untilTrue("no files") { !live.state.permissions.files }
        live.main { live.session.transfers.list("") }
        untilTrue("refusal") { live.session.transfers.state.value.listError == TransferError.DENIED }
        // It says so for some seconds.
        assertTrue(live.state.toasts.any { "PD-702" in it.text })
        live.panel()
        assertTrue(live.hasText("未開放"))
        allow("files", true)
        live.bare()

        main("disconnect('$id')")
        assertTrue(live.hasText("電腦端已中斷連線"))
        assertEquals(Phase.ENDED, live.state.phase)
    }

    // --------------------------------------------------------------- folders

    /** Through the chooser of the system, as nobody else can hand out a folder. */
    private fun chooseFolder(name: String) {
        val d = live.device
        val pkg = d.wait(Until.findObject(By.pkg(java.util.regex.Pattern.compile(".*documentsui"))), 8000)
        assertNotNull("chooser of the system", pkg)
        d.wait(Until.findObject(By.text(name)), 5000)?.click()
        Thread.sleep(1200)
        val use = d.wait(Until.findObject(By.text(java.util.regex.Pattern.compile("(?i)use this folder|使用這個資料夾"))), 5000)
        use.click()
        d.wait(Until.findObject(By.text(java.util.regex.Pattern.compile("(?i)allow|允許"))), 5000).click()
    }

    private fun finished(kind: Transfer.Kind, ms: Long = 60_000) = until("transfer", ms) {
        live.session.transfers.state.value.transfers.firstOrNull { it.kind == kind && it.folder != null }?.takeIf { !it.running }
    }

    @Test
    fun foldersBothWays() {
        live.connect()
        val name = "資料夾 & [1]"
        val sh = live.device
        for (d in listOf("DeskTest", "資料夾*")) sh.executeShellCommand("rm -rf /sdcard/DeskTest")
        sh.executeShellCommand("mkdir -p /sdcard/DeskTest")
        live.panel("檔案")
        val root = pc.folder
        live.main { live.session.transfers.list(root) }
        until("listing") { live.session.transfers.state.value.listing?.takeIf { l -> l.entries.any { it.name == name && it.kind == FileKind.DIR } } }
        live.tapText("下載資料夾 $name")
        chooseFolder("DeskTest")
        val down = finished(Transfer.Kind.DOWNLOAD)
        assertEquals("${down.error}", Transfer.State.FINISHED, down.state)
        val found = sh.executeShellCommand("find /sdcard/DeskTest -mindepth 1").trim().lines().map { it.removePrefix("/sdcard/DeskTest/") }.sorted()
        assertEquals(listOf(name, "$name/a.txt", "$name/內層", "$name/內層/empty", "$name/內層/圖 100%.dat", "$name/內層/空的").sorted(), found)

        // And back, into another folder of the PC.
        live.main { live.session.transfers.list("$root\\in") }
        until("listing of in") { live.session.transfers.state.value.takeIf { !it.loading && it.listing?.path?.endsWith("in") == true } }
        live.tapText("上傳資料夾")
        chooseFolder("DeskTest")
        val up = finished(Transfer.Kind.UPLOAD)
        assertEquals("${up.error}", Transfer.State.FINISHED, up.state)
        assertEquals(pc.stat("$name/內層/圖 100%.dat")!!.getString("sha"), pc.stat("in/DeskTest/$name/內層/圖 100%.dat")!!.getString("sha"))
        assertTrue(pc.stat("in/DeskTest/$name/內層/空的")!!.getBoolean("dir"))
        assertEquals(0, pc.stat("in/DeskTest/$name/內層/empty")!!.getInt("size"))
    }

    /** 300 small files to the PC and back again, every byte compared. */
    @Test
    fun manySmallFiles() {
        live.connect()
        val dir = File(live.instrumentation.targetContext.cacheDir, "many").apply { deleteRecursively() }
        fun content(i: Int) = ByteArray(1000 + i * 37) { (it * 31 + i).toByte() }
        for (i in 0 until 300) File(dir, "d${i % 7}/f$i.bin").run {
            parentFile!!.mkdirs()
            writeBytes(content(i))
        }
        fun source(file: File) = Source(file.relativeTo(dir.parentFile!!).invariantSeparatorsPath, if (file.isDirectory) 0 else file.length(), file.isDirectory) { file.inputStream() }
        val sources = dir.walkTopDown().map(::source).toList()
        val root = pc.folder
        var from = System.currentTimeMillis()
        live.main { live.session.transfers.uploadFolder("many", sources, "$root\\in") }
        val up = finished(Transfer.Kind.UPLOAD, 120_000)
        assertEquals("${up.error}", Transfer.State.FINISHED, up.state)
        println("LIVE 300 files to the PC: ${System.currentTimeMillis() - from} ms")
        assertEquals(File(dir, "d6/f293.bin").length().toInt(), pc.stat("in/many/d6/f293.bin")!!.getInt("size"))

        fun download(name: String): File {
            val into = File(dir.parentFile, name).apply { deleteRecursively() }
            live.main { live.session.transfers.download(FileEntry("many", "$root\\in\\many", FileKind.DIR, 0, 0.0)) { Plain(into) } }
            return into
        }
        fun same(into: File) {
            for (i in 0 until 300) assertTrue("f$i", content(i).contentEquals(File(into, "d${i % 7}/f$i.bin").readBytes()))
            assertEquals(300, into.walkTopDown().count { it.isFile })
        }
        from = System.currentTimeMillis()
        val into = download("back")
        val down = finished(Transfer.Kind.DOWNLOAD, 120_000)
        assertEquals("${down.error}", Transfer.State.FINISHED, down.state)
        println("LIVE 300 files from the PC: ${System.currentTimeMillis() - from} ms")
        same(into)

        dir.deleteRecursively()
    }

    // ---------------------------------------------------------- with a server

    private fun online(port: Int): String {
        main("setServer('internet', 'http://127.0.0.1:$port')")
        until("the PC on the server", 20_000) { (main("getState().then((s) => s.status)") as String).takeIf { it == "online" } }
        return main("getState().then((s) => s.hostId)") as String
    }

    @Test
    fun serverAddressBookAndWaking() {
        val port = pc.call("server") as Int
        val server = ServerAddress.parse("http://10.0.2.2:$port")
        val id = online(port)
        try {
            live.main { live.model.setServer(server) }
            untilTrue("server") { live.model.serverStatus.value == ServerStatus.ONLINE }
            // Only the digits, as printed on the PC.
            open(id)
            type("password", main("getState().then((s) => s.password)") as String)
            live.tap("login")
            connected()
            untilTrue("what waking needs") { live.model.store.host(id)?.wake != null }
            live.main { live.session.disconnect() }

            // The list of the phone goes to the PC, and the other way round.
            live.main { live.model.store.setAlias(id, "工作室") }
            live.main { live.model.book.create() }
            untilTrue("book") { live.model.book.state.value.let { it.key != null && !it.busy && it.at > 0 } }
            assertEquals(null, live.model.book.state.value.error)
            assertEquals(null, main("joinBook('${live.model.book.state.value.key}')"))
            untilTrue("name on the PC") { main("getState().then((s) => s.desks.map((d) => d.alias).join())").toString().contains("工作室") }
            main("getState().then((s) => jrydesk.editDesk(s.desks[0].key, { alias: '改過的名字', favorite: true }))")
            Thread.sleep(3500)
            live.main { live.model.book.sync() }
            untilTrue("name of the PC") { live.model.store.host(id)?.let { it.alias == "改過的名字" && it.favorite } == true }

            // Asleep: nobody but a neighbour can wake it.
            pc.call("neighbour")
            pc.call("stop")
            open(id)
            assertTrue(live.hasText("找不到這台電腦"))
            val from = pc.mark()
            live.tapText("喚醒這台電腦")
            assertTrue(live.hasText("正在喚醒電腦"))
            pc.line(from, "NEIGHBOUR ")
            untilTrue("the PC answering", 60_000) { live.state.phase == Phase.AUTH || live.state.phase == Phase.CONNECTED }

            live.main { live.model.book.erase() }
            untilTrue("book erased") { live.model.book.state.value.let { it.key == null && !it.busy } }
        } finally {
            pc.call("start")
            untilTrue("window", 20_000) { runCatching { pc.eval("main", "typeof jrydesk") }.getOrNull() == "object" }
            main("setServer('lan', '')")
            live.main { live.model.setServer(null) }
        }
    }

    /** The free plan, the way out of it, and who is online: with the server and the host of this repository. */
    @Test
    fun theFreePlanEndsAndALicenceLiftsIt() {
        val port = pc.call("server") as Int
        pc.call("restart", "ms" to 75_000)
        untilTrue("window", 20_000) { runCatching { pc.eval("main", "typeof jrydesk") }.getOrNull() == "object" }
        val id = online(port)
        fun login() {
            untilTrue("question for the password", 10_000) { live.state.phase == Phase.AUTH }
            type("password", main("getState().then((s) => s.password)") as String)
            live.tap("login")
            connected()
        }
        try {
            live.main { live.model.setServer(ServerAddress.parse("http://10.0.2.2:$port")) }
            untilTrue("account of the server") { live.model.account.state.value.info != null }
            open(id)
            login()
            untilTrue("the limit") { live.state.limitUntil != null }
            untilTrue("the last minute", 30_000) { live.state.toasts.any { it.text == "連線在 1 分鐘後結束" } }
            untilTrue("the end", 90_000) { live.state.phase == Phase.ENDED }
            assertTrue(live.hasText("PD-312"))
            live.tap("enter-licence")
            type("licence", pc.call("licence", "plan" to "paid") as String)
            live.tap("licence-go")
            untilTrue("the licence", 10_000) { live.model.account.state.value.me?.plan == Plan.PAID }
            live.tap("sheet-close")
            live.tap("retry")
            login()
            Thread.sleep(3000)
            assertNull(live.state.limitUntil)

            live.main { live.session.disconnect() }
            untilTrue("online", 10_000) { live.model.presence.state.value[id] == true }
            live.tap("unlock-done")
            untilTrue("the word 上線") { live.hasText("上線") }
            pc.call("stop")
            untilTrue("offline", 40_000) { live.model.presence.state.value[id] == false }
            untilTrue("the word 離線") { live.hasText("離線") }
        } finally {
            live.main { live.model.account.removeLicence() }
            untilTrue("no licence") { !live.model.account.state.value.busy }
            assertNull(live.model.account.state.value.me)
            pc.call("restart")
            untilTrue("window", 20_000) { runCatching { pc.eval("main", "typeof jrydesk") }.getOrNull() == "object" }
            main("setServer('lan', '')")
            live.main { live.model.setServer(null) }
        }
    }

    @Test
    fun updatesAreChecked() {
        val server = ServerAddress.parse("http://10.0.2.2:${pc.call("server")}")
        live.main { live.model.setServer(server) }
        val key = pc.call("publish", "version" to "99.0.0") as String
        val center = live.main { UpdateCenter(live.instrumentation.targetContext, live.model.scope, live.model.store, PlainStore(live.instrumentation.targetContext), WebHttp, UpdateKey.parse(key), server, folder = "") }
        fun checked(): UpdateState {
            live.main { center.check() }
            return until("answer") { center.state.value.takeIf { it != UpdateState.Checking } }
        }
        fun installed(): String {
            val release = checked().let { it as? UpdateState.Available ?: error((it as? UpdateState.Failed)?.text ?: "$it") }.release
            live.main { center.install(release) }
            return until("end", 20_000) { center.state.value as? UpdateState.Available }.problem
        }
        assertEquals("99.0.0", checked().let { (it as? UpdateState.Available)?.release?.version ?: it.toString() })
        // Not a program at all, but correctly signed: the system says no.
        assertTrue(installed().isNotEmpty())
        pc.call("publish", "version" to "99.0.0", "spoil" to "apk")
        assertTrue(installed().contains("PD-845"))
        pc.call("publish", "version" to "99.0.0", "spoil" to "signature")
        assertTrue((checked() as UpdateState.Failed).text.contains("簽章不正確"))
        pc.call("publish", "version" to AppInfo.VERSION)
        assertEquals(UpdateState.Current, checked())
        live.main { live.model.setServer(null) }
    }
}
