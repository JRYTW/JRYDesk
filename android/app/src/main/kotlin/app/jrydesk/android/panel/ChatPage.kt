package app.jrydesk.android.panel

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.lazy.rememberLazyListState
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.foundation.text.selection.SelectionContainer
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.alpha
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.LiveRegionMode
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.liveRegion
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.input.ImeAction
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import app.jrydesk.android.AppModel
import app.jrydesk.android.app
import app.jrydesk.android.ui.Field
import app.jrydesk.android.ui.Icon
import app.jrydesk.android.ui.Icons
import app.jrydesk.android.ui.Muted
import app.jrydesk.android.ui.PaperCard
import app.jrydesk.android.ui.Txt
import app.jrydesk.android.ui.color
import app.jrydesk.android.ui.paper
import app.jrydesk.android.ui.timeText
import app.jrydesk.core.ChatItem
import app.jrydesk.core.SessionState
import app.jrydesk.core.t
import kotlin.math.max

@Composable
fun ChatPage(model: AppModel, state: SessionState) {
    var text by rememberSaveable { mutableStateOf("") }
    val list = rememberLazyListState()
    DisposableEffect(Unit) {
        model.session.setChatOpen(true)
        onDispose { model.session.setChatOpen(false) }
    }
    LaunchedEffect(state.chat.size) { if (state.chat.isNotEmpty()) list.animateScrollToItem(state.chat.size - 1) }
    fun send() {
        if (text.isNotBlank() && model.session.sendChat(text)) text = ""
    }
    Column(verticalArrangement = Arrangement.spacedBy(12.dp)) {
        LazyColumn(
            Modifier.weight(1f).fillMaxWidth().testTag("messages").semantics { liveRegion = LiveRegionMode.Polite }, list,
            verticalArrangement = Arrangement.spacedBy(10.dp),
        ) {
            if (state.chat.isEmpty()) item {
                Muted(t("還沒有訊息"), Modifier.padding(vertical = 20.dp), 15.sp)
            }
            items(state.chat, { it.id }) { Message(it) }
        }
        Row(horizontalArrangement = Arrangement.spacedBy(10.dp), verticalAlignment = Alignment.CenterVertically) {
            Field(text, { text = it }, t("訊息"), Modifier.weight(1f), t("輸入訊息"), KeyboardOptions(imeAction = ImeAction.Send), ::send, 2000, tag = "message")
            PaperCard(::send, Modifier.testTag("send").semantics { contentDescription = t("送出") }, if (text.isBlank()) paper.raise else paper.accent, 13f, text.isNotBlank()) {
                Box(Modifier.size(54.dp), Alignment.Center) { Icon(Icons.SEND, tint = if (text.isBlank()) paper.muted else paper.onAccent) }
            }
        }
    }
}

@Composable
private fun Message(m: ChatItem) = Box(Modifier.fillMaxWidth(), if (m.mine) Alignment.CenterEnd else Alignment.CenterStart) {
    val ink = if (m.mine) paper.onAccent else paper.ink
    Column(
        Modifier.padding(start = if (m.mine) 48.dp else 2.dp, end = if (m.mine) 2.dp else 48.dp).widthIn(max = 420.dp)
            .paper(if (m.mine) paper.accent else paper.surface, 14f, 0.5f).padding(horizontal = 14.dp, vertical = 9.dp),
        horizontalAlignment = Alignment.End,
    ) {
        SelectionContainer { Txt(m.text, color = ink) }
        Txt(timeText(m.at.toLong()), size = 12.sp, color = ink.copy(alpha = 0.75f))
    }
}
