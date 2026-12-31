import Foundation

public struct Transfer: Equatable, Identifiable, Sendable {
  public enum Kind: Sendable { case download, upload }
  /// Clipboard and print jobs are shown where they belong, not in the list of files.
  public enum Purpose: Sendable { case files, clip, print }
  /// waiting: the link is lost; goes on by itself.
  public enum State: Sendable { case queued, active, waiting, finished, failed }
  public struct Folder: Equatable, Sendable {
    public var done: Int
    /// 0 until the contents are known.
    public var total: Int
    public var skipped: Int64
    public init(done: Int = 0, total: Int = 0, skipped: Int64 = 0) {
      self.done = done
      self.total = total
      self.skipped = skipped
    }
  }
  public var id: UInt32
  public var kind: Kind
  public var purpose: Purpose
  public var name: String
  public var size: Int64
  public var done: Int64
  public var state: State
  public var folder: Folder?
  public var error: TransferError?
  /// What failed can be tried again.
  public var canRetry: Bool
  /// What came of a finished download: files or folders, private to the app until the transfer is dismissed.
  public var files: [URL]
  public init(id: UInt32, kind: Kind, purpose: Purpose = .files, name: String, size: Int64, done: Int64 = 0, state: State = .queued,
              folder: Folder? = nil, error: TransferError? = nil, canRetry: Bool = false, files: [URL] = []) {
    self.id = id
    self.kind = kind
    self.purpose = purpose
    self.name = name
    self.size = size
    self.done = done
    self.state = state
    self.folder = folder
    self.error = error
    self.canRetry = canRetry
    self.files = files
  }
  public var running: Bool { state != .finished && state != .failed }
}

public struct Listing: Equatable, Sendable {
  public var path: String
  public var parent: String?
  public var entries: [FileEntry]
  /// The folder holds more than the host was willing to list.
  public var truncated: Bool
  public init(path: String, parent: String?, entries: [FileEntry], truncated: Bool) {
    self.path = path
    self.parent = parent
    self.entries = entries
    self.truncated = truncated
  }
}

public struct FilesState: Equatable, Sendable {
  public var listing: Listing?
  public var loading = false
  public var listError: TransferError?
  /// Newest first.
  public var transfers: [Transfer] = []
  public init() {}
}

/// A file or a folder of this phone.
public struct UploadItem: Sendable {
  public var url: URL
  public var name: String?
  public var temporary: Bool
  /// - Parameter temporary: Core deletes it when the upload is over.
  public init(url: URL, name: String? = nil, temporary: Bool = false) {
    self.url = url
    self.name = name
    self.temporary = temporary
  }
}

/// File browsing and transfers over the `file` channel. One transfer at a time in each direction, and the clipboard
/// beside them. Only small files of a folder are in memory as a whole; all others go straight from and to disk.
@MainActor public final class TransferCenter {
  static let readBytes = 8 * Limits.fileChunkBytes
  /// Downloads must leave this much of the phone's storage free.
  static let reserveBytes: Int64 = 100 * 1024 * 1024
  static let progressMs = 150.0
  static let drainMs = 500.0
  /// Files of a folder up to this size move several at a time: each needs one or two round trips, however small it is.
  static let smallBytes: Int64 = 256 * 1024
  static let atOnce = 8
  /// These concern one file; the rest of a folder may still be fine.
  private static let oneFile: Set<TransferError> = [.denied, .notFound, .io, .unreadable, .sizeMismatch]

  private struct Failure: Error { let code: TransferError }
  /// A file is no longer as small as it was in the listing.
  private struct Grown: Error {}
  private enum Incoming: Sendable { case message(FileFromHost), chunk(Data) }
  private struct Lane: Hashable {
    let kind: Transfer.Kind
    let files: Bool
  }

