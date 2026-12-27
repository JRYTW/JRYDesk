package app.jrydesk.android

import androidx.test.platform.app.InstrumentationRegistry
import java.net.HttpURLConnection
import java.net.URL
import org.json.JSONArray
import org.json.JSONObject
import org.junit.Assume

/** The other end of live/run.mjs: what the host printed, and the person in front of the PC. */
class Bridge(private val base: String) {
    fun call(op: String, vararg args: Pair<String, Any?>): Any? {
        val c = URL("$base/$op").openConnection() as HttpURLConnection
        c.readTimeout = 30_000
        c.doOutput = true
        c.outputStream.use { it.write(JSONObject(args.toMap()).toString().toByteArray()) }
        val text = c.inputStream.use { String(it.readBytes()) }
        return JSONObject(text).get("result").takeIf { it != JSONObject.NULL }
    }

    fun mark() = call("mark") as Int
    fun lines(from: Int): List<String> = (call("lines", "from" to from) as JSONArray).let { a -> List(a.length(), a::getString) }
    fun input(from: Int): List<JSONObject> = lines(from).filter { it.startsWith("INPUT ") }.map { JSONObject(it.removePrefix("INPUT ")) }
    fun eval(page: String, js: String) = call("eval", "page" to page, "js" to js)
    fun stat(path: String) = call("stat", "path" to path) as JSONObject?
    val folder get() = call("folder") as String

    fun line(from: Int, start: String, ms: Long = 8000) = until("a line that starts with $start", ms) { lines(from).firstOrNull { it.startsWith(start) } }

    companion object {
        /** Skips the test when it is not run by live/run.mjs. */
        fun orSkip(): Bridge {
            val url = InstrumentationRegistry.getArguments().getString("bridge")
            Assume.assumeNotNull(url)
            return Bridge(url!!)
        }
    }
}

fun <T : Any> until(what: String, ms: Long = 8000, get: () -> T?): T {
    val end = System.currentTimeMillis() + ms
    while (true) {
        get()?.let { return it }
        if (System.currentTimeMillis() > end) throw AssertionError("no $what within $ms ms")
        Thread.sleep(60)
    }
}

fun untilTrue(what: String, ms: Long = 8000, get: () -> Boolean) {
    until(what, ms) { if (get()) true else null }
}
