package app.jrydesk.core

import java.io.IOException
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Job
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.launch

data class AccountState(
    /** Null: this server knows no accounts, or nobody has asked it yet. */
    val info: AccountInfo? = null,
    /** Null: neither signed in nor a licence. */
    val me: Me? = null, val busy: Boolean = false, val error: AccountError? = null,
    /** Null: not loaded. */
    val devices: List<AccountDevice>? = null,
) {
    /** An older server has nothing to sign in to. */
    val visible get() = info != null || me != null
}

/** The account and the licence code of this device. Its pass is only ever sent to the server that it came from. */
class AccountCenter(
    private val scope: CoroutineScope, private val store: Store, private val http: Http, private val home: () -> ServerAddress?,
    private val deviceName: String, private val book: BookSync? = null, private val clock: Clock = SystemClock,
) {
    private class Kept(val server: String, val pass: String, val me: Me, val at: Long)
    private class Failure(val error: AccountError) : Exception(error.name)

    private var kept: Kept? = load()
    private var askedAt = 0L
    private val now = MutableStateFlow(AccountState(info(), mine()?.me))
    val state: StateFlow<AccountState> = now.asStateFlow()
    private var running: Job? = null

    /** For computers: which plan this device has. */
    val badge: String? get() = mine()?.me?.badge
    /** It has changed, and a computer may want to know. */
    var onBadge: (() -> Unit)? = null

    private fun mine(): Kept? = kept?.takeIf { it.server == home()?.origin }

    /** Call once, when the app starts. */
    fun start() {
        scope.launch {
            while (true) {
                refresh()
                running?.join()
                delay(if (due()) AGAIN_MS else EVERY_MS)
            }
        }
    }

    /** The app is in front again, perhaps after days. */
    fun willEnterForeground() {
        if (due()) refresh()
    }

    private fun due() = askedAt == 0L || clock.now - askedAt !in 0..<EVERY_MS

    /** Another server has been chosen. */
    fun serverChanged() {
        running?.cancel()
        running = null
        now.value = AccountState(info(), mine()?.me)
        refresh()
    }

    /** Quiet: what is known stays when the server does not answer. */
    fun refresh() {
        if (running?.isActive == true) return
        val server = home() ?: return
        running = scope.launch {
            try {
                val r = http.request("GET", server.url("$ACCOUNT_PATH/info"))
                val info = if (r.ok) AccountInfo.parse(message(String(r.body))) else null
                if (info == null && r.status != 404 && !r.ok) return@launch
                store.accountInfo = info?.let { obj("server" to server.origin, "info" to it.json) }
                now.value = now.value.copy(info = info)
                val mine = mine()
                if (info != null && mine != null) ask("GET", "/me", pass = mine.pass).let { keep(mine.pass, it) } else followBook()
                askedAt = clock.now
            } catch (e: Failure) {
                if (e.error == AccountError.SIGNED_OUT) drop()
            } catch (_: IOException) {
                // Next time.
            }
        }
    }

    // --------------------------------------------------------------- sign-in

    /** The address to open in the browser of the system. */
    fun beginSignIn(): String? {
        val server = home() ?: return null
        val signIn = SignIn.begin(server, clock.now)
        // It may take the memory of this app away while the browser is in front.
        store.signIn = signIn.json
        now.value = now.value.copy(error = null)
        return signIn.url
    }

    /** What the browser came back with. False when it does not belong to a sign-in from here: then nothing happens. */
    fun finishSignIn(link: String): Boolean {
        val signIn = SignIn.parse(store.signIn) ?: return false
        if (signIn.server != home()?.origin || clock.now - signIn.at !in 0..SIGN_IN_MS) return false
        val code = SignInAnswer.code(link, signIn.state)
        val problem = SignInAnswer.problem(link, signIn.state)
        if (code == null && problem == null) return false
        store.signIn = null
        if (code == null) {
            now.value = now.value.copy(error = if (problem == "cancelled") AccountError.CANCELLED else AccountError.UNREACHABLE)
            return true
        }
        work { welcome(ask("POST", "/token", obj("code" to code, "verifier" to signIn.verifier, "device" to device()), mine()?.pass)) }
        return true
    }

    fun enterLicence(text: String) {
        val code = LicenceCode.normalize(text) ?: return fail(AccountError.LICENCE_UNKNOWN)
        work { welcome(ask("POST", "/licence", obj("code" to code, "device" to device()), mine()?.pass)) }
    }

    private fun device() = obj("id" to store.deviceId, "name" to deviceName.cut(64), "kind" to DeviceKind.ANDROID)

    private fun welcome(answer: Json.Obj?) {
        val pass = answer?.get("pass").b64(43, 43) ?: throw Failure(AccountError.UNREACHABLE)
        keep(pass, answer?.get("me"))
    }

    // --------------------------------------------------------------- actions

    /** The licence code stays, if there is one. */
    fun signOut() = leave("POST", "/signout")
    fun removeLicence() = leave("DELETE", "/licence")

    private fun leave(method: String, path: String) = work {
        val mine = mine() ?: return@work
        val rest = ask(method, path, pass = mine.pass)
        if (rest == null) drop() else keep(mine.pass, rest)
    }

    fun loadDevices() = work { devices() }

    private suspend fun devices() {
        val list = (ask("GET", "/devices", pass = mine()?.pass)?.get("devices") as? Json.Arr)?.items.orEmpty()
        now.value = now.value.copy(devices = list.take(MAX_DEVICES).mapNotNull(AccountDevice::parse).sortedWith(compareByDescending<AccountDevice> { it.current }.thenByDescending { it.seenAt }))
    }

    /** Signs another device out. */
    fun removeDevice(id: String) = work {
        try {
            ask("DELETE", "/devices/$id", pass = mine()?.pass)
        } catch (e: Failure) {
            // Gone already is as good.
            if (e.error != AccountError.NOT_FOUND) throw e
        }
        devices()
    }

    /** Everything that the server keeps about this person. */
    fun deleteAccount() = work {
        val mine = mine() ?: return@work
        ask("DELETE", "", pass = mine.pass)
        // A licence code may be left.
        try {
            keep(mine.pass, ask("GET", "/me", pass = mine.pass))
        } catch (e: Failure) {
            if (e.error != AccountError.SIGNED_OUT) throw e
            drop()
        }
    }

    fun clearError() {
        now.value = now.value.copy(error = null)
    }

    private fun fail(error: AccountError) {
        now.value = now.value.copy(error = error)
    }

    private fun work(job: suspend () -> Unit) {
        running?.cancel()
        now.value = now.value.copy(busy = true, error = null)
        running = scope.launch {
            val error = try {
                job()
                null
            } catch (e: Failure) {
                if (e.error == AccountError.SIGNED_OUT) drop()
                e.error
            } catch (_: IOException) {
                AccountError.UNREACHABLE
            }
            now.value = now.value.copy(busy = false, error = error)
        }
    }

    /** Null when the answer has no content. */
    private suspend fun ask(method: String, path: String, body: Json? = null, pass: String? = null): Json.Obj? {
        val server = home() ?: throw Failure(AccountError.UNREACHABLE)
        val headers = HashMap<String, String>()
        if (pass != null) headers["Authorization"] = "Bearer $pass"
        if (body != null) headers["Content-Type"] = "application/json"
        val r = http.request(method, server.url(ACCOUNT_PATH + path), headers, body?.stringify()?.toByteArray())
        if (!r.ok) throw Failure(AccountError.of(r))
        return if (r.status == 204) null else message(String(r.body)) ?: throw Failure(AccountError.UNREACHABLE)
    }

    // ----------------------------------------------------------------- state

    private fun keep(pass: String, answer: Json?) {
        val server = home()?.origin ?: return
        val me = Me.parse(answer) ?: throw Failure(AccountError.UNREACHABLE)
        val before = mine()?.me
        kept = Kept(server, pass, me, clock.now)
        store.account = obj("server" to server, "pass" to pass, "me" to me.json, "at" to clock.now)
        now.value = now.value.copy(me = me, error = null, devices = now.value.devices.takeIf { me.account != null && me.account.id == before?.account?.id })
        followBook()
        if (before?.badge != me.badge) onBadge?.invoke()
    }

    private fun drop() {
        kept = null
        store.account = null
        now.value = now.value.copy(me = null, error = null, devices = null)
        followBook()
    }

    /** All devices of an account share one list of computers. */
    private fun followBook() {
        val me = mine()?.me
        book?.follow(me?.takeIf { it.account != null }?.book?.let(SyncKey::parse), home())
    }

    private fun load(): Kept? {
        val o = store.account ?: return null
        return Kept(o["server"].str(4096, 1)?.let(ServerAddress::current) ?: return null, o["pass"].b64(43, 43) ?: return null, Me.parse(o["me"]) ?: return null, o["at"].size() ?: 0)
    }

    private fun info(): AccountInfo? = store.accountInfo?.takeIf { it["server"].str(4096)?.let(ServerAddress::current) == home()?.origin }?.let { AccountInfo.parse(it["info"]) }

    private companion object {
        const val EVERY_MS = 6 * 3600_000L
        const val AGAIN_MS = 5 * 60_000L
        /** The server waits ten minutes for the browser. */
        const val SIGN_IN_MS = 15 * 60_000L
        const val MAX_DEVICES = 200
    }
}
