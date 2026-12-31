package app.jrydesk.android.host

import app.jrydesk.android.ui.takesFocus
import app.jrydesk.android.ui.keepsFocus
import app.jrydesk.android.ui.LocalTv
import android.content.ActivityNotFoundException
import android.os.Build
import androidx.activity.compose.BackHandler
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.contract.ActivityResultContracts.StartActivityForResult
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.safeDrawingPadding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.foundation.verticalScroll
import androidx.compose.runtime.Composable
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.paneTitle
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.input.ImeAction
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.text.input.PasswordVisualTransformation
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import app.jrydesk.android.AppModel
import app.jrydesk.android.ui.Check
import app.jrydesk.android.ui.Field
import app.jrydesk.android.ui.Icon
import app.jrydesk.android.ui.IconButton
import app.jrydesk.android.ui.Icons
import app.jrydesk.android.ui.Kind
import app.jrydesk.android.ui.Muted
import app.jrydesk.android.ui.PaperButton
import app.jrydesk.android.ui.PaperCard
import app.jrydesk.android.ui.PaperRow
import app.jrydesk.android.ui.Papers
import app.jrydesk.android.ui.Section
import app.jrydesk.android.ui.Segments
import app.jrydesk.android.ui.Sheet
import app.jrydesk.android.ui.Txt
import app.jrydesk.android.ui.paper
import app.jrydesk.android.ui.rememberConfirm
import app.jrydesk.core.FailureText
import app.jrydesk.core.HostId
import app.jrydesk.core.SessionLevel
import app.jrydesk.core.host.FOREVER
import app.jrydesk.core.host.HostState
import app.jrydesk.core.host.HostStatus
import app.jrydesk.core.host.Knock
import app.jrydesk.core.host.Way
import app.jrydesk.core.t
import java.text.DateFormat
import java.util.Date

/** On the home screen: whether others can control this phone, and the way to it. */
@Composable
fun HostCard(model: AppModel, onOpen: () -> Unit) {
    val state by model.host.state.collectAsState()
    PaperCard(onOpen, Modifier.fillMaxWidth().testTag("host-card")) {
        Row(Modifier.heightIn(min = 60.dp).padding(horizontal = 16.dp, vertical = 10.dp), Arrangement.spacedBy(14.dp), Alignment.CenterVertically) {
            Icon(if (LocalTv.current) Icons.DISPLAY else Icons.PHONE, size = 24.dp, tint = paper.accent)
            Column(Modifier.weight(1f)) {
                Txt(t("讓其他裝置控制"), size = 15.sp, weight = FontWeight.SemiBold)
                Muted(line(state), size = 13.sp)
            }
            if (state.status == HostStatus.ONLINE) state.hostId?.let { Txt(HostId.format(it), size = 17.sp, weight = FontWeight.Medium, digits = true, maxLines = 1) }
            else Icon(Icons.NEXT, size = 20.dp, tint = paper.muted)
        }
    }
}

private fun line(s: HostState) = when (s.status) {
    HostStatus.OFF -> t("未開啟")
    HostStatus.CONNECTING -> t("連線中…")
    HostStatus.ONLINE -> if (s.guests.isEmpty()) t("可以連線") else t("{name} 正在控制", "name" to s.guests.joinToString("、") { it.name })
    HostStatus.OFFLINE -> FailureText(t("連不上伺服器"), 401).line
    HostStatus.BLOCKED -> FailureText(t("伺服器不接受這台裝置"), 402).line
}

