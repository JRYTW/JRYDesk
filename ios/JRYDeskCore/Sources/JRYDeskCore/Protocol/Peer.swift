import Foundation

/// The first five are in every version; the others are new in 3.0 and count as refused when a message lacks them.
public struct Permissions: Equatable, Sendable {
  public var input, clipboard, files, audio, system: Bool
  public var draw, record, print, privacy, tunnel: Bool
  public init(input: Bool, clipboard: Bool, files: Bool, audio: Bool, system: Bool, draw: Bool = false, record: Bool = false,
              print: Bool = false, privacy: Bool = false, tunnel: Bool = false) {
    self.input = input
    self.clipboard = clipboard
    self.files = files
    self.audio = audio
    self.system = system
    self.draw = draw
    self.record = record
    self.print = print
    self.privacy = privacy
    self.tunnel = tunnel
  }
  public static let none = Permissions(input: false, clipboard: false, files: false, audio: false, system: false)
  public static let all = Permissions(input: true, clipboard: true, files: true, audio: true, system: true, draw: true, record: true,
                                      print: true, privacy: true, tunnel: true)

  var json: JSON {
    .obj(["input": .bool(input), "clipboard": .bool(clipboard), "files": .bool(files), "audio": .bool(audio), "system": .bool(system),
          "draw": .bool(draw), "record": .bool(record), "print": .bool(print), "privacy": .bool(privacy), "tunnel": .bool(tunnel)])
  }
  static func parse(_ v: JSON?) -> Permissions? {
    guard let o = v?.asObject, let i = o["input"].bool, let c = o["clipboard"].bool, let f = o["files"].bool,
          let a = o["audio"].bool, let s = o["system"].bool else { return nil }
    func extra(_ key: String) -> Bool { o[key].bool == true }
    return Permissions(input: i, clipboard: c, files: f, audio: a, system: s, draw: extra("draw"), record: extra("record"),
                       print: extra("print"), privacy: extra("privacy"), tunnel: extra("tunnel"))
  }
}

/// What one side can do beyond 2.0. Neither side sends a message of a feature that the other did not list.
public enum Feature: String, CaseIterable, Sendable {
  case code, clip, tree, resume, people, draw, record, print, privacy, tunnel, desk, sas, auto, wake, wallpaper, lan, presence, limit, touch
  /// Together with `touch`: it is a television, with the keys of a remote control.
  case tv

  static func json(_ set: Set<Feature>?) -> JSON? { set.map { set in .strings(allCases.filter(set.contains).map(\.rawValue)) } }
  /// Names of a newer version are dropped, not refused. nil when the field is no list.
  static func parse(_ v: JSON?) -> Set<Feature>? {
    guard case .array(let list)? = v else { return nil }
    return Set(list.prefix(64).compactMap { Optional($0).oneOf(Feature.self) })
  }
}

public enum AuthMethod: String, CaseIterable, Sendable { case password, token, prompt }

public enum AuthFailReason: String, CaseIterable, Sendable {
  case wrongCredentials = "wrong-credentials", locked, denied, busy, methodDisabled = "method-disabled", timeout
}

public struct IceCandidate: Equatable, Sendable {
  public var candidate: String
  public var sdpMid: String?
  public var sdpMLineIndex: Int?
  public init(candidate: String, sdpMid: String?, sdpMLineIndex: Int?) {
    self.candidate = candidate
    self.sdpMid = sdpMid
    self.sdpMLineIndex = sdpMLineIndex
  }

  static func json(_ c: IceCandidate?) -> JSON {
    guard let c else { return .null }
    return .obj(["candidate": .string(c.candidate), "sdpMid": c.sdpMid.map(JSON.string) ?? .null,
                 "sdpMLineIndex": c.sdpMLineIndex.map { .number(Double($0)) } ?? .null])
  }

  enum Parsed { case invalid, value(IceCandidate?) }
  static func parse(_ v: JSON?) -> Parsed {
    guard let v else { return .invalid }
    if v == .null { return .value(nil) }
    guard let o = v.asObject, let c = o["candidate"].str(2048) else { return .invalid }
    var out = IceCandidate(candidate: c, sdpMid: nil, sdpMLineIndex: nil)
    if let mid = o["sdpMid"], mid != .null {
      guard let s = Optional(mid).str(64) else { return .invalid }
      out.sdpMid = s
    }
    if let idx = o["sdpMLineIndex"], idx != .null {
      guard let n = Optional(idx).int(0, 64) else { return .invalid }
      out.sdpMLineIndex = Int(n)
    }
    return .value(out)
  }
}

public enum PeerFromClient: Equatable, Sendable {
  case hello(clientNonce: String, clientName: String, deviceId: String, features: Set<Feature>? = nil)
  /// `mac` is clientProof() for password and token, "" for prompt.
  case auth(method: AuthMethod, mac: String)
  /// Answer to `authCode`; `mac` is codeProof(). The code itself never travels.
  case code(mac: String)
  case answer(sdp: String, mac: String)
  case ice(IceCandidate?)

  public var json: JSON {
    switch self {
    case let .hello(nonce, name, device, features):
      return .obj(["t": .string("hello"), "clientNonce": .string(nonce), "clientName": .string(name), "deviceId": .string(device),
                   "features": Feature.json(features)])
    case let .code(mac): return .obj(["t": .string("code"), "mac": .string(mac)])
    case let .auth(method, mac): return .obj(["t": .string("auth"), "method": .string(method.rawValue), "mac": .string(mac)])
    case let .answer(sdp, mac): return .obj(["t": .string("sdp"), "type": .string("answer"), "sdp": .string(sdp), "mac": .string(mac)])
    case let .ice(c): return .obj(["t": .string("ice"), "candidate": IceCandidate.json(c)])
    }
  }
  public func encode() -> String { json.stringify() }

