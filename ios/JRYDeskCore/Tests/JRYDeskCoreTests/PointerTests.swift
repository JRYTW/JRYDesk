import Foundation
import Testing
@testable import JRYDeskCore

@MainActor final class PointerRig {
  var sent: [InputMessage] = []
  var congested = false
  var now = 0.0
  let sender: InputSender
  let view = ViewTransform()
  let p: PointerController
  let g = GestureRecognizer()

  init(_ mode: PointerMode = .touch, mods: [Modifier] = []) {
    final class Box { weak var rig: PointerRig? }
    let box = Box()
    sender = InputSender(transmit: { m in
      #expect(InputMessage.parse(m.encode()) == m)
      box.rig?.sent.append(m)
    }, congested: { box.rig?.congested ?? false })
    view.setStage(width: 960, height: 540, safe: Insets(), keyboard: 0)
    view.setVideo(width: 1920, height: 1080)
    p = PointerController(sender: sender, view: view, displaySize: { (1920, 1080) }, takeModifiers: { mods })
    p.mode = mode
    box.rig = self
  }
  func frame(_ dt: Double = 16) {
    now += dt
    p.frame(now)
    sender.flush()
  }
  func run(_ list: [GestureAction], _ t: Double) { for a in list { p.handle(a, now: t) } }
  func take() -> [InputMessage] {
    defer { sent = [] }
    return sent
  }
}

private func isDown(_ m: InputMessage) -> Bool? {
  switch m {
  case let .button(_, down, _), let .key(_, down): return down
  default: return nil
  }
}

