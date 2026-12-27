package app.jrydesk.core

import kotlin.math.pow
import kotlin.math.roundToLong

enum class Theme(override val wire: String) : Wire { SYSTEM("system"), LIGHT("light"), DARK("dark") }

enum class LookPalette(override val wire: String) : Wire {
    EMBER("ember"), OCEAN("ocean"), GRAPHITE("graphite"), TERRACOTTA("terracotta"), PLUM("plum");

    val title
        get() = when (this) {
            EMBER -> t("亮橘")
            OCEAN -> t("海洋")
            GRAPHITE -> t("石墨")
            TERRACOTTA -> t("陶土")
            PLUM -> t("梅紫")
        }
}

/** How the user wants the program to look: packages/paper/src/look.ts. */
data class Look(
    val theme: Theme = Theme.DARK, val palette: LookPalette = LookPalette.EMBER,
    /** Percent, on top of the text size of the system. */
    val size: Int = 100,
    /** Stronger edges and text, nothing half transparent. */
    val contrast: Boolean = false,
    /** No movement, even when the system allows it. */
    val calm: Boolean = false,
    /** 'system', or a Language. */
    val language: String = SYSTEM,
) {
    internal val json get() = obj("theme" to theme, "palette" to palette, "size" to size, "contrast" to contrast, "calm" to calm, "language" to language)

    fun colors(dark: Boolean): LookColors = LookColors.of(palette, dark, contrast)

    companion object {
        const val SYSTEM = "system"
        val SIZES = listOf(90, 100, 115, 130, 150)

        /** Anything unknown becomes the default, so a look of a newer version still works. */
        internal fun parse(v: Json?): Look {
            val o = v as? Json.Obj ?: return Look()
            val d = Look()
            return Look(
                o["theme"].oneOf<Theme>() ?: d.theme, o["palette"].oneOf<LookPalette>() ?: d.palette,
                o["size"].int(1, 1000)?.toInt()?.takeIf { it in SIZES } ?: d.size, o["contrast"].bool() == true, o["calm"].bool() == true,
                o["language"].str(12)?.takeIf { l -> l == SYSTEM || Language.entries.any { it.wire == l } } ?: d.language,
            )
        }
    }
}

