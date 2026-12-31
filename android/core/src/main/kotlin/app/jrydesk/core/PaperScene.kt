package app.jrydesk.core

import kotlin.math.PI
import kotlin.math.cos
import kotlin.math.min

/** In the order in which a palette lists its colours. */
enum class PaperInk(override val wire: String) : Wire {
    SKY("sky"), HALO("halo"), SUN("sun"), FAR("far"), MID("mid"), NEAR("near"), FRAME3("frame3"), FRAME2("frame2"), FRAME1("frame1"),
    LAND("land"), TRUNK("trunk"), LEAF("leaf"), LEAF2("leaf2"), LIGHT("light"), POP("pop"),
}

/** Colours as 0xRRGGBB. */
class PaperPalette private constructor(private vararg val colors: Int) {
    operator fun get(ink: PaperInk): Int = colors[ink.ordinal]

    companion object {
        /** lagoon (the colours of the app itself), plum, harbour, orchard, brick, dusk */
        val DAY = listOf(
            PaperPalette(0xFFE6B8, 0xFFD089, 0xFF8552, 0x8FD0BD, 0x4BAB94, 0x23806D, 0xBFE5D6, 0x5CB7A0, 0x0F5E4E, 0xFFD48A, 0x8A4B32, 0x0F6A55, 0x1F8A6D, 0xFFF8E9, 0xFF8552),
            PaperPalette(0xFFDCCB, 0xFFBFA8, 0xF25F5C, 0xD9A5C7, 0xA86AA4, 0x734580, 0xF0C9D8, 0xA9689F, 0x4C2A5E, 0xFFC9A0, 0x5D2C3F, 0x4C2A5E, 0x734580, 0xFFF3EC, 0xFFB84C),
            PaperPalette(0xFDF0CF, 0xFFE09A, 0xFFB238, 0xA3CFE6, 0x5A9ECB, 0x2F6FA3, 0xC9E4F0, 0x6AAED3, 0x1C4A75, 0xF7D9A0, 0x70452F, 0x1D6B63, 0x2F8D7D, 0xFFFAF0, 0xFF7657),
            PaperPalette(0xFFF0C9, 0xFFDC8F, 0xFF9D3C, 0xCFD88A, 0x94B04E, 0x5E8234, 0xE6E7AB, 0xA5BB57, 0x3F5C26, 0xFFD99A, 0x7A4A2A, 0x3F6D2B, 0x5E8E38, 0xFFFBEA, 0xE85D4A),
            PaperPalette(0xFFE9D1, 0xFFD0A3, 0xFFF6DF, 0xF3B48B, 0xDE7F5B, 0xB4523D, 0xFFD3B5, 0xE28A63, 0x7D2F2A, 0xFFDFAE, 0x5B2620, 0x2F6B5C, 0x44897A, 0xFFF7EC, 0x2F8D7D),
            PaperPalette(0xD8DCF8, 0xC0C6F3, 0xFFD166, 0x9AA4DE, 0x6673C0, 0x434C93, 0xC5CBF0, 0x7F8AD0, 0x282F66, 0xF3CFA4, 0x4A2F45, 0x28506B, 0x3A6F87, 0xF7F7FF, 0xFF8A5C),
        )
        /** The lamp behind the box is off: not connected. */
        val NIGHT = PaperPalette(0x2C4A63, 0x3A5D78, 0xF3E3B2, 0x2A6470, 0x1F4F5B, 0x173E49, 0x23505A, 0x173D46, 0x0C252C, 0x5D6B62, 0x241C22, 0x0F3533, 0x17483F, 0xE9F1EA, 0xFFB35C)
    }
}

/** One sheet of paper. Sheets are listed from the back to the front. */
data class PaperSheet(
    val path: PaperPath,
    val ink: PaperInk,
    /** 0 is glued to the back, 1 is nearest to the viewer: how far it moves and how long its shadow is. */
    val depth: Double,
    /** The opening of a frame. It runs against `path`, so both rules of filling leave it open. */
    val opening: PaperPath? = null,
    /** Moves with the state of the connection. */
    val isSun: Boolean = false,
)

data class PaperScene(val width: Double, val height: Double, val sheets: List<PaperSheet>, val palette: PaperPalette) {
    enum class Motif(override val wire: String) : Wire {
        PALM("palm"), BOAT("boat"), PEAKS("peaks"), HOUSE("house"), BALLOON("balloon"), CACTUS("cactus")
    }

    private class Frame(val ink: PaperInk, val size: Double, val wobble: Double, val points: Int, val depth: Double)

