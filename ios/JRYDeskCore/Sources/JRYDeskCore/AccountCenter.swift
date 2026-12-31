import Foundation

public struct AccountState: Equatable, Sendable {
  /// What the server offers. nil: not known yet, or it is too old to have accounts, and then nothing about them is shown.
  public var info: AccountInfo?
  /// nil: neither signed in nor with a licence.
  public var me: Me?
  /// nil: not asked yet.
  public var devices: [AccountDevice]?
  public var busy = false
  public var error: AccountProblem?
  /// The person has just proven once more whose account it is, and may delete it.
  public var sure = false
  public init() {}
  public var signedIn: Bool { me?.account != nil }
  public var plan: Plan { me?.plan ?? .free }
  /// Nobody is signed in here, and the server lets no such devices in.
  public var isOut: Bool { info?.signIn == true && info?.guests == false && me == nil }
  /// Everything is open: a paid plan, or a server without plans.
  public var member: Bool { info?.limits != true || plan != .free }
}

/// The account of this device: signing in, the licence, the badge for computers. One secret, the pass, stands for all of it.
@MainActor public final class AccountCenter {
  nonisolated static let path = "/api/account"
  static let everyMs = 6 * 3_600_000.0
  static let afterErrorMs = 5 * 60_000.0
  /// Coming back to the app is a reason to look again, but not every time.
  static let restMs = 60_000.0
  static let maxBytes = 256 * 1024

  private struct Kept {
    /// Only this server knows the pass, and only its computers can check the badge.
    var server: String
    var pass: String
    var me: Me?
  }

  public private(set) var state = AccountState()
  public var onChange: ((AccountState) -> Void)?
  private let store: Store
  private let http: any Http
  private let clock: any CoreScheduler
  private let deviceName: String
  private let home: @MainActor () -> ServerAddress?
  private var kept: Kept?
  private var signIn: (attempt: SignIn, server: ServerAddress)?
  private var again = false
  private var ticket = ""
  private var timer: (any ScheduledJob)?
  private var refreshing: Task<Void, Never>?
  private var askedAt = -Double.infinity
  /// Goes up with everything that makes an answer on its way outdated.
  private var turn = 0

  public init(store: Store, http: any Http, deviceName: String, scheduler: (any CoreScheduler)? = nil, home: @escaping @MainActor () -> ServerAddress?) {
    self.store = store
    self.http = http
    self.deviceName = deviceName.prefixUTF16(64)
    self.home = home
    clock = scheduler ?? SystemScheduler()
    if case .object(let o)? = store.account, let server = o["server"].str(4096, min: 1), let pass = o["pass"].b64(43, 43) {
      kept = Kept(server: ServerAddress.move?.origin(server) ?? server, pass: pass, me: Me.parse(o["me"]))
      // Shown at once, also without a connection.
      if let info = AccountInfo.parse(o["info"]), current != nil { state.info = info }
    }
    state.me = current?.me
  }

  /// What is stored for the server in use.
  private var current: Kept? { kept.flatMap { $0.server == home()?.origin ? $0 : nil } }

  /// For computers of `server`, which check it with the key of that server.
  public func badge(for server: ServerAddress) -> String? { kept.flatMap { $0.server == server.origin ? $0.me?.badge : nil } }

  /// Only for that server itself, never for one of its computers.
  public func pass(for server: ServerAddress) -> String? { kept.flatMap { $0.server == server.origin ? $0.pass : nil } }

  // MARK: - looking

  /// At the start and every time the app comes back.
  public func start() {
    if clock.now - askedAt >= Self.restMs { refresh() }
  }

  /// Also after another server was chosen.
  public func refresh() {
    guard let server = home() else { return }
    if state.me != current?.me {
      set { s in
        s.me = current?.me
        s.devices = nil
      }
    }
    // What is being done brings the news itself.
    if state.busy { return }
    askedAt = clock.now
    turn += 1
    let mine = turn, pass = current?.pass
    refreshing?.cancel()
    refreshing = Task {
      var wait = Self.everyMs
      do {
        let r = try await self.ask("GET", "/info", server: server, pass: nil)
        if mine != self.turn { return }
        // A server of version 3 has no such page.
        let info = r.ok ? AccountInfo.parse(Self.json(r)) : nil
        self.set { $0.info = info }
        if info != nil, let pass {
          let me = try Self.me(try await self.ask("GET", "/me", server: server, pass: pass))
          if mine != self.turn { return }
          self.keep(server, pass, me)
        }
      } catch {
        if mine != self.turn { return }
        if (error as? AccountProblem)?.gone == true { self.forget() } else { wait = Self.afterErrorMs }
      }
      self.timer?.cancel()
      self.timer = self.clock.after(wait) { [weak self] in self?.refresh() }
    }
  }

