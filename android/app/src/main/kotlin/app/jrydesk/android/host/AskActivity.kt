package app.jrydesk.android.host

import android.app.Activity
import android.content.ActivityNotFoundException
import android.content.Context
import android.content.Intent
import android.os.Build
import android.os.Bundle
import app.jrydesk.android.app

/** Asks the system to share the screen while the app itself is not open, or turns the screen on. Has nothing to show of its own. */
class AskActivity : Activity() {
    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        if (savedInstanceState != null) return
        if (intent.hasExtra(WAKE)) {
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O_MR1) setTurnScreenOn(true)
            window.decorView.postDelayed(::finish, 1_000)
            return
        }
        try {
            @Suppress("DEPRECATION")
            startActivityForResult(app.model.host.question(), 1)
        } catch (_: ActivityNotFoundException) {
            finish()
        }
    }

    @Deprecated("The library for the other way would make this more than it is.")
    override fun onActivityResult(request: Int, result: Int, data: Intent?) {
        app.model.host.begin(result, data)
        finish()
    }

    companion object {
        private const val WAKE = "wake"
        fun toWake(context: Context): Intent = Intent(context, AskActivity::class.java).putExtra(WAKE, true).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_NO_ANIMATION)
    }
}
