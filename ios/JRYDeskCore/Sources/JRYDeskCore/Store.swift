import Foundation

public enum PointerMode: String, CaseIterable, Sendable { case touch, trackpad }

public struct Prefs: Equatable, Sendable {
  public var mode: PointerMode
  public var speed: Double
  /// The gesture tutorial has been shown.
  public var helpSeen: Bool
  /// For ids without an address; nil means the one the app was built with.
  public var server: ServerAddress?
  /// Epoch ms of the last look for a new version.
  public var updateCheckedAt: Double
  /// The clipboards of the phone and the PC are kept equal.
  public var autoPictures: Bool
  public var look = Look()
  /// 硬體加速: the chip of the phone decodes the picture.
  public var hardware = true
  /// The floating button during a connection; the fan also opens from the edges of the screen.
  public var ball = true
  /// A small ring shows where the finger has moved the pointer, ahead of the picture.
  public var aim = true
  /// Delay, pictures per second and route stay on the screen during a connection.
  public var showStatus = false
  /// This new version has been offered on the home screen; after that only the settings speak of it.
  public var offeredUpdate = ""
  /// Keys on the screen.
  public var pads = PadBook()
  /// What a membership brings has been shown.
  public var welcomed = false
  public init(mode: PointerMode = .trackpad, speed: Double = 1, helpSeen: Bool = false, server: ServerAddress? = nil, updateCheckedAt: Double = 0,
              autoPictures: Bool = true) {
    self.mode = mode
    self.speed = speed
    self.helpSeen = helpSeen
    self.server = server
    self.updateCheckedAt = updateCheckedAt
    self.autoPictures = autoPictures
  }
}

public struct KnownHost: Equatable, Identifiable, Sendable {
  public var id: String
  /// Name reported by the PC.
  public var name: String
  public var alias: String?
  public var favorite: Bool
  /// Epoch ms; 0: known from another device, never connected to from here.
  public var lastAt: Double
  /// Last change that other devices should hear about.
  public var editedAt: Double
  /// nil: the one from the preferences.
  public var server: ServerAddress?
  public var wake: WakeInfo?
  /// With this key one may ask the server whether the computer is online.
  public var presence: String?
  public var displayName: String { alias ?? name }
  public init(id: String, name: String, alias: String? = nil, favorite: Bool = false, lastAt: Double, editedAt: Double? = nil,
              server: ServerAddress? = nil, wake: WakeInfo? = nil, presence: String? = nil) {
    self.id = id
    self.name = name
    self.alias = alias
    self.favorite = favorite
    self.lastAt = lastAt
    self.editedAt = editedAt ?? lastAt
    self.server = server
    self.wake = wake
    self.presence = presence
  }
}

struct StoredToken: Equatable {
  var token: String
  var expiresAt: Double?
  /// Whether the chain of logins behind this token started with a password.
  var verified: Bool
}

enum TokenKind { case resume, trusted }

/// Known computers, preferences and login tokens. Passwords are never stored.
@MainActor public final class Store {
  static let maxRecent = 20
  enum Key {
    static let device = "pd.device", hosts = "pd.hosts", trusted = "pd.trusted", prefs = "pd.prefs"
    /// Followed by the id of the computer.
    static let lan = "pd.lan."
    static let cover = "pd.cover."
    static let tunnels = "pd.tunnels", book = "pd.book", account = "pd.account"
  }

  private let clock: any CoreScheduler
  private let defaults: Backed
  private let secure: Backed
  private var resume: [String: StoredToken] = [:]
  public var onChange: (() -> Void)?
  /// Address book sync: hears of every change by the user, and wants all computers kept.
  var onEdited: (() -> Void)?
  var onRemoved: ((KnownHost) -> Void)?
  /// The clock of another device may be ahead, and the newest edit wins.
  func editedNow(_ last: Double = 0) -> Double { max(clock.now, last + 1) }
  public let deviceId: String
  public private(set) var hosts: [KnownHost]
  public private(set) var prefs: Prefs

