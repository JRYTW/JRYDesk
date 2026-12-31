package app.jrydesk.android

import android.content.Intent
import android.graphics.Bitmap
import android.graphics.Color
import android.media.MediaExtractor
import android.media.MediaFormat
import android.media.MediaMetadataRetriever
import android.net.Uri
import android.util.Base64
import android.view.KeyEvent
import android.widget.EditText
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.uiautomator.By
import app.jrydesk.android.Fingers.Path
import app.jrydesk.core.ClipState
import app.jrydesk.core.FileEntry
import app.jrydesk.core.Phase
import app.jrydesk.core.PointerMode
import app.jrydesk.core.QualityPreset
import app.jrydesk.core.Transfer
import app.jrydesk.core.TunnelRule
import java.io.ByteArrayOutputStream
import java.io.File
import java.net.URL
import java.security.MessageDigest
import kotlin.math.abs
import kotlinx.coroutines.runBlocking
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
import kotlin.concurrent.thread

/** Every gesture, key and feature against a real host. Started by live/run.mjs; skipped otherwise. */
@RunWith(AndroidJUnit4::class)
class LiveTest {
    private val live by lazy { Live(Bridge.orSkip()) }
    private val pc get() = live.pc
    private val app get() = live.instrumentation.targetContext
    private val width get() = live.device.displayWidth.toFloat()
    private val height get() = live.device.displayHeight.toFloat()

    /** Into the log, where a failure can be understood. */
    @get:Rule
    val watcher = object : TestWatcher() {
        override fun failed(e: Throwable, description: Description) {
            live.evidence(description.methodName)
            println("LIVE ${description.methodName}: ${live.state} ${live.session.transfers.state.value.transfers}")
        }
    }

    @Before
    fun connected() {
        Bridge.orSkip()
        live.connect()
    }

    /** Where a pixel of the first display is on the phone held upright: as wide as the screen, in the middle of its height. */
    private fun at(px: Int, py: Int) = px * width / 1920 to height / 2 + (py - 540) * width / 1920

    private fun wholePicture() = Fingers.play(Path(400f to 1200f, 520f to 1200f), Path(680f to 1200f, 560f to 1200f), ms = 250)

    // --------------------------------------------------------------- fingers

    @Test
    fun theOtherModeCountsAtOnce() = repeat(4) { for (m in listOf(PointerMode.TOUCH, PointerMode.TRACKPAD)) live.mode(m) }

    @Test
    fun touchModeActsWhereTheFingerIs() {
        live.mode(PointerMode.TOUCH)
        wholePicture()
        // From somewhere else, as a cursor that is there already is not moved.
        at(1200, 800).let { (x, y) -> Fingers.tap(x, y) }
        Thread.sleep(500)
        val (x, y) = at(600, 300)
        var from = pc.mark()
        Fingers.tap(x, y)
        Thread.sleep(500)
        var got = live.settled(from).brief()
        assertEquals(listOf("left down", "left up"), got.withoutMoves())
        near(600, 300, got.first { it.startsWith("move") })

        from = pc.mark()
        Fingers.tap(x, y)
        Fingers.tap(x, y, gap = 90)
        assertEquals(listOf("left down", "left up", "left down", "left up"), live.settled(from).brief().withoutMoves())

        Thread.sleep(500)
        from = pc.mark()
        Fingers.play(Path(x to y), pause = 750)
        got = live.settled(from).brief()
        assertEquals(listOf("right down", "right up"), got.withoutMoves())

        Thread.sleep(500)
        from = pc.mark()
        Fingers.tap(x, y)
        Fingers.play(Path(x to y, at(900, 500)), rest = 60, ms = 900, gap = 90)
        got = live.settled(from).brief()
        assertEquals("one press, held along the way: $got", "left up", got.last())
        val drag = got.drop(got.lastIndexOf("left down") + 1).dropLast(1)
        assertTrue("moves while pressed: $got", drag.size > 3 && drag.all { it.startsWith("move") })
        near(900, 500, drag.last())
    }

    private fun near(px: Int, py: Int, move: String) {
        val (x, y) = move.removePrefix("move ").split(',').map(String::toInt)
        assertTrue("$move is not at $px,$py", abs(x - px) <= 3 && abs(y - py) <= 3)
    }

