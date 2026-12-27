package app.jrydesk.core

/** The languages of packages/i18n. `title`: in the language itself. */
enum class Language(override val wire: String, val title: String) : Wire {
    HANT("zh-Hant", "繁體中文"), HANS("zh-Hans", "简体中文"), EN("en", "English"), JA("ja", "日本語");

    companion object {
        /** `wish`: what the user chose, or "system". `system`: BCP 47 tags, the preferred one first. */
        fun pick(wish: String, system: List<String>): Language {
            entries.firstOrNull { it.wire == wish }?.let { return it }
            for (tag in system) {
                val parts = tag.lowercase().split('-', '_')
                when (parts[0]) {
                    "zh" -> return if ("hans" in parts || "hant" !in parts && ("cn" in parts || "sg" in parts)) HANS else HANT
                    "en" -> return EN
                    "ja" -> return JA
                }
            }
            return HANT
        }

        /** The dictionary of one language: Chinese text to translated text. */
        fun words(json: String): Map<String, String> =
            (Json.parse(json) as? Json.Obj)?.fields.orEmpty().mapNotNull { (k, v) -> (v as? Json.Str)?.let { k to it.value } }.toMap()
    }
}

object Texts {
    /** Asked anew for every text, so that the screens notice when the language changes. */
    @Volatile var words: () -> Map<String, String> = { emptyMap() }
    internal val VARIABLE = Regex("\\{(\\w+)\\}")
}

/** The text in the source is Traditional Chinese and the key of the dictionaries: t("還有 {n} 個", "n" to n). */
fun t(text: String, vararg vars: Pair<String, Any>): String {
    val found = Texts.words()[text] ?: text
    if (vars.isEmpty()) return found
    return Texts.VARIABLE.replace(found) { m -> vars.firstOrNull { it.first == m.groupValues[1] }?.second?.toString() ?: m.value }
}
