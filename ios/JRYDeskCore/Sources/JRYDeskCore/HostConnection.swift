import Foundation

/// One attempt: signaling, authentication, WebRTC. Never reused; reconnecting makes a new one.
@MainActor final class HostConnection {
  enum Event {
    case challenge(Challenge)
    case pending
    case codeWanted(retry: Bool)
    case authenticated(AuthMethod, Permissions)
    case authFailed(AuthFailReason, retryAfterMs: Double?)
    case control(ControlFromHost)
    case fileChannel(any DataChannel)
    case tunnelChannel(any DataChannel)
    /// ICE lost contact; it may still come back.
    case unstable(Bool)
    /// The computer did not answer on this network; it goes on through the server.
    case doorMissed
    /// Final. Sent once; the connection is closed.
    case closed(FailureCode)
  }

  /// On the same network the answer is a matter of milliseconds.
  static let doorMs = 800.0
  static let serverTimeoutMs = 10_000.0
  static let challengeTimeoutMs = 10_000.0
  static let authTimeoutMs = 20_000.0
  static let promptTimeoutMs = 45_000.0
  static let mediaTimeoutMs = 25_000.0
  static let unstableLimitMs = 6_000.0
  static let inputBacklogBytes: UInt64 = 8 * 1024
  /// Candidates are not authenticated, so a hostile server must not be able to pile them up.
  static let maxCandidates = 500

  private let hostId: String
  private let url: URL
  private let pass: String?
  private let door: Door?
  private let links: any LinkFactory
  private let clock: any CoreScheduler
  private var handshake: Handshake!
  var onEvent: ((Event) -> Void)?

  private var socket: (any SignalSocket)?
  private var socketOpen = false
  private var sessionId: String?
  private var iceServers: [IceServer] = []
  private(set) var isClosed = false
  private var established = false
  private var timer: (any ScheduledJob)?
  private var unstableTimer: (any ScheduledJob)?
  private var doorTimer: (any ScheduledJob)?
  /// Without the server, from one device to the other.
  private(set) var direct = false

  private var input: (any DataChannel)?
  private var control: (any DataChannel)?
  private var remoteReady = false
  private var answerSent = false
  private var candidates = 0
  private var remoteIce: [IceCandidate?] = []
  private var localIce: [IceCandidate?] = []
  private var queue: [@MainActor () async throws -> Void] = []
  private var working = false
  private(set) var peer: (any PeerLink)?
  private var peerState = PeerState.connecting

  init(hostId: String, deviceId: String, clientName: String, features: Set<Feature>, url: URL, pass: String? = nil, door: Door? = nil, links: any LinkFactory,
       clock: any CoreScheduler, derive: @escaping KeyDeriver) {
    self.hostId = hostId
    self.url = url
    self.pass = pass
    self.door = door
    self.links = links
    self.clock = clock
    handshake = Handshake(hostId: hostId, deviceId: deviceId, clientName: clientName, features: features, derive: derive) { [weak self] in
      self?.onHandshake($0)
    }
  }

  /// True while the host waits for (another) password.
  var readyForCredential: Bool { !isClosed && handshake.readyForCredential }
  var readyForCode: Bool { !isClosed && handshake.readyForCode }

  func start() {
    if let door { knock(door) } else { enter() }
  }

  /// First at the computer itself. Whatever goes wrong there leads to the server.
  private func knock(_ door: Door) {
    let nonce = DeskCrypto.randomToken(16)
    var proven = false
    let s = links.makeSocket(url: door.url)
    socket = s
    let miss: @MainActor () -> Void = { [weak self, weak s] in
      guard let self, let s, !self.isClosed, !self.direct, self.socket === s else { return }
      self.doorTimer?.cancel()
      self.dropSocket()
      self.onEvent?(.doorMissed)
      self.enter()
    }
    doorTimer = clock.after(Self.doorMs) { miss() }
    s.onOpen = { [weak self] in
      guard let self else { return }
      self.socketOpen = true
      self.sendServer(.clientProve(v: Limits.protocolVersion, hostId: self.hostId, nonce: nonce))
    }
    s.onClose = miss
    s.onText = { [weak self, weak s] text in
      guard let self, let s else { return }
      let msg = FromServer.parse(text)
      if !proven {
        // Anything but the proof: someone else has this address here.
        guard case .clientProof(let mac)? = msg, mac == DeskCrypto.lanProof(door.key, hostId: self.hostId, nonce: nonce) else { return miss() }
        proven = true
        self.sendServer(.clientConnect(v: Limits.protocolVersion, hostId: self.hostId))
      } else if case .clientConnected? = msg {
        self.doorTimer?.cancel()
        self.direct = true
        s.onText = { [weak self] in self?.onServer($0) }
        s.onClose = { [weak self] in self?.onSocketClosed() }
        self.onServer(text)
      } else {
        miss()
      }
    }
    s.open()
  }

