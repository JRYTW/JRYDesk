import Foundation
import Testing
@testable import JRYDeskCore

@MainActor final class SessionRig {
  let clock = TestScheduler()
  let host: FakeHost
  let defaults = MemoryStore(), secure = MemoryStore()
  let store: Store
  let c: SessionController
  let server = try! ServerAddress("192.168.1.5")
  var nearby: [WakeInfo] = []
  var own = [Waker.Network(address: [192, 168, 7, 20], mask: [255, 255, 255, 0])]
  var phases: [Phase] = []

  init() {
    host = FakeHost(clock: clock)
    store = Store(defaults: defaults, secure: secure, scheduler: clock)
    c = SessionController(store: store, links: host, clientName: "iPhone", scheduler: clock)
    c.derive = { FakeHost.derive($0, $1, $2) }
    c.ownNetworks = { [weak self] in self?.own ?? [] }
    c.wakeNearby = { [weak self] wake, _ in self?.nearby.append(wake) }
    c.onChange = { [weak self] s in if self?.phases.last != s.phase { self?.phases.append(s.phase) } }
  }
  var saved: String { defaults.text + secure.text }
  func connect(_ password: String? = nil) { c.connect(server: server, hostId: "123456789", password: password) }

  /// Lets everything happen that needs no waiting beyond `ms` of pretend time.
  func run(_ ms: Double = 20) async { await clock.advance(ms) }
  func until(_ what: String, _ ok: () -> Bool) async {
    for _ in 0..<500 {
      if ok() { return }
      // PBKDF2 stand-ins still run on another thread, so real time has to pass as well.
      try? await Task.sleep(nanoseconds: 1_000_000)
      await clock.advance(1)
    }
    Issue.record("never happened: \(what), phase \(c.state.phase), error \(c.state.error?.rawValue ?? "none")")
  }
  func phase(_ p: Phase) async { await until("\(p)") { c.state.phase == p } }
  func peer(_ n: Int = 1) async -> FakePeer {
    await until("answer \(n)") { host.answers.count >= n }
    return host.peers.last ?? FakePeer(clock: clock)
  }
  func connected(token: String? = nil, trust: Bool = false, features: Set<Feature>? = nil, permissions: Permissions = .all) async -> FakePeer {
    if let token { host.tokens = [token] }
    connect()
    await phase(.auth)
    c.submitPassword("correct", trust: trust)
    let p = await peer()
    p.open(permissions, features: features)
    if let token, features != nil { p.control.deliver(.token(token: token, expiresAt: nil, persistent: false)) }
    return p
  }
}

/// Holds a key derivation until the test lets it finish.
actor Gate {
  private var isOpen = false
  private var waiting: [CheckedContinuation<Void, Never>] = []
  func wait() async { if !isOpen { await withCheckedContinuation { waiting.append($0) } } }
  func open() {
    isOpen = true
    waiting.forEach { $0.resume() }
    waiting = []
  }
}

@MainActor @Suite struct LoginTests {
  let r = SessionRig()

  @Test func connectsAndSignsTheAnswer() async throws {
    r.connect()
    await r.phase(.auth)
    r.c.submitPassword("correct", trust: false)
    let pc = await r.peer()
    let a = try #require(r.host.answers.first)
    #expect(a.sdp == "answer/sdp\r\n")
    #expect(a.mac == DeskCrypto.sdpMac(try #require(r.host.session), .answer, a.sdp))
    await r.run()
    #expect(r.host.types == ["hello", "auth", "sdp", "ice"])
    pc.open()
    #expect(r.c.state.phase == .connected && r.c.state.verified)
    #expect(r.phases == [.connecting, .auth, .verifying, .starting, .connected])
    #expect(r.store.hosts.first?.name == "書房電腦" && r.store.hosts.first?.server == r.server)
    #expect(r.host.urls.first?.absoluteString == "ws://192.168.1.5:8470/ws")
    #expect(!r.saved.contains("correct"))
    #expect(await r.c.stats() == LinkStats(fps: 60))
  }

  @Test func tellsTheServerWhoAsks() async {
    let pass = String(repeating: "p", count: 43)
    r.c.pass = { $0 == self.r.server ? pass : nil }
    r.connect()
    await r.phase(.auth)
    #expect(r.host.passes == [pass])
  }

