package app.jrydesk.android.settings

import androidx.compose.foundation.Canvas
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Size
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.Path
import androidx.compose.ui.graphics.SolidColor
import androidx.compose.ui.graphics.drawscope.Stroke
import androidx.compose.ui.graphics.lerp
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import app.jrydesk.android.ui.Txt
import app.jrydesk.android.ui.dateText
import app.jrydesk.android.ui.paper
import app.jrydesk.core.Me
import app.jrydesk.core.Plan
import app.jrydesk.core.t

private val BLACK = Color(0xFF0B0B0B)

/** `shine`: light, middle and shadow of the square. */
private class Metal(val line: Color, val shine: List<Color>, val title: Color) {
    fun ground(share: Float) = lerp(BLACK, line, share)
}

/** Gold for Pro, platinum for Admin, whatever the theme. As in packages/paper/paper.css. */
private val Plan.metal
    @Composable get() = when (this) {
        Plan.FREE -> Metal(paper.muted, List(3) { paper.muted }, paper.ink)
        Plan.PAID -> Metal(Color(0xFFDCC189), listOf(Color(0xFFFBF0D3), Color(0xFFD3B574), Color(0xFF83683A)), Color(0xFFF2E2BD))
        Plan.ADMIN -> Metal(Color(0xFFC3CCD6), listOf(Color(0xFFFFFFFF), Color(0xFFB4BFCA), Color(0xFF59636E)), Color(0xFFEEF3F8))
    }

/** On 320 x 200 points; larger than the card. */
private val LETTER = listOf(272f to -34f, 362f to -34f, 362f to 266f, 122f to 266f, 122f to 116f, 212f to 116f, 212f to 176f, 272f to 176f)

/** Which plan, like the card of a club. Dark like the stage, whatever the theme; the free one is plain. The mark is that of `MEMBER_ART` in packages/paper. */
@Composable
fun MemberCard(me: Me, holder: String) {
    val plan = me.plan
    val free = plan == Plan.FREE
    val metal = plan.metal
    val ink = if (free) paper.ink else Color(0xFFF7F7F7)
    val shape = RoundedCornerShape(14.dp)
    Box(Modifier.fillMaxWidth(), Alignment.Center) {
        Box(
            Modifier.widthIn(max = 340.dp).fillMaxWidth().heightIn(min = 200.dp).clip(shape).background(if (free) SolidColor(paper.raise) else Brush.linearGradient(0f to metal.ground(0.15f), 0.48f to BLACK, 1f to metal.ground(0.09f)))
                .border(1.dp, metal.line.copy(alpha = 0.38f), shape).semantics(mergeDescendants = true) {}.testTag("plan"),
        ) {
            Canvas(Modifier.matchParentSize()) {
                val k = size.width / 320
                val dim = if (free) 0.4f else 1f
                val letter = Path().apply {
                    moveTo(LETTER[0].first * k, LETTER[0].second * k)
                    for ((x, y) in LETTER.drop(1)) lineTo(x * k, y * k)
                    close()
                }
                val sheen = arrayOf(0f to 0.5f, 0.42f to 0.1f, 0.74f to 0.34f, 1f to 0.14f).map { (at, a) -> at to metal.line.copy(alpha = a) }.toTypedArray()
                drawPath(letter, Brush.linearGradient(*sheen, start = Offset(122 * k, -34 * k), end = Offset(362 * k, 266 * k)), dim)
                drawPath(letter, metal.line, 0.5f * dim, Stroke(0.7.dp.toPx()))
                drawRect(Brush.linearGradient(metal.shine, Offset(122 * k, -34 * k), Offset(212 * k, 56 * k)), Offset(122 * k, -34 * k), Size(90 * k, 90 * k), dim)
            }
            Column(Modifier.matchParentSize().padding(horizontal = 20.dp, vertical = 16.dp), Arrangement.SpaceBetween) {
                Txt("JRYDesk", size = 13.sp, weight = FontWeight.SemiBold, color = ink)
                Column {
                    Txt(plan.title, size = 40.sp, weight = FontWeight.Light, color = metal.title)
                    Row(Modifier.fillMaxWidth(), Arrangement.spacedBy(12.dp)) {
                        Txt(holder, Modifier.weight(1f), 12.5.sp, color = ink.copy(alpha = 0.78f), maxLines = 1)
                        val until = me.until
                        if (!free) Txt(if (until == null) t("永久有效") else t("{date} 到期", "date" to dateText(until)), size = 12.5.sp, color = ink.copy(alpha = 0.78f), maxLines = 1)
                    }
                }
            }
        }
    }
}

/** The plan next to a name. */
@Composable
fun PlanBadge(plan: Plan) {
    if (plan == Plan.FREE) return Txt(plan.title, size = 12.sp, color = paper.muted, maxLines = 1)
    val shape = RoundedCornerShape(4.dp)
    val line = plan.metal.line
    Txt(plan.title, Modifier.background(BLACK, shape).border(1.dp, line.copy(alpha = 0.4f), shape).padding(horizontal = 6.dp), 11.sp, FontWeight.SemiBold, line, maxLines = 1)
}
