import Foundation

/// Asks the servers which of the known computers are online, for as long as somebody looks at the list.
@MainActor public final class PresenceCenter {
  static let path = "/api/status"
  static let everyMs = 30_000.0
  static let longestMs = 10 * 60_000.0
  /// Going back and forth between screens is no reason to ask again.
  static let restMs = 3000.0
  /// Older answers say nothing any more.
  static let validMs = 100_000.0
  static let maxHosts = 200

  /// By id of the computer; without an entry nobody knows.
  public private(set) var online: [String: Bool] = [:]
  public var onChange: (([String: Bool]) -> Void)?
  private struct Server {
    var answeredAt = -Double.infinity
    var askedAt = -Double.infinity
    var failures = 0
    var hosts: [String: Bool] = [:]
  }
  private let store: Store
  private let http: any Http
  private let clock: any CoreScheduler
  private let home: @MainActor () -> ServerAddress?
  private var servers: [ServerAddress: Server] = [:]
  private var asking: Set<ServerAddress> = []
  private var shown = false
  private var timer: (any ScheduledJob)?

  public init(store: Store, http: any Http, scheduler: (any CoreScheduler)? = nil, home: @escaping @MainActor () -> ServerAddress?) {
    self.store = store
    self.http = http
    self.home = home
    clock = scheduler ?? SystemScheduler()
  }

  /// The list is on the screen: asks at once, and then again and again.
  public func show() {
    if shown { return }
    shown = true
    for s in servers.keys { servers[s]?.failures = 0 }
    look()
  }
  public func hide() {
    shown = false
    timer?.cancel()
    timer = nil
  }

  /// The list changed: a computer that is new in it cannot wait.
  public func hostsChanged() {
    let unknown = questions().contains { server, hosts in hosts.contains { servers[server]?.hosts[$0.id] == nil } }
    if shown, unknown { look(now: true) }
  }

  private func look(now atOnce: Bool = false) {
    guard shown else { return }
    timer?.cancel()
    timer = clock.after(Self.everyMs) { [weak self] in self?.look() }
    let now = clock.now, all = questions()
    for server in servers.keys where all[server] == nil { servers[server] = nil }
    for (server, hosts) in all {
      let s = servers[server] ?? Server()
      let wait = s.failures == 0 ? (atOnce ? 0 : Self.restMs) : min(Self.longestMs, Self.everyMs * pow(2, Double(s.failures - 1)))
      if asking.contains(server) || now - s.askedAt < wait { continue }
      servers[server, default: Server()].askedAt = now
      asking.insert(server)
      Task {
        let found = await ask(server, hosts)
        asking.remove(server)
        var s = servers[server] ?? Server()
        if let found {
          s.hosts = found
          s.answeredAt = clock.now
          s.failures = 0
        } else { s.failures += 1 }
        servers[server] = s
        tell()
        // The list may have grown meanwhile.
        hostsChanged()
      }
    }
    tell()
  }

  /// Computers by server, with the proof that this device has been connected to them.
  private func questions() -> [ServerAddress: [(id: String, proof: String)]] {
    var out: [ServerAddress: [(id: String, proof: String)]] = [:]
    for h in store.hosts {
      guard let server = h.server ?? home(), let key = h.presence ?? h.wake?.key else { continue }
      out[server, default: []].append((h.id, DeskCrypto.presenceProof(key)))
    }
    return out
  }

  private func ask(_ server: ServerAddress, _ hosts: [(id: String, proof: String)]) async -> [String: Bool]? {
    guard let url = server.url(Self.path) else { return nil }
    var out: [String: Bool] = [:]
    for from in stride(from: 0, to: hosts.count, by: Self.maxHosts) {
      let part = hosts[from..<min(from + Self.maxHosts, hosts.count)]
      let body = JSON.obj(["hosts": .array(part.map { .obj(["id": .string($0.id), "proof": .string($0.proof)]) })])
      guard let r = try? await http.request("POST", url, headers: ["Content-Type": "application/json"], body: Data(body.stringify().utf8), maxBytes: 16 * 1024),
            r.ok, case .array(let list)? = JSON.message(String(decoding: r.body, as: UTF8.self))?.asObject?["online"] else { return nil }
      let ids = Set(list.compactMap { Optional($0).hostId })
      for h in part { out[h.id] = ids.contains(h.id) }
    }
    return out
  }

  private func tell() {
    var all: [String: Bool] = [:]
    for s in servers.values where clock.now - s.answeredAt < Self.validMs { all.merge(s.hosts) { a, _ in a } }
    if all == online { return }
    online = all
    onChange?(all)
  }
}
