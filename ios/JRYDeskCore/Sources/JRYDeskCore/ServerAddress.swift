import Foundation

public enum ServerAddressError: Error, Equatable, Sendable {
  case empty, invalid
  /// Plain http to an address that is not on the local network.
  case insecure
}

/// Where the signaling server is. Parsed by hand rather than by URL: the decision whether http is allowed must be
/// made about exactly the host that will be contacted, and URL parsers disagree about unusual spellings.
public struct ServerAddress: Hashable, Sendable {
  public let secure: Bool
  /// Lower case; IPv6 without brackets.
  public let host: String
  public let port: Int
  public let isLocal: Bool
  public let webSocketURL: URL

  /// The server of this app has a new name. What was stored or shared under the former one means the same server.
  struct Move: Sendable {
    let from, to: String
    init?(from: String, to: String) {
      guard from.hasPrefix("https://"), to.hasPrefix("https://") else { return nil }
      self.from = from
      self.to = to
    }
    func origin(_ origin: String) -> String { origin == from ? to : origin }
    func host(_ host: String) -> String { "https://\(host)" == from ? String(to.dropFirst(8)) : host }
  }
  static let move: Move? = {
    func text(_ key: String) -> String { Bundle.main.object(forInfoDictionaryKey: key) as? String ?? "" }
    return Move(from: text("PDFormerURL"), to: text("PDServerURL"))
  }()

  /// A URL or just a host, with or without a port. Anything after the port is ignored.
  public init(_ text: String) throws { try self.init(text, move: Self.move) }

  init(_ text: String, move: Move?) throws {
    let text = text.trimmingCharacters(in: .whitespacesAndNewlines)
    guard !text.isEmpty else { throw ServerAddressError.empty }
    guard text.utf8.count <= 4096 else { throw ServerAddressError.invalid }
    let before = Array(text.utf8.prefix { $0 != UInt8(ascii: "#") })
    // Non-ASCII hosts would be rewritten later (full-width digits, for one); backslashes count as '/' for some parsers.
    guard before.allSatisfy({ $0 > 0x20 && $0 < 0x7F && $0 != UInt8(ascii: "\\") }) else { throw ServerAddressError.invalid }
    var rest = String(decoding: before, as: UTF8.self)

    var scheme: String?
    if let r = rest.range(of: "://") {
      scheme = rest[..<r.lowerBound].lowercased()
      guard scheme == "http" || scheme == "https" else { throw ServerAddressError.invalid }
      rest = String(rest[r.upperBound...])
    }
    let authority = String(rest.prefix { $0 != "/" && $0 != "?" }).lowercased()
    guard !authority.isEmpty, !authority.contains("@") else { throw ServerAddressError.invalid }

    let (name, portText) = try Self.split(authority)
    let kind = try Self.classify(name)
    secure = scheme.map { $0 == "https" } ?? !kind.local
    if !secure, !kind.local { throw ServerAddressError.insecure }
    if let portText {
      guard (1...5).contains(portText.utf8.count), portText.utf8.allSatisfy({ (0x30...0x39).contains($0) }),
            let p = Int(portText), (1...65535).contains(p) else { throw ServerAddressError.invalid }
      port = p
    } else {
      port = secure ? 443 : Limits.defaultPort
    }
    host = secure && port == 443 ? move?.host(kind.host) ?? kind.host : kind.host
    isLocal = kind.local
    guard let url = URL(string: "\(secure ? "wss" : "ws")://\(Self.urlHost(host)):\(port)/ws") else { throw ServerAddressError.invalid }
    webSocketURL = url
  }

  /// For display and storage; parses back to an equal value.
  public var text: String { "\(secure ? "https" : "http")://\(Self.urlHost(host)):\(port)" }

  /// The same without a port that goes without saying; also what a browser calls the origin.
  public var origin: String {
    secure && port == 443 ? "https://\(Self.urlHost(host))" : !secure && port == 80 ? "http://\(Self.urlHost(host))" : text
  }
  /// For people: "desk.example.com".
  public var shortText: String { String(origin.drop { $0 != "/" }.dropFirst(2)) }
  public func url(_ path: String) -> URL? { URL(string: origin + path) }

