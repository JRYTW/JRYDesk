package app.jrydesk.core

import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

private const val S = KeyboardBuffer.SENTINEL
private val BACK = KeyOp.Press("Backspace")
private val ENTER = KeyOp.Press("Enter")
private fun text(s: String) = KeyOp.Text(s)

class KeyboardBufferTest {
    private val b = KeyboardBuffer()
    private fun result(reset: String?, vararg ops: KeyOp) = KeyboardBuffer.Result(ops.asList(), reset)

    @Test fun sendsTypedCharactersOneByOne() {
        eq(result(null, text("a")), b.input(S + "a"))
        eq(result(null, text("b")), b.input(S + "ab"))
        eq(result(null, BACK), b.input(S + "a"))
    }

    @Test fun keepsSendingBackspaceInAnEmptyField() {
        repeat(3) { eq(result(S, BACK), b.input(S.drop(1))) }
        eq(result(S, BACK), b.input(""))
    }

    @Test fun countsADeletedWordByItsCharacters() {
        b.input(S + "ab 中😀")
        eq(listOf<KeyOp>(BACK, BACK), b.input(S + "ab ").ops)
    }

    @Test fun neverSplitsAnEmoji() {
        b.input(S + "😀")
        eq(listOf(BACK, text("😁")), b.input(S + "😁").ops)
    }

    @Test fun handlesReplacementOfEarlierText() {
        b.input(S + "teh")
        eq(listOf(BACK, BACK, text("he")), b.input(S + "the").ops)
    }

    @Test fun turnsLineBreaksIntoEnter() {
        b.input(S + "ls")
        eq(result(S, ENTER), b.input(S + "ls\n"))
        eq(listOf(text("a"), ENTER, text("b"), KeyOp.Press("Tab"), text("c")), b.input(S + "a\r\nb\tc").ops)
    }

    @Test fun typingIntoASelectedAllFieldDeletesNothing() = eq(listOf<KeyOp>(text("x")), b.input("x").ops)

    @Test fun sendsACompositionOnce() {
        b.compositionStart()
        for (s in listOf("ㄋ", "ㄋㄧˇ", "你")) eq(emptyList(), b.input(S + s).ops)
        eq(listOf<KeyOp>(text("你")), b.compositionEnd(S + "你"))
        eq(result(null), b.input(S + "你"))
    }

    @Test fun textThatOnlyAppearsAfterTheComposition() {
        b.compositionStart()
        b.input(S + "ni")
        eq(emptyList(), b.compositionEnd(S))
        eq(listOf<KeyOp>(text("你")), b.input(S + "你").ops)
    }

    @Test fun sendsNothingForAnAbandonedComposition() {
        b.compositionStart()
        b.input(S + "ㄋ")
        eq(emptyList(), b.compositionEnd(S))
    }

    @Test fun trimsOnlyWhenAskedAndNeverInsideAComposition() {
        b.compositionStart()
        val long = S + "字".repeat(200)
        b.compositionEnd(long)
        eq(result(S), b.input(long))
        b.compositionStart()
        b.input(long)
        assertNull(b.trim())
    }

    @Test fun waitsForZhuyinButNotForUnderlinedEnglish() {
        for ((text, language) in listOf("ㄋㄧ" to "zh", "ㄋㄧ" to null, "ni" to "zh", "に" to "ja", "한" to "ko", "你" to "en")) assertTrue(text, KeyboardBuffer.waits(text, language))
        for ((text, language) in listOf("hello" to "en", "über" to "de", "hello" to null, "x" to "fr")) assertFalse(text, KeyboardBuffer.waits(text, language))
    }
}

class ModifierTest {
    @Test fun onceLockedOff() {
        val m = StickyModifiers()
        val control = listOf(Modifier.CONTROL)
        m.tap(Modifier.CONTROL, 0.0)
        eq(control, m.take())
        eq(emptyList(), m.take())
        m.tap(Modifier.CONTROL, 1000.0)
        m.tap(Modifier.CONTROL, 1200.0)
        eq(StickyState.LOCKED, m.state(Modifier.CONTROL))
        eq(control, m.take())
        eq(control, m.take())
        m.tap(Modifier.CONTROL, 1300.0)
        eq(emptyList(), m.take())
        m.tap(Modifier.ALT, 3000.0)
        m.tap(Modifier.ALT, 4000.0)
        eq(emptyList(), m.take())
    }

    @Test fun takesInAFixedOrderAndClears() {
        val m = StickyModifiers()
        var changes = 0
        m.onChange = { changes++ }
        m.tap(Modifier.SHIFT, 0.0)
        m.tap(Modifier.CONTROL, 10.0)
        eq(listOf(Modifier.CONTROL, Modifier.SHIFT), m.take())
        eq(3, changes)
        m.tap(Modifier.META, 1000.0)
        m.clear()
        eq(emptyList(), m.take())
    }