  @MainActor private final class Part {
    let rel: String
    var size: Int64
    let dir: Bool
    let path: String
    let offer: OfferPart?
    let source: URL?
    /// Lets the host find what it has of this file.
    let key: String?
    /// Finished, or given up.
    var through = false
    /// Bytes that count as progress.
    var got: Int64 = 0
    init(rel: String, size: Int64, dir: Bool, path: String = "", offer: OfferPart? = nil, source: URL? = nil, key: String? = nil) {
      self.rel = rel
      self.size = size
      self.dir = dir
      self.path = path
      self.offer = offer
      self.source = source
      self.key = key
    }
  }
  private struct Upload {
    var dir: String?
    var batch: String?
    var clip: String?
    var items: [UploadItem]
    /// Those for which endAccess is owed.
    var accessed: [URL]
  }

  @MainActor private final class Work {
    var shown: Transfer
    /// nil until the contents of the folder have been read.
    var parts: [Part]?
    let tree: String?
    var upload: Upload?
    let vault: Vault?
    /// More than this ends it: nobody was asked.
    let limit: Int64?
    let result = Answer<[URL]?>()
    /// Files that could not be copied.
    var missed = 0
    var started = false
    var over = false
    var job: Task<Void, Never>?
    /// What is on the wire, files by their id.
    var wires: Set<UInt32> = []
    var talks: [Inbox<Incoming>] = []
    /// The sum of what the parts have got.
    var done: Int64 = 0
    init(_ shown: Transfer, parts: [Part]?, tree: String? = nil, upload: Upload? = nil, vault: Vault? = nil, limit: Int64? = nil) {
      self.shown = shown
      self.parts = parts
      self.tree = tree
      self.upload = upload
      self.vault = vault
      self.limit = limit
    }
    var lane: Lane { Lane(kind: shown.kind, files: shown.purpose == .files) }
  }

  @MainActor struct Ticket {
    let id: UInt32
    fileprivate let answer: Answer<[URL]?>
    /// nil when it failed for good or was cancelled.
    var result: [URL]? { get async { await answer.get() } }
  }

  public private(set) var state = FilesState()
  public var onChange: ((FilesState) -> Void)?
  /// Called for every upload URL before it is read, e.g. startAccessingSecurityScopedResource().
  public var beginAccess: ((URL) -> Bool)?
  /// Called once when that upload is over, only if beginAccess returned true.
  public var endAccess: ((URL) -> Void)?
  var freeSpace: (URL) -> Int64? = { url in
    (try? FileManager.default.attributesOfFileSystem(forPath: url.path))?[.systemFreeSize].flatMap { ($0 as? NSNumber)?.int64Value }
  }

  /// Whether the PC still lets this device have files; otherwise a folder ends at the first refusal.
  var permitted = true
  private let directory: URL
  private let clock: any CoreScheduler
  private var channel: (any DataChannel)?
  private var resumes = false
  private var ready = false
  /// Everything that is not finished, including what can be tried again. Oldest first.
  private var works: [Work] = []
  private var wires: [UInt32: Inbox<Incoming>] = [:]
  private var requests: [UInt32: Inbox<Incoming>] = [:]
  private var nextId = UInt32.random(in: 0...(.max / 2))
  private var listReq: UInt32?
  /// Asked for before the channel had opened.
  private var listLater: String?
  private var ticker: (any ScheduledJob)?
  private var drainWaiters: [CheckedContinuation<Void, Never>] = []
  private var pace: Pace

  public init(directory: URL? = nil, scheduler: (any CoreScheduler)? = nil) {
    self.directory = directory ?? FileManager.default.temporaryDirectory.appendingPathComponent("JRYDeskDownloads", isDirectory: true)
    clock = scheduler ?? SystemScheduler()
    pace = Pace(at: clock.uptime)
  }

  /// Deletes downloads that an earlier run of the app left behind. Call once at launch.
  public func removeLeftovers() {
    guard state.transfers.isEmpty else { return }
    try? FileManager.default.removeItem(at: directory)
  }

  /// Something is on its way that the user would miss.
  public var busy: Bool { state.transfers.contains { $0.purpose == .files && $0.running } }

  // MARK: - connection

