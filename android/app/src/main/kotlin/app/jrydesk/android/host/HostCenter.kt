package app.jrydesk.android.host

import android.app.Activity
import android.content.ActivityNotFoundException
import android.content.ComponentName
import android.content.Context
import android.content.Intent
import android.graphics.Point
import android.hardware.display.DisplayManager
import android.media.projection.MediaProjectionConfig
import android.media.projection.MediaProjectionManager
import android.net.ConnectivityManager
import android.net.Network
import android.net.Uri
import android.net.nsd.NsdManager
import android.net.nsd.NsdServiceInfo
import android.os.Build
import android.os.Bundle
import android.os.Handler
import android.os.Looper
import android.os.PowerManager
import android.provider.Settings
import android.util.DisplayMetrics
import android.view.Display
import android.widget.Toast
import app.jrydesk.android.App
import app.jrydesk.android.BuildConfig
import app.jrydesk.core.AccountCenter
import app.jrydesk.core.DisplayInfo
import app.jrydesk.core.IceServer
import app.jrydesk.core.InputMessage
import app.jrydesk.core.KeyValueStore
import app.jrydesk.core.NavKey
import app.jrydesk.core.NearDevice
import app.jrydesk.core.ServerAddress
import app.jrydesk.core.SessionLevel
import app.jrydesk.core.SignalSocket
import app.jrydesk.core.Store
import app.jrydesk.core.TouchPhase
import app.jrydesk.core.host.DeskHost
import app.jrydesk.core.host.HostPeer
import app.jrydesk.core.host.HostPlatform
import app.jrydesk.core.host.HostState
import app.jrydesk.core.host.HostStatus
import app.jrydesk.core.host.Way
import app.jrydesk.core.t
import java.io.IOException
import java.net.ServerSocket
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Job
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.launch
import org.webrtc.DefaultVideoEncoderFactory
import org.webrtc.EglBase
import org.webrtc.PeerConnectionFactory
import org.webrtc.SoftwareVideoDecoderFactory
import org.webrtc.VideoSource
import org.webrtc.VideoTrack

