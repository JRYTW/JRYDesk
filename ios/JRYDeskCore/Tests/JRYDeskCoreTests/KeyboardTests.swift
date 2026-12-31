import Testing
@testable import JRYDeskCore

private let S = "\u{200B}\u{200B}\u{200B}\u{200B}"
private let back = KeyOp.press("Backspace"), enter = KeyOp.press("Enter")

@MainActor @Suite struct KeyboardBufferTests {
  let b = KeyboardBuffer()
  typealias R = KeyboardBuffer.Result

  @Test func sentinel() { #expect(KeyboardBuffer.sentinel.utf16.elementsEqual(S.utf16)) }
  @Test func sendsTypedCharactersOneByOne() {
    #expect(b.input(S + "a") == R(ops: [.text("a")], reset: nil))
    #expect(b.input(S + "ab") == R(ops: [.text("b")], reset: nil))
    #expect(b.input(S + "a") == R(ops: [back], reset: nil))
  }
  @Test func keepsSendingBackspaceInAnEmptyField() {
    for _ in 0..<3 { #expect(b.input("\u{200B}\u{200B}\u{200B}") == R(ops: [back], reset: S)) }
    #expect(b.input("") == R(ops: [back], reset: S))
  }
  @Test func countsADeletedWordByItsCharacters() {
    _ = b.input(S + "ab 中😀")
    #expect(b.input(S + "ab ").ops == [back, back])
  }
  @Test func neverSplitsAnEmoji() {
    _ = b.input(S + "😀")
    #expect(b.input(S + "😁").ops == [back, .text("😁")])
  }
  @Test func handlesReplacementOfEarlierText() {
    _ = b.input(S + "teh")
    #expect(b.input(S + "the").ops == [back, back, .text("he")])
  }
  @Test func turnsLineBreaksIntoEnter() {
    _ = b.input(S + "ls")
    #expect(b.input(S + "ls\n") == R(ops: [enter], reset: S))
    #expect(b.input(S + "a\r\nb\tc").ops == [.text("a"), enter, .text("b"), .press("Tab"), .text("c")])
  }
  @Test func typingIntoASelectedAllFieldDeletesNothing() { #expect(b.input("x").ops == [.text("x")]) }
  @Test func compositionInChromeOrder() {
    b.compositionStart()
    #expect(b.input(S + "ㄋ").ops == [])
    #expect(b.input(S + "ㄋㄧˇ").ops == [])
    #expect(b.input(S + "你").ops == [])
    #expect(b.compositionEnd(S + "你") == [.text("你")])
  }
  @Test func compositionInWebKitOrder() {
    b.compositionStart()
    _ = b.input(S + "ni")
    _ = b.input(S)
    _ = b.input(S + "你")
    #expect(b.compositionEnd(S + "你") == [.text("你")])
    #expect(b.input(S + "你") == R(ops: [], reset: nil))
  }
  @Test func textThatOnlyAppearsAfterTheComposition() {
    b.compositionStart()
    _ = b.input(S + "ni")
    #expect(b.compositionEnd(S) == [])
    #expect(b.input(S + "你").ops == [.text("你")])
  }
  @Test func sendsNothingForAnAbandonedComposition() {
    b.compositionStart()
    _ = b.input(S + "ㄋ")
    #expect(b.compositionEnd(S) == [])
  }
  @Test func trimsOnlyWhenAskedAndNeverInsideAComposition() {
    b.compositionStart()
    let long = S + String(repeating: "字", count: 200)
    _ = b.compositionEnd(long)
    #expect(b.input(long) == R(ops: [], reset: S))
    b.compositionStart()
    _ = b.input(long)
    #expect(b.trim() == nil)
  }
}

@MainActor @Suite struct ModifierTests {
  @Test func onceLockedOff() {
    let m = StickyModifiers()
    m.tap(.control, t: 0)
    #expect(m.take() == [.control])
    #expect(m.take() == [])
    m.tap(.control, t: 1000)
    m.tap(.control, t: 1200)
    #expect(m.state(.control) == .locked)
    #expect(m.take() == [.control])
    #expect(m.take() == [.control])
    m.tap(.control, t: 1300)
    #expect(m.take() == [])
    m.tap(.alt, t: 3000)
    m.tap(.alt, t: 4000)
    #expect(m.take() == [])
  }
  @Test func takesInAFixedOrderAndClears() {
    let m = StickyModifiers()
    var changes = 0
    m.onChange = { changes += 1 }
    m.tap(.shift, t: 0)
    m.tap(.control, t: 10)
    #expect(m.take() == [.control, .shift])
    #expect(changes == 3)
    m.tap(.meta, t: 1000)
    m.clear()
    #expect(m.take() == [])
  }
  @Test func buildsCombos() {
    #expect(KeyMap.comboForChar([.control], "c") == ["ControlLeft", "KeyC"])
    #expect(KeyMap.comboForChar([.control], "T") == ["ControlLeft", "ShiftLeft", "KeyT"])
    #expect(KeyMap.comboForChar([.shift], "!") == ["ShiftLeft", "Digit1"])
    #expect(KeyMap.comboForChar([.control], "中") == nil)
    #expect(KeyMap.comboForChar([.control], "\u{212A}") == nil)
    #expect(KeyMap.comboForChar([], "c") == nil)
  }
  @Test func appliesTextWithModifiers() {
    var sent: [InputMessage] = []
    let s = InputSender(transmit: { sent.append($0) }, congested: { false })
    let m = StickyModifiers()
    m.tap(.control, t: 0)
    s.apply([.text("c"), .text("中"), .text("ab"), .press("Enter")], sticky: m)
    m.tap(.alt, t: 1000)
    s.press("F4", sticky: m)
    m.tap(.control, t: 5000)
    s.apply([.text("中")], sticky: m)
    #expect(sent == [.combo(["ControlLeft", "KeyC"]), .text("中"), .text("ab"), .combo(["Enter"]), .combo(["AltLeft", "F4"]), .text("中")])
  }
}

@Suite struct HardwareKeyTests {
  func physical(_ code: String, _ focused: Bool, control: Bool = false, command: Bool = false, composing: Bool = false) -> Bool {
    KeyMap.isPhysicalKey(code: code, control: control, command: command, composing: composing, textFieldFocused: focused)
  }
  @Test func sendsEveryKeyWithoutATextField() {
    #expect(physical("KeyA", false) && physical("Enter", false))
    #expect(!physical("", false) && !physical("Unidentified", false) && !physical("CapsLock", false))
  }
  @Test func leavesTextToTheField() {
    for c in ["KeyA", "Enter", "Backspace", "Space"] { #expect(!physical(c, true)) }
    for c in ["ArrowUp", "F5", "Escape", "Tab", "ShiftLeft"] { #expect(physical(c, true)) }
    #expect(physical("KeyC", true, control: true) && physical("KeyC", true, command: true))
    #expect(!physical("ArrowUp", true, composing: true))
  }
  @Test func mapsCommandToControl() {
    #expect(KeyMap.mapHardwareCode("MetaRight") == "ControlLeft")
    #expect(KeyMap.mapHardwareCode("KeyA") == "KeyA")
    #expect(KeyMap.code(forHIDUsage: 0xE3) == "ControlLeft" && KeyMap.code(forHIDUsage: 0xE7) == "ControlLeft")
  }
  @Test func mapsHIDUsages() {
    let want: [Int: String] = [
      0x04: "KeyA", 0x1D: "KeyZ", 0x1E: "Digit1", 0x26: "Digit9", 0x27: "Digit0", 0x28: "Enter", 0x2A: "Backspace", 0x2C: "Space", 0x31: "Backslash", 0x35: "Backquote",
      0x38: "Slash", 0x3A: "F1", 0x45: "F12", 0x4C: "Delete", 0x4F: "ArrowRight", 0x52: "ArrowUp", 0x59: "Numpad1", 0x61: "Numpad9", 0x62: "Numpad0", 0x68: "F13", 0x73: "F24", 0xE0: "ControlLeft", 0xE6: "AltRight",
    ]
    for (k, v) in want { #expect(KeyMap.code(forHIDUsage: k) == v) }
    for k in [-1, 0, 1, 3, 0x39, 0xE8, 0xFFFF, Int.max, Int.min] { #expect(KeyMap.code(forHIDUsage: k) == nil) }
    for k in 0...0xFF { if let c = KeyMap.code(forHIDUsage: k) { #expect(InputMessage.parse(InputMessage.key(code: c, down: true).encode()) != nil) } }
  }
}
