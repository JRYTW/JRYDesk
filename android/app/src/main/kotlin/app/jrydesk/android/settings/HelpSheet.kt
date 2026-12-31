package app.jrydesk.android.settings

import app.jrydesk.android.ui.LocalTv
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.runtime.Composable
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import app.jrydesk.android.AppModel
import app.jrydesk.android.app
import app.jrydesk.android.ui.Kind
import app.jrydesk.android.ui.PaperButton
import app.jrydesk.android.ui.Sheet
import app.jrydesk.android.ui.Txt
import app.jrydesk.android.ui.paper
import app.jrydesk.core.PointerMode
import app.jrydesk.core.t
import app.jrydesk.core.text

@Composable
fun HelpSheet(model: AppModel, onClose: () -> Unit, onTutorial: () -> Unit) = Sheet(if (LocalTv.current) t("遙控器按鍵") else t("手勢一覽"), onClose, tall = true) {
    if (LocalTv.current) return@Sheet RemoteKeys()
    val prefs by model.store.prefs.collectAsState()
    val touch = prefs.mode == PointerMode.TOUCH
    Column(verticalArrangement = Arrangement.spacedBy(16.dp)) {
        ModePicker(prefs.mode) { model.store.setPrefs { copy(mode = it) } }
        Rows(
            listOf(
                t("單指滑動") to if (touch) t("游標跟著手指") else t("移動游標"),
                t("點一下") to t("左鍵"),
                t("點兩下") to t("雙擊"),
                t("點一下再按住拖") to t("拖曳、選取文字"),
                t("長按") to t("右鍵"),
                t("雙指開合、移動") to t("縮放、移動畫面"),
                t("三指滑動") to t("捲動"),
                t("三指點一下") to t("中鍵"),
                t("從邊緣往內滑") to t("打開選單"),
                t("不放手滑到功能上") to t("選那個功能"),
            ),
        )
        PaperButton(t("練習手勢"), onTutorial, Modifier.testTag("practise"), Kind.GO)
    }
}

/** What the keys of a remote control do during a connection. */
@Composable
private fun RemoteKeys() = Rows(
    listOf(
        t("方向鍵") to t("移動游標"),
        t("確定鍵") to t("點一下"),
        t("按住確定鍵") to t("右鍵，在手機上是長按"),
        t("按住確定鍵加方向鍵") to t("拖曳"),
        t("推到上下邊緣") to t("捲動"),
        t("返回鍵") to t("打開選單"),
    ),
)

/** Names on the left, what belongs to them on the right. */
@Composable
fun Rows(rows: List<Pair<String, String>>) = Column(Modifier.fillMaxWidth().paper(paper.surface, 16f).padding(horizontal = 16.dp, vertical = 6.dp)) {
    for ((name, text) in rows) Row(
        Modifier.fillMaxWidth().padding(vertical = 9.dp).semantics(mergeDescendants = true) {}, Arrangement.spacedBy(12.dp),
    ) {
        Txt(name, Modifier.weight(0.42f), 15.sp, FontWeight.Bold)
        Txt(text, Modifier.weight(0.58f), 15.sp, digits = true)
    }
}
