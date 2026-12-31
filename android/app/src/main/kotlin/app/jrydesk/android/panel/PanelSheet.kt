package app.jrydesk.android.panel

import android.net.Uri
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.offset
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.runtime.Composable
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.produceState
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.semantics.stateDescription
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.min
import androidx.compose.ui.unit.sp
import app.jrydesk.android.AppModel
import app.jrydesk.android.app
import app.jrydesk.android.remote.PadsPage
import app.jrydesk.android.remote.drawingBlocked
import app.jrydesk.android.settings.ModePicker
import app.jrydesk.android.settings.PlanBadge
import app.jrydesk.android.settings.Rows
import app.jrydesk.android.settings.SpeedField
import app.jrydesk.android.ui.Badge
import app.jrydesk.android.ui.Check
import app.jrydesk.android.ui.Choice
import app.jrydesk.android.ui.Choices
import app.jrydesk.android.ui.Icon
import app.jrydesk.android.ui.Icons
import app.jrydesk.android.ui.Kind
import app.jrydesk.android.ui.Muted
import app.jrydesk.android.ui.PaperButton
import app.jrydesk.android.ui.PaperCard
import app.jrydesk.android.ui.Sheet
import app.jrydesk.android.ui.Title
import app.jrydesk.android.ui.Txt
import app.jrydesk.android.ui.color
import app.jrydesk.android.ui.elapsed
import app.jrydesk.android.ui.paper
import app.jrydesk.android.ui.rememberConfirm
import app.jrydesk.android.ui.rememberCountdown
import app.jrydesk.android.ui.rememberNow
import app.jrydesk.core.Feature
import app.jrydesk.core.LinkStats
import app.jrydesk.core.PadSet
import app.jrydesk.core.Permissions
import app.jrydesk.core.Plan
import app.jrydesk.core.PointerMode
import app.jrydesk.core.QualityPreset
import app.jrydesk.core.SessionState
import app.jrydesk.core.t
import kotlin.math.roundToInt
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.map

enum class PanelPage(private val label: () -> String, val needs: (Permissions) -> Boolean = { true }) {
    MAIN({ "" }), POINTER({ t("輸入模式") }), DISPLAY({ t("螢幕") }), QUALITY({ t("畫質") }), CLIPBOARD({ t("剪貼簿") }, { it.clipboard }), FILES({ t("檔案") }, { it.files }),
    CHAT({ t("聊天") }), ACTIONS({ t("動作") }), STATS({ t("連線資訊") }), PRIVACY({ t("黑屏") }, { it.privacy }), TUNNEL({ t("TCP 通道") }, { it.tunnel }), PADS({ t("虛擬按鍵") }, { it.input });

    val title get() = label()
}

/** The pages of the system for choosing files and folders. */
class Pickers(val files: ((List<Uri>) -> Unit) -> Unit, val folder: ((Uri) -> Unit) -> Unit)

@Composable
fun PanelSheet(
    model: AppModel, state: SessionState, wanted: PanelPage, pickers: Pickers, onPage: (PanelPage) -> Unit, onClose: () -> Unit, onKeyboard: () -> Unit,
    onDraw: () -> Unit, onHelp: () -> Unit, onPads: (PadSet) -> Unit,
) {
    val page = if (wanted.needs(state.permissions)) wanted else PanelPage.MAIN
    val lists = page == PanelPage.FILES || page == PanelPage.CHAT
    Sheet(
        page.title.ifEmpty { state.hostName }, onClose, { onPage(PanelPage.MAIN) }.takeIf { page != PanelPage.MAIN }, tall = page != PanelPage.DISPLAY && page != PanelPage.QUALITY, scroll = !lists,
    ) { close ->
        when (page) {
            PanelPage.MAIN -> Main(model, state, onPage, close, onKeyboard, onDraw, onHelp)
            PanelPage.POINTER -> Pointer(model)
            PanelPage.DISPLAY -> Choices(
                state.displays.mapIndexed { i, d -> Choice(d.id, d.name.ifEmpty { t("螢幕 {n}", "n" to i + 1) }, "${d.width} × ${d.height}" + if (d.primary) " · " + t("主螢幕") else "") },
                state.activeDisplayId, model.session::setDisplay,
            )
            PanelPage.QUALITY -> Choices(
                QualityPreset.entries.filter { it != QualityPreset.AUTO || Feature.AUTO in state.features }.map { Choice(it.name, qualityName(it), qualityNote(it)) },
                state.quality.name,
            ) { model.session.setQuality(QualityPreset.valueOf(it)) }
            PanelPage.CLIPBOARD -> ClipboardPage(model, state, pickers)
            PanelPage.FILES -> FilesPage(model, state, pickers)
            PanelPage.CHAT -> ChatPage(model, state)
            PanelPage.ACTIONS -> ActionsPage(model, state, close)
            PanelPage.STATS -> Stats(model, state)
            PanelPage.PRIVACY -> Privacy(model, state, close)
            PanelPage.TUNNEL -> TunnelPage(model, state)
            PanelPage.PADS -> PadsPage(model, state.hostId.orEmpty(), onPads, close)
        }
    }
}

