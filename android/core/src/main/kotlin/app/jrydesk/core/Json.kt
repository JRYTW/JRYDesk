package app.jrydesk.core

import java.math.BigDecimal

/** A JSON value with the semantics of JavaScript's JSON.parse and JSON.stringify: MACs are computed over the text. */
sealed interface Json {
    data object Null : Json
    data class Bool(val value: Boolean) : Json
    data class Num(val value: Double) : Json
    data class Str(val value: String) : Json
    data class Arr(val items: List<Json>) : Json

    /** The last of several equal keys counts, as in JavaScript. */
    data class Obj(val fields: Map<String, Json>) : Json {
        operator fun get(key: String): Json? = fields[key]
    }

    fun stringify(): String = StringBuilder().also { write(this, it) }.toString()

    companion object {
        /** Deeper input is refused, or the recursive parser could be driven out of stack. */
        const val MAX_DEPTH = 64
        const val MAX_CHARS = 16 * 1024 * 1024

        /** Null when the text is no JSON. */
        fun parse(text: String): Json? {
            if (text.length > MAX_CHARS) return null
            val p = Parser(text)
            val value = p.value(0) ?: return null
            p.skipSpace()
            return if (p.i == text.length) value else null
        }

        private fun write(v: Json, out: StringBuilder) {
            when (v) {
                Null -> out.append("null")
                is Bool -> out.append(v.value)
                is Num -> out.append(number(v.value))
                is Str -> writeString(v.value, out)
                is Arr -> {
                    out.append('[')
                    v.items.forEachIndexed { i, item ->
                        if (i > 0) out.append(',')
                        write(item, out)
                    }
                    out.append(']')
                }
                is Obj -> {
                    out.append('{')
                    var first = true
                    for ((key, item) in v.fields) {
                        if (!first) out.append(',')
                        first = false
                        writeString(key, out)
                        out.append(':')
                        write(item, out)
                    }
                    out.append('}')
                }
            }
        }

        private fun number(d: Double): String {
            if (d.isNaN() || d.isInfinite()) return "null"
            if (d == Math.rint(d) && Math.abs(d) <= 9_007_199_254_740_992.0) return d.toLong().toString()
            val exact = BigDecimal(d.toString()).stripTrailingZeros()
            val digits = exact.unscaledValue().abs().toString()
            // The position of the point, counted from the first digit.
            val point = digits.length - exact.scale()
            val sign = if (d < 0) "-" else ""
            return sign + when {
                point in 1..21 -> if (digits.length <= point) digits.padEnd(point, '0') else digits.substring(0, point) + "." + digits.substring(point)
                point in -5..0 -> "0." + "0".repeat(-point) + digits
                else -> {
                    val exponent = point - 1
                    val mantissa = if (digits.length > 1) digits[0] + "." + digits.substring(1) else digits
                    mantissa + "e" + (if (exponent < 0) "-" else "+") + Math.abs(exponent)
                }
            }
        }

        /** Character for character what JSON.stringify writes. '/', U+007F and U+2028 stay as they are. */
        private fun writeString(s: String, out: StringBuilder) {
            out.append('"')
            for (i in s.indices) {
                val c = s[i]
                when {
                    c == '"' -> out.append("\\\"")
                    c == '\\' -> out.append("\\\\")
                    c == '\b' -> out.append("\\b")
                    c == '\u000c' -> out.append("\\f")
                    c == '\n' -> out.append("\\n")
                    c == '\r' -> out.append("\\r")
                    c == '\t' -> out.append("\\t")
                    c < ' ' || isLone(s, i) -> out.append("\\u").append(c.code.toString(16).padStart(4, '0'))
                    else -> out.append(c)
                }
            }
            out.append('"')
        }

        private fun isLone(s: String, i: Int): Boolean = when {
            s[i].isHighSurrogate() -> i + 1 >= s.length || !s[i + 1].isLowSurrogate()
            s[i].isLowSurrogate() -> i == 0 || !s[i - 1].isHighSurrogate()
            else -> false
        }
    }
}