    @Test fun buildsCombos() {
        val control = listOf(Modifier.CONTROL)
        eq(listOf("ControlLeft", "KeyC"), KeyMap.comboForChar(control, "c"))
        eq(listOf("ControlLeft", "ShiftLeft", "KeyT"), KeyMap.comboForChar(control, "T"))
        eq(listOf("ShiftLeft", "Digit1"), KeyMap.comboForChar(listOf(Modifier.SHIFT), "!"))
        assertNull(KeyMap.comboForChar(control, "中"))
        assertNull(KeyMap.comboForChar(control, "\u212A"))
        assertNull(KeyMap.comboForChar(emptyList(), "c"))
    }

    @Test fun appliesTextWithModifiers() {
        val sent = ArrayList<InputMessage>()
        val s = InputSender({ sent += it }, { false })
        val m = StickyModifiers()
        m.tap(Modifier.CONTROL, 0.0)
        s.apply(listOf(text("c"), text("中"), text("ab"), ENTER), m)
        m.tap(Modifier.ALT, 1000.0)
        s.press("F4", m)
        m.tap(Modifier.CONTROL, 5000.0)
        s.apply(listOf(text("中")), m)
        fun combo(vararg codes: String) = InputMessage.Combo(codes.asList())
        eq(
            listOf(combo("ControlLeft", "KeyC"), InputMessage.Text("中"), InputMessage.Text("ab"), combo("Enter"), combo("AltLeft", "F4"), InputMessage.Text("中")),
            sent,
        )
    }
}

class HardwareKeyTest {
    private fun physical(code: String, focused: Boolean, control: Boolean = false, meta: Boolean = false, composing: Boolean = false) =
        KeyMap.isPhysicalKey(code, control, meta, composing, focused)

    @Test fun leavesTextToTheField() {
        assertTrue(physical("KeyA", false) && physical("Enter", false) && !physical("", false))
        for (c in listOf("KeyA", "Enter", "Backspace", "Space")) assertFalse(c, physical(c, true))
        for (c in listOf("ArrowUp", "F5", "Escape", "Tab", "ShiftLeft")) assertTrue(c, physical(c, true))
        assertTrue(physical("KeyC", true, control = true) && physical("KeyC", true, meta = true))
        assertFalse(physical("ArrowUp", true, composing = true))
    }

    @Test fun mapsScanCodesOfTheKernel() {
        val want = mapOf(
            1 to "Escape", 2 to "Digit1", 11 to "Digit0", 14 to "Backspace", 15 to "Tab", 16 to "KeyQ", 25 to "KeyP", 28 to "Enter", 29 to "ControlLeft",
            30 to "KeyA", 38 to "KeyL", 39 to "Semicolon", 42 to "ShiftLeft", 43 to "Backslash", 44 to "KeyZ", 50 to "KeyM", 53 to "Slash", 54 to "ShiftRight",
            55 to "NumpadMultiply", 56 to "AltLeft", 57 to "Space", 59 to "F1", 68 to "F10", 69 to "NumLock", 71 to "Numpad7", 82 to "Numpad0", 83 to "NumpadDecimal",
            86 to "IntlBackslash", 87 to "F11", 88 to "F12", 96 to "NumpadEnter", 97 to "ControlRight", 99 to "PrintScreen", 100 to "AltRight", 102 to "Home",
            103 to "ArrowUp", 105 to "ArrowLeft", 106 to "ArrowRight", 107 to "End", 108 to "ArrowDown", 110 to "Insert", 111 to "Delete", 119 to "Pause",
            125 to "MetaLeft", 126 to "MetaRight", 127 to "ContextMenu", 183 to "F13", 194 to "F24",
        )
        for ((scan, code) in want) eq(code, KeyMap.codeOf(scan, 0), "$scan")
        // Caps Lock (58) stays with the phone, volume keys and power too.
        for (scan in listOf(0, -1, 58, 113, 114, 115, 116, 240, 9999)) assertNull("$scan", KeyMap.codeOf(scan, 0))
    }

    @Test fun mapsKeysWithoutAScanCode() {
        val want = mapOf(7 to "Digit0", 16 to "Digit9", 29 to "KeyA", 54 to "KeyZ", 66 to "Enter", 67 to "Backspace", 111 to "Escape", 131 to "F1", 142 to "F12", 144 to "Numpad0", 153 to "Numpad9")
        for ((key, code) in want) eq(code, KeyMap.codeOf(0, key), "$key")
        // Back, home, volume.
        for (key in listOf(3, 4, 24, 25, 26, 115)) assertNull("$key", KeyMap.codeOf(0, key))
        for (key in 0..400) KeyMap.codeOf(key, key)?.let { assertNotNull(it, InputMessage.parse(InputMessage.Key(it, true).encode())) }
    }
}
