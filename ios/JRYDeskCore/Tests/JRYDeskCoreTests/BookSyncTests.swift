import Foundation
import Testing
@testable import JRYDeskCore

/// What the server of JRYDesk does with books.
private final class BookServer: Http, @unchecked Sendable {
  struct Offline: Error {}
  @MainActor var books: [String: (rev: Int, data: Data)] = [:]
  @MainActor var offline = false
  @MainActor var status: Int?
  @MainActor var beforePut: (() async -> Void)?
  @MainActor var log: [String] = []

  @MainActor func request(_ method: String, _ url: URL, headers: [String: String], body: Data?, maxBytes: Int) async throws -> HttpAnswer {
    log.append(method)
    if offline { throw Offline() }
    if let status { return HttpAnswer(status: status) }
    #expect(headers["Authorization"]?.hasPrefix("Bearer ") == true && url.absoluteString.hasPrefix("https://desk.example.com/api/book/"))
    let id = url.lastPathComponent
    if method == "PUT", let first = beforePut {
      beforePut = nil
      await first()
    }
    let book = books[id]
    switch method {
    case "GET": return book.map { HttpAnswer(status: 200, body: $0.data, headers: ["etag": "W/\"\($0.rev)\""]) } ?? HttpAnswer(status: 404)
    case "PUT":
      guard headers["If-Match"] == "\"\(book?.rev ?? 0)\"" else { return HttpAnswer(status: 412) }
      let rev = (book?.rev ?? 0) + 1
      books[id] = (rev, body ?? Data())
      return HttpAnswer(status: 200, headers: ["ETag": "\"\(rev)\""])
    default: return HttpAnswer(status: books.removeValue(forKey: id) == nil ? 404 : 204)
    }
  }
}

private let home = try! ServerAddress("https://desk.example.com")

@MainActor private final class Device {
  let defaults = MemoryStore(), secure = MemoryStore()
  let store: Store
  let sync: BookSync
  init(_ clock: TestScheduler, _ http: BookServer) {
    store = Store(defaults: defaults, secure: secure, scheduler: clock)
    sync = BookSync(store: store, http: http, scheduler: clock) { home }
  }
  var s: BookState { sync.state }
  var ids: Set<String> { Set(store.hosts.map(\.id)) }
}

@MainActor @Suite struct BookSyncTests {
  private let clock = TestScheduler(), http = BookServer()
  private let one, two: Device
  private let a = "111111111", b = "222222222"
  private let wake = WakeInfo(macs: ["00:11:22:33:44:55"], broadcasts: [], key: DeskCrypto.randomToken())
  init() {
    one = Device(clock, http)
    two = Device(clock, http)
  }
  private func run(_ ms: Double = 5) async {
    await clock.advance(ms)
    for _ in 0..<10 { await clock.settle() }
  }

