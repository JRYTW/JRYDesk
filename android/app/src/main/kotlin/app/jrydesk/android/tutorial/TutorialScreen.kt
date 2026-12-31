package app.jrydesk.android.tutorial

import android.graphics.Rect as Area
import android.view.HapticFeedbackConstants
import androidx.activity.compose.BackHandler
import androidx.compose.animation.core.Animatable
import androidx.compose.animation.core.spring
import androidx.compose.foundation.background
import androidx.compose.foundation.gestures.detectTapGestures
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.BoxWithConstraints
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.WindowInsets
import androidx.compose.foundation.layout.fillMaxHeight
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.safeDrawing
import androidx.compose.foundation.layout.safeDrawingPadding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.SideEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableFloatStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.alpha
import androidx.compose.ui.geometry.Rect
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.layout.onGloballyPositioned
import androidx.compose.ui.layout.positionInRoot
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.platform.LocalLayoutDirection
import androidx.compose.ui.platform.LocalView
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.LiveRegionMode
import androidx.compose.ui.semantics.clearAndSetSemantics
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.liveRegion
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.compose.ui.viewinterop.AndroidView
import androidx.core.view.ViewCompat
import app.jrydesk.android.AppModel
import app.jrydesk.android.StatusBar
import app.jrydesk.android.app
import app.jrydesk.android.remote.Fan
import app.jrydesk.android.remote.FanState
import app.jrydesk.android.remote.Leaf
import app.jrydesk.android.remote.LeafContent
import app.jrydesk.android.ui.Icon
import app.jrydesk.android.ui.Icons
import app.jrydesk.android.ui.Kind
import app.jrydesk.android.ui.Link
import app.jrydesk.android.ui.LocalStill
import app.jrydesk.android.ui.Muted
import app.jrydesk.android.ui.PaperButton
import app.jrydesk.android.ui.PaperCard
import app.jrydesk.android.ui.Txt
import app.jrydesk.android.ui.color
import app.jrydesk.android.ui.paper
import app.jrydesk.core.PointerMode
import app.jrydesk.core.PracticeDesk.Step
import app.jrydesk.core.t
import kotlin.math.max
import kotlinx.coroutines.delay

private class Words(val title: String, val text: String, val missed: String = "")

private fun words(step: Step, touch: Boolean) = when (step) {
    Step.MOVE -> Words(
        t("移動游標"),
        if (touch) t("單指滑動，把游標移到「相片」。") else t("畫面就是觸控板。單指滑動，把游標移到「相片」。"),
    )
    Step.TAP -> Words(
        t("點一下是左鍵"), if (touch) t("直接點「相片」資料夾，把它打開。") else t("點一下畫面任何地方，打開它。"), t("差一點。先讓游標停在資料夾上。"),
    )
    Step.DRAG -> Words(
        t("拖曳"), if (touch) t("點一下標題列，馬上再按住並滑動。") else t("點一下，馬上再按住並滑動。"), t("請從標題列開始拖。"),
    )
    Step.RIGHT_CLICK -> Words(t("長按是右鍵"), t("按住不動，出現右鍵選單。"))
    Step.ZOOM -> Words(t("縮放畫面"), t("張開放大，一起移動就平移。"))
    Step.SCROLL -> Words(t("三指捲動"), t("三指往上滑，看後面的相片。"))
    Step.MENU -> Words(t("叫出選單"), t("從左右邊緣往內滑，不放手滑到要的功能再放開。也可以點浮球。"))
}

