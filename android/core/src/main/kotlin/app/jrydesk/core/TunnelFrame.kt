package app.jrydesk.core

enum class TunnelOp { OPEN, OPENED, DATA, END, CLOSE, CREDIT }

/** Payload of CLOSE, in ASCII. */
enum class TunnelCloseCode(override val wire: String) : Wire {
    DONE("done"), REFUSED("refused"), UNREACHABLE("unreachable"), TIMEOUT("timeout"), DENIED("denied"), BUSY("busy"), ERROR("error"),
}

/** Frame of the channel `tunnel`: u32 connection id, u8 operation, payload. */
class TunnelFrame(val id: Long, val op: TunnelOp, val payload: ByteArray = ByteArray(0)) {
    fun encode(): ByteArray {
        val out = ByteArray(5 + payload.size)
        putU32(out, id)
        out[4] = op.ordinal.toByte()
        payload.copyInto(out, 5)
        return out
    }

    companion object {
        const val DATA_BYTES = 16 * 1024
        /** Bytes of data that may be on the way per connection and direction. */
        const val WINDOW = 512 * 1024
        const val MAX_CONNECTIONS = 128

        fun decode(buf: ByteArray): TunnelFrame? {
            if (buf.size < 5 || buf.size > 5 + DATA_BYTES) return null
            val op = TunnelOp.entries.getOrNull(buf[4].toInt()) ?: return null
            return TunnelFrame(readU32(buf), op, buf.copyOfRange(5, buf.size))
        }
    }
}
