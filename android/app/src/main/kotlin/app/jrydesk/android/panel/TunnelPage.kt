package app.jrydesk.android.panel

import android.net.Uri
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.foundation.text.input.maxLength
import androidx.compose.runtime.Composable
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.LiveRegionMode
import androidx.compose.ui.semantics.liveRegion
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.input.ImeAction
import androidx.compose.ui.text.input.KeyboardCapitalization
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import app.jrydesk.android.AppModel
import app.jrydesk.android.app
import app.jrydesk.android.ui.Check
import app.jrydesk.android.ui.Field
import app.jrydesk.android.ui.IconButton
import app.jrydesk.android.ui.Icons
import app.jrydesk.android.ui.Kind
import app.jrydesk.android.ui.Labelled
import app.jrydesk.android.ui.Muted
import app.jrydesk.android.ui.PaperButton
import app.jrydesk.android.ui.Title
import app.jrydesk.android.ui.Txt
import app.jrydesk.android.ui.paper
import app.jrydesk.core.FailureText
import app.jrydesk.core.SessionState
import app.jrydesk.core.TunnelCloseCode
import app.jrydesk.core.TunnelRule
import app.jrydesk.core.TunnelState
import app.jrydesk.core.t
import app.jrydesk.core.text
import java.util.UUID
import kotlinx.coroutines.flow.map

private fun problem(code: TunnelCloseCode) = when (code) {
    TunnelCloseCode.REFUSED -> FailureText(t("對方沒有回應"), 521).line
    TunnelCloseCode.UNREACHABLE -> t("遠端電腦找不到這個主機")
    TunnelCloseCode.TIMEOUT -> t("連不到這個主機（逾時）")
    TunnelCloseCode.DENIED -> t("遠端電腦不允許")
    TunnelCloseCode.BUSY -> t("同時開啟的連線太多")
    TunnelCloseCode.ERROR -> t("上一條連線中途斷開")
    TunnelCloseCode.DONE -> t("可以使用")
}

private fun status(r: TunnelRule, s: TunnelState, allowed: Boolean): Pair<String, Boolean> {
    val open = s.open[r.id] ?: 0
    return when {
        !r.on -> t("已關閉") to false
        !allowed -> t("遠端電腦沒有開放 TCP 通道") to true
        s.states[r.id] == TunnelState.Listening.IN_USE -> t("本機埠 {localPort} 正被其他程式使用", "localPort" to r.localPort) to true
        s.states[r.id] == TunnelState.Listening.FAILED -> t("無法使用本機埠 {localPort}", "localPort" to r.localPort) to true
        s.states[r.id] != TunnelState.Listening.ON -> t("等待連線") to false
        open > 0 -> t("使用中，{n} 條連線", "n" to open) to false
        else -> s.problems[r.id]?.let { problem(it) to true } ?: (t("可以使用") to false)
    }
}

/** TCP rules: a port of this phone leads to a program that only the PC can reach. */
@Composable
fun TunnelPage(model: AppModel, state: SessionState) = Column(verticalArrangement = Arrangement.spacedBy(14.dp)) {
    val tunnel = model.session.tunnel
    val now by tunnel.state.collectAsState()
    var local by rememberSaveable { mutableStateOf("") }
    var host by rememberSaveable { mutableStateOf("localhost") }
    var port by rememberSaveable { mutableStateOf("") }
    var error by rememberSaveable { mutableStateOf("") }

    fun add(localPort: Int?, remoteHost: String, remotePort: Int?) {
        error = when {
            localPort == null || localPort !in TunnelRule.LOCAL_PORTS -> t("手機的埠是 1024 到 65535 的數字。")
            remotePort == null || remotePort !in TunnelRule.PORTS -> t("遠端的埠是 1 到 65535 的數字。")
            !TunnelRule.isHost(remoteHost) -> FailureText(t("主機不正確"), 528).line
            now.rules.any { it.localPort == localPort } -> t("本機埠 {localPort} 已經有規則了。", "localPort" to localPort)
            else -> {
                tunnel.setRules(now.rules + TunnelRule(UUID.randomUUID().toString(), localPort, remoteHost, remotePort, true))
                local = ""
                host = "localhost"
                port = ""
                ""
            }
        }
    }
    Muted(t("手機的 127.0.0.1 埠會連到遠端網路"), size = 13.sp)
    for (r in now.rules) Row(
        Modifier.fillMaxWidth().paper(paper.surface, 13f, 0.5f).padding(start = 14.dp, end = 4.dp).testTag("rule-${r.localPort}"),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        val (text, bad) = status(r, now, state.permissions.tunnel)
        Box(Modifier.weight(1f)) {
            Check(r.on, { on -> tunnel.setRules(now.rules.map { if (it.id == r.id) it.copy(on = on) else it }) }, "127.0.0.1:${r.localPort} → ${r.host}:${r.port}", (if (bad) "⚠ " else "") + text)
        }
        IconButton(Icons.TRASH, t("刪除本機埠 {localPort} 的規則", "localPort" to r.localPort), { tunnel.setRules(now.rules.filter { it.id != r.id }) })
    }
    Title(t("新增規則"))
    Row(horizontalArrangement = Arrangement.spacedBy(12.dp)) {
        PaperButton(t("遠端桌面 3389"), { add(13389, "localhost", 3389) }, Modifier.weight(1f).testTag("rule-rdp"))
        PaperButton(t("網站 80"), { add(8080, "localhost", 80) }, Modifier.weight(1f).testTag("rule-web"))
    }
    val number = KeyboardOptions(keyboardType = KeyboardType.Number, imeAction = ImeAction.Next)
    Row(horizontalArrangement = Arrangement.spacedBy(12.dp)) {
        Box(Modifier.weight(1f)) { Labelled(t("手機的埠")) { Field(local, { local = it }, t("手機的埠"), options = number, maxLength = 5, tag = "rule-local") } }
        Box(Modifier.weight(1f)) { Labelled(t("遠端的埠")) { Field(port, { port = it }, t("遠端的埠"), options = number, maxLength = 5, tag = "rule-port") } }
    }
    Labelled(t("遠端主機")) {
        Field(host, { host = it }, t("遠端主機"), options = KeyboardOptions(KeyboardCapitalization.None, autoCorrectEnabled = false, KeyboardType.Uri, ImeAction.Done), maxLength = 253, tag = "rule-host")
    }
    if (error.isNotEmpty()) Txt(error, Modifier.semantics { liveRegion = LiveRegionMode.Polite }, 15.sp, FontWeight.SemiBold, paper.danger)
    PaperButton(t("加入"), { add(local.toIntOrNull(), host.trim(), port.toIntOrNull()) }, Modifier.testTag("rule-add"), Kind.GO, icon = Icons.ADD)
}
