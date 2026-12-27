import Foundation
import Testing
@testable import JRYDeskCore

private let all = Set(Feature.allCases)

@MainActor @Suite struct CodeTests {
  let r = SessionRig()
  init() { r.host.code = "123456" }

  @Test func asksForTheCodeAfterTheHostHasProvedItself() async {
    r.connect("correct")
    await r.phase(.code)
    #expect(r.c.state.error == nil && r.host.peers.isEmpty)
    r.c.submitCode("000000")
    await r.until("refusal") { r.c.state.error == .wrongCode }
    #expect(r.c.state.phase == .code)
    r.c.submitCode(" 123 456 ")
    await r.peer().open()
    #expect(r.c.state.phase == .connected && r.c.state.verified && r.c.state.error == nil)
    #expect(Array(r.host.types.prefix(4)) == ["hello", "auth", "code", "code"])
    #expect(!r.host.received.contains { "\($0)".contains("123456") } && r.host.connects == 1)
  }
  @Test func recoveryCodesMayBeTypedAnyWay() async {
    r.host.code = "ABCD-EFGH"
    r.connect("correct")
    await r.phase(.code)
    r.c.submitCode("abcdefgh")
    _ = await r.peer()
  }
  @Test func anImpostorGetsNoCode() async {
    r.host.rewrite = { if case let .authCode(_, retry) = $0 { return .authCode(mac: DeskCrypto.randomToken(), retry: retry) } else { return $0 } }
    r.connect("correct")
    await r.until("end") { r.c.state.error == .hostUnverified }
    #expect(!r.phases.contains(.code))
  }
  @Test func startsOverWhenTheHostStopsWaiting() async {
    r.connect("correct")
    await r.phase(.code)
    await r.run(60_000)
    #expect(r.c.state.phase == .code)
    r.host.dropSocket()
    #expect(r.c.state.phase == .auth && r.c.state.error == .authTimeout)
    r.c.submitCode("123456")
    #expect(r.c.state.phase == .auth && r.c.state.error == .authTimeout)
  }
  @Test func aLockoutWhileEnteringCodes() async {
    r.connect("correct")
    await r.phase(.code)
    r.host.rewrite = { if case .authCode = $0 { return .authFail(reason: .locked, retryAfterMs: 60_000) } else { return $0 } }
    r.c.submitCode("1")
    await r.until("lockout") { r.c.state.error == .authLocked }
    #expect(r.c.state.phase == .auth)
  }
}

@MainActor @Suite struct FeatureTests {
  let r = SessionRig()
  private var toast: String { r.c.state.toasts.last?.text ?? "" }

