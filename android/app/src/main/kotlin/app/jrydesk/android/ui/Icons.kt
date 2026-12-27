package app.jrydesk.android.ui

import androidx.compose.foundation.Canvas
import androidx.compose.foundation.layout.size
import androidx.compose.runtime.Composable
import androidx.compose.ui.Modifier
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Size
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.Path
import androidx.compose.ui.graphics.StrokeCap
import androidx.compose.ui.graphics.StrokeJoin
import androidx.compose.ui.graphics.drawscope.Fill
import androidx.compose.ui.graphics.drawscope.Stroke
import androidx.compose.ui.graphics.drawscope.scale
import androidx.compose.ui.graphics.vector.PathParser
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp

/** Drawn with one stroke in a square of 24, as in the web client. */
enum class Icons(private val data: String) {
    KEYBOARD("M4 6h16a1.5 1.5 0 0 1 1.5 1.5v9A1.5 1.5 0 0 1 20 18H4a1.5 1.5 0 0 1-1.5-1.5v-9A1.5 1.5 0 0 1 4 6ZM6.5 10h.01M10 10h.01M14 10h.01M17.5 10h.01M8 14.2h8"),
    DISPLAY("M4 4h16a1.5 1.5 0 0 1 1.5 1.5v9A1.5 1.5 0 0 1 20 16H4a1.5 1.5 0 0 1-1.5-1.5v-9A1.5 1.5 0 0 1 4 4ZM12 16v4M8 20h8"),
    QUALITY("M4 17V9M9.3 17V5M14.7 17v-6M20 17V7M3 20.5h18"),
    SOUND("M4 9.5v5h3.5L12 18.5v-13L7.5 9.5H4ZM15.5 9a4.2 4.2 0 0 1 0 6M18 6.5a8 8 0 0 1 0 11"),
    MUTE("M4 9.5v5h3.5L12 18.5v-13L7.5 9.5H4ZM16 9.5l5 5M21 9.5l-5 5"),
    CLIPBOARD("M9 4.5H6.5A1.5 1.5 0 0 0 5 6v13.5A1.5 1.5 0 0 0 6.5 21h11a1.5 1.5 0 0 0 1.5-1.5V6a1.5 1.5 0 0 0-1.5-1.5H15M9 3h6v3.5H9V3ZM9 12h6M9 16h4"),
    FOLDER("M3 7a1.5 1.5 0 0 1 1.5-1.5H9l2 2.5h8.5A1.5 1.5 0 0 1 21 9.5v8a1.5 1.5 0 0 1-1.5 1.5h-15A1.5 1.5 0 0 1 3 17.5V7Z"),
    FOLDER_UP("M3 7a1.500 1.500 0 0 1 1.500-1.500H9l2 2.500h8.500A1.500 1.500 0 0 1 21 9.500v8a1.500 1.500 0 0 1-1.500 1.500h-15A1.500 1.500 0 0 1 3 17.500V7ZM12 16.500v-5M9.500 13.500l2.500-2.500 2.500 2.500"),
    FILE("M6.5 3H14l4.5 4.5v12A1.5 1.5 0 0 1 17 21H6.5A1.5 1.5 0 0 1 5 19.5v-15A1.5 1.5 0 0 1 6.5 3ZM13.5 3v5h5"),
    PERSON("M12 5.300a3.900 3.900 0 1 1 0 7.800 3.900 3.900 0 0 1 0-7.800ZM4.600 21c.600-4 3.600-6.200 7.400-6.200s6.800 2.200 7.400 6.200"),
    PALETTE("M12 3.500a8.500 8.500 0 1 0 0 17c1.300 0 1.900-.9 1.900-1.800 0-1.300-1-1.600-1-2.700 0-.9.7-1.500 1.700-1.500h2.200a3.700 3.700 0 0 0 3.700-3.800C20.500 6.700 16.700 3.500 12 3.500ZM7.500 12.500h.01M9.500 8.200h.01M14.500 8.200h.01"),
    PHONE("M8 2.500h8A1.500 1.500 0 0 1 17.500 4v16a1.500 1.500 0 0 1-1.500 1.500H8A1.500 1.500 0 0 1 6.500 20V4A1.500 1.500 0 0 1 8 2.500ZM11 18.500h2"),
    DRIVE("M5.5 5h13L21 13.5v4a1.5 1.5 0 0 1-1.5 1.5h-15A1.5 1.5 0 0 1 3 17.5v-4L5.5 5ZM3 13.5h18M17 16.3h.01"),
    CHAT("M5 4.5h14A1.5 1.5 0 0 1 20.5 6v9a1.5 1.5 0 0 1-1.5 1.5h-7L7.5 20v-3.5H5A1.5 1.5 0 0 1 3.5 15V6A1.5 1.5 0 0 1 5 4.5Z"),
    POWER("M12 3v8.5M6.8 6.5a7.5 7.5 0 1 0 10.4 0"),
    HAND("M7 12V6.5a1.5 1.5 0 0 1 3 0V11M10 11V4.5a1.5 1.5 0 0 1 3 0V11M13 11V5.5a1.5 1.5 0 0 1 3 0V12M16 12V8.5a1.5 1.5 0 0 1 3 0V15a6 6 0 0 1-6 6c-3 0-4.5-1.5-6-4l-2.5-4a1.5 1.5 0 0 1 2.5-1.5L7 12"),
    CLOSE("M6 6l12 12M18 6 6 18"),
    BACK("M14.5 5 8 12l6.5 7"),
    UP("M12 19V5.5M6 11.5l6-6 6 6"),
    UPLOAD("M12 15.5V4M7 9l5-5 5 5M4 15v4a1.5 1.5 0 0 0 1.5 1.5h13A1.5 1.5 0 0 0 20 19v-4"),
    DOWNLOAD("M12 4v11.5M7 10.5l5 5 5-5M4 15v4a1.5 1.5 0 0 0 1.5 1.5h13A1.5 1.5 0 0 0 20 19v-4"),
    BOOKMARK("M7 3.5h10A1 1 0 0 1 18 4.5V20.500l-6-4.500-6 4.500V4.500A1 1 0 0 1 7 3.500Z"),
    MORE("M4.5 12a1 1 0 1 0 2 0a1 1 0 1 0-2 0M11 12a1 1 0 1 0 2 0a1 1 0 1 0-2 0M17.5 12a1 1 0 1 0 2 0a1 1 0 1 0-2 0"),
    SHIELD("M12 3.5 19 6v5.5c0 4.3-2.9 7.4-7 9-4.1-1.6-7-4.7-7-9V6l7-2.5ZM9 12l2.2 2.2L15.2 10"),
    EYE("M2.5 12S6 5.5 12 5.5 21.5 12 21.5 12 18 18.5 12 18.5 2.5 12 2.5 12ZM12 9.2a2.8 2.8 0 1 1 0 5.6 2.8 2.8 0 0 1 0-5.6Z"),
    EYE_OFF("M4 4l16 16M9.5 6a9.6 9.6 0 0 1 2.5-.5c6 0 9.5 6.5 9.5 6.5a16 16 0 0 1-2.7 3.4M6.3 7.8A15.7 15.7 0 0 0 2.5 12S6 18.5 12 18.5c1.5 0 2.9-.4 4-1M10 10.2a2.8 2.8 0 0 0 3.8 4"),
    DIGITS("M7 5.5h.01M12 5.5h.01M17 5.5h.01M7 11h.01M12 11h.01M17 11h.01M7 16.500h.01M12 16.500h.01M17 16.500h.01"),
    HIDE_KEYBOARD("M4 4h16a1.5 1.5 0 0 1 1.5 1.5v7A1.5 1.5 0 0 1 20 14H4a1.5 1.5 0 0 1-1.5-1.5v-7A1.5 1.5 0 0 1 4 4ZM7 7.5h.01M12 7.5h.01M17 7.5h.01M8 10.8h8M9 18l3 3 3-3"),
    SEND("M12 19.5V5M6 11l6-6 6 6"),
    CHECK("m5 12.5 4.5 4.5L19 7.5"),
    MOUSE("M12 3a6 6 0 0 1 6 6v6a6 6 0 0 1-12 0V9a6 6 0 0 1 6-6ZM12 7v3.5"),
    TOUCH("M9.5 12.5V6a1.75 1.75 0 0 1 3.5 0v5.5l4 .9a2.4 2.4 0 0 1 1.9 2.7l-.5 3.1A3.4 3.4 0 0 1 15 21h-2.600a4 4 0 0 1-3.300-1.700L5.800 14.700a1.500 1.500 0 0 1 2.300-1.900l1.400 1.500M6.200 7.500a5 5 0 0 1 10 0"),
    BOLT("M13 3 5.500 13.500H11L10 21l8-11h-5.500L13 3Z"),
    GEAR("M12 9a3 3 0 1 1 0 6 3 3 0 0 1 0-6ZM10.11 5.16L10.43 2.83L13.57 2.83L13.89 5.16L15.50 5.82L17.37 4.41L19.59 6.63L18.18 8.50L18.84 10.11L21.17 10.43L21.17 13.57L18.84 13.89L18.18 15.50L19.59 17.37L17.37 19.59L15.50 18.18L13.89 18.84L13.57 21.17L10.43 21.17L10.11 18.84L8.50 18.18L6.63 19.59L4.41 17.37L5.82 15.50L5.16 13.89L2.83 13.57L2.83 10.43L5.16 10.11L5.82 8.50L4.41 6.63L6.63 4.41L8.50 5.82Z"),
    SCAN("M4 8.500V4h4.500M15.500 4H20v4.500M20 15.500V20h-4.500M8.500 20H4v-4.500M8.500 8.500h7v7h-7v-7Z"),
    EXIT("M10 4H5.500A1.500 1.500 0 0 0 4 5.500v13A1.500 1.500 0 0 0 5.500 20H10M14.500 8l4.500 4-4.500 4M19 12H9.500"),
    IMAGE("M5 4h14a1.5 1.5 0 0 1 1.5 1.5v13A1.5 1.500 0 0 1 19 20H5a1.5 1.500 0 0 1-1.500-1.500v-13A1.500 1.500 0 0 1 5 4ZM4 17l5-5 4 4 2.500-2.500L20 18M15.500 8.500h.01"),
    PEN("M4 20l1-4.500L16 4.500a2.100 2.100 0 0 1 3 0l.500.500a2.100 2.100 0 0 1 0 3L8.500 19 4 20ZM13.500 7l3.500 3.500"),
    MARKER("M8.500 12.500 15 4l5 4-6.500 8.500-3.500.500-2-1.500.500-3ZM9 17l-1.500 2.500H4M4 21.500h16"),
    UNDO("M8.500 5 4 9.500 8.500 14M4.500 9.500H14a5 5 0 0 1 0 10h-4"),
    TRASH("M4.500 6.500h15M9.500 6V4h5v2M6.500 6.500l1 13.500h9l1-13.500M10.500 10.500v5.500M13.500 10.500v5.500"),
    RECORD("M12 3.500a8.500 8.500 0 1 1 0 17 8.500 8.500 0 0 1 0-17ZM12 9a3 3 0 1 1 0 6 3 3 0 0 1 0-6Z"),
    BLACKOUT("M4 4h16a1.500 1.500 0 0 1 1.500 1.500v9A1.500 1.500 0 0 1 20 16H4a1.500 1.500 0 0 1-1.500-1.500v-9A1.500 1.500 0 0 1 4 4ZM3 15 15 4M9 16 21 5M12 16v4M8 20h8"),
    TUNNEL("M7 8 3 12l4 4M17 8l4 4-4 4M3.500 12h17"),
    SYNC("M4 10a8 8 0 0 1 14-3l2 2.500M20 4.500v5h-5M20 14a8 8 0 0 1-14 3l-2-2.500M4 19.500v-5h5"),
    ADD("M12 5v14M5 12h14"),
    INFO("M12 3.5a8.5 8.5 0 1 1 0 17 8.5 8.5 0 0 1 0-17ZM12 11v5M12 8h.01"),
    SHARE("M12 14V3.5M8 7l4-4 4 4M8 10.5H6.5A1.5 1.5 0 0 0 5 12v7.5A1.5 1.5 0 0 0 6.5 21h11a1.5 1.5 0 0 0 1.5-1.5V12a1.5 1.5 0 0 0-1.5-1.5H16"),
    RELOAD("M19 5v5h-5M5 19v-5h5M18.500 10A7 7 0 0 0 6.200 7.500M5.500 14a7 7 0 0 0 12.300 2.500"),
    KEY("M8 10.500a4.500 4.500 0 1 0 0 9 4.500 4.500 0 0 0 0-9ZM11.200 11.800 20 3M16.500 6.500l3 3M14 9l2 2M8 15h.01"),
    PRINT("M7 8.500V3.500h10v5M7 17H5a1.500 1.500 0 0 1-1.500-1.500V10A1.500 1.500 0 0 1 5 8.500h14a1.500 1.500 0 0 1 1.500 1.500v5.500A1.500 1.500 0 0 1 19 17h-2M7 14h10v6.500H7V14Z"),
    SUN("M12 7.500a4.500 4.500 0 1 1 0 9 4.500 4.500 0 0 1 0-9ZM12 2.500v2M12 19.500v2M2.500 12h2M19.500 12h2M5.300 5.300l1.400 1.400M17.300 17.300l1.400 1.400M5.300 18.700l1.400-1.400M17.300 6.700l1.400-1.400"),
    MOON("M20 14.500A8.500 8.500 0 0 1 9.500 4a8.500 8.500 0 1 0 10.500 10.500Z"),
    NEXT("M9.500 5l6.500 7-6.500 7"),
    STAR("M12 3.500 14.700 9l6 .900-4.350 4.200 1 6L12 17.250 6.650 20.100l1-6L3.300 9.900l6-.900L12 3.500Z"),
    SPARKLE("M12 3.500 14 10l6.500 2-6.500 2-2 6.500L10 14l-6.500-2L10 10l2-6.500Z"),
    COPY("M9 8.500h10A1.500 1.500 0 0 1 20.500 10v9A1.500 1.500 0 0 1 19 20.500H9A1.500 1.500 0 0 1 7.500 19v-9A1.500 1.500 0 0 1 9 8.500ZM4.500 15.500H4A.500.500 0 0 1 3.500 15V5A1.500 1.500 0 0 1 5 3.500h9.500V5"),
    LIGHT("M8 3h8l-1.500 7v9.500a1 1 0 0 1-1 1h-3a1 1 0 0 1-1-1V10L8 3ZM8.500 6h7M12 12.500v2.500");