  public static func parse(_ text: String) -> PeerFromClient? { JSON.message(text).flatMap(parse) }
  public static func parse(_ v: JSON) -> PeerFromClient? {
    guard let o = v.asObject, case .string(let t)? = o["t"] else { return nil }
    switch t {
    case "hello":
      guard let n = o["clientNonce"].b64(22, 64), let name = o["clientName"].str(64), let d = o["deviceId"].b64(16, 64) else { return nil }
      return .hello(clientNonce: n, clientName: name, deviceId: d, features: Feature.parse(o["features"]))
    case "code": return o["mac"].b64(43, 43).map { .code(mac: $0) }
    case "auth":
      guard let m = o["method"].oneOf(AuthMethod.self), let mac = o["mac"].macOrEmpty else { return nil }
      return .auth(method: m, mac: mac)
    case "sdp":
      guard o["type"] == .string("answer"), let sdp = o["sdp"].str(maxSdp, min: 1), let mac = o["mac"].macOrEmpty else { return nil }
      return .answer(sdp: sdp, mac: mac)
    case "ice":
      guard case .value(let c) = IceCandidate.parse(o["candidate"]) else { return nil }
      return .ice(c)
    default: return nil
    }
  }
}

public struct Challenge: Equatable, Sendable {
  public var hostNonce: String
  public var salt: String
  public var iterations: Int
  public var hostName: String
  public var methods: [AuthMethod]
  public init(hostNonce: String, salt: String, iterations: Int, hostName: String, methods: [AuthMethod]) {
    self.hostNonce = hostNonce
    self.salt = salt
    self.iterations = iterations
    self.hostName = hostName
    self.methods = methods
  }
}

public enum PeerFromHost: Equatable, Sendable {
  case challenge(Challenge)
  case authPending
  /// The password was right and the host wants the code of the authenticator app too. `mac` is hostProof(): it is
  /// checked before the user is asked. Sent again with retry after a wrong code.
  case authCode(mac: String, retry: Bool)
  /// `mac` is hostProof(), or "" for prompt. `iceServers`: with the credentials of the relay, which strangers do not get.
  case authOk(mac: String, permissions: Permissions, iceServers: [IceServer]? = nil)
  /// After wrong-credentials the client may send another `auth` on the same challenge.
  case authFail(reason: AuthFailReason, retryAfterMs: Double?)
  case offer(sdp: String, mac: String)
  case ice(IceCandidate?)

  public var json: JSON {
    switch self {
    case let .challenge(c):
      return .obj(["t": .string("challenge"), "hostNonce": .string(c.hostNonce), "salt": .string(c.salt),
                   "iterations": .number(Double(c.iterations)), "hostName": .string(c.hostName),
                   "methods": .strings(c.methods.map(\.rawValue))])
    case .authPending: return .obj(["t": .string("auth-pending")])
    case let .authCode(mac, retry): return .obj(["t": .string("auth-code"), "mac": .string(mac), "retry": .bool(retry)])
    case let .authOk(mac, p, ice):
      return .obj(["t": .string("auth-ok"), "mac": .string(mac), "permissions": p.json, "iceServers": ice.map { .array($0.map(\.json)) }])
    case let .authFail(reason, ms):
      return .obj(["t": .string("auth-fail"), "reason": .string(reason.rawValue), "retryAfterMs": ms.map(JSON.number)])
    case let .offer(sdp, mac): return .obj(["t": .string("sdp"), "type": .string("offer"), "sdp": .string(sdp), "mac": .string(mac)])
    case let .ice(c): return .obj(["t": .string("ice"), "candidate": IceCandidate.json(c)])
    }
  }
  public func encode() -> String { json.stringify() }

  public static func parse(_ text: String) -> PeerFromHost? { JSON.message(text).flatMap(parse) }
  public static func parse(_ v: JSON) -> PeerFromHost? {
    guard let o = v.asObject, case .string(let t)? = o["t"] else { return nil }
    switch t {
    case "challenge":
      // The iteration cap stops a hostile server from freezing the phone; the floor stops a weak-KDF downgrade.
      guard let nonce = o["hostNonce"].b64(22, 64), let salt = o["salt"].b64(22, 64), let n = o["iterations"].int(50_000, 1_000_000),
            let name = o["hostName"].str(64), let methods = o["methods"].list(3, { Optional($0).oneOf(AuthMethod.self) })
      else { return nil }
      return .challenge(Challenge(hostNonce: nonce, salt: salt, iterations: Int(n), hostName: name, methods: methods))
    case "auth-pending": return .authPending
    case "auth-code":
      guard let mac = o["mac"].b64(43, 43), let retry = o["retry"].bool else { return nil }
      return .authCode(mac: mac, retry: retry)
    case "auth-ok":
      guard let mac = o["mac"].macOrEmpty, let p = Permissions.parse(o["permissions"]),
            let ice = o.optional("iceServers", { $0.list(16, IceServer.parse) }) else { return nil }
      return .authOk(mac: mac, permissions: p, iceServers: ice)
    case "auth-fail":
      return o["reason"].oneOf(AuthFailReason.self).map { .authFail(reason: $0, retryAfterMs: o["retryAfterMs"].num(0, 86_400_000)) }
    case "sdp":
      guard o["type"] == .string("offer"), let sdp = o["sdp"].str(maxSdp, min: 1), let mac = o["mac"].macOrEmpty else { return nil }
      return .offer(sdp: sdp, mac: mac)
    case "ice":
      guard case .value(let c) = IceCandidate.parse(o["candidate"]) else { return nil }
      return .ice(c)
    default: return nil
    }
  }
}
