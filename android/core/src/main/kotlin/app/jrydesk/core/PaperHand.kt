package app.jrydesk.core

/** Port of packages/paper/src/hand.ts. */
data class PaperHandPart(val path: PaperPath, val tone: Tone) {
    enum class Tone(override val wire: String) : Wire { SKIN("skin"), SHADE("shade"), NAIL("nail"), CUFF("cuff"), CUFF2("cuff2") }
}

object PaperHand {
    private fun pt(x: Int, y: Int) = PaperPoint(x.toDouble(), y.toDouble())

    /** Where the finger tips are; (0, 0) is the tip of the pointing finger, or the middle of several. */
    fun tips(fingers: Int): List<PaperPoint> = when (fingers) {
        1 -> listOf(pt(0, 0))
        2 -> listOf(pt(-13, 3), pt(13, -3))
        else -> listOf(pt(-25, 9), pt(0, 0), pt(25, 3))
    }

    /** A hand cut from paper, seen from above; the arm leaves towards the lower right. `fingers` (1..3) touch the screen. */
    fun parts(fingers: Int): List<PaperHandPart> = buildList {
        // Arm and sleeve first, then the palm over it, the curled fingers and the pointing ones on top.
        val palm = listOf(pt(-20, 74), pt(2, 56), pt(34, 54), pt(57, 72), pt(66, 104), pt(54, 134), pt(24, 138), pt(-4, 118))
        add(PaperHandPart(PaperPath.capsule(38.0, 118.0, 70.0, 190.0, 27.0, 30.0), PaperHandPart.Tone.SKIN))
        add(PaperHandPart(PaperPath.polygon(listOf(pt(26, 158), pt(84, 132), pt(122, 222), pt(62, 250))), PaperHandPart.Tone.CUFF))
        add(PaperHandPart(PaperPath.polygon(listOf(pt(22, 150), pt(82, 123), pt(91, 145), pt(31, 172))), PaperHandPart.Tone.CUFF2))
        add(PaperHandPart(PaperPath.capsule(-14.0, 92.0, -31.0, 62.0, 13.0, 11.0), PaperHandPart.Tone.SHADE))
        add(PaperHandPart(PaperPath.closed(palm), PaperHandPart.Tone.SKIN))
        val roots = when (fingers) {
            1 -> listOf(pt(4, 70))
            2 -> listOf(pt(-4, 70), pt(18, 66))
            else -> listOf(pt(-8, 72), pt(14, 64), pt(36, 68))
        }
        for (c in listOf(pt(14, 62), pt(32, 64), pt(50, 74)).drop(fingers - 1)) {
            add(PaperHandPart(PaperPath.capsule(c.x, c.y, c.x + 5, c.y + 22, 11.5, 10.5), PaperHandPart.Tone.SHADE))
        }
        for ((tip, root) in tips(fingers).zip(roots)) {
            add(PaperHandPart(PaperPath.capsule(root.x, root.y, tip.x + 1, tip.y + 10, 12.5, 10.5), PaperHandPart.Tone.SKIN))
            add(PaperHandPart(PaperPath.capsule(tip.x + 0.6, tip.y + 8, tip.x + 0.3, tip.y + 4, 5.6, 5.0), PaperHandPart.Tone.NAIL))
        }
    }
}
