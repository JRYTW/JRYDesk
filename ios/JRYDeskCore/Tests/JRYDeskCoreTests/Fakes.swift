import Foundation
import Testing
@testable import JRYDeskCore

/// Time that only passes when a test says so.
@MainActor final class TestScheduler: CoreScheduler {
  final class Job: ScheduledJob {
    let at: Double
    let order: Int
    var run: (@MainActor () -> Void)?
    init(at: Double, order: Int, run: @escaping @MainActor () -> Void) {
      self.at = at
      self.order = order
      self.run = run
    }
    func cancel() { run = nil }
  }
  private var jobs: [Job] = []
  private var count = 0
  private(set) var now = 1_766_400_000_000.0
  var uptime: Double { now - 1_766_300_000_000 }

  func after(_ ms: Double, _ job: @escaping @MainActor () -> Void) -> any ScheduledJob {
    count += 1
    let j = Job(at: now + max(0, ms), order: count, run: job)
    jobs.append(j)
    return j
  }
  var pending: Int { jobs.filter { $0.run != nil }.count }

  func advance(_ ms: Double) async {
    let end = now + ms
    await settle()
    while let next = jobs.filter({ $0.run != nil && $0.at <= end }).min(by: { ($0.at, $0.order) < ($1.at, $1.order) }) {
      now = max(now, next.at)
      jobs.removeAll { $0 === next }
      let run = next.run
      next.run = nil
      run?()
      await settle()
    }
    jobs.removeAll { $0.run == nil }
    now = end
  }
  /// Lets tasks that are ready to run do so.
  func settle() async { for _ in 0..<20 { await Task.yield() } }
}

final class FakeChannel: DataChannel {
  let label: String
  var isOpen = true
  var bufferedAmount: UInt64 = 0
  var onText: (@MainActor (String) -> Void)?
  var onData: (@MainActor (Data) -> Void)?
  var onClose: (@MainActor () -> Void)?
  var onDrain: (@MainActor () -> Void)?
  var texts: [String] = []
  /// Overrides what send(data:) does.
  var take: ((Data) -> Bool)?
  init(_ label: String) { self.label = label }
  func send(text: String) -> Bool {
    texts.append(text)
    return true
  }
  func send(data: Data) -> Bool { take?(data) ?? true }
  var input: [InputMessage] { texts.compactMap { InputMessage.parse($0) } }
  var control: [ControlFromClient] { texts.compactMap { ControlFromClient.parse($0) } }
  @MainActor func deliver(_ m: ControlFromHost) { onText?(m.encode()) }
}

@MainActor final class FakePeer: PeerLink {
  var onLocalCandidate: ((IceCandidate?) -> Void)?
  var onState: ((PeerState) -> Void)?
  var onChannel: ((any DataChannel) -> Void)?
  var log: [String] = []
  var audio = false
  var closed = false
  var refuse = false
  let clock: TestScheduler
  let control = FakeChannel("control"), input = FakeChannel("input"), file = FakeChannel("file"), tunnel = FakeChannel("tunnel")
  init(clock: TestScheduler) { self.clock = clock }

  func accept(offer: String) async throws -> String {
    await withCheckedContinuation { c in _ = clock.after(5) { c.resume() } }
    if refuse { throw CancellationError() }
    log.append("remote \(offer)")
    onLocalCandidate?(IceCandidate(candidate: "local", sdpMid: "0", sdpMLineIndex: 0))
    return "answer/sdp\r\n"
  }
  func add(candidate: IceCandidate?) async { log.append("ice \(candidate?.candidate ?? "end")") }
  func setAudioEnabled(_ enabled: Bool) { audio = enabled }
  func stats() async -> LinkStats? { LinkStats(fps: 60) }
  func close() {
    closed = true
    log.append("close")
  }

