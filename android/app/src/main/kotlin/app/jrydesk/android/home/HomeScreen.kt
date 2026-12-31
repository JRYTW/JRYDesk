package app.jrydesk.android.home

import app.jrydesk.android.ui.insideTv
import app.jrydesk.android.ui.takesFocus
import app.jrydesk.android.ui.typedByRemote
import app.jrydesk.android.ui.ringed
import app.jrydesk.android.ui.LocalTv
import androidx.compose.ui.platform.LocalContext
import android.content.pm.PackageManager
import app.jrydesk.core.host.HostStatus
import app.jrydesk.android.ui.edged
import app.jrydesk.android.ui.Section
import app.jrydesk.android.ui.LocalStill
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.draw.clip
import androidx.compose.animation.core.tween
import androidx.compose.animation.core.animateFloatAsState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.interaction.collectIsPressedAsState
import androidx.compose.foundation.interaction.MutableInteractionSource
import androidx.compose.foundation.combinedClickable
import android.net.Uri
import app.jrydesk.android.host.HostCard
import app.jrydesk.android.host.HostPage
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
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
import app.jrydesk.android.cast.CastCard
import app.jrydesk.android.cast.CastPage
import app.jrydesk.android.settings.AccountEntry
import app.jrydesk.android.settings.AccountSheet
import app.jrydesk.android.settings.BookSheet
import app.jrydesk.android.settings.HelpSheet
import app.jrydesk.android.settings.SettingsPage
import app.jrydesk.android.settings.SettingsSheet
import app.jrydesk.android.settings.Unlock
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
import app.jrydesk.core.NearDevice
import app.jrydesk.core.Plan
import app.jrydesk.core.t
import kotlin.math.max
import kotlinx.coroutines.flow.drop
import kotlinx.coroutines.flow.map

/** What was typed on the home screen. Outlives a failed attempt. */
class ConnectForm {
    val address = TextFieldState()
    var error by mutableStateOf("")
}

private enum class Open { ACCOUNT, SETTINGS, UPDATE, SYNC, HELP, TUTORIAL, SCAN, HOST, CAST }

@Composable
fun HomeScreen(model: AppModel, form: ConnectForm, onAsk: () -> Unit) {
    val status by model.serverStatus.collectAsState()
    val update by model.updates.state.collectAsState()
    val known by model.store.hosts.collectAsState()
    val own by model.host.state.collectAsState()
    // On the other devices of the user it is one of the list; here it has a card.
    val hosts = known.filter { it.id != own.hostId }
    var open by rememberSaveable { mutableStateOf<Open?>(null) }
    val tv = LocalTv.current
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
    Box(Modifier.fillMaxSize().background(paper.background).verticalScroll(rememberScrollState()).safeDrawingPadding().insideTv(), Alignment.TopCenter) {
        Column(Modifier.takesFocus().widthIn(max = 760.dp).fillMaxWidth().padding(horizontal = 16.dp).padding(bottom = 28.dp), Arrangement.spacedBy(20.dp)) {
            Header(account, { open = Open.ACCOUNT }, { open = Open.SCAN }) { open = Open.SETTINGS }
            Entry(form, status == ServerStatus.OFFLINE) { show(model.connect(form.address.text.toString())) }
            (update as? UpdateState.Available)?.let { Offer(model, it.release.label) { open = Open.UPDATE } }
            // What goes on now comes first; else the devices do, as on the iPhone.
            val hosting by model.host.state.collectAsState()
            val casting by model.cast.state.collectAsState()
            val busy = hosting.status != HostStatus.OFF || casting.live
            val own = @Composable {
                Section(if (tv) t("這台裝置") else t("這支手機")) {
                    HostCard(model) { open = Open.HOST }
                    if (!tv) CastCard(model) { open = Open.CAST }
                }
            }
            // A television is there to be controlled more than to control.
            if (busy || tv) own()
            Computers(model, hosts, { show(model.connect(it)) }, { open = Open.SCAN }) { editing = it }
            if (!busy && !tv) own()
        }
    }
    val close = { open = null }
    when (open) {
        Open.ACCOUNT -> AccountSheet(model, close)
        Open.SETTINGS -> SettingsSheet(model, SettingsPage.ALL, close, { open = Open.SYNC }, { open = Open.TUTORIAL }, { open = Open.HELP }, { open = Open.ACCOUNT })
        Open.UPDATE -> SettingsSheet(model, SettingsPage.UPDATE, close, {}, {}, {}, {})
        Open.SYNC -> BookSheet(model) {
            model.joining.value = null
            close()
        }
        Open.HELP -> HelpSheet(model, close) { open = Open.TUTORIAL }
        Open.HOST -> HostPage(model, onAsk, close)
        Open.CAST -> CastPage(model, onAsk, { open = Open.ACCOUNT }, close)
        Open.TUTORIAL -> TutorialScreen(model, close)
        Open.SCAN -> ScannerScreen(close) { text ->
            // A synced list opens its own page.
            model.open(text).also { if (it && model.joining.value == null) close() }
        }
        null -> Unit
    }
    editing?.let { id -> hosts.firstOrNull { it.id == id } }?.let { HostSheet(model, it) { editing = null } }
    val prefs by model.store.prefs.collectAsState()
    val me = account.me
    if (me != null && me.plan != Plan.FREE && account.info?.limits == true && !prefs.welcomed) Unlock(me) { model.store.setPrefs { copy(welcomed = true) } }
}