  private func enter() {
    arm(Self.serverTimeoutMs, .serverUnreachable)
    let s = links.makeSocket(url: url)
    socket = s
    s.onOpen = { [weak self] in
      guard let self else { return }
      self.socketOpen = true
      self.sendServer(.clientConnect(v: Limits.protocolVersion, hostId: self.hostId, pass: self.pass))
    }
    s.onText = { [weak self] in self?.onServer($0) }
    s.onClose = { [weak self] in self?.onSocketClosed() }
    s.open()
  }

  private func onSocketClosed() {
    let opened = socketOpen
    socket = nil
    socketOpen = false
    // Picture and input do not pass through the server, so an established session goes on without it.
    if !established { fail(opened ? .signalLost : .serverUnreachable) }
  }

  private func dropSocket() {
    guard let s = socket else { return }
    socket = nil
    socketOpen = false
    s.onOpen = nil
    s.onText = nil
    s.onClose = nil
    s.close()
  }

  func authenticate(_ cred: Credential) {
    guard readyForCredential else { return }
    arm(cred.method == .prompt ? Self.promptTimeoutMs : Self.authTimeoutMs, .noResponse)
    handshake.authenticate(cred)
  }

  func submitCode(_ code: String) {
    guard readyForCode else { return }
    arm(Self.authTimeoutMs, .noResponse)
    handshake.submitCode(code)
  }

  /// Called once the host's welcome has arrived: from here on only the peer connection matters.
  func markEstablished() {
    established = true
    clearTimer()
  }

  @discardableResult func sendInput(_ msg: InputMessage) -> Bool { send(input, msg.encode) }
  @discardableResult func sendControl(_ msg: ControlFromClient) -> Bool { send(control, msg.encode) }
  private func send(_ ch: (any DataChannel)?, _ text: () -> String) -> Bool {
    guard let ch, ch.isOpen else { return false }
    return ch.send(text: text())
  }
  var inputCongested: Bool { (input?.bufferedAmount ?? 0) > Self.inputBacklogBytes }
  /// False when the peer connection is already known to be dead.
  var alive: Bool {
    !isClosed && peer != nil && control?.isOpen == true && peerState != .failed && peerState != .closed && peerState != .disconnected
  }

  /// Ends the session on purpose, without a `closed` event.
  func close(_ reason: SessionEndReason = .clientLeft, sayBye: Bool = true) {
    if isClosed { return }
    let bye = sayBye && sendControl(.bye)
    shutdown(reason, delay: bye ? 200 : 0)
  }

  private func fail(_ code: FailureCode, _ reason: SessionEndReason = .error) {
    if isClosed { return }
    shutdown(reason, delay: 0)
    onEvent?(.closed(code))
  }

  private func shutdown(_ reason: SessionEndReason, delay: Double) {
    isClosed = true
    clearTimer()
    unstableTimer?.cancel()
    doorTimer?.cancel()
    handshake.dispose()
    queue.removeAll()
    if let sessionId { sendServer(.sessionEnd(sessionId: sessionId, reason: reason)) }
    dropSocket()
    guard let p = peer else { return }
    p.onLocalCandidate = nil
    p.onState = nil
    p.onChannel = nil
    for ch in [input, control] {
      ch?.onClose = nil
      ch?.onText = nil
    }
    // A moment for `bye` and the last button releases to leave.
    if delay > 0 { _ = clock.after(delay) { p.close() } } else { p.close() }
  }

  private func arm(_ ms: Double, _ code: FailureCode) {
    clearTimer()
    timer = clock.after(ms) { [weak self] in self?.fail(code, .timeout) }
  }
  private func clearTimer() {
    timer?.cancel()
    timer = nil
  }

  private func sendServer(_ msg: ToServer) {
    if socketOpen { socket?.send(msg.encode()) }
  }
  private func relay(_ msg: PeerFromClient) {
    if let sessionId { sendServer(.relay(sessionId: sessionId, data: msg.json)) }
  }

  private func onHandshake(_ e: Handshake.Event) {
    switch e {
    case .send(let m): relay(m)
    case .challenge(let c):
      clearTimer()
      onEvent?(.challenge(c))
    case .pending:
      arm(Self.promptTimeoutMs, .authTimeout)
      onEvent?(.pending)
    case let .codeWanted(retry):
      clearTimer()
      onEvent?(.codeWanted(retry: retry))
    case let .authenticated(method, permissions, ice):
      if let ice { iceServers = ice }
      arm(Self.mediaTimeoutMs, .webrtcFailed)
      onEvent?(.authenticated(method, permissions))
    case let .failed(reason, retry):
      clearTimer()
      onEvent?(.authFailed(reason, retryAfterMs: retry))
    case .untrusted(let code): fail(code, .authFailed)
    }
  }