    @Test
    fun trackpadMovesFromWhereTheCursorIs() {
        live.mode(PointerMode.TOUCH)
        wholePicture()
        at(960, 540).let { (x, y) -> Fingers.tap(x, y) }
        Thread.sleep(500)
        live.mode(PointerMode.TRACKPAD)
        // The host tells where the mouse of the PC is, and in a dry run that is anywhere: away from the edges first.
        repeat(3) { Fingers.play(Path(900f to 900f, 300f to 1300f), ms = 300) }
        Thread.sleep(700)
        var from = pc.mark()
        // Slowly to and fro: the way there is made of steps, and the finger is nowhere near the cursor.
        Fingers.play(Path(500f to 1900f, 700f to 1800f), ms = 500)
        val moves = live.settled(from).filter { it.getString("t") == "move" }
        assertTrue("several steps", moves.size > 5)
        assertTrue("to the right and up: ${moves.map { it.brief() }}", moves.last().getInt("px") > moves.first().getInt("px") && moves.last().getInt("py") < moves.first().getInt("py"))
        val place = moves.last().brief()

        from = pc.mark()
        Fingers.tap(300f, 2000f)
        Thread.sleep(400)
        val tap = live.settled(from).brief()
        assertEquals(listOf("left down", "left up"), tap.withoutMoves())
        assertTrue("the click stays there: $tap", tap.all { !it.startsWith("move") || it == place })

        from = pc.mark()
        Fingers.play(Path(300f to 2000f), pause = 750)
        assertEquals(listOf("right down", "right up"), live.settled(from).brief().withoutMoves())
    }

    /** The pictures show it: a ring ahead of the pointer, or none. */
    @Test
    fun theRingCanBeSwitchedOff() {
        live.mode(PointerMode.TRACKPAD)
        fun aim() = live.model.store.prefs.value.aim
        for (on in listOf(true, false)) {
            if (aim() != on) {
                live.panel("游標圓環")
                untilTrue("the switch") { aim() == on }
                live.evidence("ring-panel")
                live.bare()
            }
            val finger = thread { Fingers.play(Path(300f to 1500f, 600f to 1700f, 800f to 1500f), ms = 2400) }
            Thread.sleep(1300)
            live.evidence("ring-$on")
            finger.join()
        }
        live.main { live.model.store.setPrefs { copy(aim = true) } }
    }

    @Test
    fun threeFingersScrollAndClickTheMiddle() {
        live.mode(PointerMode.TRACKPAD)
        var from = pc.mark()
        Fingers.play(Path(300f to 1600f, 300f to 1000f), Path(480f to 1580f, 480f to 980f), Path(660f to 1600f, 660f to 1000f), ms = 350)
        val wheel = live.settled(from).filter { it.getString("t") != "move" }
        assertTrue("only the wheel: ${wheel.brief()}", wheel.isNotEmpty() && wheel.all { it.getString("t") == "wheel" && it.getString("axis") == "y" })
        // Fingers going up move the page up, which is a wheel turned towards the user.
        assertTrue("downwards: ${wheel.brief()}", wheel.sumOf { it.getInt("delta") } < -100)

        from = pc.mark()
        Fingers.tap(300f, 1500f, 3)
        assertEquals(listOf("middle down", "middle up"), live.settled(from).brief().withoutMoves())
    }

    @Test
    fun twoFingersOnlyChangeThePicture() {
        live.mode(PointerMode.TOUCH)
        wholePicture()
        var from = pc.mark()
        val (x, y) = at(960, 540)
        Fingers.play(Path(x - 90 to y, x - 380 to y), Path(x + 90 to y, x + 380 to y), ms = 400)
        assertEquals(emptyList<String>(), live.settled(from).brief())
        // The same place on the glass is now another one on the PC, nearer to the middle.
        from = pc.mark()
        val (cx, cy) = at(300, 540)
        Fingers.tap(cx, cy)
        val move = live.settled(from).brief().first { it.startsWith("move") }
        val px = move.removePrefix("move ").substringBefore(',').toInt()
        assertTrue("enlarged, 300 is now $px", px in 500..900)
        wholePicture()
        Fingers.play(Path(400f to 1200f, 520f to 1200f), Path(680f to 1200f, 560f to 1200f), ms = 250)
    }

    @Test
    fun sweepFromTheEdgeOpensTheFan() {
        live.mode(PointerMode.TOUCH)
        for ((start, end) in listOf(width - 3 to width - 400, 3f to 400f)) {
            live.bare()
            val from = pc.mark()
            Fingers.play(Path(start to 1100f, end to 1120f), ms = 180)
            assertNotNull("fan", live.see("leaf-disconnect"))
            assertEquals("nothing of it reaches the PC", emptyList<String>(), live.settled(from).brief().withoutMoves())
        }
        live.bare()
    }

