package app.jrydesk.android

import android.content.Context
import android.content.Intent
import android.graphics.Bitmap
import android.graphics.BitmapFactory
import android.graphics.Color
import android.media.MediaMetadataRetriever
import android.view.View
import android.view.ViewGroup
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.padding
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.ComposeView
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.semantics.testTagsAsResourceId
import androidx.compose.ui.unit.dp
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import androidx.test.uiautomator.By
import androidx.test.uiautomator.Until
import app.jrydesk.android.Fingers.Path
import app.jrydesk.android.home.decode
import app.jrydesk.android.link.AppLinks
import app.jrydesk.android.link.FramePainter
import app.jrydesk.android.link.Recorder
import app.jrydesk.android.remote.DeskHint
import app.jrydesk.android.remote.Reconnecting
import app.jrydesk.android.system.SecureStore
import app.jrydesk.android.tutorial.PracticeStage
import app.jrydesk.core.DeskPlace
import app.jrydesk.core.DeskState
import app.jrydesk.core.Feature
import app.jrydesk.core.PaperPoint
import app.jrydesk.core.Permissions
import app.jrydesk.core.Phase
import app.jrydesk.core.PointerMode
import app.jrydesk.core.PracticeDesk
import app.jrydesk.core.PracticeDesk.Step
import app.jrydesk.core.Saved
import app.jrydesk.core.ServerAddress
import app.jrydesk.core.SessionState
import app.jrydesk.core.SyncKey
import com.google.zxing.BarcodeFormat
import com.google.zxing.RGBLuminanceSource
import com.google.zxing.qrcode.QRCodeWriter
import java.io.File
import java.io.RandomAccessFile
import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit
import kotlin.math.hypot
import kotlin.math.min
import kotlinx.coroutines.runBlocking
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith
import org.webrtc.EglBase
import org.webrtc.JavaI420Buffer
import org.webrtc.PeerConnectionFactory
import org.webrtc.VideoFrame

/** What works without a computer. */
@RunWith(AndroidJUnit4::class)
class OfflineTest {
    private val context: Context get() = InstrumentationRegistry.getInstrumentation().targetContext
    /** The bridge is never asked for anything here. */
    private val live = Live(Bridge("http://127.0.0.1:1"))

    // -------------------------------------------------------------- tutorial

    private fun find(v: View): PracticeStage? = v as? PracticeStage ?: (v as? ViewGroup)?.let { g -> (0 until g.childCount).firstNotNullOfOrNull { find(g.getChildAt(it)) } }

    private val stage get() = until("practice desk") { live.main { find(live.model.appWindow()) } }
    private val desk get() = live.main { stageNow.desk.state }
    private lateinit var stageNow: PracticeStage

    private fun AppModel.appWindow() = (context.applicationContext as App).activity!!.window.decorView

    /** Where a pixel of the paper desktop is on the screen. */
    private fun at(p: PaperPoint): Pair<Float, Float> = live.main {
        val v = stageNow
        val place = IntArray(2).also(v::getLocationOnScreen)
        val rim = 6 * v.resources.displayMetrics.density
        val scale = min((v.width - 2 * rim) / PracticeDesk.WIDTH.toFloat(), (v.height - 2 * rim) / PracticeDesk.HEIGHT.toFloat())
        val x = place[0] + v.width / 2 + (p.x - PracticeDesk.WIDTH / 2).toFloat() * scale
        val y = place[1] + v.height / 2 + (p.y - PracticeDesk.HEIGHT / 2).toFloat() * scale
        x to y
    }

    private fun Pair<Float, Float>.by(dx: Float, dy: Float) = first + dx to second + dy

    /** Brings the cursor of the trackpad mode somewhere, looking where it is, as people do. */
    private fun lead(to: PaperPoint) {
        val middle = at(PaperPoint(800.0, 600.0))
        repeat(25) {
            val c = desk.cursor
            val (dx, dy) = (to.x - c.x).toFloat() to (to.y - c.y).toFloat()
            if (hypot(dx, dy) < 60) return
            // A finger that hardly moves only rests.
            val k = min(0.35f, 260 / hypot(dx, dy)).coerceAtLeast(70 / hypot(dx, dy))
            Fingers.play(Path(middle, middle.by(dx * k, dy * k)), ms = 220, pause = 80)
            Thread.sleep(420)
        }
        throw AssertionError("the cursor does not get there: ${desk.cursor}")
    }

    private fun stamped(step: Step) {
        untilTrue("stamp for $step", 5000) { step in desk.stamped }
        if (step != Step.MENU) untilTrue("next step", 5000) { desk.step.ordinal > step.ordinal }
        Thread.sleep(300)
    }

