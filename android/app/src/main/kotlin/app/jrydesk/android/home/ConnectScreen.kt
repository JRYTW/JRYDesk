package app.jrydesk.android.home

import app.jrydesk.android.ui.takesFocus
import androidx.activity.compose.BackHandler
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.BoxWithConstraints
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.safeDrawingPadding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.foundation.verticalScroll
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.alpha
import androidx.compose.ui.draw.blur
import androidx.compose.ui.focus.FocusRequester
import androidx.compose.ui.focus.focusRequester
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.input.ImeAction
import androidx.compose.ui.text.input.KeyboardCapitalization
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.text.input.PasswordVisualTransformation
import androidx.compose.ui.text.input.VisualTransformation
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.min
import androidx.compose.ui.unit.sp
import app.jrydesk.android.AppModel
import app.jrydesk.android.StatusBar
import app.jrydesk.android.app
import app.jrydesk.android.settings.AccountSheet
import app.jrydesk.android.ui.BusyLine
import app.jrydesk.android.ui.Check
import app.jrydesk.android.ui.Cover
import app.jrydesk.android.ui.Field
import app.jrydesk.android.ui.IconButton
import app.jrydesk.android.ui.Icons
import app.jrydesk.android.ui.Kind
import app.jrydesk.android.ui.Labelled
import app.jrydesk.android.ui.Link
import app.jrydesk.android.ui.Muted
import app.jrydesk.android.ui.Notice
import app.jrydesk.android.ui.PaperButton
import app.jrydesk.android.ui.Txt
import app.jrydesk.android.ui.paper
import app.jrydesk.android.ui.rememberCountdown
import app.jrydesk.android.ui.standsUp
import app.jrydesk.core.AuthMethod
import app.jrydesk.core.FailureCode
import app.jrydesk.core.FailureText
import app.jrydesk.core.HostId
import app.jrydesk.core.Phase
import app.jrydesk.core.SessionState
import app.jrydesk.core.t
import kotlin.math.max

/** The PC does not answer, so it may be asleep. */
private val WAKEABLE = setOf(
    FailureCode.SIGNAL_HOST_OFFLINE, FailureCode.NO_RESPONSE, FailureCode.END_HOST_LEFT, FailureCode.END_TIMEOUT, FailureCode.CONNECTION_LOST, FailureCode.WAKE_FAILED,
)

/** Everything between choosing a computer and seeing its screen, over the desktop background of the computer. */
@Composable
fun ConnectScreen(model: AppModel, state: SessionState) {
    val covers by model.store.covers.collectAsState()
    var licence by rememberSaveable { mutableStateOf(false) }
    BackHandler { model.session.disconnect() }
    StatusBar(onPaper = false)
    Box(Modifier.fillMaxSize().background(paper.stage)) {
        Cover(state.hostId, covers[state.hostId], Modifier.fillMaxSize().blur(24.dp), soft = true)
        Box(Modifier.fillMaxSize().background(Color.Black.copy(alpha = 0.4f)))
        BoxWithConstraints(Modifier.fillMaxSize().safeDrawingPadding()) {
            Column(
                Modifier.fillMaxWidth().verticalScroll(rememberScrollState()).heightIn(min = maxHeight).padding(horizontal = 20.dp, vertical = 60.dp),
                Arrangement.Center, Alignment.CenterHorizontally,
            ) { Card(model, state) { licence = true } }
            IconButton(Icons.CLOSE, if (state.phase == Phase.ENDED) t("回首頁") else t("取消"), model.session::disconnect, Modifier.padding(6.dp).testTag("connect-back"), Color.White)
        }
        if (licence) AccountSheet(model) { licence = false }
    }
}

@Composable
private fun Card(model: AppModel, state: SessionState, onLicence: () -> Unit) =
        Column(Modifier.widthIn(max = 420.dp).fillMaxWidth().standsUp().paper(paper.surface, 24f, 1f).padding(20.dp).takesFocus(state.phase), Arrangement.spacedBy(14.dp), Alignment.CenterHorizontally) {
            Column(horizontalAlignment = Alignment.CenterHorizontally) {
                Txt(state.hostName.ifEmpty { t("Windows 電腦") }, Modifier.semantics { heading() }, 20.sp, FontWeight.SemiBold, align = TextAlign.Center)
                Muted(HostId.format(state.hostId))
            }
            when (state.phase) {
                Phase.CONNECTING -> BusyLine(t("正在尋找電腦…"))
                Phase.VERIFYING -> BusyLine(t("正在驗證身分…"))
                Phase.STARTING -> BusyLine(t("正在建立畫面…"))
                Phase.AUTH -> PasswordForm(model, state)
                Phase.CODE -> CodeForm(model, state)
                Phase.WAKING -> BusyLine(t("正在喚醒電腦…（{n} 秒）", "n" to rememberCountdown(state.wakeUntil)))
                Phase.PENDING -> BusyLine(t("請在電腦上按「接受」"))
                Phase.ENDED -> state.error?.let { Ended(model, state, it, onLicence) }
                Phase.IDLE, Phase.CONNECTED, Phase.RECONNECTING -> Unit
            }
        }