@Composable
private fun Header(account: AccountState, onAccount: () -> Unit, onScan: () -> Unit, onSettings: () -> Unit) = Column(Modifier.fillMaxWidth().padding(top = 4.dp)) {
    Row(verticalAlignment = Alignment.CenterVertically) {
        Box(Modifier.weight(1f), Alignment.CenterStart) { if (account.visible) AccountEntry(account, onAccount) }
        if (canScan()) IconButton(Icons.SCAN, t("掃描 QR code"), onScan, Modifier.testTag("scan"), paper.accent)
        IconButton(Icons.GEAR, t("設定"), onSettings, Modifier.testTag("settings"), paper.accent)
    }
    Txt("JRYDesk", Modifier.padding(top = 4.dp).semantics { heading() }, 34.sp, FontWeight.Bold, maxLines = 1)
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
        val large = LocalDensity.current.fontScale > 1.3f
        Row(Modifier.fillMaxWidth().clip(EntryShape).background(paper.surface).edged(EntryShape).padding(end = 8.dp), verticalAlignment = Alignment.CenterVertically) {
            AddressField(form, ::submit, Modifier.weight(1f))
            if (!large) PaperCard(::submit, Modifier.testTag("connect"), paper.accent, 10f) {
                Box(Modifier.heightIn(min = 38.dp).padding(horizontal = 14.dp), Alignment.Center) { Txt(t("連線"), weight = FontWeight.SemiBold, color = paper.onAccent, maxLines = 1) }
            }
        }
        if (large) PaperButton(t("連線"), ::submit, Modifier.testTag("connect"), Kind.MAIN)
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
        modifier.focusRequester(keys).ringed(EntryShape).typedByRemote().testTag("host-id").semantics { contentDescription = t("遠端裝置的 ID 或連結") },
        inputTransformation = InputTransformation.maxLength(1024), textStyle = style, lineLimits = TextFieldLineLimits.SingleLine, cursorBrush = SolidColor(paper.accent),
        keyboardOptions = KeyboardOptions(
            keyboardType = if (letters) KeyboardType.Uri else KeyboardType.Number, imeAction = ImeAction.Go, autoCorrectEnabled = false,
        ),
        onKeyboardAction = { onSubmit() },
        outputTransformation = {
            if (length in 4..9 && asCharSequence().all(Char::isDigit)) for (at in (length - 1) / 3 downTo 1) insert(at * 3, " ")
        },
        decorator = { inner ->
            Well(t("輸入遠端裝置的 ID").takeIf { text.isEmpty() }, style, {
                IconButton(if (letters) Icons.DIGITS else Icons.KEYBOARD, if (letters) t("改用數字鍵盤") else t("改用文字鍵盤"), { letters = !letters })
            }, null, inner)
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

/** Televisions have no camera. */
@Composable
private fun canScan() = LocalContext.current.packageManager.hasSystemFeature(PackageManager.FEATURE_CAMERA_ANY)

/** Before there is any computer. */
@Composable
private fun NoComputers(onScan: () -> Unit) = Column(Modifier.fillMaxWidth().padding(vertical = 48.dp), Arrangement.spacedBy(12.dp), Alignment.CenterHorizontally) {
    Icon(Icons.DISPLAY, size = 52.dp, tint = paper.muted)
    Title(t("還沒有裝置"))
    if (!canScan()) return@Column Muted(t("輸入遠端裝置的 ID 就能連線"), size = 15.sp, align = TextAlign.Center)
    Muted(t("在電腦上開啟 JRYDesk，再掃描 QR code"), size = 15.sp, align = TextAlign.Center)
    PaperButton(t("掃描 QR code"), onScan, Modifier.padding(top = 4.dp), icon = Icons.SCAN, wide = false)
}

// ----------------------------------------------------------------- computers

@Composable
private fun Computers(model: AppModel, hosts: List<KnownHost>, onOpen: (DeskAddress) -> Unit, onScan: () -> Unit, onEdit: (String) -> Unit) = Column(verticalArrangement = Arrangement.spacedBy(16.dp)) {
    var shelf by rememberSaveable { mutableStateOf(Shelf.RECENT) }
    val covers by model.store.covers.collectAsState()
    val online by model.presence.state.collectAsState()
    FlowRow(Modifier.fillMaxWidth(), Arrangement.SpaceBetween, Arrangement.spacedBy(8.dp), itemVerticalAlignment = Alignment.CenterVertically) {
        Title(t("遠端裝置"))
        Segments(listOf(Triple(Shelf.RECENT, t("最近"), "shelf-recent"), Triple(Shelf.FAVOURITES, t("最愛"), "shelf-favourites"), Triple(Shelf.NEAR, t("探索"), "shelf-near")), shelf, { shelf = it }, wide = false)
    }
    if (shelf == Shelf.NEAR) return@Column Near(model, hosts, covers, onOpen)
    val shown = if (shelf == Shelf.FAVOURITES) hosts.filter { it.favorite } else hosts
    if (hosts.isEmpty() && shelf == Shelf.RECENT) {
        NoComputers(onScan)
    } else if (shown.isEmpty()) {
        Muted(t("還沒有最愛的電腦"), Modifier.fillMaxWidth().padding(vertical = 40.dp), 15.sp, TextAlign.Center)
    } else {
        Tiles(shown.size, 150.dp, 14.dp) { i -> shown[i].let { h -> HostTile(h, covers[h.id], online[h.id], { onOpen(DeskAddress(h.id, h.server)) }) { onEdit(h.id) } } }
    }
}

private enum class Shelf { RECENT, FAVOURITES, NEAR }

/** Devices on the same network. */
@Composable
private fun Near(model: AppModel, hosts: List<KnownHost>, covers: Map<String, String>, onOpen: (DeskAddress) -> Unit) {
    val found by model.finder.found.collectAsState()
    LifecycleStartEffect(Unit) {
        model.finder.look(true)
        onStopOrDispose { model.finder.look(false) }
    }
    if (found.isEmpty()) return Muted(t("正在尋找同一個區域網路的裝置…"), Modifier.fillMaxWidth().padding(vertical = 40.dp), 15.sp, TextAlign.Center)
    Tiles(found.size, 150.dp, 14.dp) { i ->
        val d = found[i]
        Pressed({ onOpen(DeskAddress(d.hostId, d.server)) }, Modifier.testTag("near-${d.hostId}")) {
            Column {
                Cover(d.hostId, covers[d.hostId], Modifier.fillMaxWidth().clip(CoverShape).edged(CoverShape))
                Column(Modifier.padding(start = 2.dp, top = 8.dp)) {
                    Txt(hosts.firstOrNull { it.id == d.hostId }?.displayName ?: d.name, size = 15.sp, weight = FontWeight.SemiBold, maxLines = 1)
                    Row(horizontalArrangement = Arrangement.spacedBy(5.dp), verticalAlignment = Alignment.CenterVertically) {
                        Icon(if (d.system == NearDevice.System.ANDROID) Icons.PHONE else Icons.DISPLAY, size = 14.dp, tint = paper.muted)
                        Txt(HostId.format(d.hostId), size = 13.sp, color = paper.muted, maxLines = 1, digits = true)
                    }
                }
            }
        }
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

private val EntryShape = RoundedCornerShape(14.dp)
private val CoverShape = RoundedCornerShape(12.dp)

/** A picture with words below it, which gives way under the finger. */
@Composable
private fun Pressed(onClick: () -> Unit, modifier: Modifier, onLongClick: (() -> Unit)? = null, content: @Composable () -> Unit) {
    val touch = remember { MutableInteractionSource() }
    val down by touch.collectIsPressedAsState()
    val still = LocalStill.current
    val size by animateFloatAsState(if (down && !still) 0.97f else 1f, tween(150), label = "pressed")
    Box(
        modifier.fillMaxWidth().ringed(CoverShape).graphicsLayer {
            scaleX = size
            scaleY = size
            alpha = if (down) 0.8f else 1f
        }.combinedClickable(touch, null, onClickLabel = t("連線到這台電腦"), role = Role.Button, onLongClick = onLongClick, onClick = onClick),
    ) { content() }
}

/** `online`: null when nobody can tell. */
@Composable
private fun HostTile(host: KnownHost, cover: String?, online: Boolean?, onOpen: () -> Unit, onEdit: () -> Unit) = Box {
    Pressed(onOpen, Modifier.testTag("host-${host.id}"), onEdit) {
        Column {
            Box {
                Cover(host.id, cover, Modifier.fillMaxWidth().clip(CoverShape).edged(CoverShape), off = online == false)
                if (online != null) Row(
                    Modifier.padding(6.dp).clip(RoundedCornerShape(10.dp)).background(paper.surface).edged(RoundedCornerShape(10.dp)).padding(horizontal = 8.dp, vertical = 3.dp),
                    Arrangement.spacedBy(5.dp), Alignment.CenterVertically,
                ) {
                    Box(Modifier.size(7.dp).background(if (online) Papers.Online else Papers.Offline, CircleShape))
                    Txt(if (online) t("上線") else t("離線"), Modifier.testTag("presence"), 11.sp, FontWeight.SemiBold, if (online) paper.ink else paper.muted)
                }
            }
            Column(Modifier.padding(start = 2.dp, end = 40.dp, top = 8.dp)) {
                Row(horizontalArrangement = Arrangement.spacedBy(4.dp), verticalAlignment = Alignment.CenterVertically) {
                    Txt(host.displayName, Modifier.weight(1f, fill = false), 15.sp, FontWeight.SemiBold, maxLines = 1)
                    if (host.favorite) Icon(Icons.STAR, Modifier.semantics { contentDescription = t("最愛") }, 12.dp, paper.sun, filled = true)
                }
                Txt(if (host.lastAt > 0) relativeTime(host.lastAt) else HostId.format(host.id), size = 12.sp, color = paper.muted, maxLines = 1, digits = true)
            }
        }
    }
    IconButton(Icons.MORE, t("{name} 的選項", "name" to host.displayName), onEdit, Modifier.align(Alignment.BottomEnd))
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
