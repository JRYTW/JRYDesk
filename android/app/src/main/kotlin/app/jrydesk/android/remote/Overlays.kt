package app.jrydesk.android.remote

import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.gestures.detectTapGestures
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.safeDrawingPadding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.selection.selectable
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.produceState
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.alpha
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.LiveRegionMode
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.clearAndSetSemantics
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.liveRegion
import androidx.compose.ui.semantics.onClick
import androidx.compose.ui.semantics.role
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.min
import androidx.compose.ui.unit.sp
import androidx.core.graphics.toColorInt
import app.jrydesk.android.AppModel
import app.jrydesk.android.app
import app.jrydesk.android.ui.Cover
import app.jrydesk.android.ui.Icon
import app.jrydesk.android.ui.IconButton
import app.jrydesk.android.ui.Icons
import app.jrydesk.android.ui.Kind
import app.jrydesk.android.ui.Link
import app.jrydesk.android.ui.Muted
import app.jrydesk.android.ui.NightTheme
import app.jrydesk.android.ui.PaperButton
import app.jrydesk.android.ui.Txt
import app.jrydesk.android.ui.Waiting
import app.jrydesk.android.ui.elapsed
import app.jrydesk.android.ui.paper
import app.jrydesk.android.ui.rememberConfirm
import app.jrydesk.android.ui.rememberNow
import app.jrydesk.android.ui.standsUp
import app.jrydesk.core.DeskPlace
import app.jrydesk.core.FailureText
import app.jrydesk.core.Feature
import app.jrydesk.core.LinkStats
import app.jrydesk.core.Pen
import app.jrydesk.core.PenStyle
import app.jrydesk.core.Phase
import app.jrydesk.core.SessionState
import app.jrydesk.core.SystemAction
import app.jrydesk.core.t
import app.jrydesk.core.text
import java.util.Locale
import kotlin.math.max
import kotlin.math.roundToInt
import kotlinx.coroutines.delay

/** Why drawing is not possible now, or null. */
fun drawingBlocked(s: SessionState): String? = when {
    !s.permissions.draw -> t("電腦沒有開放白板")
    s.desk.where != DeskPlace.USER -> t("這個畫面不能畫白板")
    else -> null
}

/** What is going on at this moment, in the corner of the picture. */
@Composable
fun Chips(model: AppModel, state: SessionState) = NightTheme {
    val others = state.people.filter { it.id != state.you }
    FlowRow(Modifier.padding(8.dp).testTag("chips"), Arrangement.spacedBy(6.dp), Arrangement.spacedBy(6.dp), itemVerticalAlignment = Alignment.CenterVertically) {
        val prefs by model.store.prefs.collectAsState()
        if (prefs.showStatus && state.phase == Phase.CONNECTED) LinkChip(model, state.rttMs)
        state.recordingSince?.let { since ->
            val time = elapsed(rememberNow() - since)
            Row(
                Modifier.heightIn(min = 40.dp).clip(CircleShape).background(Color(0xFFB3301F)).clickable(role = Role.Button) { model.session.stopRecording() }
                    .semantics(mergeDescendants = true) { contentDescription = t("正在錄影，{time}。按一下停止", "time" to time) }.padding(horizontal = 14.dp).testTag("chip-record"),
                Arrangement.spacedBy(8.dp), Alignment.CenterVertically,
            ) {
                Box(Modifier.size(9.dp).background(Color.White, CircleShape))
                Txt("$time  " + t("停止"), size = 13.sp, weight = FontWeight.Bold, color = Color.White, digits = true)
            }
        }
        if (state.unstable && state.phase == Phase.CONNECTED) Chip(t("網路不穩"))
        if (!state.permissions.input) Chip(t("僅供觀看"))
        if (state.privacy) Chip(t("電腦已黑屏"))
        if (others.isNotEmpty()) {
            Chip(t("{n} 人連線", "n" to others.size + 1))
            if (others.any { it.recording }) Chip(t("有人在錄影"))
        }
    }
}

