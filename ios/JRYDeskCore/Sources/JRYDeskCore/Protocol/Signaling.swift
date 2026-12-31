import Foundation

public enum Limits {
  public static let protocolVersion = 1
  public static let defaultPort = 8470
  public static let maxSignalBytes = 256 * 1024
  public static let maxClipboardChars = 60_000
  public static let maxWallpaperChars = 90_000
  public static let maxChatChars = 2_000
  public static let maxTextChars = 4_000
  /// Numbers in one `draw` message; x and y count separately.
  public static let maxDrawNumbers = 400
  public static let maxOfferItems = 500
  public static let maxTreeEntries = 20_000
  /// Pictures up to this size are fetched without asking.
  public static let autoClipBytes: Int64 = 12 * 1024 * 1024
  public static let fileChunkBytes = 32 * 1024
  public static let fileBufferHigh = 1024 * 1024
  public static let fileBufferLow = 256 * 1024
}

public struct IceServer: Equatable, Sendable {
  public var urls: [String]
  public var username: String?
  public var credential: String?
  public init(urls: [String], username: String? = nil, credential: String? = nil) {
    self.urls = urls
    self.username = username
    self.credential = credential
  }

  var json: JSON { .obj(["urls": .strings(urls), "username": username.map(JSON.string), "credential": credential.map(JSON.string)]) }

  static func parse(_ v: JSON) -> IceServer? {
    guard let o = v.asObject,
          let urls = o["urls"].list(8, { u -> String? in
            guard let s = Optional(u).str(512), ["stun:", "stuns:", "turn:", "turns:"].contains(where: { s.utf8.starts(with: $0.utf8) }) else { return nil }
            return s
          })
    else { return nil }
    return IceServer(urls: urls, username: o["username"].str(512), credential: o["credential"].str(512))
  }
}

public enum SignalErrorCode: String, CaseIterable, Sendable {
  case badVersion = "bad-version", badMessage = "bad-message", badSecret = "bad-secret"
  case hostOffline = "host-offline", hostBusy = "host-busy", rateLimited = "rate-limited"
  /// Only hosts get this one: the server wants a key from them.
  case serverKey = "server-key"
  /// Nobody on the network of the sleeping computer is online to wake it.
  case noHelper = "no-helper"
  case blocked
}

public enum SessionEndReason: String, CaseIterable, Sendable {
  case clientLeft = "client-left", hostLeft = "host-left", closedByHost = "closed-by-host", authFailed = "auth-failed"
  case busy, replaced, timeout, error
}

/// What a host leaves with the server so that a neighbour can wake it.
public struct WakeRecord: Equatable, Sendable {
  public var macs: [String]
  public var net, proof: String
  public init(macs: [String], net: String, proof: String) {
    self.macs = macs
    self.net = net
    self.proof = proof
  }

  var json: JSON { .obj(["macs": .strings(macs), "net": .string(net), "proof": .string(proof)]) }
  static func parse(_ v: JSON?) -> WakeRecord? {
    guard let o = v?.asObject, let macs = o["macs"].macs, let net = o["net"].b64(43, 43), let proof = o["proof"].b64(43, 43) else { return nil }
    return WakeRecord(macs: macs, net: net, proof: proof)
  }
}

/// What the server tells a computer about itself. `badgeKey` checks the badges of those who connect.
public struct HostPlan: Equatable, Sendable {
  public var plan: Plan
  public var limits: Bool
  public var badgeKey: String
  public var signedIn: Bool
  public init(plan: Plan, limits: Bool, badgeKey: String, signedIn: Bool = false) {
    self.plan = plan
    self.limits = limits
    self.badgeKey = badgeKey
    self.signedIn = signedIn
  }

  var json: JSON { .obj(["plan": .string(plan.rawValue), "limits": .bool(limits), "badgeKey": .string(badgeKey), "signedIn": .bool(signedIn)]) }
  static func parse(_ v: JSON?) -> HostPlan? {
    guard let o = v?.asObject, let plan = o["plan"].oneOf(Plan.self), let limits = o["limits"].bool, let key = o["badgeKey"].b64(43, 43) else { return nil }
    return HostPlan(plan: plan, limits: limits, badgeKey: key, signedIn: o["signedIn"].bool == true)
  }
}

