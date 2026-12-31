package app.jrydesk.android.system

import androidx.core.content.ContextCompat
import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.app.Service
import android.content.Context
import android.content.Intent
import android.content.pm.ServiceInfo
import android.os.Build
import android.os.IBinder
import android.os.PowerManager
import app.jrydesk.android.MainActivity
import app.jrydesk.android.R
import app.jrydesk.android.app
import app.jrydesk.core.Phase
import app.jrydesk.core.t
import kotlinx.coroutines.Job
import kotlinx.coroutines.flow.combine
import kotlinx.coroutines.flow.distinctUntilChanged
import kotlinx.coroutines.launch

/** Keeps the connection, its transfers and tunnels alive while another app is in front, and says so. */
class SessionService : Service() {
    private data class Shown(val name: String, val lost: Boolean, val work: String)

    private var watching: Job? = null
    private val awake by lazy {
        (getSystemService(POWER_SERVICE) as PowerManager).newWakeLock(PowerManager.PARTIAL_WAKE_LOCK, "JRYDesk:session").apply { setReferenceCounted(false) }
    }

    override fun onBind(intent: Intent?): IBinder? = null

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        val model = app.model
        if (intent?.action == STOP) {
            model.session.disconnect()
            return START_NOT_STICKY
        }
        show(Shown(model.session.state.value.hostName, false, ""), first = true)
        watching?.cancel()
        watching = model.scope.launch {
            combine(model.session.state, model.session.transfers.state, model.session.tunnel.state) { state, files, tunnel ->
                if (state.phase != Phase.CONNECTED && state.phase != Phase.RECONNECTING) return@combine null
                val work = when {
                    state.recordingSince != null -> t("正在錄影")
                    files.transfers.any { it.running } -> t("正在傳輸檔案")
                    tunnel.open.values.sum() > 0 -> t("通道使用中")
                    else -> ""
                }
                Shown(state.hostName, state.phase == Phase.RECONNECTING, work)
            }.distinctUntilChanged().collect { shown ->
                if (shown == null) return@collect stopSelf()
                show(shown, first = false)
                // Without work, a sleeping phone may drop the connection; it comes back when the screen goes on.
                if (shown.work.isNotEmpty()) awake.acquire(MAX_AWAKE_MS) else awake.release()
            }
        }
        return START_NOT_STICKY
    }

    private fun show(s: Shown, first: Boolean) {
        val open = PendingIntent.getActivity(this, 0, Intent(this, MainActivity::class.java), PendingIntent.FLAG_IMMUTABLE)
        val stop = PendingIntent.getService(this, 0, Intent(this, SessionService::class.java).setAction(STOP), PendingIntent.FLAG_IMMUTABLE)
        val note = builder(this, CHANNEL)
            .setSmallIcon(R.drawable.ic_notification)
            .setColor(getColor(R.color.brand))
            .setContentTitle(if (s.lost) t("正在重新連線到 {name}", "name" to s.name) else t("已連線到 {name}", "name" to s.name))
            .setContentText(s.work.ifEmpty { t("點一下回到遠端畫面") })
            .setContentIntent(open)
            .setOngoing(true)
            .setCategory(Notification.CATEGORY_SERVICE)
            .addAction(Notification.Action.Builder(null, t("中斷連線"), stop).build())
            .apply { if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) setForegroundServiceBehavior(Notification.FOREGROUND_SERVICE_IMMEDIATE) }
            .build()
        when {
            !first -> (getSystemService(NOTIFICATION_SERVICE) as NotificationManager).notify(NOTE, note)
            Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q -> startForeground(NOTE, note, ServiceInfo.FOREGROUND_SERVICE_TYPE_CONNECTED_DEVICE)
            else -> startForeground(NOTE, note)
        }
    }

    /** Swiped away from the list of recent apps: nobody sees the connection any more. */
    override fun onTaskRemoved(rootIntent: Intent?) = app.model.session.disconnect()

    override fun onDestroy() {
        watching?.cancel()
        awake.release()
    }

    companion object {
        /** Android 7 has no channels. */
        fun builder(context: Context, channel: String): Notification.Builder =
            @Suppress("DEPRECATION") if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) Notification.Builder(context, channel) else Notification.Builder(context)

        const val CHANNEL = "session"
        const val QUESTIONS = "questions"
        private const val STOP = "app.jrydesk.android.STOP"
        private const val NOTE = 1
        private const val MAX_AWAKE_MS = 6 * 3_600_000L

        fun prepare(context: Context) {
            if (Build.VERSION.SDK_INT < Build.VERSION_CODES.O) return
            val channel = NotificationChannel(CHANNEL, t("連線中"), NotificationManager.IMPORTANCE_LOW).apply {
                description = t("連線、傳輸和通道在背景繼續時顯示")
                setShowBadge(false)
            }
            (context.getSystemService(NOTIFICATION_SERVICE) as NotificationManager).apply {
                createNotificationChannel(channel)
                createNotificationChannel(NotificationChannel(QUESTIONS, t("連線要求"), NotificationManager.IMPORTANCE_HIGH))
            }
        }

        fun start(context: Context) {
            ContextCompat.startForegroundService(context, Intent(context, SessionService::class.java))
        }
    }
}
