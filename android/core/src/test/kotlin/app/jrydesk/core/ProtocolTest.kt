package app.jrydesk.core

import org.junit.Assert.assertArrayEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

private val parsers: Map<String, (String) -> String?> = mapOf(
    "toServer" to { ToServer.parse(it)?.encode() },
    "fromServer" to { FromServer.parse(it)?.encode() },
    "peerFromClient" to { PeerFromClient.parse(it)?.encode() },
    "peerFromHost" to { PeerFromHost.parse(it)?.encode() },
    "input" to { InputMessage.parse(it)?.encode() },
    "controlFromHost" to { ControlFromHost.parse(it)?.encode() },
    "controlFromClient" to { ControlFromClient.parse(it)?.encode() },
    "fileFromClient" to { FileFromClient.parse(it)?.encode() },
    "fileFromHost" to { FileFromHost.parse(it)?.encode() },
)

private fun reparse(kind: String, text: String) = parsers.getValue(kind)(text)

class CryptoTest {
    private val vectors = Fixtures.swift("vectors.json")

    @Test fun escapesStringsLikeJavaScript() {
        val list = vectors["escapes"].objects
        assertTrue(list.size > 10)
        for (v in list) {
            val s = String(ByteArray(v["s"].items.size) { v["s"].items[it].number.toInt().toByte() })
            eq(v["json"].text, Json.Str(s).stringify())
            eq(Json.Str(s), Json.parse(v["json"].text))
        }
    }

    @Test fun writesNumbersLikeJavaScript() {
        val want = mapOf(
            0.0 to "0", -0.0 to "0", 1.5 to "1.5", 1e21 to "1e+21", 1e20 to "100000000000000000000", 0.1 + 0.2 to "0.30000000000000004",
            1e-6 to "0.000001", 1.5e-7 to "1.5e-7", -123456.789 to "-123456.789", 9007199254740993.0 to "9007199254740992", 1.0 / 3 to "0.3333333333333333",
            Double.NaN to "null",
        )
        for ((d, s) in want) eq(s, Json.Num(d).stringify())
    }

    @Test fun derivesTheSameKeys() {
        for (v in vectors["pbkdf2"].objects) {
            val key = DeskCrypto.deriveKey(v["password"].text, v["salt"].text, v["iterations"].number.toInt())
            eq(v["key"].text, key?.let(DeskCrypto::toBase64Url), v["password"].text)
        }
        assertNull(DeskCrypto.deriveKey("x", "abcde", 1))
    }

    @Test fun computesTheSameMacs() {
        val list = vectors["contexts"].objects
        eq(6, list.size)
        for (v in list) {
            val method = AuthMethod.entries.first { it.wire == v["method"].text }
            val ctx = DeskCrypto.Context(v["hostId"].text, method, v["clientNonce"].text, v["hostNonce"].text, v["deviceId"].text)
            val key = DeskCrypto.fromBase64Url(v["key"].text)!!
            eq(v["clientProof"].text, DeskCrypto.clientProof(key, ctx))
            eq(v["hostProof"].text, DeskCrypto.hostProof(key, ctx))
            val session = DeskCrypto.sessionKey(key, ctx)
            eq(v["sessionKey"].text, DeskCrypto.toBase64Url(session))
            for (s in v["sdp"].objects) {
                eq(s["offer"].text, DeskCrypto.sdpMac(session, DeskCrypto.SdpType.OFFER, s["s"].text))
                eq(s["answer"].text, DeskCrypto.sdpMac(session, DeskCrypto.SdpType.ANSWER, s["s"].text))
            }
        }
    }

    @Test fun base64url() {
        for (v in vectors["base64url"].objects) {
            val data = DeskCrypto.fromBase64Url(v["text"].text)!!
            eq(v["hex"].text, data.joinToString("") { "%02x".format(it) })
            eq(v["text"].text, DeskCrypto.toBase64Url(data))
        }
        for (v in vectors["badBase64url"].items) assertNull(DeskCrypto.fromBase64Url(v.text))
        val t = DeskCrypto.randomToken()
        assertTrue(t.length == 43 && t != DeskCrypto.randomToken())
        assertTrue(DeskCrypto.safeEqual(t, t))
        assertFalse(DeskCrypto.safeEqual(t, t.drop(1) + "!"))
        assertFalse(DeskCrypto.safeEqual("é", "e\u0301"))
    }
}

class MessageTest {
    private val samples = Fixtures.swift("vectors.json")["samples"].items.map { it.items }

