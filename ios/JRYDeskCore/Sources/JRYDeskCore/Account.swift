import Foundation

/// 方案, from the least to the most.
public enum Plan: String, CaseIterable, Sendable {
  case free, paid, admin
  public var name: String {
    switch self {
    case .free: return "Free"
    case .paid: return "Pro"
    case .admin: return "Admin"
    }
  }
}

/// What /api/account answers when it does not do what it was asked for, and what can go wrong on the way there.
public enum AccountProblem: String, CaseIterable, Error, Sendable {
  case off, badRequest = "bad-request", signedOut = "signed-out", expired, rateLimited = "rate-limited", full, forbidden, notFound = "not-found", otherAccount = "other-account"
  /// The owner of the server has turned the account off.
  case suspended
  case licenceUnknown = "licence-unknown", licenceExpired = "licence-expired", licenceRevoked = "licence-revoked", licenceDevices = "licence-devices"
  /// No answer from the server; the person changed their mind in the browser.
  case unreachable, cancelled

  /// The pass is of no use any more.
  var gone: Bool { self == .signedOut || self == .suspended }
}

/// Text that shows a computer which plan this device has: base64url '.' signature.
func isBadge(_ s: String) -> Bool {
  let parts = s.split(separator: ".", omittingEmptySubsequences: false)
  return parts.count == 2 && (20...1000).contains(parts[0].utf8.count) && parts[1].utf8.count == 86 && parts.allSatisfy { $0.utf8.allSatisfy(isBase64Url) }
}

public struct AccountInfo: Equatable, Sendable {
  /// Google is set up on this server; without it there are only licence codes.
  public var signIn: Bool
  /// Connections of the free plan end after a while.
  public var limits: Bool
  /// This app has to be the newest before it goes on.
  public var forced: Bool
  /// Devices where nobody signed in may use the server, too.
  public var guests: Bool
  public init(signIn: Bool, limits: Bool, forced: Bool = false, guests: Bool = true) {
    self.guests = guests
    self.signIn = signIn
    self.limits = limits
    self.forced = forced
  }
  static func parse(_ v: JSON?) -> AccountInfo? {
    guard let o = v?.asObject, let signIn = o["signIn"].bool, let limits = o["limits"].bool else { return nil }
    var forced = false
    if case .array(let targets)? = o["forced"] { forced = targets.contains(.string("ios")) }
    return AccountInfo(signIn: signIn, limits: limits, forced: forced, guests: o["guests"].bool ?? true)
  }
}

/// This person, this device and what they may do. Port of parseMe in packages/protocol/src/account.ts.
public struct Me: Equatable, Sendable {
  public struct Account: Equatable, Sendable {
    public var id, name, email: String
    /// A small JPEG, PNG or WebP.
    public var picture: Data?
    public var plan: Plan
    public var until: Double?
  }
  public struct Licence: Equatable, Sendable {
    /// Last characters of the code.
    public var hint: String
    public var plan: Plan
    public var until: Double?
  }
  public var account: Account?
  public var licence: Licence?
  /// The better one of both, now.
  public var plan: Plan
  /// Epoch ms; nil: for ever.
  public var until: Double?
  public var badge: String
  /// Sync key of the address book of this account.
  public var book: String?
  /// As it came, for the time without a connection.
  var source: JSON

  /// As the server writes it.
  public init?(json: String) {
    guard let me = Me.parse(JSON.parse(json)) else { return nil }
    self = me
  }
  private init(plan: Plan, until: Double?, badge: String, source: JSON) {
    self.plan = plan
    self.until = until
    self.badge = badge
    self.source = source
  }
  static func parse(_ v: JSON?) -> Me? {
    guard let v, let o = v.asObject, case .string(let badge)? = o["badge"], isBadge(badge) else { return nil }
    var me = Me(plan: plan(o["plan"]), until: when(o["until"]), badge: badge, source: v)
    if case .string(let book)? = o["book"] { me.book = book.prefixUTF16(64) }
    if case .object(let a)? = o["account"], case .string(let id)? = a["id"] {
      me.account = Account(id: id.prefixUTF16(64), name: text(a["name"], 100), email: text(a["email"], 254), picture: picture(a["picture"]),
                           plan: plan(a["plan"]), until: when(a["until"]))
    }
    if case .object(let l)? = o["licence"] { me.licence = Licence(hint: text(l["hint"], 8), plan: plan(l["plan"]), until: when(l["until"])) }
    return me
  }
  private static func text(_ v: JSON?, _ max: Int) -> String {
    if case .string(let s)? = v { return s.prefixUTF16(max) }
    return ""
  }
  private static func plan(_ v: JSON?) -> Plan { v.oneOf(Plan.self) ?? .free }
  private static func when(_ v: JSON?) -> Double? { v.int(1, maxSafeInteger).map(Double.init) }
  /// Only pictures that came along: an address would tell somebody who looks at them when.
  private static func picture(_ v: JSON?) -> Data? {
    guard case .string(let s)? = v, s.utf8.count < 90_000 else { return nil }
    for type in ["jpeg", "png", "webp"] where s.hasPrefix("data:image/\(type);base64,") { return Data(base64Encoded: String(s.dropFirst(19 + type.utf8.count))) }
    return nil
  }
}