    /** Down at the edge or on the palm, along to a leaf, and up there. */
    @Test
    fun oneSweepPicksALeaf() {
        fun center(tag: String) = (live.see(tag) ?: throw AssertionError("no $tag among ${live.shown()}")).visibleCenter.let { it.x.toFloat() to it.y.toFloat() }
        live.bare()
        val palm = center("palm")
        for (start in listOf(width - 3 to 1100f, palm)) {
            live.bare()
            val held = start == palm
            if (held) live.tap("palm") else Fingers.play(Path(start, width - 400 to 1120f), ms = 180)
            Thread.sleep(900)
            val leaf = center("leaf-keyboard")
            live.bare()
            val from = pc.mark()
            Fingers.play(Path(start, leaf, via = (start.first - 200 to start.second).takeIf { !held }), ms = 700, rest = if (held) 700 else 0, pause = 200)
            assertNotNull("keyboard from $start to $leaf", live.see("key-row"))
            assertEquals("nothing of it reaches the PC", emptyList<String>(), live.settled(from).brief().withoutMoves())
        }
        live.bare()
    }

    // ---------------------------------------------------------------- typing

    /** Runs the test with the keyboard that types what it is told, and brings back the one of the phone. */
    private fun withTestKeyboard(test: ((op: String, text: String, back: Int) -> Unit) -> Unit) {
        val before = live.device.executeShellCommand("settings get secure default_input_method").trim()
        live.device.executeShellCommand("ime enable ${TestKeyboard.ID}")
        live.device.executeShellCommand("ime set ${TestKeyboard.ID}")
        try {
            openKeyboard()
            Thread.sleep(700)
            test { op, text, back ->
                app.sendBroadcast(Intent(TestKeyboard.ACTION).putExtra("op", op).putExtra("text", text).putExtra("back", back))
                Thread.sleep(250)
            }
            live.bare()
        } finally {
            live.device.executeShellCommand("ime set $before")
        }
    }

    private fun openKeyboard() {
        live.bare()
        live.tap("palm")
        live.tap("leaf-keyboard")
        assertNotNull(live.see("key-row"))
    }

    /** What arrives from `job`. */
    private fun after(job: () -> Unit): List<String> {
        val from = pc.mark()
        job()
        return live.settled(from).brief()
    }

    private fun typed(from: Int) = pc.lines(from).lastOrNull { it.startsWith("FAKE_TEXT ") }?.let { JSONArray("[" + it.removePrefix("FAKE_TEXT ") + "]").getString(0) }

    /** Whoever uses keys leaves the touch mode of the system, which then looks for something to focus. */
    @Test
    fun theKeysStayClosedWithAHardwareKeyboard() {
        live.key(KeyEvent.KEYCODE_ESCAPE)
        live.main { app.let { (it.applicationContext as App).activity!!.recreate() } }
        Thread.sleep(1500)
        assertNotNull(live.see("palm", 10_000))
        assertNull(live.find(By.res("key-row")))
        openKeyboard()
        live.key(KeyEvent.KEYCODE_ESCAPE)
        live.tap("hide-keyboard")
        assertNull(live.find(By.res("key-row")))
    }

    /** What keyboards for Chinese do: symbols of the sounds, corrected and turned into characters only at the end. */
    @Test
    fun composedChineseArrivesOnce() = withTestKeyboard { type ->
        clearEditor()
        val from = pc.mark()
        for (step in listOf("ㄋ", "ㄋㄧ", "ㄋㄧˇ", "你", "你ㄏ", "你ㄏㄠ", "你ㄏㄠˇ", "你好")) type("compose", step, 0)
        assertEquals("nothing while composing", emptyList<String>(), live.settled(from).brief())
        type("finish", "", 0)
        assertEquals(listOf("text 你好"), live.settled(from).brief())
        type("commit", "，世界 🌴𠮷", 0)
        type("compose", "ㄅㄚ˙", 0)
        type("commit", "吧", 0)
        until("text on the PC") { typed(from).takeIf { it == "你好，世界 🌴𠮷吧" } }
        // Deleting goes back over it, one character at a time.
        type("delete", "1", 0)
        until("shorter text") { typed(from).takeIf { it == "你好，世界 🌴𠮷" } }
        // A correction of the last word in one step.
        type("commit", " teh", 0)
        type("replace", "the ", 3)
        until("corrected text") { typed(from).takeIf { it == "你好，世界 🌴𠮷 the " } }
        type("commit", "\n", 0)
        assertEquals("Enter up", live.settled(from).brief().last())
    }

    private fun clearEditor() {
        live.main { live.session.input.combo(listOf("ControlLeft", "KeyA")) }
        live.main { live.session.input.combo(listOf("Backspace")) }
        live.settled(pc.mark())
    }