    private fun tutorial(mode: PointerMode) {
        live.launch()
        live.main {
            live.session.disconnect()
            live.model.store.setPrefs { copy(helpSeen = true, mode = mode, speed = 1.0) }
        }
        live.tap("settings")
        live.tapText("練習手勢")
        stageNow = stage
        val touch = mode == PointerMode.TOUCH
        val folder = PracticeDesk.FOLDER
        val bar = PaperPoint(PracticeDesk.WINDOW_HOME.x + 400, PracticeDesk.WINDOW_HOME.y + 60)
        val middle = at(PaperPoint(800.0, 600.0))

        // The board is painted where the fingers feel it: yellow in the folder.
        val (fx, fy) = at(PaperPoint(folder.x, folder.y + 30))
        val color = InstrumentationRegistry.getInstrumentation().uiAutomation.takeScreenshot().getPixel(fx.toInt(), fy.toInt())
        assertTrue("folder painted elsewhere: ${Integer.toHexString(color)}", Color.red(color) > 220 && Color.green(color) in 150..220 && Color.blue(color) < 120)

        if (touch) Fingers.play(Path(at(PaperPoint(900.0, 900.0)), at(folder)), ms = 500, pause = 60) else lead(folder)
        stamped(Step.MOVE)
        // Beside it: said so, and no stamp.
        if (touch) {
            at(PaperPoint(1300.0, 1000.0)).let { (x, y) -> Fingers.tap(x, y) }
            untilTrue("hint") { live.find(By.textStartsWith("差一點")) != null }
            assertFalse(Step.TAP in desk.stamped)
        }
        (if (touch) at(folder) else middle).let { (x, y) -> Fingers.tap(x, y) }
        stamped(Step.TAP)

        if (!touch) lead(bar)
        val from = if (touch) at(bar) else middle
        Fingers.tap(from.first, from.second)
        Thread.sleep(80)
        Fingers.play(Path(from, from.by(-160f, 150f)), ms = 400, pause = 60)
        stamped(Step.DRAG)
        Fingers.play(Path(middle), pause = 800)
        stamped(Step.RIGHT_CLICK)
        Fingers.play(Path(middle.by(-60f, 0f), middle.by(-330f, 0f)), Path(middle.by(60f, 0f), middle.by(330f, 0f)), ms = 500)
        stamped(Step.ZOOM)
        Fingers.play(*Array(3) { Path(middle.by((it - 1) * 160f, 250f), middle.by((it - 1) * 160f, -350f)) }, ms = 500)
        stamped(Step.SCROLL)
        val (left, y) = 4f to middle.second - 200
        Fingers.play(Path(left to y, 420f to y), ms = 250)
        stamped(Step.MENU)
        assertNotNull(live.see("tutorial-done", 6000))
        live.tap("tutorial-done")
        untilTrue("no tutorial") { live.find(By.res("tutorial")) == null }
    }

    @Test
    fun tutorialInTouchMode() = tutorial(PointerMode.TOUCH)

    @Test
    fun tutorialInTrackpadMode() = tutorial(PointerMode.TRACKPAD)

    @Test
    fun aDemonstrationEarnsNoStamp() {
        live.launch()
        live.main { live.session.disconnect() }
        live.tap("settings")
        live.tapText("練習手勢")
        stageNow = stage
        live.tapText("看示範")
        untilTrue("the paper hand at work") { desk.cursor != PracticeDesk.State().cursor }
        // Asked of the desk itself: UiAutomator waits for a still screen before it looks.
        untilTrue("its end", 15_000) { live.main { !stageNow.desk.rehearsing } }
        assertEquals(emptySet<Step>(), desk.stamped)
        live.tap("tutorial-skip")
        untilTrue("no tutorial") { live.find(By.res("tutorial")) == null }
    }

    // ----------------------------------------------- lock screen and handoff

