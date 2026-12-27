import Foundation

/// The checks of validate.ts. Lengths are UTF-16 units, as in JavaScript.

let maxSafeInteger = 9_007_199_254_740_991.0
let maxPath = 4096
let maxSdp = 100_000

extension JSON {
  /// nil unless the text is an object itself.
  static func message(_ text: String) -> JSON? {
    if case .object(let o)? = JSON.parse(text) { return .object(o) }
    return nil
  }

  /// An object, also when it arrives as a string containing JSON.
  var asObject: JSONObject? {
    switch self {
    case .object(let o): return o
    case .string(let s):
      if case .object(let o)? = JSON.parse(s) { return o }
      return nil
    default: return nil
    }
  }
}

extension Optional where Wrapped == JSON {
  func str(_ max: Int, min: Int = 0) -> String? {
    guard case .string(let s)? = self else { return nil }
    let n = s.utf16.count
    return n <= max && n >= min ? s : nil
  }
  func num(_ min: Double, _ max: Double) -> Double? {
    guard case .number(let d)? = self, d.isFinite, d >= min, d <= max else { return nil }
    return d
  }
  /// Callers keep the bounds within 2^53, so the conversion cannot trap.
  func int(_ min: Double, _ max: Double) -> Int64? {
    guard let d = num(min, max), d == d.rounded(.towardZero) else { return nil }
    return Int64(d)
  }
  /// A number of bytes.
  var size: Int64? { int(0, maxSafeInteger) }
  var u32: UInt32? { int(0, 4_294_967_295).map { UInt32($0) } }
  var bool: Bool? {
    guard case .bool(let b)? = self else { return nil }
    return b
  }
  func oneOf<T: RawRepresentable>(_: T.Type) -> T? where T.RawValue == String {
    guard case .string(let s)? = self else { return nil }
    return T(rawValue: s)
  }
  func b64(_ min: Int, _ max: Int) -> String? {
    guard let s = str(max, min: min), s.utf8.allSatisfy(isBase64Url) else { return nil }
    return s
  }
  /// Ids that the other side made up.
  var token: String? { b64(8, 64) }
  var relativePath: String? {
    guard case .string(let s)? = self, isRelativePath(s) else { return nil }
    return s
  }
  var macs: [String]? {
    guard let list = list(4, { Optional($0).str(17).flatMap { isMac($0) ? $0 : nil } }), !list.isEmpty else { return nil }
    return list
  }
  /// #rrggbb in lower case.
  var color: String? {
    guard let s = str(7, min: 7), s.utf8.first == 0x23, s.utf8.dropFirst().allSatisfy(isLowerHex) else { return nil }
    return s
  }
  var macOrEmpty: String? { str(0) ?? b64(43, 43) }
  var hostId: String? {
    guard let s = str(9, min: 9), isHostId(s) else { return nil }
    return s
  }
  var code: String? {
    guard let s = str(24, min: 1), s.utf8.allSatisfy(isAlphanumeric) else { return nil }
    return s
  }
  func list<T>(_ max: Int, _ item: (JSON) -> T?) -> [T]? {
    guard case .array(let a)? = self, a.count <= max else { return nil }
    var out: [T] = []
    out.reserveCapacity(a.count)
    for v in a {
      guard let t = item(v) else { return nil }
      out.append(t)
    }
    return out
  }
}

extension JSONObject {
  /// .some(nil) when the field is absent, nil when it is there but wrong, which makes the whole message wrong.
  func optional<T>(_ key: String, _ read: (JSON?) -> T?) -> T?? {
    guard let field = self[key] else { return .some(nil) }
    return read(field).map { .some($0) }
  }
}

/// Path below a folder. Nothing in it may lead out of that folder or name a device or stream.
public func isRelativePath(_ s: String) -> Bool {
  (1...2048).contains(s.utf16.count) && s.utf8.split(separator: 0x2F, omittingEmptySubsequences: false).allSatisfy { part in
    !part.isEmpty && !part.elementsEqual(".".utf8) && !part.elementsEqual("..".utf8) && part.allSatisfy { $0 != 0x5C && $0 != 0x3A && $0 >= 0x20 }
  }
}

private func isLowerHex(_ b: UInt8) -> Bool { (0x30...0x39).contains(b) || (0x61...0x66).contains(b) }
func isMac(_ s: String) -> Bool {
  s.utf8.count == 17 && s.utf8.enumerated().allSatisfy { i, b in i % 3 == 2 ? b == 0x3A : isLowerHex(b) }
}

/// Digits with leading zeros are decimal here, as in the original.
func parseIPv4(_ s: String) -> [UInt8]? {
  let parts = s.utf8.split(separator: 0x2E, omittingEmptySubsequences: false)
  guard parts.count == 4 else { return nil }
  var out: [UInt8] = []
  for p in parts {
    guard (1...3).contains(p.count), p.allSatisfy({ (0x30...0x39).contains($0) }), let n = UInt8(String(decoding: p, as: UTF8.self)) else { return nil }
    out.append(n)
  }
  return out
}

func isAlphanumeric(_ b: UInt8) -> Bool { (0x30...0x39).contains(b) || (0x41...0x5A).contains(b) || (0x61...0x7A).contains(b) }
func isBase64Url(_ b: UInt8) -> Bool { isAlphanumeric(b) || b == 0x2D || b == 0x5F }
func isHostId(_ s: String) -> Bool {
  s.utf8.count == 9 && s.utf8.allSatisfy { (0x30...0x39).contains($0) } && s.utf8.first != 0x30
}

extension String {
  /// slice(0, n) of JavaScript, but never leaving half a surrogate pair.
  func prefixUTF16(_ n: Int) -> String {
    guard utf16.count > n else { return self }
    var used = 0
    var out = String.UnicodeScalarView()
    for u in unicodeScalars {
      used += u.value > 0xFFFF ? 2 : 1
      if used > n { break }
      out.append(u)
    }
    return String(out)
  }
}
