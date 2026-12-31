package app.jrydesk.android.settings

import app.jrydesk.android.ui.LocalTv
import androidx.compose.foundation.shape.RoundedCornerShape
import app.jrydesk.android.ui.ringed
import android.content.ActivityNotFoundException
import android.content.Intent
import android.net.Uri
import android.os.Build
import android.os.SystemClock
import androidx.compose.ui.semantics.heading
import androidx.compose.foundation.verticalScroll
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.layout.safeDrawingPadding
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.interaction.MutableInteractionSource
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.offset
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.foundation.text.input.maxLength
import androidx.compose.runtime.Composable
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.LiveRegionMode
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.liveRegion
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.input.ImeAction
import androidx.compose.ui.text.input.KeyboardCapitalization
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.min
import androidx.compose.ui.unit.sp
import androidx.core.net.toUri
import app.jrydesk.android.AppInfo
import app.jrydesk.android.AppModel
import app.jrydesk.android.ServerStatus
import app.jrydesk.android.app
import app.jrydesk.android.system.UpdateState
import app.jrydesk.android.ui.Bar
import app.jrydesk.android.ui.BusyLine
import app.jrydesk.android.ui.Check
import app.jrydesk.android.ui.Field
import app.jrydesk.android.ui.Icon
import app.jrydesk.android.ui.Icons
import app.jrydesk.android.ui.Kind
import app.jrydesk.android.ui.Labelled
import app.jrydesk.android.ui.Link
import app.jrydesk.android.ui.Muted
import app.jrydesk.android.ui.PaperButton
import app.jrydesk.android.ui.PaperRow
import app.jrydesk.android.ui.Section
import app.jrydesk.android.ui.Segments
import app.jrydesk.android.ui.Sheet
import app.jrydesk.android.ui.Slider
import app.jrydesk.android.ui.Title
import app.jrydesk.android.ui.Txt
import app.jrydesk.android.ui.color
import app.jrydesk.android.ui.paper
import app.jrydesk.core.FailureText
import app.jrydesk.core.PointerMode
import app.jrydesk.core.ServerAddress
import app.jrydesk.core.ServerAddressException
import app.jrydesk.core.UpdateInfo
import app.jrydesk.core.formatBytes
import app.jrydesk.core.t
import app.jrydesk.core.text
import kotlin.math.roundToInt
import kotlinx.coroutines.flow.first

enum class SettingsPage { ALL, LOOK, UPDATE }

@Composable
fun SettingsSheet(
    model: AppModel, start: SettingsPage, onClose: () -> Unit, onSync: () -> Unit, onTutorial: () -> Unit, onHelp: () -> Unit, onAccount: () -> Unit,
) {
    var page by rememberSaveable { mutableStateOf(start) }
    val title = when (page) {
        SettingsPage.ALL -> t("設定")
        SettingsPage.LOOK -> t("外觀")
        SettingsPage.UPDATE -> t("更新")
    }
    Sheet(title, onClose, { page = SettingsPage.ALL }.takeIf { page == SettingsPage.LOOK }, tall = true, page = page) { close ->
        if (page == SettingsPage.LOOK) LookPage(model) else Pages(model, page, close, { page = SettingsPage.LOOK }, onSync, onTutorial, onHelp, onAccount)
    }
}

