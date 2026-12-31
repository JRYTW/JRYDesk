package app.jrydesk.android.cast

import android.Manifest
import android.app.Activity
import android.content.Intent
import android.content.pm.PackageManager
import android.graphics.Point
import android.hardware.display.DisplayManager
import android.media.projection.MediaProjectionConfig
import android.media.projection.MediaProjectionManager
import android.os.Build
import android.os.Handler
import android.os.Looper
import android.util.DisplayMetrics
import android.view.Display
import app.jrydesk.android.App
import app.jrydesk.core.AccountCenter
import app.jrydesk.core.CastEnd
import app.jrydesk.core.CastEvents
import app.jrydesk.core.CastLine
import app.jrydesk.core.CastMe
import app.jrydesk.core.KeyValueStore
import app.jrydesk.core.NearDevice
import app.jrydesk.core.Store
import kotlin.concurrent.thread
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.launch

/** `code`: the computer is asking its user. `live`: the screen is on it. */
data class CastState(val device: NearDevice? = null, val code: String? = null, val live: Boolean = false, val problem: CastEnd? = null)

/** The screen of this phone on a computer of the same network. */
class CastCenter(private val app: App, private val scope: CoroutineScope, private val secure: KeyValueStore, private val store: Store, private val account: AccountCenter, private val name: String) {
    private val now = MutableStateFlow(CastState())
    val state: StateFlow<CastState> = now.asStateFlow()
    private var line: CastLine? = null
    private var screen: CastScreen? = null
    private val displays = app.getSystemService(DisplayManager::class.java)
    private val density get() = app.resources.displayMetrics.densityDpi

    init {
        displays.registerDisplayListener(object : DisplayManager.DisplayListener {
            override fun onDisplayAdded(id: Int) = Unit
            override fun onDisplayRemoved(id: Int) = Unit
            override fun onDisplayChanged(id: Int) {
                if (id == Display.DEFAULT_DISPLAY) screen?.show(size())
            }
        }, Handler(Looper.getMainLooper()))
    }

    @Suppress("DEPRECATION")
    private fun size(): Point = DisplayMetrics().let {
        displays.getDisplay(Display.DEFAULT_DISPLAY).getRealMetrics(it)
        Point(it.widthPixels, it.heightPixels)
    }

    /** First the computer, then the question of Android: nobody is asked for nothing. */
    fun connect(device: NearDevice, onReady: () -> Unit) {
        stop()
        val port = device.cast ?: return
        now.value = CastState(device)
        val key = "cast.${device.hostId}"
        val mine = CastLine(object : CastEvents {
            override fun asking(code: String) = update { copy(code = code) }
            override fun open(token: String) = main {
                secure[key] = token
                now.value = now.value.copy(code = null)
                onReady()
            }

            override fun key() {
                screen?.key()
            }
        })
        line = mine
        val me = CastMe(store.deviceId, name, account.badge, secure[key])
        thread(name = "cast line") {
            val end = mine.run(device.address, port, me)
            scope.launch { if (line === mine) over(end) }
        }
    }

    private fun main(block: () -> Unit) {
        val mine = line
        scope.launch { if (line === mine) block() }
    }

    private fun update(change: CastState.() -> CastState) = main { now.value = now.value.change() }

    fun question(): Intent = app.getSystemService(MediaProjectionManager::class.java).let {
        // One app alone has a size of its own, and often shows nothing.
        if (Build.VERSION.SDK_INT >= 34) it.createScreenCaptureIntent(MediaProjectionConfig.createConfigForDefaultDisplay()) else it.createScreenCaptureIntent()
    }

    fun begin(result: Int, data: Intent?) {
        if (result == Activity.RESULT_OK && data != null && line != null) CastService.start(app, data) else stop()
    }

    /** From the service, once it is in the foreground. */
    internal fun share(data: Intent): Boolean {
        val to = line ?: return false
        val projection = app.getSystemService(MediaProjectionManager::class.java).getMediaProjection(Activity.RESULT_OK, data) ?: return false
        val sound = app.checkSelfPermission(Manifest.permission.RECORD_AUDIO) == PackageManager.PERMISSION_GRANTED
        screen = CastScreen(projection, to, density, sound) { scope.launch { if (line === to) stop() } }.also { it.show(size()) }
        now.value = now.value.copy(live = true)
        return true
    }

    private fun over(end: CastEnd) {
        clear()
        now.value = CastState(problem = end.takeIf { it != CastEnd.OVER })
    }

    fun stop() {
        val old = line
        clear()
        now.value = CastState()
        // Its last words go over the network.
        if (old != null) thread { old.end() }
    }

    private fun clear() {
        line = null
        screen?.close()
        screen = null
        app.stopService(Intent(app, CastService::class.java))
    }
}