/** What the line does at this moment. */
@Composable
private fun LinkChip(model: AppModel, rttMs: Double?) {
    val s by produceState<LinkStats?>(null) {
        while (true) {
            value = model.session.stats()
            delay(1000)
        }
    }
    val rtt = s?.rttMs ?: rttMs
    val rate = s?.kbps?.let { if (it >= 1000) String.format(Locale.ROOT, "%.1f Mbps", it / 1000) else "${it.roundToInt()} kbps" }
    val route = when (s?.relayed) {
        null -> null
        true -> t("中繼")
        false -> if (s?.lan == true) t("內網") else t("直連")
    }
    Row(
        Modifier.background(paper.surface.copy(alpha = 0.92f), CircleShape).padding(horizontal = 10.dp, vertical = 3.dp).clearAndSetSemantics {}.testTag("chip-link"),
        Arrangement.spacedBy(9.dp), Alignment.CenterVertically,
    ) {
        Txt("${rtt?.let { maxOf(1, it.roundToInt()) } ?: "–"} ms", size = 12.sp, weight = FontWeight.SemiBold, color = if ((rtt ?: 0.0) > 220) paper.danger else paper.ink, digits = true)
        for (text in listOfNotNull("${s?.fps?.roundToInt() ?: "–"} fps", rate, route)) Txt(text, size = 12.sp, weight = FontWeight.SemiBold, digits = true)
    }
}

@Composable
private fun Chip(text: String) = Txt(
    text, Modifier.background(paper.surface.copy(alpha = 0.92f), CircleShape).padding(horizontal = 10.dp, vertical = 3.dp).semantics { liveRegion = LiveRegionMode.Polite },
    12.sp, FontWeight.SemiBold,
)

/** Lock screen, sign-in and permission prompts: what can be done here, or why nothing can. */
@Composable
fun DeskHint(model: AppModel, state: SessionState) {
    val (where, service) = state.desk
    if (where == DeskPlace.USER || state.phase != Phase.CONNECTED) return
    val sas = service && Feature.SAS in state.features && state.permissions.input && where != DeskPlace.SECURE
    NightTheme {
        Row(
            Modifier.padding(horizontal = 8.dp).widthIn(max = 460.dp).standsUp().paper(paper.surface, 12f, 0.8f).padding(start = 14.dp, end = 6.dp, top = 6.dp, bottom = 6.dp)
                .semantics { liveRegion = LiveRegionMode.Polite }.testTag("desk-hint"),
            Arrangement.spacedBy(12.dp), Alignment.CenterVertically,
        ) {
            Icon(Icons.SHIELD, tint = paper.sun)
            Column(Modifier.weight(1f)) {
                Txt(
                    when (where) {
                        DeskPlace.LOCK -> t("電腦已鎖定")
                        DeskPlace.LOGIN -> t("還沒有人登入 Windows")
                        else -> t("Windows 正在顯示安全畫面")
                    },
                    size = 15.sp, weight = FontWeight.Bold,
                )
                Muted(
                    when {
                        !service -> FailureText(t("電腦未啟用「控制鎖定與登入畫面」"), 714).line
                        where == DeskPlace.SECURE -> t("可以從這裡操作")
                        sas -> t("需要時按 Ctrl+Alt+Del")
                        else -> t("可以從這裡登入")
                    },
                    size = 13.sp,
                )
            }
            if (sas) Link("Ctrl+Alt+Del", { model.session.system(SystemAction.SAS) })
        }
    }
}

/** While the connection is being restored. */
@Composable
fun Reconnecting(model: AppModel, state: SessionState) = NightTheme {
    val covers by model.store.covers.collectAsState()
    Box(Modifier.fillMaxSize().background(paper.stage.copy(alpha = 0.85f)).pointerInput(Unit) { detectTapGestures {} }.testTag("lost"), Alignment.Center) {
        Column(
            Modifier.safeDrawingPadding().padding(20.dp).widthIn(max = 420.dp).fillMaxWidth().standsUp().paper(paper.surface, 20f, lift = 1.3f)
                .verticalScroll(rememberScrollState()).padding(20.dp).semantics { liveRegion = LiveRegionMode.Assertive },
            Arrangement.spacedBy(12.dp), Alignment.CenterHorizontally,
        ) {
            Box(Modifier.widthIn(max = 180.dp).clip(RoundedCornerShape(12.dp))) {
                Cover(state.hostId, covers[state.hostId])
                Box(Modifier.matchParentSize().background(paper.stage.copy(alpha = 0.68f)), Alignment.Center) { Waiting(color = paper.sun) }
            }
            Txt(if (state.handoff) t("正在切換到你的桌面") else t("正在重新連線"), Modifier.semantics { heading() }, 19.sp, FontWeight.Bold, align = TextAlign.Center)
            Row(horizontalArrangement = Arrangement.spacedBy(12.dp)) {
                PaperButton(t("結束連線"), model.session::disconnect, Modifier.weight(1f))
                PaperButton(t("立即重試"), model.session::retryNow, Modifier.weight(1f), Kind.MAIN)
            }
        }
    }
}

