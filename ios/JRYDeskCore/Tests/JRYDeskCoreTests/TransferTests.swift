import Foundation
import Testing
@testable import JRYDeskCore

@MainActor final class TransferRig {
  let clock = TestScheduler()
  var ch = FakeChannel("file")
  let dir: URL
  let f: TransferCenter
  var received: [UInt32: Data] = [:]
  var peak: UInt64 = 0
  var hold = false
  private var answered: Set<UInt32> = []

  init() {
    dir = FileManager.default.temporaryDirectory.appendingPathComponent("jrydesk-test-\(UUID().uuidString)", isDirectory: true)
    try! FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
    f = TransferCenter(directory: dir.appendingPathComponent("in"), scheduler: clock)
    connect(resumes: true)
  }
  deinit { try? FileManager.default.removeItem(at: dir) }

  func connect(resumes: Bool) {
    newChannel()
    f.resume(resumes)
    f.attach(ch)
  }
  func newChannel() {
    ch = FakeChannel("file")
    ch.take = { [unowned self, unowned ch] d in
      MainActor.assumeIsolated {
        guard let c = FileChunk.decode(d) else {
          Issue.record("bad chunk of \(d.count) bytes")
          return false
        }
        self.received[c.id, default: Data()].append(c.data)
        ch.bufferedAmount += UInt64(d.count)
        self.peak = max(self.peak, ch.bufferedAmount)
        if ch.bufferedAmount > UInt64(Limits.fileBufferHigh), !self.hold {
          Task { @MainActor in
            ch.bufferedAmount = 0
            ch.onDrain?()
          }
        }
        return true
      }
    }
  }
  func drop() { ch.onClose?() }

  var sent: [FileFromClient] { ch.texts.compactMap { FileFromClient.parse($0) } }
  var list: [Transfer] { f.state.transfers }
  var first: Transfer { list[0] }
  func deliver(_ m: FileFromHost) { ch.onText?(m.encode()) }
  func chunk(_ id: UInt32, _ d: Data) { ch.onData?(FileChunk.encode(id: id, d)) }
  func file(_ name: String, _ data: Data) -> UploadItem {
    let url = dir.appendingPathComponent(name)
    try! data.write(to: url)
    return UploadItem(url: url)
  }

  struct Ask: Equatable {
    var id: UInt32
    var path: String
    var offset: Int64?
    var stamp: String?
  }
  /// The next download that the client asks for.
  func asked() async -> Ask {
    var ask: Ask?
    await until("download request") {
      ask = open.first
      return ask != nil
    }
    answered.insert(ask?.id ?? 0)
    return ask ?? Ask(id: 0, path: "")
  }
  /// Downloads that wait for an answer.
  private var open: [Ask] {
    sent.compactMap { m in
      guard case let .download(id, path, offset, stamp, _) = m, !answered.contains(id), !sent.contains(.cancel(id: id)) else { return nil }
      return Ask(id: id, path: path, offset: offset, stamp: stamp)
    }
  }
  /// All that the client asks for now.
  func asks() -> [Ask] {
    let all = open
    answered.formUnion(all.map(\.id))
    return all
  }
  private var seen = 1
  /// Messages after the first, each once.
  func fresh(take: Bool = false) -> [FileFromClient] {
    let new = Array(sent.dropFirst(seen))
    if take { seen += new.count }
    return new
  }
  func send(_ ask: Ask, _ data: Data, from offset: Int = 0, stamp: String? = "s1") {
    deliver(.start(id: ask.id, name: "x", size: Int64(data.count), offset: Int64(offset), stamp: stamp))
    for i in stride(from: offset, to: data.count, by: Limits.fileChunkBytes) { chunk(ask.id, data[i..<min(i + Limits.fileChunkBytes, data.count)]) }
    deliver(.end(id: ask.id))
  }
  func serve(_ data: Data) async { send(await asked(), data) }
  func upload() async -> FileFromClient.Upload {
    var up: FileFromClient.Upload?
    await until("upload request") {
      for case let .upload(u) in sent where !answered.contains(u.id) { up = u }
      return up != nil
    }
    answered.insert(up?.id ?? 0)
    return up ?? .init(id: 0, name: "", size: 0, dir: nil)
  }
  func state(_ s: Transfer.State, _ n: Int = 0) async { await until("\(s)") { list.indices.contains(n) && list[n].state == s } }

  func until(_ what: String, _ ok: () -> Bool) async {
    for _ in 0..<3000 {
      if ok() { return }
      try? await Task.sleep(nanoseconds: 1_000_000)
      // Uploads are paced.
      await clock.advance(5)
    }
    Issue.record("never happened: \(what); \(f.state.transfers.first.map { "\($0)" } ?? "")")
  }
  /// Files of downloads, finished or not.
  var leftovers: Int {
    let home = dir.appendingPathComponent("in")
    guard let all = FileManager.default.enumerator(atPath: home.path) else { return 0 }
    return all.filter { !(($0 as? String).map { isFolder(home.appendingPathComponent($0)) } ?? true) }.count
  }
}

private func isFolder(_ url: URL) -> Bool {
  var dir: ObjCBool = false
  return FileManager.default.fileExists(atPath: url.path, isDirectory: &dir) && dir.boolValue
}
private func entry(_ name: String, _ size: Int64, _ kind: FileEntry.Kind = .file) -> FileEntry {
  FileEntry(name: name, path: "C:\\" + name, kind: kind, size: size, modified: 0)
}
private func bytes(_ n: Int, _ k: Int = 7) -> Data { Data((0..<n).map { UInt8(truncatingIfNeeded: $0 * k + $0 / 251) }) }

@MainActor @Suite struct DownloadTests {
  let r = TransferRig()

