import Foundation

public enum KeyMap {
  // MARK: hardware keyboard

  /// USB HID usage page 7 to KeyboardEvent.code.
  private static let hid: [Int: String] = {
    var m: [Int: String] = [
      0x27: "Digit0", 0x28: "Enter", 0x29: "Escape", 0x2A: "Backspace", 0x2B: "Tab", 0x2C: "Space", 0x2D: "Minus", 0x2E: "Equal",
      0x2F: "BracketLeft", 0x30: "BracketRight", 0x31: "Backslash", 0x32: "Backslash", 0x33: "Semicolon", 0x34: "Quote",
      0x35: "Backquote", 0x36: "Comma", 0x37: "Period", 0x38: "Slash", 0x46: "PrintScreen", 0x47: "ScrollLock", 0x48: "Pause",
      0x49: "Insert", 0x4A: "Home", 0x4B: "PageUp", 0x4C: "Delete", 0x4D: "End", 0x4E: "PageDown", 0x4F: "ArrowRight",
      0x50: "ArrowLeft", 0x51: "ArrowDown", 0x52: "ArrowUp", 0x53: "NumLock", 0x54: "NumpadDivide", 0x55: "NumpadMultiply",
      0x56: "NumpadSubtract", 0x57: "NumpadAdd", 0x58: "NumpadEnter", 0x62: "Numpad0", 0x63: "NumpadDecimal", 0x64: "IntlBackslash",
      0x65: "ContextMenu", 0x67: "NumpadEqual", 0x85: "NumpadComma", 0x87: "IntlRo", 0x88: "KanaMode", 0x89: "IntlYen",
      0x8A: "Convert", 0x8B: "NonConvert", 0x90: "Lang1", 0x91: "Lang2",
      0xE0: "ControlLeft", 0xE1: "ShiftLeft", 0xE2: "AltLeft", 0xE3: "MetaLeft",
      0xE4: "ControlRight", 0xE5: "ShiftRight", 0xE6: "AltRight", 0xE7: "MetaRight",
    ]
    for i in 0..<26 { m[0x04 + i] = "Key" + String(UnicodeScalar(UInt8(0x41 + i))) }
    for i in 0..<9 {
      m[0x1E + i] = "Digit\(i + 1)"
      m[0x59 + i] = "Numpad\(i + 1)"
    }
    for i in 0..<12 {
      m[0x3A + i] = "F\(i + 1)"
      m[0x68 + i] = "F\(i + 13)"
    }
    return m
  }()

  /// Takes UIKeyboardHIDUsage.rawValue. Caps Lock is left out: the phone applies it to the text it produces.
  public static func code(forHIDUsage usage: Int) -> String? { hid[usage].map(mapHardwareCode) }

  /// Command is where Apple keyboards have Ctrl, and Win+C or Win+V would do something else entirely.
  public static func mapHardwareCode(_ code: String) -> String {
    code == "MetaLeft" || code == "MetaRight" ? "ControlLeft" : code
  }

  private static let nonText: Set<String> = Set(
    ["ArrowUp", "ArrowDown", "ArrowLeft", "ArrowRight", "Escape", "Tab", "Delete", "Insert", "Home", "End", "PageUp", "PageDown",
     "PrintScreen", "ContextMenu"]
      + (1...24).map { "F\($0)" }
      + ["Control", "Alt", "Shift", "Meta"].flatMap { [$0 + "Left", $0 + "Right"] })

  /// While the text field has focus, keys that produce text (and Enter and Backspace) are left to it, so that input
  /// methods work and nothing is sent twice.
  public static func isPhysicalKey(code: String, control: Bool, command: Bool, composing: Bool, textFieldFocused: Bool) -> Bool {
    if composing { return false }
    guard (1...24).contains(code.utf8.count), code.utf8.allSatisfy(isAlphanumeric), code != "Unidentified", code != "CapsLock" else { return false }
    if !textFieldFocused || nonText.contains(code) { return true }
    // Option+letter types a character on Apple keyboards, so Alt alone does not make it a shortcut.
    return control || command
  }

  // MARK: characters

  private static let plain: [String: String] = [
    " ": "Space", "-": "Minus", "=": "Equal", "[": "BracketLeft", "]": "BracketRight", "\\": "Backslash",
    ";": "Semicolon", "'": "Quote", "`": "Backquote", ",": "Comma", ".": "Period", "/": "Slash",
  ]
  private static let shifted: [String: String] = [
    "_": "Minus", "+": "Equal", "{": "BracketLeft", "}": "BracketRight", "|": "Backslash", ":": "Semicolon",
    "\"": "Quote", "~": "Backquote", "<": "Comma", ">": "Period", "?": "Slash", "!": "Digit1", "@": "Digit2",
    "#": "Digit3", "$": "Digit4", "%": "Digit5", "^": "Digit6", "&": "Digit7", "*": "Digit8", "(": "Digit9", ")": "Digit0",
  ]