  // MARK: - signing in

  /// For the browser of the system; its answer goes to finishSignIn().
  /// `again`: the way to deleteAccount(), for which the person has to prove once more who they are.
  public func beginSignIn(again: Bool = false) -> URL? {
    guard let server = home() else { return nil }
    let attempt = SignIn()
    signIn = (attempt, server)
    self.again = again
    set { $0.error = nil }
    return URL(string: attempt.url(server.origin))
  }

  /// `answer`: the address under jrydesk://, or nil when the browser was closed or did not open (`failed`).
  public func finishSignIn(_ answer: URL?, failed: Bool = false) {
    guard let (attempt, server) = signIn else { return }
    signIn = nil
    guard let answer else { return set { $0.error = failed ? .unreachable : nil } }
    let code: String
    do { code = try attempt.code(answer.absoluteString) } catch {
      let problem = error as? AccountProblem ?? .badRequest
      // Somebody who changed their mind knows.
      return set { $0.error = problem == .cancelled ? nil : problem }
    }
    if again { return confirm(code, attempt.verifier, server) }
    // Whoever signs in hears again what their plan brings.
    store.setPrefs { $0.welcomed = false }
    join("/token", ["code": .string(code), "verifier": .string(attempt.verifier), "device": device], server)
  }

  private func confirm(_ code: String, _ verifier: String, _ server: ServerAddress) {
    guard let k = current else { return }
    work {
      let r = try await self.ask("POST", "/confirm", server: server, pass: k.pass, body: .obj(["code": .string(code), "verifier": .string(verifier)]))
      guard let ticket = Self.json(r)?.asObject?["ticket"].str(200, min: 1) else { throw AccountProblem.unreachable }
      return {
        self.ticket = ticket
        self.set { $0.sure = true }
      }
    }
  }

  /// Takes back what confirm() found out.
  public func keepAccount() {
    ticket = ""
    set { s in
      s.sure = false
      s.error = nil
    }
  }

  /// A licence code, however it was typed.
  public func redeem(_ licence: String) {
    guard let code = Licence.normalize(licence) else { return set { $0.error = .licenceUnknown } }
    guard let server = home() else { return set { $0.error = .unreachable } }
    join("/licence", ["code": .string(code), "device": device], server)
  }

  /// Both answer with the pass, which stays the same when there was one.
  private func join(_ path: String, _ body: KeyValuePairs<String, JSON?>, _ server: ServerAddress) {
    let pass = current?.pass
    work {
      let r = try await self.ask("POST", path, server: server, pass: pass, body: .obj(body))
      guard let o = Self.json(r)?.asObject, let pass = o["pass"].b64(43, 43), let me = Me.parse(o["me"]) else { throw AccountProblem.unreachable }
      return { self.keep(server, pass, me) }
    }
  }

  private var device: JSON { .obj(["id": .string(store.deviceId), "name": .string(deviceName), "kind": .string("ios")]) }

  // MARK: - leaving

  public func signOut() { leave("POST", "/signout") }
  public func removeLicence() { leave("DELETE", "/licence") }
  /// Everything that the server knows about the account goes. `email`: typed by the person.
  public func deleteAccount(_ email: String) { leave("DELETE", "", .obj(["ticket": .string(ticket), "email": .string(email)])) }

  private func leave(_ method: String, _ path: String, _ body: JSON? = nil) {
    guard let k = current, let server = home() else { return }
    work {
      var rest: Me?
      do {
        let r = try await self.ask(method, path, server: server, pass: k.pass, body: body)
        // A licence of the device may outlive the account.
        rest = path.isEmpty ? try Self.me(try await self.ask("GET", "/me", server: server, pass: k.pass)) : r.status == 204 ? nil : try Self.me(r)
      } catch let e as AccountProblem where e.gone { rest = nil } catch AccountProblem.expired {
        self.keepAccount()
        throw AccountProblem.expired
      }
      if body != nil { self.keepAccount() }
      return { rest.map { self.keep(server, k.pass, $0) } ?? self.forget() }
    }
  }

