package app.jrydesk.core

enum class ServerAddressError {
    EMPTY, INVALID,
    /** Plain http to an address that is not on the local network. */
    INSECURE,
}

class ServerAddressException(val error: ServerAddressError) : Exception(error.name)

private fun fail(error: ServerAddressError): Nothing = throw ServerAddressException(error)

private fun isDigit(c: Char) = c in '0'..'9'

/**
 * Where the signaling server is. Parsed by hand rather than by java.net: the decision whether http is allowed must be
 * made about exactly the host that will be contacted, and URL parsers disagree about unusual spellings.
 */
@ConsistentCopyVisibility
data class ServerAddress private constructor(
    val secure: Boolean,
    /** Lower case; IPv6 without brackets. */
    val host: String,
    val port: Int,
    val isLocal: Boolean,
) {
    val webSocketUrl: String get() = "${if (secure) "wss" else "ws"}://${urlHost()}:$port/ws"

    /** For display and storage; parses back to an equal value. */
    val text: String get() = "${if (secure) "https" else "http"}://${urlHost()}:$port"

    /** The same without a port that goes without saying; also what a browser calls the origin. */
    val origin: String get() = if (port == (if (secure) 443 else 80)) text.substringBeforeLast(':') else text

    /** For people: "desk.example.com". */
    val shortText: String get() = origin.substringAfter("//")

    fun url(path: String): String = origin + path

    private fun urlHost() = if (':' in host) "[${host.replace("%", "%25")}]" else host

    companion object {
        /** The server of this app has a new name. What was stored or shared under the former one means the same server. Origins, former to present. */
        @Volatile
        private var move: Pair<String, String>? = null

        /** Before anything stored is read. */
        fun moved(from: String, to: String) {
            move = if (from.startsWith("https://") && to.startsWith("https://")) from to to else null
        }

        internal fun current(origin: String): String = move?.takeIf { it.first == origin }?.second ?: origin

        fun parseOrNull(text: String): ServerAddress? = try {
            parse(text)
        } catch (_: ServerAddressException) {
            null
        }

        /** A URL or just a host, with or without a port. Anything after the port is ignored. */
        fun parse(input: String): ServerAddress {
            val text = input.trim()
            if (text.isEmpty()) fail(ServerAddressError.EMPTY)
            if (text.length > 4096) fail(ServerAddressError.INVALID)
            var rest = text.substringBefore('#')
            // Non-ASCII hosts would be rewritten later (full-width digits, for one); backslashes count as '/' for some parsers.
            if (rest.any { it <= ' ' || it >= '\u007f' || it == '\\' }) fail(ServerAddressError.INVALID)

            var scheme: String? = null
            val slashes = rest.indexOf("://")
            if (slashes >= 0) {
                scheme = rest.substring(0, slashes).lowercase()
                if (scheme != "http" && scheme != "https") fail(ServerAddressError.INVALID)
                rest = rest.substring(slashes + 3)
            }
            val authority = rest.takeWhile { it != '/' && it != '?' }.lowercase()
            if (authority.isEmpty() || '@' in authority) fail(ServerAddressError.INVALID)

            val (name, portText) = split(authority)
            val (host, local) = classify(name)
            val secure = if (scheme != null) scheme == "https" else !local
            if (!secure && !local) fail(ServerAddressError.INSECURE)
            val port = when {
                portText == null -> if (secure) 443 else Limits.DEFAULT_PORT
                portText.length in 1..5 && portText.all(::isDigit) && portText.toInt() in 1..65535 -> portText.toInt()
                else -> fail(ServerAddressError.INVALID)
            }
            return ServerAddress(secure, if (secure && port == 443) current("https://$host").removePrefix("https://") else host, port, local)
        }

        private fun split(a: String): Pair<String, String?> {
            if (a.startsWith("[")) {
                val close = a.indexOf(']')
                if (close < 0) fail(ServerAddressError.INVALID)
                val inside = a.substring(1, close)
                val after = a.substring(close + 1)
                if (':' !in inside || after.isNotEmpty() && after[0] != ':') fail(ServerAddressError.INVALID)
                return inside to if (after.isEmpty()) null else after.substring(1)
            }
            val parts = a.split(':')
            return if (parts.size > 2) a to null else parts[0] to parts.getOrNull(1)
        }

        private fun classify(name: String): Pair<String, Boolean> {
            if (':' in name) {
                val v6 = IPv6.parse(name) ?: fail(ServerAddressError.INVALID)
                return v6.text to v6.isLocal
            }
            val host = name.removeSuffix(".")
            val labels = host.split('.')
            if (host.length > 253 || !labels.all { l -> l.length in 1..63 && l.all { isAlphanumeric(it) || it == '-' || it == '_' } }) {
                fail(ServerAddressError.INVALID)
            }
            // Resolvers read 134744072, 0x8080808 and 010.1 as IPv4 addresses, so a name that ends in a number must be a
            // plain dotted quad.
            val last = labels.last()
            val numeric = last.all(::isDigit) || last.startsWith("0x") && last.drop(2).all { isDigit(it) || it in 'a'..'f' }
            if (numeric) return host to isLocalIPv4(parseIPv4(host) ?: fail(ServerAddressError.INVALID))
            return host to (labels.size == 1 || last == "local")
        }

        internal fun parseIPv4(s: String): IntArray? {
            val parts = s.split('.')
            if (parts.size != 4) return null
            return IntArray(4) { i ->
                val p = parts[i]
                if (p.length !in 1..3 || !p.all(::isDigit) || p.length > 1 && p[0] == '0' || p.toInt() > 255) return null
                p.toInt()
            }
        }

        internal fun isLocalIPv4(a: IntArray): Boolean = when (a[0]) {
            10, 127 -> true
            172 -> a[1] in 16..31
            192 -> a[1] == 168
            169 -> a[1] == 254
            100 -> a[1] in 64..127
            else -> false
        }
    }
}

