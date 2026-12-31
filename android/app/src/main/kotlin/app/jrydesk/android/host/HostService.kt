package app.jrydesk.android.host

import androidx.core.content.ContextCompat
import android.app.Notification
import android.app.NotificationManager
import android.app.PendingIntent
import android.app.Service
import android.content.Context
import android.content.Intent
import android.content.pm.ServiceInfo
import android.os.Build
import android.os.IBinder
import app.jrydesk.android.MainActivity
import app.jrydesk.android.R
import app.jrydesk.android.app
import app.jrydesk.android.system.SessionService
import app.jrydesk.core.SessionLevel
import app.jrydesk.core.host.HostState
import app.jrydesk.core.host.HostStatus
import app.jrydesk.core.host.Way
import app.jrydesk.core.t
import kotlinx.coroutines.Job
import kotlinx.coroutines.flow.combine
import kotlinx.coroutines.launch

/** Says for as long as others can see this phone that they can, and lets the user end it from anywhere. */
class HostService : Service() {
    private var watching: Job? = null

    override fun onBind(intent: Intent?): IBinder? = null

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        val host = app.model.host
        when (intent?.action) {
            STOP -> host.stop()
            YES -> host.answer(true)
            VIEW -> host.answer(true, level = SessionLevel.VIEW)
            NO -> host.answer(false)
            else -> {
                val note = note(host.state.value)
                if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) startForeground(NOTE, note, ServiceInfo.FOREGROUND_SERVICE_TYPE_MEDIA_PROJECTION) else startForeground(NOTE, note)
                @Suppress("DEPRECATION")
                val data = intent?.getParcelableExtra<Intent>(DATA)
                if (data == null || !host.share(data)) stopSelf()
                else {
                    watching?.cancel()
                    watching = app.model.scope.launch {
                        combine(host.state, app.model.front) { s, front -> s to front }.collect { (s, front) -> tell(s, front) }
                    }
                }
            }
        }
        return START_NOT_STICKY
    }

    private fun act(action: String) = PendingIntent.getService(this, 0, Intent(this, HostService::class.java).setAction(action), PendingIntent.FLAG_IMMUTABLE)

    private var asked: String? = null

    private fun tell(s: HostState, front: Boolean) {
        if (s.status == HostStatus.OFF) return
        val notes = getSystemService(NotificationManager::class.java)
        notes.notify(NOTE, note(s))
        // In the app itself, or above all others where that is allowed, the question is a card.
        val knock = s.knock?.takeIf { !front && ControlService.instance == null }
        if (knock?.id == asked) return
        asked = knock?.id
        if (knock == null) notes.cancel(QUESTION)
        else notes.notify(QUESTION, begin(SessionService.QUESTIONS).setContentTitle(t("{name} 想要連線", "name" to knock.name)).setCategory(Notification.CATEGORY_CALL)
            .addAction(Notification.Action.Builder(null, t("允許"), act(YES)).build())
            .apply { if (s.levels[Way.PROMPT] != SessionLevel.VIEW) addAction(Notification.Action.Builder(null, t("只能觀看"), act(VIEW)).build()) }
            .addAction(Notification.Action.Builder(null, t("拒絕"), act(NO)).build()).build())
    }

    private fun begin(channel: String) = SessionService.builder(this, channel)
        .setSmallIcon(R.drawable.ic_notification)
        .setColor(getColor(R.color.brand))
        .setContentIntent(PendingIntent.getActivity(this, 1, Intent(this, MainActivity::class.java), PendingIntent.FLAG_IMMUTABLE))

    private fun note(s: HostState): Notification {
        val guests = s.guests.joinToString("、") { it.name }
        return begin(SessionService.CHANNEL)
            .setContentTitle(when {
                app.model.tv.value -> if (guests.isEmpty()) t("其他裝置可以控制這台裝置") else t("{name} 正在控制這台裝置", "name" to guests)
                guests.isEmpty() -> t("其他裝置可以控制這支手機")
                else -> t("{name} 正在控制這支手機", "name" to guests)
            })
            .setOngoing(true)
            .setOnlyAlertOnce(true)
            .setCategory(Notification.CATEGORY_SERVICE)
            .addAction(Notification.Action.Builder(null, t("停止分享"), act(STOP)).build())
            .apply { if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) setForegroundServiceBehavior(Notification.FOREGROUND_SERVICE_IMMEDIATE) }
            .build()
    }

    override fun onDestroy() {
        watching?.cancel()
        getSystemService(NotificationManager::class.java).cancel(QUESTION)
    }

    companion object {
        private const val STOP = "app.jrydesk.android.HOST_STOP"
        private const val YES = "app.jrydesk.android.HOST_YES"
        private const val VIEW = "app.jrydesk.android.HOST_VIEW"
        private const val NO = "app.jrydesk.android.HOST_NO"
        private const val DATA = "data"
        private const val NOTE = 2
        private const val QUESTION = 3

        fun start(context: Context, data: Intent) {
            ContextCompat.startForegroundService(context, Intent(context, HostService::class.java).putExtra(DATA, data))
        }
    }
}
