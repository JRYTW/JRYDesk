package app.jrydesk.android.home

import android.net.Uri
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.BoxWithConstraints
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.safeDrawingPadding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.text.BasicTextField
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.foundation.text.input.InputTransformation
import androidx.compose.foundation.text.input.TextFieldLineLimits
import androidx.compose.foundation.text.input.TextFieldState
import androidx.compose.foundation.text.input.clearText
import androidx.compose.foundation.text.input.insert
import androidx.compose.foundation.text.input.maxLength
import androidx.compose.foundation.verticalScroll
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.runtime.snapshotFlow
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.focus.FocusRequester
import androidx.compose.ui.focus.focusRequester
import androidx.compose.ui.graphics.SolidColor
import androidx.compose.ui.layout.SubcomposeLayout
import androidx.compose.ui.layout.layout
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.platform.LocalFocusManager
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.LiveRegionMode
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.liveRegion
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.input.ImeAction
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.unit.Constraints
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.min
import androidx.compose.ui.unit.sp
import androidx.lifecycle.compose.LifecycleStartEffect
import app.jrydesk.android.AppModel
import app.jrydesk.android.ServerStatus
import app.jrydesk.android.StatusBar
import app.jrydesk.android.app
import app.jrydesk.android.settings.AccountEntry
import app.jrydesk.android.settings.AccountSheet
import app.jrydesk.android.settings.BookSheet
import app.jrydesk.android.settings.HelpSheet
import app.jrydesk.android.settings.SettingsPage
import app.jrydesk.android.settings.SettingsSheet
import app.jrydesk.android.settings.ForcedUpdate
import app.jrydesk.android.system.UpdateState
import app.jrydesk.android.tutorial.TutorialScreen
import app.jrydesk.android.ui.Cover
import app.jrydesk.android.ui.Icon
import app.jrydesk.android.ui.IconButton
import app.jrydesk.android.ui.Icons
import app.jrydesk.android.ui.Kind
import app.jrydesk.android.ui.Muted
import app.jrydesk.android.ui.PaperButton
import app.jrydesk.android.ui.PaperCard
import app.jrydesk.android.ui.Segments
import app.jrydesk.android.ui.Title
import app.jrydesk.android.ui.Txt
import app.jrydesk.android.ui.Well
import app.jrydesk.android.ui.color
import app.jrydesk.android.ui.dateText
import app.jrydesk.android.ui.Papers
import app.jrydesk.android.ui.paper
import app.jrydesk.core.AccountState
import app.jrydesk.core.DeskAddress
import app.jrydesk.core.FailureText
import app.jrydesk.core.HostId
import app.jrydesk.core.KnownHost
import app.jrydesk.core.t
import kotlin.math.max
import kotlinx.coroutines.flow.drop
import kotlinx.coroutines.flow.map

/** What was typed on the home screen. Outlives a failed attempt. */
class ConnectForm {
    val address = TextFieldState()
    var error by mutableStateOf("")
}

private enum class Open { ACCOUNT, SETTINGS, UPDATE, SYNC, HELP, TUTORIAL, SCAN }

