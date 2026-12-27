import Foundation

public enum HostID {
  /// Strips separators. nil unless exactly nine digits remain, the first of which is not 0.
  public static func normalize(_ s: String) -> String? {
    var out = String.UnicodeScalarView()
    for u in s.unicodeScalars where !(u.properties.isWhitespace || u == "\u{FEFF}" || u == "-") {
      out.append(u)
      if out.count > 9 { return nil }
    }
    let id = String(out)
    return isHostId(id) ? id : nil
  }
  public static func format(_ id: String) -> String {
    var out = ""
    for (i, c) in id.enumerated() {
      if i > 0, i % 3 == 0 { out.append(" ") }
      out.append(c)
    }
    return out
  }
  public static func formatPartial(_ s: String) -> String {
    format(String(decoding: s.utf8.filter { (0x30...0x39).contains($0) }.prefix(9), as: UTF8.self))
  }
  /// Caret position in a formatted id that follows the given number of digits.
  public static func digitCaret(_ formatted: String, _ digits: Int) -> Int {
    var left = digits
    var i = 0
    for b in formatted.utf8 {
      if left <= 0 { break }
      if (0x30...0x39).contains(b) { left -= 1 }
      i += 1
    }
    return i
  }
}

public func formatBytes(_ n: Int64) -> String {
  if n < 1024 { return "\(n) B" }
  let units = ["KB", "MB", "GB", "TB"]
  var v = Double(n)
  var i = -1
  repeat {
    v /= 1024
    i += 1
  } while v >= 1000 && i < units.count - 1
  return (v >= 100 ? String(Int64(v.rounded())) : String(format: "%.1f", v)) + " " + units[i]
}