  /// The channel often opens only after the PC has said what it can do.
  func attach(_ ch: any DataChannel) {
    let known = ready, folder = listLater
    detach()
    ready = known
    channel = ch
    ch.onText = { [weak self, weak ch] in
      if let self, self.channel === ch { self.onMessage($0) }
    }
    ch.onData = { [weak self, weak ch] in
      if let self, self.channel === ch, let c = FileChunk.decode($0) { self.wires[c.id]?.put(.chunk(c.data)) }
    }
    ch.onDrain = { [weak self, weak ch] in
      if let self, let ch, self.channel === ch, ch.bufferedAmount <= UInt64(Limits.fileBufferLow) { self.wakeUploads() }
    }
    ch.onClose = { [weak self, weak ch] in
      if let self, self.channel === ch { self.detach() }
    }
    if let folder { list(folder) }
    pump()
  }

  /// The PC has said what it can do: transfers that waited go on.
  func resume(_ resumes: Bool) {
    self.resumes = resumes
    ready = true
    for w in works where w.shown.state == .waiting { show(w) { $0.state = .queued } }
    pump()
  }

  /// The connection is gone. What can be continued waits for the next one.
  func detach() {
    let ch = channel
    channel = nil
    ready = false
    listLater = nil
    ch?.onText = nil
    ch?.onData = nil
    ch?.onDrain = nil
    ch?.onClose = nil
    let open = Array(wires.values) + Array(requests.values)
    wires = [:]
    requests = [:]
    for inbox in open { inbox.close(Failure(code: .disconnected)) }
    wakeUploads()
    if state.loading {
      patch { s in
        s.loading = false
        s.listError = .disconnected
      }
    }
  }

  /// Another computer: nothing of this one can go on.
  func reset() {
    detach()
    for w in works { end(w, .cancelled) }
    // A printed document waits for the user, also after the connection.
    for t in state.transfers where t.purpose != .print { deleteFiles(t) }
    patch { $0 = FilesState() }
  }

  // MARK: - actions

  /// "" lists drives and common folders.
  public func list(_ path: String) {
    let req = newId()
    listReq = req
    listLater = ready && channel == nil ? path : nil
    let sent = listLater != nil || send(.list(req: req, path: path))
    patch { s in
      s.loading = sent
      s.listError = sent ? nil : .disconnected
    }
  }

  /// A file, or a folder with everything in it.
  public func download(_ entry: FileEntry) {
    let folder = entry.kind != .file
    let t = Transfer(id: newId(), kind: .download, name: entry.name, size: folder ? 0 : entry.size, folder: folder ? .init() : nil)
    _ = start(Work(t, parts: folder ? nil : [Part(rel: entry.name, size: entry.size, dir: false, path: entry.path)],
                   tree: folder ? entry.path : nil, vault: Vault(in: directory, inside: folder ? entry.name : nil)))
  }

  /// `limit`: for what comes without asking. The PC may send more than it has announced.
  func fetch(_ offer: Offer, _ purpose: Transfer.Purpose, limit: Int64? = nil) -> Ticket {
    let parts = offer.items.enumerated().map { i, item in Part(rel: item.rel, size: item.size, dir: item.dir, offer: OfferPart(id: offer.id, index: i)) }
    let t = Transfer(id: newId(), kind: .download, purpose: purpose, name: offer.name, size: Self.sum(offer.items.map(\.size)), folder: Self.folder(parts))
    return start(Work(t, parts: parts, vault: Vault(in: directory, inside: nil), limit: limit))
  }

  /// `dir` "" is Downloads\JRYDesk on the PC.
  public func upload(_ items: [UploadItem], to dir: String) {
    for item in items { _ = upload([item], name: nil, .files, dir: dir.isEmpty ? nil : dir) }
  }

  /// Into the hidden folder that clipSet puts on the clipboard of the PC.
  func uploadClip(_ clip: String, name: String, _ items: [UploadItem]) -> Ticket { upload(items, name: name, .clip, clip: clip) }

