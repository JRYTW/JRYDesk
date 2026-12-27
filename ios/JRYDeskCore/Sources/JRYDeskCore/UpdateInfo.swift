import Foundation
#if canImport(CryptoKit)
import CryptoKit
#else
import Crypto
#endif

public struct UpdateFile: Equatable, Sendable {
  /// Plain file name next to latest.json.
  public var file: String
  public var size: Int64
  /// Lower-case hex.
  public var sha256: String
  public init(file: String, size: Int64, sha256: String) {
    self.file = file
    self.size = size
    self.sha256 = sha256
  }
}

/// The part of `latest.json` that concerns this app. Port of packages/protocol/src/update.ts, limits included.
public struct UpdateInfo: Equatable, Sendable {
  public struct Release: Equatable, Sendable {
    /// What people see. Whether it is newer is up to the build.
    public var version: String
    public var build: String
    public var notes: [String]
    public var minOS: String
    public var ipa: UpdateFile
    public init(version: String, build: String, notes: [String], minOS: String, ipa: UpdateFile) {
      self.version = version
      self.build = build
      self.notes = notes
      self.minOS = minOS
      self.ipa = ipa
    }
  }
  public var publishedAt: Double
  public var ios: Release?

  /// The release, when it is newer than the program with this build.
  public func newer(than build: String) -> Release? {
    guard let ios, let offered = Int(ios.build), offered > Int(build) ?? 0 else { return nil }
    return ios
  }

  public static let fileName = "latest.json"
  /// AltStore and SideStore read this one.
  public static let sourceName = "altstore.json"
  /// Where a file of an update is on the server; `folder` is only known to the apps.
  public static func path(_ folder: String, _ file: String) -> String { folder.isEmpty ? "/updates/\(file)" : "/updates/\(folder)/\(file)" }
  public static let maxEnvelopeBytes = 64 * 1024
  static let maxUpdateBytes = 600.0 * 1024 * 1024

  public enum Failure: Error, Equatable, Sendable { case malformed, badSignature }

  /// Whoever takes over the server still cannot make this app recommend a download: the signature is checked first.
  public static func open(_ text: String, key: UpdateKey) throws -> UpdateInfo {
    guard let e = envelope(text), let payload = Data(base64Encoded: e.payload), let signature = Data(base64Encoded: e.signature) else { throw Failure.malformed }
    guard key.verifies(payload, signature) else { throw Failure.badSignature }
    guard let info = parse(String(decoding: payload, as: UTF8.self)) else { throw Failure.malformed }
    return info
  }

  static func envelope(_ text: String) -> (payload: String, signature: String)? {
    guard text.utf16.count <= maxEnvelopeBytes, case .object(let o)? = JSON.parse(text),
          case .string(let p)? = o["payload"], case .string(let s)? = o["signature"], isBase64(p), isBase64(s) else { return nil }
    return (p, s)
  }
  private static func isBase64(_ s: String) -> Bool {
    let body = s.utf8.reversed().drop { $0 == 0x3D }
    return !body.isEmpty && s.utf8.count - body.count <= 2 && body.allSatisfy { isAlphanumeric($0) || $0 == 0x2B || $0 == 0x2F }
  }

  /// Call only with a payload whose signature has been checked.
  static func parse(_ text: String) -> UpdateInfo? {
    guard text.utf16.count <= maxEnvelopeBytes, case .object(let o)? = JSON.parse(text), o["schema"] == .number(1),
          case .number(let at)? = o["publishedAt"] else { return nil }
    var out = UpdateInfo(publishedAt: at)
    if case .object(let w)? = o["windows"] {
      guard version(w["version"]) != nil, file(w["setup"]) != nil else { return nil }
    }
    if case .object(let i)? = o["ios"] {
      guard let version = version(i["version"]), let build = i["build"].str(10, min: 1), build.utf8.allSatisfy(isDigit),
            let minOS = i["minOS"].str(11, min: 1), isSystemVersion(minOS), let ipa = file(i["ipa"]) else { return nil }
      out.ios = Release(version: self.version(i["shown"]) ?? version, build: build, notes: notes(i["notes"]), minOS: minOS, ipa: ipa)
    }
    return out
  }

  /// Positive when a is newer. Versions are x.y.z; anything else counts as oldest.
  public static func compare(_ a: String, _ b: String) -> Int {
    let x = numbers(a) ?? [-1, -1, -1], y = numbers(b) ?? [-1, -1, -1]
    for i in 0..<3 where x[i] != y[i] { return x[i] - y[i] }
    return 0
  }

  private static func isDigit(_ b: UInt8) -> Bool { (0x30...0x39).contains(b) }
  private static func numbers(_ s: String) -> [Int]? {
    let parts = s.split(separator: ".", omittingEmptySubsequences: false)
    guard parts.count == 3, parts.allSatisfy({ (1...5).contains($0.utf8.count) && $0.utf8.allSatisfy(isDigit) && ($0 == "0" || !$0.hasPrefix("0")) }) else { return nil }
    return parts.compactMap { Int($0) }
  }
  private static func version(_ v: JSON?) -> String? {
    guard case .string(let s)? = v, numbers(s) != nil else { return nil }
    return s
  }
  private static func isSystemVersion(_ s: String) -> Bool {
    let parts = s.split(separator: ".", omittingEmptySubsequences: false)
    return parts.count <= 3 && parts.allSatisfy { (1...3).contains($0.utf8.count) && $0.utf8.allSatisfy(isDigit) }
  }
  private static func file(_ v: JSON?) -> UpdateFile? {
    guard case .object(let o)? = v, case .string(let name)? = o["file"], (1...100).contains(name.utf8.count),
          name.utf8.first.map(isAlphanumeric) == true, name.utf8.allSatisfy({ isAlphanumeric($0) || $0 == 0x2E || $0 == 0x5F || $0 == 0x2D }), !name.contains(".."),
          let size = o["size"].int(1, maxUpdateBytes),
          case .string(let hash)? = o["sha256"], hash.utf8.count == 64, hash.utf8.allSatisfy({ isDigit($0) || (0x61...0x66).contains($0) }) else { return nil }
    return UpdateFile(file: name, size: size, sha256: hash)
  }
  private static func notes(_ v: JSON?) -> [String] {
    guard case .array(let list)? = v else { return [] }
    let texts = list.compactMap { item -> String? in
      if case .string(let s) = item { return s }
      return nil
    }
    return texts.prefix(20).map { $0.prefixUTF16(200) }
  }
}

/// The public half of the key that signs updates: 32 bytes in base64. nil when it is missing or malformed.
public struct UpdateKey: Sendable {
  private let raw: Data
  public init?(_ base64: String) {
    guard let raw = Data(base64Encoded: base64.trimmingCharacters(in: .whitespacesAndNewlines)), raw.count == 32,
          (try? Curve25519.Signing.PublicKey(rawRepresentation: raw)) != nil else { return nil }
    self.raw = raw
  }
  func verifies(_ payload: Data, _ signature: Data) -> Bool {
    guard signature.count == 64, let key = try? Curve25519.Signing.PublicKey(rawRepresentation: raw) else { return false }
    return key.isValidSignature(signature, for: payload)
  }
}
