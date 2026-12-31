import Foundation

/// Keys on the screen, as in an emulator; the same data as pads.ts of the web client.
public enum PadKind: String, CaseIterable, Sendable { case key, stick, look, mouse }

public struct Pad: Equatable, Identifiable, Sendable {
  public let id: Int
  public let kind: PadKind
  /// The middle, 0 to 1 of the screen.
  public var x: Double
  public var y: Double
  /// Width, in 1/400 of the short side of the screen.
  public var size: Double
  /// KeyboardEvent.code; of a stick: up, left, down, right.
  public var codes: [String]
  public var button = MouseButton.left
  /// A tap holds it, the next one lets go.
  public var hold = false

  public init(_ id: Int, _ kind: PadKind, _ x: Double, _ y: Double, size: Double? = nil, codes: [String]? = nil, button: MouseButton = .left) {
    self.id = id
    self.kind = kind
    self.x = x
    self.y = y
    self.button = button
    switch kind {
    case .stick: (self.size, self.codes) = (size ?? 130, codes ?? Pads.wasd)
    case .look: (self.size, self.codes) = (size ?? 190, codes ?? ["Backquote"])
    case .key: (self.size, self.codes) = (size ?? 56, codes ?? ["Space"])
    case .mouse: (self.size, self.codes) = (size ?? 56, codes ?? [])
    }
  }
}

public struct PadSet: Equatable, Identifiable, Sendable {
  public let id: Int
  public var name: String
  public var opacity = 0.6
  public var pads: [Pad] = []

  public var nextId: Int { (pads.map(\.id).max() ?? 0) + 1 }
}

public struct PadBook: Equatable, Sendable {
  public private(set) var sets: [PadSet] = []
  /// Which one is in use with a computer.
  public private(set) var used: [String: Int] = [:]
  public init() {}

  public var nextId: Int { (sets.map(\.id).max() ?? 0) + 1 }
  public func usedWith(_ host: String) -> PadSet? { sets.first { $0.id == used[host] } }
  public mutating func use(_ host: String, _ set: Int?) { used[host] = set }
  public mutating func save(_ set: PadSet) {
    if let i = sets.firstIndex(where: { $0.id == set.id }) { sets[i] = set } else { sets.append(set) }
  }
  public mutating func drop(_ set: Int) {
    sets.removeAll { $0.id == set }
    used = used.filter { $0.value != set }
  }

  var json: JSON {
    let list = sets.map { s -> JSON in
      let pads = s.pads.map { p -> JSON in
        JSON.obj([
          "id": .number(Double(p.id)), "kind": .string(p.kind.rawValue), "x": .number(p.x), "y": .number(p.y), "size": .number(p.size),
          "codes": .array(p.codes.map { .string($0) }), "button": .string(p.button.rawValue), "hold": .bool(p.hold),
        ])
      }
      return JSON.obj(["id": .number(Double(s.id)), "name": .string(s.name), "opacity": .number(s.opacity), "pads": .array(pads)])
    }
    var map = JSONObject()
    map.pairs = used.sorted { $0.key < $1.key }.map { JSONObject.Pair(key: $0.key, value: .number(Double($0.value))) }
    return JSON.obj(["sets": .array(list), "used": .object(map)])
  }

  init(_ v: JSON?) {
    guard let o = v?.asObject else { return }
    func items(_ v: JSON?, _ max: Int) -> [JSON] {
      guard case .array(let list)? = v else { return [] }
      return Array(list.prefix(max))
    }
    sets = items(o["sets"], Pads.maxSets).compactMap { s in
      guard let p = s.asObject, let id = p["id"].int(1, 2_147_483_647), let name = p["name"].str(Pads.maxName) else { return nil }
      return PadSet(id: Int(id), name: name, opacity: p["opacity"].num(0.2, 1) ?? 0.6, pads: items(p["pads"], Pads.maxPads).compactMap { v in
        guard let q = v.asObject, let id = q["id"].int(1, 2_147_483_647), let kind = q["kind"].oneOf(PadKind.self) else { return nil }
        var pad = Pad(Int(id), kind, q["x"].num(0, 1) ?? 0.5, q["y"].num(0, 1) ?? 0.5, size: q["size"].num(Pads.sizes.lowerBound, Pads.sizes.upperBound))
        let codes = items(q["codes"], 4).compactMap { c in
          Optional(c).str(24, min: 1).flatMap { $0.utf8.allSatisfy { (48...57).contains($0) || (65...90).contains($0) || (97...122).contains($0) } ? $0 : nil }
        }
        if codes.count == pad.codes.count { pad.codes = codes }
        pad.button = q["button"].oneOf(MouseButton.self) ?? .left
        pad.hold = q["hold"].bool ?? false
        return pad
      })
    }
    for pair in o["used"]?.asObject?.pairs ?? [] {
      if let id = Optional(pair.value).int(1, 2_147_483_647), sets.contains(where: { $0.id == Int(id) }) { used[pair.key] = Int(id) }
    }
  }
}

