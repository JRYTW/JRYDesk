import Foundation

/// A port of this phone that leads to a computer on the network of the PC.
public struct TunnelRule: Equatable, Identifiable, Sendable {
  /// Lower ones belong to the system.
  public static let localPorts = 1024...65535
  public static let ports = 1...65535

  public var id: String
  public var localPort: Int
  public var host: String
  public var port: Int
  public var on: Bool
  public init(id: String = UUID().uuidString, localPort: Int, host: String, port: Int, on: Bool = true) {
    self.id = id
    self.localPort = localPort
    self.host = host
    self.port = port
    self.on = on
  }

  public static func isHost(_ s: String) -> Bool {
    (1...253).contains(s.utf8.count) && s.utf8.allSatisfy { isAlphanumeric($0) || [0x2E, 0x5F, 0x3A, 0x2D].contains($0) }
  }

  var json: JSON {
    .obj(["id": .string(id), "localPort": .number(Double(localPort)), "host": .string(host), "port": .number(Double(port)), "on": .bool(on)])
  }
  static func parse(_ v: JSON) -> TunnelRule? {
    guard case .object(let o) = v, let id = o["id"].str(64, min: 1), let local = o["localPort"].int(1024, 65535),
          let host = o["host"].str(253, min: 1), isHost(host), let port = o["port"].int(1, 65535), let on = o["on"].bool else { return nil }
    return TunnelRule(id: id, localPort: Int(local), host: host, port: Int(port), on: on)
  }
}

public struct TunnelState: Equatable, Sendable {
  public enum Listening: Sendable { case off, on, inUse, failed }
  public var rules: [TunnelRule] = []
  /// By rule.
  public var states: [String: Listening] = [:]
  /// Connections that are open, by rule.
  public var open: [String: Int] = [:]
  /// Why the last connection through a rule did not work.
  public var problems: [String: TunnelCloseCode] = [:]
  public init() {}
}

/// One TCP connection of a program on this phone.
@MainActor protocol LocalStream: AnyObject {
  /// At least one byte; nil at the end.
  func read(_ max: Int) async throws -> Data?
  func write(_ data: Data) async throws
  /// Nothing more will be written.
  func finish() async throws
  /// Also ends a read or write that is waiting.
  func close()
}
@MainActor protocol LocalPort: AnyObject {
  /// Returns when the port is free again.
  func close() async
}
struct PortInUse: Error {}
@MainActor protocol LocalPorts: AnyObject {
  /// Only for programs on this phone. `failed` is called when the port stops working later.
  func listen(_ port: Int, accept: @escaping @MainActor (any LocalStream) -> Void, failed: @escaping @MainActor () -> Void) async throws -> any LocalPort
}

/// Carries TCP connections between programs on this phone and the network of the PC. The windows of the protocol reach
/// from end to end: the local program is only read while the PC has room, and the PC only sends what was taken here.
@MainActor public final class TunnelClient {
  static let flushMs = 10_000.0

  @MainActor private final class Conn {
    let id: UInt32
    let rule: String
    let stream: any LocalStream
    /// What the PC sent; nil is the end.
    let incoming = Inbox<Data?>()
    var writer: Task<Void, Never>?
    var opened = false
    var ends = 0
    /// Bytes that came and were not credited yet.
    var held = 0
    /// Bytes that the PC still has room for.
    private(set) var room = 0
    private var gone = false
    private var reader: CheckedContinuation<Void, Never>?

    init(id: UInt32, rule: String, stream: any LocalStream) {
      self.id = id
      self.rule = rule
      self.stream = stream
    }
    func addRoom(_ n: Int) {
      room = min(room + n, TunnelFrame.window)
      wake()
    }
    func used(_ n: Int) { room -= n }
    /// 0 when the connection is over.
    func waitForRoom() async -> Int {
      while room <= 0, !gone { await withCheckedContinuation { reader = $0 } }
      return gone ? 0 : room
    }
    func close() {
      gone = true
      stream.close()
      wake()
    }
    private func wake() {
      reader?.resume()
      reader = nil
    }
  }
  private struct Over: Error {}

