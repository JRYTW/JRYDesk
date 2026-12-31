package app.jrydesk.core

import java.util.Base64
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertThrows
import org.junit.Assert.assertTrue
import org.junit.Test

/** Made with node:crypto, as the release script does. */
private const val KEY = "r3QTHezr7H8ukBWU0ktLikKM+OmjsnDppm8P4h+ZWGg="
private const val SIGNED = """{"payload":"eyJzY2hlbWEiOjEsInB1Ymxpc2hlZEF0IjoxLCJhbmRyb2lkIjp7InZlcnNpb24iOiIzLjEuMCIsImJ1aWxkIjoiMzEiLCJub3RlcyI6WyLpgKPnt5rmm7Tlv6siXSwibWluU2RrIjoyNiwiYXBrIjp7ImZpbGUiOiJQYWxtRGVzay0zLjEuMC5hcGsiLCJzaXplIjoxMCwic2hhMjU2IjoiYWFhYWFhYWFhYWFhYWFhYWFhYWFhYWFhYWFhYWFhYWFhYWFhYWFhYWFhYWFhYWFhYWFhYWFhYWFhYWFhYWFhYSJ9fX0=","signature":"DMitY3GGY5sWI4PqS99vVS6x0qJSRPluDWT2WKAM1/6b854LaDoQ7zR/iWr2AF4fzMIBbxRwIWDpE/3x9yIAAA=="}"""
private val HASH = "a".repeat(64)

class UpdateTest {
    private fun text(
        version: String = "3.0.0", file: String = "JRYDesk-3.0.0.apk", size: String = "10", hash: String = HASH, build: String = "7",
        minSdk: String = "26", notes: String = "[]",
    ) = """{"schema":1,"publishedAt":1,"windows":{"version":"3.0.0"},"android":{"version":"$version","build":"$build","notes":$notes,"minSdk":$minSdk,
        "apk":{"file":"$file","size":$size,"sha256":"$hash"}}}"""

    @Test fun readsACompleteFile() {
        val apk = UpdateFile("JRYDesk-3.0.0.apk", 10, HASH)
        eq(UpdateInfo(1.0, UpdateInfo.Release("3.0.0", 7, emptyList(), 26, apk)), UpdateInfo.parse(text()))
        eq(UpdateInfo(5.0, null), UpdateInfo.parse("""{"schema":1,"publishedAt":5}"""))
        // The one for televisions stands beside it.
        val both = UpdateInfo.parse(text().replace(""","android":""", """,${"\"tv\":" + text().substringAfter("\"android\":").dropLast(1).replace("3.0.0.apk", "TV.apk")},"android":"""))!!
        eq("JRYDesk-TV.apk", both.tv!!.apk.file)
        eq("JRYDesk-3.0.0.apk", both.android!!.apk.file)
    }

    @Test fun refusesFileNames() {
        for (name in listOf("../x.apk", "a/b.apk", "C:\\\\x.apk", "a..apk", "", ".apk", "a".repeat(101))) assertNull(name, UpdateInfo.parse(text(file = name)))
    }

    @Test fun refusesOddValues() {
        for (v in listOf("2.0", "2.0.0-beta", "02.0.0", "2.0.100000", "2..0", "")) assertNull(v, UpdateInfo.parse(text(version = v)))
        for (s in listOf("0", "1e12", "1.5", "-1", "\"5\"")) assertNull(s, UpdateInfo.parse(text(size = s)))
        assertNull(UpdateInfo.parse(text(hash = "A".repeat(64))))
        for (b in listOf("7a", "", "12345678901")) assertNull(b, UpdateInfo.parse(text(build = b)))
        for (m in listOf("0", "26.5", "\"26\"", "5000")) assertNull(m, UpdateInfo.parse(text(minSdk = m)))
        assertNull(UpdateInfo.parse(text().replace("\"schema\":1", "\"schema\":2")))
        assertNull(UpdateInfo.parse(text() + " ".repeat(65 * 1024)))
    }

    @Test fun limitsTheNotes() {
        val long = "\"" + "字".repeat(300) + "\""
        val notes = UpdateInfo.parse(text(notes = "[5," + List(30) { long }.joinToString(",") + "]"))!!.android!!.notes
        assertTrue(notes.size == 20 && notes.all { it.length == 200 })
    }

    @Test fun readsTheEnvelope() {
        eq("YQ==" to "Yg==", UpdateInfo.envelope("""{"payload":"YQ==","signature":"Yg=="}"""))
        for (bad in listOf("", "[]", """{"payload":"*","signature":"a"}""", """{"payload":1}""", """{"payload":"","signature":"Yg=="}""", """{"payload":"YQ===","signature":"Yg=="}""")) {
            assertNull(bad, UpdateInfo.envelope(bad))
        }
    }

