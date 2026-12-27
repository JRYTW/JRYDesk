import Foundation
import Testing
@testable import JRYDeskCore

/// The program on this phone.
@MainActor private final class FakeStream: LocalStream {
  struct Closed: Error {}
  private var toRead = Data()
  private var ended = false
  private var waiting: CheckedContinuation<Void, Never>?
  private(set) var written = Data()
  private(set) var finished = false, closed = false
  /// Bytes that were asked for and not there yet.
  private(set) var asked = 0
  /// Takes nothing.
  var stuck = false

  func type(_ data: Data) {
    toRead.append(data)
    wake()
  }
  func end() {
    ended = true
    wake()
  }
  private func wake() {
    waiting?.resume()
    waiting = nil
  }
  func read(_ max: Int) async throws -> Data? {
    while toRead.isEmpty, !ended, !closed {
      asked = max
      await withCheckedContinuation { waiting = $0 }
    }
    if closed { throw Closed() }
    if toRead.isEmpty { return nil }
    let part = Data(toRead.prefix(max))
    toRead = Data(toRead.dropFirst(max))
    return part
  }
  func write(_ data: Data) async throws {
    while stuck, !closed { await withCheckedContinuation { waiting = $0 } }
    if closed { throw Closed() }
    written.append(data)
  }
  func finish() async throws { finished = true }
  func close() {
    closed = true
    wake()
  }
}

@MainActor private final class FakePorts: LocalPorts {
  @MainActor final class Port: LocalPort {
    let accept: @MainActor (any LocalStream) -> Void
    let failed: @MainActor () -> Void
    var closed: () -> Void = {}
    init(accept: @escaping @MainActor (any LocalStream) -> Void, failed: @escaping @MainActor () -> Void) {
      self.accept = accept
      self.failed = failed
    }
    func close() async { closed() }
  }
  var open: [Int: Port] = [:]
  var taken: Set<Int> = []
  var opened = 0
  func listen(_ port: Int, accept: @escaping @MainActor (any LocalStream) -> Void, failed: @escaping @MainActor () -> Void) async throws -> any LocalPort {
    if taken.contains(port) || open[port] != nil { throw PortInUse() }
    let p = Port(accept: accept, failed: failed)
    p.closed = { [weak self] in self?.open[port] = nil }
    open[port] = p
    opened += 1
    return p
  }
}

@MainActor private final class Remote {
  let ch: FakeChannel
  var frames: [TunnelFrame] = []
  init(_ ch: FakeChannel) {
    self.ch = ch
    ch.take = { [unowned self] d in
      MainActor.assumeIsolated {
        if let f = TunnelFrame.decode(d) { self.frames.append(f) } else { Issue.record("bad frame") }
        return true
      }
    }
  }
  func send(_ id: UInt32, _ op: TunnelOp, _ data: Data = Data()) { ch.onData?(TunnelFrame(id, op, data).encode()) }
  func of(_ op: TunnelOp) -> [TunnelFrame] { frames.filter { $0.op == op } }
  var data: Data { of(.data).reduce(Data()) { $0 + $1.payload } }
}

private func bytes(_ n: Int, _ k: Int = 7) -> Data { Data((0..<n).map { UInt8(truncatingIfNeeded: $0 * k + $0 / 99) }) }
private func u32(_ n: UInt32) -> Data {
  var d = Data()
  d.appendU32(n)
  return d
}

@MainActor @Suite struct TunnelTests {
  private let clock = TestScheduler(), ports = FakePorts(), defaults = MemoryStore()
  private let store: Store
  private let t: TunnelClient
  private let remote = Remote(FakeChannel("tunnel"))
  private var pc: FakeChannel { remote.ch }

  init() {
    store = Store(defaults: defaults, secure: MemoryStore(), scheduler: clock)
    t = TunnelClient(store: store, clock: clock, ports: ports)
    t.setRules([TunnelRule(id: "r", localPort: 13389, host: "192.168.0.7", port: 3389)])
  }
  private func up() async {
    t.allow(true)
    t.attach(pc)
    await clock.settle()
  }
  private func connect() async -> (stream: FakeStream, id: UInt32) {
    let s = FakeStream()
    ports.open[13389]?.accept(s)
    await clock.settle()
    return (s, remote.frames.last?.id ?? 0)
  }

