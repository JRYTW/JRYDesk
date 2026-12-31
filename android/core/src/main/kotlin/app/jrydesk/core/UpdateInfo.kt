package app.jrydesk.core

data class UpdateFile(
    /** Plain file name next to latest.json. */
    val file: String,
    val size: Long,
    /** Lower-case hex. */
    val sha256: String,
)

/** The part of `latest.json` that concerns this app. Port of packages/protocol/src/update.ts, limits included. */
/** `tv`: the APK for televisions and projectors, which runs on their 32-bit chips. */
data class UpdateInfo(val publishedAt: Double, val android: Release?, val tv: Release? = null) {
    data class Release(
        /** What people see. Whether it is newer is up to the build. */
        val version: String,
        /** The versionCode of the APK. */
        val build: Long,
        val notes: List<String>,
        /** Lowest API level that the APK runs on. */
        val minSdk: Int,
        val apk: UpdateFile,
    ) {
        val label get() = "$version ($build)"
    }

    enum class Problem { MALFORMED, BAD_SIGNATURE }
    class Failure(val problem: Problem) : Exception(problem.name)

    companion object {
        const val FILE_NAME = "latest.json"
        const val MAX_ENVELOPE_BYTES = 64 * 1024
        private const val MAX_UPDATE_BYTES = 600L * 1024 * 1024
        private val VERSION = Regex("(0|[1-9][0-9]{0,4})\\.(0|[1-9][0-9]{0,4})\\.(0|[1-9][0-9]{0,4})")
        private val FILE = Regex("[A-Za-z0-9][A-Za-z0-9._-]{0,99}")
        private val BASE64 = Regex("[A-Za-z0-9+/]+={0,2}")
        private val HASH = Regex("[0-9a-f]{64}")
        private val BUILD = Regex("[0-9]{1,10}")

        /** Where a file of an update is on the server; `folder` is only known to the apps. */
        fun path(folder: String, file: String) = if (folder.isEmpty()) "/updates/$file" else "/updates/$folder/$file"

        /** Whoever takes over the server still cannot make this app install something: the signature is checked first. */
        fun open(text: String, key: UpdateKey): UpdateInfo {
            val (payload, signature) = envelope(text) ?: throw Failure(Problem.MALFORMED)
            val bytes = fromBase64(payload) ?: throw Failure(Problem.MALFORMED)
            if (!key.verifies(bytes, fromBase64(signature) ?: throw Failure(Problem.MALFORMED))) throw Failure(Problem.BAD_SIGNATURE)
            return parse(String(bytes)) ?: throw Failure(Problem.MALFORMED)
        }

        internal fun envelope(text: String): Pair<String, String>? {
            if (text.length > MAX_ENVELOPE_BYTES) return null
            val o = message(text) ?: return null
            val payload = o["payload"].str(MAX_ENVELOPE_BYTES)?.takeIf(BASE64::matches) ?: return null
            return payload to (o["signature"].str(MAX_ENVELOPE_BYTES)?.takeIf(BASE64::matches) ?: return null)
        }

        /** Call only with a payload whose signature has been checked. */
        internal fun parse(text: String): UpdateInfo? {
            if (text.length > MAX_ENVELOPE_BYTES) return null
            val o = message(text) ?: return null
            if (o["schema"] != Json.Num(1.0)) return null
            val at = (o["publishedAt"] as? Json.Num)?.value ?: return null
            fun has(name: String) = o[name] is Json.Obj
            return UpdateInfo(
                at,
                if (has("android")) release(o["android"]) ?: return null else null,
                if (has("tv")) release(o["tv"]) ?: return null else null,
            )
        }

        private fun release(v: Json?): Release? {
            val a = v as? Json.Obj ?: return null
            return Release(
                a["version"].str(20)?.takeIf(VERSION::matches)?.let { a["shown"].str(20)?.takeIf(VERSION::matches) ?: it } ?: return null,
                a["build"].str(10)?.takeIf(BUILD::matches)?.toLong() ?: return null,
                (a["notes"] as? Json.Arr)?.items.orEmpty().filterIsInstance<Json.Str>().take(20).map { it.value.cut(200) },
                a["minSdk"].int(1, 1000)?.toInt() ?: return null,
                file(a["apk"]) ?: return null,
            )
        }

        private fun file(v: Json?): UpdateFile? {
            val o = v as? Json.Obj ?: return null
            return UpdateFile(
                o["file"].str(100)?.takeIf { FILE.matches(it) && ".." !in it } ?: return null,
                o["size"].int(1, MAX_UPDATE_BYTES) ?: return null,
                o["sha256"].str(64)?.takeIf(HASH::matches) ?: return null,
            )
        }

        /** Positive when a is newer. Versions are x.y.z; anything else counts as oldest. */
        fun compare(a: String, b: String): Int {
            val x = numbers(a)
            val y = numbers(b)
            return (0..2).map { x[it] - y[it] }.firstOrNull { it != 0 } ?: 0
        }

        private fun numbers(s: String) = if (VERSION.matches(s)) s.split('.').map(String::toInt) else listOf(-1, -1, -1)

        internal fun fromBase64(text: String): ByteArray? {
            val body = text.trimEnd('=')
            if (text.length % 4 != 0 || text.length - body.length > 2 || '-' in body || '_' in body) return null
            return DeskCrypto.fromBase64Url(body.replace('+', '-').replace('/', '_'))
        }
    }
}

/** The public half of the key that signs updates: 32 bytes. */
class UpdateKey private constructor(private val raw: ByteArray) {
    internal fun verifies(payload: ByteArray, signature: ByteArray) = Ed25519.verify(raw, payload, signature)

    companion object {
        /** From base64. Null when it is missing or malformed. */
        fun parse(base64: String): UpdateKey? = UpdateInfo.fromBase64(base64.trim())?.takeIf { it.size == 32 }?.let(::UpdateKey)
    }
}
