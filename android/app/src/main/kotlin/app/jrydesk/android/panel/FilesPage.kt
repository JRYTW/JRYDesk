package app.jrydesk.android.panel

import androidx.compose.foundation.shape.RoundedCornerShape
import app.jrydesk.android.ui.ringed
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.text.input.maxLength
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.State
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.alpha
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.onClick
import androidx.compose.ui.semantics.role
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.min
import androidx.compose.ui.unit.sp
import app.jrydesk.android.AppModel
import app.jrydesk.android.app
import app.jrydesk.android.ui.Bar
import app.jrydesk.android.ui.BusyLine
import app.jrydesk.android.ui.Field
import app.jrydesk.android.ui.Icon
import app.jrydesk.android.ui.IconButton
import app.jrydesk.android.ui.Icons
import app.jrydesk.android.ui.Kind
import app.jrydesk.android.ui.Link
import app.jrydesk.android.ui.Muted
import app.jrydesk.android.ui.Notice
import app.jrydesk.android.ui.PaperButton
import app.jrydesk.android.ui.Txt
import app.jrydesk.android.ui.color
import app.jrydesk.android.ui.dateText
import app.jrydesk.android.ui.paper
import app.jrydesk.core.Feature
import app.jrydesk.core.FileEntry
import app.jrydesk.core.FileKind
import app.jrydesk.core.SessionState
import app.jrydesk.core.Transfer
import app.jrydesk.core.formatBytes
import app.jrydesk.core.t
import app.jrydesk.core.text

@Composable
fun FilesPage(model: AppModel, state: SessionState, pickers: Pickers) {
    val files = model.session.transfers
    val all by files.state.collectAsState()
    val listing = all.listing
    val folders = Feature.TREE in state.features
    var filter by rememberSaveable { mutableStateOf("") }
    LaunchedEffect(Unit) { if (listing == null) files.list("") }
    fun go(path: String) {
        filter = ""
        files.list(path)
    }
    val here = listing?.path ?: ""
    val entries = remember(listing, filter) { listing?.entries.orEmpty().filter { filter.isBlank() || it.name.contains(filter.trim(), ignoreCase = true) } }
    LazyColumn(Modifier.fillMaxWidth().testTag("files"), verticalArrangement = Arrangement.spacedBy(8.dp)) {
        items(all.transfers.filter { it.purpose == Transfer.Purpose.FILES }, { "t${it.id}" }) { TransferRow(model, it) }
        item("path") {
            Row(horizontalArrangement = Arrangement.spacedBy(8.dp), verticalAlignment = Alignment.CenterVertically) {
                IconButton(Icons.UP, t("上一層"), { go(listing?.parent ?: "") }, tint = paper.ink, enabled = listing?.parent != null)
                Txt(here.ifEmpty { t("遠端裝置") }, Modifier.weight(1f).testTag("path"), 15.sp, FontWeight.SemiBold, maxLines = 2)
                PaperButton(t("上傳"), { pickers.files { model.upload(it, here) } }, Modifier.testTag("upload"), Kind.GO, icon = Icons.UPLOAD, wide = false)
                if (folders) IconButton(Icons.FOLDER_UP, t("上傳資料夾"), { pickers.folder { model.uploadFolder(it, here) } }, tint = paper.accent)
            }
        }
        if (listing != null && here.isEmpty()) item("hint") { Muted(t("上傳到「{folder}」", "folder" to "Downloads\\JRYDesk"), size = 13.sp) }
        if (listing?.truncated == true) item("cut") { Muted(t("項目太多，只顯示前 {n} 個。", "n" to listing.entries.size), size = 13.sp) }
        if ((listing?.entries?.size ?: 0) > 20) item("filter") { Field(filter, { filter = it }, t("搜尋這個資料夾"), hint = t("搜尋這個資料夾"), maxLength = 100, tag = "filter") }
        all.listError?.let { item("error") { Notice(it.text) { Link(t("重新載入"), { go(here) }) } } }
        items(entries, { it.path }) { e ->
            Entry(e, all.loading, { if (e.kind == FileKind.FILE) files.download(e, if (model.files.hasDownloads) model.files::downloads else null) else go(e.path) }) {
                if (folders && e.kind == FileKind.DIR && here.isNotEmpty()) {
                    IconButton(Icons.DOWNLOAD, t("下載資料夾 {name}", "name" to e.name), { pickers.folder { tree -> files.download(e) { model.files.treeSink(tree, e.name) } } })
                }
            }
        }
        if (!all.loading && listing != null && entries.isEmpty()) item("empty") { Muted(if (filter.isBlank()) t("這個資料夾是空的") else t("沒有符合的項目"), Modifier.padding(vertical = 16.dp), 15.sp) }
        if (all.loading && listing == null) item("busy") { BusyLine(t("讀取中…")) }
    }
}

