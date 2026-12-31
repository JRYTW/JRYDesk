package app.jrydesk.core

import java.util.Locale

sealed interface DeskAddressError {
    data object Empty : DeskAddressError
    /** No nine-digit id where one belongs. */
    data object Id : DeskAddressError
    data class Server(val error: ServerAddressError) : DeskAddressError
}

class DeskAddressException(val error: DeskAddressError) : Exception(error.toString())

/**
 * Where a computer is found: `482 915 037`, `482915037@desk.example.com`, or the whole link of the QR code.
 * Port of packages/protocol/src/address.ts, with the stricter reading of servers of this app.
 */
data class DeskAddress(
    val hostId: String,
    /** Null: the server the app itself uses. */
    val server: ServerAddress? = null,
    val password: String? = null,
) {
    /** "482 915 037 @ desk.example.com" */
    val text: String get() = HostId.format(hostId) + (server?.let { " @ " + it.shortText } ?: "")

    companion object {
        fun parseOrNull(input: String): DeskAddress? = try {
            parse(input)
        } catch (_: DeskAddressException) {
            null
        }

        /** Throws DeskAddressException. */
        fun parse(input: String): DeskAddress {
            val text = input.trim()
            if (text.isEmpty()) throw DeskAddressException(DeskAddressError.Empty)
            if (text.length > 1024) throw DeskAddressException(DeskAddressError.Id)
            try {
                if (text.startsWith("http://", ignoreCase = true) || text.startsWith("https://", ignoreCase = true)) {
                    val link = ServerLink.parse(text)
                    return DeskAddress(link.hostId ?: throw DeskAddressException(DeskAddressError.Id), link.server, link.password)
                }
                val id = HostId.normalize(text.substringBefore('@')) ?: throw DeskAddressException(DeskAddressError.Id)
                return DeskAddress(id, if ('@' in text) ServerAddress.parse(text.substringAfter('@')) else null)
            } catch (e: ServerAddressException) {
                throw DeskAddressException(DeskAddressError.Server(e.error))
            }
        }

        /** While typing: groups the digits of an id, and leaves everything else alone. */
        fun formatPartial(s: String): String {
            val digits = s.count { it in '0'..'9' }
            return if (digits in 1..9 && s.all { it in '0'..'9' || it == ' ' || it == '-' }) HostId.formatPartial(s) else s
        }
    }
}

object HostId {
    /** Strips separators. Null unless exactly nine digits remain, the first of which is not 0. */
    fun normalize(s: String): String? = s.filterNot { isJsSpace(it) || it == '-' }.takeIf(::isHostId)

    fun format(id: String): String = id.chunked(3).joinToString(" ")

    fun formatPartial(s: String): String = format(s.filter { it in '0'..'9' }.take(9))

    /** Caret position in a formatted id that follows the given number of digits. */
    fun digitCaret(formatted: String, digits: Int): Int {
        var left = digits
        var i = 0
        while (left > 0 && i < formatted.length) if (formatted[i++] in '0'..'9') left--
        return i
    }
}

fun formatBytes(n: Long): String {
    if (n < 1024) return "$n B"
    val units = listOf("KB", "MB", "GB", "TB")
    var v = n / 1024.0
    var i = 0
    while (v >= 1000 && i < units.lastIndex) {
        v /= 1024
        i++
    }
    return (if (v >= 100) Math.round(v).toString() else String.format(Locale.ROOT, "%.1f", v)) + " " + units[i]
}
