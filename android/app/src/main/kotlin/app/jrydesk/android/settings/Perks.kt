package app.jrydesk.android.settings

import androidx.activity.compose.BackHandler
import androidx.compose.animation.core.Animatable
import androidx.compose.animation.core.LinearEasing
import androidx.compose.animation.core.spring
import androidx.compose.animation.core.tween
import androidx.compose.foundation.Canvas
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.safeDrawingPadding
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.remember
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.draw.drawWithContent
import androidx.compose.ui.geometry.CornerRadius
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Size
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.drawscope.withTransform
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.paneTitle
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import app.jrydesk.android.ui.Icon
import app.jrydesk.android.ui.Icons
import app.jrydesk.android.ui.Kind
import app.jrydesk.android.ui.LocalStill
import app.jrydesk.android.ui.PaperButton
import app.jrydesk.android.ui.Papers
import app.jrydesk.android.ui.Txt
import app.jrydesk.android.ui.paper
import app.jrydesk.core.Me
import app.jrydesk.core.t
import kotlin.math.abs
import kotlin.math.cos
import kotlin.math.sin
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch

/** What a member has and the free plan has not; the same list as in packages/i18n/src/perks.ts. */
@Composable
fun Perks() = Column(Modifier.fillMaxWidth(), Arrangement.spacedBy(14.dp)) {
    val perks = listOf(
        Icons.CLOCK to t("連線時間無限制"),
        Icons.RECENTS to t("同時控制多台裝置"),
        Icons.PEOPLE to t("多人同時連到你的電腦"),
        Icons.CAST to t("手機畫面投影到電腦"),
        Icons.GAMEPAD to t("虛擬按鍵組"),
    )
    for ((icon, title) in perks) Row(Modifier.semantics(mergeDescendants = true) {}, Arrangement.spacedBy(14.dp), Alignment.CenterVertically) {
        Icon(icon, size = 24.dp, tint = paper.accent)
        Txt(title, size = 15.sp)
    }
}

/** Once, when this phone belongs to a member for the first time. */
@Composable
fun Unlock(me: Me, onDone: () -> Unit) {
    val still = LocalStill.current
    val arrived = remember { Animatable(if (still) 1f else 0f) }
    val light = remember { Animatable(-0.6f) }
    /** Seconds since the paper began to fall. */
    val fall = remember { Animatable(0f) }
    LaunchedEffect(Unit) {
        if (still) return@LaunchedEffect
        launch { arrived.animateTo(1f, spring(dampingRatio = 0.65f, stiffness = 260f)) }
        launch { fall.animateTo(4.5f, tween(4500, easing = LinearEasing)) }
        delay(500)
        light.animateTo(1.6f, tween(1300))
    }
    BackHandler(onBack = onDone)
    val title = t("🎉 恭喜，已解鎖 {plan}", "plan" to me.plan.title)
    Box(
        Modifier.fillMaxSize().background(Papers.Shade.copy(alpha = 0.5f * arrived.value.coerceIn(0f, 1f))).pointerInput(Unit) {}.safeDrawingPadding().padding(20.dp),
        Alignment.Center,
    ) {
        val shape = RoundedCornerShape(28.dp)
        Box(
            Modifier.widthIn(max = 380.dp).graphicsLayer {
                alpha = arrived.value.coerceIn(0f, 1f)
                scaleX = 0.9f + 0.1f * arrived.value
                scaleY = scaleX
            }.clip(shape).background(paper.background).semantics { paneTitle = title }.testTag("unlock"),
        ) {
            Column(Modifier.verticalScroll(rememberScrollState()).padding(24.dp), Arrangement.spacedBy(20.dp), Alignment.CenterHorizontally) {
                Box(Modifier.clip(RoundedCornerShape(14.dp)).drawWithContent {
                    drawContent()
                    val at = light.value * size.width
                    if (!still) drawRect(Brush.linearGradient(listOf(Color.Transparent, Color.White.copy(alpha = 0.32f), Color.Transparent), Offset(at - size.width * 0.2f, 0f), Offset(at + size.width * 0.2f, size.height * 0.35f)))
                }) { MemberCard(me, me.account?.run { name.ifEmpty { email } } ?: "") }
                Txt(title, Modifier.semantics { heading() }, 22.sp, FontWeight.SemiBold, align = TextAlign.Center)
                Perks()
                PaperButton(t("開始使用"), onDone, Modifier.testTag("unlock-done"), Kind.GO)
            }
            val tones = listOf(Color(0xFFDCC189), paper.accent, paper.muted)
            if (!still) Canvas(Modifier.matchParentSize()) {
                val dp = 1.dp.toPx()
                for (i in 0 until PIECES) {
                    fun r(n: Double) = (abs(sin((i + 1) * n) * 10_000) % 1).toFloat()
                    val part = (fall.value - 0.25f - r(78.2) * 0.7f) / (2 + r(37.7) * 1.4f)
                    if (part <= 0 || part >= 1) continue
                    withTransform({
                        translate((i + r(12.9)) / PIECES * size.width + (r(9.4) - 0.5f) * 90 * dp * part, part * size.height - 14 * dp)
                        rotate((r(4.1) - 0.5f) * 900 * part, Offset.Zero)
                        scale(1f, abs(cos(part * 12)), Offset.Zero)
                    }) {
                        drawRoundRect(tones[i % 3], Offset(-3.5f * dp, -5.5f * dp), Size(7 * dp, 11 * dp), CornerRadius(1.5f * dp), alpha = if (part > 0.75f) (1 - part) * 4 else 1f)
                    }
                }
            }
        }
    }
}

private const val PIECES = 28