  @Test func assemblesInterleavedChunksById() async throws {
    r.f.download(entry("a.bin", 1))
    let ask = await r.asked()
    #expect(ask == .init(id: ask.id, path: "C:\\a.bin"))
    let data = bytes(Limits.fileChunkBytes + 100)
    r.deliver(.start(id: ask.id, name: "a.bin", size: Int64(data.count)))
    r.chunk(ask.id, data.prefix(Limits.fileChunkBytes))
    r.chunk(ask.id ^ 1, bytes(50, 3))
    r.chunk(ask.id, data.dropFirst(Limits.fileChunkBytes))
    r.deliver(.end(id: ask.id))
    await r.state(.finished)
    #expect(r.first.done == Int64(data.count))
    let url = try #require(r.first.files.first)
    #expect(url.lastPathComponent == "a.bin")
    #expect(try Data(contentsOf: url) == data)
    r.f.dismiss(r.first.id)
    #expect(r.list.isEmpty && r.leftovers == 0)
  }
  @Test func keepsOrderOverManyChunksAndTakesEmptyFiles() async throws {
    let data = bytes(2 * 1024 * 1024 + 77, 13)
    r.f.download(entry("big", 1))
    await r.serve(data)
    await r.state(.finished)
    #expect(try Data(contentsOf: #require(r.first.files.first)) == data)
    r.f.download(entry("empty.txt", 0))
    await r.serve(Data())
    await r.state(.finished)
    #expect(try Data(contentsOf: #require(r.first.files.first)).isEmpty)
  }
  @Test(arguments: [5, 15]) func rejectsAWrongNumberOfBytes(_ n: Int) async {
    r.f.download(entry("a", 10))
    let id = await r.asked().id
    r.deliver(.start(id: id, name: "a", size: 10))
    r.chunk(id, bytes(n))
    r.deliver(.end(id: id))
    await r.state(.failed)
    #expect(r.first.error == .sizeMismatch && r.first.canRetry && r.first.files.isEmpty)
    #expect(r.leftovers == 0 && r.sent.last == .cancel(id: id))
  }
  @Test func refusesWhatDoesNotFit() async {
    r.f.freeSpace = { _ in TransferCenter.reserveBytes + 1000 }
    r.f.download(entry("big", 1001))
    await r.state(.failed)
    #expect(r.sent.isEmpty && r.first.error == .tooLarge)
    r.f.download(entry("grew", 5))
    let id = await r.asked().id
    r.deliver(.start(id: id, name: "grew", size: 9_007_199_254_740_991))
    await r.state(.failed)
    #expect(r.first.error == .tooLarge && r.sent.last == .cancel(id: id))
  }
  @Test func runsOneAtATimeAndCancellingStartsTheNext() async {
    r.f.download(entry("a", 10))
    r.f.download(entry("b", 10))
    let a = await r.asked()
    #expect(a.path == "C:\\a" && r.sent.count == 1)
    r.f.cancel(r.list[1].id)
    let b = await r.asked()
    #expect(b.path == "C:\\b")
    #expect(r.sent == [.download(id: a.id, path: "C:\\a"), .cancel(id: a.id), .download(id: b.id, path: "C:\\b")])
    #expect(r.list[1].error == .cancelled && !r.list[1].canRetry)
  }
  @Test func continuesAfterTheLinkWasLost() async throws {
    let data = bytes(100_000)
    r.f.download(entry("a", 100_000))
    let id = await r.asked().id
    r.deliver(.start(id: id, name: "a", size: 100_000, offset: 0, stamp: "s1"))
    r.chunk(id, data.prefix(30_000))
    try await Task.sleep(nanoseconds: 50_000_000)
    await r.clock.advance(200)
    #expect(r.first.done == 30_000)
    r.drop()
    await r.state(.waiting)
    #expect(r.f.busy)
    r.connect(resumes: true)
    let again = await r.asked()
    #expect(again.offset == 30_000 && again.stamp == "s1")
    r.send(again, data, from: 30_000)
    await r.state(.finished)
    #expect(try Data(contentsOf: #require(r.first.files.first)) == data)
  }
  /// The next connection may be there before the attempt has noticed that the last one is gone.
  @Test func continuesWhenTheNextLinkIsQuick() async throws {
    r.f.download(entry("a", 1000))
    let id = await r.asked().id
    r.deliver(.start(id: id, name: "a", size: 1000, offset: 0, stamp: "s1"))
    r.drop()
    r.connect(resumes: true)
    let again = await r.asked()
    r.send(again, bytes(1000), from: Int(again.offset ?? 0))
    await r.state(.finished)
    #expect(try Data(contentsOf: #require(r.first.files.first)) == bytes(1000))
  }
  @Test func startsOverWhenTheFileHasChanged() async throws {
    r.f.download(entry("a", 1000))
    let id = await r.asked().id
    r.deliver(.start(id: id, name: "a", size: 1000, offset: 0, stamp: "s1"))
    r.chunk(id, bytes(500, 3))
    r.drop()
    await r.state(.waiting)
    r.connect(resumes: true)
    r.send(await r.asked(), bytes(700), stamp: "s2")
    await r.state(.finished)
    #expect(try Data(contentsOf: #require(r.first.files.first)) == bytes(700))
    #expect(r.first.size == 700 && r.leftovers == 1)
  }
  @Test func refusesAnOffsetItDidNotAskFor() async {
    r.f.download(entry("a", 1000))
    let id = await r.asked().id
    r.deliver(.start(id: id, name: "a", size: 1000, offset: 0, stamp: "s1"))
    r.chunk(id, bytes(500))
    r.drop()
    await r.state(.waiting)
    r.connect(resumes: true)
    r.deliver(.start(id: await r.asked().id, name: "a", size: 1000, offset: 700, stamp: "s1"))
    await r.state(.failed)
    #expect(r.first.error == .io)
  }
  @Test func anOldHostMakesItFailAndTryAgainFromTheStart() async throws {
    r.connect(resumes: false)
    r.f.download(entry("a", 10))
    let id = await r.asked().id
    r.deliver(.start(id: id, name: "a", size: 10))
    r.chunk(id, bytes(5))
    r.drop()
    await r.state(.failed)
    #expect(r.first.error == .disconnected && r.first.canRetry)
    r.f.retry(r.first.id)
    #expect(r.first.state == .queued)
    r.connect(resumes: false)
    let again = await r.asked()
    #expect(again.offset == nil && again.stamp == nil)
    r.send(again, bytes(10), stamp: nil)
    await r.state(.finished)
    #expect(try Data(contentsOf: #require(r.first.files.first)) == bytes(10))
  }
  @Test func hostErrorsMoveOnToTheNext() async {
    r.f.download(entry("a", 10))
    r.f.download(entry("b", 10))
    r.deliver(.error(id: await r.asked().id, code: .notFound))
    await r.state(.failed, 1)
    #expect(r.list[1].error == .notFound)
    let b = await r.asked()
    r.deliver(.start(id: b.id, name: "b", size: 10))
    r.chunk(b.id, bytes(5))
    r.f.reset()
    #expect(r.list.isEmpty && r.ch.onText == nil)
    await r.until("clean folder") { r.leftovers == 0 }
  }
  @Test func namesCannotLeaveTheFolder() async throws {
    let cases = [
      "..\\..\\x.txt": "_.._x.txt", "/etc/passwd": "_etc_passwd", "..": "file", ".": "file", "...": "file", " a. ": "a", "a\u{0}b\n.txt": "ab.txt", "": "file",
      "照片 1.jpg": "照片 1.jpg", "gpj\u{202E}.exe": "gpj.exe", "C:x": "C_x",
    ]
    for (name, want) in cases { #expect(safeName(name) == want) }
    let long = safeName(String(repeating: "字", count: 1000) + ".jpeg")
    #expect(long.utf8.count <= 200 && long.hasSuffix("字.jpeg"))
    #expect(safeName(String(repeating: "e\u{301}", count: 500)).utf8.count <= 200)
    #expect(safeName("e" + String(repeating: "\u{301}", count: 1000)) == "file")
    r.f.download(entry("..\\..\\..\\evil.txt", 0))
    await r.serve(Data())
    await r.state(.finished)
    let url = try #require(r.first.files.first)
    #expect(url.standardizedFileURL.path.hasPrefix(r.dir.standardizedFileURL.path) && url.lastPathComponent == "_.._.._evil.txt")
  }
}

@MainActor @Suite struct FolderTests {
  let r = TransferRig()

