package app.jrydesk.core

import kotlin.math.ceil
import kotlin.math.min

/**
 * Keeps bulk data at 256 Mbit/s. A data channel starts by sending ever larger bursts until packets are lost. Without a slow
 * line to stop it early, that is several megabytes at once, and it then stands still for two or three seconds.
 */
internal class Pace(private val nanos: () -> Long) {
    private var room = BURST
    private var at = nanos()

    /** 0: these bytes may go now. Otherwise ask again after so many milliseconds. */
    fun take(bytes: Int): Long {
        val now = nanos()
        room = min(BURST, room + (now - at) / 1e6 * BYTES_PER_MS)
        at = now
        if (room <= 0) return ceil(-room / BYTES_PER_MS).toLong().coerceAtLeast(1)
        room -= bytes
        return 0
    }

    private companion object {
        const val BYTES_PER_MS = 32_000.0
        const val BURST = 128.0 * 1024
    }
}