    @Test
    fun keysAboveTheKeyboard() = withTestKeyboard { type ->
        assertEquals(listOf("Escape down", "Escape up"), after { live.tap("key-Escape") })
        assertEquals(listOf("Tab down", "Tab up"), after { live.tap("key-Tab") })
        assertEquals(listOf("ArrowLeft down", "ArrowLeft up"), after { live.tap("key-ArrowLeft") })
        // A modifier waits for the next key, whether that comes from the row or from the keyboard.
        assertEquals(listOf("ControlLeft down", "ShiftLeft down", "Escape down", "Escape up", "ShiftLeft up", "ControlLeft up"), after {
            live.tap("key-Ctrl")
            live.tap("key-Shift")
            live.tap("key-Escape")
        })
        assertEquals(listOf("ControlLeft down", "KeyC down", "KeyC up", "ControlLeft up", "text c"), after {
            live.tap("key-Ctrl")
            type("commit", "c", 0)
            type("commit", "c", 0)
        })
    }

    @Test
    fun keyboardOfThePhoneAsHardware() {
        live.bare()
        val from = pc.mark()
        live.key(KeyEvent.KEYCODE_A)
        live.key(KeyEvent.KEYCODE_DPAD_UP)
        live.key(KeyEvent.KEYCODE_F5)
        live.key(KeyEvent.KEYCODE_FORWARD_DEL)
        // Keys as they are, for shortcuts and games.
        assertEquals(listOf("KeyA down", "KeyA up", "ArrowUp down", "ArrowUp up", "F5 down", "F5 up", "Delete down", "Delete up"), live.settled(from).brief())
        openKeyboard()
        // While writing, letters go as text, so that the layout of this keyboard counts and not that of the PC.
        assertEquals(listOf("text a", "ArrowUp down", "ArrowUp up", "KeyC down", "KeyC up"), after {
            live.key(KeyEvent.KEYCODE_A)
            // Letters come through the input method and other keys do not, so Android itself mixes them up within some milliseconds.
            Thread.sleep(500)
            live.key(KeyEvent.KEYCODE_DPAD_UP)
            live.key(KeyEvent.KEYCODE_C, KeyEvent.META_CTRL_ON or KeyEvent.META_CTRL_LEFT_ON)
        })
        // No key overtakes the letter before it, not even one that arrives in the same moment.
        assertEquals(List(3) { listOf("text b", "ArrowUp down", "ArrowUp up") }.flatten(), after {
            live.main {
                val activity = (app.applicationContext as App).activity!!
                repeat(3) {
                    (activity.currentFocus as EditText).append("b")
                    for (a in listOf(KeyEvent.ACTION_DOWN, KeyEvent.ACTION_UP)) activity.dispatchKeyEvent(KeyEvent(a, KeyEvent.KEYCODE_DPAD_UP))
                }
            }
        })
    }

    // --------------------------------------------------------------- actions

    @Test
    fun everyShortcut() {
        val wanted = mapOf(
            "複製" to "ControlLeft KeyC", "貼上" to "ControlLeft KeyV", "剪下" to "ControlLeft KeyX", "復原" to "ControlLeft KeyZ", "全選" to "ControlLeft KeyA",
            "開始功能表" to "MetaLeft", "切換視窗" to "AltLeft Tab", "顯示桌面" to "MetaLeft KeyD", "檔案總管" to "MetaLeft KeyE",
            "工作管理員" to "ControlLeft ShiftLeft Escape", "關閉視窗" to "AltLeft F4", "截圖" to "MetaLeft PrintScreen", "工作檢視" to "MetaLeft Tab",
        )
        for ((label, codes) in wanted) {
            live.panel("動作")
            val from = pc.mark()
            live.tap("combo-$label")
            val keys = codes.split(' ')
            assertEquals(label, keys.map { "$it down" } + keys.reversed().map { "$it up" }, live.settled(from).brief())
        }
    }

    @Test
    fun powerAsksFirst() {
        for (action in listOf("lock", "sleep", "restart", "shutdown")) {
            live.panel("動作")
            val from = pc.mark()
            live.tap("power-$action")
            assertNotNull(live.see("confirm-power"))
            assertTrue("nothing before the answer", pc.lines(from).none { it.startsWith("SYSTEM") })
            live.tap("power-go")
            assertEquals("SYSTEM {\"action\":\"$action\"}", pc.line(from, "SYSTEM"))
        }
    }

    // --------------------------------------------------------------- picture

    @Test
    fun otherDisplay() {
        live.mode(PointerMode.TOUCH)
        val second = live.state.displays[1]
        try {
            live.panel("螢幕")
            live.tapText(second.name)
            untilTrue("other display") { live.state.activeDisplayId == second.id }
            untilTrue("its picture", 15_000) { runBlocking { live.session.stats() }?.width == second.width }
            live.bare()
            val from = pc.mark()
            Fingers.tap(width / 2, height / 2)
            val move = live.settled(from).brief().first { it.startsWith("move") }
            near(1920 + 640, 512, move)
        } finally {
            live.main { live.session.setDisplay(live.state.displays[0].id) }
            untilTrue("first display") { live.state.activeDisplayId == live.state.displays[0].id }
        }
    }