@Composable
private fun Pages(
    model: AppModel, page: SettingsPage, close: () -> Unit, onLook: () -> Unit, onSync: () -> Unit, onTutorial: () -> Unit, onHelp: () -> Unit, onAccount: () -> Unit,
) {
    val prefs by model.store.prefs.collectAsState()
    val updates by model.updates.state.collectAsState()
    val book by model.book.state.collectAsState()
    val developer by model.developer.collectAsState()
    Column(verticalArrangement = Arrangement.spacedBy(24.dp)) {
        if (page == SettingsPage.ALL) {
            val account by model.account.state.collectAsState()
            if (account.visible) Section {
                Row(Modifier.fillMaxWidth().ringed(RoundedCornerShape(12.dp)).clickable(role = Role.Button, onClick = onAccount).testTag("open-account").heightIn(min = 60.dp).padding(start = 12.dp, end = 16.dp), Arrangement.SpaceBetween, Alignment.CenterVertically) {
                    AccountLine(account)
                    Icon(Icons.NEXT, size = 20.dp, tint = paper.muted)
                }
            }
            Section(t("操作方式")) {
                val tv = LocalTv.current
                if (!tv) Box(Modifier.padding(horizontal = 16.dp, vertical = 12.dp)) { ModePicker(prefs.mode) { model.store.setPrefs { copy(mode = it) } } }
                if (tv || prefs.mode == PointerMode.TRACKPAD) Box(Modifier.padding(horizontal = 16.dp).padding(top = 12.dp)) { SpeedField(prefs.speed) { model.store.setPrefs { copy(speed = it) } } }
                if (!tv) PaperRow(Icons.TOUCH, t("練習手勢"), onTutorial)
                PaperRow(Icons.HAND, if (tv) t("遙控器按鍵") else t("手勢一覽"), onHelp)
                Column(Modifier.padding(horizontal = 16.dp)) {
                    if (!tv) Check(prefs.ball, { model.store.setPrefs { copy(ball = it) } }, t("連線時顯示浮球"), tag = "ball")
                    if (!tv && !prefs.ball) Muted(t("關閉後，從左右邊緣往內滑開啟選單。"), Modifier.padding(bottom = 10.dp), 13.sp)
                    Check(tv, { model.store.setPrefs { copy(tv = it) } }, t("電視模式"), t("用遙控器操作"), tag = "tv-mode")
                }
                PaperRow(Icons.PALETTE, t("外觀"), onLook, tag = "look")
            }
            Section(t("連線設定")) {
                Box(Modifier.padding(horizontal = 16.dp)) {
                    Check(prefs.hardware, { model.store.setPrefs { copy(hardware = it) } }, t("硬體加速"), tag = "hardware")
                }
                Box(Modifier.padding(horizontal = 16.dp)) {
                    Check(prefs.autoPictures, { model.store.setPrefs { copy(autoPictures = it) } }, t("自動同步剪貼簿"), tag = "auto-pictures")
                }
            }
        }
        if (updates != UpdateState.Off) UpdatePart(model)
        if (page == SettingsPage.ALL) {
            Section(t("關於")) {
                // With an account the list of computers comes by itself.
                if (!book.account) PaperRow(Icons.SYNC, t("用同步碼同步"), onSync, tag = "sync")
                Version(developer) { model.setDeveloper(true) }
                Copyright()
            }
            if (developer) ServerPart(model, close)
        }
    }
}

/** Seven quick taps show what is not meant for everyday use. */
@Composable
private fun Version(developer: Boolean, onSeven: () -> Unit) {
    val taps = remember { ArrayDeque<Long>() }
    Row(
        Modifier.fillMaxWidth().ringed(RoundedCornerShape(12.dp)).clickable(remember { MutableInteractionSource() }, null, enabled = !developer) {
            val now = SystemClock.uptimeMillis()
            taps.addLast(now)
            while (now - taps.first() > 4000) taps.removeFirst()
            if (taps.size >= 7) onSeven()
        }.testTag("version").heightIn(min = 54.dp).padding(horizontal = 16.dp),
        Arrangement.SpaceBetween, Alignment.CenterVertically,
    ) {
        Txt(t("版本"))
        Txt("${AppInfo.VERSION} (${AppInfo.BUILD})", Modifier.semantics { contentDescription = t("版本 {version}", "version" to AppInfo.VERSION) }, color = paper.muted, digits = true)
    }
}

/** Leads to the website. */
@Composable
private fun Copyright() {
    val context = LocalContext.current
    Column(
        Modifier.fillMaxWidth().ringed(RoundedCornerShape(12.dp)).clickable(onClickLabel = t("開啟官網"), role = Role.Button) {
            try {
                context.startActivity(Intent(Intent.ACTION_VIEW, "https://desk.jrytw.com/".toUri()))
            } catch (_: ActivityNotFoundException) {
                // Nothing on this device opens pages.
            }
        }.testTag("copyright").padding(horizontal = 16.dp, vertical = 12.dp),
        Arrangement.spacedBy(2.dp),
    ) {
        Txt("© 2026 JRYTW")
        Txt(t("以 GPL-3.0 授權開放原始碼"), size = 13.sp, color = paper.muted)
        Txt("desk.jrytw.com", size = 13.sp, color = paper.accent)
    }
}

// ----------------------------------------------------------------- developer

@Composable
private fun ServerPart(model: AppModel, close: () -> Unit) = Column(verticalArrangement = Arrangement.spacedBy(12.dp)) {
    Title(t("開發者"))
    val status by model.serverStatus.collectAsState()
    val prefs by model.store.prefs.collectAsState()
    var address by rememberSaveable { mutableStateOf(model.server?.origin ?: "") }
    var error by rememberSaveable { mutableStateOf("") }
    val known = model.server?.origin ?: ""

    fun save() {
        val text = address.trim()
        error = ""
        if (text.isEmpty()) return model.setServer(null)
        try {
            val server = ServerAddress.parse(text)
            address = server.origin
            model.setServer(server)
            close()
        } catch (e: ServerAddressException) {
            error = e.error.text.line
        }
    }
    Field(
        address, {
            address = it
            error = ""
        },
        t("伺服器的網址"), hint = "https://desk.example.com",
        options = KeyboardOptions(KeyboardCapitalization.None, autoCorrectEnabled = false, KeyboardType.Uri, ImeAction.Done), onDone = ::save, maxLength = 300, tag = "server",
    )
    if (error.isNotEmpty()) Txt(error, Modifier.semantics { liveRegion = LiveRegionMode.Polite }.testTag("server-error"), 13.sp, FontWeight.SemiBold, paper.danger)
    if (address.trim() != known) PaperButton(t("儲存伺服器"), ::save, Modifier.testTag("save-server"), Kind.GO)
    Row(Modifier.fillMaxWidth(), Arrangement.SpaceBetween, Alignment.CenterVertically) {
        Muted(
            when (status) {
                ServerStatus.ONLINE -> t("上線")
                ServerStatus.CHECKING -> t("確認中…")
                ServerStatus.OFFLINE -> FailureText(t("離線"), 401).line
                ServerStatus.UNSET -> t("未設定")
            },
        )
        val builtIn = AppInfo.server
        if (prefs.server != null && builtIn != null) Link(t("改回預設"), {
            address = builtIn.origin
            error = ""
            model.setServer(null)
        })
    }
    PaperButton(t("關閉開發者模式"), { model.setDeveloper(false) }, Modifier.testTag("developer-off"))
}