/// Messages a host or client sends to the server.
public enum ToServer: Equatable, Sendable {
  /// pass: of the account, "" when it has just been signed out. presence: proof of the presence key.
  case hostRegister(v: Int, hostId: String?, hostSecret: String, name: String, serverKey: String? = nil, wake: WakeRecord? = nil,
                    pass: String? = nil, presence: String? = nil)
  /// pass: tells the server who asks. The computer itself never hears it.
  case clientConnect(v: Int, hostId: String, pass: String? = nil)
  /// To the way in that a computer keeps open on its own network: is it really that computer?
  case clientProve(v: Int, hostId: String, nonce: String)
  case clientWake(v: Int, hostId: String, key: String, pass: String? = nil)
  case relay(sessionId: String, data: JSON)
  case sessionEnd(sessionId: String, reason: SessionEndReason)

  public var json: JSON {
    switch self {
    case let .hostRegister(v, id, secret, name, key, wake, pass, presence):
      return .obj(["t": .string("host:register"), "v": .number(Double(v)), "hostId": id.map(JSON.string),
                   "hostSecret": .string(secret), "name": .string(name), "serverKey": key.map(JSON.string), "wake": wake?.json,
                   "pass": pass.map(JSON.string), "presence": presence.map(JSON.string)])
    case let .clientConnect(v, id, pass):
      return .obj(["t": .string("client:connect"), "v": .number(Double(v)), "hostId": .string(id), "pass": pass.map(JSON.string)])
    case let .clientProve(v, id, nonce):
      return .obj(["t": .string("client:prove"), "v": .number(Double(v)), "hostId": .string(id), "nonce": .string(nonce)])
    case let .clientWake(v, id, key, pass):
      return .obj(["t": .string("client:wake"), "v": .number(Double(v)), "hostId": .string(id), "key": .string(key), "pass": pass.map(JSON.string)])
    case let .relay(id, data): return .obj(["t": .string("relay"), "sessionId": .string(id), "data": data])
    case let .sessionEnd(id, reason):
      return .obj(["t": .string("session:end"), "sessionId": .string(id), "reason": .string(reason.rawValue)])
    }
  }
  public func encode() -> String { json.stringify() }

  public static func parse(_ text: String) -> ToServer? { JSON.message(text).flatMap(parse) }
  public static func parse(_ v: JSON) -> ToServer? {
    guard let o = v.asObject, case .string(let t)? = o["t"] else { return nil }
    switch t {
    case "host:register":
      guard let v = o["v"].int(0, 1e6), let secret = o["hostSecret"].b64(43, 43), let name = o["name"].str(64),
            let id = o.optional("hostId", { $0.hostId }), let key = o.optional("serverKey", { $0.str(128, min: 1) }),
            let wake = o.optional("wake", { WakeRecord.parse($0) }), let presence = o.optional("presence", { $0.b64(43, 43) }),
            let pass = o.optional("pass", { $0 == .string("") ? "" : $0.b64(43, 43) }) else { return nil }
      return .hostRegister(v: Int(v), hostId: id, hostSecret: secret, name: name, serverKey: key, wake: wake, pass: pass, presence: presence)
    case "client:connect":
      guard let v = o["v"].int(0, 1e6), let id = o["hostId"].hostId, let pass = o.optional("pass", { $0.b64(43, 43) }) else { return nil }
      return .clientConnect(v: Int(v), hostId: id, pass: pass)
    case "client:prove":
      guard let v = o["v"].int(0, 1e6), let id = o["hostId"].hostId, let nonce = o["nonce"].b64(22, 64) else { return nil }
      return .clientProve(v: Int(v), hostId: id, nonce: nonce)
    case "client:wake":
      guard let v = o["v"].int(0, 1e6), let id = o["hostId"].hostId, let key = o["key"].b64(43, 43),
            let pass = o.optional("pass", { $0.b64(43, 43) }) else { return nil }
      return .clientWake(v: Int(v), hostId: id, key: key, pass: pass)
    case "relay":
      guard let id = o["sessionId"].str(64, min: 1), let data = o["data"] else { return nil }
      return .relay(sessionId: id, data: data)
    case "session:end":
      guard let id = o["sessionId"].str(64, min: 1), let r = o["reason"].oneOf(SessionEndReason.self) else { return nil }
      return .sessionEnd(sessionId: id, reason: r)
    default: return nil
    }
  }
}

