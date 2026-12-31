package app.jrydesk.android.ui

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.widthIn
import androidx.compose.runtime.Composable
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.key
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.LiveRegionMode
import androidx.compose.ui.semantics.liveRegion
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import app.jrydesk.android.AppModel
import app.jrydesk.core.Toast
import app.jrydesk.core.Transfer
import app.jrydesk.core.formatBytes
import app.jrydesk.core.t

/** What has happened, above everything else. Dark by day and night. */
@Composable
fun Toasts(model: AppModel, toasts: List<Toast>, modifier: Modifier = Modifier) = NightTheme {
    val files by model.session.transfers.state.collectAsState()
    Column(modifier.widthIn(max = 480.dp).padding(horizontal = 10.dp).testTag("toasts"), Arrangement.spacedBy(6.dp)) {
        for (t in files.transfers) if (t.purpose != Transfer.Purpose.FILES && (t.state == Transfer.State.ACTIVE || t.state == Transfer.State.WAITING)) key(t.id) { Moving(model, t) }
        for (t in toasts.takeLast(MOST)) key(-t.id) { ToastSlip(model, t) }
    }
}

/** The others move up as these are closed. */
private const val MOST = 4

@Composable
private fun Slip(content: @Composable () -> Unit) = Box(Modifier.fillMaxWidth().standsUp().paper(paper.surface, 14f, 1f)) { content() }

@Composable
private fun ToastSlip(model: AppModel, toast: Toast) = Slip {
    val dismiss = { model.session.dismissToast(toast.id) }
    Row(Modifier.heightIn(min = 48.dp), verticalAlignment = Alignment.CenterVertically) {
        FlowRow(Modifier.weight(1f).padding(start = 16.dp), Arrangement.spacedBy(2.dp), itemVerticalAlignment = Alignment.CenterVertically) {
            Txt(toast.text, Modifier.padding(vertical = 8.dp).semantics { liveRegion = LiveRegionMode.Polite }, 15.sp, maxLines = 5)
            toast.copy?.let { Link(t("複製"), { dismiss(); model.copyToPhone(it) }) }
            for (a in toast.actions) Link(a.label, {
                a.run()
                // What waits for the user stays: opening it is no reason not to save it as well.
                if (!toast.stay) dismiss()
            })
        }
        IconButton(Icons.CLOSE, t("關閉通知"), dismiss)
    }
}

/** Something on its way between the clipboards, or from the printer. */
@Composable
private fun Moving(model: AppModel, t: Transfer) = Slip {
    val what = if (t.purpose == Transfer.Purpose.PRINT) t("列印文件") else t("剪貼簿")
    Row(Modifier.padding(start = 16.dp, end = 4.dp, top = 8.dp, bottom = 8.dp), verticalAlignment = Alignment.CenterVertically) {
        Column(Modifier.weight(1f)) {
            Txt(if (t.kind == Transfer.Kind.UPLOAD) t("正在傳到剪貼簿：{name}", "name" to t.name) else t("正在取回{what}：{name}", "what" to what, "name" to t.name), size = 15.sp, maxLines = 2)
            Muted(if (t.state == Transfer.State.WAITING) t("等待重新連線") else "${formatBytes(t.done)} / ${formatBytes(t.size)}", size = 13.sp)
            Bar(if (t.size > 0) t.done.toFloat() / t.size else 0f)
        }
        val clip = model.session.clip
        Link(t("取消"), { if (model.session.state.value.clip.sending?.transfer == t.id) clip.cancel() else model.session.transfers.cancel(t.id) })
    }
}