  nonisolated static let display = DisplayInfo(id: "a", name: "1", width: 1920, height: 1080, primary: true)
  /// The channels open one by one, and the welcome comes through as soon as its own is there.
  func open(_ permissions: Permissions = .all, displays: [DisplayInfo] = [display], features: Set<Feature>? = nil,
            quality: QualityPreset = .balanced) {
    onChannel?(input)
    onChannel?(control)
    control.deliver(.welcome(hostName: "書房電腦", permissions: permissions, displays: displays, activeDisplayId: "a", quality: quality, features: features))
    onChannel?(file)
    if features?.contains(.tunnel) == true { onChannel?(tunnel) }
  }
}

final class FakeSocket: SignalSocket {
  var onOpen: (@MainActor () -> Void)?
  var onText: (@MainActor (String) -> Void)?
  var onClose: (@MainActor () -> Void)?
  var opened = false
  var closed = false
  let host: FakeHost
  init(_ host: FakeHost) { self.host = host }
  func open() {
    let host = self.host
    Task { @MainActor in host.opened(self) }
  }
  func send(_ text: String) {
    let host = self.host
    Task { @MainActor in host.receive(self, text) }
  }
  func close() { closed = true }
}

/// Signaling server and host in one, behind a pretend WebSocket.
@MainActor final class FakeHost: LinkFactory {
  let id = "123456789"
  var password = "correct"
  var tokens: Set<String> = []
  var methods: [AuthMethod] = [.password, .token, .prompt]
  /// Answers connects with this error.
  var refuse: SignalErrorCode?
  /// Asks for this code after the password.
  var code: String?
  /// What the server says when it is asked to wake this host.
  var woken: FromServer = .clientWoken(helpers: 1)
  /// Keys of these requests.
  var wakes: [String] = []
  /// Fails every login with this.
  var failWith: (AuthFailReason, Double?)?
  /// An impostor that accepts any login without knowing the password.
  var forgeProof = false
  /// A man in the middle that changes the offer.
  var tamperOffer = false
  var unreachable = false
  /// Lets a test change what is relayed to the client.
  var rewrite: ((PeerFromHost) -> PeerFromHost)?

  let clock: TestScheduler
  var peers: [FakePeer] = []
  var received: [PeerFromClient] = []
  var ended: [SessionEndReason] = []
  var urls: [URL] = []
  var connects = 0
  /// Whoever answers on the own network proves itself with this; nil: nobody answers.
  var doorKey: String?
  var socket: FakeSocket?
  var session: Data?
  var refusePeer = false
  private var ctx: DeskCrypto.Context?
  private var sessionId = ""
  private var proof = ""
  private let salt = DeskCrypto.toBase64Url(Data(repeating: 5, count: 16))

  init(clock: TestScheduler) { self.clock = clock }

  /// Stands in for PBKDF2, which has tests of its own.
  nonisolated static func derive(_ password: String, _ salt: String, _ iterations: Int) -> Data {
    DeskCrypto.sessionKey(Data(password.utf8), .init(hostId: salt, method: .password, clientNonce: "\(iterations)", hostNonce: "", deviceId: ""))
  }

  func makeSocket(url: URL) -> any SignalSocket {
    urls.append(url)
    return FakeSocket(self)
  }
  var ice: [[IceServer]] = []
  func makePeer(iceServers: [IceServer]) -> any PeerLink {
    ice.append(iceServers)
    let p = FakePeer(clock: clock)
    p.refuse = refusePeer
    peers.append(p)
    return p
  }

  var types: [String] {
    received.map { m in
      switch m {
      case .hello: return "hello"
      case .auth: return "auth"
      case .code: return "code"
      case .answer: return "sdp"
      case .ice: return "ice"
      }
    }
  }
  var answers: [(sdp: String, mac: String)] { received.compactMap { if case let .answer(sdp, mac) = $0 { return (sdp, mac) } else { return nil } } }

