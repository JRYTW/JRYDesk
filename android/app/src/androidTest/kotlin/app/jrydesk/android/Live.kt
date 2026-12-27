package app.jrydesk.android

import android.content.Intent
import android.graphics.Bitmap
import android.graphics.Rect
import android.os.Build
import android.os.SystemClock
import android.view.KeyEvent
import android.view.View
import android.view.ViewGroup
import androidx.core.view.children
import androidx.test.platform.app.InstrumentationRegistry
import androidx.test.uiautomator.By
import androidx.test.uiautomator.BySelector
import androidx.test.uiautomator.StaleObjectException
import androidx.test.uiautomator.UiDevice
import androidx.test.uiautomator.UiObject2
import app.jrydesk.android.remote.RemoteStage
import app.jrydesk.core.Language
import app.jrydesk.core.Look
import app.jrydesk.core.Phase
import app.jrydesk.core.PointerMode
import app.jrydesk.core.SessionState
import java.io.File
import org.json.JSONObject

/** The app in front of the test, connected to the host of live/run.mjs. */
class Live(val pc: Bridge) {
    val instrumentation = InstrumentationRegistry.getInstrumentation()!!
    val device: UiDevice = UiDevice.getInstance(instrumentation)
    val model: AppModel get() = (instrumentation.targetContext.applicationContext as App).model
    val session get() = model.session
    val state: SessionState get() = session.state.value

    fun <T> main(job: () -> T): T {
        var result: Result<T>? = null
        instrumentation.runOnMainSync { result = runCatching(job) }
        return result!!.getOrThrow()
    }