  @Test func twoDevicesShareTheirComputers() async throws {
    one.store.touchHost(a, name: "書房", server: nil)
    two.store.touchHost(b, name: "客廳", server: try ServerAddress("192.168.1.9"))
    one.sync.create()
    #expect(one.s.busy)
    await run()
    #expect(one.s.key != nil && one.s.at > 0 && one.s.error == nil && !one.s.busy)
    two.sync.join(try #require(one.s.link))
    await run()
    #expect(two.ids == [a, b] && two.store.host(a)?.lastAt == 0 && two.store.host(a)?.server == nil)
    one.sync.sync()
    await run()
    #expect(one.store.host(b)?.server?.host == "192.168.1.9")
    // An edit goes out by itself.
    await run(10)
    one.store.setAlias(a, "工作")
    one.store.setWake(a, wake)
    await run(2100)
    two.sync.sync()
    await run()
    #expect(two.store.host(a)?.alias == "工作" && two.store.host(a)?.wake == wake)
    // So does a removal.
    two.store.removeHost(a)
    await run(2100)
    one.sync.sync()
    await run()
    #expect(one.ids == [b])
    for d in [one, two] { #expect(!d.defaults.text.contains(try #require(d.s.key))) }
    #expect(!http.books.values.contains { String(decoding: $0.data, as: UTF8.self).contains("客廳") })
    // Nothing to say, nothing written.
    http.log = []
    await run(10_000)
    #expect(http.log.isEmpty)
  }

  @Test func newComputersAppearWhileTheListIsShown() async throws {
    one.store.touchHost(a, name: "書房", server: nil)
    one.sync.create()
    await run()
    two.sync.join(try #require(one.s.key))
    await run()
    two.sync.watchList(true)
    http.log = []
    await run(10_000)
    #expect(http.log == ["GET"] && !two.s.busy)
    one.store.touchHost(b, name: "客廳", server: nil)
    await run(2100)
    await run(10_000)
    #expect(two.ids == [a, b])
    two.sync.watchList(false)
    http.log = []
    await run(60_000)
    #expect(http.log.isEmpty)
  }

  @Test func joiningKeepsTheNamesOfTheOthers() async throws {
    one.store.touchHost(a, name: "書房", server: nil)
    one.store.setAlias(a, "老家")
    one.store.setFavorite(a, true)
    one.sync.create()
    await run(1000)
    // It has connected later, once by another address.
    two.store.touchHost(a, name: "書房", server: try ServerAddress("192.168.1.9"))
    two.store.setWake(a, wake)
    two.sync.join(try #require(one.s.key))
    await run(5000)
    #expect(two.store.host(a)?.alias == "老家" && two.store.host(a)?.favorite == true && two.store.host(a)?.server?.host == "192.168.1.9")
    one.sync.sync()
    await run(5000)
    #expect(one.store.host(a)?.alias == "老家" && one.store.host(a)?.favorite == true && one.store.host(a)?.server == nil)
  }

  @Test func stillKnowsHowToWakeWhenTheOthersDoNot() async throws {
    for d in [one, two] { d.store.touchHost(a, name: "書房", server: nil) }
    two.store.setWake(a, wake)
    await run(100)
    one.store.setAlias(a, "老家")
    one.sync.create()
    await run()
    two.sync.join(try #require(one.s.key))
    await run(5000)
    one.sync.sync()
    await run(5000)
    for d in [one, two] { #expect(d.store.host(a)?.alias == "老家" && d.store.host(a)?.wake == wake) }
  }

  @Test func aComputerWithTwoAddressesIsOne() async throws {
    let lan = try ServerAddress("192.168.1.9")
    one.store.touchHost(a, name: "書房", server: nil)
    one.sync.create()
    await run()
    two.sync.join(try #require(one.s.key))
    await run()
    two.store.touchHost(a, name: "書房", server: lan)
    await run(100)
    two.store.setAlias(a, "老家")
    await run(5000)
    #expect(two.store.host(a)?.alias == "老家" && two.store.host(a)?.server == lan)
    one.sync.sync()
    await run(5000)
    #expect(one.store.host(a)?.alias == "老家" && one.store.host(a)?.server == nil)
    // Both are of one mind now.
    http.log = []
    await run(10_000)
    #expect(http.log.isEmpty)
    two.store.removeHost(a)
    await run(5000)
    one.sync.sync()
    await run(5000)
    #expect(one.ids.isEmpty && two.ids.isEmpty)
  }

  @Test func theLastEditWinsAlthoughAClockIsAhead() async throws {
    let ahead = TestScheduler()
    await ahead.advance(3_600_000)
    let three = Device(ahead, http)
    three.store.touchHost(a, name: "書房", server: nil)
    three.store.touchHost(b, name: "客廳", server: nil)
    three.sync.create()
    for _ in 0..<10 { await ahead.settle() }
    one.sync.join(try #require(three.s.key))
    await run()
    one.store.setAlias(a, "老家")
    one.store.removeHost(b)
    await run(2100)
    three.sync.sync()
    for _ in 0..<10 { await ahead.settle() }
    #expect(one.store.host(a)?.alias == "老家" && three.store.host(a)?.alias == "老家" && one.ids == [a] && three.ids == [a])
  }

  @Test func aLongListStaysWhenItStops() async {
    one.sync.create()
    await run()
    for i in 0..<30 { one.store.touchHost(String(100_000_000 + i), name: "x", server: nil) }
    one.sync.stop()
    one.store.setAlias("100000000", "erster")
    #expect(one.ids.count == 30)
  }

  @Test func mergesWhenAnotherDeviceWasFaster() async throws {
    one.sync.create()
    await run()
    two.sync.join(try #require(one.s.key).lowercased())
    await run()
    one.store.touchHost(a, name: "書房", server: nil)
    two.store.touchHost(b, name: "客廳", server: nil)
    http.beforePut = { [two, clock] in
      two.sync.sync()
      await clock.settle()
    }
    one.sync.sync()
    await run()
    #expect(one.ids == [a, b] && http.log.contains("PUT") && one.s.error == nil)
  }

  @Test func stoppingAndErasing() async throws {
    one.store.touchHost(a, name: "書房", server: nil)
    one.sync.create()
    await run()
    let key = try #require(one.s.key)
    two.sync.join(key)
    await run()
    two.sync.stop()
    #expect(two.s.key == nil && two.ids == [a] && http.books.count == 1)
    // Stopping while it is on its way.
    two.sync.join(key)
    two.sync.stop()
    await run()
    #expect(two.s.key == nil && !two.s.busy)
    two.sync.join(key)
    await run()
    two.sync.erase()
    await run()
    #expect(two.s.key == nil && http.books.isEmpty)
    one.sync.sync()
    await run()
    #expect(one.s.key == nil && one.s.error == .gone && one.ids == [a] && one.secure.map["pd.book"] == nil)
  }

  @Test func theBookOfTheAccountTakesOverTheOneJoinedByHand() async throws {
    let account = SyncKey.random().text
    one.store.touchHost(a, name: "書房", server: nil)
    one.sync.create()
    await run()
    let own = one.s.key
    // Without a connection the old one stays until the other can be written.
    http.offline = true
    one.sync.follow(account, server: home)
    await run()
    #expect(one.s.key == own && one.s.error == .offline && !one.s.account)
    http.offline = false
    await run(61_000)
    #expect(one.s.key == account && one.s.account && one.s.error == nil && http.books.count == 2)
    two.store.touchHost(b, name: "客廳", server: nil)
    two.store.setPresence(b, DeskCrypto.randomToken())
    two.sync.follow(account, server: home)
    await run()
    #expect(two.ids == [a, b])
    one.sync.sync()
    await run()
    #expect(one.ids == [a, b] && one.store.host(b)?.presence == two.store.host(b)?.presence && one.store.host(b)?.presence != nil)
    // It is still that of the account after a restart, and asking for the same again changes nothing.
    http.log = []
    let again = BookSync(store: one.store, http: http, scheduler: clock) { home }
    #expect(again.state.account && again.state.key == account)
    again.follow(account, server: home)
    await run()
    #expect(http.log.isEmpty)
    // Signed out: the list stays.
    two.sync.follow(nil, server: home)
    #expect(two.s.key == nil && !two.s.account && two.ids == [a, b])
  }
  @Test func aBookJoinedByHandDoesNotNeedAnAccount() async {
    one.sync.create()
    await run()
    let key = one.s.key
    one.sync.follow(nil, server: home)
    #expect(one.s.key == key && key != nil)
  }
  @Test func asksForTheNextBookWhenThatOfTheAccountIsGone() async {
    var gone = 0
    one.sync.onAccountBookGone = { gone += 1 }
    one.sync.follow(SyncKey.random().text, server: home)
    await run()
    http.books = [:]
    one.sync.sync()
    await run()
    #expect(gone == 1 && one.s.key == nil && one.s.error == nil)
  }

  @Test func problemsAreNamedAndChangeNothing() async throws {
    one.store.touchHost(a, name: "書房", server: nil)
    one.sync.join("nonsense")
    #expect(one.s.error == .badKey)
    one.sync.join(SyncKey.random().text)
    await run()
    #expect(one.s.error == .notFound && one.s.key == nil)
    one.sync.create()
    await run()
    let key = one.s.key
    http.offline = true
    one.sync.sync()
    await run()
    #expect(one.s.error == .offline && one.s.key == key && key != nil)
    http.offline = false
    for (status, want) in [(403, BookError.refused), (429, .busy), (500, .busy)] {
      http.status = status
      one.sync.sync()
      await run()
      #expect(one.s.error == want)
    }
    http.status = nil
    let id = try #require(http.books.keys.first)
    http.books[id] = (9, Data(count: 100))
    one.sync.sync()
    await run()
    #expect(one.s.error == .damaged && one.ids == [a] && one.s.key == key)
    // It goes on after a restart.
    #expect(BookSync(store: one.store, http: http, scheduler: clock) { home }.state.key == key)
    let none = BookSync(store: two.store, http: http, scheduler: clock) { nil }
    none.create()
    #expect(none.state.error == .noServer)
  }
}