/// Messages the server sends.
public enum FromServer: Equatable, Sendable {
  case hostRegistered(hostId: String, iceServers: [IceServer], plan: HostPlan? = nil)
  case hostPlan(HostPlan)
  case clientConnected(sessionId: String, iceServers: [IceServer])
  case clientProof(mac: String)
  /// Magic packets are being sent by this many computers.
  case clientWoken(helpers: Int)
  case hostWake(macs: [String])
  case sessionNew(sessionId: String, ip: String, iceServers: [IceServer])
  case relay(sessionId: String, data: JSON)
  case sessionEnd(sessionId: String, reason: SessionEndReason)
  case error(code: SignalErrorCode, message: String?)

  public var json: JSON {
    func ice(_ s: [IceServer]) -> JSON { .array(s.map(\.json)) }
    switch self {
    case let .hostRegistered(id, s, plan):
      return .obj(["t": .string("host:registered"), "hostId": .string(id), "iceServers": ice(s), "plan": plan?.json])
    case let .hostPlan(plan): return .obj(["t": .string("host:plan"), "plan": plan.json])
    case let .clientConnected(id, s): return .obj(["t": .string("client:connected"), "sessionId": .string(id), "iceServers": ice(s)])
    case let .clientProof(mac): return .obj(["t": .string("client:proof"), "mac": .string(mac)])
    case let .clientWoken(helpers): return .obj(["t": .string("client:woken"), "helpers": .number(Double(helpers))])
    case let .hostWake(macs): return .obj(["t": .string("host:wake"), "macs": .strings(macs)])
    case let .sessionNew(id, ip, s):
      return .obj(["t": .string("session:new"), "sessionId": .string(id), "ip": .string(ip), "iceServers": ice(s)])
    case let .relay(id, data): return ToServer.relay(sessionId: id, data: data).json
    case let .sessionEnd(id, reason): return ToServer.sessionEnd(sessionId: id, reason: reason).json
    case let .error(code, message):
      return .obj(["t": .string("error"), "code": .string(code.rawValue), "message": message.map(JSON.string)])
    }
  }
  public func encode() -> String { json.stringify() }

  public static func parse(_ text: String) -> FromServer? { JSON.message(text).flatMap(parse) }
  public static func parse(_ v: JSON) -> FromServer? {
    guard let o = v.asObject, case .string(let t)? = o["t"] else { return nil }
    let ice = o["iceServers"].list(16, IceServer.parse)
    switch t {
    case "host:registered":
      guard let id = o["hostId"].hostId, let ice else { return nil }
      return .hostRegistered(hostId: id, iceServers: ice, plan: HostPlan.parse(o["plan"]))
    case "host:plan": return HostPlan.parse(o["plan"]).map { .hostPlan($0) }
    case "client:connected":
      guard let id = o["sessionId"].str(64, min: 1), let ice else { return nil }
      return .clientConnected(sessionId: id, iceServers: ice)
    case "client:proof": return o["mac"].b64(43, 43).map { .clientProof(mac: $0) }
    case "client:woken": return o["helpers"].int(0, 1000).map { .clientWoken(helpers: Int($0)) }
    case "host:wake": return o["macs"].macs.map { .hostWake(macs: $0) }
    case "session:new":
      guard let id = o["sessionId"].str(64, min: 1), let ip = o["ip"].str(64), let ice else { return nil }
      return .sessionNew(sessionId: id, ip: ip, iceServers: ice)
    case "relay", "session:end":
      switch ToServer.parse(.object(o)) {
      case let .relay(id, data)?: return .relay(sessionId: id, data: data)
      case let .sessionEnd(id, reason)?: return .sessionEnd(sessionId: id, reason: reason)
      default: return nil
      }
    case "error":
      return o["code"].oneOf(SignalErrorCode.self).map { .error(code: $0, message: o["message"].str(512)) }
    default: return nil
    }
  }
}
