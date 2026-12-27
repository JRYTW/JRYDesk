package app.jrydesk.android.panel

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.onClick
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.min
import androidx.compose.ui.unit.sp
import app.jrydesk.android.AppModel
import app.jrydesk.android.app
import app.jrydesk.android.ui.Kind
import app.jrydesk.android.ui.Muted
import app.jrydesk.android.ui.PaperButton
import app.jrydesk.android.ui.PaperCard
import app.jrydesk.android.ui.Title
import app.jrydesk.android.ui.Txt
import app.jrydesk.android.ui.color
import app.jrydesk.android.ui.paper
import app.jrydesk.core.FailureText
import app.jrydesk.core.Feature
import app.jrydesk.core.SessionState
import app.jrydesk.core.SystemAction
import app.jrydesk.core.t
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.flow.map

private class Shortcut(val label: String, val keys: String, vararg val codes: String)

private val SHORTCUTS get() = listOf(
    Shortcut(t("複製"), "Ctrl+C", "ControlLeft", "KeyC"),
    Shortcut(t("貼上"), "Ctrl+V", "ControlLeft", "KeyV"),
    Shortcut(t("剪下"), "Ctrl+X", "ControlLeft", "KeyX"),
    Shortcut(t("復原"), "Ctrl+Z", "ControlLeft", "KeyZ"),
    Shortcut(t("全選"), "Ctrl+A", "ControlLeft", "KeyA"),
    Shortcut(t("開始功能表"), "Win", "MetaLeft"),
    Shortcut(t("切換視窗"), "Alt+Tab", "AltLeft", "Tab"),
    Shortcut(t("顯示桌面"), "Win+D", "MetaLeft", "KeyD"),
    Shortcut(t("檔案總管"), "Win+E", "MetaLeft", "KeyE"),
    Shortcut(t("工作管理員"), "Ctrl+Shift+Esc", "ControlLeft", "ShiftLeft", "Escape"),
    Shortcut(t("關閉視窗"), "Alt+F4", "AltLeft", "F4"),
    Shortcut(t("截圖"), t("存到「圖片」"), "MetaLeft", "PrintScreen"),
    Shortcut(t("工作檢視"), "Win+Tab", "MetaLeft", "Tab"),
)

private val POWER get() = listOf(SystemAction.LOCK to t("鎖定"), SystemAction.SLEEP to t("睡眠"), SystemAction.RESTART to t("重新啟動"), SystemAction.SHUTDOWN to t("關機"))

/** What follows depends on what the PC can do without anyone in front of it. */
private fun note(action: SystemAction, service: Boolean, wake: Boolean): String {
    val back = if (wake) t("之後可從清單喚醒。") else t("之後無法從遠端開機。")
    return when (action) {
        SystemAction.LOCK -> if (service) t("鎖定後可以從這裡解鎖。") else t("鎖定後要在電腦前解鎖。")
        SystemAction.SLEEP -> t("連線會中斷。") + back
        SystemAction.SHUTDOWN -> t("未儲存的內容會遺失。") + back
        else -> t("未儲存的內容會遺失。") + if (service) "" else t("重新開機後要有人登入才能連線。")
    }
}

/** Key combinations that cannot be typed here, and the power of the PC. */
@Composable
fun ActionsPage(model: AppModel, state: SessionState, close: () -> Unit) {
    var asking by remember { mutableStateOf<SystemAction?>(null) }
    val sas = Feature.SAS in state.features
    val may = state.permissions
    asking?.let { action ->
        val name = POWER.first { it.first == action }.second
        Column(Modifier.testTag("confirm-power"), Arrangement.spacedBy(14.dp)) {
            Title(t("要將電腦{name}嗎？", "name" to name))
            Muted(note(action, sas || state.desk.service, model.wakeable(state.hostId) != null), size = 15.sp)
            Row(horizontalArrangement = Arrangement.spacedBy(12.dp)) {
                PaperButton(t("取消"), { asking = null }, Modifier.weight(1f))
                PaperButton(name, {
                    model.session.system(action)
                    close()
                }, Modifier.weight(1f).testTag("power-go"), Kind.STOP)
            }
        }
        return
    }
    Column(verticalArrangement = Arrangement.spacedBy(14.dp)) {
        val cards = buildList<@Composable (Modifier) -> Unit> {
            if (sas) add { m -> Combo("Ctrl+Alt+Del", t("Windows 安全性選項"), may.input, m) { model.session.system(SystemAction.SAS); close() } }
            for (s in SHORTCUTS) add { m -> Combo(s.label, s.keys, may.input, m) { model.session.input.combo(s.codes.toList()); close() } }
        }
        Grid(cards, if (LocalDensity.current.fontScale > 1.3f) 2 else 3)
        Title(t("電源"))
        Grid(POWER.map { (action, name) -> { m: Modifier -> PaperButton(name, { asking = action }, m.testTag("power-${action.name.lowercase()}"), enabled = may.system) } }, 2)
        if (!may.input || !may.system) Muted(FailureText(t("部分功能未開放"), 702).line, size = 13.sp)
    }
}

@Composable
private fun Grid(cards: List<@Composable (Modifier) -> Unit>, columns: Int) = Column(verticalArrangement = Arrangement.spacedBy(10.dp)) {
    for (row in cards.chunked(columns)) Row(horizontalArrangement = Arrangement.spacedBy(10.dp)) {
        for (card in row) card(Modifier.weight(1f))
        repeat(columns - row.size) { Box(Modifier.weight(1f)) }
    }
}

@Composable
private fun Combo(label: String, keys: String, enabled: Boolean, modifier: Modifier, onClick: () -> Unit) =
    PaperCard(onClick, modifier.testTag("combo-$label"), if (enabled) paper.surface else paper.raise, 12f, enabled) {
        Column(Modifier.fillMaxWidth().heightIn(min = 62.dp).padding(horizontal = 6.dp, vertical = 8.dp), Arrangement.Center, Alignment.CenterHorizontally) {
            Txt(label, size = 15.sp, weight = FontWeight.Bold, color = if (enabled) paper.ink else paper.muted, align = TextAlign.Center, maxLines = 2)
            Txt(keys, size = 12.sp, color = paper.muted, align = TextAlign.Center, maxLines = 2)
        }
    }
