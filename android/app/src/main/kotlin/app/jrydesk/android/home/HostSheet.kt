package app.jrydesk.android.home

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.shape.RoundedCornerShape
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
import androidx.compose.ui.draw.clip
import androidx.compose.ui.text.input.ImeAction
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import app.jrydesk.android.AppModel
import app.jrydesk.android.app
import app.jrydesk.android.ui.Cover
import app.jrydesk.android.ui.Field
import app.jrydesk.android.ui.Icons
import app.jrydesk.android.ui.Kind
import app.jrydesk.android.ui.Labelled
import app.jrydesk.android.ui.Muted
import app.jrydesk.android.ui.PaperButton
import app.jrydesk.android.ui.PaperRow
import app.jrydesk.android.ui.Section
import app.jrydesk.android.ui.Sheet
import app.jrydesk.android.ui.rememberConfirm
import app.jrydesk.core.HostId
import app.jrydesk.core.KnownHost
import app.jrydesk.core.t
import kotlin.math.max

/** Rename, favourite, wake, forget, delete. */
@Composable
fun HostSheet(model: AppModel, host: KnownHost, onClose: () -> Unit) = Sheet(host.displayName, onClose, tall = true) { close ->
    val covers by model.store.covers.collectAsState()
    val developer by model.developer.collectAsState()
    var alias by rememberSaveable { mutableStateOf(host.alias ?: "") }
    fun save() {
        model.store.setAlias(host.id, alias)
        close()
    }
    val remove = rememberConfirm {
        model.store.removeHost(host.id)
        onClose()
    }
    Column(verticalArrangement = Arrangement.spacedBy(18.dp)) {
        Box(Modifier.fillMaxWidth(), Alignment.Center) {
            Cover(host.id, covers[host.id], Modifier.widthIn(max = 240.dp).clip(RoundedCornerShape(14.dp)))
        }
        Labelled(t("顯示名稱")) {
            Field(alias, { alias = it }, t("顯示名稱"), hint = host.name, options = KeyboardOptions(imeAction = ImeAction.Done), onDone = ::save, maxLength = 40, tag = "alias")
        }
        Section {
            if (model.wakeable(host.id) != null) PaperRow(Icons.POWER, t("喚醒並連線"), {
                onClose()
                model.wake(host.id)
            })
            PaperRow(Icons.BOOKMARK, if (host.favorite) t("從最愛移除") else t("加入最愛"), { model.store.setFavorite(host.id, !host.favorite) }, filled = host.favorite)
            if (model.store.remembers(host.id)) PaperRow(Icons.KEY, t("忘記登入"), {
                model.store.forgetLogin(host.id)
                close()
            })
            PaperRow(Icons.TRASH, if (remove.asking) t("確定移除？") else t("從清單移除"), remove.tap, danger = true)
        }
        Muted("ID ${HostId.format(host.id)}" + (host.server?.takeIf { developer }?.let { "\n" + t("伺服器 {name}", "name" to it.shortText) } ?: ""), size = 13.sp)
        PaperButton(t("儲存"), ::save, kind = Kind.GO)
    }
}