    /** Fractional file sizes are cut to whole bytes, and permissions of 2.0 lack those that came later. */
    private fun normal(v: Json): Json = when (v) {
        is Json.Arr -> Json.Arr(v.items.map(::normal))
        is Json.Obj -> {
            val fields = v.fields.mapValues { (key, item) ->
                if (key == "size" && item is Json.Num) Json.Num(Math.floor(item.value)) else normal(item)
            }
            val permissions = listOf("input", "clipboard", "files", "audio", "system").all { it in fields }
            val extra = if (permissions) listOf("draw", "record", "print", "privacy", "tunnel").filter { it !in fields } else emptyList()
            Json.Obj(fields + extra.map { it to Json.Bool(false) })
        }
        else -> v
    }

    @Test fun agreesWithTheOriginalOnEverySample() {
        assertTrue(samples.size > 5000)
        val wrong = samples.mapNotNull { (kind, text, result) ->
            val want = if (result == Json.Null) null else Json.parse(result.text)?.let(::normal)
            val got = reparse(kind.text, text.text)?.let(Json::parse)?.let(::normal)
            if (want == got) null else "${kind.text} ${text.text.take(300)}: expected ${want?.stringify()?.take(200)}, got ${got?.stringify()?.take(200)}"
        }
        assertTrue("${wrong.size} wrong:\n" + wrong.take(20).joinToString("\n"), wrong.isEmpty())
    }

    @Test fun survivesHostileInput() {
        val relayed = "{\"t\":\"relay\",\"sessionId\":\"s\",\"data\":" + "[".repeat(5000) + "]".repeat(5000) + "}"
        var nested = "{\"t\":\"release\"}"
        repeat(8) { nested = Json.Str(nested).stringify() }
        for (text in listOf("[".repeat(200_000), "{\"t\":".repeat(100_000), relayed, nested, "\"" + "\\ud800".repeat(10_000) + "\"", "9".repeat(200_000))) {
            for (k in parsers.keys) assertNull(reparse(k, text))
        }
        // Truncations and byte flips of real messages must never throw.
        val rng = SplitMix(1u)
        val short = samples.filter { it[1].text.length < 600 }
        repeat(20_000) {
            val s = short[rng.next(short.size)]
            var b = s[1].text.toByteArray()
            if (b.isEmpty()) return@repeat
            if (rng.next(2) == 0) b = b.copyOf(b.size - rng.next(b.size))
            repeat(rng.next(4)) { b[rng.next(b.size)] = rng.next().toByte() }
            reparse(s[0].text, String(b))
        }
    }

    @Test fun tellsBooleansFromNumbers() {
        assertNull(InputMessage.parse("""{"t":"key","code":"KeyA","down":1}"""))
        assertNull(InputMessage.parse("""{"t":"move","x":true,"y":0}"""))
        assertNull(ControlFromHost.parse("""{"t":"pong","id":false}"""))
    }

    @Test fun fileChunks() {
        val c = FileChunk.decode(FileChunk.encode(0xFFFF_FFFE, byteArrayOf(1, 2, 3)))!!
        eq(0xFFFF_FFFE, c.id)
        assertArrayEquals(byteArrayOf(1, 2, 3), c.data)
        assertArrayEquals(byteArrayOf(0, 0, 0, 1, 9), FileChunk.encode(1, byteArrayOf(9)))
        assertArrayEquals(byteArrayOf(0, 0, 0, 1, 9), FileChunk.encode(1, byteArrayOf(9, 8), 1))
        assertNull(FileChunk.decode(ByteArray(3)))
        assertNull(FileChunk.decode(ByteArray(5 + Limits.FILE_CHUNK_BYTES)))
    }

    @Test fun cutsTextWithoutBreakingSurrogates() {
        eq("a", "a😀b".cut(2))
        eq("a😀", "a😀b".cut(3))
        eq("abc", "abc".cut(3))
    }
}

/** Against packages/protocol/vectors/v3.json. */
class V3VectorsTest {
    private val v = Fixtures.vectors("v3.json")
    private fun bytes(text: Json?) = DeskCrypto.fromBase64Url(text.text)!!

    private val allPermissionKeys = listOf("input", "clipboard", "files", "audio", "system", "draw", "record", "print", "privacy", "tunnel")

    @Test fun readsEveryNewMessage() {
        for ((kind, list) in (v["good"] as Json.Obj).fields) {
            for (m in list.items) eq(m, reparse(kind, m.stringify())?.let(Json::parse), "$kind ${m.stringify()}")
        }
    }

    @Test fun refusesTheBadOnes() {
        for ((kind, list) in (v["bad"] as Json.Obj).fields) for (m in list.items) assertNull(m.stringify(), reparse(kind, m.stringify()))
    }

