import Foundation

/// A JSON value with the semantics of JavaScript's JSON.parse. JSONSerialization is not used because it cannot
/// tell `true` from `1` reliably and behaves differently on Apple platforms and on Windows.
public enum JSON: Equatable, Sendable {
  case null
  case bool(Bool)
  case number(Double)
  case string(String)
  case array([JSON])
  case object(JSONObject)

  /// Deeper input is refused, or the recursive parser could be driven out of stack.
  static let maxDepth = 64
  static let maxBytes = 16 * 1024 * 1024

  public static func parse(_ text: String) -> JSON? {
    guard text.utf8.count <= maxBytes else { return nil }
    var text = text
    return text.withUTF8 { bytes in
      var p = Parser(bytes: bytes)
      guard let v = p.value(depth: 0) else { return nil }
      p.skipSpace()
      return p.i == bytes.count ? v : nil
    }
  }

  static func obj(_ pairs: KeyValuePairs<String, JSON?>) -> JSON {
    var o = JSONObject()
    for (k, v) in pairs { if let v { o.pairs.append(JSONObject.Pair(key: k, value: v)) } }
    return .object(o)
  }

  static func strings(_ list: [String]) -> JSON { .array(list.map(JSON.string)) }

  /// The text JSON.stringify produces, except that very small and very large numbers may be written differently.
  public func stringify() -> String {
    var out: [UInt8] = []
    write(to: &out)
    return String(decoding: out, as: UTF8.self)
  }

  private func write(to out: inout [UInt8]) {
    switch self {
    case .null: out += "null".utf8
    case .bool(let b): out += (b ? "true" : "false").utf8
    case .number(let d):
      if !d.isFinite { out += "null".utf8 }
      else if d == d.rounded(.towardZero), abs(d) <= 9_007_199_254_740_992 { out += String(Int64(d)).utf8 }
      else { out += "\(d)".utf8 }
    case .string(let s): JSON.writeString(s, to: &out)
    case .array(let list):
      out.append(UInt8(ascii: "["))
      for (i, v) in list.enumerated() {
        if i > 0 { out.append(UInt8(ascii: ",")) }
        v.write(to: &out)
      }
      out.append(UInt8(ascii: "]"))
    case .object(let o):
      out.append(UInt8(ascii: "{"))
      for (i, p) in o.pairs.enumerated() {
        if i > 0 { out.append(UInt8(ascii: ",")) }
        JSON.writeString(p.key, to: &out)
        out.append(UInt8(ascii: ":"))
        p.value.write(to: &out)
      }
      out.append(UInt8(ascii: "}"))
    }
  }

  /// Byte for byte what JSON.stringify writes; MACs are computed over this. '/', U+007F and U+2028 stay as they are.
  static func writeString(_ s: String, to out: inout [UInt8]) {
    let hex = Array("0123456789abcdef".utf8)
    out.append(0x22)
    for b in s.utf8 {
      switch b {
      case 0x22: out += [0x5C, 0x22]
      case 0x5C: out += [0x5C, 0x5C]
      case 0x08: out += [0x5C, UInt8(ascii: "b")]
      case 0x0C: out += [0x5C, UInt8(ascii: "f")]
      case 0x0A: out += [0x5C, UInt8(ascii: "n")]
      case 0x0D: out += [0x5C, UInt8(ascii: "r")]
      case 0x09: out += [0x5C, UInt8(ascii: "t")]
      case 0..<0x20: out += [0x5C, UInt8(ascii: "u"), 0x30, 0x30, hex[Int(b >> 4)], hex[Int(b & 15)]]
      default: out.append(b)
      }
    }
    out.append(0x22)
  }
}

public struct JSONObject: Equatable, Sendable {
  public struct Pair: Equatable, Sendable {
    public var key: String
    public var value: JSON
  }
  public var pairs: [Pair] = []

  /// The last of several equal keys counts, as in JavaScript. Keys are compared by bytes: Swift's == would
  /// also accept characters that are merely canonically equivalent.
  public subscript(key: String) -> JSON? {
    pairs.last { $0.key.utf8.elementsEqual(key.utf8) }?.value
  }
}

private struct Parser {
  let bytes: UnsafeBufferPointer<UInt8>
  var i = 0

  init(bytes: UnsafeBufferPointer<UInt8>) { self.bytes = bytes }

  var peek: UInt8? { i < bytes.count ? bytes[i] : nil }

  mutating func skipSpace() {
    while let b = peek, b == 0x20 || b == 0x0A || b == 0x0D || b == 0x09 { i += 1 }
  }

  mutating func take(_ b: UInt8) -> Bool {
    guard peek == b else { return false }
    i += 1
    return true
  }

