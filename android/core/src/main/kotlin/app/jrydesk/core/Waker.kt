package app.jrydesk.core

import java.io.IOException
import java.net.DatagramPacket
import java.net.DatagramSocket
import java.net.InetAddress

object Waker {
    private val PORTS = listOf(9, 7)

    /** Six bytes 0xFF, then the address sixteen times. */
    fun magicPacket(mac: String): ByteArray {
        val address = mac.split(':').map { it.toInt(16).toByte() }.toByteArray()
        return ByteArray(6) { -1 } + ByteArray(16 * 6) { address[it % 6] }
    }

    /** Reaches computers on the network this device is in. Blocking. What cannot be sent is left out: a neighbour of the PC may do it. */
    fun wakeNearby(wake: WakeInfo) = DatagramSocket().use { socket ->
        socket.broadcast = true
        for (address in wake.broadcasts + "255.255.255.255") for (mac in wake.macs) for (port in PORTS) {
            val data = magicPacket(mac)
            try {
                socket.send(DatagramPacket(data, data.size, InetAddress.getByName(address), port))
            } catch (_: IOException) {
                continue
            }
        }
    }
}