  private func tree(_ entries: [TreeEntry], skipped: Int64 = 0, last: Bool = true) async {
    await r.until("tree request") { r.sent.contains { if case .tree = $0 { return true } else { return false } } }
    for case let .tree(req, _) in r.sent.suffix(1) { r.deliver(.tree(req: req, entries, last: last, skipped: skipped)) }
  }
  private func file(_ rel: String, _ size: Int64) -> TreeEntry { TreeEntry(rel: rel, path: "C:\\d\\\(rel)", size: size, dir: false) }

  @Test func copiesEverythingOneAfterTheOther() async throws {
    r.f.download(entry("相片", 0, .dir))
    await tree([TreeEntry(rel: "空", path: "C:\\相片\\空", size: 0, dir: true)], last: false)
    await tree([file("a.txt", 3), file("sub/c.txt", 5), file("sub/B\u{200E}.txt", 1), file("sub/B\u{200F}.txt", 1)], skipped: 2)
    let a = await r.asked()
    #expect(a.path == "C:\\d\\a.txt" && r.first.folder == .init(done: 0, total: 4, skipped: 2) && r.first.size == 10)
    r.send(a, bytes(3))
    await r.serve(bytes(5))
    // Names that become the same here do not cover each other.
    await r.serve(bytes(1))
    await r.serve(bytes(1))
    await r.state(.finished)
    #expect(r.first.done == 10 && r.first.folder?.done == 4)
    let out = try #require(r.first.files.first)
    #expect(r.first.files.count == 1 && out.lastPathComponent == "相片" && isFolder(out.appendingPathComponent("空")))
    #expect(try Data(contentsOf: out.appendingPathComponent("a.txt")).count == 3)
    #expect(try FileManager.default.contentsOfDirectory(atPath: out.appendingPathComponent("sub").path).sorted() == ["B (2).txt", "B.txt", "c.txt"])
    #expect(r.leftovers == 4)
    r.f.dismiss(r.first.id)
    #expect(!FileManager.default.fileExists(atPath: out.deletingLastPathComponent().path))
  }
  @Test func leavesOutWhatCannotBeRead() async {
    r.f.download(entry("d", 0, .dir))
    await tree([file("a", 3), file("b", 5)])
    r.deliver(.error(id: await r.asked().id, code: .denied))
    await r.serve(bytes(5))
    await r.state(.finished)
    #expect(r.first.folder == .init(done: 1, total: 2, skipped: 1))
  }
  @Test func failsWhenNothingCouldBeRead() async {
    r.f.download(entry("d", 0, .dir))
    await tree([file("a", 3)])
    r.deliver(.error(id: await r.asked().id, code: .denied))
    await r.state(.failed)
    #expect(r.first.error == .denied)
  }
  @Test func endsWhenThePermissionIsGone() async {
    r.f.download(entry("d", 0, .dir))
    await tree([file("a", 3), file("b", 5)])
    let ask = await r.asked()
    r.f.permitted = false
    r.deliver(.error(id: ask.id, code: .denied))
    await r.state(.failed)
    #expect(r.first.error == .denied)
  }
  @Test func goesOnInTheMiddleOfAFolder() async throws {
    let b = bytes(600_000, 3)
    r.f.download(entry("d", 0, .dir))
    await tree([file("a", 50_000), file("b", 600_000)])
    await r.serve(bytes(50_000))
    let id = await r.asked().id
    r.deliver(.start(id: id, name: "b", size: 600_000, offset: 0, stamp: "sb"))
    r.chunk(id, b.prefix(20_000))
    r.drop()
    await r.state(.waiting)
    r.connect(resumes: true)
    let again = await r.asked()
    #expect(again == .init(id: again.id, path: "C:\\d\\b", offset: 20_000, stamp: "sb"))
    r.send(again, b, from: 20_000, stamp: "sb")
    await r.state(.finished)
    #expect(try Data(contentsOf: #require(r.first.files.first).appendingPathComponent("b")) == b)
  }
  @Test func aLostLinkWhileListingWaits() async {
    r.f.download(entry("d", 0, .dir))
    await r.until("tree request") { !r.sent.isEmpty }
    r.drop()
    await r.state(.waiting)
    r.connect(resumes: true)
    await r.until("tree request") { !r.sent.isEmpty }
    if case .tree(let req, _)? = r.sent.first { r.deliver(.listError(req: req, code: .notFound)) }
    await r.state(.failed)
    #expect(r.first.error == .notFound)
  }
  @Test func refusesTooManyEntries() async {
    r.f.download(entry("d", 0, .dir))
    for n in 0..<5 { await tree((0..<4001).map { file("\(n)-\($0)", 0) }, last: false) }
    await r.state(.failed)
    #expect(r.first.error == .tooLarge)
  }