// ---------------------------------------------------------------- whiteboard

private val COLORS get() = listOf(t("紅色") to "#e5352b", t("橘色") to "#ff8a1f", t("黃色") to "#ffd21f", t("綠色") to "#1fa85a", t("藍色") to "#1f6fe5", t("黑色") to "#111111")
/** Fractions of the display height, fine to thick. */
private val PENS get() = listOf(t("細") to 0.0025, t("中") to 0.005, t("粗") to 0.01)
private val MARKERS = listOf(0.022, 0.035, 0.055)

private data class Tool(val color: Int = 0, val width: Int = 1, val marker: Boolean = false) {
    val style get() = PenStyle(COLORS[color].second, if (marker) MARKERS[width] else PENS[width].second)
}

/** Remembered while the app runs. */
private var lastTool = Tool()

/** Pens over the picture. Everyone sees the strokes, because the PC draws them on its own screen. */
@Composable
fun Whiteboard(stage: RemoteStage, makePen: (PenStyle) -> Pen, modifier: Modifier, onClose: () -> Unit) = NightTheme {
    var tool by remember { mutableStateOf(lastTool) }
    val pen = remember { makePen(lastTool.style) }
    val clear = rememberConfirm(pen::clear)
    DisposableEffect(pen) {
        stage.setPen(pen)
        onDispose { stage.setPen(null) }
    }
    fun pick(next: Tool) {
        lastTool = next
        tool = next
        pen.style = next.style
    }
    FlowRow(
        modifier.padding(10.dp).paper(paper.surface, 16f, 1.2f).pointerInput(Unit) { detectTapGestures {} }.padding(horizontal = 8.dp, vertical = 4.dp).testTag("whiteboard"),
        Arrangement.spacedBy(10.dp, Alignment.CenterHorizontally), Arrangement.Center, itemVerticalAlignment = Alignment.CenterVertically,
    ) {
        Row {
            COLORS.forEachIndexed { i, (name, color) ->
                Spot(name, i == tool.color, { pick(tool.copy(color = i)) }) {
                    Box(Modifier.size(24.dp).background(Color.White, CircleShape).padding(2.dp).background(Color(color.toColorInt()), CircleShape))
                }
            }
        }
        Row {
            PENS.forEachIndexed { i, (name, _) ->
                Spot(name, i == tool.width, { pick(tool.copy(width = i)) }) { Box(Modifier.size(24.dp, (3 + i * 4).dp).background(paper.ink, CircleShape)) }
            }
            Spot(t("螢光筆"), tool.marker, { pick(tool.copy(marker = !tool.marker)) }) { Icon(Icons.MARKER) }
        }
        Row(verticalAlignment = Alignment.CenterVertically) {
            IconButton(Icons.UNDO, t("復原"), pen::undo, tint = paper.ink)
            IconButton(Icons.TRASH, if (clear.asking) t("再按一次清除全部") else t("清除"), clear.tap, tint = if (clear.asking) paper.danger else paper.ink)
            PaperButton(t("完成"), onClose, Modifier.testTag("board-done"), Kind.GO, wide = false)
        }
    }
}

@Composable
private fun Spot(name: String, chosen: Boolean, onClick: () -> Unit, content: @Composable () -> Unit) = Box(
    Modifier.size(48.dp).clip(CircleShape).background(if (chosen) paper.accent.copy(alpha = 0.34f) else Color.Transparent)
        .then(if (chosen) Modifier.border(2.dp, paper.accent, CircleShape) else Modifier)
        .selectable(chosen, role = Role.RadioButton, onClick = onClick).semantics { contentDescription = name },
    Alignment.Center,
) { content() }