/** The colours of packages/paper/paper.css, 0xAARRGGBB. */
data class LookColors(
    val background: Long, val surface: Long,
    /** Wells, fields and plain buttons. */
    val raise: Long,
    val ink: Long, val muted: Long, val edge: Long, val accent: Long, val onAccent: Long,
    /** What is chosen: a breath of the accent, under text in ink or accent. */
    val tonal: Long,
    /** Something is live: a connection, a recording. */
    val live: Long, val onLive: Long, val sun: Long, val danger: Long, val dangerBackground: Long, val warnBackground: Long,
) {
    companion object {
        private class Base(val table: Long, val sheet: Long, val sheet2: Long, val ink: Long, val ink2: Long, val accent: Long, val onAccent: Long, val deep: Long)

        private fun base(p: LookPalette, dark: Boolean) = when (p) {
            LookPalette.EMBER ->
                if (dark) Base(0x111111, 0x1A1A1A, 0x282828, 0xFAFAFA, 0xA6A6A6, 0xFF6B3D, 0x240A02, 0xFFA384)
                else Base(0xF5F5F5, 0xFFFFFF, 0xEBEBEB, 0x111111, 0x5B5B5B, 0xBB380C, 0xFFFFFF, 0x7F2405)
            LookPalette.OCEAN ->
                if (dark) Base(0x10161F, 0x18212E, 0x222E3E, 0xEAF0F8, 0x9FB1C8, 0x82B6F7, 0x061C38, 0xB3D4FF)
                else Base(0xF0F4F9, 0xFFFFFF, 0xE6EDF6, 0x12202F, 0x51627A, 0x1759A8, 0xFFFFFF, 0x0D3F80)
            LookPalette.GRAPHITE ->
                if (dark) Base(0x131416, 0x1D1F22, 0x292C30, 0xEFF0F2, 0xA7ADB5, 0xC6CED8, 0x171B20, 0xE3E8EE)
                else Base(0xF3F4F5, 0xFFFFFF, 0xE9EBED, 0x1A1D21, 0x5A6068, 0x38414D, 0xFFFFFF, 0x252C35)
            LookPalette.TERRACOTTA ->
                if (dark) Base(0x1B1411, 0x271D19, 0x362923, 0xF6EEEA, 0xC0A89C, 0xEFA27F, 0x35140A, 0xFFC9B0)
                else Base(0xF8F2EC, 0xFFFDFA, 0xF2E7DE, 0x2B1B14, 0x705A4D, 0x9B4722, 0xFFFFFF, 0x6F2E12)
            LookPalette.PLUM ->
                if (dark) Base(0x181319, 0x231B25, 0x312634, 0xF4EEF5, 0xB8A7BD, 0xD9A6E4, 0x2C0F34, 0xEFCDF6)
                else Base(0xF6F2F7, 0xFFFFFF, 0xEFE7F1, 0x251A29, 0x685A6E, 0x7A3B87, 0xFFFFFF, 0x572463)
        }

        internal fun of(p: LookPalette, dark: Boolean, contrast: Boolean): LookColors {
            fun pick(light: Long, night: Long) = opaque(if (dark) night else light)
            val b = base(p, dark)
            // The accent is warm itself: what is live turns to sea green, and danger towards crimson.
            val warm = p == LookPalette.EMBER || p == LookPalette.TERRACOTTA
            val live = if (warm) pick(0x2FA598, 0x5CC6B9) else pick(0xFF6B3D, 0xFF7A50)
            val sun = pick(0xFFC24D, 0xFFCB66)
            val (danger, dangerSheet) = when (p) {
                LookPalette.EMBER -> pick(0xB3201C, 0xFF9C90) to pick(0xFDE5E2, 0x3F1C19)
                LookPalette.TERRACOTTA -> pick(0xA81B3F, 0xFFA5B1) to pick(0xFCE4E8, 0x4A1F2A)
                else -> pick(0xB3301F, 0xFFAB98) to pick(0xFDE7E1, 0x45251F)
            }
            if (contrast) return LookColors(
                pick(0xFFFFFF, 0x000000), pick(0xFFFFFF, 0x0B0B0B), pick(0xF0F0F0, 0x1D1D1D), pick(0x000000, 0xFFFFFF), pick(0x303030, 0xDEDEDE),
                pick(0x4D4D4D, 0xB3B3B3), opaque(b.deep), pick(0xFFFFFF, 0x000000), mix(opaque(b.deep), pick(0xFFFFFF, 0x0B0B0B), if (dark) 0.16 else 0.08),
                if (warm) pick(0x31A99C, 0x5CC6B9) else live, 0xFF000000, sun, pick(0x7D0F14, 0xFFC2B8), pick(0xFFEEEA, 0x35120E), pick(0xFFF4D6, 0x2E2408),
            )
            return LookColors(
                opaque(b.table), opaque(b.sheet), opaque(b.sheet2), opaque(b.ink), opaque(b.ink2), b.ink or 0x1F000000, opaque(b.accent), opaque(b.onAccent),
                mix(opaque(b.accent), opaque(b.sheet), if (dark) 0.18 else 0.12), live, if (warm) 0xFF03231F else 0xFF2B0C02, sun,
                danger, dangerSheet,
                pick(0xFFF1CF, 0x443616),
            )
        }

        private fun opaque(rgb: Long) = rgb or 0xFF000000
        private fun parts(c: Long) = listOf(16, 8, 0).map { (c shr it and 0xFF).toDouble() }
        private fun mix(a: Long, b: Long, share: Double): Long =
            parts(a).zip(parts(b)).fold(0xFFL) { out, (x, y) -> out shl 8 or (x * share + y * (1 - share)).roundToLong() }

        /** Of two opaque colours, 1 to 21, as WCAG counts. */
        fun contrast(a: Long, b: Long): Double {
            fun light(c: Long) = parts(c).map { it / 255 }.map { if (it <= 0.04045) it / 12.92 else ((it + 0.055) / 1.055).pow(2.4) }
                .let { (r, g, b) -> 0.2126 * r + 0.7152 * g + 0.0722 * b }
            val (low, high) = listOf(light(a), light(b)).sorted()
            return (high + 0.05) / (low + 0.05)
        }
    }
}
