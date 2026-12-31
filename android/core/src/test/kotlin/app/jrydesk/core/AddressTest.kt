package app.jrydesk.core

import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertThrows
import org.junit.Test

class ServerAddressTest {
    private fun error(s: String): ServerAddressError? = try {
        ServerAddress.parse(s)
        null
    } catch (e: ServerAddressException) {
        e.error
    }

    @Test fun accepts() {
        val cases = mapOf(
            "192.168.1.5" to "http://192.168.1.5:8470",
            " 192.168.1.5:9000 \n" to "http://192.168.1.5:9000",
            "http://192.168.1.5:8471/#id=123456789&pw=x" to "http://192.168.1.5:8471",
            "HTTP://10.0.0.1/" to "http://10.0.0.1:8470",
            "172.16.0.1" to "http://172.16.0.1:8470", "172.31.255.255" to "http://172.31.255.255:8470",
            "100.64.0.1" to "http://100.64.0.1:8470", "100.127.9.9" to "http://100.127.9.9:8470",
            "169.254.1.1" to "http://169.254.1.1:8470", "127.0.0.1:8571" to "http://127.0.0.1:8571",
            "localhost" to "http://localhost:8470", "My-PC" to "http://my-pc:8470", "desktop.local." to "http://desktop.local:8470",
            "[::1]:8470" to "http://[::1]:8470", "fd00::1" to "http://[fd00::1]:8470", "[FE80:0:0:0:0:0:0:1]" to "http://[fe80::1]:8470",
            "http://[::ffff:192.168.1.5]:80" to "http://[::ffff:c0a8:105]:80",
            "https://example.com" to "https://example.com:443", "https://example.com:8443/x?y" to "https://example.com:8443",
            "example.com" to "https://example.com:443", "8.8.8.8" to "https://8.8.8.8:443", "https://192.168.1.5" to "https://192.168.1.5:443",
            "https://[2001:db8:0:0:1:0:0:1]" to "https://[2001:db8::1:0:0:1]:443", "[fe80::1%wlan0]" to "http://[fe80::1%25wlan0]:8470",
        )
        for ((input, want) in cases) {
            val a = ServerAddress.parse(input)
            eq(want, a.text)
            eq(a, ServerAddress.parse(a.text))
            eq(want.replaceFirst("http", "ws") + "/ws", a.webSocketUrl)
            if ('%' !in want) eq(a.host, java.net.URI(a.webSocketUrl).host.trim('[', ']'))
        }
    }

    @Test fun refusesPlainHttpOutside() {
        for (s in listOf(
            "http://example.com", "http://8.8.8.8", "http://172.32.0.1", "http://172.15.0.1", "http://100.128.0.1", "http://100.63.0.1", "http://192.169.0.1",
            "http://169.253.0.1", "http://11.0.0.1", "http://0.0.0.0", "http://[2001:db8::1]", "http://[::ffff:8.8.8.8]", "http://[64:ff9b::c0a8:101]", "http://[::]",
            "http://192.168.1.5.example.com", "http://local.example", "http://localhost.example.com", "http://notlocal.xlocal", "http://10.0.0.1.nip.io", "http://[::192.168.1.5]",
        )) eq(ServerAddressError.INSECURE, error(s), s)
    }

    @Test fun refuses() {
        for (s in listOf(
            // Other spellings of IPv4 addresses, which resolvers accept.
            "http://134744072", "http://0x08080808", "http://010.0.0.1", "http://10.1", "http://192.168.257", "http://0x7f.1", "http://192.168.1.256", "http://192.168.1.05",
            "http://127.0.0.1.1", "http://foo.1", "http://1.2.3.0x4", "http://0x", "2130706433", "http://１９２.168.1.5", "http://192。168。1。5", "http://%31%30.0.0.1",
            // Things that make a URL look like it leads elsewhere.
            "http://192.168.1.1@evil.com", "http://192.168.1.1:80@evil.com", "http://user:pw@192.168.1.1", "http://evil.com\\@192.168.1.1", "http://192.168.1.1\\.evil.com",
            "http://10.0.0.1 .evil.com", "http://10.0.0.1\n.evil.com", "https://exa mple.com", "https://例え.jp",
            "ftp://10.0.0.1", "javascript:alert(1)", "file:///c:/x", "ws://10.0.0.1", "//10.0.0.1", "http://", "http:///x", "http://:80", ":80", "http://10.0.0.1:", "http://10.0.0.1:0",
            "http://10.0.0.1:65536", "http://10.0.0.1:+80", "http://10.0.0.1:8a", "http://10.0.0.1:99999999999999999999", "http://a..b", "http://.local", ".", "#id=123456789",
            "http://[::1", "http://[::1]x", "http://[127.0.0.1]", "http://[1:2:3:4:5:6:7]", "http://[1::2::3]", "http://[:::1]", "http://[1:2:3:4:5:6:7:8:9]", "http://[12345::]", "http://[+1::]",
            "http://[fe80::1%]", "http://[::1.2.3]", "http://" + "a".repeat(5000), "a".repeat(64),
        )) eq(ServerAddressError.INVALID, error(s), s)
        eq(ServerAddressError.EMPTY, error(" \n"))
    }

    @Test fun readsTheQrCode() {
        val link = ServerLink.parse("http://192.168.1.5:8470/#id=123456789&pw=Ab%2B3xYz9")
        eq(ServerLink(ServerAddress.parse("192.168.1.5"), "123456789", "Ab+3xYz9"), link)
        eq(ServerLink(ServerAddress.parse("192.168.1.5"), null, null), ServerLink.parse("http://192.168.1.5:8470/"))
        assertThrows(ServerAddressException::class.java) { ServerLink.parse("http://evil.com/#id=123456789&pw=x") }
    }

