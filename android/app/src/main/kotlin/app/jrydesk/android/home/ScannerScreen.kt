package app.jrydesk.android.home

import android.Manifest
import android.content.Intent
import android.content.pm.PackageManager
import android.net.Uri
import android.provider.Settings
import android.util.Size
import android.view.HapticFeedbackConstants
import androidx.activity.compose.BackHandler
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.contract.ActivityResultContracts.RequestPermission
import androidx.camera.core.CameraSelector
import androidx.camera.core.ImageAnalysis
import androidx.camera.core.ImageProxy
import androidx.camera.core.Preview
import androidx.camera.core.resolutionselector.ResolutionSelector
import androidx.camera.core.resolutionselector.ResolutionStrategy
import androidx.camera.lifecycle.ProcessCameraProvider
import androidx.camera.lifecycle.awaitInstance
import androidx.camera.view.PreviewView
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.gestures.detectTapGestures
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.aspectRatio
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.safeDrawingPadding
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.alpha
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalView
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.compose.ui.viewinterop.AndroidView
import androidx.lifecycle.compose.LifecycleResumeEffect
import androidx.lifecycle.compose.LocalLifecycleOwner
import app.jrydesk.android.app
import app.jrydesk.android.ui.Icon
import app.jrydesk.android.ui.IconButton
import app.jrydesk.android.ui.Icons
import app.jrydesk.android.ui.Kind
import app.jrydesk.android.ui.PaperButton
import app.jrydesk.android.ui.Txt
import app.jrydesk.android.ui.color
import app.jrydesk.android.ui.paper
import app.jrydesk.core.t
import com.google.zxing.BarcodeFormat
import com.google.zxing.BinaryBitmap
import com.google.zxing.DecodeHintType
import com.google.zxing.LuminanceSource
import com.google.zxing.PlanarYUVLuminanceSource
import com.google.zxing.ReaderException
import com.google.zxing.common.HybridBinarizer
import com.google.zxing.qrcode.QRCodeReader
import java.util.concurrent.Executors
import kotlin.math.max
import kotlinx.coroutines.launch

private enum class Access { ASKING, GRANTED, DENIED, NO_CAMERA }

/** Full-screen QR scanner. `onCode` says whether it could use the text, which ends the scan. */
@Composable
fun ScannerScreen(onClose: () -> Unit, onCode: (String) -> Boolean) {
    val context = LocalContext.current
    val view = LocalView.current
    var access by remember {
        mutableStateOf(
            when {
                !context.packageManager.hasSystemFeature(PackageManager.FEATURE_CAMERA_ANY) -> Access.NO_CAMERA
                context.checkSelfPermission(Manifest.permission.CAMERA) == PackageManager.PERMISSION_GRANTED -> Access.GRANTED
                else -> Access.ASKING
            },
        )
    }
    var wrong by remember { mutableStateOf(false) }
    val ask = rememberLauncherForActivityResult(RequestPermission()) { access = if (it) Access.GRANTED else Access.DENIED }
    LaunchedEffect(Unit) { if (access == Access.ASKING) ask.launch(Manifest.permission.CAMERA) }
    // The user may have allowed it in the settings of the system meanwhile.
    LifecycleResumeEffect(Unit) {
        if (access == Access.DENIED && context.checkSelfPermission(Manifest.permission.CAMERA) == PackageManager.PERMISSION_GRANTED) access = Access.GRANTED
        onPauseOrDispose {}
    }
    BackHandler(onBack = onClose)
    Box(Modifier.fillMaxSize().background(Color.Black).pointerInput(Unit) { detectTapGestures {} }.testTag("scanner"), Alignment.Center) {
        when (access) {
            Access.ASKING -> Unit
            Access.GRANTED -> {
                Camera({ access = Access.NO_CAMERA }) { text ->
                    val ok = onCode(text)
                    wrong = !ok
                    if (ok) view.performHapticFeedback(HapticFeedbackConstants.VIRTUAL_KEY)
                    ok
                }
                Guide(wrong)
            }
            Access.DENIED -> Explanation(t("無法使用相機"), t("請在系統設定允許相機，或輸入電腦的 ID")) {
                PaperButton(t("開啟設定"), {
                    context.startActivity(Intent(Settings.ACTION_APPLICATION_DETAILS_SETTINGS, Uri.fromParts("package", context.packageName, null)))
                }, Modifier.widthIn(max = 240.dp), Kind.MAIN)
            }
            Access.NO_CAMERA -> Explanation(t("找不到相機"), t("請輸入電腦的 ID")) {}
        }
        Box(Modifier.align(Alignment.TopStart).safeDrawingPadding().padding(6.dp)) { IconButton(Icons.CLOSE, t("取消"), onClose, Modifier.testTag("scan-cancel"), Color.White) }
    }
}