// --------------------------------------------------------------------- input

@Composable
fun ModePicker(value: PointerMode, onPick: (PointerMode) -> Unit) =
    Segments(listOf(Triple(PointerMode.TRACKPAD, t("滑鼠模式"), "mode-trackpad"), Triple(PointerMode.TOUCH, t("觸控模式"), "mode-touch")), value, onPick, Modifier.fillMaxWidth())

@Composable
fun SpeedField(value: Double, onChange: (Double) -> Unit) = Labelled(t("游標速度")) {
    Slider(value.toFloat(), { onChange((it * 10).roundToInt() / 10.0) }, 0.5f..2f, t("游標速度"))
    Row(Modifier.fillMaxWidth().offset(y = (-8).dp), Arrangement.SpaceBetween) {
        Muted(t("慢"), size = 13.sp)
        Muted(t("快"), size = 13.sp)
    }
}

// ------------------------------------------------------------------- updates

/** Covers the first page for as long as the server asks for a newer version. */
@Composable
fun ForcedUpdate(model: AppModel) = Box(Modifier.fillMaxSize().background(paper.background).verticalScroll(rememberScrollState()).safeDrawingPadding().testTag("forced-update"), Alignment.TopCenter) {
    Column(Modifier.widthIn(max = 560.dp).fillMaxWidth().padding(horizontal = 18.dp, vertical = 28.dp), Arrangement.spacedBy(16.dp)) {
        Txt(t("需要更新"), Modifier.semantics { heading() }, 26.sp, FontWeight.Bold)
        Muted(t("要更新才能繼續使用"), size = 15.sp)
        UpdatePart(model)
    }
}

@Composable
private fun UpdatePart(model: AppModel) = Column(verticalArrangement = Arrangement.spacedBy(12.dp)) {
    val updates = model.updates
    val state by updates.state.collectAsState()
    val check = @Composable { title: String -> PaperButton(title, { updates.check() }, Modifier.testTag("check-update")) }
    when (val now = state) {
        UpdateState.Off -> Unit
        UpdateState.Unknown -> {
            check(t("檢查更新"))
        }
        UpdateState.Checking -> BusyLine(t("正在檢查更新…"))
        UpdateState.Current -> {
            Muted(t("已是最新版本"), size = 15.sp)
            check(t("再檢查一次"))
        }
        is UpdateState.Failed -> {
            Txt(now.text, Modifier.testTag("update-failed"), 15.sp, color = paper.danger)
            check(t("再試一次"))
        }
        is UpdateState.Available -> {
            Release(now.release)
            if (now.problem.isNotEmpty()) Txt(now.problem, Modifier.testTag("update-problem"), 15.sp, FontWeight.SemiBold, paper.danger)
            if (now.release.minSdk <= Build.VERSION.SDK_INT) {
                PaperButton(t("下載並安裝（{size}）", "size" to formatBytes(now.release.apk.size)), { updates.install(now.release) }, Modifier.testTag("install"), Kind.MAIN)
            }
        }
        is UpdateState.Installing -> {
            Release(now.release)
            if (now.part != null) {
                Row(verticalAlignment = Alignment.CenterVertically) {
                    Column(Modifier.weight(1f)) {
                        Txt(t("正在下載…"), size = 15.sp)
                        Bar(now.part)
                    }
                    Link(t("取消"), updates::cancelInstall)
                }
            } else BusyLine(t("正在安裝…"))
        }
    }
}

@Composable
private fun Release(release: UpdateInfo.Release) = Column(
    Modifier.fillMaxWidth().paper(paper.surface).padding(16.dp).semantics(mergeDescendants = true) {}, Arrangement.spacedBy(8.dp),
) {
    Txt("JRYDesk ${release.label}", size = 20.sp, weight = FontWeight.ExtraBold)
    for (line in release.notes) Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
        Txt("・", size = 15.sp)
        Txt(line, size = 15.sp)
    }
    if (release.minSdk > Build.VERSION.SDK_INT) Txt(t("需要較新的 Android"), size = 15.sp, weight = FontWeight.Bold, color = paper.danger)
}