    fun launch() {
        val context = instrumentation.targetContext
        for (p in listOf("POST_NOTIFICATIONS", "CAMERA")) device.executeShellCommand("pm grant ${context.packageName} android.permission.$p")
        // The system explains the full screen once to every new user of the phone.
        device.executeShellCommand("settings put secure immersive_mode_confirmations confirmed")
        // “… isn't responding” of some other app would cover everything.
        device.executeShellCommand("settings put global hide_error_dialogs 1")
        // The tests look for the texts of the source.
        main { model.store.setPrefs { copy(look = Look(language = Language.HANT.wire)) } }
        context.startActivity(Intent(context, MainActivity::class.java).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK))
        until("activity") { (context.applicationContext as App).activity }
    }

    /** Connected, with nothing open on the screen. */
    fun connect() {
        launch()
        if (state.phase != Phase.CONNECTED) {
            main {
                model.store.setPrefs { copy(helpSeen = true) }
                session.disconnect()
            }
            val ready = until("host", 20_000) { pc.call("ready") as JSONObject? }
            main { model.connect("${ready.getString("id")}@10.0.2.2:${ready.getInt("port")}") }
            untilTrue("question for the password") { state.phase == Phase.AUTH }
            main { session.submitPassword(ready.getString("password"), false) }
        }
        untilTrue("connection", 20_000) { state.phase == Phase.CONNECTED && state.activeDisplay != null }
        bare()
        untilTrue("picture") { find(By.res("connect-back")) == null }
    }

    /** Closes panels, the fan and the keyboard. */
    fun bare() {
        repeat(8) {
            if (see("palm") == null) println("LIVE no palm: ${state.phase}, ${shown()}")
            if (find(By.res("sheet")) == null && find(By.res("leaf-disconnect")) == null && find(By.res("key-row")) == null && find(By.res("palm")) != null) return
            device.pressBack()
            Thread.sleep(500)
        }
        throw AssertionError("something stays open")
    }

    /** What a failed test saw, what is really there, and a picture of it in the folder of the app. */
    fun evidence(name: String) {
        val seen = shown()
        forget()
        println("LIVE $name saw $seen, there is ${shown()}")
        val file = File(instrumentation.targetContext.getExternalFilesDir(null), "$name.png")
        instrumentation.uiAutomation.takeScreenshot()?.let { shot -> file.outputStream().use { shot.compress(Bitmap.CompressFormat.PNG, 100, it) } }
    }

    private fun shown() = device.findObjects(By.pkg(instrumentation.targetContext.packageName)).mapNotNull { node ->
        try { node.resourceName ?: node.text } catch (_: StaleObjectException) { null }
    }

    /** What the test library remembers of the screen is sometimes older than the screen, for good. */
    private fun forget() {
        if (Build.VERSION.SDK_INT >= 34) instrumentation.uiAutomation.clearCache()
    }

    private fun <T : Any> look(ms: Long, get: () -> T?): T? {
        val end = SystemClock.uptimeMillis() + ms
        while (true) {
            get()?.let { return it }
            if (SystemClock.uptimeMillis() >= end) return null
            Thread.sleep(100)
            forget()
        }
    }

    fun find(by: BySelector): UiObject2? {
        forget()
        return device.findObject(by)
    }

    fun see(tag: String, ms: Long = 4000): UiObject2? = look(ms) { device.findObject(By.res(tag)) }

    fun tap(tag: String) {
        // While something still slides in, its place changes between looking and tapping.
        device.waitForIdle(700)
        click("no $tag on the screen") { see(tag) }
    }

    fun tapText(text: String) {
        click("no “$text” on the screen") { look(4000) { device.findObject(By.text(text)) ?: device.findObject(By.desc(text)) } }
    }

    /** Looks until it stands still: a slow emulator goes on sliding for a while. */
    private fun click(missing: String, find: () -> UiObject2?) {
        var last: Rect? = null
        until(missing) {
            try {
                val it = find() ?: throw AssertionError("$missing, but ${shown()}")
                val place = it.visibleBounds
                if (place == last) it.click() else null.also { _ -> last = place; Thread.sleep(120) }
            } catch (_: StaleObjectException) {
                // Drawn anew between looking and tapping.
                null
            }
        }
        Thread.sleep(450)
    }

    fun hasText(text: String, ms: Long = 5000) = look(ms) { device.findObject(By.textContains(text)) } != null

    fun panel(tile: String? = null) {
        bare()
        tap("palm")
        tap("palm")
        if (tile != null) tap("tile-$tile")
    }

    /** Counts at once, not with the next news of the connection. */
    fun mode(mode: PointerMode) {
        main { model.store.setPrefs { copy(mode = mode, speed = 1.0) } }
        untilTrue("fingers that work in ${mode.wire} mode", 700) { main { stage().pointer.mode == mode } }
    }

    private fun stage(): RemoteStage {
        fun find(v: View): RemoteStage? = v as? RemoteStage ?: (v as? ViewGroup)?.children?.firstNotNullOfOrNull(::find)
        return find((instrumentation.targetContext.applicationContext as App).activity!!.window.decorView)!!
    }

    fun key(code: Int, meta: Int = 0) {
        val t = SystemClock.uptimeMillis()
        for (a in listOf(KeyEvent.ACTION_DOWN, KeyEvent.ACTION_UP)) instrumentation.sendKeySync(KeyEvent(t, SystemClock.uptimeMillis(), a, code, 0, meta))
    }

    /** Waits until nothing more arrives, and gives what came since `from`. */
    fun settled(from: Int): List<JSONObject> {
        var last = -1
        until("quiet") {
            Thread.sleep(250)
            val n = pc.mark()
            if (n == last) true else null.also { last = n }
        }
        return pc.input(from)
    }
}

/** "move 100,200", "left down", "KeyA up", "text x", "wheel y -120" */
fun JSONObject.brief(): String = when (getString("t")) {
    "move" -> "move ${getInt("px")},${getInt("py")}"
    "btn" -> "${getString("b")} ${if (getBoolean("down")) "down" else "up"}"
    "key" -> "${getString("code")} ${if (getBoolean("down")) "down" else "up"}"
    "text" -> "text ${getString("s")}"
    "wheel" -> "wheel ${getString("axis")} ${getInt("delta")}"
    else -> toString()
}

fun List<JSONObject>.brief() = map { it.brief() }
fun List<String>.withoutMoves() = filterNot { it.startsWith("move") }
