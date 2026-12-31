package app.jrydesk.android.home

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.size
import androidx.compose.runtime.Composable
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import app.jrydesk.android.AppModel
import app.jrydesk.android.app
import app.jrydesk.android.ui.Kind
import app.jrydesk.android.ui.Muted
import app.jrydesk.android.ui.PaperButton
import app.jrydesk.android.ui.Sheet
import app.jrydesk.core.HostId
import app.jrydesk.core.Phase
import app.jrydesk.core.ServerLink
import app.jrydesk.core.t

/** Asks before a link that another app has sent is followed. */
@Composable
fun InviteSheet(model: AppModel, link: ServerLink) = Sheet(if (link.hostId != null) t("要連線到這台電腦嗎？") else t("要使用這個伺服器嗎？"), { model.invited.value = null }) { close ->
    val state by model.session.state.collectAsState()
    val known = link.hostId?.let(model.store::host)
    // Whoever sends the link chose the ID, so the name that the user gave it must not vouch for another server.
    val home = known?.let { it.server ?: model.server }
    val moved = home != null && home != link.server
    val name = link.hostId?.let { id -> if (known != null && !moved) t("「{name}」", "name" to known.displayName) + " · " + HostId.format(id) else "ID ${HostId.format(id)}" }
    Column(Modifier.testTag("invite"), Arrangement.spacedBy(14.dp)) {
        val lines = listOfNotNull(
            name,
            t("伺服器 {name}", "name" to link.server.shortText).takeIf { link.server != model.server || name == null },
            home?.takeIf { moved }?.let { t("清單裡的同一個 ID 在另一個伺服器（{name}）。不是你換的，請按取消。", "name" to it.shortText) },
            t("現在的連線會中斷。").takeIf { state.phase != Phase.IDLE },
        )
        for (line in lines) Muted(line, size = 15.sp)
        Row(horizontalArrangement = Arrangement.spacedBy(12.dp)) {
            PaperButton(t("取消"), close, Modifier.weight(1f))
            PaperButton(if (link.hostId != null) t("連線") else t("使用"), { model.accept(link) }, Modifier.weight(1f).testTag("invite-go"), Kind.GO)
        }
    }
}