  @Test func uploadsAFolderInOneBatch() async throws {
    let folder = r.dir.appendingPathComponent("相片")
    try FileManager.default.createDirectory(at: folder.appendingPathComponent("空"), withIntermediateDirectories: true)
    try bytes(600_000).write(to: folder.appendingPathComponent("0 big"))
    for n in 0..<20 { try bytes(n * 100, n + 1).write(to: folder.appendingPathComponent("\(n)")) }
    r.f.upload([UploadItem(url: folder)], to: "D:\\")
    // Its name must be settled before anything goes into it.
    await r.until("mkdir") { !r.sent.isEmpty }
    await r.clock.settle()
    guard case let .mkdir(req, rel, batch, dir, clip)? = r.sent.first else { return #expect(Bool(false)) }
    #expect(r.sent.count == 1 && rel == "相片" && dir == "D:\\" && clip == nil)
    r.deliver(.made(req: req))
    var most = 0, order: [String] = [], open: [UInt32] = []
    while order.count < 21 {
      await r.until("next uploads") { !r.fresh().isEmpty || r.sent.contains { if case .uploadEnd(let id) = $0 { return open.contains(id) } else { return false } } }
      for m in r.fresh(take: true) {
        if case let .mkdir(req, rel, b, _, _) = m {
          #expect(rel == "相片/空" && b == batch)
          r.deliver(.made(req: req))
        }
        guard case let .upload(u) = m else { continue }
        #expect(u.batch == batch && u.dir == "D:\\" && u.key != nil)
        order.append(u.rel ?? "")
        open.append(u.id)
        most = max(most, open.count)
        r.deliver(.uploadReady(id: u.id))
      }
      for case .uploadEnd(let id) in r.sent where open.contains(id) {
        open.removeAll { $0 == id }
        r.deliver(.uploadDone(id: id, path: "D:\\"))
      }
    }
    #expect(most > 1 && most <= TransferCenter.atOnce && order.last == "相片/0 big")
    for id in open {
      await r.until("upload-end") { r.sent.contains(.uploadEnd(id: id)) }
      r.deliver(.uploadDone(id: id, path: "D:\\"))
    }
    await r.state(.finished)
    #expect(r.first.folder == .init(done: 21, total: 21) && r.first.done == r.first.size)
    #expect(r.received.values.map(\.count).reduce(0, +) == Int(r.first.size))
  }

  // MARK: many files

  private let count = 40
  /// Small files, and a large one before them.
  private func many() async {
    r.f.download(entry("d", 0, .dir))
    await tree([file("0 big", 900_000)] + (0..<count).map { file("\($0).txt", Int64($0 * 100)) })
  }
  private func contents(_ path: String) -> Data {
    let name = path.split(separator: "\\").last ?? ""
    return name == "0 big" ? bytes(900_000) : bytes((Int(name.dropLast(4)) ?? 0) * 100, 3)
  }
  /// Answers whatever is asked until the transfer has this state.
  private func serveAll(until state: Transfer.State = .finished, _ answer: (TransferRig.Ask) -> Bool = { _ in true }) async {
    await r.until("\(state)") {
      for ask in r.asks() where answer(ask) { r.send(ask, contents(ask.path), from: Int(ask.offset ?? 0)) }
      return r.first.state == state
    }
  }
  private func whole() throws {
    #expect(r.first.done == r.first.size && r.first.folder == .init(done: count + 1, total: count + 1))
    let out = try #require(r.first.files.first)
    #expect(try Data(contentsOf: out.appendingPathComponent("0 big")) == contents("0 big"))
    for n in 0..<count { #expect(try Data(contentsOf: out.appendingPathComponent("\(n).txt")) == contents("\(n).txt")) }
  }

  @Test func fetchesEightAtATimeAndTheLargeOneLast() async throws {
    await many()
    await r.until("requests") { r.sent.count == 1 + TransferCenter.atOnce }
    await r.clock.settle()
    let asks = r.asks()
    #expect(asks.count == TransferCenter.atOnce)
    // One more for each that is through.
    r.send(asks[3], contents(asks[3].path))
    await r.until("next") { r.sent.count == 2 + TransferCenter.atOnce }
    await r.clock.settle()
    let next = r.asks()
    #expect(next.count == 1)
    var last = ""
    for ask in asks.enumerated().filter({ $0.offset != 3 }).map(\.element) + next { r.send(ask, contents(ask.path)) }
    await serveAll { last = $0.path; return true }
    #expect(last == "C:\\d\\0 big")
    try whole()
  }
  @Test func goesOnWithWhatIsMissingAfterACutAmongThem() async throws {
    await many()
    var served = 0
    await r.until("half") {
      for ask in r.asks() {
        if served < 20 { r.send(ask, contents(ask.path)) } else { r.deliver(.start(id: ask.id, name: "x", size: Int64(contents(ask.path).count))) }
        served += 1
      }
      return served >= 27 && r.first.folder?.done == 20
    }
    r.drop()
    await r.state(.waiting)
    r.connect(resumes: true)
    var again: [String] = []
    await serveAll { again.append($0.path); return true }
    #expect(again.count == count + 1 - 20)
    try whole()
  }
  @Test func aFileThatHasGrownWaitsForTheLargeOnes() async throws {
    await many()
    let grown = bytes(700_000, 5)
    var asked = 0, order: [String] = []
    await r.until("finished") {
      for ask in r.asks() {
        order.append(ask.path)
        let is7 = ask.path.hasSuffix("\\7.txt")
        if is7 { asked += 1 }
        if is7, asked == 1 {
          r.deliver(.start(id: ask.id, name: "7.txt", size: Int64(grown.count)))
        } else { r.send(ask, is7 ? grown : contents(ask.path)) }
      }
      return r.first.state == .finished
    }
    #expect(asked == 2 && order.suffix(2) == ["C:\\d\\0 big", "C:\\d\\7.txt"])
    #expect(r.first.folder == .init(done: count + 1, total: count + 1) && r.first.done == r.first.size)
    #expect(try Data(contentsOf: #require(r.first.files.first).appendingPathComponent("7.txt")) == grown)
  }
  @Test func aFullDiskEndsAllOfThemAndCanBeTriedAgain() async throws {
    await many()
    await serveAll(until: .failed) { ask in
      if r.first.folder?.done ?? 0 >= 5 { r.f.freeSpace = { _ in 0 } }
      return true
    }
    #expect(r.first.error == .tooLarge && r.first.canRetry)
    let n = r.sent.count
    await r.clock.settle()
    #expect(r.sent.count == n && r.asks().isEmpty)
    r.f.freeSpace = { _ in nil }
    r.f.retry(r.first.id)
    await serveAll()
    try whole()
  }
  @Test func aDiskThatRefusesEndsAllOfThem() async throws {
    await many()
    let home = r.dir.appendingPathComponent("in")
    await serveAll(until: .failed) { _ in
      if r.first.folder?.done ?? 0 >= 5, let vault = try? FileManager.default.contentsOfDirectory(at: home, includingPropertiesForKeys: nil).first(where: isFolder) {
        try? FileManager.default.removeItem(at: vault)
        try? Data().write(to: vault)
      }
      return true
    }
    #expect(r.first.error == .unwritable && r.first.canRetry)
    r.f.dismiss(r.first.id)
    await r.until("clean folder") { r.leftovers == 0 }
  }
  @Test func cancellingEndsAllOfThem() async {
    await many()
    await r.until("requests") { r.sent.count == 1 + TransferCenter.atOnce }
    let asks = r.asks()
    r.f.cancel(r.first.id)
    #expect(Set(r.sent.suffix(TransferCenter.atOnce).compactMap { if case .cancel(let id) = $0 { return id } else { return nil } } as [UInt32]) == Set(asks.map(\.id)))
    let n = r.sent.count
    for ask in asks { r.send(ask, contents(ask.path)) }
    await r.until("clean folder") { r.leftovers == 0 }
    #expect(r.sent.count == n && r.first.error == .cancelled)
  }
}

@Suite struct PaceTests {
  @Test func letsABurstGoAndThenKeepsTheRate() {
    var pace = Pace(at: 0)
    var now = 0.0, sent = 0
    for _ in 0..<4 {
      #expect(pace.take(Limits.fileChunkBytes, at: now) == 0)
      sent += Limits.fileChunkBytes
    }
    #expect(pace.take(Limits.fileChunkBytes, at: now) > 0)
    while now < 1000 {
      let wait = pace.take(Limits.fileChunkBytes, at: now)
      if wait == 0 { sent += Limits.fileChunkBytes } else { now += wait }
    }
    #expect(abs(Double(sent) / 32_000_000 - 1) < 0.02)
    // A pause does not add up.
    now += 60_000
    var burst = 0
    while pace.take(Limits.fileChunkBytes, at: now) == 0 { burst += Limits.fileChunkBytes }
    #expect(burst <= 128 * 1024 + Limits.fileChunkBytes)
  }
}

@MainActor @Suite struct UploadTests {
  let r = TransferRig()

  @Test func waitsForReadyRespectsTheHighWaterMarkAndFinishes() async {
    let data = bytes(3 * 1024 * 1024 + 5)
    var log: [String] = []
    r.f.beginAccess = { log.append("begin " + $0.lastPathComponent); return true }
    r.f.endAccess = { log.append("end " + $0.lastPathComponent) }
    r.f.upload([r.file("照片.jpg", data)], to: "C:\\x")
    let up = await r.upload()
    #expect(up == .init(id: up.id, name: "照片.jpg", size: Int64(data.count), dir: "C:\\x", key: up.key) && up.key != nil)
    try? await Task.sleep(nanoseconds: 20_000_000)
    #expect(r.received.isEmpty)
    r.deliver(.uploadReady(id: up.id))
    await r.until("upload-end") { r.sent.last == .uploadEnd(id: up.id) }
    #expect(r.peak <= UInt64(Limits.fileBufferHigh + Limits.fileChunkBytes + 4))
    #expect(r.received[up.id] == data)
    #expect(log == ["begin 照片.jpg"] && r.first.state == .active)
    r.deliver(.uploadDone(id: up.id, path: "C:\\x\\照片.jpg"))
    await r.state(.finished)
    #expect(r.first.done == Int64(data.count))
    #expect(log == ["begin 照片.jpg", "end 照片.jpg"])
  }
  @Test func continuesWhereTheHostHasIt() async {
    let data = bytes(500_000)
    r.hold = true
    r.f.upload([r.file("a", data)], to: "")
    let up = await r.upload()
    r.drop()
    await r.state(.waiting)
    r.connect(resumes: true)
    let again = await r.upload()
    #expect(up.key != nil && up.key == again.key)
    r.deliver(.uploadReady(id: again.id, offset: 123_456))
    await r.until("upload-end") { r.sent.last == .uploadEnd(id: again.id) }
    #expect(r.received[again.id] == data.dropFirst(123_456))
  }
  @Test func stopsWhenCancelled() async {
    r.hold = true
    r.f.upload([r.file("a", bytes(3 * 1024 * 1024)), r.file("b", bytes(3))], to: "")
    let a = await r.upload()
    #expect(a.name == "a" && a.dir == nil && r.sent.count == 1)
    r.deliver(.uploadReady(id: a.id))
    await r.until("full buffer") { r.ch.bufferedAmount > UInt64(Limits.fileBufferHigh) }
    // Nothing drains, so it has to stay there.
    try? await Task.sleep(nanoseconds: 100_000_000)
    #expect(r.ch.bufferedAmount <= UInt64(Limits.fileBufferHigh + Limits.fileChunkBytes + 4))
    r.f.cancel(r.list[1].id)
    let n = r.received[a.id]?.count
    try? await Task.sleep(nanoseconds: 50_000_000)
    await r.clock.advance(600)
    #expect(r.received[a.id]?.count == n)
    let b = await r.upload()
    #expect(b.name == "b" && r.sent.contains(.cancel(id: a.id)) && r.list[1].error == .cancelled)
    r.ch.bufferedAmount = 0
    r.deliver(.uploadReady(id: b.id))
    await r.until("second upload") { r.sent.last == .uploadEnd(id: b.id) }
    #expect(r.received[b.id] == bytes(3))
  }
  @Test func keepsGoingWhenNoDrainIsReported() async {
    r.hold = true
    r.f.upload([r.file("a", bytes(1_300_000))], to: "")
    let id = await r.upload().id
    r.deliver(.uploadReady(id: id))
    await r.until("full buffer") { r.ch.bufferedAmount > UInt64(Limits.fileBufferHigh) }
    r.ch.bufferedAmount = 0
    try? await Task.sleep(nanoseconds: 5_000_000)
    await r.clock.advance(501)
    await r.until("upload-end") { r.sent.last == .uploadEnd(id: id) }
    #expect(r.received[id]?.count == 1_300_000)
  }
  @Test func deletesTemporaryFilesWhenItIsOver() async {
    let item = r.file("a", bytes(10))
    r.f.upload([UploadItem(url: item.url, name: "改名.txt", temporary: true)], to: "")
    #expect(r.first.name == "改名.txt")
    _ = await r.upload()
    r.drop()
    await r.state(.waiting)
    #expect(FileManager.default.fileExists(atPath: item.url.path))
    r.f.cancel(r.first.id)
    #expect(r.first.error == .cancelled)
    await r.until("deleted") { !FileManager.default.fileExists(atPath: item.url.path) }
  }
  @Test func reportsUnreadableAndShrunkFiles() async throws {
    r.f.upload([UploadItem(url: r.dir.appendingPathComponent("missing"))], to: "")
    await r.state(.failed)
    #expect(r.first.error == .unreadable && r.sent.isEmpty)
    let item = r.file("shrinks", bytes(1000))
    r.f.upload([item], to: "")
    let id = await r.upload().id
    try bytes(10).write(to: item.url)
    r.deliver(.uploadReady(id: id))
    await r.state(.failed)
    #expect(r.first.error == .unreadable && r.sent.last == .cancel(id: id))
  }
  @Test func sendsAnEmptyFileBesideADownload() async {
    r.f.upload([r.file("empty", Data())], to: "")
    r.f.download(entry("b", 3))
    _ = await r.asked()
    let id = await r.upload().id
    r.deliver(.uploadReady(id: id))
    await r.until("upload-end") { r.sent.last == .uploadEnd(id: id) }
  }
}

@MainActor @Suite struct OrderTests {
  let r = TransferRig()

  @Test func channelMayOpenBeforeTheWelcome() async {
    r.drop()
    r.newChannel()
    r.f.attach(r.ch)
    r.f.download(entry("a.bin", 1))
    await r.clock.settle()
    #expect(r.first.state == .queued && r.sent.isEmpty)
    r.f.resume(true)
    await r.serve(bytes(1))
    await r.state(.finished)
  }
  @Test func channelMayOpenAfterTheWelcome() async {
    r.drop()
    r.newChannel()
    r.f.resume(true)
    r.f.download(entry("a.bin", 1))
    await r.clock.settle()
    #expect(r.first.state == .queued && r.sent.isEmpty)
    r.f.attach(r.ch)
    await r.serve(bytes(1))
    await r.state(.finished)
  }
  /// Whether the connection was cut or the channel closed by itself.
  @Test(arguments: [true, false]) func nothingStartsBeforeTheNextWelcome(cut: Bool) async {
    r.f.download(entry("a.bin", 1))
    _ = await r.asked()
    if cut { r.f.detach() } else { r.drop() }
    await r.state(.waiting)
    r.f.download(entry("b.bin", 1))
    r.newChannel()
    r.f.attach(r.ch)
    await r.clock.settle()
    #expect(r.sent.isEmpty && !r.list.contains { $0.state == .active })
    r.f.resume(true)
    #expect(await r.asked().path == entry("a.bin", 1).path)
  }
  @Test func folderIsListedOnceTheChannelIsThere() {
    r.f.detach()
    r.f.list("C:\\")
    #expect(r.f.state.listError == .disconnected && !r.f.state.loading)
    r.newChannel()
    r.f.resume(true)
    r.f.list("D:\\")
    r.f.list("E:\\")
    #expect(r.f.state.loading && r.f.state.listError == nil)
    r.f.attach(r.ch)
    let asked = r.sent.compactMap { if case .list(_, let path) = $0 { return path } else { return nil } } as [String]
    #expect(asked == ["E:\\"] && r.f.state.loading && r.f.state.listError == nil)
  }
}

@MainActor @Suite struct ListingTests {
  @Test func passesATruncatedListingOnAndDropsOldReplies() {
    let r = TransferRig()
    r.f.list("C:\\")
    r.f.list("D:\\")
    let reqs = r.sent.compactMap { if case .list(let req, _) = $0 { return req } else { return nil } } as [UInt32]
    #expect(r.f.state.loading && reqs.count == 2)
    r.deliver(.listing(req: reqs[1], path: "D:\\", parent: "", entries: [entry("a", 1)], truncated: true))
    r.deliver(.listing(req: reqs[0], path: "C:\\", parent: "", entries: [], truncated: false))
    #expect(r.f.state.listing == Listing(path: "D:\\", parent: "", entries: [entry("a", 1)], truncated: true))
    #expect(!r.f.state.loading)
    r.f.list("E:\\")
    r.deliver(.listError(req: reqs[1] + 1, code: .denied))
    #expect(r.f.state.listError == .denied && r.f.state.listing?.path == "D:\\")
    r.ch.isOpen = false
    r.f.list("")
    #expect(r.f.state.listError == .disconnected && !r.f.state.loading)
  }
}

@MainActor private final class Seen: SessionPlatform {
  var arrived: [ClipState.Offered] = []
  var prints: [(offer: Offer, files: [URL])] = []
  func record(_ peer: any PeerLink, width: Int, height: Int, sound: Bool, failed: @escaping @MainActor () -> Void) async throws -> any Recording { throw CancellationError() }
  func clipArrived(_ offer: ClipState.Offered) { arrived.append(offer) }
  func printArrived(_ offer: Offer, _ files: [URL]) { prints.append((offer, files)) }
}

@MainActor @Suite struct ClipTests {
  let r = SessionRig()
  private let seen = Seen()

  private func offer(_ kind: OfferKind, _ size: Int64) -> Offer {
    Offer(id: DeskCrypto.randomToken(12), kind: kind, name: "x.png", size: size, items: [.init(rel: "x.png", size: size, dir: false)])
  }
  private func start() async -> FakePeer {
    r.c.platform = seen
    return await r.connected(token: DeskCrypto.randomToken(), features: Set(Feature.allCases))
  }
  private func messages(_ pc: FakePeer) -> [FileFromClient] { pc.file.texts.compactMap { FileFromClient.parse($0) } }
  private func serve(_ pc: FakePeer, _ data: Data, from offset: Int = 0) async {
    let before = messages(pc).filter { if case .cancel = $0 { return true } else { return false } }.count
    await r.until("request") { messages(pc).count > before && { if case .download? = messages(pc).last { return true } else { return false } }() }
    guard case .download(let id, _, _, _, _)? = messages(pc).last else { return }
    pc.file.onText?(FileFromHost.start(id: id, name: "x", size: Int64(data.count), offset: Int64(offset), stamp: "s").encode())
    pc.file.onData?(FileChunk.encode(id: id, data.dropFirst(offset)))
    pc.file.onText?(FileFromHost.end(id: id).encode())
  }

  @Test func picturesComeByThemselves() async throws {
    let pc = await start(), o = offer(.image, 5)
    pc.control.deliver(.offer(o))
    #expect(r.c.state.clip.offer?.step == .coming)
    await serve(pc, bytes(5))
    await r.until("picture") { !seen.arrived.isEmpty }
    #expect(seen.arrived.count == 1 && seen.arrived[0].step == .ready)
    #expect(try Data(contentsOf: #require(seen.arrived[0].files.first)) == bytes(5))
    if case let .download(_, _, _, _, part)? = messages(pc).first { #expect(part == OfferPart(id: o.id, index: 0)) }
    // It is not shown among the files.
    #expect(r.c.transfers.state.transfers.allSatisfy { $0.purpose == .clip } && !r.c.transfers.busy)
    pc.control.deliver(.offerGone(id: o.id))
    #expect(r.c.state.clip.offer?.step == .ready)
    pc.control.deliver(.clipboard("text"))
    #expect(r.c.state.clip.offer == nil && r.c.transfers.state.transfers.isEmpty)
  }
  @Test func whatIsLargeWaitsForTheUser() async {
    let pc = await start()
    pc.control.deliver(.offer(offer(.image, Limits.autoClipBytes + 1)))
    #expect(seen.arrived.last?.step == .there)
    pc.control.deliver(.offer(offer(.files, Limits.autoClipBytes + 1)))
    await r.run()
    #expect(pc.file.texts.isEmpty && seen.arrived.count == 2)
    r.c.clip.fetch()
    await serve(pc, bytes(5))
    await r.until("files") { r.c.state.clip.offer?.step == .ready }
    r.store.setPrefs { $0.autoPictures = false }
    pc.control.deliver(.offer(offer(.image, 5)))
    #expect(r.c.state.clip.offer?.step == .there)
    r.c.clip.fetch()
    await r.until("request") { messages(pc).count == 2 }
    if case .download(let id, _, _, _, _)? = messages(pc).last { pc.file.onText?(FileFromHost.error(id: id, code: .notFound).encode()) }
    await r.until("failure") { seen.arrived.last?.step == .failed }
  }
  @Test func nothingLargeComesWithoutAsking() async {
    let pc = await start()
    var lie = offer(.image, 5)
    lie.items[0].size = Limits.autoClipBytes + 1
    pc.control.deliver(.offer(lie))
    await r.until("refusal") { seen.arrived.last?.step == .failed }
    #expect(messages(pc).isEmpty)
    pc.control.deliver(.offer(offer(.image, 5)))
    await r.until("request") { messages(pc).count == 1 }
    guard case .download(let id, _, _, _, _)? = messages(pc).last else { return }
    pc.file.onText?(FileFromHost.start(id: id, name: "x", size: Limits.autoClipBytes + 1, offset: 0, stamp: "s").encode())
    await r.until("second refusal") { seen.arrived.count == 2 }
    #expect(seen.arrived.last?.step == .failed && messages(pc).last == .cancel(id: id))
    #expect(r.c.transfers.state.transfers.first?.error == .tooLarge)
    pc.control.deliver(.offer(offer(.print, ClipLink.maxPrintBytes + 1)))
    await r.until("third refusal") { r.c.transfers.state.transfers.first.map { $0.purpose == .print && $0.error == .tooLarge } == true }
    #expect(messages(pc).count == 2 && seen.prints.isEmpty)
  }
  @Test func aPrintedDocumentOutlivesTheConnection() async throws {
    let pc = await start()
    pc.control.deliver(.offer(offer(.print, 5)))
    await serve(pc, bytes(5))
    await r.until("document") { !seen.prints.isEmpty }
    r.c.disconnect()
    await r.run()
    #expect(try Data(contentsOf: #require(seen.prints[0].files.first)) == bytes(5))
  }
  @Test func printsOnceEvenWhenOfferedAgain() async {
    let pc = await start(), o = offer(.print, 5)
    pc.control.deliver(.offer(o))
    pc.control.deliver(.offer(o))
    await serve(pc, bytes(5))
    await r.until("document") { !seen.prints.isEmpty }
    #expect(seen.prints.count == 1 && seen.prints[0].offer == o && messages(pc).count == 1 && r.c.state.clip.offer == nil)
    r.c.toast("列印", stay: true, key: SessionController.printKey(o.id))
    pc.control.deliver(.offerGone(id: o.id))
    #expect(r.c.state.toasts.isEmpty)
  }

  private func item(_ name: String) -> UploadItem {
    let url = FileManager.default.temporaryDirectory.appendingPathComponent("jrydesk-\(UUID().uuidString).txt")
    try! bytes(3).write(to: url)
    return UploadItem(url: url, name: name, temporary: true)
  }
  @Test func putsFilesOnTheClipboardOfThePC() async {
    let pc = await start(), c = r.c
    let file = item("a.txt")
    let done = Task { await c.clip.put(.files, name: "a.txt", [file]) }
    await r.until("upload") { !messages(pc).isEmpty }
    #expect(c.state.clip.sending?.name == "a.txt")
    guard case .upload(let up)? = messages(pc).first, let clip = up.clip else {
      Issue.record("no upload")
      return
    }
    #expect(up.batch == nil && up.name == "a.txt")
    pc.file.onText?(FileFromHost.uploadReady(id: up.id).encode())
    await r.until("upload-end") { messages(pc).last == .uploadEnd(id: up.id) }
    let set = ControlFromClient.clipSet(id: clip, kind: .files)
    #expect(!pc.control.control.contains(set))
    pc.file.onText?(FileFromHost.uploadDone(id: up.id, path: "x").encode())
    await r.until("clip-set") { pc.control.control.last == set }
    pc.control.deliver(.clipDone(id: "otherother", ok: false))
    await r.run()
    #expect(c.state.clip.sending != nil)
    pc.control.deliver(.clipDone(id: clip, ok: true))
    #expect(await done.value == true)
    #expect(c.state.clip.sending == nil && c.transfers.state.transfers.isEmpty)
  }
  @Test func aSecondPictureReplacesTheFirstAndALostLinkEndsIt() async {
    let pc = await start(), c = r.c
    let (a, b) = (item("1.png"), item("2.png"))
    let one = Task { await c.clip.put(.image, name: "1", [a]) }
    await r.until("first") { c.state.clip.sending?.name == "1" }
    let two = Task { await c.clip.put(.image, name: "2", [b]) }
    #expect(await one.value == nil)
    await r.until("second") { messages(pc).contains { if case .upload(let u) = $0 { return u.name == "2.png" } else { return false } } }
    pc.onState?(.failed)
    #expect(await two.value == nil)
    #expect(c.state.clip.sending == nil)
  }
  @Test func transfersGoOnAfterReconnecting() async throws {
    let pc = await start(), data = bytes(5000)
    r.c.transfers.download(entry("a", 5000))
    await r.until("request") { messages(pc).count == 1 }
    guard case .download(let id, _, _, _, _)? = messages(pc).first else { return }
    pc.file.onText?(FileFromHost.start(id: id, name: "a", size: 5000, offset: 0, stamp: "s").encode())
    pc.file.onData?(FileChunk.encode(id: id, data.prefix(2000)))
    pc.onState?(.failed)
    await r.until("waiting") { r.c.transfers.state.transfers.first?.state == .waiting }
    let next = await r.peer(2)
    next.open(features: Set(Feature.allCases))
    await r.until("request") { messages(next).count == 1 }
    if case let .download(_, _, offset, _, _)? = messages(next).first { #expect(offset == 2000) }
    await serve(next, data, from: 2000)
    await r.until("finished") { r.c.transfers.state.transfers.first?.state == .finished }
    #expect(try Data(contentsOf: #require(r.c.transfers.state.transfers.first?.files.first)) == data)
    // Another computer has nothing to do with them.
    r.c.connect(server: r.server, hostId: "987654321", password: nil)
    #expect(r.c.transfers.state.transfers.isEmpty)
  }
}