  func opened(_ s: FakeSocket) {
    if s.closed { return }
    if unreachable { return s.onClose?() ?? () }
    s.opened = true
    s.onOpen?()
  }
  var lastRelay = ""
  /// What came with every request for a computer.
  var passes: [String?] = []
  func emit(_ msg: FromServer) {
    let s = socket
    if case .relay = msg { lastRelay = msg.encode() }
    Task { @MainActor in if s?.closed == false { s?.onText?(msg.encode()) } }
  }
  func relay(_ msg: PeerFromHost) { emit(.relay(sessionId: sessionId, data: (rewrite?(msg) ?? msg).json)) }
  func offer(_ sdp: String) {
    let mac = session.map { DeskCrypto.sdpMac($0, .offer, sdp) } ?? ""
    relay(.offer(sdp: tamperOffer ? sdp + "\r\na=fingerprint:evil" : sdp, mac: mac))
  }
  func dropSocket() {
    socket?.closed = true
    socket?.onClose?()
  }

  func receive(_ s: FakeSocket, _ text: String) {
    guard let msg = ToServer.parse(text) else {
      Issue.record("client sent an invalid message: \(text.prefix(80))")
      return
    }
    switch msg {
    case let .clientConnect(_, hostId, pass):
      connects += 1
      passes.append(pass)
      socket = s
      if let refuse { return emit(.error(code: refuse, message: nil)) }
      if hostId != id { return emit(.error(code: .hostOffline, message: nil)) }
      sessionId = DeskCrypto.randomToken(12)
      session = nil
      emit(.clientConnected(sessionId: sessionId, iceServers: []))
    case .relay(_, let data):
      guard let peer = PeerFromClient.parse(data) else {
        Issue.record("client sent an invalid peer message")
        return
      }
      received.append(peer)
      onPeer(peer)
    case .sessionEnd(_, let reason): ended.append(reason)
    case let .clientProve(_, id, nonce):
      guard let doorKey else { return }
      let proof = FromServer.clientProof(mac: DeskCrypto.lanProof(doorKey, hostId: id, nonce: nonce))
      Task { @MainActor in if !s.closed { s.onText?(proof.encode()) } }
    case let .clientWake(_, _, key, pass):
      wakes.append(key)
      passes.append(pass)
      Task { @MainActor in if !s.closed { s.onText?(woken.encode()) } }
    case .hostRegister: break
    }
  }

  private func onPeer(_ msg: PeerFromClient) {
    if case let .hello(nonce, _, device, _) = msg {
      let c = DeskCrypto.Context(hostId: id, method: .password, clientNonce: nonce, hostNonce: DeskCrypto.randomToken(24), deviceId: device)
      ctx = c
      relay(.challenge(Challenge(hostNonce: c.hostNonce, salt: salt, iterations: 50_000, hostName: "書房電腦", methods: methods)))
    }
    if case .code(let mac) = msg, let session, let code {
      if mac == DeskCrypto.codeProof(session, code) { accept() } else { askForCode(retry: true) }
      return
    }
    guard case let .auth(method, mac) = msg, var c = ctx else { return }
    c.method = method
    ctx = c
    if let (reason, retry) = failWith { return relay(.authFail(reason: reason, retryAfterMs: retry)) }
    if method == .prompt {
      relay(.authPending)
      _ = clock.after(1) { [self] in
        relay(.authOk(mac: "", permissions: .all))
        offer("v=0\r\noffer")
      }
      return
    }
    let keys = method == .password ? [Self.derive(password, salt, 50_000)] : tokens.compactMap(DeskCrypto.fromBase64Url)
    guard let key = keys.first(where: { DeskCrypto.safeEqual(DeskCrypto.clientProof($0, c), mac) }) ?? (forgeProof ? Data(count: 32) : nil) else {
      return relay(.authFail(reason: .wrongCredentials, retryAfterMs: nil))
    }
    session = DeskCrypto.sessionKey(key, c)
    proof = DeskCrypto.hostProof(key, c)
    if code != nil, method == .password { askForCode(retry: false) } else { accept() }
  }
  private func accept() {
    relay(.authOk(mac: proof, permissions: .all))
    offer("v=0\r\noffer")
  }
  private func askForCode(retry: Bool) { relay(.authCode(mac: proof, retry: retry)) }
}