/// One device of the account.
public struct AccountDevice: Equatable, Identifiable, Sendable {
  public enum Kind: String, CaseIterable, Sendable { case windows, web, ios, android }
  public var id, name: String
  public var kind: Kind
  /// Of a computer that can be controlled.
  public var hostId: String?
  public var online: Bool
  public var seenAt: Double
  /// This one.
  public var current: Bool
  public init(id: String, name: String, kind: Kind, hostId: String?, online: Bool, seenAt: Double, current: Bool) {
    self.id = id
    self.name = name
    self.kind = kind
    self.hostId = hostId
    self.online = online
    self.seenAt = seenAt
    self.current = current
  }
  static func parse(_ v: JSON) -> AccountDevice? {
    guard let o = v.asObject, let id = o["id"].str(200, min: 1), case .string(let name)? = o["name"], let kind = o["kind"].oneOf(Kind.self),
          let online = o["online"].bool, let current = o["current"].bool else { return nil }
    return AccountDevice(id: id, name: name.prefixUTF16(64), kind: kind, hostId: o["hostId"].hostId, online: online,
                         seenAt: o["seenAt"].num(0, maxSafeInteger) ?? 0, current: current)
  }
}

public enum Licence {
  private static let letters = Set("ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789".unicodeScalars)

  /// As people type or paste it. nil when it cannot be a code.
  public static func normalize(_ input: String) -> String? {
    let code = clean(input)
    return (8...32).contains(code.unicodeScalars.count) && code.unicodeScalars.allSatisfy(letters.contains) ? code : nil
  }
  /// XXXXX-XXXXX-XXXXX-XXXXX; a code that the owner has chosen stays as it is.
  public static func format(_ input: String) -> String {
    let all = Array(clean(input))
    guard all.count == 20 else { return String(all) }
    return stride(from: 0, to: all.count, by: 5).map { String(all[$0..<min($0 + 5, all.count)]) }.joined(separator: "-")
  }
  private static func clean(_ s: String) -> String {
    let kept = DeskCrypto.nfkc(s).unicodeScalars.filter { !isSpace($0) && $0 != "-" && !(0x2010...0x2015).contains($0.value) }
    return String(String.UnicodeScalarView(kept)).uppercased()
  }
}

/// One attempt to sign in with the browser of the system. PKCE: only who began it can use the answer.
struct SignIn: Equatable {
  /// The app is reached under this scheme.
  static let redirect = "jrydesk://signin"
  var verifier = DeskCrypto.randomToken(32)
  var state = DeskCrypto.randomToken(16)

  static func challenge(_ verifier: String) -> String { DeskCrypto.toBase64Url(DeskCrypto.sha256(Data(verifier.utf8))) }
  func url(_ server: String) -> String { "\(server)\(AccountCenter.path)/start?redirect=app&challenge=\(Self.challenge(verifier))&state=\(state)" }

  /// The address that the browser came back with.
  func code(_ url: String) throws -> String {
    var fields: [String: String] = [:]
    // The browser may leave the fragment of the page before.
    let url = url.contains("?") ? String(url.prefix { $0 != "#" }) : url
    if let at = url.firstIndex(where: { $0 == "?" || $0 == "#" }) {
      for pair in url[url.index(after: at)...].split(separator: "&") {
        let parts = pair.split(separator: "=", maxSplits: 1, omittingEmptySubsequences: false).map(String.init)
        if parts.count == 2, fields[parts[0]] == nil { fields[parts[0]] = parts[1] }
      }
    }
    guard url.hasPrefix(Self.redirect), fields["state"] == state else { throw AccountProblem.badRequest }
    if let code = fields["code"], Optional(JSON.string(code)).b64(43, 43) != nil { return code }
    throw fields["error"].flatMap(AccountProblem.init) ?? .badRequest
  }
}