@Composable
private fun Ended(model: AppModel, state: SessionState, error: FailureCode, onLicence: () -> Unit) {
    val wake = error in WAKEABLE && model.wakeable(state.hostId) != null
    val account by model.account.state.collectAsState()
    // Nothing went wrong when the time of the plan is over.
    val over = error == FailureCode.BYE_TIME_LIMIT || error == FailureCode.BYE_GUEST_LIMIT
    val out = account.out && error.refused
    if (out) {
        Notice(t("尚未登入"), Modifier.testTag("failure"), t("兩台裝置都要登入 JRYDesk，才能互相連線。") + "\nPD-911", danger = false)
        PaperButton(t("登入"), onLicence, Modifier.testTag("sign-in-first"), Kind.MAIN)
    } else Notice(error.title, Modifier.testTag("failure"), listOf(error.note, error.hint).filter { it.isNotEmpty() }.joinToString("\n"), danger = !over)
    if (wake && !out) PaperButton(if (error == FailureCode.WAKE_FAILED) t("再喚醒一次") else t("喚醒這台電腦"), { model.wake(state.hostId) }, kind = Kind.MAIN, icon = Icons.POWER)
    PaperButton(t("重新連線"), model.session::retry, Modifier.testTag("retry"), if (wake || out) Kind.PLAIN else Kind.MAIN)
    if (over && account.visible) PaperButton(t("輸入授權碼"), onLicence, Modifier.testTag("enter-licence"))
}

@Composable
private fun PasswordForm(model: AppModel, state: SessionState) {
    // Not saved with the activity: a password does not belong in what the system keeps.
    var password by remember { mutableStateOf("") }
    var trust by rememberSaveable { mutableStateOf(false) }
    var visible by remember { mutableStateOf(false) }
    val field = remember { FocusRequester() }
    val wait = rememberCountdown(state.lockedUntil)
    val promptWait = rememberCountdown(state.promptBlockedUntil)
    val byPassword = AuthMethod.PASSWORD in state.methods
    val byPrompt = AuthMethod.PROMPT in state.methods
    fun submit() {
        when {
            wait > 0 -> Unit
            password.isEmpty() -> field.requestFocus()
            else -> model.session.submitPassword(password, trust)
        }
    }
    state.error?.let {
        Notice(it.title, Modifier.testTag("login-error"), if (it == FailureCode.AUTH_LOCKED) if (wait > 0) t("請在 {time}後再試。", "time" to clock(wait)) else t("現在可以再試一次。") else it.hint)
    }
    if (byPassword) {
        Labelled(t("密碼")) {
            Field(
                password, { password = it }, t("密碼"), Modifier.focusRequester(field), "",
                KeyboardOptions(KeyboardCapitalization.None, autoCorrectEnabled = false, KeyboardType.Password, ImeAction.Go), ::submit, 256,
                hide = if (visible) VisualTransformation.None else PasswordVisualTransformation(), tag = "password",
            ) { IconButton(if (visible) Icons.EYE_OFF else Icons.EYE, if (visible) t("隱藏密碼") else t("顯示密碼"), { visible = !visible }) }
        }
        Check(trust, { trust = it }, t("信任此裝置"), tag = "trust")
        PaperButton(if (wait > 0) t("{time}後可再試", "time" to clock(wait)) else t("連線"), ::submit, Modifier.testTag("login"), Kind.MAIN, enabled = wait == 0)
    }
    // A locked host refuses tokens as well, but they are still good afterwards.
    if (state.error == FailureCode.AUTH_LOCKED && model.store.remembers(state.hostId)) {
        PaperButton(t("使用先前的登入"), model.session::retry, enabled = wait == 0)
    }
    if (byPrompt) {
        PaperButton(
            if (promptWait > 0) t("{time}後可再請求", "time" to clock(promptWait)) else t("請對方按接受"),
            model.session::requestAccept, Modifier.testTag("prompt"), if (byPassword) Kind.PLAIN else Kind.MAIN, promptWait == 0,
        )
    }
    if (!byPassword && !byPrompt) Muted(FailureText(t("電腦目前不接受連線"), 205).line, size = 15.sp)
}

/** Second step of the login. The PC has proved by now that it knows the password. */
@Composable
private fun CodeForm(model: AppModel, state: SessionState) {
    var code by remember { mutableStateOf("") }
    var recovery by rememberSaveable { mutableStateOf(false) }
    val field = remember { FocusRequester() }
    LaunchedEffect(recovery) { field.requestFocus() }
    fun submit() {
        if (code.isBlank()) field.requestFocus() else model.session.submitCode(code)
    }
    state.error?.let { Notice(it.title, Modifier.testTag("login-error"), it.hint) }
    Labelled(if (recovery) t("復原碼") else t("兩步驟驗證碼")) {
        Field(
            code,
            {
                code = it
                // The fields of six digits that people know send themselves.
                if (!recovery && SIX_DIGITS.matches(it.filterNot { c -> c == ' ' || c == '-' })) model.session.submitCode(it)
            },
            if (recovery) t("復原碼") else t("兩步驟驗證碼"), Modifier.focusRequester(field), if (recovery) "XXXX-XXXX" else t("6 位數字"),
            if (recovery) KeyboardOptions(KeyboardCapitalization.Characters, autoCorrectEnabled = false, KeyboardType.Ascii, ImeAction.Go) else KeyboardOptions(keyboardType = KeyboardType.Number, imeAction = ImeAction.Go),
            ::submit, 20, style = TextStyle(fontSize = 24.sp, fontWeight = FontWeight.Bold, letterSpacing = 3.sp, fontFeatureSettings = "tnum"), tag = "code",
        )
    }
    PaperButton(t("繼續"), ::submit, Modifier.testTag("submit-code"), Kind.MAIN)
    Link(if (recovery) t("改用驗證器 App") else t("使用復原碼"), {
        recovery = !recovery
        code = ""
    })
}

private val SIX_DIGITS = Regex("\\d{6}")

private fun clock(s: Int) = if (s >= 60) t("{m} 分 {s} 秒", "m" to s / 60, "s" to (s % 60).toString().padStart(2, '0')) else t("{n} 秒", "n" to s)
