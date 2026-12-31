package app.jrydesk.core

import java.net.URLDecoder
import java.text.Normalizer

/** From the least to the most. The word for it in the screens is 方案. */
enum class Plan(override val wire: String) : Wire {
    FREE("free"), PAID("paid"), ADMIN("admin");

    val title
        get() = when (this) {
            FREE -> "Free"
            PAID -> "Pro"
            ADMIN -> "Admin"
        }
}

/** What went wrong with the account or a licence code. */
enum class AccountError(internal val wire: String?, private val say: () -> String, number: Int) {
    OFF("off", { t("這個伺服器尚未開放登入") }, 901),
    BAD_REQUEST("bad-request", { t("伺服器無法處理要求") }, 902),
    SIGNED_OUT("signed-out", { t("請重新登入") }, 903),
    EXPIRED("expired", { t("登入逾時，請再試一次") }, 904),
    RATE_LIMITED("rate-limited", { t("嘗試太多次，請稍後再試") }, 905),
    FULL("full", { t("伺服器已滿") }, 906),
    FORBIDDEN("forbidden", { t("沒有權限") }, 907),
    NOT_FOUND("not-found", { t("找不到這個項目") }, 908),
    SUSPENDED("suspended", { t("這個帳號已停用") }, 913),
    OTHER_ACCOUNT("other-account", { t("請選擇這個帳戶的 Google 帳號") }, 912),
    UNREACHABLE(null, { t("連不上伺服器") }, 909),
    CANCELLED(null, { t("登入已取消") }, 910),
    LICENCE_UNKNOWN("licence-unknown", { t("授權碼不正確") }, 921),
    LICENCE_EXPIRED("licence-expired", { t("授權碼已過期") }, 922),
    LICENCE_REVOKED("licence-revoked", { t("授權碼已停用") }, 923),
    LICENCE_DEVICES("licence-devices", { t("授權碼的裝置數已滿") }, 924);

    internal val code = number
    val text get() = FailureText(say(), code)
    /** The pass is of no use any more. */
    internal val gone get() = this == SIGNED_OUT || this == SUSPENDED

    internal companion object {
        fun of(r: HttpAnswer): AccountError {
            val name = (message(String(r.body))?.get("error") as? Json.Str)?.value
            return entries.firstOrNull { it.wire != null && it.wire == name } ?: when (r.status) {
                401 -> SIGNED_OUT
                403 -> FORBIDDEN
                404 -> NOT_FOUND
                429 -> RATE_LIMITED
                in 400..499 -> BAD_REQUEST
                else -> UNREACHABLE
            }
        }
    }
}

data class AccountInfo(
    /** Google is set up on this server. */
    val signIn: Boolean,
    /** Connections of the free plan end after a while. */
    val limits: Boolean,
    /** This app has to be the newest before it goes on. */
    val forced: Boolean = false,
    /** Devices where nobody signed in may use the server, too. */
    val guests: Boolean = true,
) {
    internal val json get() = obj("signIn" to signIn, "limits" to limits, "forced" to if (forced) listOf("android") else emptyList<String>(), "guests" to guests)

    companion object {
        internal fun parse(v: Json?): AccountInfo? {
            val o = v as? Json.Obj ?: return null
            return AccountInfo(o["signIn"].bool() ?: return null, o["limits"].bool() ?: return null, (o["forced"] as? Json.Arr)?.items?.contains(Json.Str("android")) == true, o["guests"].bool() ?: true)
        }
    }
}

/** What the server knows about this device: its account, its licence code, or both. */
data class Me(
    val account: Account?, val licence: Licence?,
    /** The better one of both, now. */
    val plan: Plan, val until: Long?,
    /** May decide who has which plan. */
    val owner: Boolean,
    /** Shows the plan to a computer after the login. */
    val badge: String,
    /** Sync key of the address book of the account. */
    val book: String?,
) {
    /** `picture`: small JPEG, PNG or WebP as data: URL; empty without one. */
    data class Account(val id: String, val name: String, val email: String, val picture: String, val plan: Plan, val until: Long?)
    data class Licence(val hint: String, val plan: Plan, val until: Long?)

    internal val json
        get() = obj(
            "account" to account?.let { obj("id" to it.id, "name" to it.name, "email" to it.email, "picture" to it.picture, "plan" to it.plan, "until" to it.until) },
            "licence" to licence?.let { obj("hint" to it.hint, "plan" to it.plan, "until" to it.until) },
            "plan" to plan, "until" to until, "owner" to owner, "badge" to badge, "book" to book,
        )

    companion object {
        /** Anything else could make an app fetch or run something. */
        private val PICTURE = Regex("data:image/(jpeg|png|webp);base64,[A-Za-z0-9+/]+={0,2}")
        internal val BADGE = Regex("[A-Za-z0-9_-]{20,1000}\\.[A-Za-z0-9_-]{86}")

        internal fun parse(v: Json?): Me? {
            val o = v as? Json.Obj ?: return null
            fun Json.Obj.text(key: String, max: Int) = (this[key] as? Json.Str)?.value?.take(max) ?: ""
            fun Json.Obj.plan() = this["plan"].oneOf<Plan>() ?: Plan.FREE
            fun Json.Obj.until() = this["until"].int(1, MAX_SAFE_INTEGER)
            val account = (o["account"] as? Json.Obj)?.takeIf { it["id"] is Json.Str }?.let { a ->
                val picture = (a["picture"] as? Json.Str)?.value?.takeIf { it.length < 90_000 && PICTURE.matches(it) }
                Account(a.text("id", 64), a.text("name", 100), a.text("email", 254), picture ?: "", a.plan(), a.until())
            }
            val licence = (o["licence"] as? Json.Obj)?.let { Licence(it.text("hint", 8), it.plan(), it.until()) }
            val badge = o["badge"].str(1087)?.takeIf(BADGE::matches) ?: return null
            return Me(account, licence, o.plan(), o.until(), o["owner"].bool() == true, badge, (o["book"] as? Json.Str)?.value?.take(64))
        }
    }
}

