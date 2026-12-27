package app.jrydesk.android.settings

import androidx.compose.foundation.Canvas
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.aspectRatio
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.foundation.text.input.maxLength
import androidx.compose.foundation.text.selection.SelectionContainer
import androidx.compose.runtime.Composable
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.key
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Size
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.input.ImeAction
import androidx.compose.ui.text.input.KeyboardCapitalization
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import app.jrydesk.android.AppModel
import app.jrydesk.android.app
import app.jrydesk.android.ui.Field
import app.jrydesk.android.ui.Kind
import app.jrydesk.android.ui.Labelled
import app.jrydesk.android.ui.Link
import app.jrydesk.android.ui.Muted
import app.jrydesk.android.ui.Notice
import app.jrydesk.android.ui.PaperButton
import app.jrydesk.android.ui.Sheet
import app.jrydesk.android.ui.Txt
import app.jrydesk.android.ui.color
import app.jrydesk.android.ui.dateText
import app.jrydesk.android.ui.paper
import app.jrydesk.android.ui.rememberConfirm
import app.jrydesk.android.ui.timeText
import app.jrydesk.core.BookState
import app.jrydesk.core.SyncKey
import app.jrydesk.core.t
import com.google.zxing.BarcodeFormat
import com.google.zxing.EncodeHintType
import com.google.zxing.qrcode.QRCodeWriter
import com.google.zxing.qrcode.decoder.ErrorCorrectionLevel
import kotlin.math.max
import kotlinx.coroutines.flow.first

/** The list of computers on all devices of the user. */
@Composable
fun BookSheet(model: AppModel, onClose: () -> Unit) = Sheet(t("用同步碼同步"), onClose, tall = true) {
    val state by model.book.state.collectAsState()
    Column(Modifier.testTag("book"), Arrangement.spacedBy(16.dp)) {
        state.error?.let { Notice(it.text, Modifier.testTag("book-error")) }
        val code by model.joining.collectAsState()
        val joining = code
        if (joining != null) Join(model, joining, state.key != null) else if (state.key != null) On(model, state) else Off(model, state.busy)
    }
}

/** Whoever made the code can read what is put there, and another server than the usual one is named. */
@Composable
private fun Join(model: AppModel, code: String, syncing: Boolean) {
    val other = SyncKey.parseLink(code)?.first?.takeIf { it != model.server }
    Txt(t("要加入這份電腦清單嗎？"), weight = FontWeight.SemiBold)
    Muted(listOfNotNull(t("只加入你自己裝置上的 QR code。"), other?.let { t("伺服器 {name}", "name" to it.shortText) }, t("原本的同步會停止。").takeIf { syncing }).joinToString("\n"), size = 15.sp)
    PaperButton(t("加入"), {
        model.book.join(code)
        model.joining.value = null
    }, Modifier.testTag("book-agree"), Kind.GO)
    PaperButton(t("不要加入"), { model.joining.value = null })
}

@Composable
private fun Off(model: AppModel, busy: Boolean) {
    var text by rememberSaveable { mutableStateOf("") }
    Muted(t("在你的裝置之間加密同步電腦清單"), size = 15.sp)
    PaperButton(if (busy) t("處理中…") else t("在這台裝置開始同步"), model.book::create, Modifier.testTag("book-create"), Kind.GO, enabled = !busy)
    Labelled(t("已有同步碼")) {
        Field(
            text, { text = it }, t("同步碼"), hint = "XXXX-XXXX-…",
            options = KeyboardOptions(KeyboardCapitalization.Characters, autoCorrectEnabled = false, KeyboardType.Ascii, ImeAction.Go), onDone = { if (text.isNotBlank()) model.book.join(text) },
            maxLength = 300, tag = "book-key",
        )
    }
    PaperButton(t("加入同步"), { model.book.join(text) }, Modifier.testTag("book-join"), enabled = !busy && text.isNotBlank())
}

@Composable
private fun On(model: AppModel, state: BookState) {
    var shown by rememberSaveable { mutableStateOf(false) }
    val erase = rememberConfirm(model.book::erase)
    Txt(if (state.busy) t("正在同步…") else if (state.at > 0) t("上次同步：{time}", "time" to "${dateText(state.at)} ${timeText(state.at)}") else t("尚未同步"), weight = FontWeight.Bold)
    if (state.account) {
        Muted(t("登入同一個帳戶的裝置會有相同的清單"), size = 15.sp)
        return PaperButton(t("立即同步"), model.book::sync, kind = Kind.GO, enabled = !state.busy)
    }
    Muted(t("在其他裝置掃描或輸入同步碼"), size = 15.sp)
    if (shown) {
        Column(Modifier.fillMaxWidth(), Arrangement.spacedBy(12.dp), Alignment.CenterHorizontally) {
            QrCode(state.link!!, Modifier.widthIn(max = 230.dp))
            SelectionContainer { Txt(state.key!!, Modifier.testTag("sync-key"), 17.sp, FontWeight.Bold, align = TextAlign.Center) }
        }
        PaperButton(t("複製同步碼"), { model.copyToPhone(state.key!!, secret = true) })
    } else {
        PaperButton(t("顯示同步碼"), { shown = true }, Modifier.testTag("show-key"))
    }
    PaperButton(t("立即同步"), model.book::sync, kind = Kind.GO, enabled = !state.busy)
    Row(Modifier.fillMaxWidth(), Arrangement.SpaceBetween) {
        Link(t("停止同步"), model.book::stop)
        Link(if (erase.asking) t("確定刪除？") else t("刪除伺服器上的資料"), erase.tap, color = paper.danger, enabled = !state.busy)
    }
}

@Composable
private fun QrCode(text: String, modifier: Modifier) {
    // Always dark on light: many readers do not know the other way round.
    val code = remember(text) { QRCodeWriter().encode(text, BarcodeFormat.QR_CODE, 0, 0, mapOf(EncodeHintType.ERROR_CORRECTION to ErrorCorrectionLevel.M, EncodeHintType.MARGIN to 3)) }
    Canvas(modifier.fillMaxWidth().aspectRatio(1f).background(Color.White).semantics { contentDescription = t("同步碼的 QR code") }) {
        val side = size.width / code.width
        for (y in 0 until code.height) for (x in 0 until code.width) {
            // A little larger than its place, so that no light shines through between two of them.
            if (code[x, y]) drawRect(Color.Black, Offset(x * side, y * side), Size(side + 0.5f, side + 0.5f))
        }
    }
}
