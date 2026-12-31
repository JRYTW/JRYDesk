import Foundation
import Testing
@testable import JRYDeskCore

private let home = try! ServerAddress("https://desk.example.com")
private let badge = String(repeating: "b", count: 40) + "." + String(repeating: "s", count: 86)

/// What the server of JRYDesk does with accounts and with questions about who is online.
private final class AccountServer: Http, @unchecked Sendable {
  struct Offline: Error {}
  @MainActor var offline = false
  /// Version 3 knows nothing of all this.
  @MainActor var old = false
  @MainActor var signIn = true
  @MainActor var pass: String?
  @MainActor var account = false
  @MainActor var licence = false
  @MainActor var problem: AccountProblem?
  @MainActor var badge = JRYDeskCoreTests.badge
  @MainActor var devices = ["mine", "other"]
  @MainActor var online: Set<String> = []
  @MainActor var log: [String] = []
  @MainActor var bodies: [JSONObject] = []
  @MainActor var before: (() async -> Void)?

  @MainActor private var me: JSON {
    .obj(["account": account ? .obj(["id": .string("u1"), "name": .string("小美"), "email": .string("mei@example.com"),
                                     "picture": .string("data:image/png;base64,iVBORw0KGgo="), "plan": .string("free"), "until": .null]) : .null,
          "licence": licence ? .obj(["hint": .string("STUV"), "plan": .string("paid"), "until": .number(5e12)]) : .null,
          "plan": .string(licence ? "paid" : "free"), "until": licence ? .number(5e12) : .null, "owner": .bool(false), "badge": .string(badge),
          "book": account ? .string("ABCD") : .null])
  }
  @MainActor func request(_ method: String, _ url: URL, headers: [String: String], body: Data?, maxBytes: Int) async throws -> HttpAnswer {
    log.append("\(method) \(url.path)")
    if let first = before {
      before = nil
      await first()
    }
    if offline { throw Offline() }
    if old { return HttpAnswer(status: 404, body: Data("<html>".utf8)) }
    func say(_ v: JSON, _ status: Int = 200) -> HttpAnswer { HttpAnswer(status: status, body: Data(v.stringify().utf8)) }
    func no(_ p: AccountProblem, _ status: Int = 400) -> HttpAnswer { say(.obj(["error": .string(p.rawValue)]), status) }
    let sent = body.flatMap { JSON.message(String(decoding: $0, as: UTF8.self)) }?.asObject
    if let sent { bodies.append(sent) }
    if url.path == "/api/status" {
      let ids = array(sent?["hosts"]).map { string(object($0)["id"]) }
      return say(.obj(["online": .strings(ids.filter(online.contains))]))
    }
    let path = String(url.path.dropFirst("/api/account".count))
    if path == "/info" { return say(.obj(["signIn": .bool(signIn), "limits": .bool(true)])) }
    if let problem { return no(problem) }
    if path == "/token" || path == "/licence" && method == "POST" {
      if path == "/token" { account = true } else { licence = true }
      if headers["Authorization"] != pass.map({ "Bearer \($0)" }) || pass == nil { pass = DeskCrypto.randomToken() }
      return say(.obj(["pass": pass.map(JSON.string), "me": me]))
    }
    guard let pass, headers["Authorization"] == "Bearer \(pass)" else { return no(.signedOut, 401) }
    switch (method, path) {
    case ("GET", "/me"): return say(me)
    case ("POST", "/signout"): account = false
    case ("DELETE", "/licence"): licence = false
    case ("POST", "/confirm"): return say(.obj(["ticket": .string("proof")]))
    case ("DELETE", ""):
      if string(sent?["ticket"]) != "proof" { return no(.expired, 410) }
      if string(sent?["email"]) != "me@example.com" { return no(.badRequest) }
      account = false
      if !licence { self.pass = nil }
      return HttpAnswer(status: 204)
    case ("GET", "/devices"):
      return say(.obj(["devices": .array(devices.map {
        .obj(["id": .string($0), "name": .string($0), "kind": .string("ios"), "hostId": .null, "online": .bool(true), "seenAt": .number(1), "current": .bool($0 == "mine")])
      })]))
    default:
      let id = url.lastPathComponent
      if !devices.contains(id) { return no(.notFound, 404) }
      devices.removeAll { $0 == id }
      return HttpAnswer(status: 204)
    }
    if account || licence { return say(me) }
    self.pass = nil
    return HttpAnswer(status: 204)
  }
}

