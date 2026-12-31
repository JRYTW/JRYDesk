import Foundation

public enum ChannelLabel {
  public static let input = "input", control = "control", file = "file", tunnel = "tunnel"
}

public enum MouseButton: String, CaseIterable, Sendable { case left, right, middle }

/// A position on the active display, 0..1.
public struct NormPoint: Equatable, Sendable {
  public var x, y: Double
  public init(x: Double, y: Double) {
    self.x = x
    self.y = y
  }
}

public enum TouchPhase: String, CaseIterable, Sendable { case down, move, up }

/// client → host, on the `input` channel.
public enum InputMessage: Equatable, Sendable {
  case move(x: Double, y: Double)
  case rel(dx: Double, dy: Double)
  /// Movement as a mouse would report it, for games that look around.
  case push(dx: Double, dy: Double)
  case button(MouseButton, down: Bool, at: NormPoint?)
  /// 120 = one notch; positive is down / right.
  case wheel(dx: Double, dy: Double)
  case key(code: String, down: Bool)
  case text(String)
  /// Pressed in order, released in reverse.
  case combo([String])
  /// Feature `touch`. One of up to ten fingers.
  case touch(id: Int, TouchPhase, x: Double, y: Double)
  case release

  public var json: JSON {
    switch self {
    case let .move(x, y): return .obj(["t": .string("move"), "x": .number(x), "y": .number(y)])
    case let .rel(dx, dy): return .obj(["t": .string("rel"), "dx": .number(dx), "dy": .number(dy)])
    case let .push(dx, dy): return .obj(["t": .string("rel"), "dx": .number(dx), "dy": .number(dy), "raw": .bool(true)])
    case let .button(b, down, at):
      return .obj(["t": .string("btn"), "b": .string(b.rawValue), "down": .bool(down),
                   "x": at.map { .number($0.x) }, "y": at.map { .number($0.y) }])
    case let .wheel(dx, dy): return .obj(["t": .string("wheel"), "dx": .number(dx), "dy": .number(dy)])
    case let .key(code, down): return .obj(["t": .string("key"), "code": .string(code), "down": .bool(down)])
    case let .text(s): return .obj(["t": .string("text"), "s": .string(s)])
    case let .combo(codes): return .obj(["t": .string("combo"), "codes": .strings(codes)])
    case let .touch(id, phase, x, y):
      return .obj(["t": .string("touch"), "id": .number(Double(id)), "p": .string(phase.rawValue), "x": .number(x), "y": .number(y)])
    case .release: return .obj(["t": .string("release")])
    }
  }
  public func encode() -> String { json.stringify() }

  public static func parse(_ text: String) -> InputMessage? { JSON.message(text).flatMap(parse) }
  public static func parse(_ v: JSON) -> InputMessage? {
    guard let o = v.asObject, case .string(let t)? = o["t"] else { return nil }
    switch t {
    case "move":
      guard let x = o["x"].num(0, 1), let y = o["y"].num(0, 1) else { return nil }
      return .move(x: x, y: y)
    case "rel":
      guard let x = o["dx"].num(-10_000, 10_000), let y = o["dy"].num(-10_000, 10_000) else { return nil }
      return o["raw"].bool == true ? .push(dx: x, dy: y) : .rel(dx: x, dy: y)
    case "btn":
      guard let b = o["b"].oneOf(MouseButton.self), let down = o["down"].bool else { return nil }
      if o["x"] == nil, o["y"] == nil { return .button(b, down: down, at: nil) }
      guard let x = o["x"].num(0, 1), let y = o["y"].num(0, 1) else { return nil }
      return .button(b, down: down, at: NormPoint(x: x, y: y))
    case "wheel":
      guard let x = o["dx"].num(-12_000, 12_000), let y = o["dy"].num(-12_000, 12_000) else { return nil }
      return .wheel(dx: x, dy: y)
    case "key":
      guard let c = o["code"].code, let down = o["down"].bool else { return nil }
      return .key(code: c, down: down)
    case "text": return o["s"].str(Limits.maxTextChars, min: 1).map { .text($0) }
    case "combo":
      guard let codes = o["codes"].list(6, { Optional($0).code }), !codes.isEmpty else { return nil }
      return .combo(codes)
    case "touch":
      guard let id = o["id"].num(0, 9), id == id.rounded(), let p = o["p"].oneOf(TouchPhase.self), let x = o["x"].num(0, 1), let y = o["y"].num(0, 1) else { return nil }
      return .touch(id: Int(id), p, x: x, y: y)
    case "release": return .release
    default: return nil
    }
  }
}