  private func upload(_ items: [UploadItem], name: String?, _ purpose: Transfer.Purpose, dir: String? = nil, clip: String? = nil) -> Ticket {
    let accessed = items.map(\.url).filter { beginAccess?($0) ?? false }
    func isFolder(_ item: UploadItem) -> Bool {
      (try? FileManager.default.attributesOfItem(atPath: item.url.path))?[.type] as? FileAttributeType == .typeDirectory
    }
    let folder = items.count > 1 || items.contains(where: isFolder)
    let t = Transfer(id: newId(), kind: .upload, purpose: purpose, name: name ?? items.first.map(Self.name) ?? "file", size: 0, folder: folder ? .init() : nil)
    return start(Work(t, parts: nil, upload: Upload(dir: dir, batch: folder ? DeskCrypto.randomToken(12) : nil, clip: clip, items: items, accessed: accessed)))
  }
  private static func name(_ item: UploadItem) -> String {
    let name = (item.name ?? item.url.lastPathComponent).prefixUTF16(1024)
    return name.isEmpty ? "file" : name
  }

  /// Sizes are only what the PC says; a sum beyond all bounds must not trap.
  private static func sum(_ sizes: [Int64]) -> Int64 {
    sizes.reduce(0) { sum, n in
      let (total, over) = sum.addingReportingOverflow(n)
      return over ? .max : total
    }
  }
  private static func folder(_ parts: [Part]) -> Transfer.Folder? {
    parts.count > 1 || parts.contains(where: \.dir) ? .init(total: parts.filter { !$0.dir }.count) : nil
  }

  private func start(_ w: Work) -> Ticket {
    works.append(w)
    patch { $0.transfers.insert(w.shown, at: 0) }
    pump()
    return Ticket(id: w.shown.id, answer: w.result)
  }

  public func cancel(_ id: UInt32) {
    guard let w = work(id) else { return }
    stop(w)
    end(w, .cancelled)
    pump()
  }

  /// Goes on where it stopped.
  public func retry(_ id: UInt32) {
    guard let w = work(id), w.shown.state == .failed else { return }
    show(w) { t in
      t.state = .queued
      t.error = nil
      t.canRetry = false
    }
    pump()
  }

  /// Removes a finished or failed transfer from the list and deletes what was downloaded.
  public func dismiss(_ id: UInt32) {
    guard let t = state.transfers.first(where: { $0.id == id }), !t.running else { return }
    if let w = work(id) { forget(w) }
    deleteFiles(t)
    patch { $0.transfers.removeAll { $0.id == id } }
  }

  /// Every download has a folder of its own.
  private func deleteFiles(_ t: Transfer) {
    if let url = t.files.first { try? FileManager.default.removeItem(at: url.deletingLastPathComponent()) }
  }

  // MARK: - queue

  private func work(_ id: UInt32) -> Work? { works.first { $0.shown.id == id } }

  private func pump() {
    guard ready, channel?.isOpen == true else { return }
    var busy = Set(works.filter { $0.shown.state == .active }.map(\.lane))
    for w in works where w.shown.state == .queued && busy.insert(w.lane).inserted {
      show(w) { $0.state = .active }
      let previous = w.job
      w.job = Task { [weak self] in
        // The attempt before may still be writing down what it had received.
        await previous?.value
        guard let self else { return }
        await self.run(w)
        self.pump()
      }
    }
    watch()
  }

  private func run(_ w: Work) async {
    do {
      let parts = try await contents(w)
      w.parts = parts
      if w.vault != nil {
        guard fits(w.shown.size &- w.done), allowed(w) else { throw Failure(code: .tooLarge) }
        w.started = true
      }
      let left = parts.filter { !$0.through }
      // The first of a folder gives it its name on the PC. Large files come last, one by one, and hold up nothing.
      if let first = left.first, first.dir { try await move(w, first) }
      try await moveAll(w, left.filter { $0.dir || small(w, $0) }, Self.atOnce)
      try await moveAll(w, left, 1)
      if w.over { throw Failure(code: .cancelled) }
      if let total = w.shown.folder?.total, total > 0, w.missed == total { throw Failure(code: .denied) }
      let files = try await w.vault.flatMapAsync { vault in try await self.local(.unwritable) { try vault.finish() } }
      if w.over { throw Failure(code: .cancelled) }
      works.removeAll { $0 === w }
      release(w)
      show(w) { t in
        t.state = .finished
        t.done = t.size
        t.files = files ?? []
      }
      w.result.give(files ?? [])
    } catch { end(w, (error as? Failure)?.code ?? .io) }
  }