@Composable
fun HostPage(model: AppModel, onAsk: () -> Unit, onClose: () -> Unit) = Sheet(if (LocalTv.current) t("讓其他裝置控制這台裝置") else t("讓其他裝置控制這支手機"), onClose, tall = true) {
    val tv = LocalTv.current
    val state by model.host.state.collectAsState()
    val control by model.host.control.collectAsState()
    val ask = rememberLauncherForActivityResult(StartActivityForResult()) { model.host.begin(it.resultCode, it.data) }
    val on = state.status != HostStatus.OFF
    val prefs by model.store.prefs.collectAsState()
    Column(Modifier.testTag("host-page"), Arrangement.spacedBy(18.dp)) {
        if (on) Access(model, state)
        if (!control) Allow(model)
        if (on) PaperButton(t("停止分享"), model.host::stop, Modifier.testTag("host-stop"), Kind.STOP)
        else PaperButton(if (control) t("開始") else t("開始（只能觀看）"), {
            onAsk()
            try {
                ask.launch(model.host.question())
            } catch (_: ActivityNotFoundException) {
                model.session.toast(FailureText(t("這台裝置不能分享畫面"), 717).line)
            }
        }, Modifier.testTag("host-start"), if (control) Kind.GO else Kind.PLAIN)
        if (!(tv && prefs.unattended)) Check(prefs.keepSharing ?: tv, { model.store.setPrefs { copy(keepSharing = it) } }, t("對方離開後繼續分享"), t("關閉時，連線結束就停止分享畫面"), tag = "host-keep")
        if (state.guests.isNotEmpty()) Section(t("已連線")) {
            for (g in state.guests) Column(Modifier.padding(horizontal = 14.dp, vertical = 10.dp), Arrangement.spacedBy(6.dp)) {
                Row(Modifier.fillMaxWidth(), Arrangement.spacedBy(10.dp), Alignment.CenterVertically) {
                    Txt(g.name, Modifier.weight(1f), weight = FontWeight.Medium)
                    IconButton(Icons.CLOSE, t("中斷 {name} 的連線", "name" to g.name), { model.host.disconnect(g.id) })
                }
                Levels(g.level, { model.host.grant(g.id, it) }, "guest-level")
            }
        }
        Section(t("存取權限")) {
            for ((way, name) in listOf(Way.ONE_TIME to t("一次性密碼"), Way.PROMPT to t("手動接受"), Way.UNATTENDED to t("無人值守密碼"))) Column(Modifier.padding(horizontal = 14.dp, vertical = 12.dp), Arrangement.spacedBy(8.dp)) {
                Txt(name, weight = FontWeight.Medium)
                Levels(state.levels.getValue(way), { model.host.setLevel(way, it) }, "level-${way.name.lowercase()}")
            }
        }
        Password(model, state, prefs.unattended, control)
        if (state.trusted.isNotEmpty()) Section(t("信任的裝置")) {
            for (d in state.trusted) Row(Modifier.fillMaxWidth().padding(start = 14.dp, end = 6.dp, top = 4.dp, bottom = 4.dp), Arrangement.spacedBy(10.dp), Alignment.CenterVertically) {
                Txt(d.name, Modifier.weight(1f))
                IconButton(Icons.TRASH, t("移除 {name}", "name" to d.name), { model.host.forget(d.deviceId) })
            }
        }
        if (state.blocked.isNotEmpty()) Section(t("已封鎖")) {
            for (b in state.blocked) Row(Modifier.fillMaxWidth().padding(start = 14.dp, end = 6.dp, top = 4.dp, bottom = 4.dp), Arrangement.spacedBy(10.dp), Alignment.CenterVertically) {
                Column(Modifier.weight(1f)) {
                    Txt(b.name)
                    Muted(if (b.until == FOREVER) t("永久") else t("到 {time}", "time" to DateFormat.getDateTimeInstance(DateFormat.SHORT, DateFormat.SHORT).format(Date(b.until))), size = 13.sp)
                }
                PaperButton(t("解除"), { model.host.unblock(b.deviceId) }, wide = false)
            }
        }
    }
}

