package app.jrydesk.core

import java.io.DataInputStream
import java.io.IOException
import java.io.OutputStream
import java.math.BigInteger
import java.net.InetSocketAddress
import java.net.Socket
import java.nio.ByteBuffer
import java.security.AlgorithmParameters
import java.security.GeneralSecurityException
import java.security.KeyFactory
import java.security.KeyPair
import java.security.KeyPairGenerator
import java.security.interfaces.ECPublicKey
import java.security.spec.ECGenParameterSpec
import java.security.spec.ECParameterSpec
import java.security.spec.ECPoint
import java.security.spec.ECPublicKeySpec
import javax.crypto.Cipher
import javax.crypto.KeyAgreement
import javax.crypto.spec.GCMParameterSpec
import javax.crypto.spec.SecretKeySpec

/** The same as apps/host/src/main/cast.ts, which explains it: the screen of this phone, straight to a computer on the network. */
class CastKeys(val mine: ByteArray, val theirs: ByteArray, val code: String, val transcript: ByteArray) {
    companion object {
        private val curve: ECParameterSpec by lazy {
            AlgorithmParameters.getInstance("EC").run {
                init(ECGenParameterSpec("secp256r1"))
                getParameterSpec(ECParameterSpec::class.java)
            }
        }

        fun pair(): KeyPair = KeyPairGenerator.getInstance("EC").apply { initialize(ECGenParameterSpec("secp256r1")) }.generateKeyPair()

        /** 04, x, y. */
        fun raw(key: ECPublicKey): ByteArray {
            fun side(v: BigInteger) = v.toByteArray().let { if (it.size > 32) it.copyOfRange(it.size - 32, it.size) else ByteArray(32 - it.size) + it }
            return byteArrayOf(4) + side(key.w.affineX) + side(key.w.affineY)
        }

        /** Null when it is no key. */
        fun of(own: KeyPair, theirs: ByteArray): CastKeys? {
            if (theirs.size != 65 || theirs[0] != 4.toByte()) return null
            val point = ECPoint(BigInteger(1, theirs.copyOfRange(1, 33)), BigInteger(1, theirs.copyOfRange(33, 65)))
            val p = (curve.curve.field as java.security.spec.ECFieldFp).p
            // Not every library looks whether the point is on the curve.
            val right = point.affineX.modPow(BigInteger.valueOf(3), p) + curve.curve.a * point.affineX + curve.curve.b
            if (point.affineX >= p || point.affineY >= p || (point.affineY * point.affineY - right).mod(p).signum() != 0) return null
            val secret = try {
                KeyAgreement.getInstance("ECDH").run {
                    init(own.private)
                    doPhase(KeyFactory.getInstance("EC").generatePublic(ECPublicKeySpec(point, curve)), true)
                    generateSecret()
                }
            } catch (_: GeneralSecurityException) {
                return null
            }
            val transcript = DeskCrypto.sha256(raw(own.public as ECPublicKey) + theirs)
            val out = hkdf(secret, transcript, "jrydesk cast 1".toByteArray(), 68)
            val digits = (ByteBuffer.wrap(out, 64, 4).int.toLong() and 0xffffffffL) % 10_000
            return CastKeys(out.copyOfRange(0, 32), out.copyOfRange(32, 64), digits.toString().padStart(4, '0'), transcript)
        }

        private fun hkdf(secret: ByteArray, salt: ByteArray, info: ByteArray, size: Int): ByteArray {
            val key = DeskCrypto.hmac(salt).doFinal(secret)
            var out = ByteArray(0)
            var block = ByteArray(0)
            var n = 1
            while (out.size < size) {
                block = DeskCrypto.hmac(key).doFinal(block + info + byteArrayOf(n++.toByte()))
                out += block
            }
            return out.copyOf(size)
        }

        fun proof(token: String, transcript: ByteArray, side: String): String? =
            DeskCrypto.fromBase64Url(token)?.let { DeskCrypto.toBase64Url(DeskCrypto.hmac(it).doFinal("jrydesk cast $side".toByteArray() + transcript)) }

        private fun cipher(mode: Int, key: ByteArray, n: Long) = Cipher.getInstance("AES/GCM/NoPadding").apply {
            init(mode, SecretKeySpec(key, "AES"), GCMParameterSpec(128, ByteBuffer.allocate(12).putLong(4, n).array()))
        }

        fun seal(key: ByteArray, n: Long, kind: Int, content: ByteArray): ByteArray = cipher(Cipher.ENCRYPT_MODE, key, n).run {
            val out = ByteArray(content.size + 17)
            val at = update(byteArrayOf(kind.toByte()), 0, 1, out, 0)
            doFinal(content, 0, content.size, out, at)
            out
        }

        fun open(key: ByteArray, n: Long, frame: ByteArray): ByteArray? = if (frame.size < 17) null else try {
            cipher(Cipher.DECRYPT_MODE, key, n).doFinal(frame)
        } catch (_: GeneralSecurityException) {
            null
        }
    }
}

