package app.jrydesk.android.cast

import android.Manifest
import android.os.Build
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.contract.ActivityResultContracts.RequestPermission
import androidx.activity.result.contract.ActivityResultContracts.StartActivityForResult
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.runtime.Composable
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.lifecycle.compose.LifecycleStartEffect
import app.jrydesk.android.AppModel
import app.jrydesk.android.ui.Icon
import app.jrydesk.android.ui.Icons
import app.jrydesk.android.ui.Kind
import app.jrydesk.android.ui.Muted
import app.jrydesk.android.ui.PaperButton
import app.jrydesk.android.ui.PaperCard
import app.jrydesk.android.ui.PaperRow
import app.jrydesk.android.ui.Section
import app.jrydesk.android.ui.Sheet
import app.jrydesk.android.ui.Txt
import app.jrydesk.android.ui.paper
import app.jrydesk.core.NearDevice
import app.jrydesk.core.t

/** On the home screen. */
@Composable
fun CastCard(model: AppModel, onOpen: () -> Unit) {
    val state by model.cast.state.collectAsState()
    PaperCard(onOpen, Modifier.fillMaxWidth().testTag("cast-card")) {
        Row(Modifier.heightIn(min = 60.dp).padding(horizontal = 16.dp, vertical = 10.dp), Arrangement.spacedBy(14.dp), Alignment.CenterVertically) {
            Icon(Icons.CAST, size = 24.dp, tint = paper.accent)
            Column(Modifier.weight(1f)) {
                Txt(t("投影到電腦"), size = 15.sp, weight = FontWeight.SemiBold)
                Muted(if (state.live) t("正在投影到 {name}", "name" to state.device?.name.orEmpty()) else t("把這支手機的畫面放到電腦上"), size = 13.sp)
            }
            Icon(Icons.NEXT, size = 20.dp, tint = paper.muted)
        }
    }
}

@Composable
fun CastPage(model: AppModel, onAsk: () -> Unit, onAccount: () -> Unit, onClose: () -> Unit) = Sheet(t("投影到電腦"), onClose) {
    val state by model.cast.state.collectAsState()
    val account by model.account.state.collectAsState()
    val screen = rememberLauncherForActivityResult(StartActivityForResult()) { model.cast.begin(it.resultCode, it.data) }
    fun ask() {
        onAsk()
        screen.launch(model.cast.question())
    }
    // Without a yes there is just no sound.
    val sound = rememberLauncherForActivityResult(RequestPermission()) { ask() }
    val device = state.device
    Column(Modifier.testTag("cast-page"), Arrangement.spacedBy(18.dp)) {
        when {
            !account.member -> {
                Muted(t("把手機畫面和聲音即時投影到同一個區域網路的電腦，是會員功能。"), size = 15.sp)
                PaperButton(t("查看會員"), onAccount, Modifier.testTag("cast-plan"), Kind.MAIN)
            }
            device == null -> {
                state.problem?.let { Txt(it.text.line, Modifier.testTag("cast-problem"), 14.sp, color = paper.danger) }
                Computers(model) {
                    model.cast.connect(it) { if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) sound.launch(Manifest.permission.RECORD_AUDIO) else ask() }
                }
            }
            else -> {
                val code = state.code
                Section(device.name) {
                    Column(Modifier.fillMaxWidth().padding(16.dp), Arrangement.spacedBy(6.dp)) {
                        if (code != null) {
                            Txt(code, Modifier.fillMaxWidth().testTag("cast-code"), 44.sp, FontWeight.Bold, align = TextAlign.Center, digits = true)
                            Muted(t("電腦上的數字相同時，在電腦按「接受」"), Modifier.fillMaxWidth(), 15.sp, TextAlign.Center)
                        } else Muted(if (state.live) t("正在投影") else t("連線中…"), size = 15.sp)
                    }
                }
                PaperButton(if (state.live) t("停止投影") else t("取消"), model.cast::stop, Modifier.testTag("cast-stop"), if (state.live) Kind.STOP else Kind.PLAIN)
            }
        }
    }
}

@Composable
private fun Computers(model: AppModel, onPick: (NearDevice) -> Unit) {
    val found by model.finder.found.collectAsState()
    LifecycleStartEffect(Unit) {
        model.finder.look(true)
        onStopOrDispose { model.finder.look(false) }
    }
    val computers = found.filter { it.cast != null }
    if (computers.isEmpty()) Muted(t("正在尋找同一個區域網路的電腦…"), Modifier.fillMaxWidth().padding(vertical = 32.dp), 15.sp, TextAlign.Center)
    else Section(t("選擇電腦")) { for (c in computers) PaperRow(Icons.DISPLAY, c.name, { onPick(c) }, tag = "cast-to-${c.hostId}") }
}