  // MARK: - devices

  public func loadDevices() {
    guard let k = current, state.signedIn, let server = home() else { return }
    work {
      let list = try await self.devices(k, server)
      return { self.set { $0.devices = list } }
    }
  }
  /// Signs the other device out.
  public func removeDevice(_ id: String) {
    guard let k = current, let server = home(), !id.isEmpty, id.utf8.allSatisfy(isBase64Url) else { return }
    work {
      do { _ = try await self.ask("DELETE", "/devices/\(id)", server: server, pass: k.pass) } catch AccountProblem.notFound {}
      let list = try await self.devices(k, server)
      return { self.set { $0.devices = list } }
    }
  }
  private func devices(_ k: Kept, _ server: ServerAddress) async throws -> [AccountDevice] {
    guard case .array(let list)? = Self.json(try await ask("GET", "/devices", server: server, pass: k.pass))?.asObject?["devices"] else { throw AccountProblem.unreachable }
    return list.compactMap(AccountDevice.parse)
  }

  public func clearError() { set { $0.error = nil } }

  // MARK: - requests

  /// One after the other, as the person asked for them. `job` returns what to do with its answer.
  private func work(_ job: @escaping @MainActor () async throws -> @MainActor () -> Void) {
    if state.busy { return }
    set { s in
      s.busy = true
      s.error = nil
    }
    // A look that began before would bring back what this changes.
    turn += 1
    refreshing?.cancel()
    Task {
      var problem: AccountProblem?
      do { try await job()() } catch { problem = error as? AccountProblem ?? .unreachable }
      if problem?.gone == true { forget() }
      set { s in
        s.busy = false
        s.error = problem
      }
      timer?.cancel()
      timer = clock.after(Self.everyMs) { [weak self] in self?.refresh() }
    }
  }

  private func ask(_ method: String, _ path: String, server: ServerAddress, pass: String?, body: JSON? = nil) async throws -> HttpAnswer {
    guard let url = server.url(Self.path + path) else { throw AccountProblem.unreachable }
    var headers = ["Accept": "application/json"]
    if let pass { headers["Authorization"] = "Bearer \(pass)" }
    if body != nil { headers["Content-Type"] = "application/json" }
    guard let r = try? await http.request(method, url, headers: headers, body: body.map { Data($0.stringify().utf8) }, maxBytes: Self.maxBytes) else {
      throw AccountProblem.unreachable
    }
    // An unknown page is an answer, too: the one of an old server.
    if r.ok || path == "/info" && r.status == 404 { return r }
    throw Self.json(r)?.asObject.flatMap { $0["error"].oneOf(AccountProblem.self) } ?? (r.status == 401 ? .signedOut : r.status == 429 ? .rateLimited : .unreachable)
  }
  private static func json(_ r: HttpAnswer) -> JSON? { JSON.message(String(decoding: r.body, as: UTF8.self)) }
  private static func me(_ r: HttpAnswer) throws -> Me {
    guard let me = Me.parse(json(r)) else { throw AccountProblem.unreachable }
    return me
  }

  // MARK: - state

  private func keep(_ server: ServerAddress, _ pass: String, _ me: Me) {
    let k = Kept(server: server.origin, pass: pass, me: me)
    kept = k
    store.account = .obj(["server": .string(k.server), "pass": .string(pass), "me": me.source,
                          "info": state.info.map { .obj(["signIn": .bool($0.signIn), "limits": .bool($0.limits), "forced": .array($0.forced ? [.string("ios")] : [])]) }])
    set { s in
      if s.me?.account?.id != me.account?.id { s.devices = nil }
      s.me = current?.me
    }
  }
  private func forget() {
    kept = nil
    store.account = nil
    set { s in
      s.me = nil
      s.devices = nil
    }
  }
  private func set(_ change: (inout AccountState) -> Void) {
    var s = state
    change(&s)
    if s == state { return }
    state = s
    onChange?(s)
  }
}