enum class CastEnd(internal val say: () -> String, val number: Int) {
    DENIED({ t("對方拒絕了") }, 721),
    PLAN({ t("投影是會員功能") }, 722),
    BUSY({ t("電腦正在詢問另一支手機，請稍後再試") }, 723),
    LOST({ t("連不上這台電腦") }, 724),
    /** The user of either side ended it. */
    OVER({ "" }, 0);

    val text get() = FailureText(say(), number)
}

/** `token`: from an earlier yes of this computer. */
class CastMe(val id: String, val name: String, val badge: String?, val token: String?)

interface CastEvents {
    /** The computer asks its user; both show these digits. */
    fun asking(code: String)
    /** The screen may be sent now. `token` is for the next time. */
    fun open(token: String)
    /** The computer needs a whole picture. */
    fun key()
}

/** One connection. `run` blocks until it is over; the rest may be called from any thread. */
class CastLine(private val events: CastEvents, private val kind: String = "android") {
    private val socket = Socket()
    private var out: OutputStream? = null
    private var keys: CastKeys? = null
    private var sent = 0L
    private var got = 0L
    private var pictures = 0
    @Volatile private var shown = 0
    @Volatile private var ended = false
    private var held = false

    fun run(host: String, port: Int, me: CastMe): CastEnd = try {
        talk(host, port, me)
    } catch (_: IOException) {
        if (ended) CastEnd.OVER else CastEnd.LOST
    } finally {
        close()
    }

