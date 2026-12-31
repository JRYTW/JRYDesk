package app.jrydesk.android.remote

import app.jrydesk.android.ui.LocalTv
import android.view.KeyEvent
import android.graphics.Rect as Area
import android.net.Uri
import androidx.activity.compose.BackHandler
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.contract.ActivityResultContracts.OpenDocumentTree
import androidx.activity.result.contract.ActivityResultContracts.OpenMultipleDocuments
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.BoxWithConstraints
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.WindowInsets
import androidx.compose.foundation.layout.WindowInsetsSides
import androidx.compose.foundation.layout.displayCutout
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.ime
import androidx.compose.foundation.layout.navigationBars
import androidx.compose.foundation.layout.offset
import androidx.compose.foundation.layout.only
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.safeDrawing
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.windowInsetsPadding
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.SideEffect
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.rememberUpdatedState
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.runtime.snapshotFlow
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.geometry.Rect
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.toArgb
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.paneTitle
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.unit.LayoutDirection
import androidx.compose.ui.unit.dp
import androidx.compose.ui.viewinterop.AndroidView
import androidx.core.view.ViewCompat
import app.jrydesk.android.AppModel
import app.jrydesk.android.panel.PanelPage
import app.jrydesk.android.panel.PanelSheet
import app.jrydesk.android.panel.Pickers
import app.jrydesk.android.settings.HelpSheet
import app.jrydesk.android.tutorial.TutorialScreen
import app.jrydesk.android.ui.IconButton
import app.jrydesk.android.ui.Icons
import app.jrydesk.android.ui.paper
import app.jrydesk.core.Feature
import app.jrydesk.core.Insets
import app.jrydesk.core.NavKey
import app.jrydesk.core.PadSet
import app.jrydesk.core.Phase
import app.jrydesk.core.PixelSize
import app.jrydesk.core.PointerMode
import app.jrydesk.core.SessionState
import app.jrydesk.core.StickyModifiers
import app.jrydesk.core.StickyState
import app.jrydesk.core.t
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.launch
import kotlinx.coroutines.withTimeoutOrNull

/** Below this the keyboard gives way, because the leaves of the fan have no room above it. */
private const val FAN_ROOM = 260f

/** Below the picture of a phone, where its own keys would be. */
private const val NAV_BAR = 52.0