  @Test func movesToTheDesktopAtOnceWhenSomeoneSignsIn() async {
    let pc = await r.connected(token: DeskCrypto.randomToken(), features: all)
    pc.control.deliver(.bye(.handoff))
    #expect(r.c.state.phase == .reconnecting && r.c.state.handoff)
    await r.run(5)
    #expect(r.host.connects == 2)
    await r.peer(2).open()
    #expect(r.c.state.phase == .connected && !r.c.state.handoff)
  }
  @Test func anOldHostGetsNothingNew() async {
    let pc = await r.connected()
    #expect(r.c.state.features.isEmpty && !r.c.state.can(.draw, \.draw) && r.c.state.quality == .balanced)
    #expect(pc.control.control.allSatisfy { if case .ping = $0 { return true } else { return false } })
    if case let .hello(_, _, _, features)? = r.host.received.first { #expect(features == all) } else { Issue.record("no hello") }
  }
  @Test func choosesAutomaticQualityWhereThereIsOne() async {
    let pc = await r.connected(token: DeskCrypto.randomToken(), features: all)
    #expect(pc.control.control.contains(.setQuality(.auto)) && r.c.state.quality == .auto)
    r.c.setQuality(.smooth)
    pc.onState?(.failed)
    let next = await r.peer(2)
    next.open(features: all, quality: .auto)
    #expect(next.control.control.contains(.setQuality(.smooth)))
  }
  @Test func peopleDeskAndPrivacy() async {
    let pc = await r.connected(token: DeskCrypto.randomToken(), features: all)
    var me = Person(id: "me", name: "iPhone", input: true, recording: false), other = Person(id: "x", name: "小美的 iPad", input: true, recording: false)
    pc.control.deliver(.people(you: "me", [me]))
    #expect(r.c.state.toasts.isEmpty)
    pc.control.deliver(.people(you: "me", [me, other]))
    #expect(toast == "小美的 iPad 也連上了這台電腦")
    me.recording = true
    other.recording = true
    pc.control.deliver(.people(you: "me", [me, other]))
    #expect(toast == "小美的 iPad 開始錄影" && r.c.state.people.count == 2 && r.c.state.you == "me")
    pc.control.deliver(.desk(.lock, service: true))
    #expect(r.c.state.desk == DeskState(place: .lock, service: true))
    r.c.setPrivacy(true)
    #expect(pc.control.control.last == .privacy(true) && !r.c.state.privacy)
    pc.control.deliver(.privacy(true))
    #expect(r.c.state.privacy)
    pc.onState?(.failed)
    #expect(r.c.state.people.isEmpty && r.c.state.desk == DeskState())
    await r.peer(2).open(features: all)
    #expect(!r.c.state.privacy && toast == "黑屏已解除")
  }
  @Test func keyedAndLastingToasts() async {
    r.c.toast("一", stay: true, key: "a")
    r.c.toast("二", stay: true, key: "b")
    r.c.toast("三", stay: true, key: "a")
    r.c.toast("四")
    r.c.toast("五")
    #expect(r.c.state.toasts.map(\.text) == ["二", "三", "四", "五"])
    await r.run(4100)
    #expect(r.c.state.toasts.map(\.text) == ["二", "三"])
    r.c.dismissToast(r.c.state.toasts[0].id)
    #expect(r.c.state.toasts.map(\.text) == ["三"])
  }
  @Test func manyDocumentsWait() async {
    for i in 0..<12 { r.c.toast("文件 \(i)", stay: true, key: "print \(i)") }
    r.c.toast("訊息")
    #expect(r.c.state.toasts.count == 13)
  }
  @Test func permissionNamesAreNotShown() async {
    let pc = await r.connected()
    for key in ["input", "tunnel", "record"] {
      pc.control.deliver(.notice(.permissionDenied, detail: key))
      #expect(toast == "沒有這項權限（PD-702）")
    }
  }
}

@MainActor @Suite struct WakeTests {
  let r = SessionRig()
  private let wake = WakeInfo(macs: ["00:11:22:33:44:55"], broadcasts: ["192.168.1.255"], key: DeskCrypto.randomToken())
  private func known() {
    r.store.touchHost(r.host.id, name: "書房電腦", server: r.server)
    r.store.setWake(r.host.id, wake)
    r.host.refuse = .hostOffline
  }

