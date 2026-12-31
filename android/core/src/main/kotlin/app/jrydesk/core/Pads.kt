package app.jrydesk.core

import kotlin.math.PI
import kotlin.math.hypot
import kotlin.math.sin

/** Keys on the screen, as in an emulator; the same data as pads.ts of the web client. */
enum class PadKind(override val wire: String) : Wire { KEY("key"), STICK("stick"), LOOK("look"), MOUSE("mouse") }

data class Pad(
    val id: Int, val kind: PadKind,
    /** The middle, 0 to 1 of the screen. */
    val x: Double, val y: Double,
    /** Width, in 1/400 of the short side of the screen. */
    val size: Double = when (kind) { PadKind.STICK -> 130.0; PadKind.LOOK -> 190.0; else -> 56.0 },
    /** KeyboardEvent.code; of a stick: up, left, down, right. */
    val codes: List<String> = when (kind) { PadKind.STICK -> Pads.WASD; PadKind.LOOK -> listOf("Backquote"); PadKind.KEY -> listOf("Space"); PadKind.MOUSE -> emptyList() },
    val button: MouseButton = MouseButton.LEFT,
    /** A tap holds it, the next one lets go. */
    val hold: Boolean = false,
)

data class PadSet(val id: Int, val name: String, val opacity: Double = 0.6, val pads: List<Pad> = emptyList())

data class PadBook(val sets: List<PadSet> = emptyList(), /** Which one is in use with a computer. */ val used: Map<String, Int> = emptyMap()) {
    fun usedWith(host: String): PadSet? = sets.find { it.id == used[host] }
    fun use(host: String, set: Int?) = copy(used = if (set == null) used - host else used + (host to set))
    fun save(set: PadSet) = copy(sets = if (sets.any { it.id == set.id }) sets.map { if (it.id == set.id) set else it } else sets + set)
    fun drop(set: Int) = PadBook(sets.filter { it.id != set }, used.filterValues { it != set })
    val nextId get() = (sets.maxOfOrNull { it.id } ?: 0) + 1
}

object Pads {
    val WASD = listOf("KeyW", "KeyA", "KeyS", "KeyD")
    val ARROWS = listOf("ArrowUp", "ArrowLeft", "ArrowDown", "ArrowRight")
    const val MIN_SIZE = 36.0
    const val MAX_SIZE = 260.0
    const val MAX_PADS = 30
    const val MAX_SETS = 20
    const val MAX_NAME = 30

    fun nextId(pads: List<Pad>) = (pads.maxOfOrNull { it.id } ?: 0) + 1

    /** Something to begin with, which fits most games. */
    fun starter(id: Int, name: String): PadSet {
        fun key(n: Int, x: Double, y: Double, size: Double, code: String) = Pad(n, PadKind.KEY, x, y, size, listOf(code))
        return PadSet(id, name, 0.6, listOf(
            Pad(1, PadKind.STICK, 0.13, 0.7), Pad(2, PadKind.LOOK, 0.66, 0.42), Pad(3, PadKind.MOUSE, 0.85, 0.57, 72.0), Pad(4, PadKind.MOUSE, 0.78, 0.78, 58.0, button = MouseButton.RIGHT),
            key(5, 0.92, 0.84, 62.0, "Space"), key(6, 0.05, 0.36, 50.0, "ShiftLeft"), key(7, 0.29, 0.86, 50.0, "ControlLeft"), key(8, 0.67, 0.87, 50.0, "KeyE"), key(9, 0.56, 0.87, 50.0, "KeyR"),
            key(10, 0.05, 0.1, 44.0, "Escape"),
        ))
    }

    private val NAMES = mapOf(
        "Escape" to "Esc", "Backspace" to "⌫", "CapsLock" to "Caps", "ShiftLeft" to "Shift", "ShiftRight" to "Shift R", "ControlLeft" to "Ctrl", "ControlRight" to "Ctrl R",
        "AltLeft" to "Alt", "AltRight" to "Alt R", "MetaLeft" to "Win", "ArrowUp" to "↑", "ArrowLeft" to "←", "ArrowDown" to "↓", "ArrowRight" to "→", "Backquote" to "`", "Minus" to "-", "Equal" to "=",
        "BracketLeft" to "[", "BracketRight" to "]", "Backslash" to "\\", "Semicolon" to ";", "Quote" to "'", "Comma" to ",", "Period" to ".", "Slash" to "/", "Delete" to "Del", "Insert" to "Ins",
        "PageUp" to "PgUp", "PageDown" to "PgDn",
    )