  public init(defaults: any KeyValueStore, secure: any KeyValueStore, scheduler: (any CoreScheduler)? = nil) {
    clock = scheduler ?? SystemScheduler()
    self.defaults = Backed(defaults)
    self.secure = Backed(secure)
    let saved = self.secure[Key.device]
    if let saved, (16...64).contains(saved.utf8.count), saved.utf8.allSatisfy(isBase64Url) { deviceId = saved }
    else {
      deviceId = DeskCrypto.randomToken(24)
      self.secure[Key.device] = deviceId
    }
    hosts = Self.loadHosts(self.defaults.json(Key.hosts))
    prefs = Prefs()
    if case .object(let o)? = self.defaults.json(Key.prefs) {
      prefs.speed = o["speed"].num(0.1, 10) ?? prefs.speed
      // Version 1 had other gestures and another default, which it saved along with everything else.
      if o["v"].int(2, 1e6) != nil {
        prefs.mode = o["mode"].oneOf(PointerMode.self) ?? prefs.mode
        prefs.helpSeen = o["helpSeen"].bool ?? prefs.helpSeen
      }
      prefs.server = o["server"].str(4096).flatMap { try? ServerAddress($0) }
      prefs.updateCheckedAt = o["updateCheckedAt"].num(0, maxSafeInteger) ?? 0
      prefs.autoPictures = o["autoPictures"].bool ?? prefs.autoPictures
      prefs.look = Look.parse(o["look"])
      prefs.hardware = o["hardware"].bool ?? prefs.hardware
      prefs.ball = o["ball"].bool ?? prefs.ball
      prefs.aim = o["aim"].bool ?? prefs.aim
      prefs.showStatus = o["showStatus"].bool ?? prefs.showStatus
      prefs.offeredUpdate = o["offeredUpdate"].str(20) ?? ""
      prefs.pads = PadBook(o["pads"])
      prefs.welcomed = o["welcomed"].bool ?? false
    }
  }

  public func setPrefs(_ change: (inout Prefs) -> Void) {
    change(&prefs)
    defaults[Key.prefs] = JSON.obj([
      "v": .number(2), "mode": .string(prefs.mode.rawValue), "speed": .number(prefs.speed), "helpSeen": .bool(prefs.helpSeen),
      "server": prefs.server.map { .string($0.text) }, "updateCheckedAt": .number(prefs.updateCheckedAt),
      "autoPictures": .bool(prefs.autoPictures), "look": prefs.look.json, "hardware": .bool(prefs.hardware), "ball": .bool(prefs.ball), "aim": .bool(prefs.aim), "showStatus": .bool(prefs.showStatus),
      "offeredUpdate": prefs.offeredUpdate.isEmpty ? nil : .string(prefs.offeredUpdate), "pads": prefs.pads.json, "welcomed": .bool(prefs.welcomed),
    ]).stringify()
    onChange?()
  }

  // MARK: known computers

  public func host(_ id: String) -> KnownHost? { hosts.first { $0.id == id } }