@MainActor @Suite struct AccountTests {
  private let clock = TestScheduler(), http = AccountServer(), defaults = MemoryStore(), secure = MemoryStore()
  private let store: Store
  private let center: AccountCenter
  init() {
    store = Store(defaults: defaults, secure: secure, scheduler: clock)
    center = AccountCenter(store: store, http: http, deviceName: "iPhone", scheduler: clock) { home }
  }
  private var s: AccountState { center.state }
  private func run(_ ms: Double = 5) async {
    await clock.advance(ms)
    for _ in 0..<10 { await clock.settle() }
  }
  private func state(of url: URL) -> String { String(url.absoluteString.components(separatedBy: "&state=")[1]) }
  private func signIn(again: Bool = false) async throws {
    let url = try #require(center.beginSignIn(again: again))
    center.finishSignIn(URL(string: "jrydesk://signin?code=\(DeskCrypto.randomToken())&state=\(state(of: url))"))
    await run()
  }

  @Test func signsInAndRemembersIt() async throws {
    center.start()
    await run()
    #expect(s.info == AccountInfo(signIn: true, limits: true) && s.me == nil && s.plan == .free && !s.signedIn)
    try await signIn()
    #expect(s.signedIn && s.me?.account?.name == "小美" && s.me?.account?.picture?.count == 8 && s.me?.book == "ABCD" && !s.busy && s.error == nil)
    let sent = object(http.bodies.last?["device"])
    #expect(string(sent["id"]) == store.deviceId && string(sent["name"]) == "iPhone" && string(sent["kind"]) == "ios")
    let other = try ServerAddress("https://other.example")
    #expect(center.badge(for: home) == badge && center.badge(for: other) == nil)
    // The secret stays where the login tokens are.
    let pass = try #require(http.pass)
    #expect(!defaults.text.contains(pass) && secure.text.contains(pass))
    // After a restart it is there at once, without a connection.
    http.offline = true
    let next = AccountCenter(store: Store(defaults: defaults, secure: secure, scheduler: clock), http: http, deviceName: "iPhone", scheduler: clock) { home }
    #expect(next.state.signedIn && next.state.info?.signIn == true)
    next.start()
    await run()
    #expect(next.state.signedIn && next.state.error == nil && next.badge(for: home) == badge)
  }
  @Test func onlyTheAnswerToThisAttemptCounts() async throws {
    let first = try #require(center.beginSignIn())
    _ = center.beginSignIn()
    center.finishSignIn(URL(string: "jrydesk://signin?code=\(DeskCrypto.randomToken())&state=\(state(of: first))"))
    await run()
    #expect(!s.signedIn && s.error == .badRequest && http.log.isEmpty)
    // Closing the browser is no error, and neither is refusing there.
    _ = center.beginSignIn()
    center.finishSignIn(nil)
    #expect(s.error == nil)
    let url = try #require(center.beginSignIn())
    center.finishSignIn(URL(string: "jrydesk://signin?error=cancelled&state=\(state(of: url))"))
    #expect(s.error == nil && !s.busy)
    _ = center.beginSignIn()
    center.finishSignIn(nil, failed: true)
    #expect(s.error == .unreachable)
  }
  @Test func aLicenceNeedsNoAccountAndSurvivesIt() async throws {
    center.redeem("ABCDE")
    #expect(s.error == .licenceUnknown && http.log.isEmpty)
    http.problem = .licenceDevices
    center.redeem("abcde fghjk mnpqr stuvw")
    await run()
    #expect(s.error == .licenceDevices && s.me == nil)
    http.problem = nil
    center.redeem("abcde-fghjk-mnpqr-stuvw")
    #expect(s.busy && s.error == nil)
    await run()
    #expect(s.plan == .paid && !s.signedIn && s.me?.licence?.hint == "STUV" && string(http.bodies.last?["code"]) == "ABCDEFGHJKMNPQRSTUVW")
    let pass = http.pass
    try await signIn()
    #expect(s.signedIn && http.pass == pass)
    center.signOut()
    await run()
    #expect(!s.signedIn && s.plan == .paid && s.me?.book == nil)
    try await signIn()
    center.deleteAccount("me@example.com")
    await run()
    #expect(s.signedIn && s.error == .expired && !s.sure)
    try await signIn(again: true)
    #expect(s.signedIn && s.sure && s.error == nil)
    center.deleteAccount("you@example.com")
    await run()
    #expect(s.signedIn && s.sure && s.error == .badRequest)
    center.deleteAccount("me@example.com")
    await run()
    #expect(!s.sure)
    #expect(!s.signedIn && s.plan == .paid)
    center.removeLicence()
    await run()
    #expect(s.me == nil && secure.map["pd.account"] == nil && s.error == nil)
  }
  @Test func looksAgainEverySixHours() async throws {
    center.start()
    await run()
    try await signIn()
    http.badge = String(repeating: "c", count: 40) + "." + String(repeating: "s", count: 86)
    await run(5 * 3_600_000)
    #expect(center.badge(for: home) == badge)
    await run(1.1 * 3_600_000)
    #expect(center.badge(for: home) == http.badge)
    // Signed out from another device.
    http.pass = nil
    await run(6 * 3_600_000)
    #expect(s.me == nil && s.info != nil)
  }
  @Test func anOldServerHasNoAccounts() async {
    http.old = true
    center.start()
    await run()
    #expect(s.info == nil && s.error == nil && http.log == ["GET /api/account/info"])
    http.old = false
    center.start()
    await run()
    #expect(s.info == nil)
    await run(61_000)
    center.start()
    await run()
    #expect(s.info != nil)
  }
  @Test func aLookUnderWayDoesNotUndoASignOut() async throws {
    try await signIn()
    http.before = { [center, clock] in
      center.signOut()
      await clock.settle()
    }
    center.refresh()
    await run()
    #expect(s.me == nil && !s.busy)
  }
  @Test func listsAndRemovesDevices() async throws {
    try await signIn()
    center.loadDevices()
    await run()
    #expect(s.devices?.map(\.id) == ["mine", "other"] && s.devices?.first?.current == true)
    center.removeDevice("../me")
    #expect(!s.busy)
    center.removeDevice("other")
    await run()
    #expect(s.devices?.map(\.id) == ["mine"] && s.error == nil)
    center.removeDevice("other")
    await run()
    #expect(s.error == nil)
  }
  @Test func anotherServerHasAnotherAccount() async throws {
    var now = home
    let c = AccountCenter(store: store, http: http, deviceName: "iPhone", scheduler: clock) { now }
    c.redeem("ABCDEFGHJKMNPQRSTUVW")
    await run()
    #expect(c.state.plan == .paid)
    now = try ServerAddress("https://other.example")
    c.refresh()
    #expect(c.state.me == nil)
    await run()
    now = home
    c.refresh()
    #expect(c.state.plan == .paid)
  }
  @Test func readsOnlyWhatIsSafe() {
    func me(_ change: (inout [String: String]) -> Void) -> Me? {
      var f = ["badge": "\"\(badge)\"", "account": #"{"id":"a","name":"n","email":"e","picture":"https://evil.example/x.png","plan":"gold","until":-1}"#]
      change(&f)
      return Me.parse(JSON.parse("{" + f.map { "\"\($0.key)\":\($0.value)" }.joined(separator: ",") + "}"))
    }
    let m = me { _ in }
    #expect(m?.account?.picture == nil && m?.account?.plan == .free && m?.account?.until == nil && m?.plan == .free && m?.until == nil && m?.book == nil)
    #expect(me { $0["badge"] = nil } == nil && me { $0["badge"] = "\"x.y\"" } == nil)
    #expect(me { $0["account"] = "null" }?.account == nil)
    #expect(Licence.format("abcdefghjkmnpqrstuvw") == "ABCDE-FGHJK-MNPQR-STUVW" && Licence.format("shop-2027") == "SHOP2027" && Licence.format("") == "")
  }
}

@MainActor @Suite struct PresenceTests {
  private let clock = TestScheduler(), http = AccountServer()
  private let store: Store, center: PresenceCenter
  private let a = "111111111", b = "222222222", c = "333333333"
  init() {
    store = Store(defaults: MemoryStore(), secure: MemoryStore(), scheduler: clock)
    center = PresenceCenter(store: store, http: http, scheduler: clock) { home }
    for id in [a, b, c] { store.touchHost(id, name: id, server: nil) }
    store.setPresence(a, "BQUFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBQU")
    store.setWake(b, WakeInfo(macs: ["00:11:22:33:44:55"], broadcasts: [], key: DeskCrypto.randomToken()))
  }
  private func run(_ ms: Double = 5) async {
    await clock.advance(ms)
    for _ in 0..<10 { await clock.settle() }
  }