    @Test
    fun everyQuality() {
        live.panel("畫質")
        for ((name, preset) in listOf("流暢" to QualityPreset.SMOOTH, "清晰" to QualityPreset.SHARP, "平衡" to QualityPreset.BALANCED, "自動" to QualityPreset.AUTO)) {
            live.tapText(name)
            untilTrue(name) { live.state.quality == preset }
            if (preset == QualityPreset.SMOOTH) untilTrue("smaller picture", 15_000) { (runBlocking { live.session.stats() }?.width ?: 9999) < 1920 }
        }
        untilTrue("whole picture", 15_000) { runBlocking { live.session.stats() }?.width == 1920 }
        // The computer that runs the emulator may be busy for a while.
        untilTrue("steady picture", 20_000) { (runBlocking { live.session.stats() }?.fps ?: 0.0) > 10 }
    }

    /** The made-up desktop is drawn in colours that are known. */
    @Test
    fun thePictureIsTheOneOfThePc() {
        wholePicture()
        Thread.sleep(300)
        val shot = live.instrumentation.uiAutomation.takeScreenshot()!!.copy(Bitmap.Config.ARGB_8888, false)
        // White paper of the editor; the taskbar is dark.
        val (x, y) = at(1700, 450)
        val white = shot.getPixel(x.toInt(), y.toInt())
        assertTrue("white, not ${Integer.toHexString(white)}", Color.red(white) > 235 && Color.green(white) > 235 && Color.blue(white) > 235)
        val (bx, by) = at(300, 1065)
        assertTrue("dark taskbar", Color.luminance(shot.getPixel(bx.toInt(), by.toInt())) < 0.1f)
    }

    // -------------------------------------------------------------- transfer

    @Test
    fun clipboardText() {
        var from = pc.mark()
        live.main { live.session.sendClipboard("第一行\n第二行 ✂") }
        // Windows ends its lines with two characters.
        assertEquals("FAKE_CLIPBOARD ${JSONObject.quote("第一行\r\n第二行 ✂")}", pc.line(from, "FAKE_CLIPBOARD "))
        pc.call("copy", "text" to "從電腦複製的 text")
        untilTrue("text of the PC") { live.state.clipboard?.text == "從電腦複製的 text" }
        live.panel("剪貼簿")
        assertTrue(live.hasText("從電腦複製的 text"))
        from = pc.mark()
        pc.call("copy", "text" to "secret of a password manager", "private" to true)
        Thread.sleep(2000)
        assertEquals("從電腦複製的 text", live.state.clipboard?.text)
        assertTrue(pc.lines(from).isEmpty())
    }

    private fun png(color: Int): ByteArray {
        val b = Bitmap.createBitmap(320, 200, Bitmap.Config.ARGB_8888).apply { eraseColor(color) }
        return ByteArrayOutputStream().also { b.compress(Bitmap.CompressFormat.PNG, 100, it) }.toByteArray()
    }

    private fun shared(name: String, content: ByteArray): Uri {
        val f = File(app.cacheDir, "transfers/test/$name").apply { parentFile!!.mkdirs() }
        f.writeBytes(content)
        return live.model.files.share(f)
    }

    @Test
    fun clipboardPictures() {
        pc.call("copy", "image" to Base64.encodeToString(png(Color.MAGENTA), Base64.NO_WRAP))
        until("offer") { live.state.clip.offer?.takeIf { it.offer.kind.name == "IMAGE" } }
        live.main { live.model.fetchClip() }
        val file = until("picture of the PC", 15_000) { live.state.clip.offer?.takeIf { it.step == ClipState.Step.READY }?.saved?.file }
        val got = android.graphics.BitmapFactory.decodeFile(file.path)
        assertEquals(320 to Color.MAGENTA, got.width to got.getPixel(10, 10))
        untilTrue("on the clipboard of the phone") { live.main { live.model.clip.files.isNotEmpty() } }

        val from = pc.mark()
        val picture = shared("phone.png", png(Color.CYAN))
        live.main { live.model.sendToClipboard(listOf(picture)) }
        pc.line(from, "FAKE_CLIPBOARD_IMAGE ", 15_000)
    }

    @Test
    fun clipboardFiles() {
        pc.call("copy", "files" to JSONArray(listOf("會議 紀錄 #1.txt")))
        until("offer") { live.state.clip.offer?.takeIf { it.offer.name.contains("會議") } }
        live.main { live.model.fetchClip() }
        val saved = until("file of the PC", 15_000) { live.state.clip.offer?.takeIf { it.step == ClipState.Step.READY }?.saved }
        assertEquals("第一行\r\nsecond line 🌴\r\n", String(app.contentResolver.openInputStream(live.model.files.uri(saved)!!)!!.readBytes()))

        val from = pc.mark()
        val files = listOf(shared("一.txt", "one".toByteArray()), shared("二.txt", "two!".toByteArray()))
        live.main { live.model.sendToClipboard(files) }
        val paths = JSONArray(pc.line(from, "FAKE_CLIPBOARD_FILES ", 15_000).removePrefix("FAKE_CLIPBOARD_FILES "))
        assertEquals(listOf(3, 4), List(2) { (pc.stat(paths.getString(it))!!).getInt("size") })
    }

