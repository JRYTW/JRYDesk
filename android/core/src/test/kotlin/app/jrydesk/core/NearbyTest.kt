package app.jrydesk.core

import org.junit.Test
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull

class NearbyTest {
    private val own = ServerAddress.parse("https://desk.example.com")
    private val said = mapOf("v" to "1", "id" to "300000001", "n" to "客廳", "o" to "windows", "s" to "https://desk.example.com", "a" to "192.168.1.9", "c" to "7080")

    @Test
    fun readsADevice() {
        assertEquals(NearDevice("300000001", "客廳", NearDevice.System.WINDOWS, own, "192.168.1.9", 7080), NearDevice.read(said, own))
        assertEquals("300 000 001", NearDevice.read(said + ("n" to " "), own)?.name)
        assertEquals("192.168.1.9", NearDevice.read(said + ("s" to "http://192.168.1.9:7070"), own)?.server?.host)
    }

    @Test
    fun refusesOtherServersAndNonsense() {
        assertNull(NearDevice.read(said, null))
        for (bad in listOf("s" to "https://evil.example", "s" to "http://192.168.1.8:7070", "id" to "12", "o" to "x", "v" to "2")) assertNull("$bad", NearDevice.read(said + bad, own))
    }
}