  public private(set) var state = TunnelState()
  public var onChange: ((TunnelState) -> Void)?
  private let store: Store
  private let clock: any CoreScheduler
  private let ports: (any LocalPorts)?
  private var channel: (any DataChannel)?
  private var allowed = false
  private var conns: [UInt32: Conn] = [:]
  private var nextId: UInt32 = 1
  /// Frames that the channel has no room for.
  private var queue: [Data] = []
  private var servers: [Int: any LocalPort] = [:]
  private var broken: Set<Int> = []
  private var stale = false
  /// One change after the other.
  private var changing = false

  init(store: Store, clock: any CoreScheduler, ports: (any LocalPorts)?) {
    self.store = store
    self.clock = clock
    self.ports = ports
    state.rules = store.tunnelRules
  }

  public var active: Bool { !servers.isEmpty }

  // MARK: - rules

  public func setRules(_ rules: [TunnelRule]) {
    store.tunnelRules = rules
    patch { s in
      s.rules = rules
      s.problems = [:]
    }
    // Who turns a rule off wants its connections gone as well.
    for c in Array(conns.values) where !rules.contains(where: { $0.on && $0.id == c.rule }) { close(c, .done) }
    listen()
  }

  /// Whether the PC lets this device use tunnels.
  func allow(_ on: Bool) {
    if on == allowed { return }
    allowed = on
    if !on { closeAll() }
    listen()
  }

  /// iOS takes the ports away from an app that it has suspended, sometimes without a word.
  func willEnterForeground() {
    if servers.isEmpty { return }
    broken.formUnion(servers.keys)
    listen()
  }

  private func listen() {
    stale = true
    if changing { return }
    changing = true
    Task {
      while stale {
        stale = false
        await update()
      }
      changing = false
    }
  }

  /// Listens on exactly the ports of the rules that are on.
  private func update() async {
    let up = allowed && channel != nil
    let rules = state.rules
    let wanted = up ? Set(rules.filter(\.on).map(\.localPort)) : []
    for (port, server) in servers where !wanted.contains(port) || broken.contains(port) {
      servers[port] = nil
      await server.close()
    }
    broken = []
    var states: [String: TunnelState.Listening] = [:]
    for r in rules {
      if !up || !r.on { states[r.id] = .off } else if servers[r.localPort] != nil { states[r.id] = .on } else { states[r.id] = await bind(r.localPort) }
    }
    patch { $0.states = states }
  }

  private func bind(_ port: Int) async -> TunnelState.Listening {
    guard let ports else { return .failed }
    do {
      servers[port] = try await ports.listen(port, accept: { [weak self] in
        if let self { self.accept($0, port) } else { $0.close() }
      }, failed: { [weak self] in
        self?.broken.insert(port)
        self?.listen()
      })
      return .on
    } catch is PortInUse { return .inUse } catch { return .failed }
  }

  // MARK: - channel

  func attach(_ ch: any DataChannel) {
    detach()
    channel = ch
    ch.onData = { [weak self] in self?.onFrame($0) }
    ch.onDrain = { [weak self] in self?.drain() }
    ch.onClose = { [weak self, weak ch] in
      if let self, self.channel === ch { self.detach() }
    }
    listen()
  }

  func detach() {
    guard let ch = channel else { return }
    ch.onData = nil
    ch.onDrain = nil
    ch.onClose = nil
    closeAll()
    channel = nil
    queue = []
    listen()
  }

  private func closeAll() {
    for c in Array(conns.values) { close(c, .done) }
  }