@Composable
fun HomeScreen(model: AppModel, form: ConnectForm) {
    val status by model.serverStatus.collectAsState()
    val update by model.updates.state.collectAsState()
    val hosts by model.store.hosts.collectAsState()
    var open by rememberSaveable { mutableStateOf<Open?>(null) }
    var editing by rememberSaveable { mutableStateOf<String?>(null) }
    val joining by model.joining.collectAsState()
    LaunchedEffect(joining) { if (joining != null) open = Open.SYNC }
    val account by model.account.state.collectAsState()
    val returned by model.returned.collectAsState()
    LaunchedEffect(returned) { if (returned) open = Open.ACCOUNT }
    LifecycleStartEffect(Unit) {
        model.presence.watch(true)
        model.book.watchList(true)
        onStopOrDispose {
            model.presence.watch(false)
            model.book.watchList(false)
        }
    }

    fun show(failure: AppModel.Refusal?) {
        if (failure == null) {
            // A pasted link carries a one-time password, which must not stay on the screen.
            if (DeskAddress.parseOrNull(form.address.text.toString())?.password != null) form.address.clearText()
        }
        form.error = failure?.let { it.text.line } ?: ""
    }

    StatusBar(onPaper = true)
    if (account.info?.forced == true) {
        LaunchedEffect(Unit) { model.updates.checkForced() }
        if (update is UpdateState.Available || update is UpdateState.Installing) return ForcedUpdate(model)
    }
    Box(Modifier.fillMaxSize().background(paper.background).verticalScroll(rememberScrollState()).safeDrawingPadding(), Alignment.TopCenter) {
        Column(Modifier.widthIn(max = 760.dp).fillMaxWidth().padding(horizontal = 16.dp).padding(bottom = 28.dp), Arrangement.spacedBy(20.dp)) {
            Header(account, { open = Open.ACCOUNT }, { open = Open.SCAN }) { open = Open.SETTINGS }
            Entry(form, status == ServerStatus.OFFLINE) { show(model.connect(form.address.text.toString())) }
            (update as? UpdateState.Available)?.let { Offer(model, it.release.label) { open = Open.UPDATE } }
            if (hosts.isEmpty()) NoComputers { open = Open.SCAN } else Computers(model, hosts, { show(model.connect(DeskAddress(it.id, it.server))) }) { editing = it.id }
        }
    }
    val close = { open = null }
    when (open) {
        Open.ACCOUNT -> AccountSheet(model, close)
        Open.SETTINGS -> SettingsSheet(model, SettingsPage.ALL, close, { open = Open.SYNC }, { open = Open.TUTORIAL }, { open = Open.HELP })
        Open.UPDATE -> SettingsSheet(model, SettingsPage.UPDATE, close, {}, {}, {})
        Open.SYNC -> BookSheet(model) {
            model.joining.value = null
            close()
        }
        Open.HELP -> HelpSheet(model, close) { open = Open.TUTORIAL }
        Open.TUTORIAL -> TutorialScreen(model, close)
        Open.SCAN -> ScannerScreen(close) { text ->
            // A synced list opens its own page.
            model.open(text).also { if (it && model.joining.value == null) close() }
        }
        null -> Unit
    }
    editing?.let { id -> hosts.firstOrNull { it.id == id } }?.let { HostSheet(model, it) { editing = null } }
}

@Composable
private fun Header(account: AccountState, onAccount: () -> Unit, onScan: () -> Unit, onSettings: () -> Unit) = BoxWithConstraints(Modifier.fillMaxWidth().padding(top = 12.dp)) {
    // Small phones and large letters: the account goes below.
    val narrow = maxWidth < 350.dp * LocalDensity.current.fontScale
    Column {
        Row(verticalAlignment = Alignment.CenterVertically) {
            Txt("JRYDesk", Modifier.padding(start = 4.dp).semantics { heading() }, 28.sp, FontWeight.Bold, maxLines = 1)
            Box(Modifier.weight(1f), Alignment.CenterEnd) { if (account.visible && !narrow) AccountEntry(account, onAccount) }
            IconButton(Icons.SCAN, t("掃描 QR code"), onScan, Modifier.testTag("scan"), paper.ink)
            IconButton(Icons.GEAR, t("設定"), onSettings, Modifier.testTag("settings"), paper.ink)
        }
        if (account.visible && narrow) AccountEntry(account, onAccount)
    }
}

// --------------------------------------------------------------------- entry

@Composable
private fun Entry(form: ConnectForm, offline: Boolean, onConnect: () -> Unit) {
    val focus = LocalFocusManager.current
    fun submit() {
        focus.clearFocus()
        onConnect()
    }
    Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
        // Large letters leave no room for both in one line.
        if (LocalDensity.current.fontScale > 1.3f) {
            AddressField(form, ::submit, Modifier.fillMaxWidth())
            PaperButton(t("連線"), ::submit, Modifier.testTag("connect"), Kind.MAIN)
        } else {
            Row(horizontalArrangement = Arrangement.spacedBy(10.dp), verticalAlignment = Alignment.CenterVertically) {
                AddressField(form, ::submit, Modifier.weight(1f))
                PaperButton(t("連線"), ::submit, Modifier.testTag("connect"), Kind.MAIN, wide = false)
            }
        }
        if (form.error.isNotEmpty()) {
            Txt(form.error, Modifier.padding(horizontal = 14.dp).semantics { liveRegion = LiveRegionMode.Polite }.testTag("entry-error"), 14.sp, color = paper.danger)
        } else if (offline) {
            Muted(FailureText(t("連不上伺服器"), 401).line, Modifier.padding(horizontal = 14.dp).semantics { liveRegion = LiveRegionMode.Polite }.testTag("offline"))
        }
    }
}