    private fun list(path: String): List<FileEntry> {
        live.main { live.session.transfers.list(path) }
        return until("listing of $path") { live.session.transfers.state.value.takeIf { !it.loading && it.listing?.path == path } }.listing!!.entries
    }

    private fun done(ticketName: String, ms: Long = 60_000): Transfer = until("transfer of $ticketName", ms) {
        live.session.transfers.state.value.transfers.firstOrNull { it.name == ticketName }?.takeIf { !it.running }
    }.also { assertEquals("${it.error}", Transfer.State.FINISHED, it.state) }

    private fun sha(bytes: ByteArray) = MessageDigest.getInstance("SHA-256").digest(bytes).joinToString("") { "%02x".format(it) }

    @Test
    fun filesBothWays() {
        val root = pc.folder
        val big = list(root).first { it.name == "big.bin" }
        val t = System.currentTimeMillis()
        live.main { live.session.transfers.download(big, live.model.files::downloads) }
        val got = done("big.bin")
        val bytes = app.contentResolver.openInputStream(live.model.files.uri(got.saved!!)!!)!!.readBytes()
        println("LIVE 24 MB from the PC in ${System.currentTimeMillis() - t} ms")
        assertEquals(pc.stat("big.bin")!!.getString("sha"), sha(bytes))

        val up = shared("上傳 & 100%.bin", bytes.copyOf(5_000_001))
        val u = System.currentTimeMillis()
        live.main { live.model.upload(listOf(up), "$root\\in") }
        done("上傳 & 100%.bin")
        println("LIVE 5 MB to the PC in ${System.currentTimeMillis() - u} ms")
        assertEquals(sha(bytes.copyOf(5_000_001)), pc.stat("in/上傳 & 100%.bin")!!.getString("sha"))
        live.main { live.session.transfers.state.value.transfers.forEach { live.session.transfers.dismiss(it.id) } }
    }

    @Test
    fun theLineBreaksDuringADownload() {
        val big = list(pc.folder).first { it.name == "big.bin" }
        live.main { live.session.transfers.download(big, live.model.files::downloads) }
        until("part of it", 30_000) { live.session.transfers.state.value.transfers.first().takeIf { it.done > 1_000_000 } }
        live.device.executeShellCommand("svc wifi disable")
        live.device.executeShellCommand("svc data disable")
        try {
            untilTrue("the app noticing", 40_000) { live.state.phase == Phase.RECONNECTING }
            untilTrue("the download waiting") { live.session.transfers.state.value.transfers.first().let { it.state == Transfer.State.WAITING && it.done > 0 } }
            Thread.sleep(1500)
        } finally {
            live.device.executeShellCommand("svc wifi enable")
            live.device.executeShellCommand("svc data enable")
        }
        untilTrue("connection again", 60_000) { live.state.phase == Phase.CONNECTED }
        val got = done("big.bin", 90_000)
        assertEquals(pc.stat("big.bin")!!.getString("sha"), sha(app.contentResolver.openInputStream(live.model.files.uri(got.saved!!)!!)!!.readBytes()))
    }

    // --------------------------------------------------------------- the rest

    /** Any app can send a link, which must not end what is going on here. */
    @Test
    fun aLinkOfAnotherAppDoesNotEndTheSession() {
        app.startActivity(
            Intent(app, MainActivity::class.java).setAction(Intent.ACTION_SEND).setType("text/plain").addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
                .putExtra(Intent.EXTRA_TEXT, "http://10.0.2.2:9/#id=123456789"),
        )
        assertTrue(live.hasText("現在的連線會中斷"))
        val at = live.state.hostId
        live.tapText("取消")
        untilTrue("nothing asked") { live.model.invited.value == null }
        assertEquals(Phase.CONNECTED to at, live.state.phase to live.state.hostId)
        val from = pc.mark()
        live.key(KeyEvent.KEYCODE_ESCAPE)
        pc.line(from, "INPUT ")
    }