  @Test func asksWhileTheListIsShown() async {
    http.online = [a]
    await run(60_000)
    #expect(http.log.isEmpty)
    center.show()
    await run()
    // Nobody knows about a computer without a key.
    #expect(center.online == [a: true, b: false])
    #expect(array(http.bodies[0]["hosts"]).count == 2)
    #expect(string(object(array(http.bodies[0]["hosts"]).first { string(object($0)["id"]) == a })["proof"]) == "xVPjcnU9QWaRBtndykdFcEWGmC4Lu-yVSTVkvDU0hbo")
    http.online = [b]
    await run(30_000)
    #expect(center.online == [a: false, b: true] && http.log.count == 2)
    // One that is new in the list does not wait.
    http.online = [b, c]
    store.setPresence(c, DeskCrypto.randomToken())
    center.hostsChanged()
    center.hostsChanged()
    await run()
    #expect(center.online == [a: false, b: true, c: true] && http.log.count == 3)
    center.hide()
    await run(300_000)
    #expect(http.log.count == 3)
    // What was true five minutes ago is not shown until there is an answer.
    http.offline = true
    center.show()
    #expect(center.online.isEmpty)
  }
  @Test func asksLessOftenWhenNobodyAnswers() async {
    http.old = true
    center.show()
    await run(3_600_000)
    #expect((8...14).contains(http.log.count) && center.online.isEmpty)
    // Coming back is worth a try.
    http.old = false
    http.online = [a]
    center.hide()
    center.show()
    await run()
    #expect(center.online[a] == true)
  }
  @Test func oneLostAnswerChangesNothing() async {
    http.online = [a]
    center.show()
    await run()
    http.offline = true
    await run(60_000)
    #expect(center.online[a] == true)
    await run(120_000)
    #expect(center.online.isEmpty)
  }
  @Test func aLongListGoesInParts() async {
    for i in 0..<250 {
      store.touchHost(String(400_000_000 + i), name: "x", server: nil)
      store.setFavorite(String(400_000_000 + i), true)
      store.setPresence(String(400_000_000 + i), DeskCrypto.randomToken())
    }
    center.show()
    await run()
    #expect(http.bodies.map { array($0["hosts"]).count }.sorted() == [52, 200] && center.online.count == 252)
  }
}

@MainActor @Suite struct LimitTests {
  let r = SessionRig()
  private let all = Set(Feature.allCases)
  private var toasts: [String] { r.c.state.toasts.map(\.text) }

