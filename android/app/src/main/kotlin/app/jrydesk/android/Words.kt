package app.jrydesk.android

import android.content.Context
import android.content.res.Configuration
import android.content.res.Resources
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import app.jrydesk.core.Language
import app.jrydesk.core.Texts
import java.io.IOException
import java.util.Locale

/** The dictionaries, which the build copies from packages/i18n. Every screen that shows a text follows when the language changes. */
class Words(private val app: Context) {
    private var known by mutableStateOf(emptyMap<String, String>())

    init {
        Texts.words = { known }
    }

    fun use(wish: String) {
        val next = Language.pick(wish, tags())
        if (next == language) return
        language = next
        known = if (next == Language.HANT) emptyMap() else try {
            app.assets.open("i18n/${next.wire}.json").use { Language.words(String(it.readBytes())) }
        } catch (_: IOException) {
            emptyMap()
        }
    }

    /** Those of the app, when the system has a choice for it alone, and then those of the phone. */
    private fun tags(): List<String> = listOf(app.resources, Resources.getSystem()).flatMap { r -> r.configuration.tags() }
    private fun Configuration.tags() = List(locales.size()) { locales[it].toLanguageTag() }

    companion object {
        /** Also for the shapes of the letters: Chinese and Japanese share many that are drawn differently. */
        var language by mutableStateOf(Language.HANT)
            private set

        /** For dates. The country stays that of the phone where the language is the same. */
        val locale: Locale get() = Locale.getDefault().takeIf { it.language == language.wire.substringBefore('-') } ?: Locale.forLanguageTag(language.wire)
    }
}