  func touchHost(_ id: String, name: String, server: ServerAddress?) {
    let now = clock.now, old = host(id)
    let label = name.isEmpty ? old?.name ?? t("Windows 電腦") : name
    var h = old ?? KnownHost(id: id, name: label, lastAt: now)
    h.name = label
    h.lastAt = now
    h.server = server ?? h.server
    if let old, label != old.name { h.editedAt = editedNow(old.editedAt) }
    save([h] + hosts.filter { $0.id != id })
    if label != old?.name { onEdited?() }
  }
  public func setAlias(_ id: String, _ alias: String?) {
    let alias = alias?.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
    edit(id) { $0.alias = alias.isEmpty ? nil : alias }
  }
  public func setFavorite(_ id: String, _ favorite: Bool) { edit(id) { $0.favorite = favorite } }
  public func setServer(_ id: String, _ server: ServerAddress) { edit(id) { $0.server = server } }
  func setWake(_ id: String, _ wake: WakeInfo) { edit(id) { $0.wake = wake } }
  func setPresence(_ id: String, _ key: String) { edit(id) { $0.presence = key } }
  /// Where it is on its own network. Other devices learn that by themselves.
  func lan(_ id: String) -> LanInfo? { defaults[Key.lan + id].flatMap(JSON.message).flatMap { LanInfo.parse($0) } }
  func setLan(_ id: String, _ info: LanInfo) {
    if host(id) != nil, lan(id) != info { defaults[Key.lan + id] = info.json.stringify() }
  }
  /// Its desktop background, a JPEG.
  public func cover(_ id: String) -> Data? { defaults[Key.cover + id].flatMap { Data(base64Encoded: $0) } }
  func setCover(_ id: String, _ image: String) {
    if (defaults[Key.cover + id] ?? "") == image { return }
    defaults[Key.cover + id] = image.isEmpty ? nil : image
    onChange?()
  }
  /// The computer stays in the list, but connecting needs the password again.
  public func forgetLogin(_ hostId: String) {
    setToken(.trusted, hostId, nil)
    setToken(.resume, hostId, nil)
  }
  public func removeHost(_ id: String) {
    forgetLogin(id)
    guard let old = host(id) else { return }
    save(hosts.filter { $0.id != id })
    onRemoved?(old)
  }
  private func edit(_ id: String, _ change: (inout KnownHost) -> Void) {
    guard let i = hosts.firstIndex(where: { $0.id == id }) else { return }
    var h = hosts[i]
    change(&h)
    if h == hosts[i] { return }
    h.editedAt = editedNow(h.editedAt)
    var list = hosts
    list[i] = h
    save(list)
    onEdited?()
  }

  /// What the other devices know. `home` is the server of computers that have none of their own. A computer keeps the
  /// address that this device uses, and takes the newest name from any; those in `unnamed` take every name.
  func applyBook(_ items: [BookItem], home: ServerAddress?, unnamed: Set<String> = []) {
    var list = hosts
    let before = Set(list.map(\.id))
    for item in items {
      guard let server = try? ServerAddress(item.server) else { continue }
      let i = list.firstIndex { $0.id == item.hostId }
      let old = i.map { list[$0] }
      if item.deleted {
        guard let i, let old, (old.server ?? home) == server else { continue }
        list.remove(at: i)
        forgetLogin(item.hostId)
      } else {
        let same = old.map { ($0.server ?? home) == server } ?? false
        let place = same || old != nil && before.contains(item.hostId) ? old?.server : server == home ? nil : server
        var h = KnownHost(id: item.hostId, name: item.name, alias: item.alias.isEmpty ? nil : item.alias, favorite: item.favorite,
                          lastAt: old?.lastAt ?? 0, editedAt: Double(item.editedAt), server: place, wake: item.wake ?? old?.wake,
                          presence: item.presence ?? old?.presence)
        if let old, !Self.isUnnamed(old, unnamed), old.editedAt > h.editedAt || !same && old.editedAt == h.editedAt {
          h = old
          h.server = place
        }
        if let i { list[i] = h } else { list.append(h) }
      }
    }
    if list != hosts { save(list) }
  }

  /// Nothing about it comes from the user of this device.
  static func isUnnamed(_ h: KnownHost, _ ids: Set<String>) -> Bool { h.alias == nil && !h.favorite && ids.contains(h.id) }

  private func save(_ list: [KnownHost]) {
    // Whoever stops syncing keeps the whole list.
    let most = onRemoved == nil ? max(Self.maxRecent, hosts.filter { !$0.favorite }.count) : Book.maxItems
    var recent = 0
    let before = hosts
    hosts = list.enumerated().sorted { ($1.element.lastAt, $0.offset) < ($0.element.lastAt, $1.offset) }.map(\.element).filter { h in
      if h.favorite { return true }
      recent += 1
      return recent <= most
    }
    for h in before where host(h.id) == nil {
      for key in [Key.cover + h.id, Key.lan + h.id] where defaults[key] != nil { defaults[key] = nil }
    }
    defaults[Key.hosts] = JSON.array(hosts.map { h in
      .obj(["id": .string(h.id), "name": .string(h.name), "alias": h.alias.map(JSON.string), "favorite": .bool(h.favorite),
            "lastAt": .number(h.lastAt), "editedAt": .number(h.editedAt), "server": h.server.map { .string($0.text) }, "wake": h.wake?.json,
            "presence": h.presence.map(JSON.string)])
    }).stringify()
    onChange?()
  }

