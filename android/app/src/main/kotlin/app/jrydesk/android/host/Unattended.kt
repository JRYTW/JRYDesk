package app.jrydesk.android.host

import android.accessibilityservice.AccessibilityService
import android.content.ComponentName
import android.content.Intent
import android.content.res.Resources
import android.os.Build
import android.view.accessibility.AccessibilityNodeInfo
import app.jrydesk.android.App
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Job
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch

/**
 * For a television nobody sits at: shares the screen again after a start of the device, and answers the question of Android about it.
 * Only when the owner has switched it on at the device, and only for the question that this app has just asked itself.
 */
class Unattended(private val app: App, private val scope: CoroutineScope, private val wanted: () -> Boolean, private val sharing: () -> Boolean) {
    private var trying: Job? = null

    /** `after`: the device may still be busy with its start. */
    fun begin(after: Long = 0) {
        if (trying?.isActive == true) return
        trying = scope.launch {
            delay(after)
            for (wait in WAITS) {
                if (!wanted() || sharing()) return@launch
                val control = ControlService.instance ?: return@launch
                val dialog = app.model.host.question().component
                control.startActivity(Intent(control, AskActivity::class.java).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_NO_ANIMATION))
                if (agree(dialog)) return@launch
                delay(wait)
            }
        }
    }

    fun end() {
        trying?.cancel()
        trying = null
    }

    private suspend fun agree(dialog: ComponentName?): Boolean {
        repeat(TRIES) { n ->
            delay(EVERY_MS)
            if (sharing()) return true
            val question = roots().firstOrNull { dialog != null && it.packageName == dialog.packageName && names(it) } ?: return@repeat
            val yes = yes(question)
            when {
                yes != null -> yes.performAction(AccessibilityNodeInfo.ACTION_CLICK)
                // From Android 14 on the buttons may not be visible to a service. The one that says yes is selected at first, as for a remote control.
                Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU && n % 5 == 4 && question.isFocusedWindow() -> ControlService.instance?.performGlobalAction(AccessibilityService.GLOBAL_ACTION_DPAD_CENTER)
            }
        }
        return sharing()
    }

    /** The dialog is not always the window that counts as the active one. */
    private fun roots(): List<AccessibilityNodeInfo> = ControlService.instance?.run { listOfNotNull(rootInActiveWindow) + windows.mapNotNull { it.root } }.orEmpty()

    private fun AccessibilityNodeInfo.isFocusedWindow() = window?.isFocused == true

    /** Every version of the question names the app; other questions of the system, which have the same buttons, do not. */
    private fun names(root: AccessibilityNodeInfo) = app.applicationInfo.loadLabel(app.packageManager).toString().let { label -> root.all().any { it.text?.contains(label) == true } }

    /** The button that says yes. Televisions have a dialog of their own, with two buttons that are only told apart by the one that cancels. */
    private fun yes(root: AccessibilityNodeInfo): AccessibilityNodeInfo? {
        root.findAccessibilityNodeInfosByViewId("android:id/button1").firstOrNull { it.isEnabled && it.isClickable }?.let { return it }
        val cancel = Resources.getSystem().getString(android.R.string.cancel)
        val buttons = root.all().filter { it.isClickable && it.isEnabled && it.className == "android.widget.Button" && !it.text.isNullOrBlank() }.toList()
        val (no, rest) = buttons.partition { it.text.toString().equals(cancel, true) || NO.containsMatchIn(it.viewIdResourceName.orEmpty()) }
        return rest.singleOrNull()?.takeIf { no.size == 1 }
    }

    private fun AccessibilityNodeInfo.all(): Sequence<AccessibilityNodeInfo> = sequence {
        yield(this@all)
        for (i in 0 until childCount) getChild(i)?.let { yieldAll(it.all()) }
    }

    private companion object {
        val NO = Regex("cancel|negative|button2", RegexOption.IGNORE_CASE)
        const val EVERY_MS = 400L
        const val TRIES = 25
        /** Some devices are slow to start; after that it is better to be quiet for a while. */
        val WAITS = listOf(5_000L, 20_000L, 60_000L, 300_000L, 900_000L)
    }
}
