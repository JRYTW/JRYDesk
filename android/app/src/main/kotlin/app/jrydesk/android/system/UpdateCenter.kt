package app.jrydesk.android.system

import android.app.PendingIntent
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.content.IntentFilter
import android.content.pm.PackageInstaller
import android.os.Build
import androidx.core.content.ContextCompat
import androidx.core.content.IntentCompat
import app.jrydesk.android.AppInfo
import app.jrydesk.core.FailureText
import app.jrydesk.core.Http
import app.jrydesk.core.KeyValueStore
import app.jrydesk.core.ServerAddress
import app.jrydesk.core.Store
import app.jrydesk.core.UpdateFile
import app.jrydesk.core.UpdateInfo
import app.jrydesk.core.UpdateKey
import app.jrydesk.core.t
import java.io.File
import java.io.IOException
import java.security.MessageDigest
import kotlin.math.abs
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext

sealed interface UpdateState {
    /** Built without a key, or no server is known. */
    data object Off : UpdateState
    data object Unknown : UpdateState
    data object Checking : UpdateState
    data object Current : UpdateState
    data class Failed(val text: String) : UpdateState
    data class Available(val release: UpdateInfo.Release, val problem: String = "") : UpdateState
    /** `part`: 0..1 of the download; null while the system installs it. */
    data class Installing(val release: UpdateInfo.Release, val part: Float?) : UpdateState
}