    @Test fun readsTheFragment() {
        eq("123456789" to "Ab+3xYz9", ServerLink.login("#id=123456789&pw=Ab%2B3xYz9"))
        eq("123456789" to null, ServerLink.login("#id=123%20456%20789"))
        eq("123456789" to "密%zz%4", ServerLink.login("#id=123+456+789&pw=%E5%AF%86%zz%4"))
        eq("123456789" to null, ServerLink.login("#id=123456789&id=999999999&pw="))
        for (bad in listOf("", "#", "#pw=x", "#id=12", "#id=<script>", "#id=123456789&pw=" + "x".repeat(2000))) assertNull(ServerLink.login(bad))
    }
}

/** The cases of packages/protocol/test/address-update.test.ts, and some of this app. */
class DeskAddressTest {
    private fun parse(s: String) = DeskAddress.parseOrNull(s)?.let { listOf(it.hostId, it.server?.origin, it.password) }
    private fun error(s: String): DeskAddressError? = try {
        DeskAddress.parse(s)
        null
    } catch (e: DeskAddressException) {
        e.error
    }

    @Test fun reads() {
        val cases = mapOf(
            "482 915 037" to listOf("482915037", null, null),
            "482-915-037@desk.example.com" to listOf("482915037", "https://desk.example.com", null),
            "482915037@192.168.1.5" to listOf("482915037", "http://192.168.1.5:8470", null),
            "482915037@192.168.1.5:9000" to listOf("482915037", "http://192.168.1.5:9000", null),
            "https://desk.example.com/#id=482915037&pw=Ab%2B1" to listOf("482915037", "https://desk.example.com", "Ab+1"),
            " 482 915 037 @ desk.example.com " to listOf("482915037", "https://desk.example.com", null),
            "HTTPS://desk.example.com:8443/#id=482915037" to listOf("482915037", "https://desk.example.com:8443", null),
        )
        for ((s, want) in cases) eq(want, parse(s), s)
    }

    @Test fun refuses() {
        for (s in listOf(
            "", "123", "082915037", "482915037@", "482915037@a b", "482915037@http://evil.example", "https://desk.example.com", "javascript:alert(1)",
            "http://desk.example.com/#id=482915037&pw=x", "482915037@user:pw@10.0.0.1", "@desk.example.com",
        )) assertNull(s, parse(s))
    }

    @Test fun saysWhatIsWrong() {
        eq(DeskAddressError.Empty, error("  "))
        eq(DeskAddressError.Id, error("48291503"))
        eq(DeskAddressError.Id, error("https://desk.example.com/"))
        eq(DeskAddressError.Server(ServerAddressError.INSECURE), error("482915037@http://8.8.8.8:8470"))
        eq(DeskAddressError.Server(ServerAddressError.EMPTY), error("482915037@"))
    }

    @Test fun writesAddresses() {
        eq("482 915 037", DeskAddress("482915037").text)
        val a = DeskAddress("482915037", ServerAddress.parse("desk.example.com"))
        eq("482 915 037 @ desk.example.com", a.text)
        eq(a, DeskAddress.parse(a.text))
        eq("https://desk.example.com/api/health", a.server?.url("/api/health"))
        eq("[fd00::1]:8470", ServerAddress.parse("[fd00::1]").shortText)
        eq("http://10.0.0.2:8470", ServerAddress.parse("http://10.0.0.2:8470/x").origin)
    }

    @Test fun groupsOnlyDigitsWhileTyping() {
        val cases = mapOf(
            "4829" to "482 9", "482-915037" to "482 915 037", "482915037@10.0.0.1" to "482915037@10.0.0.1", "https://a" to "https://a",
            "4829150371" to "4829150371", "" to "",
        )
        for ((s, want) in cases) eq(want, DeskAddress.formatPartial(s))
    }
}

class HostIdTest {
    @Test fun normalizes() {
        eq("123456789", HostId.normalize("123 456-789"))
        assertNull(HostId.normalize("023456789"))
        assertNull(HostId.normalize("１２３４５６７８９"))
        eq("123 456 789", HostId.format("123456789"))
    }

    @Test fun groupsDigitsWhileTyping() {
        eq("123 4", HostId.formatPartial("1234"))
        eq("123", HostId.formatPartial("123"))
        eq("123 456 789", HostId.formatPartial("12a3-456 7890123"))
    }

    @Test fun keepsTheCaretAfterTheSameDigit() {
        assertEquals(listOf(5, 3, 11), listOf(HostId.digitCaret("123 4", 4), HostId.digitCaret("123 4", 3), HostId.digitCaret("123 456 789", 9)))
    }

    @Test fun formatsSizes() {
        eq(listOf("0 B", "1023 B", "1.5 KB", "150 MB", "1.2 GB"), listOf(0L, 1023, 1536, 150L * 1024 * 1024, 1_288_490_189).map(::formatBytes))
    }

    @Test
    fun `the former name of the server means the present one`() {
        ServerAddress.moved("https://old.example.com", "https://new.example")
        try {
            assertEquals("https://new.example", ServerAddress.parse("https://old.example.com:443").origin)
            assertEquals("https://old.example.com:8443", ServerAddress.parse("old.example.com:8443").origin)
            assertEquals("https://other.example.com", ServerAddress.parse("other.example.com").origin)
            assertEquals("https://new.example", ServerAddress.current("https://old.example.com"))
        } finally {
            ServerAddress.moved("", "")
        }
        assertEquals("https://old.example.com", ServerAddress.parse("old.example.com").origin)
    }
}