    val path: Path by lazy { PathParser().parsePathString(data).toPath() }
}

/** Says nothing to a screen reader: whatever it stands on has a name. */
@Composable
fun Icon(icon: Icons, modifier: Modifier = Modifier, size: Dp = 24.dp, tint: Color = LocalInk.current, filled: Boolean = false) {
    Canvas(modifier.size(size)) {
        scale(this.size.width / 24, Offset.Zero) {
            if (filled) drawPath(icon.path, tint, style = Fill)
            drawPath(icon.path, tint, style = Stroke(1.9f, cap = StrokeCap.Round, join = StrokeJoin.Round))
        }
    }
}

/** The mark of the app: a J and the square it controls, as in apps/host/scripts/make-icon.mjs. */
@Composable
fun Logo(modifier: Modifier = Modifier, size: Dp = 34.dp, ink: Color = paper.ink, signal: Color = Color(0xFFFF4B1F)) {
    Canvas(modifier.size(size)) {
        val k = this.size.width / 10
        fun bar(color: Color, left: Int, top: Int, right: Int, bottom: Int) =
            drawRect(color, Offset((left - 3) * k, (top - 3) * k), Size((right - left) * k, (bottom - top) * k))
        bar(ink, 9, 3, 12, 13)
        bar(ink, 4, 10, 12, 13)
        bar(ink, 4, 8, 7, 13)
        bar(signal, 4, 3, 7, 6)
    }
}
