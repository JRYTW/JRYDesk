package app.jrydesk.core

import java.math.BigInteger
import java.security.KeyFactory
import java.security.KeyPair
import java.security.interfaces.ECPublicKey
import java.security.spec.ECPrivateKeySpec
import java.util.HexFormat
import org.junit.Assert.assertArrayEquals
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test

/** The values are those of apps/host/test/cast.test.ts. */
class CastTest {
    private val hex: HexFormat = HexFormat.of()
    private val phonePub = hex.parseHex(PHONE)
    private val pcPub = hex.parseHex(PC)

    private fun keys(): CastKeys {
        val any = CastKeys.pair()
        val spec = (any.public as ECPublicKey).params
        val private = KeyFactory.getInstance("EC").generatePrivate(ECPrivateKeySpec(BigInteger(1, ByteArray(32) { 7 }), spec))
        val point = java.security.spec.ECPoint(BigInteger(1, phonePub.copyOfRange(1, 33)), BigInteger(1, phonePub.copyOfRange(33, 65)))
        val public = KeyFactory.getInstance("EC").generatePublic(java.security.spec.ECPublicKeySpec(point, spec))
        assertArrayEquals(phonePub, CastKeys.raw(public as ECPublicKey))
        return CastKeys.of(KeyPair(public, private), pcPub)!!
    }

    @Test
    fun agreesWithTheComputer() {
        val k = keys()
        assertEquals("9760", k.code)
        assertEquals("27aefa1e0de25ec05013f06f0bb5527c65d31f0be6815be9f25d6eba0bf643dc", hex.formatHex(k.mine))
        assertEquals("0706d1bccd9ac0e6d34864116907299549b4e955fb3abe2652cc8473cc519703", hex.formatHex(k.theirs))
        assertEquals("oCrdHqWwZZvMlZAemuiQDreHU2HaLk1BZJnnzUVZBsU", CastKeys.proof(DeskCrypto.toBase64Url(ByteArray(40) { 3 }), k.transcript, "phone"))
        val frame = CastKeys.seal(k.mine, 258, 3, "hello".toByteArray())
        assertEquals("30012db56a2665e9efc483cab304dc4316d481e7bdd4", hex.formatHex(frame))
        assertEquals("\u0003hello", CastKeys.open(k.mine, 258, frame)?.let(::String))
        assertNull(CastKeys.open(k.mine, 259, frame))
    }

    @Test
    fun refusesPointsOffTheCurve() {
        assertNull(CastKeys.of(CastKeys.pair(), pcPub.copyOf().also { it[64] = (it[64] + 1).toByte() }))
        assertNull(CastKeys.of(CastKeys.pair(), pcPub.copyOf(64)))
    }

    private companion object {
        const val PHONE = "041e18532fd4754c02f3041d9c75ceb33b83ffd81ac7ce4fe882ccb1c98bc5896ea46c311c4e2ff40dd96a3653e6e45445d32dfe486eced75c7a90c6a18881c0a3"
        const val PC = "047135fa4fd93a09dce98bbf681b4bfcf50e7c0d6354e62afb0bff2a3429617865ed4c1f02ddb9023ee56a557e515d6a9dc66c11f220960de594334df588776724"
    }
}