  mutating func word(_ w: StaticString, _ v: JSON) -> JSON? {
    let n = w.utf8CodeUnitCount
    guard bytes.count - i >= n else { return nil }
    for k in 0..<n where bytes[i + k] != w.utf8Start[k] { return nil }
    i += n
    return v
  }

  mutating func value(depth: Int) -> JSON? {
    guard depth < JSON.maxDepth else { return nil }
    skipSpace()
    switch peek {
    case UInt8(ascii: "{"):
      i += 1
      var o = JSONObject()
      skipSpace()
      if take(UInt8(ascii: "}")) { return .object(o) }
      while true {
        skipSpace()
        guard let k = string() else { return nil }
        skipSpace()
        guard take(UInt8(ascii: ":")), let v = value(depth: depth + 1) else { return nil }
        o.pairs.append(.init(key: k, value: v))
        skipSpace()
        if take(UInt8(ascii: "}")) { return .object(o) }
        guard take(UInt8(ascii: ",")) else { return nil }
      }
    case UInt8(ascii: "["):
      i += 1
      var list: [JSON] = []
      skipSpace()
      if take(UInt8(ascii: "]")) { return .array(list) }
      while true {
        guard let v = value(depth: depth + 1) else { return nil }
        list.append(v)
        skipSpace()
        if take(UInt8(ascii: "]")) { return .array(list) }
        guard take(UInt8(ascii: ",")) else { return nil }
      }
    case 0x22: return string().map(JSON.string)
    case UInt8(ascii: "t"): return word("true", .bool(true))
    case UInt8(ascii: "f"): return word("false", .bool(false))
    case UInt8(ascii: "n"): return word("null", .null)
    default: return number()
    }
  }

  mutating func digits() -> Bool {
    let from = i
    while let b = peek, b >= 0x30, b <= 0x39 { i += 1 }
    return i > from
  }

  mutating func number() -> JSON? {
    let from = i
    _ = take(UInt8(ascii: "-"))
    if !take(0x30) { guard digits() else { return nil } }
    if take(UInt8(ascii: ".")) { guard digits() else { return nil } }
    if let b = peek, b == UInt8(ascii: "e") || b == UInt8(ascii: "E") {
      i += 1
      if let s = peek, s == UInt8(ascii: "+") || s == UInt8(ascii: "-") { i += 1 }
      guard digits() else { return nil }
    }
    // Out of range becomes infinity, which every range check refuses.
    return .number(Double(String(decoding: bytes[from..<i], as: UTF8.self)) ?? .infinity)
  }

  mutating func string() -> String? {
    guard take(0x22) else { return nil }
    let from = i
    while let b = peek, b != 0x22, b != 0x5C, b >= 0x20 { i += 1 }
    if peek == 0x22 {
      i += 1
      return String(decoding: bytes[from..<(i - 1)], as: UTF8.self)
    }
    var out = Array(bytes[from..<i])
    while let b = peek {
      i += 1
      switch b {
      case 0x22: return String(decoding: out, as: UTF8.self)
      case 0x5C:
        guard let e = peek else { return nil }
        i += 1
        switch e {
        case 0x22, 0x5C, UInt8(ascii: "/"): out.append(e)
        case UInt8(ascii: "b"): out.append(0x08)
        case UInt8(ascii: "f"): out.append(0x0C)
        case UInt8(ascii: "n"): out.append(0x0A)
        case UInt8(ascii: "r"): out.append(0x0D)
        case UInt8(ascii: "t"): out.append(0x09)
        case UInt8(ascii: "u"):
          guard let u = hex4() else { return nil }
          var scalar = UInt32(u)
          if u >= 0xD800, u < 0xDC00, i + 1 < bytes.count, bytes[i] == 0x5C, bytes[i + 1] == UInt8(ascii: "u") {
            let back = i
            i += 2
            guard let low = hex4() else { return nil }
            if low >= 0xDC00, low < 0xE000 { scalar = 0x10000 + (UInt32(u) - 0xD800) << 10 + (UInt32(low) - 0xDC00) }
            else { i = back }
          }
          // A lone surrogate cannot exist in a Swift string; the replacement has the same length in UTF-16.
          out += String(Character(Unicode.Scalar(scalar) ?? "\u{FFFD}")).utf8
        default: return nil
        }
      case 0..<0x20: return nil
      default: out.append(b)
      }
    }
    return nil
  }

  mutating func hex4() -> UInt16? {
    guard bytes.count - i >= 4 else { return nil }
    var v: UInt16 = 0
    for _ in 0..<4 {
      let b = bytes[i]
      i += 1
      switch b {
      case 0x30...0x39: v = v << 4 | UInt16(b - 0x30)
      case 0x41...0x46: v = v << 4 | UInt16(b - 0x41 + 10)
      case 0x61...0x66: v = v << 4 | UInt16(b - 0x61 + 10)
      default: return nil
      }
    }
    return v
  }
}
