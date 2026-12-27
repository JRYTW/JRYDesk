package app.jrydesk.android

import android.app.UiModeManager
import android.content.ActivityNotFoundException
import android.content.Context
import android.content.Intent
import android.net.Uri
import android.os.Build
import android.provider.Settings
import android.view.KeyEvent
import androidx.core.net.toUri
import app.jrydesk.android.link.AppLinks
import app.jrydesk.android.link.Recorder
import app.jrydesk.android.link.WebHttp
import app.jrydesk.android.system.Clip
import app.jrydesk.android.system.Files
import app.jrydesk.android.system.PlainStore
import app.jrydesk.android.system.SecureStore
import app.jrydesk.android.system.SessionService
import app.jrydesk.android.system.UpdateCenter
import app.jrydesk.android.system.printPdf
import app.jrydesk.core.AccountCenter
import app.jrydesk.core.BookSync
import app.jrydesk.core.ClipState
import app.jrydesk.core.DeskAddress
import app.jrydesk.core.DeskAddressException
import app.jrydesk.core.FailureText
import app.jrydesk.core.Look
import app.jrydesk.core.Offer
import app.jrydesk.core.OfferKind
import app.jrydesk.core.PeerLink
import app.jrydesk.core.Phase
import app.jrydesk.core.PresenceWatch
import app.jrydesk.core.Recording
import app.jrydesk.core.Saved
import app.jrydesk.core.ServerAddress
import app.jrydesk.core.ServerLink
import app.jrydesk.core.SessionController
import app.jrydesk.core.SessionPlatform
import app.jrydesk.core.Store
import app.jrydesk.core.SyncKey
import app.jrydesk.core.Theme
import app.jrydesk.core.ToastAction
import app.jrydesk.core.TransferCenter
import app.jrydesk.core.t
import app.jrydesk.core.text
import java.io.File
import java.io.IOException
import java.text.SimpleDateFormat
import java.util.Date
import java.util.Locale
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.distinctUntilChanged
import kotlinx.coroutines.flow.drop
import kotlinx.coroutines.flow.map
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext

/** Whether the server answers: the weather in the light box of the home screen. */
enum class ServerStatus { UNSET, CHECKING, ONLINE, OFFLINE }

/** Everything that lives as long as the app: the session, what is stored, and what the screens need of the phone. */
class AppModel(private val app: App) : SessionPlatform {
    val scope = CoroutineScope(SupervisorJob() + Dispatchers.Main.immediate)
    private val plain = PlainStore(app)
    val store = Store(plain, SecureStore(app))
    private val words = Words(app)
    val links = AppLinks(app) { store.prefs.value.hardware }
    val files = Files(app)
    val clip = Clip(app)
    val session = SessionController(store, links, deviceName(), scope, TransferCenter(scope, Dispatchers.IO, files.transfers))
    val book = BookSync(scope, store, WebHttp, { server })
    val account = AccountCenter(scope, store, WebHttp, { server }, deviceName(), book)
    val presence = PresenceWatch(scope, store, WebHttp, { server })
    val updates = UpdateCenter(app, scope, store, plain, WebHttp)

    private val status = MutableStateFlow(if (server == null) ServerStatus.UNSET else ServerStatus.CHECKING)
    val serverStatus: StateFlow<ServerStatus> = status.asStateFlow()
    private var watching: Job? = null
    /** The scanned code of a synced list that the user has not agreed to yet. */
    val joining = MutableStateFlow<String?>(null)
    /** The browser has come back from the sign-in, and what came of it is on the page of the account. */
    val returned = MutableStateFlow(false)
    /** A computer that another app wants to be connected to. */
    val invited = MutableStateFlow<ServerLink?>(null)

    init {
        applyLook(store.prefs.value.look)
        session.platform = this
        session.badge = { account.badge }
        account.onBadge = session::showBadge
        book.start()
        account.start()
        scope.launch { store.prefs.map { it.look }.distinctUntilChanged().drop(1).collect(::applyLook) }
        scope.launch(Dispatchers.IO) { files.clearOld() }
        scope.launch {
            session.state.map { it.phase == Phase.CONNECTED }.distinctUntilChanged().collect { if (it) keepAlive() }
        }
        scope.launch {
            // The next session may be with another computer.
            session.state.map { it.phase == Phase.CONNECTED || it.phase == Phase.RECONNECTING }.distinctUntilChanged().collect { if (!it) links.forget() }
        }
    }

