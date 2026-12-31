package app.jrydesk.android.ui

import android.text.format.DateFormat
import androidx.compose.runtime.Composable
import androidx.compose.ui.platform.LocalContext
import app.jrydesk.android.Words
import java.text.SimpleDateFormat
import java.util.Date

// The formats of the system follow its own language, which need not be the one of the app.

fun dateText(at: Long): String = java.text.DateFormat.getDateInstance(java.text.DateFormat.MEDIUM, Words.locale).format(Date(at))

@Composable
fun timeText(at: Long): String {
    val pattern = DateFormat.getBestDateTimePattern(Words.locale, if (DateFormat.is24HourFormat(LocalContext.current)) "Hm" else "hm")
    return SimpleDateFormat(pattern, Words.locale).format(Date(at))
}