    /** A host in a dry run never locks or signs in, so the states come from here. */
    @Test
    fun saysWhereTheComputerIs() {
        live.launch()
        live.main { live.session.disconnect() }
        val all = SessionState(phase = Phase.CONNECTED, features = setOf(Feature.DESK, Feature.SAS), permissions = Permissions(input = true, clipboard = true, files = true, audio = true, system = true))
        var state by mutableStateOf(all)
        val over = live.main {
            ComposeView(context).also { view ->
                view.setContent {
                    Column(Modifier.semantics { testTagsAsResourceId = true }.padding(top = 60.dp)) {
                        DeskHint(live.model, state)
                        if (state.phase == Phase.RECONNECTING) Reconnecting(live.model, state)
                    }
                }
                (context.applicationContext as App).activity!!.addContentView(view, ViewGroup.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT))
            }
        }
        fun shows(next: SessionState, text: String, sas: Boolean) {
            live.main { state = next }
            assertTrue(text, live.hasText(text))
            assertEquals("Ctrl+Alt+Del with “$text”", sas, live.find(By.text("Ctrl+Alt+Del")) != null)
        }
        shows(all.copy(desk = DeskState(DeskPlace.LOCK, true)), "電腦已鎖定", sas = true)
        shows(all.copy(desk = DeskState(DeskPlace.LOGIN, true)), "還沒有人登入 Windows", sas = true)
        shows(all.copy(desk = DeskState(DeskPlace.SECURE, true)), "Windows 正在顯示安全畫面", sas = false)
        shows(all.copy(desk = DeskState(DeskPlace.LOCK, false)), "未啟用「控制鎖定與登入畫面」", sas = false)
        shows(all.copy(desk = DeskState(DeskPlace.LOCK, true), permissions = all.permissions.copy(input = false)), "可以從這裡登入", sas = false)
        shows(all.copy(phase = Phase.RECONNECTING, handoff = true), "正在切換到你的桌面", sas = false)
        shows(all.copy(phase = Phase.RECONNECTING), "正在重新連線", sas = false)
        live.main { state = all }
        assertFalse(live.device.wait(Until.hasObject(By.res("desk-hint")), 700))
        live.main { (over.parent as ViewGroup).removeView(over) }
    }

    // ------------------------------------------------------------------ rest

    @Test
    fun readsTheCodesOnTheScreenOfThePc() {
        val text = "http://192.168.1.5:7070/#id=123456789&pw=abcd2345"
        val side = 400
        val code = QRCodeWriter().encode(text, BarcodeFormat.QR_CODE, side, side)
        fun picture(dark: Int, light: Int) = RGBLuminanceSource(side, side, IntArray(side * side) { if (code[it % side, it / side]) dark else light })
        assertEquals(text, decode(picture(0xFF000000.toInt(), 0xFFFFFFFF.toInt())))
        // Low contrast, as on a dim display.
        assertEquals(text, decode(picture(0xFF404040.toInt(), 0xFF909090.toInt())))
        assertNull(decode(picture(0xFFFFFFFF.toInt(), 0xFFFFFFFF.toInt())))
    }

    /** Only one frame ever comes, and it comes before the recording starts. */
    @Test
    fun recordsAScreenThatStandsStill() {
        val links = AppLinks(context) { true }
        val shown = CountDownLatch(1)
        val screen = object : FramePainter("screen", links.egl.eglBaseContext, EglBase.CONFIG_PLAIN) {
            override fun arrived() = shown.countDown()
        }
        links.addSink(screen)
        PeerConnectionFactory.initialize(PeerConnectionFactory.InitializationOptions.builder(context).createInitializationOptions())
        val buffer = JavaI420Buffer.allocate(640, 360)
        // Red.
        for ((plane, value) in listOf(buffer.dataY to 81, buffer.dataU to 90, buffer.dataV to 240)) while (plane.hasRemaining()) plane.put(value.toByte())
        VideoFrame(buffer, 0, System.nanoTime()).run {
            screen.onFrame(this)
            release()
        }
        assertTrue(shown.await(5, TimeUnit.SECONDS))
        val file = File(context.cacheDir, "still.mp4")
        RandomAccessFile(file, "rw").use { out ->
            val recorder = Recorder.start(links, out.fd, 640, 360, sound = true) { throw AssertionError("the recorder gave up") }
            Thread.sleep(2500)
            runBlocking { recorder.stop() }
        }
        // A screen that opens anew has the picture at once as well.
        val again = CountDownLatch(1)
        val next = object : FramePainter("next", links.egl.eglBaseContext, EglBase.CONFIG_PLAIN) {
            // A phone that has a lot to do.
            init { handler.post { Thread.sleep(1500) } }
            override fun arrived() = again.countDown()
        }
        links.keep(screen)
        links.addSink(next)
        links.forget()
        assertTrue(again.await(5, TimeUnit.SECONDS))
        links.keep(next)
        links.forget()
        MediaMetadataRetriever().use { video ->
            video.setDataSource(file.path)
            val ms = video.extractMetadata(MediaMetadataRetriever.METADATA_KEY_DURATION)!!.toInt()
            assertTrue("$ms ms", ms in 2200..3200)
            for (at in listOf(0L, 1_200_000L)) {
                val color = video.getFrameAtTime(at, MediaMetadataRetriever.OPTION_CLOSEST)!!.getPixel(320, 180)
                assertTrue("at $at: ${Integer.toHexString(color)}", Color.red(color) > 200 && Color.green(color) < 60 && Color.blue(color) < 60)
            }
        }
        file.delete()
    }

    @Test
    fun aScannedListIsJoinedOnlyAfterAsking() {
        live.launch()
        live.main {
            live.session.disconnect()
            live.model.book.stop()
            assertTrue(live.model.open(SyncKey.random().link(ServerAddress.parse("http://10.0.2.2:9"))))
        }
        assertTrue(live.hasText("要加入這份電腦清單嗎？"))
        assertTrue(live.hasText("伺服器 10.0.2.2:9"))
        assertFalse(live.model.book.state.value.busy)
        live.tapText("不要加入")
        assertNotNull(live.see("book-create"))
        assertNull(live.model.book.state.value.let { it.key ?: it.error })
    }

    /** Another app sends a link: nothing happens to the connection before the user has agreed. */
    @Test
    fun aLinkOfAnotherAppIsFollowedOnlyAfterAsking() {
        fun send() {
            context.startActivity(
                Intent(context, MainActivity::class.java).setAction(Intent.ACTION_SEND).setType("text/plain").addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
                    .putExtra(Intent.EXTRA_TEXT, "http://10.0.2.2:9/#id=123456789"),
            )
        }
        live.launch()
        live.main { live.session.disconnect() }
        send()
        assertTrue(live.hasText("要連線到這台電腦嗎？"))
        assertTrue(live.hasText("123 456 789"))
        assertEquals(Phase.IDLE, live.state.phase)
        live.tapText("取消")
        assertEquals(Phase.IDLE, live.state.phase)
        send()
        live.tap("invite-go")
        assertEquals("123456789", live.state.hostId)
        live.main { live.session.disconnect() }
    }

    /** The clipboard holds only an address, and the picture goes with the next thing that the PC copies. */
    @Test
    fun aPictureStaysOnTheClipboard() {
        live.launch()
        val dir = File(context.cacheDir, "transfers/test").apply { mkdirs() }
        fun copy(color: Int): android.net.Uri {
            val file = File(dir, "圖片.png")
            file.outputStream().use { Bitmap.createBitmap(8, 8, Bitmap.Config.ARGB_8888).apply { eraseColor(color) }.compress(Bitmap.CompressFormat.PNG, 100, it) }
            val before = live.main { live.model.clip.files }
            live.main { live.model.copyPicture(Saved(file = file)) }
            return until("address") { live.main { live.model.clip.files }.firstOrNull { it !in before } }.also { file.delete() }
        }
        fun color(uri: android.net.Uri) = context.contentResolver.openInputStream(uri)!!.use { BitmapFactory.decodeStream(it).getPixel(3, 3) }
        assertEquals(Color.RED, color(copy(Color.RED)))
        val second = copy(Color.BLUE)
        assertEquals(Color.BLUE, color(second))
        assertEquals("image/png", context.contentResolver.getType(second))
        untilTrue("only the last one is kept") { File(context.cacheDir, "clipboard").listFiles()!!.size == 1 }
        live.main { live.model.files.clearOld() }
        assertEquals(Color.BLUE, color(second))
    }

    /** Android numbers files of the same name only up to 31, and throws after that. */
    @Test
    fun theSameNameCanBeSavedOften() {
        val file = File(context.cacheDir, "often.txt").apply { writeText("palm") }
        val saved = mutableListOf<android.net.Uri>()
        try {
            repeat(35) { saved += android.net.Uri.parse(live.model.files.keep("often.txt", file).link) }
            assertEquals(35, saved.toSet().size)
            for (uri in saved) assertEquals("palm", context.contentResolver.openInputStream(uri)!!.use { it.readBytes().decodeToString() })
        } finally {
            for (uri in saved) context.contentResolver.delete(uri, null, null)
        }
    }

    @Test
    fun startsWithoutAKeystore() {
        val broken = SecureStore(context, "no such provider")
        context.getSharedPreferences("sealed", Context.MODE_PRIVATE).edit().putString("test.broken", "old").commit()
        assertNull(broken["test.broken"])
        broken["test.broken"] = "new"
        assertFalse(context.getSharedPreferences("sealed", Context.MODE_PRIVATE).contains("test.broken"))
        // Waits until it is gone from the disk as well: the process may end right after the last test.
        context.getSharedPreferences("sealed", Context.MODE_PRIVATE).edit().remove("test.broken").commit()
    }

    @Test
    fun keepsSecretsSealed() {
        val store = SecureStore(context)
        val name = "test.sealed"
        store[name] = "祕密 token"
        assertEquals("祕密 token", SecureStore(context)[name])
        val file = context.getSharedPreferences("sealed", Context.MODE_PRIVATE)
        val sealed = file.getString(name, null)!!
        assertFalse(sealed.contains("token"))
        // Under another name, or changed, it counts as missing.
        file.edit().putString("test.other", sealed).commit()
        assertNull(SecureStore(context)["test.other"])
        file.edit().putString(name, sealed.replaceRange(20, 21, if (sealed[20] == 'A') "B" else "A")).commit()
        assertNull(SecureStore(context)[name])
        for (n in listOf(name, "test.other")) store[n] = null
        assertEquals(emptyList<String>(), file.all.keys.filter { it.startsWith("test.") })
    }
}