public enum Pads {
  public static let wasd = ["KeyW", "KeyA", "KeyS", "KeyD"]
  public static let arrows = ["ArrowUp", "ArrowLeft", "ArrowDown", "ArrowRight"]
  public static let sizes = 36.0...260.0
  public static let maxPads = 30
  public static let maxSets = 20
  public static let maxName = 30

  /// Something to begin with, which fits most games.
  public static func starter(_ id: Int, _ name: String) -> PadSet {
    PadSet(id: id, name: name, pads: [
      Pad(1, .stick, 0.13, 0.7), Pad(2, .look, 0.66, 0.42), Pad(3, .mouse, 0.85, 0.57, size: 72), Pad(4, .mouse, 0.78, 0.78, size: 58, button: .right),
      Pad(5, .key, 0.92, 0.84, size: 62, codes: ["Space"]), Pad(6, .key, 0.05, 0.36, size: 50, codes: ["ShiftLeft"]), Pad(7, .key, 0.29, 0.86, size: 50, codes: ["ControlLeft"]),
      Pad(8, .key, 0.67, 0.87, size: 50, codes: ["KeyE"]), Pad(9, .key, 0.56, 0.87, size: 50, codes: ["KeyR"]), Pad(10, .key, 0.05, 0.1, size: 44, codes: ["Escape"]),
    ])
  }

  private static let names = [
    "Escape": "Esc", "Backspace": "⌫", "CapsLock": "Caps", "ShiftLeft": "Shift", "ShiftRight": "Shift R", "ControlLeft": "Ctrl", "ControlRight": "Ctrl R", "AltLeft": "Alt", "AltRight": "Alt R",
    "MetaLeft": "Win", "ArrowUp": "↑", "ArrowLeft": "←", "ArrowDown": "↓", "ArrowRight": "→", "Backquote": "`", "Minus": "-", "Equal": "=", "BracketLeft": "[", "BracketRight": "]", "Backslash": "\\",
    "Semicolon": ";", "Quote": "'", "Comma": ",", "Period": ".", "Slash": "/", "Delete": "Del", "Insert": "Ins", "PageUp": "PgUp", "PageDown": "PgDn",
  ]
  public static func name(_ code: String) -> String {
    if let name = names[code] { return name }
    if code.hasPrefix("Key") { return String(code.dropFirst(3)) }
    if code.hasPrefix("Digit") { return String(code.dropFirst(5)) }
    return code.hasPrefix("Numpad") ? "Num " + code.dropFirst(6) : code
  }

  /// What one may choose.
  public static let codes: [String] = "ABCDEFGHIJKLMNOPQRSTUVWXYZ".map { "Key\($0)" } + "1234567890".map { "Digit\($0)" } + [
    "Space", "Enter", "Escape", "Tab", "Backspace", "ShiftLeft", "ControlLeft", "AltLeft", "CapsLock", "ArrowUp", "ArrowLeft", "ArrowDown", "ArrowRight",
    "Backquote", "Minus", "Equal", "BracketLeft", "BracketRight", "Semicolon", "Quote", "Comma", "Period", "Slash", "Backslash", "Insert", "Delete", "Home", "End", "PageUp", "PageDown",
  ] + (1...12).map { "F\($0)" }

  /// Which of up, left, down, right a stick means, from how far it is pushed (1: to its edge).
  public static func stick(_ dx: Double, _ dy: Double) -> [Bool] {
    let far = (dx * dx + dy * dy).squareRoot()
    guard far >= 0.25 else { return [false, false, false, false] }
    let part = sin(Double.pi / 8) * far
    return [dy < -part, dx < -part, dy > part, dx > part]
  }
}