private fun qualityName(q: QualityPreset) = when (q) {
    QualityPreset.AUTO -> t("自動")
    QualityPreset.SMOOTH -> t("流暢")
    QualityPreset.BALANCED -> t("平衡")
    QualityPreset.SHARP -> t("清晰")
}

private fun qualityNote(q: QualityPreset) = when (q) {
    QualityPreset.AUTO -> t("依網路快慢自己調整")
    QualityPreset.SMOOTH -> t("降低解析度，反應最快")
    QualityPreset.BALANCED -> t("適合大部分情況")
    QualityPreset.SHARP -> t("文字最清楚，需要較快的網路")
}

// --------------------------------------------------------------------- tiles

private class Tile(
    val icon: Icons, val label: String, val onClick: () -> Unit, val allowed: Boolean = true, val note: String = "", val on: Boolean? = null, val badge: Int = 0, val danger: Boolean = false,
    /** Only for members: says so next to the label. */
    val pro: Boolean = false,
)

@Composable
private fun Main(
    model: AppModel, state: SessionState, onPage: (PanelPage) -> Unit, close: () -> Unit, onKeyboard: () -> Unit, onDraw: () -> Unit, onHelp: () -> Unit,
) {
    val prefs by model.store.prefs.collectAsState()
    val tunnel by model.session.tunnel.state.collectAsState()
    val account by model.account.state.collectAsState()
    val may = state.permissions
    val leave = rememberConfirm(model.session::disconnect)
    val recording = state.recordingSince
    val now = rememberNow(recording != null)
    fun open(page: PanelPage) = { onPage(page) }
    Column(verticalArrangement = Arrangement.spacedBy(18.dp)) {
        val touch = prefs.mode == PointerMode.TOUCH
        val phone = Feature.TOUCH in state.features
        Group(
            t("操控"),
            listOfNotNull(
                Tile(Icons.KEYBOARD, t("鍵盤"), onKeyboard, may.input),
                Tile(if (touch) Icons.TOUCH else Icons.MOUSE, t("輸入模式"), open(PanelPage.POINTER), may.input, if (touch) t("觸控") else t("滑鼠")).takeIf { !phone },
                Tile(Icons.RING, t("游標圓環"), { model.store.setPrefs { copy(aim = !aim) } }, may.input, if (prefs.aim) t("開") else t("關"), prefs.aim).takeIf { !phone && !touch },
                Tile(Icons.GAMEPAD, t("虛擬按鍵"), if (account.member) open(PanelPage.PADS) else ({ model.session.toast(t("虛擬按鍵組是 Pro 專屬（PD-611）")) }), may.input, pro = !account.member).takeIf { !phone },
                Tile(Icons.BOLT, t("動作"), open(PanelPage.ACTIONS)).takeIf { !phone },
                Tile(if (state.audio) Icons.SOUND else Icons.MUTE, t("聲音"), { model.session.setAudio(!state.audio) }, may.audio, if (state.audio) t("開") else t("關"), state.audio).takeIf { !phone },
            ),
        )
        Group(
            t("傳送"),
            listOfNotNull(
                Tile(Icons.CLIPBOARD, t("剪貼簿"), open(PanelPage.CLIPBOARD), may.clipboard),
                Tile(Icons.FOLDER, t("檔案"), open(PanelPage.FILES), may.files).takeIf { !phone },
                Tile(Icons.CHAT, t("聊天"), open(PanelPage.CHAT), badge = state.unread).takeIf { !phone },
                Tile(Icons.PEN, t("白板"), { drawingBlocked(state)?.let { model.session.toast(it) } ?: onDraw() }, may.draw).takeIf { Feature.DRAW in state.features },
            ),
        )
        val display = state.displays.indexOfFirst { it.id == state.activeDisplayId }
        Group(
            t("畫面"),
            listOfNotNull(
                Tile(Icons.DISPLAY, t("螢幕"), open(PanelPage.DISPLAY), note = if (state.displays.size > 1) "${display + 1} / ${state.displays.size}" else ""),
                Tile(Icons.QUALITY, t("畫質"), open(PanelPage.QUALITY), note = qualityName(state.quality)),
                Tile(Icons.RECORD, if (recording != null) t("停止錄影") else t("錄影"), {
                    if (recording != null) model.session.stopRecording() else model.session.startRecording()
                    close()
                }, may.record, recording?.let { elapsed(now - it) } ?: "", recording != null).takeIf { Feature.RECORD in state.features },
                Tile(Icons.BLACKOUT, t("黑屏"), open(PanelPage.PRIVACY), may.privacy, if (state.privacy) t("開") else t("關"), state.privacy).takeIf { Feature.PRIVACY in state.features },
            ),
        )
        val active = tunnel.rules.count { it.on }
        Group(
            t("這次連線"),
            listOfNotNull(
                Tile(
                    Icons.INFO, t("連線資訊"), open(PanelPage.STATS),
                    note = if (state.people.size > 1) t("{n} 人", "n" to state.people.size) else state.rttMs?.let { "${it.roundToInt().coerceAtLeast(1)} ms" } ?: "",
                ),
                Tile(Icons.TUNNEL, t("通道"), open(PanelPage.TUNNEL), may.tunnel, if (active > 0) "$active" else "").takeIf { Feature.TUNNEL in state.features },
                Tile(Icons.HAND, t("手勢"), onHelp).takeIf { !phone },
                Tile(Icons.EXIT, if (leave.asking) t("確定中斷？") else t("中斷連線"), leave.tap, danger = true),
            ),
        )
    }
}

