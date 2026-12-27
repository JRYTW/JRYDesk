package app.jrydesk.android.settings

import android.graphics.BitmapFactory
import android.util.Base64
import androidx.compose.foundation.Canvas
import androidx.compose.foundation.Image
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.asImageBitmap
import androidx.compose.ui.graphics.drawscope.scale
import androidx.compose.ui.graphics.vector.PathParser
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.clearAndSetSemantics
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.input.ImeAction
import androidx.compose.ui.text.input.KeyboardCapitalization
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import app.jrydesk.android.AppModel
import app.jrydesk.android.ui.Field
import app.jrydesk.android.ui.Icon
import app.jrydesk.android.ui.Icons
import app.jrydesk.android.ui.Kind
import app.jrydesk.android.ui.Labelled
import app.jrydesk.android.ui.Link
import app.jrydesk.android.ui.Muted
import app.jrydesk.android.ui.Notice
import app.jrydesk.android.ui.PaperButton
import app.jrydesk.android.ui.Section
import app.jrydesk.android.ui.Sheet
import app.jrydesk.android.ui.Txt
import app.jrydesk.android.ui.dateText
import app.jrydesk.android.ui.paper
import app.jrydesk.android.ui.rememberConfirm
import app.jrydesk.core.AccountCenter
import app.jrydesk.core.AccountDevice
import app.jrydesk.core.AccountState
import app.jrydesk.core.DeviceKind
import app.jrydesk.core.LicenceCode
import app.jrydesk.core.Me
import app.jrydesk.core.Plan
import app.jrydesk.core.t

private fun planLine(plan: Plan, until: Long?) = if (until == null) plan.title else t("{plan}，到 {date}", "plan" to plan.title, "date" to dateText(until))
private val Me.Account.shown get() = name.ifEmpty { email }

/** The way in on the first page. */
@Composable
fun AccountEntry(state: AccountState, onClick: () -> Unit) {
    val me = state.me
    val name = me?.account?.shown ?: if (me?.licence != null) t("授權碼") else t("未登入")
    Row(
        Modifier.clip(CircleShape).clickable(onClickLabel = t("帳戶"), role = Role.Button, onClick = onClick).testTag("account")
            .heightIn(min = 48.dp).widthIn(max = 168.dp).padding(start = 4.dp, end = 10.dp),
        Arrangement.spacedBy(8.dp), Alignment.CenterVertically,
    ) {
        Avatar(me?.account, 32.dp)
        Column(Modifier.weight(1f, fill = false)) {
            Txt(name, size = 14.sp, weight = FontWeight.SemiBold, maxLines = 1)
            if (me != null) PlanBadge(me.plan)
        }
    }
}

/** The picture of an account, else its first letter; a figure for nobody. */
@Composable
private fun Avatar(who: Me.Account?, size: Dp) = Box(Modifier.size(size).clip(CircleShape).background(paper.tonal).clearAndSetSemantics {}, Alignment.Center) {
    val picture = remember(who?.picture) {
        try {
            who?.picture?.substringAfter(',', "")?.takeIf { it.isNotEmpty() }?.let { Base64.decode(it, Base64.DEFAULT) }?.let { BitmapFactory.decodeByteArray(it, 0, it.size) }?.asImageBitmap()
        } catch (_: IllegalArgumentException) {
            null
        }
    }
    val letter = who?.shown?.trim()?.let { if (it.isEmpty()) null else String(Character.toChars(it.codePointAt(0))).uppercase() }
    when {
        picture != null -> Image(picture, null, Modifier.fillMaxSize(), contentScale = ContentScale.Crop)
        letter != null -> Txt(letter, size = (size.value * 0.42f).sp, weight = FontWeight.SemiBold)
        else -> Icon(Icons.PERSON, size = size * 0.62f, tint = paper.muted)
    }
}

/** Who is signed in here, and which 方案 that gives. */
@Composable
fun AccountSheet(model: AppModel, onClose: () -> Unit) = Sheet(t("帳戶"), onClose, tall = true) {
    val account = model.account
    val state by account.state.collectAsState()
    val context = LocalContext.current
    val who = state.me?.account
    val returned by model.returned.collectAsState()
    LaunchedEffect(returned) { model.returned.value = false }
    DisposableEffect(Unit) { onDispose { account.clearError() } }
    Column(Modifier.testTag("account-page"), Arrangement.spacedBy(20.dp)) {
        state.error?.let { Notice(it.text.title, Modifier.testTag("account-error"), it.text.hint) }
        Row(Modifier.fillMaxWidth(), Arrangement.spacedBy(14.dp), Alignment.CenterVertically) {
            Avatar(who, 52.dp)
            Column(Modifier.weight(1f).semantics(mergeDescendants = true) {}) {
                Txt(who?.shown ?: t("未登入"), size = 18.sp, weight = FontWeight.SemiBold, maxLines = 2)
                if (who != null && who.name.isNotEmpty()) Txt(who.email, size = 13.sp, color = paper.muted, maxLines = 2)
            }
            if (who != null) Link(t("登出"), account::signOut, Modifier.testTag("sign-out"), enabled = !state.busy)
        }
        state.me?.let { MemberCard(it, who?.shown ?: "") }
        if (who == null && state.info?.signIn == true) GoogleButton(!state.busy) { model.signIn(context) }
        val licence = state.me?.licence
        if (licence != null) LicenceRow(licence, state.busy, account::removeLicence) else LicenceField(state.busy, account::enterLicence)
        if (who != null) {
            Devices(account, state, who.id)
            Erase(state.busy, account::deleteAccount)
        }
    }
}