    private fun talk(host: String, port: Int, me: CastMe): CastEnd {
        socket.tcpNoDelay = true
        // What waits in there is already old when it is sent.
        socket.sendBufferSize = 256 * 1024
        socket.connect(InetSocketAddress(host, port), 5000)
        socket.soTimeout = 45_000
        out = socket.getOutputStream()
        val input = DataInputStream(socket.getInputStream().buffered())
        val pair = CastKeys.pair()
        val pub = CastKeys.raw(pair.public as ECPublicKey)
        raw(obj("v" to 1, "commit" to DeskCrypto.toBase64Url(DeskCrypto.sha256(pub))))
        val hello = Json.parse(String(read(input))) as? Json.Obj ?: return CastEnd.LOST
        if ((hello["v"] as? Json.Num)?.value != 1.0) return CastEnd.LOST
        val k = hello["pub"].str(100)?.let(DeskCrypto::fromBase64Url)?.let { CastKeys.of(pair, it) } ?: return CastEnd.LOST
        raw(obj("pub" to DeskCrypto.toBase64Url(pub)))
        keys = k
        val known = me.token?.let { token -> DeskCrypto.fromBase64Url(token)?.takeIf { it.size == 40 }?.let { ByteBuffer.wrap(it).long } }
        say(HELLO, obj("id" to me.id, "name" to me.name, "kind" to kind, "badge" to me.badge.orEmpty(), "until" to (known ?: 0L), "proof" to if (known == null) "" else CastKeys.proof(me.token, k.transcript, "phone").orEmpty()).stringify().toByteArray())
        var asked = false
        while (true) {
            val f = CastKeys.open(k.theirs, got++, read(input)) ?: return CastEnd.LOST
            when (f[0].toInt()) {
                STATE -> {
                    val m = Json.parse(String(f, 1, f.size - 1)) as? Json.Obj ?: return CastEnd.LOST
                    when (m["t"].str(8)) {
                        "ask" -> {
                            asked = true
                            events.asking(k.code)
                        }
                        "ok" -> {
                            val token = m["token"].str(100) ?: return CastEnd.LOST
                            // Nobody was asked, so the computer has to show that it is the one from before.
                            if (!asked && (me.token == null || m["proof"].str(64) != CastKeys.proof(me.token, k.transcript, "pc"))) return CastEnd.LOST
                            socket.soTimeout = 0
                            socket.keepAlive = true
                            events.open(token)
                        }
                        else -> return when (m["reason"].str(16)) {
                            "plan" -> CastEnd.PLAN
                            "busy" -> CastEnd.BUSY
                            else -> CastEnd.DENIED
                        }
                    }
                }
                ACK -> if (f.size == 5) shown = ByteBuffer.wrap(f, 1, 4).int
                KEY -> events.key()
                END -> return CastEnd.OVER
            }
        }
    }

    private fun read(input: DataInputStream): ByteArray {
        val n = input.readInt()
        if (n !in 1..MAX_FRAME) throw IOException("frame")
        return ByteArray(n).also(input::readFully)
    }

    private fun raw(m: Json) = raw(m.stringify().toByteArray())

    @Synchronized
    private fun raw(content: ByteArray) {
        val o = out ?: return
        o.write(ByteBuffer.allocate(4 + content.size).putInt(content.size).put(content).array())
    }

    @Synchronized
    private fun say(kind: Int, content: ByteArray) {
        val k = keys ?: return
        try {
            raw(CastKeys.seal(k.mine, sent++, kind, content))
        } catch (_: IOException) {
            close()
        }
    }

    fun config(width: Int, height: Int, rate: Int?, channels: Int) =
        say(CONFIG, obj("width" to width, "height" to height, "sound" to rate?.let { obj("rate" to it, "channels" to channels) }).stringify().toByteArray())

    /** False: the computer is behind, this one was left out, and the next has to be a whole picture. */
    fun video(whole: Boolean, timeUs: Long, data: ByteArray): Boolean {
        val behind = pictures - shown
        if (held && !(whole && behind <= RESUME)) return false
        if (!whole && behind > MOST) {
            held = true
            return false
        }
        held = false
        pictures++
        say(VIDEO, ByteBuffer.allocate(9 + data.size).put(if (whole) 1 else 0).putLong(timeUs).put(data).array())
        return true
    }

    fun sound(timeUs: Long, pcm: ByteArray, size: Int) = say(SOUND, ByteBuffer.allocate(8 + size).putLong(timeUs).put(pcm, 0, size).array())

    /** Ends it from this side. */
    fun end() {
        ended = true
        say(BYE, ByteArray(0))
        close()
    }

    private fun close() {
        try {
            socket.close()
        } catch (_: IOException) {
            // It is over anyway.
        }
    }

    private companion object {
        const val HELLO = 1
        const val CONFIG = 2
        const val VIDEO = 3
        const val SOUND = 4
        const val BYE = 5
        const val STATE = 1
        const val ACK = 2
        const val KEY = 3
        const val END = 4
        const val MAX_FRAME = 65_536
        /** Pictures on the way. At 60 a second this is a fifth of a second. */
        const val MOST = 12
        const val RESUME = 3
    }
}
