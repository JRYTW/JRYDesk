package app.jrydesk.core.host

import app.jrydesk.core.AuthMethod
import app.jrydesk.core.Clock
import app.jrydesk.core.DeskCrypto
import app.jrydesk.core.SessionLevel
import kotlin.math.min

/** How a session proved itself. Resuming keeps the way of the session it resumes. */
enum class Way { ONE_TIME, UNATTENDED, PROMPT }

data class Trusted(val deviceId: String, val name: String, val token: String)

internal sealed interface Verdict {
    class Let(val key: ByteArray, val proof: String, val way: Way, val resumed: Boolean, val level: SessionLevel? = null) : Verdict
    data object Wrong : Verdict
    class Locked(val retryAfterMs: Long) : Verdict
}

/** Passwords and tokens of this device. The same rules as on Windows (auth.ts). */
internal class HostAuth(val salt: String, private val clock: Clock) {
    private class Resume(val key: ByteArray, val way: Way, var until: Long?, var level: SessionLevel?)

    var password = ""
        private set
    private var oneTime: ByteArray? = null
    var unattended: ByteArray? = null
        private set
    private var failures = 0
    private var lockedUntil = 0L
    private val resume = HashMap<String, Resume>()
    var trusted: List<Trusted> = emptyList()
        private set
    var onTrusted: () -> Unit = {}

    fun useOneTime(password: String, key: ByteArray?) {
        this.password = password
        oneTime = key
    }

    fun load(key: ByteArray?, devices: List<Trusted>) {
        unattended = key
        trusted = devices
    }

    /** Whoever came in with the password before is out. */
    fun useUnattended(key: ByteArray?) {
        unattended = key
        trusted = emptyList()
        resume.entries.removeAll { it.value.way == Way.UNATTENDED }
    }

    /**
     * Tokens are outside the lockout: 256 random bits cannot be guessed, and a stranger's failures must not shut out trusted
     * devices. For passwords, a locked host answers before looking at the proof, so the reply says nothing about it.
     */
    fun check(ctx: DeskCrypto.Context, mac: String): Verdict {
        if (ctx.method == AuthMethod.TOKEN) return token(ctx, mac)
        val wait = lockedUntil - clock.now
        if (wait > 0) return Verdict.Locked(wait)
        // Both comparisons always run, so timing does not tell which password exists.
        val one = matches(oneTime, ctx, mac)
        val fixed = matches(unattended, ctx, mac)
        val key = if (fixed) unattended else if (one) oneTime else null
        if (key == null) return failed()
        failures = 0
        lockedUntil = 0
        return Verdict.Let(key, DeskCrypto.hostProof(key, ctx), if (fixed) Way.UNATTENDED else Way.ONE_TIME, false)
    }

    private fun failed(): Verdict {
        if (++failures < MAX_FAILURES) return Verdict.Wrong
        val ms = min(MAX_LOCK_MS, FIRST_LOCK_MS shl min(20, failures - MAX_FAILURES))
        lockedUntil = clock.now + ms
        return Verdict.Locked(ms)
    }

    private fun token(ctx: DeskCrypto.Context, mac: String): Verdict {
        val live = resume[ctx.deviceId]?.takeIf { r -> r.until?.let { it > clock.now } != false }
        val stored = trusted.firstOrNull { it.deviceId == ctx.deviceId }?.let { DeskCrypto.fromBase64Url(it.token) }
        val again = matches(live?.key, ctx, mac)
        val known = matches(stored, ctx, mac)
        return when {
            again && live != null -> Verdict.Let(live.key, DeskCrypto.hostProof(live.key, ctx), live.way, true, live.level)
            known && stored != null -> Verdict.Let(stored, DeskCrypto.hostProof(stored, ctx), Way.UNATTENDED, false)
            else -> Verdict.Wrong
        }
    }

    private fun matches(key: ByteArray?, ctx: DeskCrypto.Context, mac: String): Boolean {
        val same = DeskCrypto.safeEqual(DeskCrypto.clientProof(key ?: ByteArray(32), ctx), mac)
        return key != null && same
    }

    /** `level`: what the user gave to this device; null: what is usual for the way in. */
    fun issueResume(deviceId: String, way: Way, level: SessionLevel?): String {
        val key = resume[deviceId]?.key ?: DeskCrypto.randomBytes(32)
        resume[deviceId] = Resume(key, way, null, level)
        return DeskCrypto.toBase64Url(key)
    }

    /** The user gives it something else; that holds when it comes back, too. */
    fun keep(deviceId: String, level: SessionLevel) {
        resume[deviceId]?.level = level
    }

    /** The link broke: the token goes on for a while. */
    fun parkResume(deviceId: String) {
        resume[deviceId]?.until = clock.now + RESUME_MS
    }

    fun dropResume(deviceId: String) {
        resume.remove(deviceId)
    }

    /** Null unless this session came in with the unattended password. */
    fun trust(deviceId: String, name: String, way: Way): String? {
        if (way != Way.UNATTENDED || unattended == null) return null
        trusted.firstOrNull { it.deviceId == deviceId }?.let { return it.token }
        val token = DeskCrypto.randomToken()
        trusted = (listOf(Trusted(deviceId, name, token)) + trusted).take(MAX_TRUSTED)
        onTrusted()
        return token
    }

    fun forget(deviceId: String) {
        dropResume(deviceId)
        trusted = trusted.filter { it.deviceId != deviceId }
        onTrusted()
    }

    companion object {
        const val RESUME_MS = 10 * 60_000L
        const val MAX_FAILURES = 5
        const val FIRST_LOCK_MS = 60_000L
        const val MAX_LOCK_MS = 60 * 60_000L
        const val MAX_TRUSTED = 50
        const val ITERATIONS = 100_000

        /** No i, l, o, 0, 1; lower case so a phone keyboard needs no shift. */
        private const val ALPHABET = "abcdefghjkmnpqrstuvwxyz23456789"

        fun password(length: Int = 8): String = buildString {
            while (this.length < length) for (b in DeskCrypto.randomBytes(length * 2)) {
                val v = b.toInt() and 0xFF
                if (v < 256 - 256 % ALPHABET.length && this.length < length) append(ALPHABET[v % ALPHABET.length])
            }
        }
    }
}

/** Keeps strangers from burying the user under questions: one at a time, then a growing pause. */
internal class PromptGate(private val clock: Clock) {
    var open = false
        private set
    private var denials = 0
    private var until = 0L

    val waitMs get() = (until - clock.now).coerceAtLeast(0)

    fun ask() {
        open = true
    }

    fun done(accepted: Boolean) {
        open = false
        if (accepted) {
            denials = 0
            return
        }
        until = clock.now + min(10 * 60_000L, 30_000L shl min(20, denials))
        denials++
    }
}