  private func allowed(_ w: Work) -> Bool { w.limit.map { w.shown.size <= $0 } ?? true }
  private func small(_ w: Work, _ part: Part) -> Bool { w.shown.folder != nil && part.size <= Self.smallBytes }

  @MainActor private final class Queue {
    var next = 0
    var failure: (any Error)?
  }

  private func moveAll(_ w: Work, _ parts: [Part], _ atOnce: Int) async throws {
    let queue = Queue()
    let workers = (0..<min(atOnce, parts.count)).map { _ in
      Task { @MainActor in
        while queue.failure == nil, !w.over, queue.next < parts.count {
          let part = parts[queue.next]
          queue.next += 1
          do { try await self.move(w, part) } catch {
            if queue.failure != nil { return }
            queue.failure = error
            self.stop(w)
          }
        }
      }
    }
    // Only when all have ended may the transfer start again.
    for worker in workers { await worker.value }
    if let failure = queue.failure { throw failure }
  }

  private func move(_ w: Work, _ part: Part) async throws {
    if part.through || w.over { return }
    let small = small(w, part)
    do {
      if part.dir { try await makeFolder(w, part) }
      else if w.upload != nil { try await sendPart(w, part) }
      // It waits for its turn among the large ones.
      else if try await !fetchPart(w, part) { return }
      if !part.dir { show(w) { $0.folder?.done += 1 } }
    } catch let e as Failure {
      if small { advance(w, part, 0) }
      // Only what a lost link left behind is known to be good.
      else if e.code != .disconnected, let vault = w.vault { try? await local(.unwritable) { vault.discardPart() } }
      guard w.shown.folder != nil, Self.oneFile.contains(e.code), permitted, !w.over else { throw e }
      w.missed += 1
      show(w) { $0.folder?.skipped += 1 }
    }
    part.through = true
    advance(w, part, part.size)
  }

  /// So much of this part is there.
  private func advance(_ w: Work, _ part: Part, _ got: Int64) {
    w.done = w.done &+ got &- part.got
    part.got = got
  }

  /// Ends everything that the transfer has on the wire.
  private func stop(_ w: Work) {
    for id in w.wires where wires.removeValue(forKey: id) != nil { send(.cancel(id: id)) }
    for inbox in w.talks { inbox.close(Failure(code: .cancelled)) }
    wakeUploads()
  }

  /// Stops the transfer; it may wait, or be tried again.
  private func end(_ w: Work, _ code: TransferError) {
    if w.over || w.shown.state == .failed && code != .cancelled { return }
    if code == .disconnected, resumes || !w.started && w.upload == nil {
      // The next connection may have come while the last bytes were being written.
      return show(w) { $0.state = ready ? .queued : .waiting }
    }
    // Whoever waits for a clipboard or a print job has lost interest by the time it could be tried again.
    let retry = w.shown.purpose == .files && code != .cancelled
    show(w) { t in
      t.state = .failed
      t.error = code
      t.canRetry = retry
    }
    if !retry { forget(w) }
  }

  private func forget(_ w: Work) {
    if w.over { return }
    w.over = true
    works.removeAll { $0 === w }
    stop(w)
    let job = w.job
    Task {
      await job?.value
      if let vault = w.vault { try? await self.local(.unwritable) { vault.discard() } }
      self.release(w)
    }
    w.result.give(nil)
  }

  private func release(_ w: Work) {
    guard let u = w.upload else { return }
    w.upload?.items = []
    w.upload?.accessed = []
    for item in u.items where item.temporary { try? FileManager.default.removeItem(at: item.url) }
    for url in u.accessed { endAccess?(url) }
  }

  // MARK: - parts

