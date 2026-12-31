import Foundation
#if canImport(CryptoKit)
import CommonCrypto
import CryptoKit
#else
import Crypto
#endif

public enum DeskCrypto {
  public struct Context: Equatable, Sendable {
    public var hostId: String
    public var method: AuthMethod
    public var clientNonce: String
    public var hostNonce: String
    public var deviceId: String
    public init(hostId: String, method: AuthMethod, clientNonce: String, hostNonce: String, deviceId: String) {
      self.hostId = hostId
      self.method = method
      self.clientNonce = clientNonce
      self.hostNonce = hostNonce
      self.deviceId = deviceId
    }
    var transcript: [String] { [hostId, method.rawValue, clientNonce, hostNonce, deviceId] }
  }

  public enum SdpType: String, Sendable { case offer, answer }

  // MARK: base64url

  public static func toBase64Url(_ data: Data) -> String {
    data.base64EncodedString().replacingOccurrences(of: "+", with: "-").replacingOccurrences(of: "/", with: "_")
      .replacingOccurrences(of: "=", with: "")
  }

  /// Leftover bits are ignored, as atob does.
  public static func fromBase64Url(_ text: String) -> Data? {
    guard text.utf8.count % 4 != 1 else { return nil }
    var out = Data(capacity: text.utf8.count * 3 / 4)
    var acc: UInt32 = 0
    var bits: UInt32 = 0
    for b in text.utf8 {
      let v: UInt8
      switch b {
      case 0x41...0x5A: v = b - 0x41
      case 0x61...0x7A: v = b - 0x61 + 26
      case 0x30...0x39: v = b - 0x30 + 52
      case 0x2D: v = 62
      case 0x5F: v = 63
      default: return nil
      }
      acc = (acc << 6 | UInt32(v)) & 0xFFFF
      bits += 6
      if bits >= 8 {
        bits -= 8
        out.append(UInt8(truncatingIfNeeded: acc >> bits))
      }
    }
    return out
  }

  public static func randomBytes(_ n: Int) -> Data {
    var rng = SystemRandomNumberGenerator()
    return Data((0..<n).map { _ in UInt8.random(in: .min ... .max, using: &rng) })
  }
  public static func randomToken(_ bytes: Int = 32) -> String { toBase64Url(randomBytes(bytes)) }

  // MARK: key derivation

  /// Slow on purpose. nil only for a malformed salt.
  public static func deriveKey(password: String, salt: String, iterations: Int) -> Data? {
    guard let salt = fromBase64Url(salt), iterations > 0, iterations <= Int(Int32.max) else { return nil }
    return pbkdf2(password: Data(nfkc(password).utf8), salt: salt, iterations: iterations)
  }

  /// In two steps: precomposedStringWithCompatibilityMapping leaves ｶﾞ in two parts on Windows.
  static func nfkc(_ s: String) -> String { s.decomposedStringWithCompatibilityMapping.precomposedStringWithCanonicalMapping }

  /// The same, away from the calling actor.
  public static func deriveKeyInBackground(password: String, salt: String, iterations: Int) async -> Data? {
    await Task.detached(priority: .userInitiated) { deriveKey(password: password, salt: salt, iterations: iterations) }.value
  }

  #if canImport(CryptoKit)
  static func pbkdf2(password: Data, salt: Data, iterations: Int) -> Data? {
    // The extra byte is not counted; it keeps the pointers of empty input from being null.
    let pw = password.map { CChar(bitPattern: $0) } + [0]
    let s = [UInt8](salt) + [0]
    var out = [UInt8](repeating: 0, count: 32)
    let status = CCKeyDerivationPBKDF(
      CCPBKDFAlgorithm(kCCPBKDF2), pw, password.count, s, salt.count,
      CCPseudoRandomAlgorithm(kCCPRFHmacAlgSHA256), UInt32(iterations), &out, 32)
    return status == Int32(kCCSuccess) ? Data(out) : nil
  }
  #else
  /// One block is enough: the key is as long as the hash.
  static func pbkdf2(password: Data, salt: Data, iterations: Int) -> Data? {
    let keyed = HMAC<SHA256>(key: SymmetricKey(data: password))
    var first = keyed
    first.update(data: salt)
    first.update(data: [0, 0, 0, 1] as [UInt8])
    var u = Array(first.finalize())
    var out = u
    for _ in 1..<max(1, iterations) {
      var h = keyed
      h.update(data: u)
      h.finalize().withUnsafeBytes { mac in
        for i in 0..<32 {
          u[i] = mac[i]
          out[i] ^= mac[i]
        }
      }
    }
    return Data(out)
  }
  #endif

  // MARK: MACs

  private static func mac(_ key: Data, _ parts: [String]) -> Data {
    let text = JSON.strings(parts).stringify()
    return Data(HMAC<SHA256>.authenticationCode(for: Data(text.utf8), using: SymmetricKey(data: key)))
  }

