import Foundation

public struct DisplayInfo: Equatable, Identifiable, Sendable {
  public var id, name: String
  /// Physical pixels.
  public var width, height: Int
  public var primary: Bool
  public init(id: String, name: String, width: Int, height: Int, primary: Bool) {
    self.id = id
    self.name = name
    self.width = width
    self.height = height
    self.primary = primary
  }

  var json: JSON {
    .obj(["id": .string(id), "name": .string(name), "width": .number(Double(width)), "height": .number(Double(height)), "primary": .bool(primary)])
  }
  static func parse(_ v: JSON) -> DisplayInfo? {
    guard let o = v.asObject, let id = o["id"].str(64, min: 1), let name = o["name"].str(128), let w = o["width"].int(1, 65535),
          let h = o["height"].int(1, 65535), let p = o["primary"].bool else { return nil }
    return DisplayInfo(id: id, name: name, width: Int(w), height: Int(h), primary: p)
  }
}

public enum QualityPreset: String, CaseIterable, Sendable { case auto, smooth, balanced, sharp }
/// sas is Ctrl+Alt+Del and needs feature `sas`.
/// Keys of a phone.
public enum NavKey: String, CaseIterable, Sendable {
  case back, home, recents, notifications, lock
  // Of a remote control, for a host with the feature `tv`.
  case up, down, left, right, ok, volumeUp = "volume-up", volumeDown = "volume-down", mute, play
}
public enum SystemAction: String, CaseIterable, Sendable { case lock, sleep, restart, shutdown, sas }
public enum NoticeCode: String, CaseIterable, Sendable { case permissionDenied = "permission-denied", actionFailed = "action-failed" }
public enum ByeReason: String, CaseIterable, Sendable {
  case closedByHost = "closed-by-host", replaced, hostQuit = "host-quit"
  /// The service hands over between the sign-in screen and the desktop of a user: connect again at once.
  case handoff
  /// The free plan has an end to every connection.
  case timeLimit = "time-limit"
  case guestLimit = "guest-limit"
}

/// Someone who is connected to the same computer.
public struct Person: Equatable, Identifiable, Sendable {
  public var id, name: String
  public var input, recording: Bool
  public init(id: String, name: String, input: Bool, recording: Bool) {
    self.id = id
    self.name = name
    self.input = input
    self.recording = recording
  }

  var json: JSON { .obj(["id": .string(id), "name": .string(name), "input": .bool(input), "recording": .bool(recording)]) }
  static func parse(_ v: JSON) -> Person? {
    guard let o = v.asObject, let id = o["id"].str(64, min: 1), let name = o["name"].str(64), let input = o["input"].bool,
          let recording = o["recording"].bool else { return nil }
    return Person(id: id, name: name, input: input, recording: recording)
  }
}

/// What the screen shows now. secure is a permission prompt of Windows.
public enum DeskPlace: String, CaseIterable, Sendable { case user, lock, login, secure }

/// Everything a client must remember to wake this computer later.
public struct WakeInfo: Equatable, Sendable {
  public var macs: [String]
  /// Directed broadcast addresses of its networks, for clients on the same network.
  public var broadcasts: [String]
  /// For `client:wake`.
  public var key: String
  public init(macs: [String], broadcasts: [String], key: String) {
    self.macs = macs
    self.broadcasts = broadcasts
    self.key = key
  }

  var json: JSON { .obj(["macs": .strings(macs), "broadcasts": .strings(broadcasts), "key": .string(key)]) }
  /// Also for wake details that this app stored.
  static func parse(_ v: JSON?) -> WakeInfo? {
    guard let o = v?.asObject, let macs = o["macs"].macs, let key = o["key"].b64(43, 43),
          let broadcasts = o["broadcasts"].list(8, { Optional($0).str(15).flatMap { parseIPv4($0) == nil ? nil : $0 } }) else { return nil }
    return WakeInfo(macs: macs, broadcasts: broadcasts, key: key)
  }
}