@Composable
private fun Access(model: AppModel, state: HostState) = Column(verticalArrangement = Arrangement.spacedBy(14.dp)) {
    Row(horizontalArrangement = Arrangement.spacedBy(8.dp), verticalAlignment = Alignment.CenterVertically) {
        Box(Modifier.size(9.dp).background(if (state.status == HostStatus.ONLINE) Papers.Online else Papers.Offline, CircleShape))
        Txt(line(state), size = 14.sp, color = paper.muted)
    }
    val id = state.hostId ?: return@Column
    Row(verticalAlignment = Alignment.CenterVertically) {
        Column(Modifier.weight(1f)) {
            Muted("ID", size = 13.sp)
            Txt(HostId.format(id), Modifier.testTag("host-own-id"), 28.sp, FontWeight.SemiBold, digits = true, maxLines = 1)
        }
        IconButton(Icons.COPY, t("複製 ID"), { model.copyToPhone(id) })
    }
    Row(verticalAlignment = Alignment.CenterVertically) {
        Column(Modifier.weight(1f)) {
            Muted(t("一次性密碼"), size = 13.sp)
            Txt(state.password, Modifier.testTag("host-password"), 24.sp, FontWeight.SemiBold, maxLines = 1)
        }
        IconButton(Icons.RELOAD, t("換一組密碼"), model.host::rotate)
    }
}

/** Android opens this only by hand, and for an app from outside a store only after one more switch. */
@Composable
private fun Allow(model: AppModel) = Column(Modifier.fillMaxWidth().testTag("host-allow").paper(paper.surface).padding(16.dp), Arrangement.spacedBy(12.dp)) {
    val context = LocalContext.current
    val tv = LocalTv.current
    Txt(if (tv) t("還不能操作這台裝置") else t("還不能操作這支手機"), size = 16.sp, weight = FontWeight.SemiBold)
    if (model.host.stuck) Txt(t("「無障礙」裡的 JRYDesk 已停止運作，請關閉後再開啟一次。"), size = 14.sp)
    else Txt(t("1. 按「開啟無障礙設定」，點 JRYDesk 並開啟。"), size = 14.sp)
    PaperButton(t("開啟無障礙設定"), { model.host.openControlSettings(context) }, Modifier.testTag("host-settings"), Kind.GO)
    // The settings of a television do not have that switch.
    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU && !tv) {
        Txt(t("2. 出現「受限制的設定」時，按「應用程式資訊」，從右上角 ⋮ 選「允許受限制的設定」，再做一次步驟 1。"), size = 14.sp)
        PaperButton(t("應用程式資訊"), { model.host.openAppInfo(context) }, Modifier.testTag("host-info"))
    }
}

@Composable
private fun Password(model: AppModel, state: HostState, unattended: Boolean, control: Boolean) {
    var text by rememberSaveable { mutableStateOf("") }
    val remove = rememberConfirm { model.host.setPassword(null) }
    fun save() {
        if (text.length < MIN_PASSWORD) return
        model.host.setPassword(text)
        text = ""
        model.session.toast(t("已儲存"))
    }
    Section(t("無人值守密碼")) {
        Field(
            text, { text = it }, t("無人值守密碼"), hint = if (state.hasUnattended) t("輸入新密碼") else t("至少 {n} 個字元", "n" to MIN_PASSWORD),
            options = KeyboardOptions(autoCorrectEnabled = false, keyboardType = KeyboardType.Password, imeAction = ImeAction.Done), onDone = ::save, maxLength = 128, hide = PasswordVisualTransformation(), tag = "host-fixed",
        )
        if (text.isNotEmpty()) PaperButton(t("儲存"), ::save, Modifier.testTag("host-fixed-save"), enabled = text.length >= MIN_PASSWORD)
        else if (state.hasUnattended) PaperRow(Icons.TRASH, if (remove.asking) t("確定移除？") else t("移除無人值守密碼"), remove.tap, danger = true)
        if (LocalTv.current) Column(Modifier.padding(horizontal = 14.dp)) {
            Check(unattended && state.hasUnattended, {
                when {
                    !state.hasUnattended -> model.session.toast(t("請先設定無人值守密碼"))
                    !control -> model.session.toast(t("請先開啟無障礙設定"))
                    else -> model.host.setUnattended(it)
                }
            }, t("開機後自動分享畫面"), t("知道密碼的人可以直接連線，不用在這台裝置前按允許"), tag = "host-unattended")
        }
    }
}