/** Field for an ID, `ID@server` or a whole link. The spaces between groups of digits are only shown, not typed. */
@Composable
private fun AddressField(form: ConnectForm, onSubmit: () -> Unit, modifier: Modifier) {
    // The number pad has no letters, and some people type an address.
    var letters by rememberSaveable { mutableStateOf(false) }
    val keys = remember { FocusRequester() }
    LaunchedEffect(letters) { if (letters) keys.requestFocus() }
    LaunchedEffect(form) { snapshotFlow { form.address.text.toString() }.drop(1).collect { form.error = "" } }
    val text = form.address.text
    val style = TextStyle(fontSize = if (text.isNotEmpty() && text.all { it.isDigit() || it == ' ' }) 21.sp else 17.sp, fontWeight = FontWeight.Medium, fontFeatureSettings = "tnum", color = paper.ink)
    BasicTextField(
        form.address,
        modifier.focusRequester(keys).testTag("host-id").semantics { contentDescription = t("遠端電腦的 ID 或連結") },
        inputTransformation = InputTransformation.maxLength(1024), textStyle = style, lineLimits = TextFieldLineLimits.SingleLine, cursorBrush = SolidColor(paper.accent),
        keyboardOptions = KeyboardOptions(
            keyboardType = if (letters) KeyboardType.Uri else KeyboardType.Number, imeAction = ImeAction.Go, autoCorrectEnabled = false,
        ),
        onKeyboardAction = { onSubmit() },
        outputTransformation = {
            if (length in 4..9 && asCharSequence().all(Char::isDigit)) for (at in (length - 1) / 3 downTo 1) insert(at * 3, " ")
        },
        decorator = { inner ->
            Well(t("輸入電腦 ID").takeIf { text.isEmpty() }, style, {
                IconButton(if (letters) Icons.DIGITS else Icons.KEYBOARD, if (letters) t("改用數字鍵盤") else t("改用文字鍵盤"), { letters = !letters })
            }, paper.surface, inner)
        },
    )
}

/** Once for every version. After that, only the settings know about it. */
@Composable
fun Offer(model: AppModel, version: String, onOpen: () -> Unit) {
    var shown by remember(version) { mutableStateOf(model.store.prefs.value.updateOffered != version) }
    LaunchedEffect(version) { model.store.setPrefs { copy(updateOffered = version) } }
    if (shown) PaperCard(onOpen, Modifier.fillMaxWidth().testTag("update-slip")) {
        Row(Modifier.heightIn(min = 50.dp).padding(start = 16.dp, end = 2.dp), Arrangement.spacedBy(12.dp), Alignment.CenterVertically) {
            Icon(Icons.DOWNLOAD, size = 22.dp, tint = paper.accent)
            Txt(t("可更新到 {version}", "version" to version), Modifier.weight(1f).padding(vertical = 8.dp))
            IconButton(Icons.CLOSE, t("稍後"), { shown = false }, Modifier.testTag("update-later"))
        }
    }
}

/** Before there is any computer. */
@Composable
private fun NoComputers(onScan: () -> Unit) = Column(Modifier.fillMaxWidth().padding(vertical = 48.dp), Arrangement.spacedBy(12.dp), Alignment.CenterHorizontally) {
    Icon(Icons.DISPLAY, size = 52.dp, tint = paper.muted)
    Title(t("還沒有電腦"))
    Muted(t("在電腦上開啟 JRYDesk，再掃描 QR code"), size = 15.sp, align = TextAlign.Center)
    PaperButton(t("掃描 QR code"), onScan, Modifier.padding(top = 4.dp), icon = Icons.SCAN, wide = false)
}

// ----------------------------------------------------------------- computers