    @Test fun comparesNumerically() {
        assertTrue(UpdateInfo.compare("2.10.0", "2.9.9") > 0)
        eq(0, UpdateInfo.compare("2.0.0", "2.0.0"))
        assertTrue(UpdateInfo.compare("junk", "0.0.0") < 0)
    }

    private fun problem(text: String, key: UpdateKey) =
        assertThrows(UpdateInfo.Failure::class.java) { UpdateInfo.open(text, key) }.problem

    @Test fun opensOnlyWhatTheKeySigned() {
        val key = UpdateKey.parse(KEY)!!
        val release = UpdateInfo.open(SIGNED, key).android!!
        eq("3.1.0" to listOf("連線更快"), release.version to release.notes)
        // One changed character of the payload, a damaged signature, and the key of somebody else.
        eq(UpdateInfo.Problem.BAD_SIGNATURE, problem(SIGNED.replace("eyJzY2", "eyJzY3"), key))
        val at = SIGNED.indexOf("\"signature\":\"") + 16
        eq(UpdateInfo.Problem.BAD_SIGNATURE, problem(SIGNED.replaceRange(at, at + 1, if (SIGNED[at] == 'A') "B" else "A"), key))
        eq(UpdateInfo.Problem.BAD_SIGNATURE, problem("""{"payload":"YQ==","signature":"Yg=="}""", key))
        eq(UpdateInfo.Problem.MALFORMED, problem("<html>", key))
        eq(UpdateInfo.Problem.BAD_SIGNATURE, problem(SIGNED, UpdateKey.parse(Base64.getEncoder().encodeToString(ByteArray(32) { 9 }))!!))
    }

    @Test fun noKeyMeansNoUpdates() {
        for (bad in listOf("", " ", "abc", "\$(PD_UPDATE_KEY)", Base64.getEncoder().encodeToString(ByteArray(31) { 1 }))) assertNull(bad, UpdateKey.parse(bad))
    }
}

class Ed25519Test {
    private fun hex(s: String) = ByteArray(s.length / 2) { s.substring(it * 2, it * 2 + 2).toInt(16).toByte() }

    /** RFC 8032, section 7.1. */
    @Test fun standardVectors() {
        val cases = listOf(
            Triple(
                "d75a980182b10ab7d54bfed3c964073a0ee172f3daa62325af021a68f707511a", "",
                "e5564300c360ac729086e2cc806e828a84877f1eb8e5d974d873e065224901555fb8821590a33bacc61e39701cf9b46bd25bf5f0595bbe24655141438e7a100b",
            ),
            Triple(
                "3d4017c3e843895a92b70aa74d1b7ebc9c982ccf2ec4968cc0cd55f12af4660c", "72",
                "92a009a9f0d4cab8720e820b5f642540a2b27b5416503f8fb3762223ebdb69da085ac1e43e15996e458f3613d0f11d8c387b2eaeb4302aeeb00d291612bb0c00",
            ),
        )
        for ((key, message, signature) in cases) {
            assertTrue(Ed25519.verify(hex(key), hex(message), hex(signature)))
            assertFalse(Ed25519.verify(hex(key), hex(message) + 1, hex(signature)))
        }
        // S beyond the order of the group would make signatures malleable.
        val (key, message, signature) = cases[0]
        assertFalse(Ed25519.verify(hex(key), hex(message), hex(signature.dropLast(2) + "fb")))
        assertFalse(Ed25519.verify(ByteArray(32) { -1 }, hex(message), hex(signature)))
    }

    @Test fun updatesLieInAFolderThatOnlyTheAppsKnow() {
        assertEquals("/updates/abc/latest.json", UpdateInfo.path("abc", UpdateInfo.FILE_NAME))
        assertEquals("/updates/latest.json", UpdateInfo.path("", UpdateInfo.FILE_NAME))
    }

    @Test fun agreesWithTheProviderOfTheJvm() {
        val pair = java.security.KeyPairGenerator.getInstance("Ed25519").generateKeyPair()
        val key = pair.public.encoded.takeLast(32).toByteArray()
        repeat(20) { i ->
            val message = ByteArray(i * 7) { (it * i).toByte() }
            val signature = java.security.Signature.getInstance("Ed25519").run {
                initSign(pair.private)
                update(message)
                sign()
            }
            assertTrue(Ed25519.verify(key, message, signature))
            signature[i] = (signature[i] + 1).toByte()
            assertFalse(Ed25519.verify(key, message, signature))
        }
    }
}
