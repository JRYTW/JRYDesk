package app.jrydesk.android.remote

import androidx.compose.foundation.background
import androidx.compose.foundation.gestures.awaitEachGesture
import androidx.compose.foundation.gestures.awaitFirstDown
import androidx.compose.foundation.gestures.waitForUpOrCancellation
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.draw.rotate
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.onClick
import androidx.compose.ui.semantics.role
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.unit.dp
import app.jrydesk.android.ui.Icon
import app.jrydesk.android.ui.Icons
import app.jrydesk.android.ui.paper
import app.jrydesk.core.NavKey
import app.jrydesk.core.t
import kotlinx.coroutines.delay

/** Three in a row, as on the remote control that lies in front of a television. */
@Composable
fun TvPad(onKey: (NavKey) -> Unit, modifier: Modifier) {
    val keys = listOf(
        listOf(Triple(NavKey.LOCK, Icons.POWER, t("關閉螢幕")), Triple(NavKey.UP, Icons.UP, t("上")), Triple(NavKey.MUTE, Icons.MUTE, t("靜音"))),
        listOf(Triple(NavKey.LEFT, Icons.BACK, t("左")), Triple(NavKey.OK, Icons.RING, t("確定")), Triple(NavKey.RIGHT, Icons.NEXT, t("右"))),
        listOf(Triple(NavKey.BACK, Icons.UNDO, t("返回")), Triple(NavKey.DOWN, Icons.UP, t("下")), Triple(NavKey.HOME, Icons.HOME, t("主畫面"))),
        listOf(Triple(NavKey.VOLUME_DOWN, Icons.QUIETER, t("降低音量")), Triple(NavKey.PLAY, Icons.PLAY, t("播放或暫停")), Triple(NavKey.VOLUME_UP, Icons.LOUDER, t("提高音量"))),
    )
    Column(modifier.paper(paper.surface, 22f, 1f).padding(10.dp).testTag("tv-pad"), Arrangement.spacedBy(6.dp)) {
        for (row in keys) Row(horizontalArrangement = Arrangement.spacedBy(6.dp)) { for ((key, icon, label) in row) PadKey(key, icon, label, onKey) }
    }
}

/** The arrows and the volume go on for as long as they are held. */
private val HELD = setOf(NavKey.UP, NavKey.DOWN, NavKey.LEFT, NavKey.RIGHT, NavKey.VOLUME_UP, NavKey.VOLUME_DOWN)

@Composable
private fun PadKey(key: NavKey, icon: Icons, label: String, onKey: (NavKey) -> Unit) {
    var down by remember { mutableStateOf(false) }
    if (down) LaunchedEffect(Unit) {
        onKey(key)
        if (key !in HELD) return@LaunchedEffect
        delay(450)
        while (true) {
            onKey(key)
            delay(110)
        }
    }
    Box(
        Modifier.size(62.dp, 54.dp).clip(RoundedCornerShape(14.dp)).background(if (down) paper.accent else paper.raise)
            .semantics {
                contentDescription = label
                role = Role.Button
                onClick { onKey(key); true }
            }
            .testTag("tv-${key.wire}")
            .pointerInput(key) {
                awaitEachGesture {
                    awaitFirstDown().consume()
                    down = true
                    try {
                        waitForUpOrCancellation()?.consume()
                    } finally {
                        down = false
                    }
                }
            },
        Alignment.Center,
    ) { Icon(icon, if (key == NavKey.DOWN) Modifier.rotate(180f) else Modifier, tint = if (down) paper.onAccent else paper.ink) }
}