/** Shows each gesture with a paper hand, and lets the reader do it on a paper desktop until it is right. */
@Composable
fun TutorialScreen(model: AppModel, onClose: () -> Unit) {
    val context = LocalContext.current
    val density = LocalDensity.current
    val still = LocalStill.current
    val view = LocalView.current
    val prefs = remember { model.store.prefs.value }
    val stage = remember { PracticeStage(context, prefs.mode, prefs.speed, still) }
    val fan = remember { FanState() }
    var step by rememberSaveable { mutableStateOf(Step.MOVE) }
    var stamped by remember { mutableStateOf(emptySet<Step>()) }
    var showing by remember { mutableStateOf(false) }
    var missed by remember { mutableStateOf(false) }
    /** The stamp is on the stage. */
    var justDone by remember { mutableStateOf(false) }
    var finished by rememberSaveable { mutableStateOf(false) }
    var stageTop by remember { mutableFloatStateOf(0f) }
    var stageLeft by remember { mutableFloatStateOf(0f) }

    fun turn(by: Int) {
        justDone = false
        val next = Step.entries.getOrNull(step.ordinal + by)
        if (next != null) step = next else if (by > 0) finished = true
    }

    fun openFan(right: Boolean? = null, y: Float? = null) {
        stage.takeOver()
        fan.open(5, right ?: fan.right, y ?: fan.home.y)
        stage.desk.menuOpened()
    }
    DisposableEffect(stage) {
        stage.onShowing = { showing = it }
        stage.onMissed = { missed = it }
        stage.onDone = {
            stamped = stamped + it
            justDone = true
            view.performHapticFeedback(HapticFeedbackConstants.VIRTUAL_KEY)
        }
        onDispose { stage.shutDown() }
    }
    LaunchedEffect(step) {
        fan.close()
        missed = false
        stage.fingers.edge = if (step == Step.MENU) fan.edge({ stageLeft to stageTop }) { right, y -> openFan(right, y) } else null
        stage.begin(step)
    }
    LaunchedEffect(justDone) {
        if (!justDone) return@LaunchedEffect
        // Time to go on to a leaf with the finger that opened the fan.
        delay(if (step == Step.MENU) 3500 else 1500)
        turn(1)
    }
    BackHandler { if (fan.isOpen) fan.close() else onClose() }
    StatusBar(onPaper = true)

    val progress = @Composable { Progress(step, stamped, onClose) }
    val card = @Composable { StepCard(words(step, prefs.mode == PointerMode.TOUCH), missed, showing) }
    val practice = @Composable { modifier: Modifier ->
        Box(modifier, Alignment.Center) {
            AndroidView(
                { stage }, Modifier.fillMaxSize().testTag("practice").onGloballyPositioned {
                    stageLeft = it.positionInRoot().x / density.density
                    stageTop = it.positionInRoot().y / density.density
                },
            ) {
                // The system leaves an app only a part of its edges, so it has to be the right one.
                val half = (100 * density.density).toInt()
                val middle = (it.height * 0.4f).toInt()
                val edge = (32 * density.density).toInt()
                val rects = if (step == Step.MENU) listOf(Area(0, middle - half, edge, middle + half), Area(it.width - edge, middle - half, it.width, middle + half)) else emptyList()
                ViewCompat.setSystemGestureExclusionRects(it, rects)
            }
            if (justDone) Stamp()
        }
    }
    val buttons = @Composable {
        Row(horizontalArrangement = Arrangement.spacedBy(10.dp)) {
            PaperCard({ turn(-1) }, Modifier.semantics { contentDescription = t("上一步") }, if (step == Step.MOVE) paper.raise else paper.surface, 13f, step != Step.MOVE) {
                Box(Modifier.size(50.dp), Alignment.Center) { Icon(Icons.BACK, tint = if (step == Step.MOVE) paper.muted else paper.ink) }
            }
            PaperButton(t("看示範"), stage::startShow, Modifier.weight(1f), enabled = !showing)
            PaperButton(if (step in stamped) t("下一步") else t("略過這步"), { turn(1) }, Modifier.weight(1f).testTag("tutorial-next"), Kind.GO)
        }
    }

    BoxWithConstraints(Modifier.fillMaxSize().background(paper.background).pointerInput(Unit) { detectTapGestures {} }.testTag("tutorial")) {
        val side = maxWidth > maxHeight
        when {
            finished -> Ending(onClose)
            side -> Row(Modifier.fillMaxSize().safeDrawingPadding().padding(start = 12.dp, top = 12.dp, bottom = 12.dp), Arrangement.spacedBy(14.dp)) {
                Column(Modifier.width(290.dp).fillMaxHeight(), Arrangement.spacedBy(10.dp)) {
                    progress()
                    Box(Modifier.weight(1f).verticalScroll(rememberScrollState())) { card() }
                    buttons()
                }
                practice(Modifier.weight(1f).fillMaxHeight())
            }
            else -> Column(Modifier.align(Alignment.Center).widthIn(max = 760.dp).fillMaxSize().safeDrawingPadding(), Arrangement.spacedBy(14.dp)) {
                Box(Modifier.padding(horizontal = 20.dp)) { progress() }
                Box(Modifier.padding(horizontal = 20.dp)) { card() }
                practice(Modifier.weight(1f).fillMaxWidth())
                Box(Modifier.padding(start = 20.dp, end = 20.dp, bottom = 12.dp)) { buttons() }
            }
        }
        val safe = WindowInsets.safeDrawing
        val dir = LocalLayoutDirection.current
        val area = with(density) {
            // Above the buttons at the lower edge.
            Rect(
                safe.getLeft(this, dir).toDp().value, safe.getTop(this).toDp().value,
                maxWidth.value - safe.getRight(this, dir).toDp().value, maxHeight.value - safe.getBottom(this).toDp().value - if (side) 0 else 80,
            )
        }
        SideEffect { fan.area = area }
        LaunchedEffect(maxWidth, maxHeight) { fan.close() }
        if (step == Step.MENU && !finished) {
            Fan(
                fan,
                listOf(
                    LeafContent(Leaf.KEYBOARD, Icons.KEYBOARD, t("鍵盤")), LeafContent(Leaf.MODE, Icons.MOUSE, t("輸入模式")), LeafContent(Leaf.DISPLAY, Icons.DISPLAY, t("螢幕")),
                    LeafContent(Leaf.ACTIONS, Icons.BOLT, t("動作")), LeafContent(Leaf.DISCONNECT, Icons.EXIT, t("中斷連線")),
                ),
                0, { openFan() }, {}, onPick = { fan.close() },
            )
        }
    }
}

