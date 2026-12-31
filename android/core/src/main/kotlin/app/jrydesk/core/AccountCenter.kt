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
    /** The person has just proven once more whose account it is, and may delete it. */
    val sure: Boolean = false,
    /** This device has no browser, and waits for somebody who signs it in on a phone. */
    val tv: TvCode? = null,
) {
    /** An older server has nothing to sign in to. */
    val visible get() = info != null || me != null
    /** Nobody is signed in here, and the server lets no such devices in. */
    val out get() = info?.signIn == true && !info.guests && me == null
    /** Everything is open: a paid plan, or a server without plans. */
    val member get() = info?.limits != true || (me?.plan ?: Plan.FREE) != Plan.FREE
}

/** `url` opens the page with the code already in it; `place` is what somebody can type instead. */
data class TvCode(val code: String, val url: String, val place: String)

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
    private var ticket = ""

    /** For computers: which plan this device has. */
    val badge: String? get() = mine()?.me?.badge
    /** Only for that server itself, never for one of its computers. */
    fun pass(server: ServerAddress): String? = kept?.takeIf { it.server == server.origin }?.pass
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
                if (e.error.gone) drop()
            } catch (_: IOException) {
                // Next time.
            }
        }
    }

    // --------------------------------------------------------------- sign-in

    /** The address to open in the browser of the system. */
    fun beginSignIn(again: Boolean = false): String? {
        val server = home() ?: return null
        val signIn = SignIn.begin(server, clock.now, again)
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
        if (signIn.again) work {
            ticket = ask("POST", "/confirm", obj("code" to code, "verifier" to signIn.verifier), mine()?.pass)?.get("ticket").str(200, 1) ?: throw Failure(AccountError.UNREACHABLE)
            now.value = now.value.copy(sure = true)
        } else work {
            // Whoever signs in hears again what their plan brings.
            store.setPrefs { copy(welcomed = false) }
            welcome(ask("POST", "/token", obj("code" to code, "verifier" to signIn.verifier, "device" to device()), mine()?.pass))
        }
        return true
    }

    private var pairing: Job? = null

    /** For a television: shows a code, and another one when it is too old, until somebody has signed in with it or [endTv]. */
    fun beginTv() {
        if (pairing?.isActive == true) return
        now.value = now.value.copy(error = null)
        pairing = scope.launch {
            try {
                while (true) if (pair()) break
            } catch (e: Failure) {
                fail(e.error)
            } finally {
                now.value = now.value.copy(tv = null)
            }
        }
    }

    fun endTv() {
        pairing?.cancel()
        pairing = null
    }

    /** False: nobody came in time. */
    private suspend fun pair(): Boolean {
        val server = home() ?: throw Failure(AccountError.UNREACHABLE)
        val verifier = DeskCrypto.randomToken()
        val state = DeskCrypto.randomToken()
        val made = try {
            ask("POST", "/tv", obj("state" to state, "challenge" to SignIn.challengeOf(verifier), "name" to deviceName.cut(64)))
        } catch (_: IOException) {
            delay(TV_ASK_MS)
            return false
        }
        val code = made?.get("code").str(8, 8)?.takeIf { it.all { c -> c in 'A'..'Z' || c in '0'..'9' } } ?: throw Failure(AccountError.UNREACHABLE)
        now.value = now.value.copy(tv = TvCode("${code.take(4)}-${code.drop(4)}", "${server.origin}$TV_PATH?code=$code", server.origin.substringAfter("://") + TV_PATH))
        while (true) {
            delay(TV_ASK_MS)
            val answer = try {
                ask("POST", "/tv/answer", obj("code" to code, "state" to state))
            } catch (_: IOException) {
                continue
            } catch (e: Failure) {
                if (e.error == AccountError.EXPIRED) return false
                // Too many at once, or the server is just starting.
                if (e.error == AccountError.RATE_LIMITED || e.error == AccountError.UNREACHABLE) continue
                throw e
            }
            when (answer?.get("error").str(40, 1)) {
                null -> Unit
                "cancelled" -> throw Failure(AccountError.CANCELLED)
                else -> throw Failure(AccountError.UNREACHABLE)
            }
            val grant = answer?.get("code").b64(43, 43) ?: continue
            store.setPrefs { copy(welcomed = false) }
            work { welcome(ask("POST", "/token", obj("code" to grant, "verifier" to verifier, "device" to device()), mine()?.pass)) }
            return true
        }
    }

    fun enterLicence(text: String) {
        val code = LicenceCode.normalize(text) ?: return fail(AccountError.LICENCE_UNKNOWN)
        work { welcome(ask("POST", "/licence", obj("code" to code, "device" to device()), mine()?.pass))
        }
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

    /** Takes back what the second sign-in proved. */
    fun keepAccount() {
        ticket = ""
        now.value = now.value.copy(sure = false, error = null)
    }

    /** Everything that the server keeps about this person. `email`: typed by them. */
    fun deleteAccount(email: String) = work {
        val mine = mine() ?: return@work
        try {
            ask("DELETE", "", obj("ticket" to ticket, "email" to email), mine.pass)
        } catch (e: Failure) {
            if (e.error == AccountError.EXPIRED) now.value = now.value.copy(sure = false)
            throw e
        }
        ticket = ""
        now.value = now.value.copy(sure = false)
        // A licence code may be left.
        try {
            keep(mine.pass, ask("GET", "/me", pass = mine.pass))
        } catch (e: Failure) {
            if (!e.error.gone) throw e
            drop()
        }
    }

    /** Of this device; '' without an account. For the server only. */
    val pass: String get() = mine()?.pass ?: ""

    /** The name behind a badge that somebody showed. */
    suspend fun person(badge: String): String? = try {
        (ask("POST", "/person", obj("badge" to badge))?.get("name") as? Json.Str)?.value?.trim()?.ifEmpty { null }
    } catch (_: Failure) {
        null
    } catch (_: IOException) {
        null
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
                if (e.error.gone) drop()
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
        const val TV_PATH = "/tv"
        const val TV_ASK_MS = 3000L
    }
}