@Composable
private fun Entry(e: FileEntry, loading: Boolean, onOpen: () -> Unit, tail: @Composable () -> Unit) = Row(verticalAlignment = Alignment.CenterVertically) {
    Row(
        Modifier.weight(1f).alpha(if (loading) 0.55f else 1f).ringed(RoundedCornerShape(12.dp)).clickable(role = Role.Button, onClick = onOpen).testTag("entry-${e.name}").heightIn(min = 52.dp).padding(vertical = 4.dp, horizontal = 4.dp),
        Arrangement.spacedBy(14.dp), Alignment.CenterVertically,
    ) {
        Icon(
            when (e.kind) {
                FileKind.DIR -> Icons.FOLDER
                FileKind.DRIVE -> Icons.DRIVE
                FileKind.FILE -> Icons.FILE
            },
            tint = paper.accent,
        )
        Column(Modifier.weight(1f)) {
            Txt(e.name, maxLines = 2)
            if (e.kind == FileKind.FILE) Muted(formatBytes(e.size) + if (e.modified > 0) " · ${dateText(e.modified.toLong())}" else "", size = 13.sp)
        }
        if (e.kind == FileKind.FILE) Icon(Icons.DOWNLOAD, size = 20.dp, tint = paper.accent)
    }
    tail()
}

private fun status(t: Transfer): String {
    val folder = t.folder
    val skipped = if (folder != null && folder.skipped > 0) " · " + t("略過 {n} 個", "n" to folder.skipped) else ""
    return when (t.state) {
        Transfer.State.QUEUED -> t("等候中")
        Transfer.State.WAITING -> t("等待重新連線，已完成 {size}", "size" to formatBytes(t.done))
        Transfer.State.ACTIVE ->
            if (folder != null && folder.total == 0 && t.size == 0L) t("正在讀取資料夾…")
            else (folder?.let { t("{done} / {total} 個檔案", "done" to it.done, "total" to it.total) + " · " } ?: "") + "${formatBytes(t.done)} / ${formatBytes(t.size)}"
        Transfer.State.FAILED -> t.error?.text ?: t("傳輸失敗")
        Transfer.State.FINISHED ->
            (if (t.kind == Transfer.Kind.UPLOAD) t("已傳到電腦") else t.saved?.place?.let { t("已存到「{place}」", "place" to it) } ?: formatBytes(t.size)) + skipped
    }
}

@Composable
private fun TransferRow(model: AppModel, t: Transfer) = Row(
    Modifier.fillMaxWidth().paper(paper.surface, 13f, 0.5f).padding(start = 14.dp, end = 4.dp, top = 8.dp, bottom = 8.dp).testTag("transfer"),
    Arrangement.spacedBy(12.dp), Alignment.CenterVertically,
) {
    val files = model.session.transfers
    val file = t.saved?.file
    val upload = t.kind == Transfer.Kind.UPLOAD
    Icon(if (t.folder != null) if (upload) Icons.FOLDER_UP else Icons.FOLDER else if (upload) Icons.UPLOAD else Icons.DOWNLOAD, tint = paper.accent)
    Column(Modifier.weight(1f)) {
        Txt(t.name, size = 15.sp, weight = FontWeight.SemiBold, maxLines = 2)
        Txt(status(t), size = 13.sp, color = if (t.state == Transfer.State.FAILED) paper.danger else paper.muted, digits = true)
        if (t.running) Bar(if (t.size > 0) t.done.toFloat() / t.size else 0f)
        if (!t.running && !upload || t.canRetry) Row {
            if (t.canRetry) Link(if (t.done > 0) t("繼續") else t("重試"), { files.retry(t.id) })
            if (file != null) Link(t("儲存"), { model.keep(t.name, file) })
            t.saved?.let { saved -> for (a in model.savedActions(saved)) Link(a.label, a.run) }
        }
    }
    IconButton(Icons.CLOSE, if (t.running) t("取消 {name}", "name" to t.name) else t("移除 {name}", "name" to t.name), { if (t.running) files.cancel(t.id) else files.dismiss(t.id) })
}
