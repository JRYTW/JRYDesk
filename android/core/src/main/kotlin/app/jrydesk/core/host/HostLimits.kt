package app.jrydesk.core.host

import app.jrydesk.core.Clock
import app.jrydesk.core.DeskCrypto
import app.jrydesk.core.Ed25519
import app.jrydesk.core.HostPlan
import app.jrydesk.core.Json
import app.jrydesk.core.Plan
import app.jrydesk.core.after
import app.jrydesk.core.bool
import app.jrydesk.core.message
import app.jrydesk.core.obj
import app.jrydesk.core.oneOf
import app.jrydesk.core.size
import app.jrydesk.core.str
import java.text.SimpleDateFormat
import java.util.Calendar
import java.util.Locale
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Job

/** The plan that the server certifies to a device. */
internal data class Badge(val device: String, val plan: Plan, val until: Long, val signedIn: Boolean) {
    companion object {
        /** Null: forged, expired, or of another device. */
        fun read(text: String, badgeKey: String, device: String, now: Long): Badge? {
            val payload = text.substringBefore('.')
            val key = DeskCrypto.fromBase64Url(badgeKey) ?: return null
            val signature = DeskCrypto.fromBase64Url(text.substringAfter('.', "")) ?: return null
            if (!Ed25519.verify(key, payload.toByteArray(), signature)) return null
            val o = DeskCrypto.fromBase64Url(payload)?.let { message(String(it)) } ?: return null
            val badge = Badge(o["device"].str(64) ?: return null, o["plan"].oneOf() ?: return null, o["until"].size() ?: return null, o["signedIn"].bool() == true)
            return badge.takeIf { it.device == device && it.until > now }
        }
    }
}

/**
 * Ends connections of the free plan after a while, with the rules of session-limit.ts: without an account on either side all
 * connections of a day share one time, with one each connection has its own. A plan of either side lifts the limit.
 */
internal class HostLimits(
    private val scope: CoroutineScope, private val clock: Clock, private val plan: () -> HostPlan?, used: Json?, private val keep: (Json) -> Unit,
    private val over: (id: String, guest: Boolean) -> Unit, private val changed: (id: String) -> Unit,
) {
    private enum class Tier { GUEST, FREE }
    private inner class Seat(val id: String, val device: String, var since: Long) {
        var paid = false
        var signedIn = false
        var tier: Tier? = null
        var endsAt: Long? = null
        var timer: Job? = null
    }

    private val seats = LinkedHashMap<String, Seat>()
    /** Logins whose link broke. */
    private val broken = HashMap<String, Pair<Long, Long>>()
    private var day = (used as? Json.Obj)?.get("day").str(10) ?: ""
    private var ms = (used as? Json.Obj)?.get("ms").size() ?: 0
    private var running: Long? = null

    /** Somebody here has a plan without limits, or there are none. */
    val free: Boolean get() = plan()?.let { it.limits && it.plan == Plan.FREE } == true && seats.values.none { it.paid }

    fun came(id: String, device: String, resumed: Boolean) {
        val before = broken.remove(device)?.takeIf { resumed && it.second > clock.now && clock.now - it.first < FREE_MS }
        val seat = Seat(id, device, before?.first ?: clock.now)
        seats[id] = seat
        seat.tier = tier(seat)
        schedule(seat, end(seat, BADGE_WAIT_MS))
    }

    /** `cut`: the link broke, and the device may come back with the time it has left. */
    fun left(id: String, cut: Boolean) {
        val seat = seats.remove(id) ?: return
        seat.timer?.cancel()
        count()
        if (cut) broken[seat.device] = seat.since to clock.now + HostAuth.RESUME_MS
    }

    fun badge(id: String, text: String): Badge? {
        val seat = seats[id] ?: return null
        val badge = Badge.read(text, plan()?.badgeKey ?: return null, seat.device, clock.now) ?: return null
        if (badge.plan != Plan.FREE) seat.paid = true
        if (badge.signedIn) seat.signedIn = true
        check(seat)
        return badge
    }

    fun update() = seats.values.toList().forEach(::check)

    fun leftMs(id: String): Long? = seats[id]?.endsAt?.let { (it - clock.now).coerceAtLeast(0) }

    private fun tier(seat: Seat): Tier? {
        val p = plan()
        if (p == null || !p.limits || seat.paid || p.plan != Plan.FREE) return null
        return if (p.signedIn || seat.signedIn) Tier.FREE else Tier.GUEST
    }

    private fun end(seat: Seat, least: Long): Long? = when (seat.tier) {
        null -> null
        Tier.GUEST -> clock.now + maxOf(GUEST_MS - usedMs(), least)
        Tier.FREE -> maxOf(seat.since + FREE_MS, clock.now + least)
    }

    private fun check(seat: Seat) {
        val tier = tier(seat)
        if (tier == seat.tier) return
        seat.tier = tier
        schedule(seat, end(seat, GRACE_MS))
        changed(seat.id)
    }

    private fun schedule(seat: Seat, endsAt: Long?) {
        seat.timer?.cancel()
        seat.endsAt = endsAt
        seat.timer = endsAt?.let { scope.after(it - clock.now) { ended(seat) } }
        count()
    }

    private fun ended(seat: Seat) {
        if (seats[seat.id] !== seat) return
        // Midnight has passed: there is a new day to use.
        if (seat.tier == Tier.GUEST && usedMs() < GUEST_MS) {
            schedule(seat, end(seat, 0))
            changed(seat.id)
        } else over(seat.id, seat.tier == Tier.GUEST)
    }

    /** The time without an account runs while there is such a connection. */
    private fun count() {
        usedMs()
        running = if (seats.values.any { it.tier == Tier.GUEST }) clock.now else null
        keep(obj("day" to day, "ms" to ms))
    }

    private fun usedMs(): Long {
        val now = clock.now
        // java.time is not there on Android 7.
        val midnight = Calendar.getInstance().apply {
            timeInMillis = now
            for (part in listOf(Calendar.HOUR_OF_DAY, Calendar.MINUTE, Calendar.SECOND, Calendar.MILLISECOND)) set(part, 0)
        }.time
        val date = SimpleDateFormat("yyyy-MM-dd", Locale.ROOT).format(midnight)
        if (day != date) {
            day = date
            ms = 0
            running = running?.coerceAtLeast(midnight.time)
        }
        running?.let { ms += (now - it).coerceAtLeast(0) }
        if (running != null) running = now
        return ms
    }

    companion object {
        const val FREE_MS = 10 * 60_000L
        const val GUEST_MS = 30 * 60_000L
        const val GRACE_MS = 5 * 60_000L
        const val BADGE_WAIT_MS = 10_000L
    }
}