public enum OfferKind: String, CaseIterable, Sendable { case image, files, print }

/// Relative path with '/'; folders have size 0.
public struct OfferItem: Equatable, Sendable {
  public var rel: String
  public var size: Int64
  public var dir: Bool
  public init(rel: String, size: Int64, dir: Bool) {
    self.rel = rel
    self.size = size
    self.dir = dir
  }

  var json: JSON { .obj(["rel": .string(rel), "size": .number(Double(size)), "dir": .bool(dir)]) }
  static func parse(_ v: JSON) -> OfferItem? {
    guard let o = v.asObject, let rel = o["rel"].relativePath, let size = o["size"].size, let dir = o["dir"].bool else { return nil }
    return OfferItem(rel: rel, size: size, dir: dir)
  }
}

/// Something the host has ready: a picture or files on its clipboard, or a printed document.
public struct Offer: Equatable, Identifiable, Sendable {
  public var id: String
  public var kind: OfferKind
  /// File name of a single item, else a short title.
  public var name: String
  public var size: Int64
  public var items: [OfferItem]
  public init(id: String, kind: OfferKind, name: String, size: Int64, items: [OfferItem]) {
    self.id = id
    self.kind = kind
    self.name = name
    self.size = size
    self.items = items
  }

  var json: JSON {
    .obj(["id": .string(id), "kind": .string(kind.rawValue), "name": .string(name), "size": .number(Double(size)), "items": .array(items.map(\.json))])
  }
  static func parse(_ v: JSON?) -> Offer? {
    guard let o = v?.asObject, let id = o["id"].token, let kind = o["kind"].oneOf(OfferKind.self), let name = o["name"].str(1024, min: 1),
          let size = o["size"].size, let items = o["items"].list(Limits.maxOfferItems, OfferItem.parse), !items.isEmpty else { return nil }
    return Offer(id: id, kind: kind, name: name, size: size, items: items)
  }
}

/// Whatever else somebody may want to have decoded.
func isJPEG(_ s: String) -> Bool {
  let u = Array(s.utf8)
  guard u.count >= 100, s.hasPrefix("/9j/") else { return false }
  let body = u.last == 61 ? u.dropLast(u[u.count - 2] == 61 ? 2 : 1) : u[...]
  return body.allSatisfy { (48...57).contains($0) || (65...90).contains($0) || (97...122).contains($0) || $0 == 43 || $0 == 47 }
}

public enum ControlFromHost: Equatable, Sendable {
  case welcome(hostName: String, permissions: Permissions, displays: [DisplayInfo], activeDisplayId: String, quality: QualityPreset,
               features: Set<Feature>? = nil)
  /// Everyone who is connected, after each change. `you` is the receiver.
  case people(you: String, [Person])
  /// service: lock screen, sign-in and permission prompts can be seen and used.
  case desk(DeskPlace, service: Bool)
  case privacy(Bool)
  case offer(Offer)
  case offerGone(id: String)
  /// Answer to `clipSet`.
  case clipDone(id: String, ok: Bool)
  case wake(WakeInfo)
  case lan(LanInfo)
  /// Small copy of the desktop background as base64 JPEG; empty when there is none.
  case wallpaper(String)
  case displays([DisplayInfo], activeDisplayId: String)
  case permissions(Permissions)
  case quality(QualityPreset)
  case cursor(x: Double, y: Double, inside: Bool)
  case clipboard(String)
  case chat(text: String, at: Double)
  case token(token: String, expiresAt: Double?, persistent: Bool)
  case pong(id: Double)
  case notice(NoticeCode, detail: String?)
  /// Shows the server that this device may ask whether the computer is online.
  case presence(key: String)
  /// Time left of a free connection, after the login and whenever that changes; nil: no limit.
  case limit(leftMs: Double?)
  case bye(ByeReason)

