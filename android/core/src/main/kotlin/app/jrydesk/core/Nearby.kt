package app.jrydesk.core

/** A device with JRYDesk on the same network. `cast`: port at which it takes the screen of this phone. */
data class NearDevice(val hostId: String, val name: String, val system: System, val server: ServerAddress, val address: String, val cast: Int?) {
    enum class System { WINDOWS, ANDROID }

    companion object {
        /** For multicast DNS. */
        const val SERVICE = "_jrydesk._tcp"

        /**
         * What a device says about itself; null when it cannot be true. Computers belong to the server of this app, or are their
         * own server: any other address could lead a password to somebody else.
         */
        fun read(said: Map<String, String>, own: ServerAddress?): NearDevice? {
            val id = said["id"]?.takeIf { it.length == 9 && it[0] in '1'..'9' && it.all { c -> c in '0'..'9' } } ?: return null
            val system = when (said["o"]) {
                "windows" -> System.WINDOWS
                "android" -> System.ANDROID
                else -> return null
            }
            val address = said["a"].orEmpty()
            val server = said["s"]?.let(ServerAddress::parseOrNull) ?: return null
            if (said["v"] != "1" || !(server == own || server.isLocal && server.host == address)) return null
            val name = said["n"].orEmpty().filterNot { it.isISOControl() }.trim().take(64)
            return NearDevice(id, name.ifEmpty { HostId.format(id) }, system, server, address, said["c"]?.toIntOrNull()?.takeIf { it in 1..65535 })
        }
    }
}
