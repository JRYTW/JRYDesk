package app.jrydesk.core

object ChannelLabel {
    const val INPUT = "input"
    const val CONTROL = "control"
    const val FILE = "file"
    const val TUNNEL = "tunnel"
}

enum class MouseButton(override val wire: String) : Wire { LEFT("left"), RIGHT("right"), MIDDLE("middle") }

/** A position on the active display, 0..1. */
data class NormPoint(val x: Double, val y: Double)

enum class TouchPhase(override val wire: String) : Wire { DOWN("down"), MOVE("move"), UP("up") }

/** client → host, on the `input` channel. */
sealed interface InputMessage {
    data class Move(val x: Double, val y: Double) : InputMessage
    data class Rel(val dx: Double, val dy: Double, /** As a mouse would report it, for games. */ val raw: Boolean = false) : InputMessage
    data class Button(val button: MouseButton, val down: Boolean, val at: NormPoint? = null) : InputMessage
    /** 120 = one notch; positive is down / right. */
    data class Wheel(val dx: Double, val dy: Double) : InputMessage
    data class Key(val code: String, val down: Boolean) : InputMessage
    data class Text(val text: String) : InputMessage
    /** Pressed in order, released in reverse. */
    data class Combo(val codes: List<String>) : InputMessage
    /** Feature `touch`. One of up to ten fingers. */
    data class Touch(val id: Int, val phase: TouchPhase, val x: Double, val y: Double) : InputMessage
    data object Release : InputMessage

    val json: Json
        get() = when (this) {
            is Move -> obj("t" to "move", "x" to x, "y" to y)
            is Rel -> obj("t" to "rel", "dx" to dx, "dy" to dy, "raw" to true.takeIf { raw })
            is Button -> obj("t" to "btn", "b" to button, "down" to down, "x" to at?.x, "y" to at?.y)
            is Wheel -> obj("t" to "wheel", "dx" to dx, "dy" to dy)
            is Key -> obj("t" to "key", "code" to code, "down" to down)
            is Text -> obj("t" to "text", "s" to text)
            is Combo -> obj("t" to "combo", "codes" to codes)
            is Touch -> obj("t" to "touch", "id" to id, "p" to phase, "x" to x, "y" to y)
            Release -> obj("t" to "release")
        }

    fun encode(): String = json.stringify()

    companion object {
        fun parse(text: String): InputMessage? {
            val o = message(text) ?: return null
            return when (o["t"].str(32)) {
                "move" -> Move(o["x"].num(0.0, 1.0) ?: return null, o["y"].num(0.0, 1.0) ?: return null)
                "rel" -> Rel(o["dx"].num(-10_000.0, 10_000.0) ?: return null, o["dy"].num(-10_000.0, 10_000.0) ?: return null, o["raw"].bool() ?: false)
                "btn" -> {
                    val button = o["b"].oneOf<MouseButton>() ?: return null
                    val down = o["down"].bool() ?: return null
                    if (o["x"] == null && o["y"] == null) return Button(button, down)
                    Button(button, down, NormPoint(o["x"].num(0.0, 1.0) ?: return null, o["y"].num(0.0, 1.0) ?: return null))
                }
                "wheel" -> Wheel(o["dx"].num(-12_000.0, 12_000.0) ?: return null, o["dy"].num(-12_000.0, 12_000.0) ?: return null)
                "key" -> Key(o["code"].code() ?: return null, o["down"].bool() ?: return null)
                "text" -> Text(o["s"].str(Limits.MAX_TEXT_CHARS, 1) ?: return null)
                "combo" -> Combo(o["codes"].list(6) { it.code() }?.takeIf { it.isNotEmpty() } ?: return null)
                "touch" -> Touch(o["id"].int(0, 9)?.toInt() ?: return null, o["p"].oneOf() ?: return null, o["x"].num(0.0, 1.0) ?: return null, o["y"].num(0.0, 1.0) ?: return null)
                "release" -> Release
                else -> null
            }
        }
    }
}