@Composable
private fun Progress(step: Step, stamped: Set<Step>, onClose: () -> Unit) = Row(
    Modifier.semantics { contentDescription = t("第 {n} 步，共 {total} 步", "n" to step.ordinal + 1, "total" to Step.entries.size) }, horizontalArrangement = Arrangement.spacedBy(7.dp), verticalAlignment = Alignment.CenterVertically) {
    for (s in Step.entries) {
        val done = s in stamped
        val now = s == step
        Box(
            Modifier.size(if (now) 24.dp else 18.dp).paper(if (done) paper.accent else if (now) paper.live else paper.raise, 12f).clearAndSetSemantics {},
            Alignment.Center,
        ) { if (done) Icon(Icons.CHECK, size = 13.dp, tint = paper.onAccent) }
    }
    Spacer(Modifier.weight(1f))
    Link(t("跳過"), onClose, Modifier.testTag("tutorial-skip"))
}

@Composable
private fun StepCard(words: Words, missed: Boolean, showing: Boolean) =
    Column(Modifier.fillMaxWidth().padding(bottom = 4.dp).paper(paper.surface, 16f).padding(16.dp).semantics { liveRegion = LiveRegionMode.Polite }, Arrangement.spacedBy(5.dp)) {
        Txt(words.title, Modifier.semantics { heading() }.testTag("tutorial-title"), 20.sp, FontWeight.ExtraBold)
        Txt(if (missed) words.missed else words.text, size = 15.sp, color = if (missed) paper.danger else paper.ink)
        Txt(if (showing) t("先看紙手示範一次…") else t("換你試試看"), size = 13.sp, weight = FontWeight.Bold, color = paper.muted)
    }

@Composable
private fun Ending(onClose: () -> Unit) = Column(
    Modifier.fillMaxSize().safeDrawingPadding().verticalScroll(rememberScrollState()).padding(28.dp), Arrangement.spacedBy(18.dp, Alignment.CenterVertically), Alignment.CenterHorizontally,
) {
    Stamp()
    Txt(t("都練習完了"), Modifier.semantics { heading() }, 22.sp, FontWeight.ExtraBold)
    Muted(t("可以在「設定」再次練習"), size = 15.sp, align = TextAlign.Center)
    PaperButton(t("開始使用"), onClose, Modifier.widthIn(max = 320.dp).testTag("tutorial-done"), Kind.MAIN)
}

@Composable
private fun Stamp() {
    val still = LocalStill.current
    val landed = remember { Animatable(if (still) 1f else 0f) }
    LaunchedEffect(Unit) { landed.animateTo(1f, spring(dampingRatio = 0.62f, stiffness = 580f)) }
    Column(
        Modifier.graphicsLayer {
            rotationZ = -9f
            scaleX = 1.9f - 0.9f * landed.value
            scaleY = scaleX
            alpha = landed.value.coerceIn(0f, 1f)
        }.size(118.dp).paper(Color(0xFF0F6A58), 59f, 1.4f).clearAndSetSemantics { contentDescription = t("做對了") },
        Arrangement.Center, Alignment.CenterHorizontally,
    ) {
        Icon(Icons.CHECK, size = 46.dp, tint = Color.White)
        Txt(t("會了"), size = 20.sp, weight = FontWeight.ExtraBold, color = Color.White)
    }
}
