package app.jrydesk.android.ui

import android.animation.ValueAnimator
import android.app.UiModeManager
import android.content.Context
import android.os.Build
import android.provider.Settings
import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.LocalIndication
import androidx.compose.foundation.isSystemInDarkTheme
import androidx.compose.foundation.text.selection.LocalTextSelectionColors
import androidx.compose.foundation.text.selection.TextSelectionColors
import androidx.compose.material3.ripple
import androidx.compose.runtime.Composable
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.Immutable
import androidx.compose.runtime.ReadOnlyComposable
import androidx.compose.runtime.compositionLocalOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.staticCompositionLocalOf
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.unit.Density
import androidx.compose.ui.unit.dp
import app.jrydesk.core.Look
import app.jrydesk.core.LookColors
import app.jrydesk.core.Theme

/** The colours of the chosen look. */
@Immutable
class Papers(c: LookColors, contrast: Boolean, night: LookColors) {
    val background = Color(c.background)
    val surface = Color(c.surface)
    /** Wells, and what is out of reach. */
    val raise = Color(c.raise)
    val ink = Color(c.ink)
    val muted = Color(c.muted)
    val line = Color(c.edge)
    val accent = Color(c.accent)
    val onAccent = Color(c.onAccent)
    /** Behind a button that is not the main one. */
    val tonal = Color(c.tonal)
    /** Somebody is connected, something is recorded. */
    val live = Color(c.live)
    val onLive = Color(c.onLive)
    val sun = Color(c.sun)
    val onSun = Color(0xFF3B2600)
    val danger = Color(c.danger)
    val dangerBackground = Color(c.dangerBackground)
    val warnBackground = Color(c.warnBackground)
    /** Around the remote screen it is dark in both appearances. */
    val stage = Color(night.background)
    val stageKey = Color(night.raise)
    /** Around everything that lies on something else, for eyes that need it. */
    val edge: BorderStroke? = if (contrast) BorderStroke(1.dp, line) else null

    companion object {
        val Shade = Color(0xFF111111)
        /** A dot next to the word. Both can be seen on light and on dark cards. */
        val Online = Color(0xFF22A05A)
        val Offline = Color(0xFFE5484D)
    }
}

private val Plain = Papers(Look().colors(dark = false), contrast = false, Look().colors(dark = true))
private val LocalPapers = staticCompositionLocalOf { Plain }
private val LocalLook = staticCompositionLocalOf { Look() }
val LocalDark = staticCompositionLocalOf { false }
val LocalInk = compositionLocalOf { Color.Unspecified }
/** The user asked for less movement, here or in the system. */
val LocalStill = staticCompositionLocalOf { false }

val paper: Papers
    @Composable @ReadOnlyComposable get() = LocalPapers.current

private fun moves(context: Context) = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) ValueAnimator.areAnimatorsEnabled()
else Settings.Global.getFloat(context.contentResolver, Settings.Global.ANIMATOR_DURATION_SCALE, 1f) != 0f

/** Everything below looks as the user wants it. */
@Composable
fun DeskTheme(look: Look, tv: Boolean = false, content: @Composable () -> Unit) {
    val context = LocalContext.current
    val density = LocalDensity.current
    val still = remember(look.calm) { look.calm || !moves(context) }
    val contrast = look.contrast || Build.VERSION.SDK_INT >= Build.VERSION_CODES.UPSIDE_DOWN_CAKE &&
        (context.getSystemService(Context.UI_MODE_SERVICE) as UiModeManager).contrast >= 0.5f
    val dark = when (look.theme) {
        Theme.SYSTEM -> isSystemInDarkTheme()
        Theme.LIGHT -> false
        Theme.DARK -> true
    }
    CompositionLocalProvider(
        LocalLook provides look.copy(contrast = contrast),
        LocalStill provides still,
        LocalTv provides tv,
        // On top of what the system says about the size of letters.
        LocalDensity provides Density(density.density, density.fontScale * look.size / 100),
    ) { Colours(dark, content) }
}

/** The same look, but dark: for what lies on the picture of a computer. */
@Composable
fun NightTheme(content: @Composable () -> Unit) = Colours(true, content)

@Composable
private fun Colours(dark: Boolean, content: @Composable () -> Unit) {
    val look = LocalLook.current
    val papers = remember(look.palette, look.contrast, dark) { Papers(look.colors(dark), look.contrast, look.colors(true)) }
    CompositionLocalProvider(
        LocalPapers provides papers,
        LocalDark provides dark,
        LocalInk provides papers.ink,
        LocalIndication provides remember(papers) { ripple(color = papers.ink) },
        LocalTextSelectionColors provides TextSelectionColors(papers.accent, papers.accent.copy(alpha = 0.3f)),
        content = content,
    )
}