/** The screen of the PC. `arrived`: the light box in front of it has gone. */
@Composable
fun RemoteScreen(model: AppModel, state: SessionState, arrived: Boolean, onPicture: () -> Unit) {
    val context = LocalContext.current
    val session = model.session
    val prefs by model.store.prefs.collectAsState()
    val account by model.account.state.collectAsState()
    val density = LocalDensity.current
    val scope = rememberCoroutineScope()
    val sticky = remember { StickyModifiers() }
    val stage = remember {
        RemoteStage(context, model.links, session.input, sticky, { session.state.value.activeDisplay?.let { PixelSize(it.width.toDouble(), it.height.toDouble()) } }, onPicture)
            .apply { echoMs = { maxOf(300L, ((session.state.value.rttMs ?: 0.0) * 1.5 + 250).toLong()) } }
    }
    stage.around = paper.stage.toArgb()
    stage.accent = paper.accent.toArgb()
    val tv = LocalTv.current
    val steer = remember {
        Steer(session.input, { stage.pointed = it }, stage::showClick).apply {
            shape = { session.state.value.activeDisplay?.let { it.width.toDouble() / it.height } ?: (16.0 / 9) }
        }
    }
    /** The arrow keys push the pointer; else they are arrow keys over there, too. */
    var pushing by rememberSaveable { mutableStateOf(true) }
    var typing by remember { mutableStateOf(false) }
    val field = remember {
        KeyField(context, {
            val combination = sticky.snapshot.values.any { state -> state != StickyState.OFF }
            session.input.apply(it, sticky)
            combination
        }) { focused ->
            typing = focused
            if (!focused) {
                sticky.clear()
                stage.releaseAll()
            }
        }
    }
    val phone = Feature.TOUCH in state.features
    val otherTv = Feature.TV in state.features
    var remote by rememberSaveable { mutableStateOf(false) }
    val fan = FanState.shared
    var panel by rememberSaveable { mutableStateOf<PanelPage?>(null) }
    var help by rememberSaveable { mutableStateOf(false) }
    var tutorial by rememberSaveable { mutableStateOf(!prefs.helpSeen && !phone && !tv) }
    var drawing by remember { mutableStateOf(false) }
    var padding by remember { mutableStateOf<PadSet?>(null) }
    val pads = prefs.pads.usedWith(state.hostId.orEmpty()).takeIf { !phone && !tv && state.permissions.input && account.member }
    val lost = state.phase == Phase.RECONNECTING
    val invited by model.invited.collectAsState()
    val covered = !arrived || panel != null || help || tutorial || lost || invited != null || padding != null

    fun closeKeyboard() {
        field.close()
        stage.requestFocus()
    }

    /** Before something covers the picture. */
    fun letGo() {
        fan.close()
        closeKeyboard()
        stage.releaseAll()
        sticky.clear()
    }

    fun openFan(right: Boolean? = null, y: Float? = null) {
        if (covered || drawing) return
        stage.releaseAll()
        steer.stop(away = false)
        fun open() {
            fan.open(5, right ?: fan.right, y ?: fan.home.y)
            if (tv) fan.start()
        }
        if (fan.area.height >= FAN_ROOM || !typing) return open()
        closeKeyboard()
        scope.launch {
            withTimeoutOrNull(600) { snapshotFlow { fan.area.height }.first { it >= FAN_ROOM } }
            open()
        }
    }

    fun openKeyboard() {
        if (state.permissions.input) field.open() else session.toast(t("電腦沒有開放鍵盤與滑鼠"))
    }

    fun openPanel(page: PanelPage) {
        letGo()
        panel = page
    }
    val sweep by rememberUpdatedState { right: Boolean, y: Float -> openFan(right, y) }

    val pickers = rememberPickers(model)
    DisposableEffect(Unit) {
        session.onCursor = {
            stage.pointer.onHostCursor(it.x, it.y, it.inside)
            if (it.inside) steer.follow(it.x, it.y)
        }
        session.cursor?.let { session.onCursor?.invoke(it) }
        stage.fingers.edge = fan.edge { right, y -> sweep(right, y) }
        stage.onMenu = { openFan() }
        stage.onKeyboard = { openKeyboard() }
        stage.requestFocus()
        onDispose {
            session.onCursor = null
            model.onKey = null
            fan.close()
            stage.shutDown(goesOn = session.state.value.phase.let { it == Phase.CONNECTED || it == Phase.RECONNECTING })
        }
    }
    val blocked by rememberUpdatedState(covered)
    val remoteNow by rememberUpdatedState(tv)
    val steering by rememberUpdatedState { e: KeyEvent ->
        val key = ARROW_KEYS[e.keyCode]
        when {
            !state.permissions.input -> false
            pushing -> steer.onKey(e)
            key == null -> false
            otherTv -> {
                if (e.action == KeyEvent.ACTION_DOWN) session.nav(key)
                true
            }
            // The others have an Enter key; the arrows go the usual way.
            key == NavKey.OK -> {
                session.input.key("Enter", e.action == KeyEvent.ACTION_DOWN)
                true
            }
            else -> false
        }
    }
    LaunchedEffect(covered, typing, pushing) { steer.stop(away = covered || typing || !pushing) }
    if (tv && arrived && !prefs.helpSeen) LaunchedEffect(Unit) {
        session.toast(t("方向鍵移動游標，確定鍵點一下，返回鍵打開選單"))
        model.store.setPrefs { copy(helpSeen = true) }
    }
    DisposableEffect(Unit) {
        model.onKey = { e ->
            when {
                blocked -> false
                remoteNow && fan.isOpen -> fan.onKey(e) { openPanel(PanelPage.MAIN) }
                remoteNow && !field.hasFocus() && steering(e) -> true
                else -> stage.onKey(e, field.hasFocus(), field.isComposing, field::settle)
            }
        }
        onDispose { model.onKey = null }
    }
    // Read here: what an effect reads does not start it again.
    val (mode, speed, aim) = Triple(prefs.mode, prefs.speed, prefs.aim)
    SideEffect {
        stage.pointer.mode = mode
        stage.pointer.speed = speed
        stage.showsAim = aim
        stage.fingers.direct = phone
        steer.phone = phone
        steer.speed = speed
    }
    LaunchedEffect(lost, state.permissions.input) {
        if (lost) letGo()
        if (!state.permissions.input) closeKeyboard()
    }
    // The question about a link lies in front of all this.
    LaunchedEffect(invited != null) { if (invited != null) letGo() else if (!covered) stage.requestFocus() }
    val noDrawing = lost || drawingBlocked(state) != null
    LaunchedEffect(noDrawing) { if (noDrawing) drawing = false }

    BackHandler(!covered) {
        when {
            drawing -> drawing = false
            fan.isOpen -> fan.close()
            // Floating and hardware keyboards take no room, so nothing tells when they are gone.
            typing -> closeKeyboard()
            else -> openFan()
        }
    }

    BoxWithConstraints(Modifier.fillMaxSize().testTag("remote").semantics { paneTitle = t("已連線到 {name}", "name" to state.hostName) }) {
        val cut = WindowInsets.displayCutout
        val safe = with(density) {
            val dir = LayoutDirection.Ltr
            Insets(cut.getTop(this).toDp().value.toDouble(), cut.getRight(this, dir).toDp().value.toDouble(), cut.getBottom(this).toDp().value.toDouble(), cut.getLeft(this, dir).toDp().value.toDouble())
        }
        val ime = with(density) { WindowInsets.ime.getBottom(this).toDp().value }
        val below = if (typing) maxOf(ime, with(density) { WindowInsets.navigationBars.getBottom(this).toDp().value }) + KEY_ROW_HEIGHT else 0f
        // The system hides the keyboard on its own, for example with the back gesture.
        var shown by remember { mutableStateOf(false) }
        LaunchedEffect(ime > 0, typing) {
            if (ime > 0) shown = typing
            else if (shown) {
                shown = false
                if (typing) closeKeyboard()
            }
        }
        val width = maxWidth.value
        val height = maxHeight.value
        SideEffect {
            stage.setInsets(if (phone && !tv && !typing) safe.copy(bottom = safe.bottom + NAV_BAR) else safe, below.toDouble())
            fan.area = Rect(safe.left.toFloat(), safe.top.toFloat(), width - safe.right.toFloat(), height - maxOf(safe.bottom.toFloat(), below))
        }
        LaunchedEffect(width, height) { fan.close() }
        AndroidView({ stage }, Modifier.fillMaxSize().testTag("stage")) {
            val edge = (32 * density.density).toInt()
            val w = (width * density.density).toInt()
            val h = (height * density.density).toInt()
            // The sweep that opens the fan starts where the system expects its back gesture.
            ViewCompat.setSystemGestureExclusionRects(it, if (covered) emptyList() else listOf(Area(0, 0, edge, h), Area(w - edge, 0, w, h)))
        }
        if (pads != null && arrived && !covered && !drawing && !typing) PadLayer(pads, session.input, stage, prefs.speed)
        padding?.let { PadEditor(model, it) { padding = null; stage.requestFocus() } }
        AndroidView({ field }, Modifier.size(1.dp).offset(x = (-10).dp))

        Column(Modifier.windowInsetsPadding(WindowInsets.displayCutout)) {
            Chips(model, state)
            if (arrived) DeskHint(model, state)
        }
        if (drawing) Whiteboard(stage, session::makePen, Modifier.align(Alignment.BottomCenter).windowInsetsPadding(WindowInsets.safeDrawing.only(WindowInsetsSides.Bottom + WindowInsetsSides.Horizontal))) { drawing = false }
        if (typing) KeyRow(sticky, { session.input.press(it, sticky) }, ::closeKeyboard, Modifier.align(Alignment.BottomCenter).padding(bottom = (below - KEY_ROW_HEIGHT).dp))
        if (remote && otherTv && !tv && arrived && !covered && !typing && state.permissions.input) TvPad(session::nav, Modifier.align(Alignment.BottomCenter).padding(bottom = (safe.bottom + NAV_BAR + 8).dp))
        if (phone && !tv && arrived && !typing && !lost && state.permissions.input) {
            Row(Modifier.align(Alignment.BottomCenter).padding(bottom = safe.bottom.dp).height(NAV_BAR.dp), Arrangement.spacedBy(20.dp), Alignment.CenterVertically) {
                for ((icon, label, key) in listOfNotNull(Triple(Icons.BACK, t("返回"), NavKey.BACK), Triple(Icons.HOME, t("主畫面"), NavKey.HOME), Triple(Icons.RECENTS, t("最近使用"), NavKey.RECENTS).takeIf { !otherTv }))
                    IconButton(icon, label, { session.nav(key) }, tint = Color.White)
                if (otherTv) IconButton(Icons.REMOTE, t("遙控器"), { remote = !remote }, Modifier.testTag("tv-remote"), if (remote) paper.accent else Color.White)
            }
        }
        if (!covered && !drawing) {
            val several = state.displays.size > 1
            Fan(
                fan,
                if (tv && phone) listOf(
                    LeafContent(Leaf.BACK, Icons.BACK, t("返回")),
                    LeafContent(Leaf.HOME, Icons.HOME, t("主畫面")),
                    LeafContent(Leaf.KEYBOARD, Icons.KEYBOARD, t("鍵盤")),
                    modeLeaf(pushing),
                    LeafContent(Leaf.DISCONNECT, Icons.EXIT, t("中斷連線")),
                ) else listOf(
                    LeafContent(Leaf.KEYBOARD, Icons.KEYBOARD, t("鍵盤")),
                    if (phone) LeafContent(Leaf.CLIPBOARD, Icons.CLIPBOARD, t("剪貼簿")) else if (tv) modeLeaf(pushing) else LeafContent(Leaf.MODE, if (prefs.mode == PointerMode.TOUCH) Icons.TOUCH else Icons.MOUSE, t("輸入模式"), if (prefs.mode == PointerMode.TOUCH) t("觸控") else t("滑鼠")),
                    if (several) LeafContent(Leaf.DISPLAY, Icons.DISPLAY, t("螢幕"), "${state.displays.indexOfFirst { it.id == state.activeDisplayId } + 1}／${state.displays.size}", if (tv) emptyList() else state.displays.mapIndexed { i, d ->
                        Twig("${i + 1}", d.name.ifEmpty { t("螢幕 {n}", "n" to i + 1) }, d.id == state.activeDisplayId) {
                            fan.close()
                            session.setDisplay(d.id)
                        }
                    }) else LeafContent(Leaf.QUALITY, Icons.QUALITY, t("畫質")),
                    if (phone) LeafContent(Leaf.NOTIFICATIONS, Icons.BELL, t("通知")) else LeafContent(Leaf.ACTIONS, Icons.BOLT, t("動作")),
                    LeafContent(Leaf.DISCONNECT, Icons.EXIT, t("中斷連線")),
                ),
                state.unread, { openFan() }, { openPanel(PanelPage.MAIN) }, !tv && (prefs.ball || pads != null),
            ) { leaf ->
                when (leaf) {
                    Leaf.BACK -> session.nav(NavKey.BACK)
                    Leaf.HOME -> session.nav(NavKey.HOME)
                    Leaf.KEYBOARD -> {
                        fan.close()
                        if (typing) closeKeyboard() else openKeyboard()
                    }
                    // The leaf turns over and the fan stays, to show what was chosen.
                    Leaf.MODE -> if (tv) pushing = !pushing else {
                        val next = if (prefs.mode == PointerMode.TOUCH) PointerMode.TRACKPAD else PointerMode.TOUCH
                        model.store.setPrefs { copy(mode = next) }
                        session.toast(if (next == PointerMode.TOUCH) t("觸控模式：點哪裡就按哪裡") else t("滑鼠模式"), key = "mode")
                    }
                    Leaf.DISPLAY -> openPanel(PanelPage.DISPLAY)
                    Leaf.QUALITY -> openPanel(PanelPage.QUALITY)
                    Leaf.CLIPBOARD -> if (state.permissions.clipboard) openPanel(PanelPage.CLIPBOARD) else session.toast(t("遠端裝置沒有開放"))
                    Leaf.NOTIFICATIONS -> {
                        fan.close()
                        session.nav(NavKey.NOTIFICATIONS)
                    }
                    Leaf.ACTIONS -> openPanel(PanelPage.ACTIONS)
                    Leaf.DISCONNECT -> {
                        fan.close()
                        session.disconnect()
                    }
                }
            }
        }
    }
    panel?.let { page ->
        PanelSheet(
            model, state, page, pickers, onPage = { panel = it }, onClose = { panel = null; stage.requestFocus() },
            onKeyboard = { panel = null; openKeyboard() }, onDraw = { panel = null; drawing = true }, onHelp = { panel = null; help = true }, onPads = { panel = null; padding = it },
        )
    }
    if (help) HelpSheet(model, { help = false }) {
        help = false
        tutorial = true
    }
    if (tutorial && arrived && !lost) TutorialScreen(model) {
        model.store.setPrefs { copy(helpSeen = true) }
        tutorial = false
        stage.requestFocus()
    }
    if (lost) Reconnecting(model, state)
}

