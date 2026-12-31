package app.jrydesk.android.ui

import android.graphics.Bitmap
import android.graphics.BitmapFactory
import android.graphics.Canvas
import android.util.Base64
import android.util.LruCache
import androidx.compose.foundation.Image
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.aspectRatio
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.produceState
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.ColorFilter
import androidx.compose.ui.graphics.ColorMatrix
import androidx.compose.ui.graphics.ImageBitmap
import androidx.compose.ui.graphics.asImageBitmap
import androidx.compose.ui.layout.ContentScale
import androidx.core.graphics.createBitmap
import androidx.core.graphics.scale
import app.jrydesk.core.PaperInk
import app.jrydesk.core.PaperPalette
import app.jrydesk.core.PaperScene
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext

fun PaperPalette.color(ink: PaperInk) = Color(0xFF000000 or this[ink].toLong())

/** The desktop backgrounds of the computers; a drawn landscape while one is unknown. */
object Covers {
    private const val SCALE = 2.5f
    private val known = LruCache<String, ImageBitmap>(60)

    private fun key(hostId: String, image: String?, soft: Boolean) = "$hostId ${image?.hashCode()} $soft"

    fun ready(hostId: String, image: String?, soft: Boolean): ImageBitmap? = known[key(hostId, image, soft)]

    /** `soft`: out of focus, by leaving out all details. */
    fun of(hostId: String, image: String? = null, soft: Boolean = false): ImageBitmap = ready(hostId, image, soft) ?: run {
        val whole = image?.let(::decode) ?: draw(hostId)
        (if (soft) whole.scale(16, 10) else whole).asImageBitmap().also { known.put(key(hostId, image, soft), it) }
    }

    private fun decode(image: String): Bitmap? = try {
        Base64.decode(image, Base64.DEFAULT).let { BitmapFactory.decodeByteArray(it, 0, it.size) }
    } catch (_: IllegalArgumentException) {
        null
    }

    private fun draw(hostId: String): Bitmap {
        val scene = PaperScene.of(hostId, 240.0, 150.0)
        val bitmap = createBitmap((240 * SCALE).toInt(), (150 * SCALE).toInt())
        val canvas = Canvas(bitmap)
        for (sheet in scene.sheets) {
            val depth = sheet.depth.toFloat()
            val paint = paperPaint(scene.palette.color(sheet.ink))
            if (depth > 0) paint.shadow((1 + depth * 5) * SCALE, (0.5f + depth * 3.4f) * SCALE, 0.42f)
            canvas.drawPath(sheet.toPath(SCALE), paint)
        }
        return bitmap
    }
}

private val GREY = ColorFilter.colorMatrix(ColorMatrix().apply { setToSaturation(0f) })

/** `off`: a computer that is switched off, without its colours. */
@Composable
fun Cover(hostId: String, image: String?, modifier: Modifier = Modifier, soft: Boolean = false, off: Boolean = false) {
    val picture by produceState(Covers.ready(hostId, image, soft), hostId, image, soft) {
        value = Covers.ready(hostId, image, soft) ?: withContext(Dispatchers.Default) { Covers.of(hostId, image, soft) }
    }
    Box(if (soft) modifier else modifier.aspectRatio(1.6f)) {
        picture?.let { Image(it, null, Modifier.fillMaxSize(), contentScale = ContentScale.Crop, alpha = if (off) 0.55f else 1f, colorFilter = if (off) GREY else null) }
    }
}