  @Test func carriesBytesBothWaysWithinTheWindow() async {
    await up()
    #expect(t.state.states["r"] == .on && t.active)
    let (local, id) = await connect()
    #expect(remote.frames.map(\.op) == [.open] && t.state.open["r"] == 1)
    #expect(JSON.parse(String(decoding: remote.frames[0].payload, as: UTF8.self)) == .obj(["host": .string("192.168.0.7"), "port": .number(3389)]))
    let up = bytes(700_000, 31)
    local.type(up)
    await clock.settle()
    // The PC has not answered yet, so nothing may be sent.
    #expect(remote.frames.count == 1)
    remote.send(id, .opened)
    remote.send(id, .opened)
    for _ in 0..<10 { await clock.settle() }
    #expect(remote.data.count == TunnelFrame.window)
    remote.send(id, .credit, u32(400_000))
    for _ in 0..<10 { await clock.settle() }
    #expect(remote.data == up && remote.of(.data).allSatisfy { $0.payload.count <= TunnelFrame.dataBytes })

    let down = bytes(300_000)
    for i in stride(from: 0, to: down.count, by: TunnelFrame.dataBytes) { remote.send(id, .data, down[i..<min(down.count, i + TunnelFrame.dataBytes)]) }
    remote.send(id, .end)
    for _ in 0..<10 { await clock.settle() }
    #expect(local.written == down && local.finished && !local.closed)
    #expect(remote.of(.credit).reduce(0) { $0 + Int($1.payload.readU32()) } >= TunnelFrame.window / 2)
    local.end()
    await clock.settle()
    #expect(remote.of(.end).count == 1 && remote.of(.close).count == 1 && local.closed && t.state.open["r"] == 0)
  }

  @Test func deliversWhatCameBeforeTheEndAndSaysWhyItDidNotWork() async {
    await up()
    let (local, id) = await connect()
    remote.send(id, .opened)
    remote.send(id, .data, bytes(100))
    remote.send(id, .close, Data("refused".utf8))
    await clock.settle()
    #expect(local.written == bytes(100) && local.closed && t.state.problems["r"] == .refused && t.state.open["r"] == 0)
    // Nonsense from the other side.
    for n in 0...6 { pc.onData?(Data(repeating: 9, count: n)) }
    remote.send(99, .data, bytes(5))
    remote.send(id, .credit, bytes(3))
    t.setRules(t.state.rules)
    #expect(t.state.problems.isEmpty)
  }

  @Test func holdsBackWhenTheChannelIsFull() async {
    await up()
    let (local, id) = await connect()
    remote.send(id, .opened)
    pc.bufferedAmount = UInt64(Limits.fileBufferHigh)
    local.type(bytes(50_000))
    await clock.settle()
    #expect(remote.data.isEmpty)
    pc.bufferedAmount = 0
    pc.onDrain?()
    #expect(remote.data == bytes(50_000))
  }

  @Test func cutsAPCThatSendsMoreThanItWasGivenRoomFor() async {
    await up()
    let (local, id) = await connect()
    remote.send(id, .opened)
    local.stuck = true
    for _ in 0..<(TunnelFrame.window / TunnelFrame.dataBytes) { remote.send(id, .data, bytes(TunnelFrame.dataBytes)) }
    await clock.settle()
    #expect(!local.closed && t.state.open["r"] == 1)
    remote.send(id, .data, bytes(1))
    #expect(local.closed && t.state.open["r"] == 0 && remote.frames.last?.op == .close)
    await clock.settle()
    // One that keeps to its room goes on for as long as it likes.
    let (second, next) = await connect()
    remote.send(next, .opened)
    for _ in 0..<100 {
      remote.send(next, .data, bytes(TunnelFrame.dataBytes))
      await clock.settle()
    }
    #expect(!second.closed && second.written.count == 100 * TunnelFrame.dataBytes)
    t.detach()
    await clock.settle()
  }

  @Test func turningARuleOffEndsItsConnections() async {
    await up()
    let (local, _) = await connect()
    var rule = t.state.rules[0]
    t.setRules([rule, TunnelRule(id: "other", localPort: 5001, host: "b", port: 2)])
    await clock.settle()
    #expect(!local.closed)
    rule.on = false
    t.setRules([rule])
    #expect(local.closed && remote.frames.last?.op == .close && t.state.open["r"] == 0)
    await clock.settle()
    #expect(ports.open.isEmpty)
  }