@Composable
private fun Computers(model: AppModel, hosts: List<KnownHost>, onOpen: (KnownHost) -> Unit, onEdit: (KnownHost) -> Unit) = Column(verticalArrangement = Arrangement.spacedBy(16.dp)) {
    var favourites by rememberSaveable { mutableStateOf(false) }
    val covers by model.store.covers.collectAsState()
    val online by model.presence.state.collectAsState()
    FlowRow(Modifier.fillMaxWidth(), Arrangement.SpaceBetween, itemVerticalAlignment = Alignment.CenterVertically) {
        Title(t("遠端電腦"), Modifier.padding(start = 4.dp))
        Segments(listOf(Triple(false, t("最近"), "shelf-recent"), Triple(true, t("最愛"), "shelf-favourites")), favourites, { favourites = it }, wide = false)
    }
    val shown = if (favourites) hosts.filter { it.favorite } else hosts
    if (shown.isEmpty()) {
        Muted(t("還沒有最愛的電腦"), Modifier.fillMaxWidth().padding(vertical = 40.dp), 15.sp, TextAlign.Center)
    } else {
        Tiles(shown.size, 150.dp, 14.dp) { i -> shown[i].let { h -> HostTile(h, covers[h.id], online[h.id], { onOpen(h) }) { onEdit(h) } } }
    }
}

/** As many columns as fit. Not lazy, because the page around it scrolls and nobody has hundreds of computers. */
@Composable
private fun Tiles(count: Int, least: Dp, gap: Dp, tile: @Composable (Int) -> Unit) = SubcomposeLayout(Modifier.fillMaxWidth()) { constraints ->
    val space = gap.roundToPx()
    // One computer alone does not fill the whole width.
    val columns = ((constraints.maxWidth + space) / (least.roundToPx() + space)).coerceAtLeast(1)
    val width = (constraints.maxWidth - space * (columns - 1)) / columns
    val placed = subcompose(Unit) { repeat(count) { Box { tile(it) } } }.map { it.measure(Constraints.fixedWidth(width)) }
    val rows = placed.chunked(columns)
    val tops = rows.runningFold(0) { y, row -> y + row.maxOf { it.height } + space }
    layout(constraints.maxWidth, (tops.last() - space).coerceAtLeast(0)) {
        rows.forEachIndexed { r, row -> row.forEachIndexed { c, tile -> tile.place(c * (width + space), tops[r]) } }
    }
}

/** `online`: null when nobody can tell. */
@Composable
private fun HostTile(host: KnownHost, cover: String?, online: Boolean?, onOpen: () -> Unit, onEdit: () -> Unit) = Box {
    PaperCard(onOpen, Modifier.fillMaxWidth().testTag("host-${host.id}"), onLongClick = onEdit, label = t("連線到這台電腦")) {
        Column {
            Cover(host.id, cover, Modifier.fillMaxWidth(), off = online == false)
            Column(Modifier.padding(start = 12.dp, end = 44.dp, top = 8.dp, bottom = 10.dp)) {
                Row(horizontalArrangement = Arrangement.spacedBy(4.dp), verticalAlignment = Alignment.CenterVertically) {
                    Txt(host.displayName, Modifier.weight(1f, fill = false), 15.sp, FontWeight.SemiBold, if (online == false) paper.muted else paper.ink, maxLines = 1)
                    if (host.favorite) Icon(Icons.STAR, Modifier.semantics { contentDescription = t("最愛") }, 14.dp, paper.sun, filled = true)
                }
                FlowRow(horizontalArrangement = Arrangement.spacedBy(6.dp), itemVerticalAlignment = Alignment.CenterVertically) {
                    if (online != null) Box(Modifier.size(8.dp).background(if (online) Papers.Online else Papers.Offline, CircleShape))
                    if (online != null) Txt(if (online) t("上線") else t("離線"), Modifier.testTag("presence"), 13.sp, FontWeight.SemiBold, if (online) paper.ink else paper.muted)
                    Txt(if (host.lastAt > 0) relativeTime(host.lastAt) else HostId.format(host.id), size = 13.sp, color = paper.muted, maxLines = 1, digits = true)
                }
            }
        }
    }
    IconButton(Icons.MORE, t("{name} 的選項", "name" to host.displayName), onEdit, Modifier.align(Alignment.BottomEnd).padding(bottom = 4.dp))
}

private fun relativeTime(at: Long): String {
    val minutes = (System.currentTimeMillis() - at).coerceAtLeast(0) / 60_000
    return when {
        minutes < 1 -> t("剛剛")
        minutes < 60 -> t("{n} 分鐘前", "n" to minutes)
        minutes < 24 * 60 -> t("{n} 小時前", "n" to minutes / 60)
        minutes < 7 * 24 * 60 -> t("{n} 天前", "n" to minutes / 1440)
        else -> dateText(at)
    }
}