  private func contents(_ w: Work) async throws -> [Part] {
    if let parts = w.parts { return parts }
    if let tree = w.tree { return try await readTree(w, tree) }
    let items = w.upload?.items.map { ($0.url, Self.name($0)) } ?? []
    let sources = try await local(.unreadable) { () -> [Source] in
      var out: [Source] = []
      for (url, name) in items {
        do { out += try Source.of(url, name: name) } catch is Source.TooMany { throw Failure(code: .tooLarge) }
        if out.count > Source.maxItems { throw Failure(code: .tooLarge) }
      }
      return out
    }
    show(w) { t in
      t.size = sources.reduce(0) { $0 + $1.size }
      t.folder?.total = sources.filter { !$0.dir }.count
    }
    return sources.map { Part(rel: $0.rel, size: $0.size, dir: $0.dir, source: $0.url, key: DeskCrypto.randomToken(12)) }
  }

  private func readTree(_ w: Work, _ path: String) async throws -> [Part] {
    var entries: [TreeEntry] = []
    var skipped: Int64 = 0
    try await request(w, { .tree(req: $0, path: path) }) { msg in
      guard case let .tree(_, page, last, missing) = msg else { return false }
      entries += page
      skipped = missing
      if entries.count > Limits.maxTreeEntries { throw Failure(code: .tooLarge) }
      return last
    }
    let size = Self.sum(entries.map(\.size))
    show(w) { t in
      t.size = size
      t.folder = .init(total: entries.filter { !$0.dir }.count, skipped: skipped)
    }
    return entries.map { Part(rel: $0.rel, size: $0.size, dir: $0.dir, path: $0.path) }
  }

  private func makeFolder(_ w: Work, _ part: Part) async throws {
    let rel = part.rel
    if let vault = w.vault { return try await local(.unwritable) { try vault.mkdir(rel) } }
    guard let u = w.upload, let batch = u.batch else { return }
    try await request(w, { .mkdir(req: $0, rel: rel, batch: batch, dir: u.dir, clip: u.clip) }) { if case .made = $0 { return true } else { return false } }
  }

  /// False when it has grown so much that it no longer counts as small.
  private func fetchPart(_ w: Work, _ part: Part) async throws -> Bool {
    do { try await fetchPart(w, part, whole: small(w, part)) } catch is Grown { return false }
    return true
  }

  /// `whole`: written once all of it is here, because the vault holds one unfinished file at a time.
  private func fetchPart(_ w: Work, _ part: Part, whole: Bool) async throws {
    guard let vault = w.vault else { return }
    let rel = part.rel
    let have = resumes && !whole ? try await local(.unwritable) { vault.part(rel) } : nil
    try await exchange(w, { .download(id: $0, path: part.path, offset: have?.offset, stamp: have?.stamp, offer: part.offer) }) { inbox in
      guard case let .message(.start(_, _, size, at, stamp)) = try await inbox.take() else { throw Failure(code: .sizeMismatch) }
      let offset = have == nil ? 0 : at ?? 0
      guard offset == 0 || offset == have?.offset else { throw Failure(code: .io) }
      // The size in the listing may be out of date.
      self.show(w) { $0.size = max(0, $0.size &+ size &- part.size) }
      part.size = size
      guard self.fits(size - offset), self.allowed(w) else { throw Failure(code: .tooLarge) }
      if whole, !self.small(w, part) { throw Grown() }
      if !whole { try await self.local(.unwritable) { try vault.begin(rel, size: size, offset: offset, stamp: stamp ?? "") } }
      var got = offset
      var held = Data()
      self.advance(w, part, got)
      var ended = false
      while !ended {
        var data = Data()
        for item in try await inbox.takeAll() {
          if case .chunk(let d) = item { data.append(d) } else if case .message(.end) = item {
            ended = true
            break
          }
        }
        got += Int64(data.count)
        guard got <= size else { throw Failure(code: .sizeMismatch) }
        if whole { held.append(data) } else if !data.isEmpty { try await self.local(.unwritable) { [data] in try vault.write(data) } }
        self.advance(w, part, got)
      }
      guard got == size else { throw Failure(code: .sizeMismatch) }
      try await self.local(.unwritable) { [held] in
        if whole { try vault.put(rel, held) } else { try vault.end() }
      }
    }
  }