  public var json: JSON {
    switch self {
    case let .welcome(name, p, d, active, q, features):
      return .obj(["t": .string("welcome"), "hostName": .string(name), "permissions": p.json, "displays": .array(d.map(\.json)),
                   "activeDisplayId": .string(active), "quality": .string(q.rawValue), "features": Feature.json(features)])
    case let .people(you, list): return .obj(["t": .string("people"), "you": .string(you), "people": .array(list.map(\.json))])
    case let .desk(place, service): return .obj(["t": .string("desk"), "where": .string(place.rawValue), "service": .bool(service)])
    case let .privacy(on): return .obj(["t": .string("privacy"), "on": .bool(on)])
    case let .offer(offer): return .obj(["t": .string("offer"), "offer": offer.json])
    case let .offerGone(id): return .obj(["t": .string("offer-gone"), "id": .string(id)])
    case let .clipDone(id, ok): return .obj(["t": .string("clip-done"), "id": .string(id), "ok": .bool(ok)])
    case let .lan(lan): return .obj(["t": .string("lan"), "lan": lan.json])
    case let .wake(wake): return .obj(["t": .string("wake"), "wake": wake.json])
    case let .wallpaper(image): return .obj(["t": .string("wallpaper"), "image": .string(image)])
    case let .displays(d, active):
      return .obj(["t": .string("displays"), "displays": .array(d.map(\.json)), "activeDisplayId": .string(active)])
    case let .permissions(p): return .obj(["t": .string("permissions"), "permissions": p.json])
    case let .quality(q): return .obj(["t": .string("quality"), "quality": .string(q.rawValue)])
    case let .cursor(x, y, inside): return .obj(["t": .string("cursor"), "x": .number(x), "y": .number(y), "inside": .bool(inside)])
    case let .clipboard(s): return .obj(["t": .string("clipboard"), "text": .string(s)])
    case let .chat(s, at): return .obj(["t": .string("chat"), "text": .string(s), "at": .number(at)])
    case let .token(token, expires, persistent):
      return .obj(["t": .string("token"), "token": .string(token), "expiresAt": expires.map(JSON.number) ?? .null, "persistent": .bool(persistent)])
    case let .pong(id): return .obj(["t": .string("pong"), "id": .number(id)])
    case let .notice(code, detail): return .obj(["t": .string("notice"), "code": .string(code.rawValue), "detail": detail.map(JSON.string)])
    case let .presence(key): return .obj(["t": .string("presence"), "key": .string(key)])
    case let .limit(left): return .obj(["t": .string("limit"), "leftMs": left.map(JSON.number) ?? .null])
    case let .bye(reason): return .obj(["t": .string("bye"), "reason": .string(reason.rawValue)])
    }
  }
  public func encode() -> String { json.stringify() }