  @Test func showsTheBadgeOnlyToThoseWhoAskForIt() async {
    var mine: String? = badge
    r.c.badge = { [r] in $0 == r.server ? mine : nil }
    let pc = await r.connected(token: DeskCrypto.randomToken(), features: all)
    #expect(pc.control.control.filter { $0 == .badge(badge) }.count == 1)
    r.c.showBadge()
    #expect(pc.control.control.filter { $0 == .badge(badge) }.count == 1)
    // Upgraded in the middle of it.
    mine = String(badge.reversed().map { $0 == "." ? "x" : $0 }.prefix(30)) + "." + String(repeating: "t", count: 86)
    r.c.showBadge()
    #expect(pc.control.control.last == .badge(mine ?? ""))
    pc.onState?(.failed)
    let next = await r.peer(2)
    next.open(features: [.auto])
    #expect(!next.control.control.contains { if case .badge = $0 { return true } else { return false } })
  }
  @Test func mentionsTheTimeLeftTwice() async {
    let pc = await r.connected(token: DeskCrypto.randomToken(), features: all)
    pc.control.deliver(.limit(leftMs: 1_800_000))
    #expect(r.c.state.limitUntil == r.clock.now + 1_800_000 && toasts.isEmpty)
    var seen: [String] = []
    let old = r.c.onChange
    r.c.onChange = { s in
      old?(s)
      if let text = s.toasts.last?.text, seen.last != text { seen.append(text) }
    }
    // The heartbeat of this rig goes unanswered, so the time is made to pass by the host.
    pc.control.deliver(.limit(leftMs: 301_000))
    #expect(seen.isEmpty)
    await r.run(1500)
    #expect(seen == ["連線還剩 5 分鐘"])
    pc.control.deliver(.limit(leftMs: 200_000))
    #expect(seen.count == 1)
    pc.control.deliver(.limit(leftMs: 59_000))
    #expect(seen == ["連線還剩 5 分鐘", "連線還剩 1 分鐘"])
    pc.control.deliver(.limit(leftMs: nil))
    #expect(r.c.state.limitUntil == nil)
  }
  @Test func endsWithAReasonAndCanStartAgain() async {
    let pc = await r.connected(token: DeskCrypto.randomToken(), features: all)
    pc.control.deliver(.bye(.timeLimit))
    #expect(r.c.state.phase == .ended && r.c.state.error == .byeTimeLimit && r.c.state.limitUntil == nil)
    #expect(Failures.text(.byeTimeLimit).hint == "PD-311")
    r.c.retry()
    await r.until("a new login") { r.host.connects == 2 }
  }
  @Test func keepsThePresenceKey() async {
    let pc = await r.connected(features: all), key = DeskCrypto.randomToken()
    pc.control.deliver(.presence(key: key))
    #expect(Store(defaults: r.defaults, secure: r.secure).host(r.host.id)?.presence == key)
  }
}

@Suite struct TextTests {
  @Test func picksTheLanguage() {
    for (wish, system, want) in [
      ("system", ["zh-Hant-TW"], Language.hant), ("system", ["zh-Hans-CN"], .hans), ("system", ["zh-CN"], .hans), ("system", ["zh_SG"], .hans),
      ("system", ["zh-TW"], .hant), ("system", ["zh-Hant-CN"], .hant), ("system", ["fr-FR", "ja-JP", "en"], .ja), ("system", ["en-GB"], .en),
      ("system", ["fr"], .en), ("system", [], .en), ("ja", ["en"], .ja), ("xx", ["en"], .en),
    ] as [(String, [String], Language)] { #expect(Language.pick(wish, system: system) == want, "\(wish) \(system)") }
  }
  @Test func translatesAndFillsIn() {
    let texts = Texts()
    #expect(texts("還有 {n} 個", ["n": 3]) == "還有 3 個")
    texts.use(.en, dictionary: Data(#"{"還有 {n} 個":"{n} left of {all}","空":"","{":"{"}"#.utf8))
    #expect(texts("還有 {n} 個", ["n": 3]) == "3 left of {all}")
    #expect(texts("還有 {n} 個", ["n": "{all}", "all": "x"]) == "{all} left of x")
    #expect(texts("空", [:]) == "空" && texts("沒有", [:]) == "沒有" && texts("{ {n} {", ["n": 1]) == "{ 1 {" && texts.language == .en)
    texts.use(.hant, dictionary: nil)
    #expect(texts("還有 {n} 個", ["n": 3]) == "還有 3 個")
  }
}

@MainActor @Suite struct LookTests {
  @Test func isStoredAndMended() {
    let defaults = MemoryStore()
    let s = Store(defaults: defaults, secure: MemoryStore())
    #expect(s.prefs.look == Look() && s.prefs.hardware)
    var mine = Look()
    mine.theme = .dark
    mine.colours = .plum
    mine.size = 130
    mine.contrast = true
    mine.calm = true
    mine.language = "ja"
    s.setPrefs { p in
      p.look = mine
      p.hardware = false
      p.offeredUpdate = "4.0.0"
    }
    let again = Store(defaults: defaults, secure: MemoryStore()).prefs
    #expect(again.look == mine && !again.hardware && again.offeredUpdate == "4.0.0")
    #expect(Look.parse(JSON.parse(#"{"theme":"x","palette":"__proto__","size":1000,"contrast":1,"calm":"yes","language":"<b>"}"#)) == Look())
    #expect(Look.parse(nil) == Look() && Look.parse(.array([])) == Look())
  }
  @Test func everyTextCanBeRead() {
    #expect(PaperTones.ratio(0, 0xFFFFFF) == 21)
    for colours in Look.Colours.allCases {
      for dark in [false, true] {
        for contrast in [false, true] {
          let c = PaperTones(colours, dark: dark, contrast: contrast), least = contrast ? 7.0 : 4.5
          var pairs = [(c.onAccent, c.accent), (c.onLive, c.live), (c.onSun, c.sun)]
          for ground in [c.table, c.sheet, c.well] { pairs += [c.ink, c.muted, c.accent, c.danger].map { ($0, ground) } }
          pairs += [(c.ink, c.dangerSheet), (c.ink, c.warnSheet), (c.danger, c.dangerSheet)]
          for (text, ground) in pairs {
            #expect(PaperTones.ratio(text, ground) >= least, "\(colours) dark \(dark) contrast \(contrast): \(String(text, radix: 16)) on \(String(ground, radix: 16))")
          }
        }
      }
      for contrast in [false, true] {
        let s = StageTones(colours, contrast: contrast)
        for text in [s.ink, s.muted, s.accent, s.sun] {
          #expect(PaperTones.ratio(text, s.surface) >= (contrast ? 7 : 4.5))
          #expect(PaperTones.ratio(text, s.key) >= (contrast ? 7 : 4.5), "\(colours) \(String(text, radix: 16))")
        }
      }
    }
  }
}