    /** Whoever sends the link chose the ID, so a name that the user gave must not stand beside another server. */
    @Test
    fun aLinkToAnotherServerDoesNotBorrowAName() {
        val id = live.state.hostId
        live.main { live.model.store.setAlias(id, "書房的電腦") }
        try {
            for ((server, own) in listOf(live.state.server!!.shortText to true, "10.0.2.2:9" to false)) {
                live.main { assertTrue(live.model.receive("http://$server/#id=$id")) }
                assertTrue(live.hasText("要連線到這台電腦嗎？"))
                assertEquals(own, live.hasText("「書房的電腦」", 1500))
                assertEquals(!own, live.hasText("在另一個伺服器", 1500))
                val from = pc.mark()
                live.key(KeyEvent.KEYCODE_A)
                assertEquals("the question has the keys", emptyList<String>(), live.settled(from).brief())
                live.tapText("取消")
                untilTrue("nothing asked") { live.model.invited.value == null }
            }
        } finally {
            live.main { live.model.store.setAlias(id, null) }
        }
    }

    @Test
    fun chat() {
        live.panel("聊天")
        live.see("message")!!.text = "哈囉 from Android"
        live.tap("send")
        untilTrue("message on the PC") { pc.eval("main", "document.getElementById('chat-log').innerText").toString().contains("哈囉 from Android") }
        pc.eval("main", "jrydesk.sendChat('收到')")
        assertTrue(live.hasText("收到"))
        live.bare()
        pc.eval("main", "jrydesk.sendChat('還在嗎')")
        untilTrue("badge") { live.state.unread == 1 }
        live.panel("聊天")
        untilTrue("read") { live.state.unread == 0 }
    }

    @Test
    fun blackScreen() {
        live.panel("黑屏")
        var from = pc.mark()
        live.tap("privacy")
        val on = JSONObject(pc.line(from, "PRIVACY ").removePrefix("PRIVACY "))
        assertTrue(on.getBoolean("on") && on.getJSONArray("names").length() == 1)
        untilTrue("black") { live.state.privacy }
        live.panel("黑屏")
        from = pc.mark()
        live.tap("privacy")
        assertEquals("PRIVACY {\"on\":false}", pc.line(from, "PRIVACY "))
        untilTrue("not black") { !live.state.privacy }
    }

    /** What the bars in the made-up desktop say, in milliseconds; null while the picture is not whole. */
    private fun pictureAge(offset: Long): Long? {
        val shot = live.instrumentation.uiAutomation.takeScreenshot()!!.copy(Bitmap.Config.ARGB_8888, false)
        val now = System.currentTimeMillis() + offset
        fun light(px: Int, than: Int = 128) = at(px, 904).let { (x, y) -> Color.red(shot.getPixel(x.toInt(), y.toInt())) > than }
        // The window around them ends where it should.
        if (listOf(985, 1010, 1550, 1572).map { light(it, 235) } != listOf(false, true, true, false)) return null
        val bars = (0 until 16).sumOf { if (light(1220 + it * 16 + 8)) 0L else 1L shl it }
        return (now - bars) and 0xffff
    }

    /** A phone that decodes too slowly must get less, not see the past. */
    @Test
    fun thePictureStaysFresh() {
        live.mode(PointerMode.TOUCH)
        wholePicture()
        val offset = (pc.eval("main", "Date.now()") as Number).toLong() - System.currentTimeMillis()
        val ages = (1..25).mapNotNull {
            Thread.sleep(1200)
            (pictureAge(offset) ?: null.also { wholePicture() }).also { age -> println("FRESH $age ms ${runBlocking { live.session.stats() }}") }
        }
        assertTrue("$ages", ages.size > 15 && ages.takeLast(8).sorted()[4] < 1000)
    }

    @Test
    fun whiteboard() {
        live.mode(PointerMode.TOUCH)
        wholePicture()
        live.panel("白板")
        assertNotNull(live.see("whiteboard"))
        val from = pc.mark()
        Fingers.play(Path(at(1300, 200), at(1700, 450)), ms = 500)
        val (x, y) = at(1500, 325)
        fun reddish(x: Float, y: Float) = live.instrumentation.uiAutomation.takeScreenshot()!!.copy(Bitmap.Config.ARGB_8888, false).let { shot ->
            (-6..6).any { d -> shot.getPixel(x.toInt(), y.toInt() + d).let { Color.red(it) > 180 && Color.green(it) < 130 } }
        }
        untilTrue("the stroke in the picture of the PC") { reddish(x, y) }
        assertEquals("drawing is not pointing", emptyList<String>(), live.settled(from).brief())
        live.tapText("復原")
        untilTrue("no stroke") { !reddish(x, y) }
        // At the edge a finger opens the fan otherwise.
        val (across, low) = at(500, 900)
        Fingers.play(Path(3f to low, across to low), ms = 500)
        untilTrue("the stroke from the edge") { reddish(across / 2, low) }
        live.tapText("復原")
        untilTrue("nothing left") { !reddish(across / 2, low) }
        live.tap("board-done")
        untilTrue("no board") { live.find(By.res("whiteboard")) == null }
    }

