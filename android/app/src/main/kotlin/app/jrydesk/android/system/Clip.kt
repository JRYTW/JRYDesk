package app.jrydesk.android.system

import android.content.ClipData
import android.content.ClipDescription
import android.content.ClipboardManager
import android.content.Context
import android.net.Uri
import android.os.Build
import android.os.PersistableBundle

/** The clipboard of the phone. Reading works only while the app is in front, and the system tells the user. */
class Clip(context: Context) {
    private val manager = context.getSystemService(Context.CLIPBOARD_SERVICE) as ClipboardManager
    private val resolver = context.contentResolver

    fun copy(text: String, secret: Boolean = false) = manager.setPrimaryClip(
        ClipData.newPlainText("JRYDesk", text).apply {
            if (secret) description.extras = PersistableBundle().apply { putBoolean("android.content.extra.IS_SENSITIVE", true) }
        },
    )

    fun onChange(run: () -> Unit) = manager.addPrimaryClipChangedListener(run)

    fun copy(picture: Uri) = manager.setPrimaryClip(ClipData.newUri(resolver, "JRYDesk", picture))

    val text: String? get() = manager.primaryClip?.takeIf { it.itemCount > 0 }?.getItemAt(0)?.text?.toString()?.takeIf { it.isNotEmpty() }

    /** A picture or file on the clipboard. */
    val files: List<Uri>
        get() = manager.primaryClip?.let { clip -> (0 until clip.itemCount).mapNotNull { clip.getItemAt(it).uri } }.orEmpty().filter { it.scheme == "content" }

    /** Changes with everything that is copied; null: this app put it there. */
    val stamp: Long?
        get() = manager.primaryClipDescription?.takeIf { it.label != "JRYDesk" }?.let { if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) it.timestamp else (text ?: files).hashCode().toLong() }

    val hasFiles: Boolean
        get() = manager.primaryClipDescription?.let { d -> (0 until d.mimeTypeCount).any { !ClipDescription.compareMimeTypes(d.getMimeType(it), "text/*") } } ?: false
}