  public static func clientProof(_ key: Data, _ c: Context) -> String { toBase64Url(mac(key, ["palmdesk/1 client"] + c.transcript)) }
  public static func hostProof(_ key: Data, _ c: Context) -> String { toBase64Url(mac(key, ["palmdesk/1 host"] + c.transcript)) }
  public static func sessionKey(_ key: Data, _ c: Context) -> Data { mac(key, ["palmdesk/1 session"] + c.transcript) }
  /// Binds the SDP, and so the DTLS fingerprint, to the authenticated session.
  public static func sdpMac(_ session: Data, _ type: SdpType, _ sdp: String) -> String {
    toBase64Url(mac(session, ["palmdesk/1 sdp", type.rawValue, sdp]))
  }

  /// Digits of an authenticator app, or a recovery code; spaces, dashes and case do not matter.
  public static func normalizeCode(_ code: String) -> String { withoutSpaces(nfkc(code)).uppercased() }
  public static func codeProof(_ session: Data, _ code: String) -> String {
    toBase64Url(mac(session, ["palmdesk/1 code", normalizeCode(code)]))
  }

  /// What the server keeps to check a wake key without knowing it.
  public static func wakeProof(_ key: String) -> String { toBase64Url(sha256(Data("palmdesk/1 wake \(key)".utf8))) }
  /// The same for the key with which one may ask whether the computer is online.
  public static func presenceProof(_ key: String) -> String { toBase64Url(sha256(Data("palmdesk/1 presence \(key)".utf8))) }
  /// Shows that this is the known computer: many networks use the same addresses.
  public static func lanProof(_ key: String, hostId: String, nonce: String) -> String {
    toBase64Url(mac(fromBase64Url(key) ?? Data(count: 32), ["palmdesk/1 lan", hostId, nonce]))
  }
  static func sha256(_ data: Data) -> Data { Data(SHA256.hash(data: data)) }

  // MARK: sealing

  static func hkdf(_ key: Data, info: String, count: Int) -> Data {
    HKDF<SHA256>.deriveKey(inputKeyMaterial: SymmetricKey(data: key), salt: Data(), info: Data(info.utf8), outputByteCount: count)
      .withUnsafeBytes { Data($0) }
  }
  /// AES-256-GCM: 12 bytes of nonce, the text, 16 bytes of tag.
  static func seal(_ text: Data, key: Data, aad: Data) -> Data? {
    try? AES.GCM.seal(text, using: SymmetricKey(data: key), authenticating: aad).combined
  }
  static func open(_ sealed: Data, key: Data, aad: Data) -> Data? {
    guard let box = try? AES.GCM.SealedBox(combined: sealed) else { return nil }
    return try? AES.GCM.open(box, using: SymmetricKey(data: key), authenticating: aad)
  }

  /// Takes the same time wherever the difference is.
  public static func safeEqual(_ a: String, _ b: String) -> Bool {
    let x = Array(a.utf8), y = Array(b.utf8)
    guard x.count == y.count else { return false }
    var diff: UInt8 = 0
    for i in x.indices { diff |= x[i] ^ y[i] }
    return diff == 0
  }
}

/// Without spaces and dashes, which people type into codes and keys.
func withoutSpaces(_ s: String) -> String {
  String(String.UnicodeScalarView(s.unicodeScalars.filter { !isSpace($0) && $0 != "-" }))
}
/// \s of a JavaScript pattern.
func isSpace(_ u: Unicode.Scalar) -> Bool {
  switch u.value {
  case 0x09...0x0D, 0x20, 0xA0, 0x1680, 0x2000...0x200A, 0x2028, 0x2029, 0x202F, 0x205F, 0x3000, 0xFEFF: return true
  default: return false
  }
}

/// RFC 4648 letters without padding, for keys that people type.
enum Base32 {
  private static let alphabet = Array("ABCDEFGHIJKLMNOPQRSTUVWXYZ234567".utf8)

  static func encode(_ data: Data) -> String {
    var out: [UInt8] = []
    var bits = 0, value = 0
    for b in data {
      value = (value << 8 | Int(b)) & 0xFFFF
      bits += 8
      while bits >= 5 {
        bits -= 5
        out.append(alphabet[value >> bits & 31])
      }
    }
    if bits > 0 { out.append(alphabet[value << (5 - bits) & 31]) }
    return String(decoding: out, as: UTF8.self)
  }

  /// Spaces, dashes and case do not matter. nil when a character does not belong.
  static func decode(_ text: String) -> Data? {
    var out = Data()
    var bits = 0, value = 0
    var clean = Array(withoutSpaces(text).uppercased().utf8)
    while clean.last == 0x3D { clean.removeLast() }
    for c in clean {
      guard let v = alphabet.firstIndex(of: c) else { return nil }
      value = (value << 5 | v) & 0xFFFF
      bits += 5
      if bits >= 8 {
        bits -= 8
        out.append(UInt8(truncatingIfNeeded: value >> bits))
      }
    }
    return out
  }
}