  private static func loadHosts(_ raw: JSON?) -> [KnownHost] {
    guard case .array(let list)? = raw else { return [] }
    return list.compactMap { v in
      guard case .object(let o) = v, let id = o["id"].hostId, let name = o["name"].str(1024), let at = o["lastAt"].num(0, maxSafeInteger) else { return nil }
      return KnownHost(id: id, name: name, alias: o["alias"].str(1024, min: 1), favorite: o["favorite"].bool ?? false, lastAt: at,
                       editedAt: o["editedAt"].num(0, maxSafeInteger), server: o["server"].str(4096).flatMap { try? ServerAddress($0) },
                       wake: WakeInfo.parse(o["wake"]), presence: o["presence"].b64(43, 43))
    }
  }

  // MARK: tokens

  public func remembers(_ hostId: String) -> Bool { token(.resume, hostId) != nil || token(.trusted, hostId) != nil }

  /// `resume` lives as long as the app, `trusted` until it is revoked.
  func token(_ kind: TokenKind, _ hostId: String) -> StoredToken? {
    if kind == .resume { return resume[hostId] }
    guard case .object(let all)? = secure.json(Key.trusted), case .object(let o)? = all[hostId], let token = o["token"].b64(43, 43),
          DeskCrypto.fromBase64Url(token)?.count == 32 else { return nil }
    return StoredToken(token: token, expiresAt: o["expiresAt"].num(0, maxSafeInteger), verified: o["verified"].bool ?? false)
  }

  func setToken(_ kind: TokenKind, _ hostId: String, _ token: StoredToken?) {
    if kind == .resume { resume[hostId] = token }
    else {
      var all = JSONObject()
      if case .object(let o)? = secure.json(Key.trusted) { all = o }
      all.pairs.removeAll { $0.key == hostId }
      if let token {
        all.pairs.append(.init(key: hostId, value: .obj([
          "token": .string(token.token), "expiresAt": token.expiresAt.map(JSON.number) ?? .null, "verified": .bool(token.verified),
        ])))
      }
      secure[Key.trusted] = all.pairs.isEmpty ? nil : JSON.object(all).stringify()
    }
    onChange?()
  }

  // MARK: rules and address book

  var tunnelRules: [TunnelRule] {
    get {
      guard case .array(let list)? = defaults.json(Key.tunnels) else { return [] }
      return list.compactMap(TunnelRule.parse)
    }
    set { defaults[Key.tunnels] = JSON.array(newValue.map(\.json)).stringify() }
  }
  /// Its key opens the book on the server, so it is kept where the tokens are.
  var book: JSON? {
    get { secure.json(Key.book) }
    set { secure[Key.book] = newValue?.stringify() }
  }
  /// The pass of this device with the server, and what was last known about the account.
  var account: JSON? {
    get { secure.json(Key.account) }
    set { secure[Key.account] = newValue?.stringify() }
  }
}

/// Remembers what was written, so that a Keychain that refuses to work only costs persistence.
private final class Backed {
  private let store: any KeyValueStore
  private var written: [String: String?] = [:]
  init(_ store: any KeyValueStore) { self.store = store }

  subscript(key: String) -> String? {
    get { written[key] ?? store.data(forKey: key).flatMap { String(data: $0, encoding: .utf8) } }
    set {
      written[key] = .some(newValue)
      store.set(newValue.map { Data($0.utf8) }, forKey: key)
    }
  }
  func json(_ key: String) -> JSON? { self[key].flatMap { JSON.parse($0) } }
}
