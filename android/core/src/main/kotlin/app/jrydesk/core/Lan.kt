package app.jrydesk.core

import java.net.Inet4Address
import java.net.NetworkInterface

/** Where a client on the same network finds this computer without the server. No addresses: nowhere now. */
data class LanInfo(val addresses: List<String>, val port: Int, /** For [DeskCrypto.lanProof]. */ val key: String) {
    internal val json get() = obj("addresses" to addresses, "port" to port, "key" to key)

    /** The way in, when this device is on one of its networks. */
    internal fun door(own: List<OwnNetwork>): Door? =
        addresses.firstOrNull { a -> own.any { it.reaches(a) } }?.let { Door("ws://$it:$port/ws", key) }

    companion object {
        /** Also for what this app stored. */
        internal fun parse(v: Json?): LanInfo? {
            val o = v.asObject() ?: return null
            return LanInfo(
                o["addresses"].list(4) { it.ipv4() } ?: return null, o["port"].int(1, 65_535)?.toInt() ?: return null, o["key"].b64(43, 43) ?: return null,
            )
        }
    }
}

internal data class Door(val url: String, val key: String)

/** A network that this device is on. */
internal data class OwnNetwork(val address: String, val prefix: Int) {
    fun reaches(other: String): Boolean = prefix in 1..30 && other != address && (bits(address) xor bits(other)) ushr (32 - prefix) == 0

    companion object {
        private fun bits(a: String) = a.split('.').fold(0) { n, part -> n shl 8 or part.toInt() }

        /** Without the cellular network, which reaches no computer at home. */
        fun all(): List<OwnNetwork> = runCatching {
            NetworkInterface.getNetworkInterfaces().asSequence().filter { it.isUp && !it.isLoopback && !it.isPointToPoint }
                .flatMap { it.interfaceAddresses }.filter { it.address is Inet4Address }
                .map { OwnNetwork(it.address.hostAddress!!, it.networkPrefixLength.toInt()) }.toList()
        }.getOrDefault(emptyList())
    }
}
