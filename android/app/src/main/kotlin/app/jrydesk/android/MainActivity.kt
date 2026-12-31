package app.jrydesk.android

import app.jrydesk.android.ui.insideTv
import android.Manifest
import android.annotation.SuppressLint
import android.content.Intent
import android.content.pm.PackageManager
import android.content.res.Configuration
import android.graphics.Color
import android.os.Build
import android.os.Bundle
import android.view.KeyEvent
import android.view.WindowManager
import androidx.activity.ComponentActivity
import androidx.activity.SystemBarStyle
import androidx.activity.compose.setContent
import androidx.activity.enableEdgeToEdge
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.animation.AnimatedVisibility
import androidx.compose.animation.EnterTransition
import androidx.compose.animation.core.tween
import androidx.compose.animation.fadeOut
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.safeDrawingPadding
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.ExperimentalComposeUiApi
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalView
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.semantics.testTagsAsResourceId
import androidx.core.view.WindowCompat
import androidx.core.view.WindowInsetsCompat
import androidx.core.view.WindowInsetsControllerCompat
import androidx.lifecycle.lifecycleScope
import app.jrydesk.android.home.ConnectForm
import app.jrydesk.android.home.ConnectScreen
import app.jrydesk.android.home.HomeScreen
import app.jrydesk.android.host.KnockCard
import app.jrydesk.android.home.InviteSheet
import app.jrydesk.android.remote.RemoteScreen
import app.jrydesk.android.ui.LocalDark
import app.jrydesk.android.ui.DeskTheme
import app.jrydesk.android.ui.Toasts
import app.jrydesk.android.ui.paper
import app.jrydesk.core.Phase
import app.jrydesk.core.t
import java.io.File
import java.io.IOException
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext

class MainActivity : ComponentActivity() {
    private val model get() = app.model
    private var keeping: File? = null
    private val place = registerForActivityResult(ActivityResultContracts.CreateDocument("*/*")) { uri ->
        val file = keeping
        keeping = null
        if (uri == null || file == null) return@registerForActivityResult
        lifecycleScope.launch {
            val ok = withContext(Dispatchers.IO) {
                try {
                    model.files.copy(file, uri)
                    true
                } catch (_: IOException) {
                    false
                }
            }
            model.session.toast(if (ok) t("已儲存") else t("無法儲存「{name}」", "name" to file.name))
        }
    }
    private val notifications = registerForActivityResult(ActivityResultContracts.RequestPermission()) {}

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        // Behind the status bar is the dark frame of the light box, by day and night.
        enableEdgeToEdge(SystemBarStyle.dark(Color.TRANSPARENT))
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) window.attributes.layoutInDisplayCutoutMode = WindowManager.LayoutParams.LAYOUT_IN_DISPLAY_CUTOUT_MODE_ALWAYS
        else if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.P) window.attributes.layoutInDisplayCutoutMode = WindowManager.LayoutParams.LAYOUT_IN_DISPLAY_CUTOUT_MODE_SHORT_EDGES
        // The overview of apps shows an empty page instead of the computer.
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) setRecentsScreenshotEnabled(false)
        model.askPlace = { name, file ->
            keeping = file
            place.launch(name)
        }
        // The overview of apps starts it with the intent of last time.
        if (savedInstanceState == null && intent.flags and Intent.FLAG_ACTIVITY_LAUNCHED_FROM_HISTORY == 0) receive(intent)
        setContent {
            val prefs by model.store.prefs.collectAsState()
            val tv by model.tv.collectAsState()
            DeskTheme(prefs.look, tv) { Screens(model, ::askForNotifications) }
        }
    }

    override fun onNewIntent(intent: Intent) {
        super.onNewIntent(intent)
        receive(intent)
    }

    override fun onConfigurationChanged(newConfig: Configuration) {
        super.onConfigurationChanged(newConfig)
        model.configurationChanged()
    }

    /** Text that another app shares: a link of a computer. Or the browser comes back from the sign-in. */
    private fun receive(intent: Intent) {
        // Any app can send one; what was not asked for from here is not even mentioned.
        if (intent.action == Intent.ACTION_VIEW) {
            if (model.account.finishSignIn(intent.dataString ?: return)) model.returned.value = true
            return
        }
        if (intent.action != Intent.ACTION_SEND) return
        val text = intent.getStringExtra(Intent.EXTRA_TEXT) ?: return
        if (!model.receive(text.trim())) model.session.toast(t("這不是 JRYDesk 的連結"))
    }

    private fun askForNotifications() {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.TIRAMISU || model.askedForNotifications) return
        if (checkSelfPermission(Manifest.permission.POST_NOTIFICATIONS) == PackageManager.PERMISSION_GRANTED) return
        model.askedForNotifications = true
        notifications.launch(Manifest.permission.POST_NOTIFICATIONS)
    }

    /** Where the system cannot leave out the overview alone, only while the app is not in front: the user may take pictures of it. */
    private fun hide(on: Boolean) {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.TIRAMISU) window.setFlags(if (on) WindowManager.LayoutParams.FLAG_SECURE else 0, WindowManager.LayoutParams.FLAG_SECURE)
    }

    override fun onResume() {
        super.onResume()
        hide(false)
    }

    override fun onPause() {
        hide(true)
        super.onPause()
    }

    override fun onStart() {
        super.onStart()
        model.enterForeground()
    }

    override fun onStop() {
        super.onStop()
        model.enterBackground()
    }

    override fun onWindowFocusChanged(hasFocus: Boolean) {
        super.onWindowFocusChanged(hasFocus)
        model.focusChanged(hasFocus)
    }

    /** Of the platform; only the class in between is not meant for others. */
    @SuppressLint("RestrictedApi")
    override fun dispatchKeyEvent(event: KeyEvent): Boolean = model.onKey?.invoke(event) == true || super.dispatchKeyEvent(event)
}