  public static func parse(_ text: String) -> ControlFromHost? { JSON.message(text).flatMap(parse) }
  public static func parse(_ v: JSON) -> ControlFromHost? {
    guard let o = v.asObject, case .string(let t)? = o["t"] else { return nil }
    switch t {
    case "welcome":
      guard let p = Permissions.parse(o["permissions"]), let d = o["displays"].list(32, DisplayInfo.parse), let name = o["hostName"].str(64),
            let active = o["activeDisplayId"].str(64), let q = o["quality"].oneOf(QualityPreset.self) else { return nil }
      return .welcome(hostName: name, permissions: p, displays: d, activeDisplayId: active, quality: q, features: Feature.parse(o["features"]))
    case "people":
      guard let you = o["you"].str(64, min: 1), let list = o["people"].list(32, Person.parse) else { return nil }
      return .people(you: you, list)
    case "desk":
      guard let place = o["where"].oneOf(DeskPlace.self), let service = o["service"].bool else { return nil }
      return .desk(place, service: service)
    case "privacy": return o["on"].bool.map { .privacy($0) }
    case "offer": return Offer.parse(o["offer"]).map { .offer($0) }
    case "offer-gone": return o["id"].token.map { .offerGone(id: $0) }
    case "clip-done":
      guard let id = o["id"].token, let ok = o["ok"].bool else { return nil }
      return .clipDone(id: id, ok: ok)
    case "lan": return LanInfo.parse(o["lan"]).map { .lan($0) }
    case "wake": return WakeInfo.parse(o["wake"]).map { .wake($0) }
    case "wallpaper":
      guard let s = o["image"].str(Limits.maxWallpaperChars), s.isEmpty || isJPEG(s) else { return nil }
      return .wallpaper(s)
    case "displays":
      guard let d = o["displays"].list(32, DisplayInfo.parse), let active = o["activeDisplayId"].str(64) else { return nil }
      return .displays(d, activeDisplayId: active)
    case "permissions": return Permissions.parse(o["permissions"]).map { .permissions($0) }
    case "quality": return o["quality"].oneOf(QualityPreset.self).map { .quality($0) }
    case "cursor":
      guard let x = o["x"].num(0, 1), let y = o["y"].num(0, 1), let inside = o["inside"].bool else { return nil }
      return .cursor(x: x, y: y, inside: inside)
    case "clipboard": return o["text"].str(Limits.maxClipboardChars).map { .clipboard($0) }
    case "chat":
      guard let s = o["text"].str(Limits.maxChatChars, min: 1), let at = o["at"].num(0, maxSafeInteger) else { return nil }
      return .chat(text: s, at: at)
    case "token":
      guard let token = o["token"].b64(43, 43), let persistent = o["persistent"].bool else { return nil }
      if o["expiresAt"] == .null { return .token(token: token, expiresAt: nil, persistent: persistent) }
      guard let at = o["expiresAt"].num(0, maxSafeInteger) else { return nil }
      return .token(token: token, expiresAt: at, persistent: persistent)
    case "pong": return o["id"].num(0, maxSafeInteger).map { .pong(id: $0) }
    case "notice": return o["code"].oneOf(NoticeCode.self).map { .notice($0, detail: o["detail"].str(256)) }
    case "presence": return o["key"].b64(43, 43).map { .presence(key: $0) }
    case "limit":
      if o["leftMs"] == .null { return .limit(leftMs: nil) }
      return o["leftMs"].int(0, 86_400_000).map { .limit(leftMs: Double($0)) }
    case "bye": return o["reason"].oneOf(ByeReason.self).map { .bye($0) }
    default: return nil
    }
  }
}

public enum ControlFromClient: Equatable, Sendable {
  case setDisplay(id: String)
  case setQuality(QualityPreset)
  /// Feature `auto`. Pictures pile up here: this client decodes only `fps` of them per second. Repeated while that lasts.
  case behind(fps: Double)
  case setAudio(Bool)
  case clipboard(String)
  case chat(text: String, at: Double)
  case system(SystemAction)
  /// Feature `touch`.
  case nav(NavKey)
  case privacy(Bool)
  /// This client started or stopped recording; everyone and the PC itself are told.
  case recording(Bool)
  /// A stroke on the shared screen: x,y pairs 0..1. The same id continues it. `width` is a fraction of the display height.
  case draw(id: UInt32, color: String, width: Double, points: [Double], end: Bool)
  case drawUndo
  case drawClear
  /// Everything uploaded with `clip: id` goes on the clipboard of the PC.
  case clipSet(id: String, kind: OfferKind)
  /// Asks for a persistent token. The host refuses unless the unattended password was used.
  case trust
  case ping(id: Double)
  /// Feature `limit`: shows the plan of this user, signed by the server.
  case badge(String)
  case bye