/** The names that Windows uses for the same. */
fun levels() = listOf(SessionLevel.FULL to t("完整控制"), SessionLevel.STANDARD to t("一般操作"), SessionLevel.VIEW to t("只能觀看"))

/** What somebody can do with it now. */
fun levelText(level: SessionLevel, control: Boolean, tv: Boolean) = when {
    level == SessionLevel.VIEW -> t("只能看見畫面")
    !control -> t("尚未開啟控制權限，目前只能觀看")
    level == SessionLevel.STANDARD -> if (tv) t("可以看見並操作這台裝置") else t("可以看見並操作這支手機")
    tv -> t("可以看見並操作這台裝置，也能關閉螢幕與錄影")
    else -> t("可以看見並操作這支手機，也能鎖定螢幕與錄影")
}

@Composable
private fun Levels(value: SessionLevel, onPick: (SessionLevel) -> Unit, tag: String) =
    Segments(levels().map { (level, name) -> Triple(level, name, "$tag-${level.wire}") }, value, onPick, Modifier.fillMaxWidth())

/** For how long somebody can be refused without a question. */
val BLOCK_TIMES = listOf("10 分鐘" to 600_000L, "1 小時" to 3_600_000L, "1 天" to 86_400_000L, "永久" to FOREVER)

/** Somebody wants in without a password. A card in the middle, whatever else is open. */
@Composable
fun KnockCard(model: AppModel) {
    val state by model.host.state.collectAsState()
    val control by model.host.control.collectAsState()
    KnockCard(state.knock ?: return, state.levels.getValue(Way.PROMPT), control, model.host::answer)
}

@Composable
fun KnockCard(knock: Knock, usual: SessionLevel, control: Boolean, answer: (allow: Boolean, blockMs: Long?, level: SessionLevel?) -> Unit) {
    var blocking by remember(knock.id) { mutableStateOf(false) }
    var level by remember(knock.id) { mutableStateOf(usual) }
    BackHandler { answer(false, null, null) }
    Box(Modifier.fillMaxSize().background(Papers.Shade.copy(alpha = 0.5f)).pointerInput(Unit) {}.safeDrawingPadding().padding(20.dp), Alignment.Center) {
        Column(
            Modifier.widthIn(max = 380.dp).fillMaxWidth().clip(RoundedCornerShape(28.dp)).background(paper.surface).border(1.dp, paper.line, RoundedCornerShape(28.dp)).verticalScroll(rememberScrollState()).padding(22.dp)
                .semantics { paneTitle = knock.name }.testTag("knock").keepsFocus().takesFocus(),
            Arrangement.spacedBy(16.dp),
        ) {
            Column(verticalArrangement = Arrangement.spacedBy(4.dp)) {
                Txt(knock.name, Modifier.semantics { heading() }, 20.sp, FontWeight.SemiBold, maxLines = 3)
                Muted(t("想要連線"), size = 15.sp)
            }
            Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
                Levels(level, { level = it }, "knock-level")
                Muted(levelText(level, control, LocalTv.current), size = 14.sp)
            }
            Row(horizontalArrangement = Arrangement.spacedBy(12.dp)) {
                PaperButton(t("拒絕"), { answer(false, null, null) }, Modifier.weight(1f).testTag("knock-no"))
                PaperButton(t("允許"), { answer(true, null, level) }, Modifier.weight(1f).testTag("knock-yes"), Kind.GO)
            }
            if (!blocking) PaperButton(t("封鎖這台裝置"), { blocking = true }, Modifier.testTag("knock-block"), Kind.STOP)
            else {
                Txt(t("封鎖多久？"), size = 15.sp, weight = FontWeight.SemiBold)
                for (pair in BLOCK_TIMES.chunked(2)) Row(horizontalArrangement = Arrangement.spacedBy(12.dp)) {
                    for ((label, ms) in pair) PaperButton(t(label), { answer(false, ms, null) }, Modifier.weight(1f))
                }
            }
        }
    }
}

private const val MIN_PASSWORD = 8
