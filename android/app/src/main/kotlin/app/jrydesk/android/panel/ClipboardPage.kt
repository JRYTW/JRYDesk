package app.jrydesk.android.panel

import android.graphics.BitmapFactory
import androidx.compose.foundation.Image
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.sizeIn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.text.input.maxLength
import androidx.compose.foundation.text.selection.SelectionContainer
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.produceState
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.ImageBitmap
import androidx.compose.ui.graphics.asImageBitmap
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.min
import androidx.compose.ui.unit.sp
import app.jrydesk.android.AppModel
import app.jrydesk.android.app
import app.jrydesk.android.ui.Field
import app.jrydesk.android.ui.Icon
import app.jrydesk.android.ui.Icons
import app.jrydesk.android.ui.Kind
import app.jrydesk.android.ui.Labelled
import app.jrydesk.android.ui.Link
import app.jrydesk.android.ui.Muted
import app.jrydesk.android.ui.PaperButton
import app.jrydesk.android.ui.Txt
import app.jrydesk.android.ui.paper
import app.jrydesk.android.ui.well
import app.jrydesk.core.ClipState
import app.jrydesk.core.Feature
import app.jrydesk.core.OfferKind
import app.jrydesk.core.PracticeDesk.Step
import app.jrydesk.core.SessionState
import app.jrydesk.core.formatBytes
import app.jrydesk.core.t
import java.io.File
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext

@Composable
fun ClipboardPage(model: AppModel, state: SessionState, pickers: Pickers) = Column(verticalArrangement = Arrangement.spacedBy(16.dp)) {
    var text by rememberSaveable { mutableStateOf("") }
    val session = model.session
    val rich = Feature.CLIP in state.features
    Labelled(t("傳送到電腦")) {
        Field(text, { text = it }, t("傳送到電腦的文字"), hint = t("在這裡貼上或輸入文字"), maxLength = 200_000, lines = 3, tag = "clip-text")
    }
    PaperButton(t("傳送文字"), {
        val ok = session.sendClipboard(text)
        session.toast(if (ok) t("已放到電腦的剪貼簿") else t("傳送失敗，請再試一次"))
        if (ok) text = ""
    }, Modifier.testTag("clip-send"), Kind.GO, enabled = text.isNotEmpty())
    Row(horizontalArrangement = Arrangement.spacedBy(12.dp)) {
        PaperButton(t("手機的剪貼簿"), {
            // Whatever is on it: reading it is only allowed now, while the app is in front.
            val files = if (rich) model.clip.files else emptyList()
            val words = model.clip.text
            when {
                files.isNotEmpty() -> model.sendToClipboard(files)
                words != null -> text = words.take(200_000)
                else -> session.toast(t("手機的剪貼簿是空的"))
            }
        }, Modifier.weight(1f).testTag("clip-paste"), icon = Icons.CLIPBOARD)
        if (rich) PaperButton(t("選擇檔案"), { pickers.files(model::sendToClipboard) }, Modifier.weight(1f).testTag("clip-files"), icon = Icons.UPLOAD)
    }
    val offer = state.clip.offer
    val clipboard = state.clipboard
    Labelled(t("電腦的剪貼簿")) {
        when {
            offer != null -> OfferCard(model, offer)
            clipboard != null -> SelectionContainer {
                Txt(clipboard.text.take(5000), Modifier.fillMaxWidth().well(paper.raise, 13f).padding(14.dp).testTag("clip-remote"), 15.sp, maxLines = 12)
            }
            else -> Muted(t("電腦上複製的內容會出現在這裡"), size = 15.sp)
        }
    }
    if (clipboard != null && offer == null) PaperButton(t("複製到手機"), { model.copyToPhone(clipboard.text) }, Modifier.testTag("clip-copy"))
}

/** What the PC has copied, and what can be done with it. */
@Composable
private fun OfferCard(model: AppModel, offered: ClipState.Offered) {
    val (offer, step, _, saved) = offered
    val image = offer.kind == OfferKind.IMAGE
    val file = saved?.file
    Column(Modifier.fillMaxWidth().well(paper.raise, 13f).padding(14.dp).testTag("offer"), Arrangement.spacedBy(8.dp)) {
        Row(horizontalArrangement = Arrangement.spacedBy(12.dp), verticalAlignment = Alignment.CenterVertically) {
            val picture = if (image && file != null) thumbnail(file) else null
            if (picture != null) Image(picture, t("電腦複製的圖片"), Modifier.sizeIn(maxWidth = 130.dp, maxHeight = 100.dp))
            else Icon(if (image) Icons.IMAGE else if (offer.items.firstOrNull()?.dir == true) Icons.FOLDER else Icons.FILE, size = 28.dp, tint = paper.accent)
            Column(Modifier.weight(1f).heightIn(min = 40.dp), Arrangement.Center) {
                Txt(if (image) t("圖片") else offer.name, weight = FontWeight.SemiBold, maxLines = 2)
                Muted(
                    when (step) {
                        ClipState.Step.COMING -> t("正在取回…")
                        ClipState.Step.FAILED -> t("無法取回")
                        else -> saved?.place?.let { t("已存到「{place}」", "place" to it) } ?: formatBytes(offer.size)
                    },
                    size = 13.sp,
                )
            }
        }
        FlowRow {
            if (step == ClipState.Step.THERE) Link(t("取回"), model::fetchClip)
            if (step == ClipState.Step.FAILED) Link(t("重試"), model::fetchClip)
            if (image && file != null) Link(t("複製"), { model.copyPicture(saved) })
            if (file != null) Link(t("儲存"), { model.keep(file.name, file) })
            if (saved != null) for (a in model.savedActions(saved)) Link(a.label, a.run)
        }
    }
}

/** Small, so that a picture of several screens does not fill the memory. */
@Composable
private fun thumbnail(file: File): ImageBitmap? {
    val picture by produceState<ImageBitmap?>(null, file) {
        value = withContext(Dispatchers.IO) {
            val bounds = BitmapFactory.Options().apply { inJustDecodeBounds = true }
            BitmapFactory.decodeFile(file.path, bounds)
            var part = 1
            while (maxOf(bounds.outWidth, bounds.outHeight) / part > 800) part *= 2
            BitmapFactory.decodeFile(file.path, BitmapFactory.Options().apply { inSampleSize = part })?.asImageBitmap()
        }
    }
    return picture
}
