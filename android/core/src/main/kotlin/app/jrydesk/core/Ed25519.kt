package app.jrydesk.core

import java.math.BigInteger
import java.security.MessageDigest

/**
 * Checks Ed25519 signatures (RFC 8032). Android has had no provider for them before API 33. Only public values come in
 * here, so nothing has to take constant time.
 */
internal object Ed25519 {
    private val P = BigInteger.ONE.shiftLeft(255) - BigInteger.valueOf(19)
    private val L = BigInteger.ONE.shiftLeft(252) + BigInteger("27742317777372353535851937790883648493")
    private val D = (BigInteger.valueOf(-121665) * BigInteger.valueOf(121666).modInverse(P)).mod(P)
    private val SQRT_M1 = BigInteger.valueOf(2).modPow((P - BigInteger.ONE).shiftRight(2), P)
    private val BASE = decode(ByteArray(32) { 0x66 }.also { it[0] = 0x58 })!!


    /** Extended coordinates. */
    private class Point(val x: BigInteger, val y: BigInteger, val z: BigInteger, val t: BigInteger) {
        operator fun plus(o: Point): Point {
            val a = ((y - x) * (o.y - o.x)).mod(P)
            val b = ((y + x) * (o.y + o.x)).mod(P)
            val c = (t * o.t).mod(P) * D.shiftLeft(1)
            val d = (z * o.z).shiftLeft(1)
            val e = b - a
            val f = (d - c).mod(P)
            val g = (d + c).mod(P)
            val h = b + a
            return Point((e * f).mod(P), (g * h).mod(P), (f * g).mod(P), (e * h).mod(P))
        }

        operator fun times(n: BigInteger): Point {
            var out = Point(BigInteger.ZERO, BigInteger.ONE, BigInteger.ONE, BigInteger.ZERO)
            for (i in n.bitLength() - 1 downTo 0) {
                out += out
                if (n.testBit(i)) out += this
            }
            return out
        }

        fun sameAs(o: Point) = (x * o.z - o.x * z).mod(P).signum() == 0 && (y * o.z - o.y * z).mod(P).signum() == 0
    }

    fun verify(key: ByteArray, message: ByteArray, signature: ByteArray): Boolean {
        if (key.size != 32 || signature.size != 64) return false
        val a = decode(key) ?: return false
        val r = decode(signature.copyOf(32)) ?: return false
        val s = little(signature.copyOfRange(32, 64))
        if (s >= L) return false
        val digest = MessageDigest.getInstance("SHA-512").apply {
            update(signature, 0, 32)
            update(key)
        }.digest(message)
        return (BASE * s).sameAs(r + a * little(digest).mod(L))
    }

    private fun little(b: ByteArray) = BigInteger(1, b.reversedArray())

    private fun decode(bytes: ByteArray): Point? {
        val sign = bytes[31].toInt() and 0x80 != 0
        val y = little(bytes.copyOf().also { it[31] = (it[31].toInt() and 0x7F).toByte() })
        if (y >= P) return null
        val y2 = (y * y).mod(P)
        val x2 = ((y2 - BigInteger.ONE) * (D * y2 + BigInteger.ONE).modInverse(P)).mod(P)
        var x = x2.modPow((P + BigInteger.valueOf(3)).shiftRight(3), P)
        if ((x * x - x2).mod(P).signum() != 0) x = (x * SQRT_M1).mod(P)
        if ((x * x - x2).mod(P).signum() != 0) return null
        if (x.signum() == 0 && sign) return null
        if (x.testBit(0) != sign) x = P - x
        return Point(x, y, BigInteger.ONE, (x * y).mod(P))
    }
}