  private static func urlHost(_ host: String) -> String {
    host.contains(":") ? "[\(host.replacingOccurrences(of: "%", with: "%25"))]" : host
  }

  private static func split(_ a: String) throws -> (String, String?) {
    if a.hasPrefix("[") {
      guard let close = a.firstIndex(of: "]") else { throw ServerAddressError.invalid }
      let inside = String(a[a.index(after: a.startIndex)..<close])
      let after = a[a.index(after: close)...]
      guard inside.contains(":"), after.isEmpty || after.hasPrefix(":") else { throw ServerAddressError.invalid }
      return (inside, after.isEmpty ? nil : String(after.dropFirst()))
    }
    let parts = a.split(separator: ":", omittingEmptySubsequences: false).map(String.init)
    if parts.count > 2 { return (a, nil) }
    return (parts[0], parts.count == 2 ? parts[1] : nil)
  }

  private static func classify(_ name: String) throws -> (host: String, local: Bool) {
    if name.contains(":") {
      guard let v6 = IPv6(name) else { throw ServerAddressError.invalid }
      return (v6.text, v6.isLocal)
    }
    let host = name.hasSuffix(".") ? String(name.dropLast()) : name
    let labels = host.split(separator: ".", omittingEmptySubsequences: false)
    guard host.utf8.count <= 253,
          labels.allSatisfy({ (1...63).contains($0.utf8.count) && $0.utf8.allSatisfy { isAlphanumeric($0) || $0 == 0x2D || $0 == 0x5F } }),
          let last = labels.last else { throw ServerAddressError.invalid }
    // Resolvers read 134744072, 0x8080808 and 010.1 as IPv4 addresses, so a name that ends in a number must be a
    // plain dotted quad.
    let numeric = last.utf8.allSatisfy { (0x30...0x39).contains($0) }
      || (last.hasPrefix("0x") && last.dropFirst(2).utf8.allSatisfy { (0x30...0x39).contains($0) || (0x61...0x66).contains($0) })
    if numeric {
      guard let v4 = parseIPv4(host) else { throw ServerAddressError.invalid }
      return (host, isLocalIPv4(v4))
    }
    return (host, labels.count == 1 || last == "local")
  }

  static func parseIPv4(_ s: String) -> [UInt8]? {
    let parts = s.split(separator: ".", omittingEmptySubsequences: false)
    guard parts.count == 4 else { return nil }
    var out: [UInt8] = []
    for p in parts {
      guard (1...3).contains(p.utf8.count), p.utf8.allSatisfy({ (0x30...0x39).contains($0) }), p == "0" || !p.hasPrefix("0"),
            let b = UInt8(p) else { return nil }
      out.append(b)
    }
    return out
  }

  static func isLocalIPv4(_ a: [UInt8]) -> Bool {
    switch (a[0], a[1]) {
    case (10, _), (127, _), (172, 16...31), (192, 168), (169, 254), (100, 64...127): return true
    default: return false
    }
  }
}

private struct IPv6 {
  var groups: [UInt16]
  var zone: String?

  init?(_ s: String) {
    var body = s
    if let p = s.firstIndex(of: "%") {
      body = String(s[..<p])
      var z = String(s[s.index(after: p)...])
      if z.hasPrefix("25"), z.utf8.count > 2 { z = String(z.dropFirst(2)) }
      guard (1...16).contains(z.utf8.count), z.utf8.allSatisfy(isAlphanumeric) else { return nil }
      zone = z
    }
    func parse(_ part: Substring, v4Allowed: Bool) -> [UInt16]? {
      if part.isEmpty { return [] }
      let items = part.split(separator: ":", omittingEmptySubsequences: false)
      var out: [UInt16] = []
      for (i, item) in items.enumerated() {
        if item.contains(".") {
          guard v4Allowed, i == items.count - 1, let v4 = ServerAddress.parseIPv4(String(item)) else { return nil }
          out += [UInt16(v4[0]) << 8 | UInt16(v4[1]), UInt16(v4[2]) << 8 | UInt16(v4[3])]
        } else {
          guard (1...4).contains(item.utf8.count), !item.hasPrefix("+"), !item.hasPrefix("-"), let g = UInt16(item, radix: 16) else { return nil }
          out.append(g)
        }
      }
      return out
    }
    if let gap = body.range(of: "::") {
      let tail = body[gap.upperBound...]
      guard tail.range(of: "::") == nil, !tail.hasPrefix(":"), let a = parse(body[..<gap.lowerBound], v4Allowed: false),
            let b = parse(tail, v4Allowed: true), a.count + b.count <= 7 else { return nil }
      groups = a + [UInt16](repeating: 0, count: 8 - a.count - b.count) + b
    } else {
      guard let a = parse(body[...], v4Allowed: true), a.count == 8 else { return nil }
      groups = a
    }
  }