enum class DeviceKind(override val wire: String) : Wire { WINDOWS("windows"), WEB("web"), IOS("ios"), ANDROID("android") }

data class AccountDevice(
    val id: String, val name: String, val kind: DeviceKind?,
    /** Of a computer: the id under which it can be reached. */
    val hostId: String?,
    val online: Boolean, val seenAt: Long,
    /** This one here. */
    val current: Boolean,
) {
    companion object {
        internal fun parse(v: Json?): AccountDevice? {
            val o = v as? Json.Obj ?: return null
            return AccountDevice(
                o["id"].str(64, 1) ?: return null, (o["name"] as? Json.Str)?.value?.take(100) ?: "", o["kind"].oneOf(), o["hostId"].hostId(),
                o["online"].bool() == true, o["seenAt"].size() ?: 0, o["current"].bool() == true,
            )
        }
    }
}

object LicenceCode {
    private val CODE = Regex("[A-Z0-9]{8,32}")
    private val FILLER = Regex("[\\s\\u00a0\\u3000\\ufeff\\-\\u2010-\\u2015]")

    /** As people type or paste it. */
    fun normalize(input: String): String? =
        Normalizer.normalize(input, Normalizer.Form.NFKC).replace(FILLER, "").uppercase().takeIf(CODE::matches)

    /** XXXXX-XXXXX-XXXXX-XXXXX; a code that the owner has chosen stays as it is. */
    fun format(code: String): String = if (code.length == 20) code.chunked(5).joinToString("-") else code
}

/**
 * Sign-in in the browser of the system: PKCE, so that a code is worth nothing to another app that catches it, and a state, so that
 * an answer nobody asked for is not taken.
 */
/** `again`: before the account is deleted, the person proves once more who they are. */
internal data class SignIn(val server: String, val verifier: String, val state: String, val at: Long, val again: Boolean = false) {
    val url get() = "$server$ACCOUNT_PATH/start?redirect=app&challenge=${challengeOf(verifier)}&state=$state"

    val json get() = obj("server" to server, "verifier" to verifier, "state" to state, "at" to at, "again" to again)

    companion object {
        fun begin(server: ServerAddress, now: Long, again: Boolean = false) = SignIn(server.origin, DeskCrypto.randomToken(), DeskCrypto.randomToken(16), now, again)

        fun parse(v: Json?): SignIn? {
            val o = v as? Json.Obj ?: return null
            return SignIn(o["server"].str(4096, 1) ?: return null, o["verifier"].b64(43, 43) ?: return null, o["state"].b64(22, 22) ?: return null, o["at"].size() ?: return null, o["again"].bool() ?: false)
        }

        fun challengeOf(verifier: String): String = DeskCrypto.toBase64Url(DeskCrypto.sha256(verifier.toByteArray()))
    }
}

/** The app comes back with jrydesk://signin?code=…&state=… */
object SignInAnswer {
    const val SCHEME = "jrydesk"
    const val HOST = "signin"
    private val LINK = Regex("jrydesk://signin/?\\?([A-Za-z0-9_\\-.~%&=+]{1,1024})")

    /** Null unless it is the answer to the sign-in with this state. */
    internal fun code(url: String, state: String): String? {
        val query = query(url) ?: return null
        return query["code"]?.takeIf { it.length == 43 && it.all(::isBase64Url) && DeskCrypto.safeEqual(query["state"] ?: "", state) }
    }

    /** The server says why there is no code. */
    internal fun problem(url: String, state: String): String? = query(url)?.takeIf { DeskCrypto.safeEqual(it["state"] ?: "", state) }?.get("error")

    /** Each name may be there once. */
    private fun query(url: String): Map<String, String>? {
        // The browser may leave the fragment of the page before.
        val fields = LINK.matchEntire(url.substringBefore('#'))?.groupValues?.get(1)?.split('&') ?: return null
        val out = HashMap<String, String>()
        for (field in fields) {
            val name = field.substringBefore('=')
            val value = try {
                URLDecoder.decode(field.substringAfter('=', ""), "UTF-8")
            } catch (_: IllegalArgumentException) {
                return null
            }
            if (out.put(name, value) != null) return null
        }
        return out
    }
}

internal const val ACCOUNT_PATH = "/api/account"
internal const val STATUS_PATH = "/api/status"
