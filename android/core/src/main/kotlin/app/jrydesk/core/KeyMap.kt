package app.jrydesk.core

object KeyMap {
    // Codes of the Linux kernel, which Android reports as scan codes: they name the place of a key, as KeyboardEvent.code does.
    private val SCAN: Map<Int, String> = buildMap {
        fun row(from: Int, vararg codes: String) = codes.forEachIndexed { i, code -> put(from + i, code) }
        fun letters(from: Int, text: String) = text.forEachIndexed { i, c -> put(from + i, "Key$c") }
        row(1, "Escape")
        (1..9).forEach { put(1 + it, "Digit$it") }
        row(11, "Digit0", "Minus", "Equal", "Backspace", "Tab")
        letters(16, "QWERTYUIOP")
        row(26, "BracketLeft", "BracketRight", "Enter", "ControlLeft")
        letters(30, "ASDFGHJKL")
        row(39, "Semicolon", "Quote", "Backquote", "ShiftLeft", "Backslash")
        letters(44, "ZXCVBNM")
        row(51, "Comma", "Period", "Slash", "ShiftRight", "NumpadMultiply", "AltLeft", "Space")
        (1..10).forEach { put(58 + it, "F$it") }
        row(
            69, "NumLock", "ScrollLock", "Numpad7", "Numpad8", "Numpad9", "NumpadSubtract", "Numpad4", "Numpad5", "Numpad6", "NumpadAdd",
            "Numpad1", "Numpad2", "Numpad3", "Numpad0", "NumpadDecimal",
        )
        row(86, "IntlBackslash", "F11", "F12", "IntlRo")
        row(92, "Convert", "KanaMode", "NonConvert")
        row(96, "NumpadEnter", "ControlRight", "NumpadDivide", "PrintScreen", "AltRight")
        row(102, "Home", "ArrowUp", "PageUp", "ArrowLeft", "ArrowRight", "End", "ArrowDown", "PageDown", "Insert", "Delete")
        row(117, "NumpadEqual")
        row(119, "Pause")
        row(121, "NumpadComma", "Lang1", "Lang2", "IntlYen", "MetaLeft", "MetaRight", "ContextMenu")
        (13..24).forEach { put(170 + it, "F$it") }
    }

    // KeyEvent.KEYCODE_*, for keys that come without a scan code: from an accessibility service, a test, or a soft keyboard.
    private val ANDROID: Map<Int, String> = buildMap {
        (0..9).forEach {
            put(7 + it, "Digit$it")
            put(144 + it, "Numpad$it")
        }
        ('A'..'Z').forEachIndexed { i, c -> put(29 + i, "Key$c") }
        (1..12).forEach { put(130 + it, "F$it") }
        putAll(
            mapOf(
                19 to "ArrowUp", 20 to "ArrowDown", 21 to "ArrowLeft", 22 to "ArrowRight", 55 to "Comma", 56 to "Period",
                57 to "AltLeft", 58 to "AltRight", 59 to "ShiftLeft", 60 to "ShiftRight", 61 to "Tab", 62 to "Space", 66 to "Enter",
                67 to "Backspace", 68 to "Backquote", 69 to "Minus", 70 to "Equal", 71 to "BracketLeft", 72 to "BracketRight",
                73 to "Backslash", 74 to "Semicolon", 75 to "Quote", 76 to "Slash", 82 to "ContextMenu", 92 to "PageUp",
                93 to "PageDown", 111 to "Escape", 112 to "Delete", 113 to "ControlLeft", 114 to "ControlRight",
                116 to "ScrollLock", 117 to "MetaLeft", 118 to "MetaRight", 120 to "PrintScreen", 121 to "Pause", 122 to "Home",
                123 to "End", 124 to "Insert", 143 to "NumLock", 154 to "NumpadDivide", 155 to "NumpadMultiply",
                156 to "NumpadSubtract", 157 to "NumpadAdd", 158 to "NumpadDecimal", 159 to "NumpadComma", 160 to "NumpadEnter",
                161 to "NumpadEqual",
            ),
        )
    }

    /** KeyboardEvent.code of a key of a hardware keyboard. Caps Lock is left out: the phone applies it to the text it produces. */
    fun codeOf(scanCode: Int, keyCode: Int): String? = SCAN[scanCode] ?: ANDROID[keyCode]

    private val BACK: Map<String, Int> by lazy { ANDROID.entries.associate { (key, code) -> code to key } }

    /** KeyEvent.KEYCODE_* of a code that came from elsewhere. */
    fun keyCodeOf(code: String): Int? = BACK[code]

    private val NON_TEXT: Set<String> = buildSet {
        addAll(
            listOf(
                "ArrowUp", "ArrowDown", "ArrowLeft", "ArrowRight", "Escape", "Tab", "Delete", "Insert", "Home", "End", "PageUp",
                "PageDown", "PrintScreen", "ContextMenu",
            ),
        )
        (1..24).forEach { add("F$it") }
        for (m in listOf("Control", "Alt", "Shift", "Meta")) {
            add(m + "Left")
            add(m + "Right")
        }
    }

    /**
     * While the text field has focus, keys that produce text (and Enter and Backspace) are left to it, so that input
     * methods work and nothing is sent twice.
     */
    fun isPhysicalKey(code: String, control: Boolean, meta: Boolean, composing: Boolean, textFieldFocused: Boolean): Boolean {
        if (composing || code.length !in 1..24 || !code.all(::isAlphanumeric)) return false
        // Alt+letter types a character on some layouts, so Alt alone does not make it a shortcut.
        return !textFieldFocused || code in NON_TEXT || control || meta
    }

    fun isModifier(code: String): Boolean = listOf("Control", "Shift", "Alt", "Meta").any(code::startsWith)

    private val PLAIN = mapOf(
        ' ' to "Space", '-' to "Minus", '=' to "Equal", '[' to "BracketLeft", ']' to "BracketRight", '\\' to "Backslash",
        ';' to "Semicolon", '\'' to "Quote", '`' to "Backquote", ',' to "Comma", '.' to "Period", '/' to "Slash",
    )
    private val SHIFTED = mapOf(
        '_' to "Minus", '+' to "Equal", '{' to "BracketLeft", '}' to "BracketRight", '|' to "Backslash", ':' to "Semicolon",
        '"' to "Quote", '~' to "Backquote", '<' to "Comma", '>' to "Period", '?' to "Slash", '!' to "Digit1", '@' to "Digit2",
        '#' to "Digit3", '$' to "Digit4", '%' to "Digit5", '^' to "Digit6", '&' to "Digit7", '*' to "Digit8", '(' to "Digit9", ')' to "Digit0",
    )

    /** Physical key for a typed character on a US layout, and whether it needs Shift. Null if there is none. */
    fun keyForChar(ch: String): Pair<String, Boolean>? {
        val c = ch.singleOrNull() ?: return null
        return when (c) {
            in 'a'..'z' -> "Key" + (c - 32) to false
            in 'A'..'Z' -> "Key$c" to true
            in '0'..'9' -> "Digit$c" to false
            else -> PLAIN[c]?.let { it to false } ?: SHIFTED[c]?.let { it to true }
        }
    }

    /** Codes for a character typed while modifiers are on, or null when it can only be sent as text. */
    fun comboForChar(mods: List<Modifier>, ch: String): List<String>? {
        if (mods.isEmpty()) return null
        val (code, shift) = keyForChar(ch) ?: return null
        return mods.map { it.code } + (if (shift && Modifier.SHIFT !in mods) listOf("ShiftLeft") else emptyList()) + code
    }
}
