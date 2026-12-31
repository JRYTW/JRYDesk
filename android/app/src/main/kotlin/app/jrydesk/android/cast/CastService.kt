package app.jrydesk.android.cast

import androidx.core.content.ContextCompat
import android.app.Notification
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
import app.jrydesk.core.t

/** Says for as long as the screen is on a computer that it is, and ends it from anywhere. */
class CastService : Service() {
    override fun onBind(intent: Intent?): IBinder? = null

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        val cast = app.model.cast
        if (intent?.action == STOP) {
            cast.stop()
            return START_NOT_STICKY
        }
        val stop = PendingIntent.getService(this, 0, Intent(this, CastService::class.java).setAction(STOP), PendingIntent.FLAG_IMMUTABLE)
        val note = SessionService.builder(this, SessionService.CHANNEL)
            .setSmallIcon(R.drawable.ic_notification)
            .setColor(getColor(R.color.brand))
            .setContentTitle(t("正在投影到 {name}", "name" to cast.state.value.device?.name.orEmpty()))
            .setContentIntent(PendingIntent.getActivity(this, 2, Intent(this, MainActivity::class.java), PendingIntent.FLAG_IMMUTABLE))
            .setOngoing(true)
            .setCategory(Notification.CATEGORY_SERVICE)
            .addAction(Notification.Action.Builder(null, t("停止投影"), stop).build())
            .apply { if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) setForegroundServiceBehavior(Notification.FOREGROUND_SERVICE_IMMEDIATE) }
            .build()
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) startForeground(NOTE, note, ServiceInfo.FOREGROUND_SERVICE_TYPE_MEDIA_PROJECTION) else startForeground(NOTE, note)
        @Suppress("DEPRECATION")
        val data = intent?.getParcelableExtra<Intent>(DATA)
        if (data == null || !cast.share(data)) stopSelf()
        return START_NOT_STICKY
    }

    companion object {
        private const val STOP = "app.jrydesk.android.CAST_STOP"
        private const val DATA = "data"
        private const val NOTE = 4

        fun start(context: Context, data: Intent) {
            ContextCompat.startForegroundService(context, Intent(context, CastService::class.java).putExtra(DATA, data))
        }
    }
}