@Composable
private fun Group(title: String, tiles: List<Tile>) = Column(verticalArrangement = Arrangement.spacedBy(10.dp)) {
    Title(title)
    // Large type needs wider tiles.
    val columns = if (LocalDensity.current.fontScale > 1.3f) 2 else 4
    for (row in tiles.chunked(columns)) Row(horizontalArrangement = Arrangement.spacedBy(10.dp)) {
        for (t in row) TileCard(t, Modifier.weight(1f))
        repeat(columns - row.size) { Box(Modifier.weight(1f)) }
    }
}

@Composable
private fun TileCard(t: Tile, modifier: Modifier) {
    val p = paper
    val (fill, ink) = when {
        !t.allowed -> p.raise to p.muted
        t.danger -> p.dangerBackground to p.danger
        t.on == true -> p.accent to p.onAccent
        else -> p.surface to p.ink
    }
    Box(modifier) {
        PaperCard(
            t.onClick, Modifier.fillMaxWidth().testTag("tile-${t.label}").semantics { if (t.on != null) stateDescription = if (t.on) t("開") else t("關") },
            fill, 13f, t.allowed,
        ) {
            Column(Modifier.heightIn(min = 88.dp).padding(horizontal = 4.dp, vertical = 10.dp), Arrangement.Center, Alignment.CenterHorizontally) {
                Icon(t.icon, size = 26.dp, tint = if (t.allowed && !t.danger && t.on != true) p.accent else ink)
                Row(Modifier.padding(top = 4.dp), Arrangement.spacedBy(3.dp), Alignment.CenterVertically) {
                    Txt(t.label, Modifier.weight(1f, fill = false), 13.sp, FontWeight.SemiBold, ink, TextAlign.Center, 2)
                    if (t.pro) PlanBadge(Plan.PAID)
                }
                val note = if (t.allowed) t.note else t("未開放")
                if (note.isNotEmpty()) Txt(note, size = 12.sp, color = if (t.on == true && t.allowed) ink else p.muted, maxLines = 1, digits = true)
            }
        }
        if (t.badge > 0) Badge(t.badge, Modifier.align(Alignment.TopEnd).offset((-6).dp, 6.dp))
    }
}