    @Test fun missingPermissionsAreRefused() {
        val p = v["permissions"] as Json.Obj
        val read = Permissions.parse(p["from"])!!.json
        eq(p["to"], read)
        eq(allPermissionKeys, read.fields.keys.toList())
    }

    @Test fun ignoresFeaturesOfLaterVersions() {
        val m = PeerFromClient.parse("""{"t":"hello","clientNonce":"${"c".repeat(22)}","clientName":"x","deviceId":"${"d".repeat(22)}","features":["clip","telepathy",5]}""")
        eq(setOf(Feature.CLIP), (m as PeerFromClient.Hello).features)
    }

    @Test fun provesCodesAndWakeKeys() {
        val c = v["code"] as Json.Obj
        eq(c["proof"].text, DeskCrypto.codeProof(bytes(c["session"]), c["typed"].text))
        eq(c["recoveryProof"].text, DeskCrypto.codeProof(bytes(c["session"]), c["recovery"].text))
        eq((v["wake"] as Json.Obj)["proof"].text, DeskCrypto.wakeProof((v["wake"] as Json.Obj)["key"].text))
        val l = v["lan"] as Json.Obj
        eq(l["proof"].text, DeskCrypto.lanProof(l["key"].text, l["hostId"].text, l["nonce"].text))
    }

    @Test fun readsAndWritesTheBook() {
        val b = v["book"] as Json.Obj
        val key = SyncKey.parse(b["key"].text)!!
        eq(b["key"].text, key.text)
        eq(b["id"].text, key.bookId)
        eq(b["auth"].text, key.bookAuth)
        eq(b["link"].text, key.link(ServerAddress.parse("https://desk.example.com")))
        eq(ServerAddress.parse("https://desk.example.com") to key, SyncKey.parseLink(b["link"].text))
        val items = b["items"].items.map { BookItem.parse(it)!! }
        eq(b["items"], Json.Arr(items.map { it.json }))
        val sealed = bytes(b["sealed"])
        eq(items, key.open(sealed))
        eq(items, key.open(key.seal(items)))
        sealed[20] = (sealed[20] + 1).toByte()
        assertNull(key.open(sealed))
        assertNull(SyncKey.random().open(bytes(b["sealed"])))
        assertNull(key.open(ByteArray(10)))
    }

    @Test fun mergesBooksInAnyOrder() {
        val m = (v["book"] as Json.Obj)["merge"] as Json.Obj
        fun read(k: String) = m[k].items.map { BookItem.parse(it)!! }
        val now = m["now"].number.toLong()
        eq(read("out"), Book.merge(read("a"), read("b"), now))
        eq(read("out"), Book.merge(read("b"), read("a"), now))
        eq(read("out"), Book.merge(read("out"), read("a"), now))
        eq(listOf("111111111", "333333333", "444444444"), Book.merge(read("a"), read("b"), now + Book.TOMBSTONE_MS).map { it.hostId })
    }

    @Test fun syncKeysAreForgivingToType() {
        val key = SyncKey.random()
        eq(key, SyncKey.parse(" " + key.text.lowercase().replace("-", " ")))
        assertNotEquals(key, SyncKey.random())
        for (bad in listOf("", "ABCD", key.text + "AA", key.text.replaceRange(0, 1, "1"))) assertNull(bad, SyncKey.parse(bad))
        for (bad in listOf("jrydesk-sync:http://evil.example#${key.text}", "https://desk.example.com#${key.text}", "jrydesk-sync:https://a#AAAA")) {
            assertNull(bad, SyncKey.parseLink(bad))
        }
    }

    @Test fun framesTheTunnel() {
        val t = v["tunnel"] as Json.Obj
        val frame = TunnelFrame(t["id"].number.toLong(), TunnelOp.entries[t["op"].number.toInt()], bytes(t["payload"]))
        eq(t["frame"].text, DeskCrypto.toBase64Url(frame.encode()))
        val back = TunnelFrame.decode(frame.encode())!!
        eq(frame.id to frame.op, back.id to back.op)
        assertArrayEquals(frame.payload, back.payload)
        assertNull(TunnelFrame.decode(ByteArray(4)))
        assertNull(TunnelFrame.decode(byteArrayOf(0, 0, 0, 1, 6)))
        assertNull(TunnelFrame.decode(byteArrayOf(0, 0, 0, 1, -1)))
        assertNull(TunnelFrame.decode(ByteArray(6 + TunnelFrame.DATA_BYTES)))
    }

    @Test fun relativePaths() {
        val r = v["relative"] as Json.Obj
        for (s in r["good"].items) assertTrue(s.text, isRelativePath(s.text))
        for (s in r["bad"].items) assertFalse(s.text, isRelativePath(s.text))
    }
}
