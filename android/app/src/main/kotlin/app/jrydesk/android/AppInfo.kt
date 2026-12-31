package app.jrydesk.android

import app.jrydesk.core.ServerAddress
import app.jrydesk.core.UpdateKey

/** What the build put into the app. */
object AppInfo {
    const val VERSION = BuildConfig.VERSION_NAME
    const val BUILD = BuildConfig.VERSION_CODE
    /** The APK for televisions and projectors. */
    const val TV = BuildConfig.TV
    /** Null when jrydesk.config.json leaves it empty. */
    val server: ServerAddress? = ServerAddress.parseOrNull(BuildConfig.SERVER_URL)
    /** Without a key there is nothing to check a signature with, so updates are off. */
    val updateKey: UpdateKey? = UpdateKey.parse(BuildConfig.UPDATE_KEY)
    /** Where the server keeps the updates; not to be guessed. */
    const val UPDATES_FOLDER = BuildConfig.UPDATES_FOLDER
}