  @Test func stopsWithThePermissionAndWithTheLink() async {
    t.attach(pc)
    await clock.settle()
    #expect(!t.active && t.state.states["r"] == .off)
    t.allow(true)
    await clock.settle()
    let (local, _) = await connect()
    t.allow(false)
    #expect(remote.frames.last?.op == .close && local.closed)
    await clock.settle()
    #expect(!t.active && ports.open.isEmpty)
    t.allow(true)
    await clock.settle()
    #expect(t.active)
    let (second, _) = await connect()
    t.detach()
    await clock.settle()
    #expect(second.closed && !t.active && t.state.states["r"] == .off && pc.onData == nil)
  }

  @Test func followsTheRulesAndReportsPortsInUse() async {
    ports.taken = [5000]
    await up()
    t.setRules([.init(id: "a", localPort: 5000, host: "a", port: 1), .init(id: "b", localPort: 5001, host: "b", port: 2), .init(id: "c", localPort: 5002, host: "c", port: 3, on: false)])
    await clock.settle()
    #expect(t.state.states == ["a": .inUse, "b": .on, "c": .off] && Set(ports.open.keys) == [5001])
    #expect(Store(defaults: defaults, secure: MemoryStore()).tunnelRules == t.state.rules)
    #expect(TunnelRule.isHost("nas.local") && TunnelRule.isHost("fe80::1") && !TunnelRule.isHost("a b") && !TunnelRule.isHost("") && !TunnelRule.isHost("主機"))
    defaults.map["pd.tunnels"] = Data(#"[{"id":"x","localPort":80,"host":"a","port":1,"on":true}]"#.utf8)
    #expect(Store(defaults: defaults, secure: MemoryStore()).tunnelRules.isEmpty)
  }

  @Test func listensAgainWhenThePhoneTookThePortAway() async {
    await up()
    ports.open[13389]?.failed()
    await clock.settle()
    #expect(ports.opened == 2 && t.active)
    let (local, _) = await connect()
    t.willEnterForeground()
    await clock.settle()
    #expect(ports.opened == 3 && t.active && !local.closed)
  }

  @Test func refusesMoreThanTheLimit() async {
    await up()
    for _ in 0..<TunnelFrame.maxConnections { ports.open[13389]?.accept(FakeStream()) }
    let one = FakeStream()
    ports.open[13389]?.accept(one)
    #expect(one.closed && remote.of(.open).count == TunnelFrame.maxConnections)
    t.detach()
    await clock.settle()
  }
}

#if canImport(Network)
import Network

/// Real sockets of this computer.
@MainActor @Suite struct LocalPortsTests {
  @Test func carriesRealConnections() async throws {
    let ports = NetworkPorts()
    var accepted: (any LocalStream)?
    let number = 23_117
    let port = try await ports.listen(number, accept: { accepted = $0 }, failed: {})
    await #expect(throws: (any Error).self) { try await ports.listen(number, accept: { _ in }, failed: {}) }
    let client = NWConnection(host: "127.0.0.1", port: 23_117, using: .tcp)
    client.start(queue: .main)
    client.send(content: Data("hello".utf8), contentContext: .finalMessage, isComplete: true, completion: .idempotent)
    for _ in 0..<2000 where accepted == nil { try await Task.sleep(nanoseconds: 1_000_000) }
    let stream = try #require(accepted)
    var got = Data()
    while let part = try await stream.read(3) { got.append(part) }
    #expect(got == Data("hello".utf8))
    let answer = Data((0..<300_000).map { UInt8(truncatingIfNeeded: $0 * 7) })
    let writer = Task {
      try await stream.write(answer)
      try await stream.finish()
    }
    var back = Data()
    while back.count < answer.count {
      back.append(try await withCheckedThrowingContinuation { c in
        client.receive(minimumIncompleteLength: 1, maximumLength: 65_536) { data, _, _, error in
          if let data { c.resume(returning: data) } else { c.resume(throwing: error ?? NWError.posix(.ECONNRESET)) }
        }
      })
    }
    try await writer.value
    #expect(back == answer)
    stream.close()
    client.cancel()
    await port.close()
    let again = try await ports.listen(number, accept: { _ in }, failed: {})
    await again.close()
  }
}
#endif