  /// Physical key for a typed character on a US layout, or nil if there is none.
  public static func keyForChar(_ ch: String) -> (code: String, shift: Bool)? {
    guard ch.utf8.count == 1, let b = ch.utf8.first else { return nil }
    switch b {
    case 0x61...0x7A: return ("Key" + ch.uppercased(), false)
    case 0x41...0x5A: return ("Key" + ch, true)
    case 0x30...0x39: return ("Digit" + ch, false)
    default: return plain[ch].map { ($0, false) } ?? shifted[ch].map { ($0, true) }
    }
  }

  /// Codes for a character typed while modifiers are on, or nil when it can only be sent as text.
  public static func comboForChar(_ mods: [Modifier], _ ch: String) -> [String]? {
    guard !mods.isEmpty, let key = keyForChar(ch) else { return nil }
    return mods.map(\.rawValue) + (key.shift && !mods.contains(.shift) ? ["ShiftLeft"] : []) + [key.code]
  }
}

// MARK: - text field

public enum KeyOp: Equatable, Sendable {
  case text(String)
  case press(String)
}

/// Compares a hidden text field with what was already sent. Because only the difference counts, it does not matter
/// whether the final text of a composition arrives before or after the composition ends: it is sent once.
@MainActor public final class KeyboardBuffer {
  public struct Result: Equatable, Sendable {
    public var ops: [KeyOp]
    /// Value to put in the field now (caret at the end), or nil to leave it alone.
    public var reset: String?
    public init(ops: [KeyOp], reset: String?) {
      self.ops = ops
      self.reset = reset
    }
  }

  private static let zwsp: UInt16 = 0x200B
  private static let guardUnits = [UInt16](repeating: zwsp, count: 4)
  /// Always present before the caret, so that Backspace in an "empty" field still produces an event.
  public static let sentinel = String(decoding: guardUnits, as: UTF16.self)
  private static let maxBuffer = 120

  private var value = KeyboardBuffer.guardUnits
  public private(set) var composing = false

  public init() {}

  public func compositionStart() { composing = true }

  /// Never asks for a reset: a change event with the full value may still follow, and after a reset it would look
  /// like new text. Call trim() in a later run loop turn instead.
  public func compositionEnd(_ value: String) -> [KeyOp] {
    composing = false
    return diff(value)
  }

  public func input(_ value: String) -> Result {
    if composing { return Result(ops: [], reset: nil) }
    let ops = diff(value)
    return Result(ops: ops, reset: ops.contains(.press("Enter")) ? clear() : trim())
  }

  /// The value to put in the field if it has grown long or lost its sentinel, else nil.
  public func trim() -> String? {
    if composing || (value.starts(with: Self.guardUnits) && value.count <= Self.maxBuffer) { return nil }
    return clear()
  }

  public func clear() -> String {
    composing = false
    value = Self.guardUnits
    return Self.sentinel
  }

  private func diff(_ text: String) -> [KeyOp] {
    let old = value
    let new = Array(text.utf16)
    value = new
    var prefix = zip(old, new).prefix { $0 == $1 }.count
    if prefix > 0, UTF16.isLeadSurrogate(old[prefix - 1]) { prefix -= 1 }
    let removed = String(decoding: old.dropFirst(max(prefix, Self.guardUnits.count)), as: UTF16.self).unicodeScalars.count
    var inserted: [UInt16] = []
    for u in new.dropFirst(prefix) where u != Self.zwsp {
      if u == 0x0A, inserted.last == 0x0D { inserted.removeLast() }
      inserted.append(u)
    }
    // Deleting into the sentinel means "delete something this field no longer knows": one Backspace per event.
    let deletes = removed > 0 ? removed : (prefix < Self.guardUnits.count && inserted.isEmpty ? 1 : 0)

    var ops = [KeyOp](repeating: .press("Backspace"), count: deletes)
    var part: [UInt16] = []
    func flush() {
      if !part.isEmpty { ops.append(.text(String(decoding: part, as: UTF16.self))) }
      part = []
    }
    for u in inserted {
      switch u {
      case 0x0A, 0x0D:
        flush()
        ops.append(.press("Enter"))
      case 0x09:
        flush()
        ops.append(.press("Tab"))
      default: part.append(u)
      }
    }
    flush()
    return ops
  }
}