  private func onServer(_ text: String) {
    guard !isClosed, let msg = FromServer.parse(text) else { return }
    switch msg {
    case let .clientConnected(id, ice):
      if sessionId != nil { return }
      sessionId = id
      iceServers = ice
      arm(Self.challengeTimeoutMs, .noResponse)
      handshake.start()
    case let .error(code, _):
      if !established { fail(FailureCode(code)) }
    case let .sessionEnd(id, reason):
      if id == sessionId { onSessionEnd(reason) }
    case let .relay(id, data):
      if id == sessionId { onPeer(data) }
    case .hostRegistered, .hostPlan, .sessionNew, .clientProof, .clientWoken, .hostWake: break
    }
  }

  private func onSessionEnd(_ reason: SessionEndReason) {
    sessionId = nil
    // Only explicit decisions end a running session; `host-left` just means the host lost the server.
    let decided = reason == .closedByHost || reason == .replaced || reason == .busy
    if !established || decided { fail(FailureCode(reason)) }
  }

  private func onPeer(_ data: JSON) {
    guard let msg = PeerFromHost.parse(data) else { return }
    switch msg {
    case let .offer(sdp, mac):
      guard handshake.acceptOffer(sdp: sdp, mac: mac) else { return }
      enqueue { [weak self] in try await self?.answer(sdp) }
    case .ice(let candidate):
      guard handshake.authenticated, candidates < Self.maxCandidates else { return }
      candidates += 1
      enqueue { [weak self] in
        guard let self else { return }
        if self.remoteReady { await self.peer?.add(candidate: candidate) } else { self.remoteIce.append(candidate) }
      }
    default: handshake.handle(msg)
    }
  }

  /// Offers and candidates are applied strictly one after the other.
  private func enqueue(_ job: @escaping @MainActor () async throws -> Void) {
    queue.append(job)
    if working { return }
    working = true
    Task { @MainActor in
      while !self.isClosed, !self.queue.isEmpty {
        let job = self.queue.removeFirst()
        do { try await job() } catch { self.fail(.webrtcFailed) }
      }
      self.working = false
    }
  }

  private func answer(_ sdp: String) async throws {
    let pc = peer ?? createPeer()
    let local = try await pc.accept(offer: sdp)
    if isClosed { return }
    remoteReady = true
    let waiting = remoteIce
    remoteIce = []
    for c in waiting {
      await pc.add(candidate: c)
      if isClosed { return }
    }
    // The MAC must cover exactly the text that is sent.
    relay(.answer(sdp: local, mac: handshake.signAnswer(local)))
    answerSent = true
    let ready = localIce
    localIce = []
    for c in ready { relay(.ice(c)) }
  }

  private func createPeer() -> any PeerLink {
    let pc = links.makePeer(iceServers: iceServers)
    peer = pc
    pc.onLocalCandidate = { [weak self] c in
      guard let self else { return }
      let c = c.flatMap { $0.candidate.isEmpty ? nil : $0 }
      if self.answerSent { self.relay(.ice(c)) } else { self.localIce.append(c) }
    }
    pc.onChannel = { [weak self] in self?.adoptChannel($0) }
    pc.onState = { [weak self] in self?.onState($0) }
    return pc
  }

  private func onState(_ s: PeerState) {
    if isClosed { return }
    peerState = s
    unstableTimer?.cancel()
    switch s {
    case .failed: fail(established ? .connectionLost : .webrtcFailed)
    case .closed: fail(.connectionLost)
    case .disconnected:
      onEvent?(.unstable(true))
      unstableTimer = clock.after(Self.unstableLimitMs) { [weak self] in self?.fail(.connectionLost) }
    case .connected: onEvent?(.unstable(false))
    case .connecting: break
    }
  }

  private func adoptChannel(_ ch: any DataChannel) {
    if isClosed { return }
    switch ch.label {
    case ChannelLabel.input: input = ch
    case ChannelLabel.control:
      control = ch
      ch.onClose = { [weak self] in self?.fail(.connectionLost) }
      ch.onText = { [weak self] text in
        guard let self, !self.isClosed, let msg = ControlFromHost.parse(text) else { return }
        if case .bye(let reason) = msg { self.fail(FailureCode(reason), .clientLeft) } else { self.onEvent?(.control(msg)) }
      }
    case ChannelLabel.file: onEvent?(.fileChannel(ch))
    case ChannelLabel.tunnel: onEvent?(.tunnelChannel(ch))
    default: break
    }
  }
}