private class IPv6(val groups: List<Int>, val zone: String?) {
    val isLocal: Boolean
        get() {
            if (groups[0] and 0xFE00 == 0xFC00 || groups[0] and 0xFFC0 == 0xFE80) return true
            if (groups.take(5).any { it != 0 }) return false
            if (groups[5] == 0xFFFF) {
                return ServerAddress.isLocalIPv4(intArrayOf(groups[6] shr 8, groups[6] and 255, groups[7] shr 8, groups[7] and 255))
            }
            return groups[5] == 0 && groups[6] == 0 && groups[7] == 1
        }

    val text: String
        get() {
            var from = 0
            var length = 0
            var i = 0
            while (i < 8) {
                var j = i
                while (j < 8 && groups[j] == 0) j++
                if (j - i > maxOf(1, length)) {
                    from = i
                    length = j - i
                }
                i = maxOf(j, i + 1)
            }
            fun hex(list: List<Int>) = list.joinToString(":") { it.toString(16) }
            val address = if (length == 0) hex(groups) else hex(groups.take(from)) + "::" + hex(groups.drop(from + length))
            return address + if (zone == null) "" else "%$zone"
        }

    companion object {
        fun parse(s: String): IPv6? {
            var zone: String? = null
            if ('%' in s) {
                zone = s.substringAfter('%')
                if (zone.startsWith("25") && zone.length > 2) zone = zone.substring(2)
                if (zone.length !in 1..16 || !zone.all(::isAlphanumeric)) return null
            }
            val body = s.substringBefore('%')
            val gap = body.indexOf("::")
            if (gap < 0) return groups(body, true)?.takeIf { it.size == 8 }?.let { IPv6(it, zone) }
            val tail = body.substring(gap + 2)
            if ("::" in tail || tail.startsWith(":")) return null
            val a = groups(body.substring(0, gap), false) ?: return null
            val b = groups(tail, true) ?: return null
            if (a.size + b.size > 7) return null
            return IPv6(a + List(8 - a.size - b.size) { 0 } + b, zone)
        }

        private fun groups(part: String, v4Allowed: Boolean): List<Int>? {
            if (part.isEmpty()) return emptyList()
            val items = part.split(':')
            val out = ArrayList<Int>()
            for ((i, item) in items.withIndex()) {
                if ('.' in item) {
                    if (!v4Allowed || i != items.lastIndex) return null
                    val v4 = ServerAddress.parseIPv4(item) ?: return null
                    out += v4[0] shl 8 or v4[1]
                    out += v4[2] shl 8 or v4[3]
                } else {
                    if (item.length !in 1..4 || !item.all { isDigit(it) || it in 'a'..'f' }) return null
                    out += item.toInt(16)
                }
            }
            return out
        }
    }
}

/** What the QR code on the PC contains, or what somebody typed: an address with or without `#id=…&pw=…`. */
data class ServerLink(val server: ServerAddress, val hostId: String?, val password: String?) {
    companion object {
        /** Throws ServerAddressException. */
        fun parse(text: String): ServerLink {
            val server = ServerAddress.parse(text)
            val login = text.indexOf('#').takeIf { it >= 0 }?.let { login(text.substring(it)) }
            return ServerLink(server, login?.first, login?.second)
        }

        fun parseOrNull(text: String): ServerLink? = try {
            parse(text)
        } catch (_: ServerAddressException) {
            null
        }

        /** Reads `#id=…&pw=…`. Null without a valid id. */
        internal fun login(fragment: String): Pair<String, String?>? {
            if (fragment.length > 1024) return null
            val values = HashMap<String, String>()
            for (item in fragment.trimStart('#').split('&')) {
                if (item.isEmpty()) continue
                val key = formDecode(item.substringBefore('='))
                if (key !in values) values[key] = formDecode(item.substringAfter('=', ""))
            }
            val id = HostId.normalize(values["id"].orEmpty()) ?: return null
            return id to values["pw"].orEmpty().ifEmpty { null }
        }

        private fun formDecode(s: String): String {
            val b = s.toByteArray()
            val out = ByteArray(b.size)
            var n = 0
            var i = 0
            while (i < b.size) {
                val high = if (b[i] == '%'.code.toByte() && i + 2 < b.size) hex(b[i + 1]) else -1
                val low = if (high >= 0) hex(b[i + 2]) else -1
                if (low >= 0) {
                    out[n++] = (high shl 4 or low).toByte()
                    i += 3
                } else {
                    out[n++] = if (b[i] == '+'.code.toByte()) ' '.code.toByte() else b[i]
                    i++
                }
            }
            return String(out, 0, n)
        }

        private fun hex(b: Byte): Int = when (val c = b.toInt().toChar()) {
            in '0'..'9' -> c - '0'
            in 'a'..'f' -> c - 'a' + 10
            in 'A'..'F' -> c - 'A' + 10
            else -> -1
        }
    }
}
