package app.jrydesk.core

import org.junit.Test
import org.junit.Assert.assertEquals

class PaceTest {
    @Test fun sendsABurstAndThenSoMuchPerMillisecond() {
        var now = 0L
        val pace = Pace { now }
        var sent = 0
        var waited = 0L
        while (sent < 32_000_000) when (val ms = pace.take(32_768)) {
            0L -> sent += 32_768
            else -> {
                waited += ms
                now += ms * 1_000_000
            }
        }
        // 32 MB at 32 MB a second, less what the burst was ahead.
        assertEquals(1000.0, waited.toDouble(), 10.0)
        // A pause does not add up to more than one burst.
        now += 60_000_000_000
        assertEquals(4, generateSequence { pace.take(32_768) }.takeWhile { it == 0L }.count())
    }
}