// --------------------------------------------------------------- small pages

@Composable
private fun Pointer(model: AppModel) {
    val prefs by model.store.prefs.collectAsState()
    Column(verticalArrangement = Arrangement.spacedBy(18.dp)) {
        ModePicker(prefs.mode) { model.store.setPrefs { copy(mode = it) } }
        if (prefs.mode == PointerMode.TRACKPAD) SpeedField(prefs.speed) { model.store.setPrefs { copy(speed = it) } }
    }
}

/** What the people in front of the PC will see, before it happens. */
@Composable
private fun Privacy(model: AppModel, state: SessionState, close: () -> Unit) = Column(verticalArrangement = Arrangement.spacedBy(14.dp)) {
    val on = state.privacy
    Title(if (on) t("電腦的螢幕現在是黑的") else t("要讓電腦的螢幕變黑嗎？"))
    Muted(t("電腦前的人看不到畫面，滑鼠和鍵盤也會暫停。"), size = 15.sp)
    Muted(t("按住 Esc 3 秒可結束。"), size = 15.sp)
    PaperButton(if (on) t("恢復螢幕") else t("開啟黑屏"), {
        model.session.setPrivacy(!on)
        close()
    }, Modifier.testTag("privacy"), if (on) Kind.MAIN else Kind.GO)
}

@Composable
private fun Stats(model: AppModel, state: SessionState) = Column(verticalArrangement = Arrangement.spacedBy(16.dp)) {
    val s by produceState<LinkStats?>(null) {
        while (true) {
            value = model.session.stats()
            delay(1000)
        }
    }
    if (state.people.size > 1) {
        Title(t("連線的人"))
        Rows(state.people.map { p -> p.name + (if (p.id == state.you) " · " + t("你") else "") to (if (p.input) t("可以操作") else t("僅供觀看")) + if (p.recording) " · " + t("錄影中") else "" })
    }
    val rtt = s?.rttMs ?: state.rttMs
    val left = rememberCountdown(state.limitUntil ?: 0)
    Rows(
        listOfNotNull(
            t("延遲") to (rtt?.let { "${it.roundToInt().coerceAtLeast(1)} ms" } ?: "–"),
            t("畫面更新") to (s?.fps?.let { "${it.roundToInt()} fps" } ?: "–"),
            t("資料速率") to (s?.kbps?.let { if (it >= 1000) "${(it / 100).roundToInt() / 10.0} Mbps" else "${it.roundToInt()} kbps" } ?: "–"),
            t("解析度") to (s?.width?.let { "$it × ${s?.height}" } ?: "–"),
            t("編碼") to (s?.codec ?: "–"),
            t("路徑") to when (s?.relayed) {
                null -> "–"
                true -> t("經由中繼伺服器")
                false -> if (s?.lan == true) t("區域網路") else t("網際網路（直接）")
            },
            s?.hardware?.let { hard -> t("解碼") to (if (hard) t("硬體") else t("軟體")) + s?.decoder?.let { " · $it" }.orEmpty() },
            t("登入方式") to if (state.verified) t("密碼") else t("手動接受"),
            state.limitUntil?.let { t("剩餘時間") to elapsed(left * 1000L) },
        ),
    )
    val prefs by model.store.prefs.collectAsState()
    Check(prefs.showStatus, { model.store.setPrefs { copy(showStatus = it) } }, t("常駐顯示連線狀態"), tag = "show-status")
}