/** An object from its fields; those that are null are left out. */
internal fun obj(vararg fields: Pair<String, Any?>): Json.Obj {
    val out = LinkedHashMap<String, Json>()
    for ((key, value) in fields) if (value != null) out[key] = json(value)
    return Json.Obj(out)
}

internal fun json(value: Any): Json = when (value) {
    is Json -> value
    is Boolean -> Json.Bool(value)
    is Number -> Json.Num(value.toDouble())
    is String -> Json.Str(value)
    is Wire -> Json.Str(value.wire)
    is List<*> -> Json.Arr(value.map { json(it!!) })
    else -> error("not JSON: ${value::class}")
}

/** An enum that has a name in messages. */
interface Wire {
    val wire: String
}

private class Parser(val s: String) {
    var i = 0

    fun skipSpace() {
        while (i < s.length && (s[i] == ' ' || s[i] == '\n' || s[i] == '\r' || s[i] == '\t')) i++
    }

    private fun take(c: Char): Boolean {
        if (i >= s.length || s[i] != c) return false
        i++
        return true
    }

    private fun word(word: String, value: Json): Json? {
        if (!s.startsWith(word, i)) return null
        i += word.length
        return value
    }

    fun value(depth: Int): Json? {
        if (depth >= Json.MAX_DEPTH) return null
        skipSpace()
        if (i >= s.length) return null
        return when (s[i]) {
            '{' -> objectValue(depth)
            '[' -> arrayValue(depth)
            '"' -> string()?.let { Json.Str(it) }
            't' -> word("true", Json.Bool(true))
            'f' -> word("false", Json.Bool(false))
            'n' -> word("null", Json.Null)
            else -> number()
        }
    }

    private fun objectValue(depth: Int): Json? {
        i++
        val fields = LinkedHashMap<String, Json>()
        skipSpace()
        if (take('}')) return Json.Obj(fields)
        while (true) {
            skipSpace()
            val key = string() ?: return null
            skipSpace()
            if (!take(':')) return null
            fields[key] = value(depth + 1) ?: return null
            skipSpace()
            if (take('}')) return Json.Obj(fields)
            if (!take(',')) return null
        }
    }

    private fun arrayValue(depth: Int): Json? {
        i++
        val items = ArrayList<Json>()
        skipSpace()
        if (take(']')) return Json.Arr(items)
        while (true) {
            items.add(value(depth + 1) ?: return null)
            skipSpace()
            if (take(']')) return Json.Arr(items)
            if (!take(',')) return null
        }
    }

    private fun digits(): Boolean {
        val from = i
        while (i < s.length && s[i] in '0'..'9') i++
        return i > from
    }

    private fun number(): Json? {
        val from = i
        take('-')
        if (!take('0') && !digits()) return null
        if (take('.') && !digits()) return null
        if (take('e') || take('E')) {
            if (!take('+')) take('-')
            if (!digits()) return null
        }
        // Out of range becomes infinity, which every range check refuses.
        return Json.Num(s.substring(from, i).toDouble())
    }

    private fun string(): String? {
        if (!take('"')) return null
        val from = i
        while (i < s.length && s[i] != '"' && s[i] != '\\' && s[i] >= ' ') i++
        if (take('"')) return s.substring(from, i - 1)
        val out = StringBuilder(s.substring(from, i))
        while (i < s.length) {
            val c = s[i++]
            when {
                c == '"' -> return out.toString()
                c == '\\' -> out.append(escape() ?: return null)
                c < ' ' -> return null
                else -> out.append(c)
            }
        }
        return null
    }

    private fun escape(): Char? {
        if (i >= s.length) return null
        return when (val c = s[i++]) {
            '"', '\\', '/' -> c
            'b' -> '\b'
            'f' -> '\u000c'
            'n' -> '\n'
            'r' -> '\r'
            't' -> '\t'
            'u' -> {
                if (s.length - i < 4) return null
                var v = 0
                repeat(4) {
                    val digit = when (val h = s[i++]) {
                        in '0'..'9' -> h - '0'
                        in 'a'..'f' -> h - 'a' + 10
                        in 'A'..'F' -> h - 'A' + 10
                        else -> return null
                    }
                    v = v shl 4 or digit
                }
                v.toChar()
            }
            else -> null
        }
    }
}