/** Longest look at the sunrise when no picture arrives. */
private const val PICTURE_MS = 8000L

@OptIn(ExperimentalComposeUiApi::class)
@Composable
private fun Screens(model: AppModel, askForNotifications: () -> Unit) {
    val state by model.session.state.collectAsState()
    val prefs by model.store.prefs.collectAsState()
    val invited by model.invited.collectAsState()
    val form = remember { ConnectForm() }
    val remote = state.phase == Phase.CONNECTED || state.phase == Phase.RECONNECTING
    var picture by remember(remote) { mutableStateOf(false) }
    FullScreen(remote)
    if (remote) LaunchedEffect(Unit) {
        delay(PICTURE_MS)
        picture = true
    }
    if (remote && prefs.helpSeen) LaunchedEffect(Unit) { askForNotifications() }
    Box(Modifier.fillMaxSize().background(if (remote) paper.stage else paper.background).semantics { testTagsAsResourceId = true }) {
        if (remote) RemoteScreen(model, state, picture) { picture = true }
        if (state.phase == Phase.IDLE) HomeScreen(model, form, askForNotifications)
        // Stays until the picture has arrived, and gives way to it.
        else AnimatedVisibility(!remote || !picture, enter = EnterTransition.None, exit = fadeOut(tween(420))) { ConnectScreen(model, state) }
        invited?.let { InviteSheet(model, it) }
        KnockCard(model)
        Toasts(model, state.toasts, Modifier.align(Alignment.TopCenter).safeDrawingPadding().insideTv())
    }
}

/** The remote screen has all of the display, and the display stays on: a long look must not end with a locked phone. */
@Composable
private fun FullScreen(on: Boolean) {
    val view = LocalView.current
    DisposableEffect(on) {
        val window = (view.context as MainActivity).window
        val bars = WindowCompat.getInsetsController(window, view)
        bars.systemBarsBehavior = WindowInsetsControllerCompat.BEHAVIOR_SHOW_TRANSIENT_BARS_BY_SWIPE
        view.keepScreenOn = on
        if (on) bars.hide(WindowInsetsCompat.Type.systemBars()) else bars.show(WindowInsetsCompat.Type.systemBars())
        onDispose { view.keepScreenOn = false }
    }
}

/** Dark symbols in the status bar while light paper is below it. */
@Composable
fun StatusBar(onPaper: Boolean) {
    val view = LocalView.current
    val dark = LocalDark.current
    DisposableEffect(onPaper, dark) {
        val bars = WindowCompat.getInsetsController((view.context as MainActivity).window, view)
        bars.isAppearanceLightStatusBars = onPaper && !dark
        onDispose { bars.isAppearanceLightStatusBars = false }
    }
}
