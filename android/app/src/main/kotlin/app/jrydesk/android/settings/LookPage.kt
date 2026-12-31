package app.jrydesk.android.settings

import app.jrydesk.android.ui.ringed
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.defaultMinSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.selection.selectable
import androidx.compose.foundation.selection.selectableGroup
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.runtime.Composable
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.LiveRegionMode
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.clearAndSetSemantics
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.liveRegion
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.unit.TextUnit
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import app.jrydesk.android.AppModel
import app.jrydesk.android.ui.Check
import app.jrydesk.android.ui.Icon
import app.jrydesk.android.ui.Icons
import app.jrydesk.android.ui.Labelled
import app.jrydesk.android.ui.LocalDark
import app.jrydesk.android.ui.PaperCard
import app.jrydesk.android.ui.Section
import app.jrydesk.android.ui.Segments
import app.jrydesk.android.ui.Txt
import app.jrydesk.android.ui.paper
import app.jrydesk.core.Language
import app.jrydesk.core.Look
import app.jrydesk.core.LookPalette
import app.jrydesk.core.Theme
import app.jrydesk.core.t

/** Everything here shows at once, on the page itself. */
@Composable
fun LookPage(model: AppModel) {
    val prefs by model.store.prefs.collectAsState()
    val look = prefs.look
    fun set(next: Look) = model.store.setPrefs { copy(look = next) }
    Column(Modifier.testTag("look-page"), Arrangement.spacedBy(22.dp)) {
        Labelled(t("主題")) {
            val themes = listOf(Triple(Theme.SYSTEM, t("系統"), "theme-system"), Triple(Theme.LIGHT, t("淺色"), "theme-light"), Triple(Theme.DARK, t("深色"), "theme-dark"))
            Segments(themes, look.theme, { set(look.copy(theme = it)) }, Modifier.fillMaxWidth())
        }
        Labelled(t("配色")) {
            FlowRow(Modifier.fillMaxWidth().selectableGroup(), Arrangement.SpaceBetween) {
                for (p in LookPalette.entries) Swatch(p, look.copy(palette = p), p == look.palette) { set(look.copy(palette = p)) }
            }
        }
        Labelled(t("字體大小")) {
            val at = Look.SIZES.indexOf(look.size)
            fun step(by: Int) = set(look.copy(size = Look.SIZES[at + by]))
            Row(Modifier.fillMaxWidth(), Arrangement.spacedBy(12.dp), Alignment.CenterVertically) {
                Letter(t("縮小字體"), 14.sp, at > 0, "size-less") { step(-1) }
                Txt("${look.size}%", Modifier.weight(1f).semantics { liveRegion = LiveRegionMode.Polite }.testTag("size"), weight = FontWeight.SemiBold, align = TextAlign.Center, digits = true)
                Letter(t("放大字體"), 22.sp, at < Look.SIZES.lastIndex, "size-more") { step(1) }
            }
        }
        Section {
            Column(Modifier.padding(horizontal = 16.dp)) {
                Check(look.contrast, { set(look.copy(contrast = it)) }, t("高對比"), tag = "contrast")
                Check(look.calm, { set(look.copy(calm = it)) }, t("減少動態效果"), tag = "calm")
            }
        }
        Section(t("語言")) {
            Column(Modifier.selectableGroup()) {
                for ((id, name) in listOf(Look.SYSTEM to t("系統")) + Language.entries.map { it.wire to it.title }) {
                    val on = id == look.language
                    Row(
                        Modifier.fillMaxWidth().ringed(RoundedCornerShape(12.dp)).selectable(on, role = Role.RadioButton) { set(look.copy(language = id)) }.testTag("language-$id")
                            .heightIn(min = 50.dp).padding(horizontal = 16.dp, vertical = 8.dp),
                        verticalAlignment = Alignment.CenterVertically,
                    ) {
                        Txt(name, Modifier.weight(1f), weight = if (on) FontWeight.SemiBold else FontWeight.Normal)
                        if (on) Icon(Icons.CHECK, size = 20.dp, tint = paper.accent)
                    }
                }
            }
        }
    }
}

@Composable
private fun Letter(label: String, size: TextUnit, enabled: Boolean, tag: String, onClick: () -> Unit) =
    PaperCard(onClick, Modifier.testTag(tag).semantics { contentDescription = label }, if (enabled) paper.tonal else paper.raise, 25f, enabled) {
        Box(Modifier.defaultMinSize(64.dp, 50.dp), Alignment.Center) {
            Txt("A", Modifier.clearAndSetSemantics {}, size, FontWeight.SemiBold, if (enabled) paper.ink else paper.muted)
        }
    }

/** Its name is there as well, for who does not tell colours apart. */
@Composable
private fun Swatch(palette: LookPalette, look: Look, on: Boolean, onClick: () -> Unit) {
    val colours = look.colors(LocalDark.current)
    Column(
        Modifier.clip(RoundedCornerShape(14.dp)).ringed(RoundedCornerShape(14.dp)).selectable(on, role = Role.RadioButton, onClick = onClick).testTag("palette-${palette.wire}")
            .widthIn(min = 60.dp).padding(horizontal = 4.dp, vertical = 8.dp),
        Arrangement.spacedBy(6.dp), Alignment.CenterHorizontally,
    ) {
        Box(
            Modifier.size(44.dp).then(if (on) Modifier.border(2.dp, paper.ink, CircleShape) else Modifier).padding(5.dp).clip(CircleShape).background(Color(colours.accent)),
            Alignment.Center,
        ) { if (on) Icon(Icons.CHECK, size = 18.dp, tint = Color(colours.onAccent)) }
        Txt(palette.title, size = 13.sp, weight = if (on) FontWeight.SemiBold else FontWeight.Normal, color = if (on) paper.ink else paper.muted, align = TextAlign.Center)
    }
}