  private func sendPart(_ w: Work, _ part: Part) async throws {
    guard let u = w.upload, let url = part.source else { return }
    let resumes = self.resumes
    let name = part.rel.split(separator: "/").last.map(String.init) ?? part.rel
    let first = { (id: UInt32) -> FileFromClient in
      .upload(.init(id: id, name: name, size: part.size, dir: u.dir, rel: u.batch == nil ? nil : part.rel, batch: u.batch,
                    key: resumes ? part.key : nil, clip: u.clip))
    }
    try await exchange(w, first) { inbox in
      guard case let .message(.uploadReady(id, at)) = try await inbox.take() else { throw Failure(code: .io) }
      let offset = resumes ? at.flatMap { $0 <= part.size ? $0 : nil } ?? 0 : 0
      let sender = Task { @MainActor in
        do { try await self.sendData(w, part, id, url, from: offset) }
        catch { inbox.close(error) }
      }
      defer {
        // An error of the host ends the reading too.
        sender.cancel()
        self.wakeUploads()
      }
      while true { if case .message(.uploadDone) = try await inbox.take() { return } }
    }
  }

  private func sendData(_ w: Work, _ part: Part, _ id: UInt32, _ url: URL, from start: Int64) async throws {
    guard let ch = channel else { throw Failure(code: .disconnected) }
    let size = part.size
    advance(w, part, start)
    let reader = try await local(.unreadable) { try Reader(url, at: start) }
    var offset = start
    while offset < size {
      let count = Int(min(Int64(Self.readBytes), size - offset))
      // Shorter than announced: the file was cut meanwhile.
      var rest = try await local(.unreadable) { try reader.read(count) }[...]
      while !rest.isEmpty {
        let chunk = rest.prefix(Limits.fileChunkBytes)
        try await room(ch, for: chunk.count)
        rest = rest.dropFirst(chunk.count)
        guard ch.send(data: FileChunk.encode(id: id, chunk)) else { throw Failure(code: .disconnected) }
        offset += Int64(chunk.count)
        advance(w, part, max(part.got, offset - Int64(clamping: ch.bufferedAmount)))
      }
    }
    if Task.isCancelled { return }
    send(.uploadEnd(id: id))
  }

  /// Reads away from the main actor: the file may live on slow storage. Used by one task at a time.
  private final class Reader: @unchecked Sendable {
    private let handle: FileHandle
    init(_ url: URL, at offset: Int64) throws {
      handle = try FileHandle(forReadingFrom: url)
      if offset > 0 { try handle.seek(toOffset: UInt64(offset)) }
    }
    deinit { try? handle.close() }
    func read(_ n: Int) throws -> Data {
      guard let data = try handle.read(upToCount: n), data.count == n else { throw Source.Unreadable() }
      return data
    }
  }

  /// Returns once so many bytes may go.
  private func room(_ ch: any DataChannel, for bytes: Int) async throws {
    while true {
      if Task.isCancelled { throw Failure(code: .cancelled) }
      guard channel === ch, ch.isOpen else { throw Failure(code: .disconnected) }
      // Asking again covers a channel that never reports draining.
      let wait = ch.bufferedAmount > UInt64(Limits.fileBufferHigh) ? Self.drainMs : pace.take(bytes, at: clock.uptime)
      if wait == 0 { return }
      let timer = clock.after(wait) { [weak self] in self?.wakeUploads() }
      await withCheckedContinuation { drainWaiters.append($0) }
      timer.cancel()
    }
  }
  private func wakeUploads() {
    let list = drainWaiters
    drainWaiters = []
    for c in list { c.resume() }
  }

  // MARK: - messages

  /// One file on the wire, from its first message to its last.
  @discardableResult
  private func exchange<T>(_ w: Work, _ first: (UInt32) -> FileFromClient, _ talk: (Inbox<Incoming>) async throws -> T) async throws -> T {
    if w.over { throw Failure(code: .cancelled) }
    let id = newId()
    let inbox = Inbox<Incoming>()
    wires[id] = inbox
    w.wires.insert(id)
    w.talks.append(inbox)
    defer {
      wires[id] = nil
      w.wires.remove(id)
      w.talks.removeAll { $0 === inbox }
    }
    do {
      guard send(first(id)) else { throw Failure(code: .disconnected) }
      return try await talk(inbox)
    } catch {
      // The host already knows about what came from it.
      if wires[id] != nil { send(.cancel(id: id)) }
      throw error
    }
  }

