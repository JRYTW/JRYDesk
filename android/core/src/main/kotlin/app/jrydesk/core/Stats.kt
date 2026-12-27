package app.jrydesk.core

import kotlin.math.max
import kotlin.math.roundToInt

data class LinkStats(
    val rttMs: Double? = null, val fps: Double? = null, val kbps: Double? = null, val width: Int? = null, val height: Int? = null,
    val codec: String? = null,
    /** Whether packets go through a TURN relay. */
    val relayed: Boolean? = null,
    /** Both devices are on one network, and nothing leaves it. */
    val lan: Boolean? = null,
    /** How long a picture waited here for its turn, on average since the last reading. */
    val waitMs: Double? = null,
    /** What turns the data into pictures, and whether that is a chip. */
    val decoder: String? = null, val hardware: Boolean? = null,
)

/** Turns WebRTC statistics into LinkStats. Remembers the last sample, so keep one per peer connection. */
class StatsReader {
    class Row(val id: String, val type: String, val timestampMs: Double, private val values: Map<String, Any>) {
        internal fun num(key: String): Double? = (values[key] as? Number)?.toDouble()?.takeIf(Double::isFinite)
        internal fun text(key: String): String? = values[key] as? String
        internal fun flag(key: String): Boolean = values[key] == true
    }

    private class Sample(val bytes: Double, val frames: Double, val at: Double, val waited: Double?, val shown: Double?)

    private var last: Sample? = null
    private var answer: LinkStats? = null

    fun read(rows: Collection<Row>): LinkStats {
        fun row(id: String?) = id?.let { rows.firstOrNull { r -> r.id == it } }
        val video = rows.firstOrNull { it.type == "inbound-rtp" && it.text("kind") == "video" }
        val pair = row(rows.firstNotNullOfOrNull { r -> r.takeIf { it.type == "transport" }?.text("selectedCandidatePairId") })
            ?: rows.firstOrNull { it.type == "candidate-pair" && it.text("state") == "succeeded" && it.flag("nominated") }
        val local = row(pair?.text("localCandidateId"))
        val remote = row(pair?.text("remoteCandidateId"))

        // Two askers must not spoil each other's averages.
        answer?.let { old -> if (video != null && last?.let { video.timestampMs - it.at < MIN_MS } == true) return old }
        var fps = video?.num("framesPerSecond")
        var kbps: Double? = null
        var waitMs: Double? = null
        val bytes = video?.num("bytesReceived")
        if (bytes != null) {
            val frames = video.num("framesDecoded")
            val at = video.timestampMs
            val waited = video.num("jitterBufferDelay")
            val shown = video.num("jitterBufferEmittedCount")
            last?.takeIf { at > it.at }?.let {
                val s = (at - it.at) / 1000
                kbps = max(0.0, (bytes - it.bytes) * 8 / 1000 / s)
                if (waited != null && shown != null && it.waited != null && it.shown != null && shown > it.shown) {
                    waitMs = max(0.0, (waited - it.waited) * 1000 / (shown - it.shown))
                }
                if (fps == null) fps = frames?.let { n -> max(0.0, (n - it.frames) / s) }
            }
            last = Sample(bytes, frames ?: 0.0, at, waited, shown)
        }
        val mime = row(video?.text("codecId"))?.text("mimeType")
        val decoder = video?.text("decoderImplementation")?.takeIf { it.isNotEmpty() && it != "unknown" }
        return LinkStats(
            rttMs = pair?.num("currentRoundTripTime")?.let { it * 1000 }, fps = fps, kbps = kbps,
            width = video?.num("frameWidth")?.roundToInt(), height = video?.num("frameHeight")?.roundToInt(),
            codec = if (mime?.startsWith("video/", ignoreCase = true) == true) mime.substring(6) else mime,
            relayed = if (local == null && remote == null) null
            else local?.text("candidateType") == "relay" || remote?.text("candidateType") == "relay",
            lan = if (remote == null) null else local?.text("candidateType") != "relay" && remote.text("candidateType") != "relay" &&
                PRIVATE.containsMatchIn(remote.text("address") ?: remote.text("ip") ?: ""),
            waitMs = waitMs, decoder = decoder, hardware = decoder?.let { d -> SOFTWARE.none { d.startsWith(it, ignoreCase = true) } },
        ).also { answer = it }
    }

    private companion object {
        const val MIN_MS = 500
        /** Decoders of WebRTC itself, and those of Android that run on the processor. */
        val SOFTWARE = listOf("libvpx", "dav1d", "libaom", "ffmpeg", "openh264", "c2.android.", "c2.google.", "omx.google.")
        /** Addresses that no router passes on. */
        val PRIVATE = Regex("^(10\\.|127\\.|192\\.168\\.|172\\.(1[6-9]|2\\d|3[01])\\.|169\\.254\\.|f[cd][0-9a-f]{2}:|fe[89ab][0-9a-f]:)", RegexOption.IGNORE_CASE)
    }
}

/** Says when pictures pile up because they cannot be decoded in time: then the computer has to send fewer. */
class SlowWatch {
    private var late = 0

    /** To be called once a second. Frames per second that this device manages, if the computer should be told now. */
    fun add(s: LinkStats?): Double? {
        val fps = s?.fps?.takeIf { it > 0 && (s.waitMs ?: 0.0) > LATE_MS }
        late = if (fps == null) 0 else late + 1
        return fps?.takeIf { late % 2 == 0 }
    }

    private companion object {
        /** No connection worth using needs that long to put its packets in order. */
        const val LATE_MS = 500.0
    }
}
