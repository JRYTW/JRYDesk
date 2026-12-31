package app.jrydesk.core

/** The checks of validate.ts. Lengths are UTF-16 units, as in JavaScript. */

internal const val MAX_SAFE_INTEGER = 9_007_199_254_740_991L
internal const val MAX_PATH = 4096
internal const val MAX_SDP = 100_000
internal const val U32_MAX = 0xFFFF_FFFFL

internal fun message(text: String): Json.Obj? = Json.parse(text) as? Json.Obj

/** An object, also when it arrives as a string containing JSON. */
internal fun Json?.asObject(): Json.Obj? = when (this) {
    is Json.Obj -> this
    is Json.Str -> Json.parse(value) as? Json.Obj
    else -> null
}

internal fun Json?.str(max: Int, min: Int = 0): String? = (this as? Json.Str)?.value?.takeIf { it.length in min..max }

internal fun Json?.num(min: Double, max: Double): Double? = (this as? Json.Num)?.value?.takeIf { it in min..max }

internal fun Json?.int(min: Long, max: Long): Long? = num(min.toDouble(), max.toDouble())?.takeIf { it == Math.rint(it) }?.toLong()

internal fun Json?.u32(): Long? = int(0, U32_MAX)

internal fun Json?.bool(): Boolean? = (this as? Json.Bool)?.value

internal inline fun <reified T> Json?.oneOf(): T? where T : Enum<T>, T : Wire =
    (this as? Json.Str)?.value?.let { s -> enumValues<T>().firstOrNull { it.wire == s } }

internal fun Json?.b64(min: Int, max: Int): String? = str(max, min)?.takeIf { it.isNotEmpty() && it.all(::isBase64Url) }

internal fun Json?.macOrEmpty(): String? = str(0) ?: b64(43, 43)

internal fun Json?.token(): String? = b64(8, 64)

internal fun Json?.hostId(): String? = (this as? Json.Str)?.value?.takeIf(::isHostId)

internal fun Json?.code(): String? = str(24, 1)?.takeIf { it.all(::isAlphanumeric) }

internal fun Json?.relativePath(): String? = (this as? Json.Str)?.value?.takeIf(::isRelativePath)

internal fun Json?.ms(): Double? = num(0.0, MAX_SAFE_INTEGER.toDouble())

internal fun Json?.size(): Long? = int(0, MAX_SAFE_INTEGER)

internal inline fun <T : Any> Json?.list(max: Int, item: (Json) -> T?): List<T>? {
    val items = (this as? Json.Arr)?.items ?: return null
    if (items.size > max) return null
    return items.map { item(it) ?: return null }
}

/** What an optional field holds. A field that is there but wrong makes the whole message wrong. */
internal class Optional<out T>(val value: T?)

internal inline fun <T : Any> Json.Obj.optional(key: String, read: (Json) -> T?): Optional<T>? {
    val field = this[key] ?: return Optional(null)
    return read(field)?.let { Optional(it) }
}

internal fun isAlphanumeric(c: Char) = c in '0'..'9' || c in 'A'..'Z' || c in 'a'..'z'
internal fun isBase64Url(c: Char) = isAlphanumeric(c) || c == '-' || c == '_'
internal fun isHostId(s: String) = s.length == 9 && s[0] != '0' && s.all { it in '0'..'9' }

/** Path below a folder. Nothing in it may lead out of that folder or name a device or stream. */
fun isRelativePath(s: String): Boolean = s.length in 1..2048 && s.split('/').all { part ->
    part.isNotEmpty() && part != "." && part != ".." && part.none { it == '\\' || it == ':' || it < ' ' }
}

/** slice(0, n) of JavaScript, but never leaving half a surrogate pair. */
internal fun String.cut(n: Int): String = when {
    length <= n -> this
    n > 0 && this[n - 1].isHighSurrogate() && this[n].isLowSurrogate() -> substring(0, n - 1)
    else -> substring(0, n)
}