  /// A question with one answer, or one in pages. `on` returns true at its end.
  private func request(_ w: Work, _ first: (UInt32) -> FileFromClient, _ on: (FileFromHost) throws -> Bool) async throws {
    if w.over { throw Failure(code: .cancelled) }
    let req = newId()
    let inbox = Inbox<Incoming>()
    requests[req] = inbox
    w.talks.append(inbox)
    defer {
      requests[req] = nil
      w.talks.removeAll { $0 === inbox }
    }
    guard send(first(req)) else { throw Failure(code: .disconnected) }
    while true {
      guard case .message(let msg) = try await inbox.take() else { continue }
      if case let .listError(_, code) = msg { throw Failure(code: TransferError(code)) }
      if try on(msg) { return }
    }
  }

  private func onMessage(_ text: String) {
    guard let msg = FileFromHost.parse(text) else { return }
    switch msg {
    case let .listing(req, path, parent, entries, truncated):
      guard req == listReq else { return }
      patch { s in
        s.loading = false
        s.listError = nil
        s.listing = Listing(path: path, parent: parent, entries: entries, truncated: truncated)
      }
    case let .listError(req, code):
      guard req == listReq else { return requests[req]?.put(.message(msg)) ?? () }
      patch { s in
        s.loading = false
        s.listError = TransferError(code)
      }
    case .made(let req), .tree(let req, _, _, _): requests[req]?.put(.message(msg))
    case let .error(id, code): wires.removeValue(forKey: id)?.close(Failure(code: TransferError(code)))
    case .cancel(let id): wires.removeValue(forKey: id)?.close(Failure(code: .cancelled))
    case .start(let id, _, _, _, _), .end(let id), .uploadReady(let id, _), .uploadDone(let id, _): wires[id]?.put(.message(msg))
    }
  }

  @discardableResult private func send(_ msg: FileFromClient) -> Bool {
    guard let ch = channel, ch.isOpen else { return false }
    return ch.send(text: msg.encode())
  }
  private func newId() -> UInt32 {
    nextId &+= 1
    return nextId
  }

  private func fits(_ size: Int64) -> Bool {
    // The folder itself may not exist yet.
    guard let free = freeSpace(directory.deletingLastPathComponent()) else { return true }
    return size <= free - Self.reserveBytes
  }

  /// Runs something that touches files of this phone, away from the main actor.
  private func local<T: Sendable>(_ code: TransferError, _ job: @escaping @Sendable () throws -> T) async throws -> T {
    do { return try await Task.detached(priority: .userInitiated) { try job() }.value } catch let e as Failure { throw e } catch { throw Failure(code: code) }
  }

  // MARK: - state

  private func show(_ w: Work, _ change: (inout Transfer) -> Void) {
    w.shown.done = w.done
    change(&w.shown)
    let t = w.shown
    patch { s in
      if let i = s.transfers.firstIndex(where: { $0.id == t.id }) { s.transfers[i] = t }
    }
  }

  /// Progress comes with every 32 KiB; the screen needs it a few times a second.
  private func watch() {
    guard ticker == nil, works.contains(where: { $0.shown.state == .active }) else { return }
    ticker = clock.after(Self.progressMs) { [weak self] in
      guard let self else { return }
      self.ticker = nil
      for w in self.works where w.shown.state == .active && w.shown.done != w.done { self.show(w) { _ in } }
      self.watch()
    }
  }

  private func patch(_ change: (inout FilesState) -> Void) {
    var s = state
    change(&s)
    if s == state { return }
    state = s
    onChange?(s)
  }
}

private extension Optional {
  @MainActor func flatMapAsync<T>(_ body: @MainActor (Wrapped) async throws -> T) async rethrows -> T? {
    guard let self else { return nil }
    return try await body(self)
  }
}