    @Test
    fun recording() {
        live.main { live.session.setAudio(true) }
        untilTrue("sound") { live.state.audio }
        Thread.sleep(1500)
        live.panel()
        live.tap("tile-錄影")
        untilTrue("recording") { live.state.recordingSince != null }
        Thread.sleep(6000)
        live.main { live.session.stopRecording() }
        val action = until("saved video", 15_000) { live.state.toasts.firstOrNull { it.text.contains("錄影") && it.actions.isNotEmpty() } }
        assertNotNull(action)
        val videos = android.provider.MediaStore.Video.Media.EXTERNAL_CONTENT_URI
        val uri = app.contentResolver.query(videos, arrayOf("_id"), "_display_name LIKE 'JRYDesk %'", null, "_id DESC")!!.use {
            assertTrue(it.moveToFirst())
            android.content.ContentUris.withAppendedId(videos, it.getLong(0))
        }
        val about = MediaMetadataRetriever().apply { setDataSource(app, uri) }
        val ms = about.extractMetadata(MediaMetadataRetriever.METADATA_KEY_DURATION)!!.toInt()
        assertTrue("$ms ms", ms in 4500..9000)
        assertEquals("1920", about.extractMetadata(MediaMetadataRetriever.METADATA_KEY_VIDEO_WIDTH))
        val pixel = about.getFrameAtTime(3_000_000)!!.getPixel(1700, 450)
        assertTrue("white, not ${Integer.toHexString(pixel)}", Color.green(pixel) > 225)
        val parts = MediaExtractor().apply { setDataSource(app, uri, null) }
        val kinds = (0 until parts.trackCount).map { parts.getTrackFormat(it).getString(MediaFormat.KEY_MIME) }
        assertEquals(setOf("video/avc", "audio/mp4a-latm"), kinds.toSet())
        // The made-up desktop beeps once a second; silence would be a few bytes per packet.
        parts.selectTrack(kinds.indexOf("audio/mp4a-latm"))
        val buffer = java.nio.ByteBuffer.allocate(65536)
        var bytes = 0
        while (true) {
            val n = parts.readSampleData(buffer, 0)
            if (n < 0) break
            bytes += n
            parts.advance()
        }
        println("$ms ms of video, $bytes bytes of sound")
        assertTrue("$bytes bytes of sound", bytes > 5000)
        live.main { live.session.setAudio(false) }
    }

    @Test
    fun printing() {
        val pdf = android.graphics.pdf.PdfDocument().run {
            val page = startPage(android.graphics.pdf.PdfDocument.PageInfo.Builder(595, 842, 1).create())
            page.canvas.drawText("JRYDesk", 100f, 100f, android.graphics.Paint())
            finishPage(page)
            ByteArrayOutputStream().also { writeTo(it) }.toByteArray().also { close() }
        }
        pc.call("print", "pdf" to Base64.encodeToString(pdf, Base64.NO_WRAP))
        assertTrue(live.hasText("電腦印出了", 15_000))
        live.tapText("列印")
        untilTrue("print page of the system", 15_000) { live.find(By.pkg("com.android.printspooler")) != null }
        live.device.pressBack()
        untilTrue("the app again") { live.find(By.res("remote")) != null }
        live.main { live.state.toasts.forEach { live.session.dismissToast(it.id) } }
    }

    @Test
    fun tunnel() {
        val rule = TunnelRule("test", 18099, "localhost", Uri.parse(androidx.test.platform.app.InstrumentationRegistry.getArguments().getString("bridge")).port, true)
        val before = live.session.tunnel.state.value.rules
        live.main { live.session.tunnel.setRules(before + rule) }
        try {
            repeat(5) {
                val text = until("answer through the tunnel") {
                    try {
                        URL("http://127.0.0.1:18099/hello").openStream().use { String(it.readBytes()) }
                    } catch (_: java.io.IOException) {
                        null
                    }
                }
                assertEquals("hello from the PC", text)
            }
            live.panel("通道")
            assertTrue(live.hasText("127.0.0.1:18099"))
        } finally {
            live.main { live.session.tunnel.setRules(before) }
        }
    }

    @Test
    fun peopleSeeEachOther() {
        assertEquals(live.state.you, live.state.people.single().id)
        pc.eval("main", "jrydesk.getState().then((s) => jrydesk.setSessionPermission(s.sessions[0].id, 'input', false))")
        untilTrue("no input") { !live.state.permissions.input }
        live.panel()
        assertEquals(false, live.see("tile-鍵盤")!!.isEnabled)
        pc.eval("main", "jrydesk.getState().then((s) => jrydesk.setSessionPermission(s.sessions[0].id, 'input', true))")
        untilTrue("input") { live.state.permissions.input }
    }
}