  public var json: JSON {
    switch self {
    case let .setDisplay(id): return .obj(["t": .string("set-display"), "id": .string(id)])
    case let .setQuality(q): return .obj(["t": .string("set-quality"), "quality": .string(q.rawValue)])
    case let .behind(fps): return .obj(["t": .string("behind"), "fps": .number(fps)])
    case let .setAudio(on): return .obj(["t": .string("set-audio"), "enabled": .bool(on)])
    case let .clipboard(s): return .obj(["t": .string("clipboard"), "text": .string(s)])
    case let .chat(s, at): return .obj(["t": .string("chat"), "text": .string(s), "at": .number(at)])
    case let .nav(k): return .obj(["t": .string("nav"), "key": .string(k.rawValue)])
    case let .system(a): return .obj(["t": .string("system"), "action": .string(a.rawValue)])
    case let .privacy(on): return .obj(["t": .string("privacy"), "on": .bool(on)])
    case let .recording(on): return .obj(["t": .string("recording"), "on": .bool(on)])
    case let .draw(id, color, width, points, end):
      return .obj(["t": .string("draw"), "id": .number(Double(id)), "color": .string(color), "width": .number(width),
                   "points": .array(points.map(JSON.number)), "end": .bool(end)])
    case .drawUndo: return .obj(["t": .string("draw-undo")])
    case .drawClear: return .obj(["t": .string("draw-clear")])
    case let .clipSet(id, kind): return .obj(["t": .string("clip-set"), "id": .string(id), "kind": .string(kind.rawValue)])
    case .trust: return .obj(["t": .string("trust")])
    case let .ping(id): return .obj(["t": .string("ping"), "id": .number(id)])
    case let .badge(badge): return .obj(["t": .string("badge"), "badge": .string(badge)])
    case .bye: return .obj(["t": .string("bye")])
    }
  }
  public func encode() -> String { json.stringify() }

  public static func parse(_ text: String) -> ControlFromClient? { JSON.message(text).flatMap(parse) }
  public static func parse(_ v: JSON) -> ControlFromClient? {
    guard let o = v.asObject, case .string(let t)? = o["t"] else { return nil }
    switch t {
    case "set-display": return o["id"].str(64, min: 1).map { .setDisplay(id: $0) }
    case "set-quality": return o["quality"].oneOf(QualityPreset.self).map { .setQuality($0) }
    case "behind": return o["fps"].num(0, 1000).map { .behind(fps: $0) }
    case "set-audio": return o["enabled"].bool.map { .setAudio($0) }
    case "clipboard": return o["text"].str(Limits.maxClipboardChars).map { .clipboard($0) }
    case "chat":
      guard let s = o["text"].str(Limits.maxChatChars, min: 1), let at = o["at"].num(0, maxSafeInteger) else { return nil }
      return .chat(text: s, at: at)
    case "nav": return o["key"].oneOf(NavKey.self).map { .nav($0) }
    case "system": return o["action"].oneOf(SystemAction.self).map { .system($0) }
    case "privacy": return o["on"].bool.map { .privacy($0) }
    case "recording": return o["on"].bool.map { .recording($0) }
    case "draw":
      guard let id = o["id"].u32, let color = o["color"].color, let width = o["width"].num(0.0005, 0.1), let end = o["end"].bool,
            let points = o["points"].list(Limits.maxDrawNumbers, { Optional($0).num(0, 1) }), points.count % 2 == 0 else { return nil }
      return .draw(id: id, color: color, width: width, points: points, end: end)
    case "draw-undo": return .drawUndo
    case "draw-clear": return .drawClear
    case "clip-set":
      guard let id = o["id"].token, let kind = o["kind"].oneOf(OfferKind.self), kind != .print else { return nil }
      return .clipSet(id: id, kind: kind)
    case "trust": return .trust
    case "ping": return o["id"].num(0, maxSafeInteger).map { .ping(id: $0) }
    case "badge":
      guard case .string(let badge)? = o["badge"], isBadge(badge) else { return nil }
      return .badge(badge)
    case "bye": return .bye
    default: return nil
    }
  }
}