    /** The language, and the paper that the system shows before the app has drawn anything. */
    private fun applyLook(look: Look) {
        words.use(look.language)
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.S) return
        app.getSystemService(UiModeManager::class.java).setApplicationNightMode(
            when (look.theme) {
                Theme.LIGHT -> UiModeManager.MODE_NIGHT_NO
                Theme.DARK -> UiModeManager.MODE_NIGHT_YES
                Theme.SYSTEM -> UiModeManager.MODE_NIGHT_AUTO
            },
        )
    }

    /** The languages of the system may be others now. */
    fun configurationChanged() = words.use(store.prefs.value.look.language)

    /** Coming back from the background, a reconnect already has the service; the system would refuse a new one. */
    private fun keepAlive() {
        try {
            SessionService.start(app)
        } catch (_: IllegalStateException) {
            // Only possible when the user left in the very moment of the login. The app then lives as long as the system lets it.
        }
    }

    private fun deviceName(): String =
        Settings.Global.getString(app.contentResolver, Settings.Global.DEVICE_NAME)?.takeIf { it.isNotBlank() } ?: "${Build.MANUFACTURER} ${Build.MODEL}"

    // ------------------------------------------------------------- foreground

    /** The question to the server is asked again whenever somebody comes back to the app, and once a minute meanwhile. */
    fun enterForeground() {
        session.willEnterForeground()
        account.willEnterForeground()
        book.sync()
        updates.checkIfDue()
        watching?.cancel()
        watching = scope.launch {
            while (true) {
                checkServer()
                delay(60_000)
            }
        }
    }

    fun enterBackground() {
        watching?.cancel()
        session.didEnterBackground()
    }

    // ----------------------------------------------------------------- server

    /** For ids without an address. */
    val server: ServerAddress? get() = store.prefs.value.server ?: AppInfo.server

    fun setServer(server: ServerAddress?) {
        store.setPrefs { copy(server = server.takeIf { it != AppInfo.server }) }
        updates.serverChanged()
        account.serverChanged()
        enterForeground()
    }

    private suspend fun checkServer() {
        val url = server?.url("/api/health")
        if (url == null) {
            status.value = ServerStatus.UNSET
            return
        }
        if (status.value != ServerStatus.ONLINE) status.value = ServerStatus.CHECKING
        val ok = try {
            WebHttp.request("GET", url, maxBytes = 4096, timeoutMs = 8000).let { it.ok && HEALTHY.containsMatchIn(String(it.body)) }
        } catch (_: IOException) {
            false
        }
        status.value = if (ok) ServerStatus.ONLINE else ServerStatus.OFFLINE
    }

    // ------------------------------------------------------------- connecting

    /** Why nothing was started. `noServer`: there is only an id, and no server is known. */
    class Refusal(val text: FailureText)

    /** Connects to what was typed, scanned or opened as a link. Null when that is under way. */
    fun connect(typed: String): Refusal? = try {
        connect(DeskAddress.parse(typed))
    } catch (e: DeskAddressException) {
        Refusal(e.error.text)
    }

    fun connect(address: DeskAddress): Refusal? {
        val server = address.server ?: store.host(address.hostId)?.server ?: server ?: return Refusal(NO_SERVER)
        session.connect(server, address.hostId, address.password)
        return null
    }

    /** The code on the computer names its server, which from then on also serves ids typed by hand. */
    fun connect(scanned: ServerLink): Refusal? {
        if (server == null) setServer(scanned.server)
        val id = scanned.hostId ?: return null
        return connect(DeskAddress(id, scanned.server, scanned.password))
    }

    /** What a QR code or a link may say. False when it is neither. */
    fun open(text: String): Boolean {
        if (SyncKey.parseLink(text) != null) {
            // Who scans a code for a computer has not asked to share the list, so the page asks first.
            joining.value = text
            return true
        }
        val link = ServerLink.parseOrNull(text) ?: return false
        connect(link)?.let { session.toast(it.text.line) }
        return true
    }

    // --------------------------------------------------------------- account

    /** Opens the page of the server in the browser, which leads to Google and back here. */
    fun signIn(context: Context) {
        val url = account.beginSignIn() ?: return
        try {
            context.startActivity(Intent(Intent.ACTION_VIEW, url.toUri()).addCategory(Intent.CATEGORY_BROWSABLE))
        } catch (_: ActivityNotFoundException) {
            session.toast(t("沒有瀏覽器"))
        }
    }

    /** A link from another app. Any app can send one, and it would end the session that is open, so the user is asked first. */
    fun receive(text: String): Boolean {
        val link = if (SyncKey.parseLink(text) == null) ServerLink.parseOrNull(text) else null
        if (link == null) return open(text).also { ok ->
            // The home screen asks, and that may be a while.
            if (ok && session.state.value.phase != Phase.IDLE) session.toast(t("結束連線後再詢問是否加入清單"))
        }
        // Without a computer it is only of use to an app that knows no server.
        if (link.hostId != null || server == null) invited.value = link
        return true
    }

    fun accept(link: ServerLink) {
        invited.value = null
        connect(link)?.let { session.toast(it.text.line) }
    }

    /** Null when the computer cannot be woken from here. */
    fun wakeable(hostId: String): ServerAddress? = store.host(hostId)?.takeIf { it.wake != null }?.let { it.server ?: server }

    fun wake(hostId: String) {
        session.wake(wakeable(hostId) ?: return, hostId)
    }

    // ------------------------------------------------------------ to the phone

    /** `secret`: the system does not show it while it says that something was copied. */
    fun copyToPhone(text: String, secret: Boolean = false) {
        clip.copy(text, secret)
        // Newer versions of Android show what was copied themselves.
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.TIRAMISU) session.toast(t("已複製到手機"))
    }

    fun openSaved(uri: Uri) {
        if (!files.open(app.activity ?: app, uri)) session.toast(t("沒有能開啟這種檔案的 App"))
    }

    fun shareSaved(uri: Uri) {
        files.send(app.activity ?: app, uri)
    }

    /** Into 下載/JRYDesk, or through the page that asks where, on phones without that folder. */
    fun keep(name: String, file: File) {
        if (!files.hasDownloads) return askPlace(name, file)
        scope.launch {
            val saved = withContext(Dispatchers.IO) {
                try {
                    files.keep(name, file)
                } catch (_: IOException) {
                    null
                }
            }
            session.toast(if (saved != null) t("已存到「{place}」", "place" to saved.place.orEmpty()) else t("無法儲存「{name}」", "name" to name))
        }
    }

    /** The system asks at most twice in the life of an app; once is enough. */
    var askedForNotifications: Boolean
        get() = plain[ASKED] != null
        set(value) {
            plain[ASKED] = "1".takeIf { value }
        }
    private val developing = MutableStateFlow(plain[DEVELOPER] != null)
    /** Shows the settings that are not meant for everyday use. */
    val developer: StateFlow<Boolean> = developing.asStateFlow()

    fun setDeveloper(on: Boolean) {
        plain[DEVELOPER] = "1".takeIf { on }
        developing.value = on
    }
    /** What to do with the files that the user is choosing just now. */
    var onPicked: ((List<Uri>) -> Unit)? = null
    /** Hardware keys while the remote screen is in front. True: used up. */
    var onKey: ((KeyEvent) -> Boolean)? = null
    /** Set by the activity, which alone can ask the user for a place. */
    var askPlace: (name: String, file: File) -> Unit = { _, _ -> }

    // --------------------------------------------------------------- clipboard

    override fun clipArrived(offer: ClipState.Offered) {
        val text = offerText(offer.offer)
        val saved = offer.saved
        when (offer.step) {
            ClipState.Step.THERE -> session.toast(t("電腦複製了{text}", "text" to text), actions = listOf(ToastAction(t("取回"), ::fetchClip)), key = "clip")
            ClipState.Step.FAILED -> session.toast(t("無法取回{text}", "text" to text), actions = listOf(ToastAction(t("重試"), ::fetchClip)), key = "clip")
            ClipState.Step.READY -> if (saved != null) {
                if (offer.offer.kind == OfferKind.IMAGE && saved.file != null) {
                    copyPicture(saved, t("已取回電腦複製的圖片"))
                } else {
                    session.toast(t("已取回{text}，存到「{place}」", "text" to text, "place" to saved.place.orEmpty()), actions = savedActions(saved), key = "clip")
                }
            }
            ClipState.Step.COMING -> Unit
        }
    }

    /** Pictures stay private and go to the clipboard; files go where the user finds them. */
    fun fetchClip() {
        val offer = session.state.value.clip.offer?.offer ?: return
        session.clip.fetch(if (offer.kind == OfferKind.IMAGE || !files.hasDownloads) null else files::downloads)
    }

    fun copyPicture(saved: Saved, done: String? = null) {
        val picture = saved.file ?: return
        scope.launch {
            val text = try {
                files.lend(picture, clip::copy)
                done
            } catch (_: IOException) {
                FailureText(t("無法放到剪貼簿"), 812).line
            }
            text?.let { session.toast(it, key = "clip") }
        }
    }

    fun savedActions(saved: Saved): List<ToastAction> = files.uri(saved)?.let { uri ->
        listOf(ToastAction(t("開啟")) { openSaved(uri) }, ToastAction(t("分享")) { shareSaved(uri) })
    }.orEmpty()

    /** Pictures and files of the phone, to the clipboard of the computer. */
    fun sendToClipboard(uris: List<Uri>) {
        if (uris.isEmpty()) return
        scope.launch {
            val sources = read { uris.map(files::source) } ?: return@launch
            val image = sources.size == 1 && app.contentResolver.getType(uris[0]) == "image/png"
            val name = if (sources.size == 1) sources[0].rel else t("{n} 個檔案", "n" to sources.size)
            val ok = session.clip.put(if (image) OfferKind.IMAGE else OfferKind.FILES, name, sources) ?: return@launch
            if (!ok) return@launch session.toast(if (image) t("無法把圖片放到電腦的剪貼簿") else t("無法把檔案放到電腦的剪貼簿"))
            val paste = ToastAction(t("在電腦上貼上")) { session.input.combo(listOf("ControlLeft", "KeyV")) }
            session.toast(t("已放到電腦的剪貼簿"), actions = if (session.state.value.permissions.input) listOf(paste) else emptyList())
        }
    }

    // ------------------------------------------------------------------- files

    fun upload(uris: List<Uri>, dir: String) {
        scope.launch { read { uris.map(files::source) }?.forEach { session.transfers.upload(it, dir) } }
    }

    fun uploadFolder(tree: Uri, dir: String) {
        scope.launch { read { files.folder(tree) }?.let { (name, sources) -> session.transfers.uploadFolder(name, sources, dir) } }
    }

    private suspend fun <T> read(job: () -> T): T? = withContext(Dispatchers.IO) {
        try {
            job()
        } catch (_: IOException) {
            null
        }
    } ?: null.also { session.toast(t("無法讀取選擇的檔案")) }

    // ---------------------------------------------------- printing, recording

    override fun printArrived(offer: Offer, saved: Saved) {
        val file = saved.file ?: return
        val print = ToastAction(t("列印")) { app.activity?.let { printPdf(it, offer.name, file) } }
        session.toast(
            t("電腦印出了「{name}」", "name" to offer.name), actions = listOf(print, ToastAction(t("儲存")) { keep(offer.name, file) }),
            stay = true, key = SessionController.printKey(offer.id),
        )
    }

    override suspend fun record(peer: PeerLink, width: Int, height: Int, sound: Boolean, failed: () -> Unit): Recording {
        val name = "JRYDesk ${SimpleDateFormat("yyyy-MM-dd HH.mm.ss", Locale.ROOT).format(Date())}.mp4"
        val video = withContext(Dispatchers.IO) { files.Video(name) }
        val recorder = try {
            Recorder.start(links, video.descriptor, width, height, sound) { scope.launch { failed() } }
        } catch (e: IOException) {
            video.close(keep = false)
            throw e
        }
        return object : Recording {
            override suspend fun stop() {
                try {
                    recorder.stop()
                } catch (e: IOException) {
                    video.close(keep = false)
                    throw e
                }
                video.close(keep = true)
                val actions = listOf(ToastAction(t("開啟")) { openSaved(video.uri) }, ToastAction(t("分享")) { shareSaved(video.uri) })
                session.toast(if (files.hasDownloads) t("錄影已存到「影片/JRYDesk」") else t("錄影完成"), actions = actions, stay = !files.hasDownloads, key = "record $name")
            }
        }
    }

    private companion object {
        const val ASKED = "pd.asked"
        const val DEVELOPER = "pd.developer"
        val HEALTHY = Regex("\"ok\"\\s*:\\s*true")
        val NO_SERVER get() = FailureText(t("請掃描電腦上的 QR code"), 608)
    }
}

fun offerText(offer: Offer): String {
    if (offer.kind == OfferKind.IMAGE) return t("一張圖片")
    val top = offer.items.filter { '/' !in it.rel }
    val one = top.singleOrNull() ?: return t("{n} 個項目", "n" to top.size)
    return if (one.dir) t("資料夾「{name}」", "name" to one.rel) else "「${one.rel}」"
}