@MainActor @Suite struct PointerTests {
  @Test func clicksWhereTouched() {
    let r = PointerRig()
    r.p.handle(.tap(x: 480, y: 135, count: 1), now: 0)
    let at = NormPoint(x: 0.5, y: 0.25)
    #expect(r.sent == [.button(.left, down: true, at: at), .button(.left, down: false, at: at)])
    _ = r.take()
    r.view.setStage(width: 960, height: 800, safe: Insets(), keyboard: 0)
    r.p.handle(.tap(x: 480, y: 10, count: 1), now: 0)
    #expect(r.sent.isEmpty)
  }
  @Test func clicksAtTheCursorWithModifiersAround() {
    let r = PointerRig(.trackpad, mods: [.control])
    r.p.handle(.longPress(x: 1, y: 1), now: 0)
    #expect(r.sent == [.key(code: "ControlLeft", down: true), .button(.right, down: true, at: nil), .button(.right, down: false, at: nil), .key(code: "ControlLeft", down: false)])
  }
  @Test func mergesMovementPerFrameAndLosesNothingToRounding() {
    let r = PointerRig()
    for _ in 0..<10 { r.sender.moveBy(0.45, -0.45) }
    r.frame()
    #expect(r.take() == [.rel(dx: 4, dy: -4)])
    #expect(!r.sender.needsFlush)
    r.sender.moveBy(0.5, 0)
    r.frame()
    #expect(r.take() == [.rel(dx: 1, dy: 0)])
    r.sender.move(0.1, 0.1)
    r.sender.move(0.2, 0.2)
    #expect(r.sender.needsFlush)
    r.frame()
    #expect(r.take() == [.move(x: 0.2, y: 0.2)])
  }
  @Test func ignoresNonsenseNumbers() {
    let r = PointerRig()
    r.sender.move(.nan, 0)
    r.sender.moveBy(.infinity, 0)
    r.sender.wheel(0, .nan)
    r.sender.moveBy(1e9, 0)
    r.sender.move(-3, 7)
    r.frame()
    #expect(r.take() == [.move(x: 0, y: 1), .rel(dx: 10_000, dy: 0)])
  }
  @Test func holdsMovementBackOnASlowLinkButNotBeforeAClick() {
    let r = PointerRig(.trackpad)
    r.congested = true
    r.sender.moveBy(50, 0)
    r.frame()
    r.sender.moveBy(50, 0)
    r.frame()
    #expect(r.take() == [])
    #expect(r.sender.needsFlush)
    r.sender.click(.left)
    #expect(r.take() == [.rel(dx: 100, dy: 0), .button(.left, down: true, at: nil), .button(.left, down: false, at: nil)])
  }
  @Test func asksForAFrame() {
    let r = PointerRig()
    var asked = 0
    r.sender.onNeedsFlush = { asked += 1 }
    r.sender.moveBy(0.2, 0)
    #expect(asked == 0)
    r.sender.moveBy(3, 0)
    #expect(asked == 1)
    r.sender.enabled = false
    r.sender.moveBy(3, 0)
    r.frame()
    #expect(asked == 1 && r.sent.isEmpty && !r.sender.needsFlush)
  }
  @Test func acceleratesWithSpeed() {
    #expect(PointerController.gain(0.05, 1) < 1)
    #expect(PointerController.gain(2, 1) > 3 * PointerController.gain(0.1, 1))
    #expect(PointerController.gain(100, 1) <= 5)
  }
  @Test func mouseModeIsTheDefault() {
    #expect(PointerController(sender: PointerRig().sender, view: ViewTransform(), displaySize: { (1, 1) }, takeModifiers: { [] }).mode == .trackpad)
    #expect(Prefs().mode == .trackpad)
  }
  @Test func oneFingerLeadsTheCursorInTouchModeAlsoWhenZoomed() {
    let r = PointerRig()
    r.view.zoomAt(480, 270, factor: 2)
    let left = r.view.left
    r.p.handle(.move(x: 480, y: 270, dx: 9, dy: 0, dt: 16), now: 0)
    r.frame()
    #expect(r.take() == [.move(x: 0.5, y: 0.5)])
    #expect(r.view.left == left)
  }
  @Test func threeFingerTapIsTheMiddleButton() {
    let touch = PointerRig()
    touch.p.handle(.threeTap(x: 480, y: 135), now: 0)
    let at = NormPoint(x: 0.5, y: 0.25)
    #expect(touch.sent == [.button(.middle, down: true, at: at), .button(.middle, down: false, at: at)])
    let mouse = PointerRig(.trackpad)
    mouse.p.handle(.threeTap(x: 1, y: 1), now: 0)
    #expect(mouse.sent == [.button(.middle, down: true, at: nil), .button(.middle, down: false, at: nil)])
  }
  @Test(arguments: PointerMode.allCases) func zoomingAndPanningStayOnThePhone(_ mode: PointerMode) {
    let r = PointerRig(mode)
    r.p.handle(.pinch(x: 480, y: 270, scale: 3, dx: 0, dy: 0), now: 0)
    r.p.handle(.pinch(x: 480, y: 270, scale: 1, dx: 25, dy: 0), now: 0)
    r.p.handle(.pinchEnd(cancelled: false), now: 0)
    r.frame()
    #expect(r.view.zoom == 3 && r.view.left == 480 - 480 * 3 + 25)
    #expect(r.sent.isEmpty)
  }
  @Test func aThirdFingerPutsThePictureBack() {
    let r = PointerRig()
    r.view.zoomAt(200, 100, factor: 2)
    let before = r.view.place
    r.p.handle(.pinchStart, now: 0)
    r.p.handle(.pinch(x: 480, y: 270, scale: 1.3, dx: 40, dy: 9), now: 0)
    r.p.handle(.pinch(x: 480, y: 270, scale: 1.2, dx: 4, dy: 9), now: 0)
    #expect(r.view.place != before)
    r.p.handle(.pinchEnd(cancelled: true), now: 0)
    #expect(r.view.place == before)
  }
  @Test func threeFingersInTouchModeScrollWhereTheyCameDown() {
    let r = PointerRig()
    r.p.handle(.scrollStart(x: 240, y: 270), now: 0)
    r.p.handle(.scroll(dx: 0, dy: -30), now: 0)
    r.frame()
    #expect(r.take() == [.move(x: 0.25, y: 0.5), .wheel(dx: 0, dy: 60)])
  }
  @Test func scrollsWithTheFingersAndGlidesToAStop() {
    let r = PointerRig(.trackpad)
    var asked = false
    r.p.onNeedsFrame = { asked = true }
    r.p.handle(.scrollStart(x: 1, y: 1), now: 0)
    r.p.handle(.scroll(dx: 2, dy: -30), now: 0)
    r.p.handle(.scrollEnd(vx: 0, vy: -1), now: 0)
    #expect(asked && r.p.flinging)
    var n = 0
    while n < 300, r.p.flinging || r.sender.needsFlush { r.frame(); n += 1 }
    let wheel = r.sent.compactMap { m -> Double? in if case .wheel(_, let dy) = m { return dy } else { return nil } }
    #expect(wheel.count > 20)
    #expect(wheel.allSatisfy { $0 > 0 })
    #expect(wheel[wheel.count - 1] < wheel[2])
    #expect(!r.p.flinging)
  }
  @Test(arguments: PointerMode.allCases) func dragAfterATapIsNotADoubleClick(_ mode: PointerMode) {
    let r = PointerRig(mode)
    r.run(r.g.down(1, x: 480, y: 270, t: 0), 0)
    r.run(r.g.up(1, t: 50), 50)
    _ = r.take()
    r.run(r.g.down(1, x: 480, y: 270, t: 150), 150)
    r.run(r.g.move([GesturePoint(id: 1, x: 500, y: 270)], t: 170), 170)
    if mode == .touch { #expect(r.sent[0] == .button(.left, down: true, at: NormPoint(x: 0.5 + 6.0 / 1920, y: 0.5))) }
    else { #expect(Array(r.sent.prefix(2)) == [.rel(dx: 6, dy: 0), .button(.left, down: true, at: nil)]) }
  }
  @Test(arguments: ["cancel", "reset", "permission"]) func leavesNothingPressed(_ how: String) {
    let r = PointerRig(.touch, mods: [.shift])
    r.run(r.g.down(1, x: 480, y: 270, t: 0), 0)
    r.run(r.g.up(1, t: 50), 50)
    r.run(r.g.down(1, x: 480, y: 270, t: 150), 150)
    r.run(r.g.move([GesturePoint(id: 1, x: 520, y: 270)], t: 170), 170)
    #expect(r.sender.holding)
    if how == "permission" { r.sender.enabled = false }
    if how == "reset" { r.p.reset() } else { r.run(r.g.cancel(), 200) }
    #expect(!r.sender.holding)
    #expect(r.sent.filter { isDown($0) == true }.count == r.sent.filter { isDown($0) == false }.count)
  }
  @Test func splitsLongTextWithoutBreakingEmoji() {
    let r = PointerRig()
    let long = String(repeating: "😀", count: 3000)
    r.sender.text(long)
    let parts = r.sent.compactMap { m -> String? in if case .text(let s) = m { return s } else { return nil } }
    #expect(parts.count == 2 && r.sent.count == 2)
    #expect(parts.joined() == long)
    r.sender.text("")
    #expect(r.sent.count == 2)
  }
  @Test func followsTheHostCursorOnlyInTrackpadMode() {
    let r = PointerRig(.touch)
    r.view.zoomAt(480, 270, factor: 3)
    let left = r.view.left
    r.p.onHostCursor(x: 0.9, y: 0.5, inside: true)
    #expect(r.view.left == left)
    r.p.mode = .trackpad
    r.p.onHostCursor(x: 0.9, y: 0.5, inside: false)
    #expect(r.view.left == left)
    r.p.onHostCursor(x: 0.9, y: 0.5, inside: true)
    #expect(r.view.left < left)
  }
  @Test func pansWithTheCursorWithoutWaitingForTheHost() {
    let r = PointerRig(.trackpad)
    r.view.zoomAt(480, 270, factor: 3)
    r.p.onHostCursor(x: 0.5, y: 0.5, inside: true)
    let left = r.view.left
    for i in 0..<80 { r.p.handle(.move(x: 100, y: 100, dx: 20, dy: 0, dt: 16), now: Double(i) * 16) }
    let edge = r.view.left
    #expect(edge < left)
    #expect(abs(edge + r.view.contentWidth - r.view.width) < 0.01)
    // What the host says about a moment ago does not pull the picture back; another display does.
    r.p.onHostCursor(x: 0.85, y: 0.5, inside: true)
    #expect(r.view.left == edge)
    r.p.onHostCursor(x: 0.02, y: 0.5, inside: true)
    #expect(abs(r.view.left) < 0.01)
  }
}

@MainActor @Suite struct ViewTests {
  func make(_ w: Double = 400, _ h: Double = 800, _ safe: Insets = Insets(), _ kb: Double = 0) -> ViewTransform {
    let v = ViewTransform()
    v.setStage(width: w, height: h, safe: safe, keyboard: kb)
    v.setVideo(width: 1600, height: 900)
    return v
  }
  func near(_ a: Double, _ b: Double, _ e: Double = 0.005) -> Bool { abs(a - b) < e }

  @Test func letterboxesAndCentres() {
    let v = make()
    #expect([v.contentWidth, v.contentHeight, v.left, v.top] == [400, 225, 0, 287.5])
    #expect(v.toNorm(200, 400) == NormPoint(x: 0.5, y: 0.5))
    #expect(v.toNorm(0, 287.5) == NormPoint(x: 0, y: 0))
    #expect(v.toNorm(100, 0) == NormPoint(x: 0.25, y: 0))
    #expect(v.toNorm(999, 999) == NormPoint(x: 1, y: 1))
    #expect(v.contains(100, 280, margin: 24))
    #expect(!v.contains(100, 100, margin: 24))
  }
  @Test func safeBeforeTheFirstFrame() {
    let v = ViewTransform()
    #expect(v.toNorm(5, 5) == NormPoint(x: 0, y: 0))
    #expect(!v.contains(5, 5) && !v.pannable)
    v.setVideo(width: 0, height: 0)
    #expect(v.fit == 0)
  }
  @Test func keepsThePointUnderThePinchCentre() {
    let v = make(800, 450)
    let before = v.toNorm(120, 350)
    v.zoomAt(120, 350, factor: 4)
    let after = v.toNorm(120, 350)
    #expect(near(after.x, before.x, 1e-6) && near(after.y, before.y, 1e-6))
  }
  @Test func limitsZoom() {
    let v = make()
    v.zoomAt(100, 300, factor: 100)
    #expect(v.zoom == 6)
    v.zoomAt(100, 300, factor: 0.001)
    #expect([v.zoom, v.left, v.top] == [1, 0, 287.5])
  }
  @Test func clampsPanning() {
    let v = make()
    v.zoomAt(200, 400, factor: 2)
    v.panBy(5000, 0)
    #expect(v.left == 0)
    v.panBy(-5000, 0)
    #expect(v.left == -400)
    #expect(v.toNorm(400, 400).x == 1)
  }
  @Test func avoidsSafeAreas() {
    let v = make(844, 390, Insets(top: 0, right: 47, bottom: 21, left: 47))
    #expect(near(v.contentHeight, 369))
    v.zoomAt(422, 180, factor: 3)
    v.panBy(9999, 9999)
    #expect([v.left, v.top] == [47, 0])
  }
  @Test func makesTheHiddenPartReachableAboveTheKeyboard() {
    let v = make(844, 390, Insets(), 300)
    #expect(v.contentHeight == 390 && v.pannable)
    v.reveal(0.5, 1)
    #expect(v.top + v.contentHeight == 90)
  }
  @Test func followsTheCursorOnlyAsFarAsNeeded() {
    let v = make(800, 450)
    v.zoomAt(400, 225, factor: 3)
    let left = v.left
    v.reveal(0.5, 0.5)
    #expect(v.left == left)
    v.reveal(0.9, 0.5)
    #expect(near(v.left + 0.9 * v.contentWidth, 640))
  }
  @Test func survivesRotationAndResolutionChanges() {
    let v = make()
    v.zoomAt(200, 400, factor: 3)
    v.setVideo(width: 1280, height: 720)
    #expect(v.zoom == 3)
    let c = v.toNorm(200, 400)
    v.setStage(width: 800, height: 400, safe: Insets(), keyboard: 0)
    #expect(near(v.toNorm(400, 200).x, c.x))
    v.setVideo(width: 1080, height: 1920)
    #expect(v.zoom == 1)
  }
}