  @Test func usesRealPBKDF2OffTheMainActor() async {
    r.c.derive = { password, salt, n in
      _ = await DeskCrypto.deriveKeyInBackground(password: password, salt: salt, iterations: n)
      return FakeHost.derive(password, salt, n)
    }
    r.connect("correct")
    // A fast computer is through with it between two looks, so the record counts and not the moment.
    await r.until("verifying") { r.phases.contains(.verifying) }
    // The main actor stays free while the key is derived.
    var ticks = 0
    while r.host.answers.isEmpty, ticks < 5000 {
      ticks += 1
      try? await Task.sleep(nanoseconds: 1_000_000)
      await r.clock.advance(1)
    }
    #expect(r.host.answers.count == 1)
  }

  @Test func wrongPasswordCanBeCorrectedOnTheSameChallenge() async {
    r.connect("wrong")
    await r.until("error") { r.c.state.error == .authWrongCredentials }
    #expect(r.c.state.phase == .auth && r.host.peers.isEmpty)
    r.c.submitPassword("correct", trust: false)
    _ = await r.peer()
    #expect(r.host.connects == 1)
  }

  @Test func usesTheRelayThatTheHostNamesAfterTheLogin() async {
    let relay = [IceServer(urls: ["turn:t.example"], username: "u", credential: "c")]
    r.host.rewrite = { if case let .authOk(mac, p, _) = $0 { return .authOk(mac: mac, permissions: p, iceServers: relay) } else { return $0 } }
    r.connect("correct")
    _ = await r.peer()
    #expect(r.host.ice == [relay])
  }

  @Test func abortsWhenTheHostCannotProveItself() async {
    r.host.forgeProof = true
    r.connect("my-secret")
    await r.phase(.ended)
    #expect(r.c.state.error == .hostUnverified)
    #expect(r.host.peers.isEmpty && r.host.types == ["hello", "auth"])
    #expect(!r.host.received.contains { $0.encode().contains("my-secret") })
    await r.run()
    #expect(r.host.ended == [.authFailed])
  }

  @Test func abortsOnAnEmptyProof() async {
    r.host.rewrite = { if case .authFail = $0 { return .authOk(mac: "", permissions: .all) } else { return $0 } }
    r.connect("wrong")
    await r.phase(.ended)
    #expect(r.c.state.error == .hostUnverified)
  }

  @Test func abortsOnATamperedOfferBeforeWebRTC() async {
    r.host.tamperOffer = true
    r.connect("correct")
    await r.phase(.ended)
    #expect(r.c.state.error == .offerTampered)
    #expect(r.host.peers.isEmpty && r.host.types == ["hello", "auth"])
  }

  @Test func abortsOnAnOfferWithoutMac() async {
    r.host.rewrite = { if case let .offer(sdp, _) = $0 { return .offer(sdp: sdp, mac: "") } else { return $0 } }
    r.connect("correct")
    await r.phase(.ended)
    #expect(r.c.state.error == .offerTampered)
  }

  @Test func ignoresSdpAndIceBeforeAuthentication() async {
    r.connect()
    await r.phase(.auth)
    r.host.offer("v=0 early")
    r.host.relay(.ice(IceCandidate(candidate: "early", sdpMid: "0", sdpMLineIndex: 0)))
    r.host.relay(.authOk(mac: "", permissions: .all))
    await r.run(30)
    #expect(r.host.peers.isEmpty && r.c.state.phase == .auth)
  }

  @Test func queuesIceUntilTheRemoteDescriptionIsSet() async {
    // The candidate overtakes the offer.
    r.host.rewrite = { [host = r.host] m in
      if case .offer = m { host.relay(.ice(IceCandidate(candidate: "one", sdpMid: "0", sdpMLineIndex: 0))) }
      return m
    }
    r.connect("correct")
    await r.phase(.starting)
    r.host.relay(.ice(IceCandidate(candidate: "two", sdpMid: "0", sdpMLineIndex: 0)))
    r.host.relay(.ice(nil))
    let pc = await r.peer()
    await r.until("candidates") { pc.log.count == 4 }
    #expect(pc.log == ["remote v=0\r\noffer", "ice one", "ice two", "ice end"])
  }

  @Test func aFailingPeerEndsTheAttempt() async {
    r.host.refusePeer = true
    r.connect("correct")
    await r.phase(.ended)
    #expect(r.c.state.error == .webrtcFailed && r.host.peers.first?.closed == true)
  }