    fun name(code: String): String = NAMES[code] ?: code.removePrefix("Key").removePrefix("Digit").let { if (it.startsWith("Numpad")) "Num " + it.drop(6) else it }

    /** What one may choose. */
    val CODES: List<String> = ('A'..'Z').map { "Key$it" } + "1234567890".map { "Digit$it" } + listOf(
        "Space", "Enter", "Escape", "Tab", "Backspace", "ShiftLeft", "ControlLeft", "AltLeft", "CapsLock", "ArrowUp", "ArrowLeft", "ArrowDown", "ArrowRight",
        "Backquote", "Minus", "Equal", "BracketLeft", "BracketRight", "Semicolon", "Quote", "Comma", "Period", "Slash", "Backslash", "Insert", "Delete", "Home", "End", "PageUp", "PageDown",
    ) + (1..12).map { "F$it" }

    /** Which of up, left, down, right a stick means, from how far it is pushed (1: to its edge). */
    fun stick(dx: Double, dy: Double): List<Boolean> {
        val far = hypot(dx, dy)
        if (far < 0.25) return listOf(false, false, false, false)
        val part = sin(PI / 8) * far
        return listOf(dy < -part, dx < -part, dy > part, dx > part)
    }

    internal fun write(b: PadBook): Json = obj(
        "sets" to b.sets.map { s ->
            obj("id" to s.id, "name" to s.name, "opacity" to s.opacity, "pads" to s.pads.map { p ->
                obj("id" to p.id, "kind" to p.kind, "x" to p.x, "y" to p.y, "size" to p.size, "codes" to p.codes, "button" to p.button, "hold" to p.hold)
            })
        },
        "used" to Json.Obj(b.used.mapValues { Json.Num(it.value.toDouble()) }),
    )

    internal fun read(v: Json?): PadBook {
        val o = v.asObject() ?: return PadBook()
        val sets = (o["sets"] as? Json.Arr)?.items.orEmpty().take(MAX_SETS).mapNotNull { s ->
            val p = s.asObject() ?: return@mapNotNull null
            PadSet(
                p["id"].int(1, Int.MAX_VALUE.toLong())?.toInt() ?: return@mapNotNull null, p["name"].str(MAX_NAME) ?: return@mapNotNull null, p["opacity"].num(0.2, 1.0) ?: 0.6,
                (p["pads"] as? Json.Arr)?.items.orEmpty().take(MAX_PADS).mapNotNull(::pad),
            )
        }
        return PadBook(sets, o["used"].asObject()?.fields.orEmpty().mapNotNull { (k, n) -> n.int(1, Int.MAX_VALUE.toLong())?.toInt()?.takeIf { id -> sets.any { it.id == id } }?.let { k to it } }.toMap())
    }

    private fun pad(v: Json): Pad? {
        val o = v.asObject() ?: return null
        val kind = o["kind"].oneOf<PadKind>() ?: return null
        val usual = Pad(o["id"].int(1, Int.MAX_VALUE.toLong())?.toInt() ?: return null, kind, o["x"].num(0.0, 1.0) ?: 0.5, o["y"].num(0.0, 1.0) ?: 0.5)
        val codes = (o["codes"] as? Json.Arr)?.items.orEmpty().mapNotNull { c -> c.str(24, 1)?.takeIf { s -> s.all { it in 'A'..'Z' || it in 'a'..'z' || it in '0'..'9' } } }
        return usual.copy(
            size = o["size"].num(MIN_SIZE, MAX_SIZE) ?: usual.size, codes = codes.takeIf { it.size == usual.codes.size } ?: usual.codes,
            button = o["button"].oneOf<MouseButton>() ?: MouseButton.LEFT, hold = o["hold"].bool() ?: false,
        )
    }
}
