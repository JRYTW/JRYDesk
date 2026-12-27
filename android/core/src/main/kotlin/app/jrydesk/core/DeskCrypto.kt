package app.jrydesk.core

import java.security.MessageDigest
import java.security.SecureRandom
import java.text.Normalizer
import javax.crypto.Mac
import javax.crypto.spec.SecretKeySpec

object DeskCrypto {
    data class Context(val hostId: String, val method: AuthMethod, val clientNonce: String, val hostNonce: String, val deviceId: String) {
        internal val transcript get() = listOf(hostId, method.wire, clientNonce, hostNonce, deviceId)
    }

    enum class SdpType(internal val text: String) { OFFER("offer"), ANSWER("answer") }

    private const val DIGITS = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_"
    private val random = SecureRandom()

    // java.util.Base64 needs API 26, which is the oldest that the app runs on, but is stricter than atob.
    fun toBase64Url(data: ByteArray): String {
        val out = StringBuilder((data.size * 4 + 2) / 3)
        var acc = 0
        var bits = 0
        for (b in data) {
            acc = (acc shl 8 or (b.toInt() and 0xFF)) and 0xFFFF
            bits += 8
            while (bits >= 6) {
                bits -= 6
                out.append(DIGITS[acc shr bits and 63])
            }
        }
        if (bits > 0) out.append(DIGITS[acc shl (6 - bits) and 63])
        return out.toString()
    }

    /** Leftover bits are ignored, as atob does. */
    fun fromBase64Url(text: String): ByteArray? {
        if (text.length % 4 == 1) return null
        val out = ByteArray(text.length * 3 / 4)
        var n = 0
        var acc = 0
        var bits = 0
        for (c in text) {
            val v = DIGITS.indexOf(c)
            if (v < 0) return null
            acc = (acc shl 6 or v) and 0xFFFF
            bits += 6
            if (bits >= 8) {
                bits -= 8
                out[n++] = (acc shr bits).toByte()
            }
        }
        return out.copyOf(n)
    }

    fun randomBytes(n: Int): ByteArray = ByteArray(n).also(random::nextBytes)
    fun randomToken(bytes: Int = 32): String = toBase64Url(randomBytes(bytes))

    /** Slow on purpose. Null only for a malformed salt. */
    fun deriveKey(password: String, salt: String, iterations: Int): ByteArray? {
        val saltBytes = fromBase64Url(salt) ?: return null
        if (iterations <= 0) return null
        // Not PBEKeySpec: how it turns characters into bytes differs between providers.
        val mac = hmac(Normalizer.normalize(password, Normalizer.Form.NFKC).toByteArray())
        mac.update(saltBytes)
        // One block is enough: the key is as long as the hash.
        var u = mac.doFinal(byteArrayOf(0, 0, 0, 1))
        val out = u.copyOf()
        repeat(iterations - 1) {
            u = mac.doFinal(u)
            for (i in out.indices) out[i] = (out[i].toInt() xor u[i].toInt()).toByte()
        }
        return out
    }

    internal fun hmac(key: ByteArray): Mac = Mac.getInstance("HmacSHA256").apply {
        // An empty key is refused by SecretKeySpec; HMAC pads it with zeros anyway.
        init(SecretKeySpec(if (key.isEmpty()) ByteArray(1) else key, "HmacSHA256"))
    }

    private fun mac(key: ByteArray, parts: List<String>): ByteArray = hmac(key).doFinal(json(parts).stringify().toByteArray())

    fun clientProof(key: ByteArray, c: Context): String = toBase64Url(mac(key, listOf("palmdesk/1 client") + c.transcript))
    fun hostProof(key: ByteArray, c: Context): String = toBase64Url(mac(key, listOf("palmdesk/1 host") + c.transcript))
    fun sessionKey(key: ByteArray, c: Context): ByteArray = mac(key, listOf("palmdesk/1 session") + c.transcript)

    /** Binds the SDP, and so the DTLS fingerprint, to the authenticated session. */
    fun sdpMac(session: ByteArray, type: SdpType, sdp: String): String = toBase64Url(mac(session, listOf("palmdesk/1 sdp", type.text, sdp)))

    /** Digits of an authenticator app, or a recovery code; spaces, dashes and case do not matter. */
    fun normalizeCode(code: String): String =
        Normalizer.normalize(code, Normalizer.Form.NFKC).filterNot { isJsSpace(it) || it == '-' }.uppercase()

    fun codeProof(session: ByteArray, code: String): String = toBase64Url(mac(session, listOf("palmdesk/1 code", normalizeCode(code))))

    /** What the server keeps to check a wake key without knowing it. */
    fun wakeProof(key: String): String = toBase64Url(sha256("palmdesk/1 wake $key".toByteArray()))

    /** The server tells who is online only to those who know the presence key of that computer. */
    fun presenceProof(key: String): String = toBase64Url(sha256("palmdesk/1 presence $key".toByteArray()))

    /** Shows that this is the known computer: many networks use the same addresses. */
    fun lanProof(key: String, hostId: String, nonce: String): String = toBase64Url(mac(fromBase64Url(key) ?: ByteArray(32), listOf("palmdesk/1 lan", hostId, nonce)))

    fun sha256(data: ByteArray): ByteArray = MessageDigest.getInstance("SHA-256").digest(data)

    /** Takes the same time wherever the difference is. */
    fun safeEqual(a: String, b: String): Boolean {
        if (a.length != b.length) return false
        var diff = 0
        for (i in a.indices) diff = diff or (a[i].code xor b[i].code)
        return diff == 0
    }
}

/** \s of a JavaScript pattern. */
internal fun isJsSpace(c: Char): Boolean = when (c) {
    in '\t'..'\r', ' ', '\u00a0', '\u1680', in '\u2000'..'\u200a', '\u2028', '\u2029', '\u202f', '\u205f', '\u3000', '\ufeff' -> true
    else -> false
}

/** RFC 4648 letters without padding, for keys that people type. */
object Base32 {
    private const val ALPHABET = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567"

    fun encode(data: ByteArray): String {
        val out = StringBuilder()
        var bits = 0
        var value = 0
        for (b in data) {
            value = (value shl 8 or (b.toInt() and 0xFF)) and 0xFFFF
            bits += 8
            while (bits >= 5) {
                bits -= 5
                out.append(ALPHABET[value shr bits and 31])
            }
        }
        if (bits > 0) out.append(ALPHABET[value shl (5 - bits) and 31])
        return out.toString()
    }

    /** Spaces, dashes and case do not matter. Null when a character does not belong. */
    fun decode(text: String): ByteArray? {
        val clean = text.filterNot { isJsSpace(it) || it == '-' }.trimEnd('=').uppercase()
        val out = ByteArray(clean.length * 5 / 8)
        var n = 0
        var bits = 0
        var value = 0
        for (c in clean) {
            val v = ALPHABET.indexOf(c)
            if (v < 0) return null
            value = (value shl 5 or v) and 0xFFFF
            bits += 5
            if (bits >= 8) {
                bits -= 8
                out[n++] = (value shr bits).toByte()
            }
        }
        return out
    }
}