  @Test func promptSessionsAreUnverifiedAndSoAreTheirTokens() async {
    let token = DeskCrypto.randomToken()
    r.host.tokens = [token]
    r.connect()
    await r.phase(.auth)
    r.c.requestAccept()
    let pc = await r.peer()
    #expect(r.phases.contains(.pending))
    pc.open()
    pc.control.deliver(.token(token: token, expiresAt: nil, persistent: false))
    #expect(!r.c.state.verified)
    r.connect()
    let second = await r.peer(2)
    second.open()
    #expect(r.c.state.phase == .connected && !r.c.state.verified)
  }

  @Test func neverFallsBackToAPrompt() async {
    r.host.methods = [.prompt]
    r.connect("correct")
    await r.until("error") { r.c.state.error == .authMethodDisabled }
    #expect(r.host.types == ["hello"])
  }

  @Test func reportsALockoutWithItsEnd() async {
    r.host.failWith = (.locked, 90_000)
    r.connect("x")
    await r.until("error") { r.c.state.error == .authLocked }
    #expect(r.c.state.lockedUntil - r.clock.now > 85_000)
    #expect(r.c.state.phase == .auth)
  }

  @Test func blocksPromptsAfterADenial() async {
    r.host.failWith = (.denied, 30_000)
    r.connect()
    await r.phase(.auth)
    r.c.requestAccept()
    await r.until("error") { r.c.state.error == .authDenied }
    #expect(r.c.state.promptBlockedUntil > r.clock.now)
  }

  @Test func keepsAnUnusedPasswordForARetry() async {
    r.host.refuse = .hostOffline
    r.connect("correct")
    await r.phase(.ended)
    #expect(Failures.text(r.c.state.error!).title == "找不到這台電腦")
    r.host.refuse = nil
    r.c.retryNow()
    _ = await r.peer()
  }

  @Test func timesOutAtEveryStage() async {
    r.host.unreachable = true
    r.connect()
    await r.run()
    #expect(r.c.state.error == .serverUnreachable)
    // A host that says nothing.
    r.host.unreachable = false
    r.host.rewrite = { _ in .authPending }
    r.connect()
    await r.run()
    #expect(r.c.state.phase == .connecting)
    await r.run(10_100)
    #expect(r.c.state.error == .noResponse)
    await r.run()
    #expect(r.host.ended.last == .timeout)
  }

  @Test func typingSlowlyIsNoError() async {
    r.connect()
    await r.phase(.auth)
    await r.run(120_000)
    #expect(r.c.state.phase == .auth && r.c.state.error == nil)
    r.host.emit(.sessionEnd(sessionId: "other", reason: .timeout))
    r.host.dropSocket()
    #expect(r.c.state.phase == .auth && r.c.state.error == nil)
    r.c.submitPassword("correct", trust: false)
    _ = await r.peer()
    #expect(r.host.connects == 2)
  }

  @Test func aNewConnectOverridesAPendingLogin() async {
    let gate = Gate()
    r.c.derive = { p, s, n in
      await gate.wait()
      return FakeHost.derive(p, s, n)
    }
    r.connect("correct")
    await r.phase(.verifying)
    r.c.disconnect()
    await gate.open()
    try? await Task.sleep(nanoseconds: 20_000_000)
    await r.run()
    #expect(r.host.types == ["hello"] && r.c.state.phase == .idle)
  }

  @Test func aHandshakeEndedWhileDerivingSaysNothingMore() async {
    let gate = Gate()
    var events = 0
    let h = Handshake(hostId: "123456789", deviceId: "device", clientName: "x", features: [], derive: { p, s, n in
      await gate.wait()
      return FakeHost.derive(p, s, n)
    }) { _ in events += 1 }
    h.start()
    h.handle(.challenge(Challenge(hostNonce: DeskCrypto.randomToken(24), salt: DeskCrypto.randomToken(16), iterations: 50_000, hostName: "x", methods: [.password])))
    #expect(events == 2)
    h.authenticate(.password("correct"))
    await r.run()
    h.dispose()
    await gate.open()
    try? await Task.sleep(nanoseconds: 20_000_000)
    await r.run()
    #expect(events == 2 && !h.readyForCredential)
  }
}

@MainActor @Suite struct ReconnectTests {
  let r = SessionRig()

  @Test func reconnectsWithTheResumeToken() async {
    let token = DeskCrypto.randomToken()
    let pc = await r.connected(token: token)
    pc.control.deliver(.token(token: token, expiresAt: r.clock.now + 600_000, persistent: false))
    #expect(!r.saved.contains(token))
    pc.onState?(.failed)
    #expect(r.c.state.phase == .reconnecting && pc.closed)
    (await r.peer(2)).open()
    #expect(r.c.state.phase == .connected && r.c.state.verified)
    r.c.disconnect()
    #expect(!r.store.remembers("123456789"))
  }