/** This phone as something that others see and control, from the moment the user shares the screen until it ends. */
class HostCenter(
    private val app: App, private val scope: CoroutineScope, secure: KeyValueStore, private val store: Store, private val account: AccountCenter,
    private val name: String, private val server: () -> ServerAddress?, private val sockets: (String) -> SignalSocket, private val copy: (String) -> Unit, private val prepare: () -> EglBase.Context,
    private val isTv: () -> Boolean,
) : HostPlatform {
    private val desk = DeskHost(scope, secure, this, server, { account.pass }, name, BuildConfig.VERSION_NAME)
    val state: StateFlow<HostState> get() = desk.state
    private val allowed = MutableStateFlow(false)
    /** The user has allowed it in the settings of Android. */
    val control: StateFlow<Boolean> = allowed.asStateFlow()

    private val displays = app.getSystemService(DisplayManager::class.java)
    private val nsd = app.getSystemService(NsdManager::class.java)
    private var factory: PeerConnectionFactory? = null
    private var source: VideoSource? = null
    private var track: VideoTrack? = null
    private var screen: ScreenSource? = null
    private var announced: NsdManager.RegistrationListener? = null
    private val awake by lazy {
        @Suppress("DEPRECATION")
        app.getSystemService(PowerManager::class.java)
            .newWakeLock(PowerManager.SCREEN_DIM_WAKE_LOCK or PowerManager.ACQUIRE_CAUSES_WAKEUP, "JRYDesk:host").apply { setReferenceCounted(false) }
    }

    /** The user has ended it by hand: nothing begins by itself until the next start. */
    private var halted = false
    private val unattended = Unattended(app, scope, { tv && !halted && store.prefs.value.unattended && desk.state.value.hasUnattended }) { screen != null }

    /** The whole screen as it is held now. */
    var size = measure()
        private set

    init {
        desk.onGuests = ::watched
        displays.registerDisplayListener(object : DisplayManager.DisplayListener {
            override fun onDisplayAdded(id: Int) = Unit
            override fun onDisplayRemoved(id: Int) = Unit
            override fun onDisplayChanged(id: Int) {
                if (id == Display.DEFAULT_DISPLAY) turned()
            }
        }, Handler(Looper.getMainLooper()))
        var was = HostStatus.OFF
        scope.launch {
            desk.state.collect {
                if (it.status == was) return@collect
                was = it.status
                if (was == HostStatus.ONLINE) online(it.hostId!!) else if (was == HostStatus.OFF) silent()
            }
        }
    }

    @Suppress("DEPRECATION")
    private fun measure(): Point {
        val m = DisplayMetrics()
        displays.getDisplay(Display.DEFAULT_DISPLAY).getRealMetrics(m)
        return Point(m.widthPixels, m.heightPixels)
    }

    private fun turned() {
        val now = measure()
        if (now == size) return
        size = now
        if (screen == null) return
        if (desk.state.value.guests.isNotEmpty()) screen?.show(size.x, size.y)
        desk.changed()
    }

    // -------------------------------------------------------------- the user

    /** What the system asks before an app may see the screen. */
    fun question(): Intent = app.getSystemService(MediaProjectionManager::class.java).let {
        // Not a single app: the keys of the phone would lead out of it.
        if (Build.VERSION.SDK_INT >= 34) it.createScreenCaptureIntent(MediaProjectionConfig.createConfigForDefaultDisplay()) else it.createScreenCaptureIntent()
    }

    /** The user has said yes; the service goes first, as Android wants it. */
    fun begin(result: Int, data: Intent?) {
        if (result != Activity.RESULT_OK || data == null) return
        halted = false
        HostService.start(app, data)
    }

    /** From the service, once it is in the foreground. */
    internal fun share(data: Intent): Boolean {
        val projection = app.getSystemService(MediaProjectionManager::class.java).getMediaProjection(Activity.RESULT_OK, data) ?: return false
        screen?.close()
        val egl = prepare()
        val f = factory ?: PeerConnectionFactory.builder()
            .setVideoEncoderFactory(DefaultVideoEncoderFactory(egl, true, false)).setVideoDecoderFactory(SoftwareVideoDecoderFactory())
            .createPeerConnectionFactory().also { factory = it }
        val video = source ?: f.createVideoSource(true).also {
            source = it
            track = f.createVideoTrack("screen", it)
        }
        screen = ScreenSource(app, projection, egl, video, ::ended)
        desk.start()
        listen
        return true
    }

    /** After a start of the device the network often comes later than the app, and waiting for the next try could take half a minute. */
    private val listen by lazy {
        app.getSystemService(ConnectivityManager::class.java).registerDefaultNetworkCallback(object : ConnectivityManager.NetworkCallback() {
            private var last: Network? = null
            override fun onAvailable(network: Network) {
                val other = last.let { it != null && it != network }
                last = network
                scope.launch { desk.network(other) }
            }
        })
    }

    /** The owner has switched it on or off. */
    fun setUnattended(on: Boolean) {
        store.setPrefs { copy(unattended = on) }
        halted = false
        if (on) unattended.begin() else unattended.end()
    }

    /** Android has ended it, or another app shares now. */
    private fun ended() {
        close()
        unattended.begin(after = 10_000)
    }

    fun stop() {
        halted = true
        unattended.end()
        close()
    }

    private fun close() {
        desk.disconnect()
        ending?.cancel()
        desk.stop()
        awake.release()
        screen?.close()
        screen = null
        app.stopService(Intent(app, HostService::class.java))
    }

    fun rotate() = desk.rotate()
    fun setPassword(password: String?) = desk.setUnattended(password)
    fun forget(deviceId: String) = desk.forgetDevice(deviceId)
    fun answer(allow: Boolean, blockMs: Long? = null, level: SessionLevel? = null) = desk.answer(allow, blockMs, level)
    fun setLevel(way: Way, level: SessionLevel) = desk.setLevel(way, level)
    fun grant(id: String, level: SessionLevel) = desk.grant(id, level)
    fun unblock(deviceId: String) = desk.unblock(deviceId)
    fun disconnect(id: String?) = desk.disconnect(id)
    fun copied(text: String) = desk.copied(text)
    /** Signed in or out, or another server. */
    fun refresh() {
        if (desk.state.value.status == HostStatus.OFF) return
        desk.start()
        desk.refresh()
    }

    /** Opens the list with JRYDesk marked, where the phone can do that. */
    fun openControlSettings(context: Context) {
        val me = ComponentName(app, ControlService::class.java).flattenToString()
        try {
            context.startActivity(Intent(Settings.ACTION_ACCESSIBILITY_SETTINGS).putExtra(MARK, me).putExtra(MARK_ARGS, Bundle().apply { putString(MARK, me) }))
        } catch (_: ActivityNotFoundException) {
            // Some televisions have it only inside of their own settings.
            context.startActivity(Intent(Settings.ACTION_SETTINGS))
        }
    }

    /** Where Android lets an app from outside a store have more. */
    fun openAppInfo(context: Context) = context.startActivity(Intent(Settings.ACTION_APPLICATION_DETAILS_SETTINGS, Uri.fromParts("package", app.packageName, null)))

    /** Switched on in the settings, but Android does not run it: that happens after an update, or when the phone saves power. */
    val stuck: Boolean
        get() = ControlService.instance == null && Settings.Secure.getString(app.contentResolver, Settings.Secure.ENABLED_ACCESSIBILITY_SERVICES).orEmpty()
            .split(':').any { ComponentName.unflattenFromString(it)?.let { c -> c.packageName == app.packageName } == true }

    internal fun controlChanged() {
        allowed.value = controllable
        desk.changed()
        // Android binds the service with every start of the device.
        if (controllable) unattended.begin(after = 3_000)
    }

    private var ending: Job? = null
    private fun watched(any: Boolean, over: Boolean) {
        ending?.cancel()
        if (any) {
            screen?.show(size.x, size.y)
            awake.acquire(MAX_AWAKE_MS)
        } else {
            screen?.rest()
            awake.release()
            // Nobody looks any more: the sharing ends, too. A broken link gets the time to come back.
            if (screen != null && !(store.prefs.value.unattended && tv || store.prefs.value.keepSharing ?: tv)) ending = scope.launch {
                delay(if (over) 300 else COME_BACK_MS)
                stop()
                Toast.makeText(app, t("已停止分享畫面"), Toast.LENGTH_SHORT).show()
            }
        }
    }

    // --------------------------------------------------------------- finding

    private fun online(id: String) {
        val home = server() ?: return
        if (account.state.value.me?.account != null) store.enlist(id, name, home, desk.presenceKey)
        silent()
        // The port only says that somebody is there: all connections go through the server or straight between both.
        val port = try {
            ServerSocket(0).use { it.localPort }
        } catch (_: IOException) {
            return
        }
        val info = NsdServiceInfo().apply {
            serviceName = "jrydesk-$id"
            serviceType = NearDevice.SERVICE
            setPort(port)
            for ((k, v) in mapOf("v" to "1", "id" to id, "n" to name, "o" to "android", "s" to home.origin)) setAttribute(k, v)
        }
        val listener = object : NsdManager.RegistrationListener {
            override fun onRegistrationFailed(info: NsdServiceInfo?, error: Int) = Unit
            override fun onUnregistrationFailed(info: NsdServiceInfo?, error: Int) = Unit
            override fun onServiceRegistered(info: NsdServiceInfo?) = Unit
            override fun onServiceUnregistered(info: NsdServiceInfo?) = Unit
        }
        announced = listener
        nsd.registerService(info, NsdManager.PROTOCOL_DNS_SD, listener)
    }

    private fun silent() {
        val old = announced ?: return
        announced = null
        try {
            nsd.unregisterService(old)
        } catch (_: IllegalArgumentException) {
            // It never began.
        }
    }

    // -------------------------------------------------------------- platform

    override fun socket(url: String) = sockets(url)
    override fun peer(iceServers: List<IceServer>): HostPeer = HostLink(factory!!, iceServers, track!!)
    override val display get() = DisplayInfo("0", "1", size.x, size.y, true)
    override val controllable get() = ControlService.instance != null
    override val tv get() = isTv()
    override fun input(m: InputMessage) {
        if (m is InputMessage.Touch && m.phase == TouchPhase.DOWN || m is InputMessage.Button && m.down || m is InputMessage.Key && m.down) rouse()
        ControlService.instance?.input(m)
    }
    override fun nav(key: NavKey) = rouse() || ControlService.instance?.nav(key) == true

    /** With the screen off the first press only turns it on, as on every remote control. */
    private fun rouse(): Boolean {
        if (app.getSystemService(PowerManager::class.java).isInteractive) return false
        awake.release()
        awake.acquire(MAX_AWAKE_MS)
        // Some televisions only listen to a window.
        scope.launch {
            delay(700)
            val control = ControlService.instance
            if (control != null && !app.getSystemService(PowerManager::class.java).isInteractive) control.startActivity(AskActivity.toWake(control))
        }
        return true
    }
    override fun clipboard(text: String) = copy(text)
    override suspend fun person(badge: String) = account.person(badge)

    private companion object {
        const val MAX_AWAKE_MS = 6 * 3_600_000L
        const val COME_BACK_MS = 20_000L
        const val MARK = ":settings:fragment_args_key"
        const val MARK_ARGS = ":settings:show_fragment_args"
    }
}