  @Test func remembersHowToWakeAComputer() async {
    let pc = await r.connected(features: all)
    pc.control.deliver(.wake(wake))
    #expect(r.store.host(r.host.id)?.wake == wake)
    #expect(Store(defaults: r.defaults, secure: r.secure).host(r.host.id)?.wake == wake)
  }
  @Test func asksEveryoneAndConnectsWhenItAnswers() async {
    known()
    r.c.wake(server: r.server, hostId: r.host.id)
    #expect(r.c.state.phase == .waking)
    await r.run(100)
    #expect(r.nearby == [wake] && r.host.wakes == [wake.key])
    await r.run(30_000)
    #expect((8...11).contains(r.host.connects) && r.c.state.phase == .waking)
    r.host.refuse = nil
    await r.run(4000)
    #expect(r.c.state.phase == .auth && r.c.state.error == nil)
    r.c.submitPassword("correct", trust: false)
    await r.peer().open()
    #expect(r.c.state.phase == .connected)
  }
  @Test func givesUpAfterAMinuteAndAHalf() async {
    known()
    r.host.woken = .error(code: .noHelper, message: nil)
    r.c.wake(server: r.server, hostId: r.host.id)
    await r.run(85_000)
    #expect(r.c.state.phase == .waking)
    await r.run(15_000)
    #expect(r.c.state.phase == .ended && r.c.state.error == .wakeFailed)
    let n = r.host.connects
    #expect(n <= 30)
    await r.run(60_000)
    #expect(r.host.connects == n)
  }
  @Test func canBeCancelledAndNeedsToKnowHow() async {
    known()
    r.c.wake(server: r.server, hostId: r.host.id)
    await r.run(5000)
    r.c.disconnect()
    let n = r.host.connects
    await r.run(20_000)
    #expect(r.host.connects == n && r.c.state.phase == .idle)
    r.c.wake(server: r.server, hostId: "987654321")
    #expect(r.c.state.phase == .ended && r.c.state.error == .wakeFailed)
  }
  @Test func waitsInTheBackground() async {
    known()
    r.c.wake(server: r.server, hostId: r.host.id)
    await r.run(100)
    r.c.didEnterBackground()
    await r.run(20_000)
    #expect(r.host.connects == 0)
    r.host.refuse = nil
    r.c.willEnterForeground()
    await r.phase(.auth)
  }
  @Test func magicPacket() {
    let p = Waker.magicPacket("00:1a:ff:33:44:55")
    #expect(p.count == 102 && p.prefix(6) == Data(repeating: 0xFF, count: 6))
    for i in 0..<16 { #expect(Array(p[(6 + 6 * i)..<(12 + 6 * i)]) == [0, 0x1A, 0xFF, 0x33, 0x44, 0x55]) }
  }
  @Test func packetsGoOnlyToTheOwnNetwork() throws {
    let home = Waker.Network(address: [192, 168, 1, 23], mask: [255, 255, 255, 0])
    let lan = try ServerAddress("192.168.1.5"), far = try ServerAddress("https://desk.example.com"), cloud = try ServerAddress("https://8.8.8.8")
    let near = Waker.targets(wake, server: far, own: [home])
    #expect(near.count == 254 && near.contains("192.168.1.1") && near.contains("192.168.1.254") && !near.contains("192.168.1.255"))
    #expect(Waker.targets(wake, server: lan, own: [home]).first == "192.168.1.5" && Waker.targets(wake, server: lan, own: [home]).count == 254)
    #expect(Waker.targets(wake, server: cloud, own: [.init(address: [10, 0, 0, 2], mask: [255, 0, 0, 0])]).isEmpty)
  }
}

@MainActor private final class Recorder: SessionPlatform {
  final class Tape: Recording {
    var stops = 0
    func stop() async throws { stops += 1 }
  }
  let tape = Tape()
  var refuse = false
  var broke: (() -> Void)?
  var size: [Int] = []
  func record(_ peer: any PeerLink, width: Int, height: Int, sound: Bool, failed: @escaping @MainActor () -> Void) async throws -> any Recording {
    size = [width, height]
    if refuse { throw CancellationError() }
    broke = failed
    return tape
  }
  func clipArrived(_ offer: ClipState.Offered) {}
  func printArrived(_ offer: Offer, _ files: [URL]) {}
}

@MainActor @Suite struct RecordingTests {
  let r = SessionRig()
  private let p = Recorder()
  init() { r.c.platform = p }

