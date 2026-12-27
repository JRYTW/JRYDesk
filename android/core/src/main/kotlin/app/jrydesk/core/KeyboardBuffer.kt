package app.jrydesk.core

sealed interface KeyOp {
    data class Text(val text: String) : KeyOp
    data class Press(val code: String) : KeyOp
}

/**
 * Compares a hidden text field with what was already sent. Because only the difference counts, it does not matter
 * whether the final text of a composition arrives before or after the composition ends: it is sent once.
 */
class KeyboardBuffer {
    data class Result(
        val ops: List<KeyOp>,
        /** Value to put in the field now (caret at the end), or null to leave it alone. */
        val reset: String?,
    )

    private var value = SENTINEL
    var composing = false
        private set

    fun compositionStart() {
        composing = true
    }

    /**
     * Never asks for a reset: a change event with the full value may still follow, and after a reset it would look
     * like new text. Call trim() in a later turn of the main loop instead.
     */
    fun compositionEnd(value: String): List<KeyOp> {
        composing = false
        return diff(value)
    }

    fun input(value: String): Result {
        if (composing) return Result(emptyList(), null)
        val ops = diff(value)
        return Result(ops, if (KeyOp.Press("Enter") in ops) clear() else trim())
    }

    /** The value to put in the field if it has grown long or lost its sentinel, else null. */
    fun trim(): String? = if (composing || value.startsWith(SENTINEL) && value.length <= MAX_BUFFER) null else clear()

    fun clear(): String {
        composing = false
        value = SENTINEL
        return SENTINEL
    }

    private fun diff(new: String): List<KeyOp> {
        val old = value
        value = new
        var prefix = old.commonPrefixWith(new).length
        if (prefix > 0 && old[prefix - 1].isHighSurrogate()) prefix--
        val gone = old.substring(maxOf(prefix, SENTINEL.length).coerceAtMost(old.length))
        val removed = gone.codePointCount(0, gone.length)
        val inserted = new.substring(prefix).replace(ZWSP.toString(), "").replace("\r\n", "\n")
        // Deleting into the sentinel means "delete something this field no longer knows": one Backspace per event.
        val deletes = if (removed > 0) removed else if (prefix < SENTINEL.length && inserted.isEmpty()) 1 else 0

        val ops = MutableList<KeyOp>(deletes) { KeyOp.Press("Backspace") }
        val part = StringBuilder()
        fun flush() {
            if (part.isNotEmpty()) ops += KeyOp.Text(part.toString())
            part.clear()
        }
        for (c in inserted) {
            when (c) {
                '\n', '\r' -> {
                    flush()
                    ops += KeyOp.Press("Enter")
                }
                '\t' -> {
                    flush()
                    ops += KeyOp.Press("Tab")
                }
                else -> part.append(c)
            }
        }
        flush()
        return ops
    }

    companion object {
        private const val ZWSP = '\u200b'
        private const val MAX_BUFFER = 120
        /** Always present before the caret, so that Backspace in an "empty" field still produces an event. */
        const val SENTINEL = "\u200b\u200b\u200b\u200b"

        /**
         * Whether text that a keyboard still composes has to wait until it is final. Keyboards for Latin letters underline
         * every word while it is typed; that text is what the person means and goes out at once.
         */
        fun waits(composed: String, language: String?): Boolean =
            language in setOf("zh", "ja", "ko", "yue", "cmn") || composed.any { it.code >= 0x250 }
    }
}