@Composable
private fun LicenceRow(licence: Me.Licence, busy: Boolean, onRemove: () -> Unit) = Section {
    val remove = rememberConfirm(onRemove)
    Row(Modifier.fillMaxWidth().heightIn(min = 58.dp).padding(start = 16.dp, end = 6.dp), verticalAlignment = Alignment.CenterVertically) {
        Column(Modifier.weight(1f).padding(vertical = 8.dp).semantics(mergeDescendants = true) {}) {
            Txt(t("授權碼 …{end}", "end" to licence.hint), weight = FontWeight.SemiBold)
            Muted(planLine(licence.plan, licence.until), size = 13.sp)
        }
        Link(if (remove.asking) t("確定移除？") else t("移除"), remove.tap, Modifier.testTag("licence-remove"), paper.danger, !busy)
    }
}

@Composable
private fun LicenceField(busy: Boolean, onEnter: (String) -> Unit) {
    var code by rememberSaveable { mutableStateOf("") }
    fun go() {
        if (code.isNotBlank() && !busy) onEnter(code)
    }
    Labelled(t("授權碼")) {
        Field(
            code, { code = it.uppercase() }, t("授權碼"), hint = LicenceCode.format("X".repeat(20)),
            options = KeyboardOptions(KeyboardCapitalization.Characters, autoCorrectEnabled = false, KeyboardType.Ascii, ImeAction.Go), onDone = ::go, maxLength = 60, tag = "licence",
        )
        PaperButton(t("啟用"), ::go, Modifier.testTag("licence-go"), enabled = !busy && code.isNotBlank())
    }
}

@Composable
private fun Devices(account: AccountCenter, state: AccountState, id: String) {
    LaunchedEffect(id) { account.loadDevices() }
    val devices = state.devices.orEmpty()
    if (devices.isNotEmpty()) Section(t("裝置")) { for (d in devices) Device(d, state.busy) { account.removeDevice(d.id) } }
}

@Composable
private fun Device(d: AccountDevice, busy: Boolean, onRemove: () -> Unit) {
    val remove = rememberConfirm(onRemove)
    Row(Modifier.fillMaxWidth().heightIn(min = 58.dp).padding(start = 16.dp, end = 6.dp).testTag("device"), Arrangement.spacedBy(14.dp), Alignment.CenterVertically) {
        Icon(if (d.kind == DeviceKind.WINDOWS || d.kind == DeviceKind.WEB) Icons.DISPLAY else Icons.PHONE, size = 22.dp, tint = paper.accent)
        Column(Modifier.weight(1f).padding(vertical = 8.dp).semantics(mergeDescendants = true) {}) {
            Txt(d.name, maxLines = 2)
            Muted(if (d.current) t("這台裝置") else if (d.online) t("上線") else t("上次使用：{date}", "date" to dateText(d.seenAt)), size = 13.sp)
        }
        if (!d.current) Link(
            if (remove.asking) t("確定登出？") else t("登出"), remove.tap,
            Modifier.semantics { contentDescription = t("登出 {name}", "name" to d.name) }, paper.danger, !busy,
        )
    }
}

@Composable
private fun Erase(busy: Boolean, onErase: () -> Unit) {
    var asking by remember { mutableStateOf(false) }
    if (!asking) return Link(t("刪除帳戶"), { asking = true }, Modifier.testTag("account-delete"), paper.danger)
    Txt(t("帳戶、裝置和同步的電腦清單會從伺服器刪除，無法復原。"), size = 15.sp)
    Row(horizontalArrangement = Arrangement.spacedBy(12.dp)) {
        PaperButton(t("取消"), { asking = false }, Modifier.weight(1f))
        PaperButton(t("刪除帳戶"), {
            asking = false
            onErase()
        }, Modifier.weight(1f).testTag("account-delete-go"), Kind.STOP, !busy)
    }
}

/** Google wants its sign next to its name. */
@Composable
private fun GoogleButton(enabled: Boolean, onClick: () -> Unit) = Box(contentAlignment = Alignment.CenterStart) {
    PaperButton(t("使用 Google 登入"), onClick, Modifier.testTag("sign-in"), Kind.PLAIN, enabled)
    Canvas(Modifier.padding(start = 18.dp).size(20.dp)) {
        scale(size.width / 48, Offset.Zero) { for ((path, color) in MARK) drawPath(path, Color(color)) }
    }
}

private val MARK by lazy {
    listOf(
        "M24 9.500c3.540 0 6.710 1.220 9.210 3.600l6.850-6.850C35.900 2.380 30.470 0 24 0 14.620 0 6.510 5.380 2.560 13.220l7.980 6.190C12.430 13.720 17.740 9.500 24 9.500z" to 0xFFEA4335,
        "M46.980 24.550c0-1.570-.15-3.090-.38-4.550H24v9.020h12.940c-.58 2.960-2.260 5.480-4.780 7.180l7.730 6c4.510-4.180 7.090-10.360 7.090-17.650z" to 0xFF4285F4,
        "M10.530 28.590c-.48-1.450-.76-2.990-.76-4.590s.27-3.140.76-4.590l-7.980-6.190C.92 16.460 0 20.120 0 24c0 3.880.92 7.540 2.560 10.780l7.970-6.190z" to 0xFFFBBC05,
        "M24 48c6.480 0 11.930-2.130 15.890-5.810l-7.730-6c-2.150 1.450-4.920 2.300-8.160 2.300-6.260 0-11.570-4.220-13.470-9.910l-7.980 6.190C6.510 42.620 14.620 48 24 48z" to 0xFF34A853,
    ).map { (d, color) -> PathParser().parsePathString(d).toPath() to color }
}