@Composable
private fun Guide(wrong: Boolean) = Column(Modifier.safeDrawingPadding().padding(24.dp), Arrangement.spacedBy(20.dp), Alignment.CenterHorizontally) {
    Box(Modifier.weight(1f, fill = false).widthIn(max = 260.dp).aspectRatio(1f).border(4.dp, Color.White, RoundedCornerShape(28.dp)))
    Txt(
        if (wrong) t("這不是 JRYDesk 的 QR code") else t("對準電腦上的 QR code"),
        Modifier.paper(if (wrong) paper.dangerBackground else paper.surface, 13f).padding(horizontal = 16.dp, vertical = 12.dp),
        17.sp, FontWeight.SemiBold, if (wrong) paper.danger else paper.ink, TextAlign.Center,
    )
}

@Composable
private fun Explanation(title: String, text: String, action: @Composable () -> Unit) =
    Column(Modifier.safeDrawingPadding().padding(32.dp), Arrangement.spacedBy(12.dp), Alignment.CenterHorizontally) {
        Icon(Icons.SCAN, size = 40.dp, tint = Color.White)
        Txt(title, size = 20.sp, weight = FontWeight.Bold, color = Color.White)
        Txt(text, size = 15.sp, color = Color.White.copy(alpha = 0.8f), align = TextAlign.Center)
        action()
    }

@Composable
private fun Camera(onFailure: () -> Unit, onCode: (String) -> Boolean) {
    val context = LocalContext.current
    val owner = LocalLifecycleOwner.current
    val preview = remember { PreviewView(context) }
    AndroidView({ preview }, Modifier.fillMaxSize())
    val worker = remember { Executors.newSingleThreadExecutor() }
    val use = remember { Preview.Builder().build() }
    val analysis = remember {
        val size = ResolutionSelector.Builder().setResolutionStrategy(ResolutionStrategy(Size(1280, 720), ResolutionStrategy.FALLBACK_RULE_CLOSEST_HIGHER_THEN_LOWER)).build()
        ImageAnalysis.Builder().setResolutionSelector(size).build()
    }
    LaunchedEffect(Unit) {
        val cameras = try {
            ProcessCameraProvider.awaitInstance(context).also { all ->
                use.surfaceProvider = preview.surfaceProvider
                val back = CameraSelector.DEFAULT_BACK_CAMERA
                all.bindToLifecycle(owner, if (all.hasCamera(back)) back else CameraSelector.DEFAULT_FRONT_CAMERA, use, analysis)
            }
        } catch (_: Exception) {
            // No camera, a broken one, or one that a policy of the device has turned off: all the same to the user.
            return@LaunchedEffect onFailure()
        }
        var done = false
        analysis.setAnalyzer(worker) { image ->
            val text = image.use(::read) ?: return@setAnalyzer
            preview.post {
                if (!done && onCode(text)) {
                    done = true
                    cameras.unbind(use, analysis)
                }
            }
        }
    }
    DisposableEffect(Unit) {
        onDispose {
            analysis.clearAnalyzer()
            ProcessCameraProvider.getInstance(context).let { if (it.isDone) it.get().unbind(use, analysis) }
            worker.shutdown()
        }
    }
}

/** The text of a QR code in a camera picture, of which only the brightness counts. */
private fun read(image: ImageProxy): String? {
    val plane = image.planes[0]
    val bytes = ByteArray(plane.buffer.remaining()).also { plane.buffer.get(it) }
    // The last row may be shorter than the others.
    val height = minOf(image.height, (bytes.size + plane.rowStride - image.width) / plane.rowStride)
    val source = PlanarYUVLuminanceSource(bytes, plane.rowStride, height, 0, 0, image.width, height, false)
    return decode(source) ?: decode(source.invert())
}

internal fun decode(source: LuminanceSource): String? = try {
    QRCodeReader().decode(BinaryBitmap(HybridBinarizer(source)), mapOf(DecodeHintType.TRY_HARDER to true, DecodeHintType.POSSIBLE_FORMATS to listOf(BarcodeFormat.QR_CODE))).text
} catch (_: ReaderException) {
    null
}