/** What the arrow keys of the remote control are. */
private fun modeLeaf(pushing: Boolean) = LeafContent(Leaf.MODE, if (pushing) Icons.MOUSE else Icons.GAMEPAD, t("遙控器"), if (pushing) t("游標") else t("方向鍵"))

private val ARROW_KEYS = mapOf(
    KeyEvent.KEYCODE_DPAD_UP to NavKey.UP, KeyEvent.KEYCODE_DPAD_DOWN to NavKey.DOWN, KeyEvent.KEYCODE_DPAD_LEFT to NavKey.LEFT,
    KeyEvent.KEYCODE_DPAD_RIGHT to NavKey.RIGHT, KeyEvent.KEYCODE_DPAD_CENTER to NavKey.OK,
)

/** Kept here rather than in the pages, which may be gone when the user comes back with something. */
@Composable
private fun rememberPickers(model: AppModel): Pickers {
    fun picked(uris: List<Uri>) {
        model.onPicked?.takeIf { uris.isNotEmpty() }?.invoke(uris)
        model.onPicked = null
    }
    val files = rememberLauncherForActivityResult(OpenMultipleDocuments()) { picked(it) }
    val tree = rememberLauncherForActivityResult(OpenDocumentTree()) { picked(listOfNotNull(it)) }
    return remember {
        Pickers(
            files = { done ->
                model.onPicked = done
                files.launch(arrayOf("*/*"))
            },
            folder = { done ->
                model.onPicked = { done(it[0]) }
                tree.launch(null)
            },
        )
    }
}
