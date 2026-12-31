import Foundation

public enum BookError: String, CaseIterable, Error, Sendable {
  case offline, notFound, damaged, refused, busy, gone, badKey, noServer
  public var text: String {
    switch self {
    case .offline: return t("連不上伺服器（PD-801）")
    case .notFound: return t("找不到這個同步碼（PD-802）")
    case .damaged: return t("無法解開同步資料（PD-803）")
    case .refused: return t("同步碼無效（PD-804）")
    case .busy: return t("伺服器忙碌中（PD-805）")
    case .gone: return t("同步已停止（PD-807）")
    case .badKey: return t("同步碼不正確（PD-808）")
    case .noServer: return t("尚未連上伺服器（PD-810）")
    }
  }
}

public struct BookState: Equatable, Sendable {
  /// nil: not syncing.
  public var key: String?
  /// For the QR code that adds another device.
  public var link: String?
  public var server: ServerAddress?
  /// It is the book of the account and comes and goes with it.
  public var account = false
  public var busy = false
  /// Epoch ms of the last success.
  public var at = 0.0
  public var error: BookError?
  public init() {}
}

public struct HttpAnswer: Sendable {
  public var status: Int
  public var body: Data
  public var headers: [String: String]
  public init(status: Int, body: Data = Data(), headers: [String: String] = [:]) {
    self.status = status
    self.body = body
    self.headers = headers
  }
  var ok: Bool { (200...299).contains(status) }
  func header(_ name: String) -> String? { headers.first { $0.key.lowercased() == name.lowercased() }?.value }
}

public protocol Http: AnyObject, Sendable {
  /// Throws when there is no answer, or one of more than `maxBytes`. Redirects are answers, too: the request carries a secret.
  func request(_ method: String, _ url: URL, headers: [String: String], body: Data?, maxBytes: Int) async throws -> HttpAnswer
}

/// Keeps the computers of this device equal to those of the user's other devices. The server only sees sealed data.
@MainActor public final class BookSync {
  static let editMs = 2000.0
  static let afterErrorMs = 60_000.0
  static let everyMs = 15 * 60_000.0
  /// While somebody sees the list, a device that has just signed in should appear at once.
  static let lookMs = 10_000.0
  static let tries = 5

  private struct Kept {
    var key: SyncKey
    var server: ServerAddress
    /// Revision seen last; nil before the first contact.
    var rev: String?
    /// The book as it was then, with deletions.
    var items: [BookItem] = []
    var at = 0.0
    var account = false
  }

  public private(set) var state = BookState()
  public var onChange: ((BookState) -> Void)?
  private let store: Store
  private let http: any Http
  /// The server for new books, and of computers that have none of their own.
  private let home: @MainActor () -> ServerAddress?
  private let clock: any CoreScheduler
  private var kept: Kept?
  private var running: Task<Void, Never>?
  private var timer: (any ScheduledJob)?
  private var looks: (any ScheduledJob)?
  /// What the server had last, to notice edits.
  private var synced: [BookItem]?
  /// The book of the account, as long as this device has not been able to take it over.
  private var wanted: Kept?
  /// Another device removed the book of the account: whoever knows the account should ask for the key of the next one.
  public var onAccountBookGone: (() -> Void)?

  public init(store: Store, http: any Http, scheduler: (any CoreScheduler)? = nil, home: @escaping @MainActor () -> ServerAddress?) {
    self.store = store
    self.http = http
    self.home = home
    clock = scheduler ?? SystemScheduler()
    kept = load()
    state = view()
    watch()
  }

  /// Call once, when the app starts.
  public func start() {
    sync()
    _ = clock.after(Self.everyMs) { [weak self] in self?.start() }
  }

  // MARK: - on/off

  /// A new book with the computers of this device.
  public func create() { adopt(.random(), home(), mustExist: false) }

  /// Joins the book of another device: its sync code, or the whole link of its QR code.
  public func join(_ text: String) {
    let link = SyncKey.parseLink(text)
    guard let key = link?.key ?? SyncKey(text) else { return fail(.badKey) }
    adopt(key, link?.server ?? home(), mustExist: true)
  }

  private func adopt(_ key: SyncKey, _ server: ServerAddress?, mustExist: Bool) {
    guard let server else { return fail(.noServer) }
    work { try await self.exchange(Kept(key: key, server: server), mustExist: mustExist) }
  }

  /// Only this device stops; its list of computers stays.
  public func stop() {
    running?.cancel()
    timer?.cancel()
    timer = nil
    wanted = nil
    keep(nil)
    set(view())
  }