  @Test func refusedTokenGoesBackToThePasswordForm() async {
    let pc = await r.connected()
    pc.control.deliver(.token(token: DeskCrypto.randomToken(), expiresAt: nil, persistent: false))
    pc.control.onClose?()
    await r.phase(.auth)
    #expect(r.c.state.error == .tokenRejected && !r.store.remembers("123456789"))
  }

  @Test func keepsTheTokenWhenTheHostIsLocked() async {
    let token = DeskCrypto.randomToken()
    let pc = await r.connected(token: token)
    pc.control.deliver(.token(token: token, expiresAt: nil, persistent: false))
    r.host.failWith = (.locked, 60_000)
    pc.control.onClose?()
    await r.until("locked") { r.c.state.phase == .auth && r.c.state.error == .authLocked }
    r.host.failWith = nil
    r.c.retry()
    (await r.peer(2)).open()
    #expect(r.c.state.phase == .connected && r.c.state.verified)
  }

  @Test func survivesLosingOnlyTheSignaling() async {
    _ = await r.connected()
    r.host.emit(.error(code: .rateLimited, message: nil))
    await r.run()
    r.host.dropSocket()
    #expect(r.c.state.phase == .connected)
  }

  @Test func hostLeftDoesNotEndARunningSessionButADecisionDoes() async throws {
    _ = await r.connected()
    let s = try #require(r.host.socket)
    s.onText?(#"{"t":"session:end","sessionId":"x","reason":"closed-by-host"}"#)
    #expect(r.c.state.phase == .connected)
    guard case .relay(let id, _)? = FromServer.parse(r.host.lastRelay) else { _ = Issue.record("no relay"); return }
    s.onText?(FromServer.sessionEnd(sessionId: id, reason: .hostLeft).encode())
    #expect(r.c.state.phase == .connected)
  }

  @Test func doesNotReconnectAfterThePCEndedTheSession() async {
    let token = DeskCrypto.randomToken()
    let pc = await r.connected(token: token)
    pc.control.deliver(.token(token: token, expiresAt: nil, persistent: false))
    pc.control.deliver(.bye(.closedByHost))
    #expect(r.c.state.phase == .ended && r.c.state.error == .byeClosedByHost)
    #expect(!r.store.remembers("123456789"))
    await r.run(60_000)
    #expect(r.host.connects == 1)
  }

  @Test func storesNothingForGoodWithoutTrust() async {
    let token = DeskCrypto.randomToken()
    let pc = await r.connected(token: token, trust: false)
    #expect(!pc.control.control.contains(.trust))
    pc.control.deliver(.token(token: token, expiresAt: nil, persistent: true))
    #expect(r.secure.map["pd.trusted"] == nil)
  }

  @Test func storesAPersistentTokenWhenTrusted() async {
    let token = DeskCrypto.randomToken()
    let pc = await r.connected(token: token, trust: true)
    #expect(pc.control.control.contains(.trust))
    pc.control.deliver(.token(token: token, expiresAt: nil, persistent: true))
    r.c.disconnect()
    #expect(r.secure.text.contains(token) && !r.defaults.text.contains(token))
    r.connect()
    _ = await r.peer(2)
    r.c.disconnect()
    r.store.removeHost("123456789")
    #expect(!r.saved.contains(token) && r.store.hosts.isEmpty)
  }

  @Test func releasesOnBackgroundAndStopsInputWithThePermission() async {
    let pc = await r.connected()
    r.c.input.button(.left, down: true)
    r.c.didEnterBackground()
    #expect(pc.input.input.suffix(2) == [.button(.left, down: false, at: nil), .release])
    let n = pc.input.texts.count
    var p = Permissions.all
    p.input = false
    pc.control.deliver(.permissions(p))
    r.c.input.click(.left)
    r.c.input.text("x")
    #expect(pc.input.texts.count == n)
  }

  @Test func releasesAndSaysByeOnDisconnect() async {
    let pc = await r.connected()
    r.c.input.key("ShiftLeft", down: true)
    r.c.disconnect()
    #expect(pc.input.input.suffix(2) == [.key(code: "ShiftLeft", down: false), .release])
    #expect(pc.control.control.last == .bye && !pc.closed)
    await r.run(250)
    #expect(pc.closed && pc.onState == nil && r.host.ended == [.clientLeft])
    #expect(!r.c.input.holding && !r.c.input.enabled)
  }

  @Test func reconnectsWhenTheLinkDiedInTheBackground() async {
    let token = DeskCrypto.randomToken()
    let pc = await r.connected(token: token)
    pc.control.deliver(.token(token: token, expiresAt: nil, persistent: false))
    r.c.didEnterBackground()
    pc.onState?(.disconnected)
    #expect(r.c.state.unstable)
    r.c.willEnterForeground()
    #expect(r.c.state.phase == .reconnecting)
    (await r.peer(2)).open()
    #expect(r.c.state.phase == .connected && !r.c.state.unstable)
  }

  @Test func probesASilentLinkOnReturn() async {
    let token = DeskCrypto.randomToken()
    let pc = await r.connected(token: token)
    pc.control.deliver(.token(token: token, expiresAt: nil, persistent: false))
    r.c.didEnterBackground()
    await r.run(600_000)
    #expect(r.c.state.phase == .connected)
    r.c.willEnterForeground()
    guard case .ping(let id)? = pc.control.control.last else { _ = Issue.record("no ping"); return }
    await r.run(30)
    pc.control.deliver(.pong(id: id))
    #expect(r.c.state.rttMs == 30)
    await r.run(2500)
    #expect(r.c.state.phase == .connected)
    r.c.didEnterBackground()
    r.c.willEnterForeground()
    await r.run(2600)
    #expect(r.c.state.phase == .reconnecting)
  }

  /// Whenever the user comes back within the three seconds between two pings.
  @Test func aLinkThatAnswersSurvivesTheReturn() async {
    let pc = await r.connected()
    func ping() -> Double? {
      for case let .ping(id) in pc.control.control.reversed() { return id }
      return nil
    }
    for _ in 0...30 {
      r.c.didEnterBackground()
      r.c.willEnterForeground()
      var asked = ping()
      var waited = 0
      for _ in 0..<62 {
        await r.run(50)
        waited += 50
        if waited == 400, let asked { pc.control.deliver(.pong(id: asked)) }
        if ping() != asked {
          asked = ping()
          waited = 0
        }
      }
      #expect(r.c.state.phase == .connected)
    }
  }

  @Test func givesUpOnThreeUnansweredPings() async {
    _ = await r.connected()
    await r.run(8900)
    #expect(r.c.state.phase == .connected)
    await r.run(500)
    #expect(r.c.state.phase != .connected)
  }

  @Test func anUnstableLinkRecoversOrIsReplaced() async {
    let pc = await r.connected()
    pc.onState?(.disconnected)
    await r.run(3000)
    pc.onState?(.connected)
    #expect(!r.c.state.unstable)
    pc.onState?(.disconnected)
    await r.run(6100)
    #expect(r.c.state.phase != .connected)
  }

  @Test func waitsForTheForeground() async {
    let token = DeskCrypto.randomToken()
    let pc = await r.connected(token: token)
    pc.control.deliver(.token(token: token, expiresAt: nil, persistent: false))
    r.c.didEnterBackground()
    pc.onState?(.failed)
    await r.run(30_000)
    #expect(r.host.connects == 1 && r.c.state.phase == .reconnecting)
    r.c.willEnterForeground()
    (await r.peer(2)).open()
    #expect(r.c.state.phase == .connected)
  }

  @Test func staysBelowTheServerLimit() async {
    let token = DeskCrypto.randomToken()
    let pc = await r.connected(token: token)
    pc.control.deliver(.token(token: token, expiresAt: nil, persistent: false))
    r.host.refuse = .hostOffline
    let before = r.host.connects
    pc.control.onClose?()
    for _ in 0..<60 {
      r.c.willEnterForeground() // the most eager case: the user keeps switching back
      await r.run(1000)
    }
    let n = r.host.connects - before
    #expect(n > 3 && n <= 10)
    #expect(r.c.state.phase == .reconnecting)
  }

  @Test func givesUpAfterTenMinutes() async {
    let token = DeskCrypto.randomToken()
    let pc = await r.connected(token: token)
    pc.control.deliver(.token(token: token, expiresAt: nil, persistent: false))
    r.host.refuse = .rateLimited
    pc.control.onClose?()
    await r.run(630_000)
    #expect(r.c.state.phase == .ended && r.c.state.error == .connectionLost)
    let n = r.host.connects
    await r.run(120_000)
    #expect(r.host.connects == n && n < 60)
  }

  @Test func restoresChoicesAfterADrop() async {
    let token = DeskCrypto.randomToken()
    let second = DisplayInfo(id: "b", name: "2", width: 800, height: 600, primary: false)
    let pc = await r.connected(token: token)
    pc.control.deliver(.token(token: token, expiresAt: nil, persistent: false))
    r.c.setQuality(.sharp)
    r.c.setDisplay("b")
    r.c.setAudio(true)
    #expect(pc.audio && r.c.state.audio && r.c.state.quality == .sharp)
    pc.onState?(.failed)
    let next = await r.peer(2)
    #expect(!next.audio)
    next.open(displays: [FakePeer.display, second])
    let sent = next.control.control
    #expect(sent.contains(.setAudio(true)) && sent.contains(.setQuality(.sharp)) && sent.contains(.setDisplay(id: "b")))
    #expect(next.audio && r.c.state.audio)
    var p = Permissions.all
    p.audio = false
    next.control.deliver(.permissions(p))
    #expect(!next.audio && !r.c.state.audio)
  }
}

@MainActor @Suite struct ControlTests {
  let r = SessionRig()