/** Looks for a new version, checks its signature and hash, and hands it to the installer of the system, which asks the user. */
class UpdateCenter(
    private val context: Context, private val scope: CoroutineScope, private val store: Store, private val kept: KeyValueStore, private val http: Http,
    private val key: UpdateKey? = AppInfo.updateKey, private val builtIn: ServerAddress? = AppInfo.server,
    private val folder: String = AppInfo.UPDATES_FOLDER,
) {
    private class Tampered : IOException()

    private val now = MutableStateFlow<UpdateState>(UpdateState.Off)
    val state: StateFlow<UpdateState> = now.asStateFlow()
    private val file = File(context.cacheDir, "update.apk")
    private var working: Job? = null

    init {
        file.delete()
        if (server != null && key != null) {
            // What was found on another day is shown until it is installed; the signature is checked again.
            val release = kept[FOUND]?.let { try { newer(UpdateInfo.open(it, key)) } catch (_: UpdateInfo.Failure) { null } }
            now.value = if (release != null) UpdateState.Available(release) else UpdateState.Unknown
        }
        ContextCompat.registerReceiver(context, object : BroadcastReceiver() {
            override fun onReceive(context: Context, intent: Intent) = answered(intent)
        }, IntentFilter(DONE), ContextCompat.RECEIVER_NOT_EXPORTED)
    }

    /** The key belongs to the server that the app was built for. */
    private val server: ServerAddress? get() = builtIn ?: store.prefs.value.server

    fun serverChanged() {
        if (key == null) return
        if (server == null) now.value = UpdateState.Off else if (now.value == UpdateState.Off) now.value = UpdateState.Unknown
    }

    /** At most once a day. */
    fun checkIfDue() {
        // The clock may have been set back since.
        if (abs(System.currentTimeMillis() - store.prefs.value.updateCheckedAt) >= DAY_MS) check(quietly = true)
    }

    /** The server asks for the newest version: once more now, unless it is known or was just looked for. */
    fun checkForced() {
        if (now.value is UpdateState.Available || now.value is UpdateState.Installing) return
        if (abs(System.currentTimeMillis() - store.prefs.value.updateCheckedAt) >= FORCED_MS) check(quietly = true)
    }

    fun check(quietly: Boolean = false) {
        if (working?.isActive == true) return
        val url = server?.url(UpdateInfo.path(folder, UpdateInfo.FILE_NAME))
        if (key == null || url == null) {
            now.value = UpdateState.Off
            return
        }
        val before = now.value
        now.value = UpdateState.Checking
        store.setPrefs { copy(updateCheckedAt = System.currentTimeMillis()) }
        working = scope.launch {
            now.value = try {
                val answer = http.request("GET", url, maxBytes = UpdateInfo.MAX_ENVELOPE_BYTES, timeoutMs = 20_000)
                when {
                    !answer.ok -> UpdateState.Failed(FailureText(t("無法取得更新"), 844).line)
                    else -> {
                        val text = String(answer.body)
                        val release = newer(UpdateInfo.open(text, key))
                        kept[FOUND] = text.takeIf { release != null }
                        if (release != null) UpdateState.Available(release) else UpdateState.Current
                    }
                }
            } catch (e: UpdateInfo.Failure) {
                UpdateState.Failed(
                    if (e.problem == UpdateInfo.Problem.BAD_SIGNATURE) FailureText(t("更新的簽章不正確"), 842).line else FailureText(t("更新資訊不正確"), 841).line,
                )
            } catch (_: IOException) {
                UpdateState.Failed(FailureText(t("連不上伺服器"), 401).line)
            }
            if (quietly && now.value is UpdateState.Failed) now.value = before
        }
    }

    private fun newer(info: UpdateInfo) = (if (AppInfo.TV) info.tv else info.android)?.takeIf { it.build > AppInfo.BUILD }

    // ---------------------------------------------------------------- install

    fun install(release: UpdateInfo.Release) {
        if (working?.isActive == true) return
        val url = server?.url(UpdateInfo.path(folder, release.apk.file)) ?: return
        now.value = UpdateState.Installing(release, 0f)
        working = scope.launch {
            try {
                http.download(url, file, release.apk.size) { done -> now.value = UpdateState.Installing(release, done.toFloat() / release.apk.size) }
                now.value = UpdateState.Installing(release, null)
                withContext(Dispatchers.IO) {
                    if (!matches(file, release.apk)) throw Tampered()
                    commit(file)
                }
            } catch (e: IOException) {
                now.value = UpdateState.Available(release, if (e is Tampered) FailureText(t("下載的檔案不正確"), 845).line else FailureText(t("下載不完整"), 843).line)
            } finally {
                file.delete()
            }
        }
    }

    fun cancelInstall() {
        val release = (now.value as? UpdateState.Installing)?.release ?: return
        working?.cancel()
        now.value = UpdateState.Available(release)
    }

    private fun commit(apk: File) {
        val installer = context.packageManager.packageInstaller
        val params = PackageInstaller.SessionParams(PackageInstaller.SessionParams.MODE_FULL_INSTALL).apply {
            setAppPackageName(context.packageName)
            setSize(apk.length())
        }
        installer.openSession(installer.createSession(params)).use { session ->
            session.openWrite("update", 0, apk.length()).use { out ->
                apk.inputStream().use { it.copyTo(out) }
                session.fsync(out)
            }
            val flags = PendingIntent.FLAG_UPDATE_CURRENT or if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) PendingIntent.FLAG_MUTABLE else 0
            session.commit(PendingIntent.getBroadcast(context, 0, Intent(DONE).setPackage(context.packageName), flags).intentSender)
        }
    }

    private fun answered(intent: Intent) {
        val release = (now.value as? UpdateState.Installing)?.release ?: return
        when (intent.getIntExtra(PackageInstaller.EXTRA_STATUS, PackageInstaller.STATUS_FAILURE)) {
            PackageInstaller.STATUS_PENDING_USER_ACTION ->
                IntentCompat.getParcelableExtra(intent, Intent.EXTRA_INTENT, Intent::class.java)?.let { context.startActivity(it.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)) }
            // The app is replaced and restarted by then.
            PackageInstaller.STATUS_SUCCESS -> Unit
            PackageInstaller.STATUS_FAILURE_ABORTED -> now.value = UpdateState.Available(release)
            PackageInstaller.STATUS_FAILURE_STORAGE -> now.value = UpdateState.Available(release, t("手機的空間不足"))
            PackageInstaller.STATUS_FAILURE_CONFLICT ->
                now.value = UpdateState.Available(release, FailureText(t("無法更新"), 842).line)
            else -> now.value = UpdateState.Available(release, FailureText(t("安裝未完成"), 846).line)
        }
    }

    companion object {
        private const val DAY_MS = 86_400_000L
        private const val FORCED_MS = 600_000L
        private const val FOUND = "pd.update"
        private const val DONE = "app.jrydesk.android.INSTALLED"

        fun matches(file: File, wanted: UpdateFile): Boolean {
            if (file.length() != wanted.size) return false
            val digest = MessageDigest.getInstance("SHA-256")
            file.inputStream().use { input ->
                val chunk = ByteArray(64 * 1024)
                while (true) {
                    val n = input.read(chunk)
                    if (n < 0) break
                    digest.update(chunk, 0, n)
                }
            }
            return digest.digest().joinToString("") { "%02x".format(it) } == wanted.sha256
        }
    }
}