  @Test func tellsEveryoneAndStopsWithThePermission() async {
    let pc = await r.connected(features: all)
    r.c.startRecording()
    r.c.startRecording()
    await r.run()
    #expect(r.c.state.recordingSince != nil && p.size == [1920, 1080])
    #expect(pc.control.control.filter { $0 == .recording(true) }.count == 1)
    var fewer = Permissions.all
    fewer.record = false
    pc.control.deliver(.permissions(fewer))
    await r.run()
    #expect(p.tape.stops == 1 && pc.control.control.last == .recording(false))
    #expect(r.c.state.toasts.last?.text == "錄影已停止並存檔")
    r.c.startRecording()
    #expect(r.c.state.recordingSince == nil)
  }
  @Test func savesWhenTheLinkIsLostOrTheRecorderBreaks() async {
    let pc = await r.connected(token: DeskCrypto.randomToken(), features: all)
    r.c.startRecording()
    await r.run()
    p.broke?()
    await r.run()
    #expect(p.tape.stops == 1 && r.c.state.recordingSince == nil && r.c.state.toasts.last?.text == "錄影中斷，已存檔")
    r.c.startRecording()
    await r.run()
    pc.onState?(.failed)
    await r.run()
    #expect(p.tape.stops == 2 && r.c.state.recordingSince == nil)
  }
  @Test func stoppedBeforeItBeganAndRefused() async {
    let pc = await r.connected(features: all)
    r.c.startRecording()
    r.c.stopRecording()
    await r.run()
    #expect(p.tape.stops == 1 && r.c.state.recordingSince == nil)
    p.refuse = true
    r.c.startRecording()
    await r.run()
    #expect(r.c.state.recordingSince == nil && pc.control.control.last == .recording(false) && r.c.state.toasts.last?.text == "無法開始錄影")
  }
}

@MainActor @Suite struct PenTests {
  @Test func sendsBatchesAndUndoesAFalseStart() async throws {
    let r = SessionRig()
    var sent: [ControlFromClient] = []
    let pc = await r.connected(features: all)
    let pen = Pen(style: PenStyle(color: "#ff0000", width: 0.004), clock: r.clock) { sent.append($0) }
    pen.down(0.1, 0.1)
    pen.move(0.1, 0.10001) // nothing new
    pen.move(0.2, 0.2)
    #expect(sent.isEmpty && pen.drawing)
    await r.run(41)
    guard case let .draw(id, _, _, points, end)? = sent.first, sent.count == 1 else {
      Issue.record("\(sent)")
      return
    }
    #expect(points == [0.1, 0.1, 0.2, 0.2] && !end)
    pen.move(1.5, -1)
    pen.up()
    #expect(sent.last == .draw(id: id, color: "#ff0000", width: 0.004, points: [1, 0], end: true))
    #expect(pen.echo(1000).count == 1)
    await r.run(2000)
    #expect(pen.echo(1000).isEmpty)
    sent = []
    // Two fingers: nothing has been sent, so there is nothing to undo.
    pen.down(0.5, 0.5)
    pen.cancel()
    #expect(sent.isEmpty && pen.echo(1000).isEmpty)
    pen.down(0.5, 0.5)
    await r.run(50)
    pen.cancel()
    #expect(sent.count == 3 && sent[2] == .drawUndo)
    if case let .draw(_, _, _, _, end) = sent[1] { #expect(end) }
    sent = []
    pen.down(0, 0)
    for i in 1...200 { pen.move(Double(i) / 200, 0) }
    if case let .draw(_, _, _, points, _)? = sent.first { #expect(points.count == 400 && sent.count == 1) }
    pen.clear()
    #expect(sent.last == .drawClear)
    r.c.makePen(pen.style).undo()
    #expect(pc.control.control.last == .drawUndo)
    for m in sent { #expect(ControlFromClient.parse(m.encode()) == m) }
    #expect(!PenStyle(color: "#ffffff", width: 0.0199).highlighter && PenStyle(color: "#ffffff", width: 0.02).highlighter)
  }
}

@MainActor @Suite struct LanTests {
  let r = SessionRig()
  private let lan = LanInfo(addresses: ["10.0.0.5", "192.168.7.9"], port: 8471, key: DeskCrypto.randomToken())
  private let door = URL(string: "ws://192.168.7.9:8471/ws")!
  private var server: URL { r.server.webSocketURL }
  private func known() {
    r.store.touchHost(r.host.id, name: "書房電腦", server: r.server)
    r.store.setLan(r.host.id, lan)
    r.host.doorKey = lan.key
  }

  @Test func learnsTheWayAndTakesItTheNextTime() async {
    r.host.doorKey = lan.key
    let pc = await r.connected(features: Set(Feature.allCases))
    pc.control.deliver(.lan(lan))
    #expect(Store(defaults: r.defaults, secure: r.secure).lan(r.host.id) == lan)
    r.c.disconnect()
    await r.run(300)
    r.connect("correct")
    _ = await r.peer(2)
    #expect(r.host.urls == [server, door])
    // It goes with the computer.
    r.c.disconnect()
    r.store.removeHost(r.host.id)
    #expect(r.store.lan(r.host.id) == nil)
  }
  @Test func saysNothingToAnotherComputerThere() async {
    known()
    r.host.doorKey = DeskCrypto.randomToken()
    r.connect()
    await r.phase(.auth)
    #expect(r.host.urls == [door, server] && r.host.connects == 1)
    // And leaves it alone for a while.
    r.connect()
    await r.phase(.auth)
    #expect(r.host.urls == [door, server, server])
    await r.run(5 * 60_000)
    r.connect()
    await r.run(5)
    #expect(r.host.urls.count > 3 && r.host.urls[3] == door)
  }
  @Test func takesTheServerWhenNothingAnswersOrOutside() async {
    known()
    r.host.doorKey = nil
    r.connect()
    await r.run(700)
    #expect(r.host.urls == [door])
    await r.run(200)
    #expect(r.c.state.phase == .auth && r.host.urls == [door, server])
    r.c.disconnect()
    await r.run(5 * 60_000)
    r.own = [Waker.Network(address: [192, 168, 8, 20], mask: [255, 255, 255, 0])]
    r.connect()
    await r.phase(.auth)
    #expect(r.host.urls == [door, server, server])
  }
  @Test func knowsItsOwnNetworks() {
    let home = Waker.Network(address: [192, 168, 1, 20], mask: [255, 255, 254, 0])
    #expect(["192.168.0.9", "192.168.1.1", "192.168.2.9", "192.168.1.20", "10.0.0.1", "x"].map(home.reaches) == [true, true, false, false, false, false])
    #expect(!Waker.Network(address: [10, 1, 2, 3], mask: [255, 255, 255, 255]).reaches("10.1.2.4"))
  }
}
