package app.jrydesk.android

import android.app.Activity
import android.app.Application
import android.content.Context
import android.os.Bundle
import app.jrydesk.android.system.SessionService
import app.jrydesk.core.ServerAddress

class App : Application() {
    val model by lazy {
        ServerAddress.moved(BuildConfig.FORMER_URL, BuildConfig.SERVER_URL)
        AppModel(this)
    }
    /** The one that is in front. */
    var activity: Activity? = null
        private set

    override fun onCreate() {
        super.onCreate()
        SessionService.prepare(this)
        registerActivityLifecycleCallbacks(object : ActivityLifecycleCallbacks {
            override fun onActivityResumed(a: Activity) {
                activity = a
            }

            override fun onActivityPaused(a: Activity) {
                if (activity === a) activity = null
            }

            override fun onActivityCreated(a: Activity, state: Bundle?) = Unit
            override fun onActivityStarted(a: Activity) = Unit
            override fun onActivityStopped(a: Activity) = Unit
            override fun onActivitySaveInstanceState(a: Activity, state: Bundle) = Unit
            override fun onActivityDestroyed(a: Activity) = Unit
        })
    }
}

val Context.app get() = applicationContext as App
