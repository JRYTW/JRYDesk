package app.jrydesk.android

import java.net.InetAddress
import java.net.ServerSocket
import java.net.Socket
import java.security.MessageDigest
import java.util.Base64
import kotlin.concurrent.thread
import org.json.JSONArray
import org.json.JSONObject

/** The account part of a JRYDesk server, on this very phone. */
class Desk : AutoCloseable {
    private val socket = ServerSocket(0, 8, InetAddress.getByName("127.0.0.1"))
    val address = "http://127.0.0.1:${socket.localPort}"
    /** Method and path of every request about the account. */
    val asked = ArrayList<String>()
    /** Computers that are reported online. */
    @Volatile var online = setOf<String>()
    private var challenge = ""
    private var account = false
    private var licence = false
    private var phone = true

    init {
        thread(isDaemon = true) {
            while (!socket.isClosed) try { socket.accept().use(::serve) } catch (_: java.io.IOException) {}
        }
    }

    override fun close() = socket.close()

    /** What the browser would do: leads to the app with a code for this challenge. */
    fun browser(url: String): String {
        val query = url.substringAfter('?').split('&').associate { it.substringBefore('=') to it.substringAfter('=') }
        challenge = query.getValue("challenge")
        return "jrydesk://signin?code=$CODE&state=${query["state"]}"
    }

    private fun serve(s: Socket) {
        val input = s.getInputStream()
        val head = StringBuilder()
        while (!head.endsWith("\r\n\r\n")) head.append(input.read().also { if (it < 0) return }.toChar())
        val lines = head.lines()
        val (method, path) = lines[0].split(' ')
        val length = lines.firstOrNull { it.startsWith("content-length:", ignoreCase = true) }?.substringAfter(':')?.trim()?.toInt() ?: 0
        val body = String(ByteArray(length).also { var n = 0; while (n < length) n += input.read(it, n, length - n) })
        val pass = lines.any { it.equals("Authorization: Bearer $PASS", ignoreCase = true) }
        val (status, answer) = answer(method, path, body, pass)
        val bytes = (answer?.toString() ?: "").toByteArray()
        s.getOutputStream().apply {
            write("HTTP/1.1 $status -\r\nContent-Type: application/json\r\nContent-Length: ${bytes.size}\r\nConnection: close\r\n\r\n".toByteArray())
            write(bytes)
            flush()
        }
    }

    private fun answer(method: String, path: String, body: String, pass: Boolean): Pair<Int, JSONObject?> {
        val json = if (body.isEmpty()) JSONObject() else JSONObject(body)
        if (path == "/api/health") return 200 to JSONObject().put("ok", true)
        if (path == "/api/status") {
            val hosts = json.getJSONArray("hosts")
            return 200 to JSONObject().put("online", JSONArray(List(hosts.length()) { hosts.getJSONObject(it).getString("id") }.filter { it in online }))
        }
        if (!path.startsWith("/api/account")) return 404 to null
        synchronized(asked) { asked += "$method ${path.removePrefix("/api/account")}" }
        fun no(status: Int, error: String) = status to JSONObject().put("error", error)
        return when ("$method ${path.removePrefix("/api/account")}") {
            "GET /info" -> 200 to JSONObject().put("signIn", true).put("limits", true)
            "POST /token" -> {
                val proof = Base64.getUrlEncoder().withoutPadding().encodeToString(MessageDigest.getInstance("SHA-256").digest(json.getString("verifier").toByteArray()))
                if (json.getString("code") != CODE || proof != challenge) return no(410, "expired")
                account = true
                200 to JSONObject().put("pass", PASS).put("me", me())
            }
            "POST /licence" -> {
                if (json.getString("code") != LICENCE) return no(404, "licence-unknown")
                licence = true
                200 to JSONObject().put("pass", PASS).put("me", me())
            }
            "GET /me" -> if (pass) 200 to me() else no(401, "signed-out")
            "GET /devices" -> 200 to JSONObject().put("devices", JSONArray(listOfNotNull(device("a", "Pixel 9", "android", true, true), device("b", "書房電腦", "windows", true, false), device("c", "iPad", "ios", false, false).takeIf { phone })))
            "DELETE /devices/${"c".repeat(16)}" -> 204 to null.also { phone = false }
            "DELETE /licence" -> rest { licence = false }
            "POST /confirm" -> 200 to JSONObject().put("ticket", "proof")
            "DELETE " -> if (json.getString("ticket") != "proof") no(410, "expired") else rest { account = false }
            "POST /signout" -> rest { account = false }
            else -> no(404, "not-found")
        }
    }

    private fun rest(change: () -> Unit): Pair<Int, JSONObject?> {
        change()
        return if (account || licence) 200 to me() else 204 to null
    }

    private fun device(id: String, name: String, kind: String, online: Boolean, current: Boolean) =
        JSONObject().put("id", id.repeat(16)).put("name", name).put("kind", kind).put("hostId", JSONObject.NULL).put("online", online).put("seenAt", 1_790_000_000_000).put("current", current)

    private fun me() = JSONObject()
        .put("account", if (!account) JSONObject.NULL else JSONObject().put("id", "a".repeat(16)).put("name", "王小明").put("email", "ming@example.com").put("picture", "").put("plan", "free").put("until", JSONObject.NULL))
        .put("licence", if (!licence) JSONObject.NULL else JSONObject().put("hint", "WXYZ").put("plan", "paid").put("until", 1_830_000_000_000))
        .put("plan", if (licence) "paid" else "free").put("until", if (licence) 1_830_000_000_000 else JSONObject.NULL)
        .put("owner", false).put("badge", "b".repeat(40) + "." + "c".repeat(86)).put("book", JSONObject.NULL)

    companion object {
        const val LICENCE = "ABCDEFGHJKMNPQRSWXYZ"
        private val CODE = "k".repeat(43)
        private val PASS = "p".repeat(43)
    }
}
