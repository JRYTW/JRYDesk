package app.jrydesk.core

enum class Modifier(val code: String) { CONTROL("ControlLeft"), ALT("AltLeft"), SHIFT("ShiftLeft"), META("MetaLeft") }

enum class StickyState { OFF, ONCE, LOCKED }

/** Tap: once. A second tap soon after: locked. Any other tap: off. */
class StickyModifiers {
    private var states = Modifier.entries.associateWith { StickyState.OFF }
        set(value) {
            field = value
            onChange?.invoke()
        }
    private var tappedAt = Double.NEGATIVE_INFINITY
    var onChange: (() -> Unit)? = null

    val snapshot: Map<Modifier, StickyState> get() = states

    fun state(m: Modifier): StickyState = states.getValue(m)

    fun tap(m: Modifier, t: Double) {
        val quick = t - tappedAt < 400
        tappedAt = t
        states = states + (m to when (state(m)) {
            StickyState.OFF -> StickyState.ONCE
            StickyState.ONCE -> if (quick) StickyState.LOCKED else StickyState.OFF
            StickyState.LOCKED -> StickyState.OFF
        })
    }

    /** The modifiers for one action; the ones set to ONCE are used up. */
    fun take(): List<Modifier> {
        val on = Modifier.entries.filter { state(it) != StickyState.OFF }
        if (on.any { state(it) == StickyState.ONCE }) states = states.mapValues { if (it.value == StickyState.ONCE) StickyState.OFF else it.value }
        return on
    }

    fun clear() {
        states = Modifier.entries.associateWith { StickyState.OFF }
    }
}