  @Test func chatClipboardAndToasts() async {
    let pc = await r.connected()
    pc.control.deliver(.chat(text: "你好", at: 5))
    #expect(r.c.state.unread == 1 && r.c.state.toasts.last?.text == "書房電腦：你好")
    r.c.setChatOpen(true)
    #expect(r.c.state.unread == 0)
    #expect(r.c.sendChat("  " + String(repeating: "字", count: 3000)))
    #expect(!r.c.sendChat(" \n "))
    #expect(r.c.state.chat.map(\.mine) == [false, true] && r.c.state.chat[1].text.utf16.count == 2000)
    pc.control.deliver(.clipboard("秘密"))
    #expect(r.c.state.clipboard?.text == "秘密" && r.c.state.toasts.last?.copy == "秘密")
    #expect(r.c.state.toasts.count == 2)
    #expect(r.c.sendClipboard(String(repeating: "x", count: 70_000)))
    if case .clipboard(let s)? = pc.control.control.last { #expect(s.count == 60_000) } else { Issue.record("no clipboard") }
    await r.run(6100)
    #expect(r.c.state.toasts.isEmpty)
    for i in 0..<600 { pc.control.deliver(.chat(text: "\(i)", at: 0)) }
    #expect(r.c.state.chat.count == 500)
  }

  @Test func notices() async {
    let pc = await r.connected(trust: true)
    func last() -> String { r.c.state.toasts.last?.text ?? "" }
    pc.control.deliver(.notice(.permissionDenied, detail: nil))
    #expect(last().hasPrefix("無法信任這台裝置"))
    pc.control.deliver(.notice(.permissionDenied, detail: "files"))
    #expect(last() == "沒有這項權限（PD-702）")
    pc.control.deliver(.notice(.permissionDenied, detail: "請先解鎖"))
    #expect(last() == "請先解鎖")
    pc.control.deliver(.notice(.actionFailed, detail: nil))
    #expect(last() == "無法完成（PD-703）")
  }

  @Test func cursorUpdatesWithoutRedrawingEverything() async {
    let pc = await r.connected()
    var seen: [RemoteCursor] = []
    var changes = 0
    r.c.onCursor = { seen.append($0) }
    r.c.onChange = { _ in changes += 1 }
    pc.control.deliver(.cursor(x: 0.5, y: 0.25, inside: true))
    let want = RemoteCursor(x: 0.5, y: 0.25, inside: true)
    #expect(seen == [want] && r.c.state.cursor == want && changes == 0)
  }

  @Test func aHostileHostCannotBreakTheApp() async {
    let pc = await r.connected()
    let samples = array(Vectors.all["samples"]).map { array($0) }
    for s in samples where string(s[0]) == "controlFromHost" && !string(s[1]).contains("bye") { pc.control.onText?(string(s[1])) }
    for s in samples where string(s[0]) == "fileFromHost" { pc.file.onText?(string(s[1])) }
    for s in samples where string(s[0]) == "peerFromHost" || string(s[0]) == "fromServer" { r.host.socket?.onText?(string(s[1])) }
    for n in [0, 1, 3, 4, 5, 32 * 1024 + 5] { pc.file.onData?(Data(count: n)) }
    for _ in 0..<2000 { r.host.relay(.ice(IceCandidate(candidate: "flood", sdpMid: nil, sdpMLineIndex: nil))) }
    await r.run()
    #expect(pc.log.count <= HostConnection.maxCandidates + 1)
    #expect(r.c.state.phase == .connected)
  }
}