  /// Removes the book from the server; the other devices stop when they notice.
  public func erase() {
    guard let k = kept else { return }
    running?.cancel()
    work {
      let r = try await self.request(k, "DELETE")
      if !r.ok, r.status != 404 { throw self.failure(r) }
      self.keep(nil)
    }
  }

  /// The account has a book of its own: it takes the place of one that was joined by hand, with all its computers. nil: signed out.
  public func follow(_ key: String?, server: ServerAddress?) {
    guard let key = key.flatMap({ SyncKey($0) }), let server else {
      if wanted != nil || kept?.account == true { stop() }
      return
    }
    if let k = kept, k.key == key, k.server == server {
      wanted = nil
      if !k.account {
        kept?.account = true
        keep(kept)
        set(view(busy: state.busy))
      }
      return
    }
    if let w = wanted, w.key == key, w.server == server { return }
    wanted = Kept(key: key, server: server, items: kept?.items ?? [], account: true)
    sync()
  }

  // MARK: - sync

  public func sync() {
    guard !state.busy, let k = wanted ?? kept else { return }
    work { try await self.exchange(k, mustExist: false) }
  }

  /// The list is on the screen, or not any more.
  public func watchList(_ on: Bool) {
    looks?.cancel()
    looks = on ? clock.after(Self.lookMs) { [weak self] in self?.look() } : nil
  }

  /// Has another device changed the book? Quiet as long as it has not.
  private func look() {
    watchList(true)
    guard !state.busy, state.error == nil, wanted == nil, timer == nil, let k = kept, let rev = k.rev else { return }
    Task {
      guard let r = try? await request(k, "GET"), r.status != 429, !r.ok || Self.revision(r) != rev,
            !state.busy, kept?.key == k.key, kept?.rev == rev else { return }
      sync()
    }
  }

  private func work(_ job: @escaping @MainActor () async throws -> Void) {
    timer?.cancel()
    timer = nil
    var s = state
    s.busy = true
    s.error = nil
    set(s)
    running = Task {
      var error: BookError?
      do { try await job() } catch let e as BookError { error = e } catch { return }
      if Task.isCancelled { return }
      let lost = error == .gone && kept?.account == true
      if error == .gone { keep(nil) }
      if lost { error = nil }
      var s = view()
      s.error = error
      set(s)
      if lost { onAccountBookGone?() }
      if wanted != nil { return again(error == nil ? 0 : Self.afterErrorMs) }
      // Something may have been edited meanwhile.
      changed()
    }
  }
  private func again(_ ms: Double) {
    timer?.cancel()
    timer = clock.after(ms) { [weak self] in
      self?.timer = nil
      self?.sync()
    }
  }

  /// Read, merge, write; again when another device was faster.
  private func exchange(_ k: Kept, mustExist: Bool) async throws {
    for _ in 0..<Self.tries {
      let got = try await request(k, "GET")
      var remote: [BookItem] = []
      if got.ok {
        guard let items = k.key.open(got.body) else { throw BookError.damaged }
        remote = Book.merge(items, [], now: Int64(clock.now))
      } else if got.status != 404 { throw failure(got) } else if mustExist { throw BookError.notFound }
      // It was there once, so someone deleted it. Writing it again would undo that.
      else if k.rev != nil { throw BookError.gone }
      var rev = got.ok ? Self.revision(got) ?? "0" : "0"
      // Before the first contact, a computer without a mark of the user's says less than what the others know about it.
      let known = k.rev == nil ? Set(remote.filter { !$0.deleted }.map(\.hostId)) : []
      let merged = mine(k.items + remote, known)
      if !got.ok || merged != remote {
        guard let body = k.key.seal(merged) else { throw BookError.damaged }
        let put = try await request(k, "PUT", body, rev)
        if put.status == 412 { continue }
        if !put.ok { throw failure(put) }
        rev = Self.revision(put) ?? rev
      }
      synced = merged
      // Edits made while this was on its way are newer, and go out with the next one.
      let items = mine(merged + (kept?.items ?? []), known)
      store.applyBook(items, home: home(), unnamed: known)
      if wanted?.key == k.key { wanted = nil }
      return keep(Kept(key: k.key, server: k.server, rev: rev, items: items, at: clock.now, account: k.account || kept?.key == k.key && kept?.account == true))
    }
    throw BookError.busy
  }