  var isLocal: Bool {
    if groups[0] & 0xFE00 == 0xFC00 || groups[0] & 0xFFC0 == 0xFE80 { return true }
    guard groups[..<5].allSatisfy({ $0 == 0 }) else { return false }
    if groups[5] == 0xFFFF {
      return ServerAddress.isLocalIPv4([UInt8(groups[6] >> 8), UInt8(groups[6] & 255), UInt8(groups[7] >> 8), UInt8(groups[7] & 255)])
    }
    return groups[5] == 0 && groups[6] == 0 && groups[7] == 1
  }

  var text: String {
    var best = 0..<0
    var i = 0
    while i < 8 {
      var j = i
      while j < 8, groups[j] == 0 { j += 1 }
      if j - i > max(1, best.count) { best = i..<j }
      i = max(j, i + 1)
    }
    func hex(_ r: ArraySlice<UInt16>) -> String { r.map { String($0, radix: 16) }.joined(separator: ":") }
    let address = best.isEmpty ? hex(groups[...]) : hex(groups[..<best.lowerBound]) + "::" + hex(groups[best.upperBound...])
    return address + (zone.map { "%" + $0 } ?? "")
  }
}

/// What the QR code on the PC contains, or what somebody typed: an address with or without `#id=…&pw=…`.
public struct ServerLink: Equatable, Sendable {
  public var server: ServerAddress
  public var hostId: String?
  public var password: String?

  public init(_ text: String) throws {
    server = try ServerAddress(text)
    if let i = text.firstIndex(of: "#"), let login = Self.login(String(text[i...])) {
      hostId = login.hostId
      password = login.password
    }
  }

  /// Reads `#id=…&pw=…`. nil without a valid id.
  static func login(_ fragment: String) -> (hostId: String, password: String?)? {
    guard fragment.utf16.count <= 1024 else { return nil }
    var values: [String: String] = [:]
    for item in fragment.drop(while: { $0 == "#" }).utf8.split(separator: UInt8(ascii: "&")) {
      let kv = item.split(separator: UInt8(ascii: "="), maxSplits: 1, omittingEmptySubsequences: false)
      let key = formDecode(kv[0])
      if values[key] == nil { values[key] = kv.count > 1 ? formDecode(kv[1]) : "" }
    }
    guard let id = HostID.normalize(values["id"] ?? "") else { return nil }
    let pw = values["pw"] ?? ""
    return (id, pw.isEmpty ? nil : pw)
  }

  private static func formDecode(_ s: Substring.UTF8View) -> String {
    let b = Array(s)
    func hex(_ c: UInt8) -> UInt8? { Character(Unicode.Scalar(c)).hexDigitValue.map { UInt8($0) } }
    var out: [UInt8] = []
    var i = 0
    while i < b.count {
      if b[i] == UInt8(ascii: "%"), i + 2 < b.count, let h = hex(b[i + 1]), let l = hex(b[i + 2]) {
        out.append(h << 4 | l)
        i += 3
      } else {
        out.append(b[i] == UInt8(ascii: "+") ? 0x20 : b[i])
        i += 1
      }
    }
    return String(decoding: out, as: UTF8.self)
  }
}