  private func accept(_ stream: any LocalStream, _ port: Int) {
    guard let rule = state.rules.first(where: { $0.on && $0.localPort == port }), allowed, channel?.isOpen == true,
          conns.count < TunnelFrame.maxConnections else { return stream.close() }
    let c = Conn(id: nextId, rule: rule.id, stream: stream)
    nextId = nextId == .max ? 1 : nextId + 1
    conns[c.id] = c
    count(rule.id, 1)
    send(c, .open, Data(JSON.obj(["host": .string(rule.host), "port": .number(Double(rule.port))]).stringify().utf8))
    Task { await toPC(c) }
    c.writer = Task { await fromPC(c) }
  }

  private func toPC(_ c: Conn) async {
    do {
      while true {
        let room = await c.waitForRoom()
        if room == 0 { return }
        guard let data = try await c.stream.read(min(room, TunnelFrame.dataBytes)) else { break }
        c.used(data.count)
        send(c, .data, data)
      }
      send(c, .end)
      ended(c)
    } catch { close(c, .done) }
  }

  private func fromPC(_ c: Conn) async {
    var owed = 0
    do {
      while true {
        guard let data = try await c.incoming.take() else {
          try await c.stream.finish()
          return ended(c)
        }
        try await c.stream.write(data)
        owed += data.count
        // Telling the PC about every block would double the messages.
        if owed < TunnelFrame.window / 4 { continue }
        var credit = Data()
        credit.appendU32(UInt32(owed))
        c.held -= owed
        send(c, .credit, credit)
        owed = 0
      }
    } catch { close(c, .error) }
  }

  /// Both directions are through.
  private func ended(_ c: Conn) {
    c.ends += 1
    if c.ends == 2 { close(c, .done) }
  }

  private func close(_ c: Conn, _ code: TunnelCloseCode) {
    guard conns[c.id] === c else { return }
    send(c, .close, Data(code.rawValue.utf8))
    conns[c.id] = nil
    count(c.rule, -1)
    c.incoming.close(Over())
    c.close()
  }

  private func count(_ rule: String, _ by: Int) { patch { $0.open[rule, default: 0] += by } }

  private func onFrame(_ buf: Data) {
    guard let frame = TunnelFrame.decode(buf), let c = conns[frame.id] else { return }
    switch frame.op {
    case .open: break
    case .opened:
      if c.opened { break }
      c.opened = true
      c.addRoom(TunnelFrame.window)
    case .data:
      if frame.payload.isEmpty { break }
      c.held += frame.payload.count
      // It ignores the credits, and would fill the memory of this phone.
      if c.held > TunnelFrame.window { close(c, .error) } else { c.incoming.put(frame.payload) }
    case .end: c.incoming.put(nil)
    // More than a whole window can never be owed.
    case .credit: if frame.payload.count == 4 { c.addRoom(Int(min(frame.payload.readU32(), UInt32(TunnelFrame.window)))) }
    case .close:
      let code = TunnelCloseCode(rawValue: String(decoding: frame.payload, as: UTF8.self)) ?? .error
      if code != .done { patch { $0.problems[c.rule] = code } }
      finish(c)
    }
  }

  /// What the PC sent before it closed still goes to the program.
  private func finish(_ c: Conn) {
    conns[c.id] = nil
    count(c.rule, -1)
    c.incoming.close(Over())
    let timer = clock.after(Self.flushMs) { c.close() }
    Task {
      await c.writer?.value
      timer.cancel()
      c.close()
    }
  }

  private func send(_ c: Conn, _ op: TunnelOp, _ payload: Data = Data()) {
    guard channel != nil, conns[c.id] === c else { return }
    queue.append(TunnelFrame(c.id, op, payload).encode())
    drain()
  }

  private func drain() {
    guard let ch = channel, ch.isOpen else { return }
    var sent = 0
    while sent < queue.count, ch.bufferedAmount < UInt64(Limits.fileBufferHigh) {
      ch.send(data: queue[sent])
      sent += 1
    }
    queue.removeFirst(sent)
  }

  private func patch(_ change: (inout TunnelState) -> Void) {
    var s = state
    change(&s)
    if s == state { return }
    state = s
    onChange?(s)
  }
}