  /// `items` and what this device has. Computers in `known` only count when they have a name or a star from here.
  private func mine(_ items: [BookItem], _ known: Set<String> = []) -> [BookItem] {
    let home = self.home()
    let own = store.hosts.filter { !Store.isUnnamed($0, known) }.compactMap { h in
      (h.server ?? home).map { server in
        BookItem(hostId: h.id, server: server.origin, name: h.name.prefixUTF16(64), alias: (h.alias ?? "").prefixUTF16(40), favorite: h.favorite,
                 wake: h.wake, presence: h.presence, editedAt: Int64(h.editedAt))
      }
    }
    return Book.merge(items, own, now: Int64(clock.now))
  }

  private func changed() {
    guard let k = kept, !state.busy, timer == nil, mine(k.items) != synced else { return }
    again(state.error == nil ? Self.editMs : Self.afterErrorMs)
  }

  private func removed(_ host: KnownHost) {
    guard var k = kept, let server = host.server ?? home() else { return }
    // Under every address: it must not come back by another one.
    let same = k.items.filter { $0.hostId == host.id && !$0.deleted }
    let at = Int64(store.editedNow(same.reduce(host.editedAt) { max($0, Double($1.editedAt)) }))
    let gone = Set(same.map(\.server) + [server.origin]).map {
      BookItem(hostId: host.id, server: $0, name: "", alias: "", favorite: false, wake: nil, editedAt: at, deleted: true)
    }
    k.items = k.items.filter { i in !gone.contains { $0.key == i.key } } + gone
    keep(k)
    changed()
  }

  // MARK: - server

  private func request(_ k: Kept, _ method: String, _ body: Data? = nil, _ rev: String = "") async throws -> HttpAnswer {
    guard let url = k.server.url(Book.path + k.key.bookId) else { throw BookError.offline }
    var headers = ["Authorization": "Bearer \(k.key.bookAuth)"]
    if body != nil {
      headers["Content-Type"] = "application/octet-stream"
      headers["If-Match"] = "\"\(rev)\""
    }
    do {
      let answer = try await http.request(method, url, headers: headers, body: body, maxBytes: Book.maxBytes)
      try Task.checkCancellation()
      return answer
    } catch {
      try Task.checkCancellation()
      throw BookError.offline
    }
  }

  private func failure(_ r: HttpAnswer) -> BookError { r.status == 401 || r.status == 403 ? .refused : .busy }

  /// Proxies that compress mark the tag as weak.
  private static func revision(_ r: HttpAnswer) -> String? {
    guard var tag = r.header("ETag") else { return nil }
    if tag.hasPrefix("W/") { tag.removeFirst(2) }
    guard tag.count > 2, tag.hasPrefix("\""), tag.hasSuffix("\"") else { return nil }
    tag = String(tag.dropFirst().dropLast())
    return tag.contains("\"") ? nil : tag
  }

  // MARK: - state

  private func load() -> Kept? {
    guard case .object(let o)? = store.book, let key = o["key"].str(64).flatMap({ SyncKey($0) }),
          let server = o["server"].str(4096).flatMap({ try? ServerAddress($0) }) else { return nil }
    var items: [BookItem] = []
    if case .array(let list)? = o["items"] { items = list.compactMap(BookItem.parse) }
    return Kept(key: key, server: server, rev: o["rev"].str(64, min: 1), items: items, at: o["at"].num(0, maxSafeInteger) ?? 0,
                account: o["account"].bool ?? false)
  }

  private func keep(_ k: Kept?) {
    kept = k
    store.book = k.map { k in
      .obj(["key": .string(k.key.text), "server": .string(k.server.origin), "rev": k.rev.map(JSON.string), "items": .array(k.items.map(\.json)),
            "at": .number(k.at), "account": k.account ? .bool(true) : nil])
    }
    watch()
  }

  private func watch() {
    let on = kept != nil
    store.onRemoved = on ? { [weak self] in self?.removed($0) } : nil
    store.onEdited = on ? { [weak self] in self?.changed() } : nil
  }

  private func view(busy: Bool = false) -> BookState {
    var s = BookState()
    s.busy = busy
    s.account = kept?.account ?? false
    s.key = kept?.key.text
    s.link = kept.map { $0.key.link($0.server) }
    s.server = kept?.server
    s.at = kept?.at ?? 0
    return s
  }
  private func fail(_ error: BookError) {
    var s = state
    s.error = error
    set(s)
  }
  private func set(_ s: BookState) {
    if s == state { return }
    state = s
    onChange?(s)
  }
}