    companion object {
        /** Every computer gets a picture of its own that never changes, the same on the phone, on Windows and on the web. */
        fun of(hostId: String, width: Double, height: Double): PaperScene {
            val seed = PaperSeed.of(hostId)
            return make(width, height, seed, palette = PaperPalette.DAY[((seed shr 8) % PaperPalette.DAY.size.toUInt()).toInt()])
        }

        private val FRAMES = listOf(
            Frame(PaperInk.FRAME3, 0.475, 0.055, 13, 0.68), Frame(PaperInk.FRAME2, 0.52, 0.06, 12, 0.82), Frame(PaperInk.FRAME1, 0.57, 0.065, 11, 1.0),
        )

        /** A light box: frames with hand-cut openings, and behind them a small landscape. */
        fun make(
            w: Double,
            h: Double,
            seed: UInt,
            motif: Motif = Motif.entries[(seed % Motif.entries.size.toUInt()).toInt()],
            open: Double = 1.0,
            palette: PaperPalette = PaperPalette.DAY[0],
        ): PaperScene {
            val rnd = PaperRandom(seed)
            val u = min(w, h)
            val sunX = w / 2 + (rnd.next() - 0.5) * w * 0.24
            val sunY = h * 0.4
            val sheets = buildList {
                add(PaperSheet(PaperPath.rect(-60.0, -60.0, w + 120, h + 120), PaperInk.SKY, 0.0))
                add(PaperSheet(PaperPath.blob(sunX, sunY, u * 0.42, u * 0.42, 0.05, 11, rnd), PaperInk.HALO, 0.06, isSun = true))
                add(PaperSheet(PaperPath.ellipse(sunX, sunY, u * 0.23), PaperInk.SUN, 0.12, isSun = true))
                add(PaperSheet(PaperPath.ridge(w, h, h * 0.6, u * 0.055, 5, rnd), PaperInk.FAR, 0.2))
                addAll(draw(motif, w, h, u, rnd))
                add(PaperSheet(PaperPath.ridge(w, h, h * 0.82, u * 0.04, 6, rnd), PaperInk.NEAR, 0.55))
                for (f in FRAMES) {
                    val hole = PaperPath.blob(w / 2, h / 2, w * f.size * open, h * f.size * open, f.wobble, f.points, rnd)
                    add(PaperSheet(PaperPath.rect(-80.0, -80.0, w + 160, h + 160), f.ink, f.depth, opening = hole.reversed))
                }
            }
            return PaperScene(w, h, sheets, palette)
        }

        private fun pt(x: Double, y: Double) = PaperPoint(x, y)
        private fun shape(ink: PaperInk, depth: Double, vararg points: PaperPoint) = PaperSheet(PaperPath.polygon(points.asList()), ink, depth)

        private fun draw(motif: Motif, w: Double, h: Double, u: Double, rnd: PaperRandom): List<PaperSheet> {
            val mid = PaperPath.ridge(w, h, h * 0.71, u * 0.045, 5, rnd)
            fun ground(depth: Double) = PaperSheet(mid, PaperInk.MID, depth)
            fun box(x: Double, y: Double, bw: Double, bh: Double, ink: PaperInk, depth: Double) = PaperSheet(PaperPath.rect(x, y, bw, bh), ink, depth)
            val x = w * (0.42 + rnd.next() * 0.16)
            val base = h * 0.75
            return when (motif) {
                Motif.PALM -> listOf(ground(0.32)) + palm(x - u * 0.12, base, u * 0.5, 0.45)
                Motif.BOAT -> {
                    val s = u * 0.2
                    listOf(
                        shape(PaperInk.LIGHT, 0.38, pt(x, base - s * 1.75), pt(x, base - s * 0.28), pt(x - s * 0.85, base - s * 0.28)),
                        shape(PaperInk.POP, 0.42, pt(x + s * 0.1, base - s * 1.5), pt(x + s * 0.1, base - s * 0.28), pt(x + s * 0.8, base - s * 0.28)),
                        shape(
                            PaperInk.TRUNK, 0.44,
                            pt(x - s, base - s * 0.16), pt(x + s, base - s * 0.16), pt(x + s * 0.62, base + s * 0.34), pt(x - s * 0.66, base + s * 0.34),
                        ),
                        ground(0.48),
                    )
                }
                Motif.PEAKS -> {
                    fun peak(px: Double, top: Double, half: Double, ink: PaperInk, depth: Double) =
                        shape(ink, depth, pt(px - half, base + u * 0.1), pt(px, top), pt(px + half, base + u * 0.1))
                    fun cap(px: Double, top: Double, s: Double, depth: Double): PaperSheet {
                        val low = top + s * 0.72
                        val high = top + s * 0.55
                        return shape(
                            PaperInk.LIGHT, depth,
                            pt(px, top), pt(px + s * 0.5, low), pt(px + s * 0.18, high), pt(px - s * 0.06, top + s * 0.8), pt(px - s * 0.24, high), pt(px - s * 0.5, low),
                        )
                    }
                    listOf(
                        peak(x + u * 0.2, h * 0.42, u * 0.3, PaperInk.MID, 0.28), cap(x + u * 0.2, h * 0.42, u * 0.16, 0.3),
                        peak(x - u * 0.1, h * 0.3, u * 0.38, PaperInk.NEAR, 0.36), cap(x - u * 0.1, h * 0.3, u * 0.22, 0.38),
                        ground(0.46),
                    )
                }
                Motif.HOUSE -> {
                    val s = u * 0.17
                    listOf(
                        ground(0.32),
                        box(x + s * 0.42, base - s * 1.9, s * 0.3, s * 0.7, PaperInk.TRUNK, 0.38),
                        box(x - s, base - s * 1.05, s * 2, s * 1.4, PaperInk.LIGHT, 0.4),
                        box(x - s * 0.2, base - s * 0.55, s * 0.45, s * 0.9, PaperInk.NEAR, 0.42),
                        box(x - s * 0.75, base - s * 0.65, s * 0.36, s * 0.36, PaperInk.SUN, 0.42),
                        shape(PaperInk.POP, 0.46, pt(x - s * 1.35, base - s * 0.98), pt(x, base - s * 2.05), pt(x + s * 1.35, base - s * 0.98)),
                    ) + palm(x + s * 2.1, base + s * 0.3, u * 0.32, 0.5)
                }
                Motif.BALLOON -> {
                    val r = u * 0.17
                    val y = h * 0.36
                    listOf(
                        ground(0.32),
                        shape(
                            PaperInk.TRUNK, 0.4,
                            pt(x - r * 0.55, y + r * 0.8), pt(x + r * 0.55, y + r * 0.8), pt(x + r * 0.22, y + r * 1.55), pt(x - r * 0.22, y + r * 1.55),
                        ),
                        box(x - r * 0.26, y + r * 1.5, r * 0.52, r * 0.42, PaperInk.LAND, 0.42),
                        PaperSheet(PaperPath.ellipse(x, y, r, r * 1.08), PaperInk.POP, 0.46),
                        PaperSheet(PaperPath.ellipse(x, y, r * 0.62, r * 1.08), PaperInk.LIGHT, 0.48),
                        PaperSheet(PaperPath.ellipse(x, y, r * 0.26, r * 1.08), PaperInk.POP, 0.5),
                    )
                }
                Motif.CACTUS -> {
                    val s = u * 0.2
                    fun arm(x1: Double, y1: Double, x2: Double, y2: Double, r: Double, ink: PaperInk = PaperInk.LEAF2, depth: Double = 0.4) =
                        PaperSheet(PaperPath.capsule(x1, y1, x2, y2, r), ink, depth)
                    listOf(
                        ground(0.32),
                        arm(x - s * 0.62, base - s * 0.55, x - s * 0.62, base - s * 1.1, s * 0.17),
                        arm(x - s * 0.62, base - s * 0.55, x, base - s * 0.45, s * 0.17),
                        arm(x + s * 0.62, base - s * 0.85, x + s * 0.62, base - s * 1.45, s * 0.16),
                        arm(x + s * 0.62, base - s * 0.85, x, base - s * 0.75, s * 0.16),
                        arm(x, base + s * 0.4, x, base - s * 1.75, s * 0.27, PaperInk.LEAF, 0.45),
                        PaperSheet(PaperPath.ellipse(x + s * 0.05, base - s * 2.02, s * 0.17, s * 0.13), PaperInk.POP, 0.5),
                    )
                }
            }
        }

        /** The palm of the logo: a leaning trunk and seven fronds. */
        fun palm(x: Double, base: Double, size: Double, depth: Double): List<PaperSheet> {
            val top = pt(x + size * 0.17, base - size * 0.72)
            fun frond(deg: Int, len: Double, ink: PaperInk, dz: Double): PaperSheet {
                val a = deg * PI / 180
                return PaperSheet(PaperPath.frond(top.x, top.y, size * len, size * 0.105, a, if (cos(a) >= 0) 0.5 else -0.5, 7), ink, depth + dz)
            }
            return listOf(
                frond(-118, 0.44, PaperInk.LEAF2, 0.0), frond(-62, 0.44, PaperInk.LEAF2, 0.0),
                shape(
                    PaperInk.TRUNK, depth + 0.02,
                    pt(x - size * 0.055, base + size * 0.12), pt(x - size * 0.02, base - size * 0.3), pt(top.x - size * 0.028, top.y),
                    pt(top.x + size * 0.028, top.y), pt(x + size * 0.05, base - size * 0.28), pt(x + size * 0.06, base + size * 0.12),
                ),
                frond(-172, 0.5, PaperInk.LEAF, 0.04), frond(-8, 0.5, PaperInk.LEAF, 0.04),
                frond(-146, 0.52, PaperInk.LEAF2, 0.06), frond(-34, 0.52, PaperInk.LEAF2, 0.06), frond(-90, 0.4, PaperInk.LEAF, 0.07),
                PaperSheet(PaperPath.ellipse(top.x, top.y + size * 0.02, size * 0.045), PaperInk.POP, depth + 0.09),
            )
        }
    }
}
