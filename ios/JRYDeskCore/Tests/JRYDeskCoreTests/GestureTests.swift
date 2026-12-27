import Testing
@testable import JRYDeskCore

private func kind(_ a: GestureAction) -> String { String("\(a)".prefix { $0 != "(" }) }
private func kinds(_ a: [GestureAction]) -> [String] { a.map(kind) }
private func p(_ id: Int, _ x: Double, _ y: Double) -> GesturePoint { GesturePoint(id: id, x: x, y: y) }

@MainActor @Suite struct GestureTests {
  let g = GestureRecognizer()

  // MARK: one finger

  @Test func tapsImmediatelyOnTouchUp() {
    #expect(g.down(1, x: 100, y: 50, t: 0) == [])
    #expect(g.move([p(1, 104, 52)], t: 30) == [])
    #expect(g.up(1, t: 80) == [.tap(x: 100, y: 50, count: 1)])
    #expect(g.nextDeadline() == nil)
  }
  @Test func doubleTapAtTheSamePosition() {
    _ = g.down(1, x: 100, y: 50, t: 0)
    _ = g.up(1, t: 60)
    _ = g.down(2, x: 112, y: 58, t: 200)
    #expect(g.up(2, t: 260) == [.tap(x: 100, y: 50, count: 2)])
  }
  @Test(arguments: [(100.0, 400.0), (200.0, 200.0)]) func lateOrFarTapIsANewOne(_ x: Double, _ t: Double) {
    _ = g.down(1, x: 100, y: 50, t: 0)
    _ = g.up(1, t: 60)
    _ = g.down(1, x: x, y: 50, t: t)
    #expect(g.up(1, t: t + 50) == [.tap(x: x, y: 50, count: 1)])
  }
  @Test func longPressFiresOnceWhileDown() {
    _ = g.down(1, x: 10, y: 20, t: 1000)
    #expect(g.nextDeadline() == 1500)
    #expect(g.tick(1499) == [])
    #expect(g.tick(1500) == [.longPress(x: 10, y: 20)])
    #expect(g.move([p(1, 90, 90)], t: 1600) == [])
    #expect(g.up(1, t: 1700) == [])
  }
  @Test func longPressWithoutTimer() {
    _ = g.down(1, x: 10, y: 20, t: 0)
    #expect(kinds(g.up(1, t: 900)) == ["longPress"])
  }
  @Test func movesWithoutTapping() {
    _ = g.down(1, x: 0, y: 0, t: 0)
    #expect(g.move([p(1, 20, 0)], t: 20) == [.move(x: 20, y: 0, dx: 20, dy: 0, dt: 20)])
    #expect(g.tick(2000) == [])
    #expect(g.move([p(1, 25, 5)], t: 30) == [.move(x: 25, y: 5, dx: 5, dy: 5, dt: 10)])
    #expect(kinds(g.up(1, t: 40)) == ["moveEnd"])
  }

  // MARK: tap, then drag

  private func start() {
    _ = g.down(1, x: 100, y: 100, t: 0)
    _ = g.up(1, t: 50)
    _ = g.down(1, x: 102, y: 100, t: 150)
  }
  @Test func dragPressesFollowsAndReleases() {
    start()
    #expect(g.move([p(1, 122, 100)], t: 180) == [.dragStart(x: 102, y: 100, dx: 20, dy: 0), .dragMove(x: 122, y: 100, dx: 20, dy: 0, dt: 30)])
    #expect(kinds(g.move([p(1, 130, 100)], t: 190)) == ["dragMove"])
    #expect(g.up(1, t: 200) == [.dragEnd(x: 130, y: 100, cancelled: false)])
  }
  @Test func dragWhenHeldStill() {
    start()
    #expect(g.tick(650) == [.dragStart(x: 102, y: 100, dx: 0, dy: 0)])
    #expect(kinds(g.up(1, t: 700)) == ["dragEnd"])
  }
  @Test func dragIgnoresAnAddedFinger() {
    start()
    _ = g.move([p(1, 130, 100)], t: 180)
    #expect(g.down(2, x: 300, y: 300, t: 200) == [])
    #expect(g.move([p(2, 340, 340)], t: 210) == [])
    #expect(kinds(g.move([p(1, 140, 100), p(2, 350, 340)], t: 220)) == ["dragMove"])
    #expect(kinds(g.up(1, t: 230)) == ["dragEnd"])
    #expect(g.move([p(2, 0, 0)], t: 240) == [])
    #expect(g.up(2, t: 250) == [])
    #expect(!g.active)
  }
  @Test func dragSurvivesTheExtraFingerLiftingFirst() {
    start()
    _ = g.move([p(1, 130, 100)], t: 180)
    _ = g.down(2, x: 300, y: 300, t: 200)
    #expect(g.up(2, t: 210) == [])
    #expect(kinds(g.move([p(1, 140, 100)], t: 220)) == ["dragMove"])
    #expect(kinds(g.up(1, t: 230)) == ["dragEnd"])
  }
  @Test func dragEndsOnCancel() {
    start()
    _ = g.move([p(1, 130, 100)], t: 180)
    #expect(g.cancel() == [.dragEnd(x: 130, y: 100, cancelled: true)])
    #expect(g.up(1, t: 200) == [])
    #expect(g.cancel() == [])
  }
  @Test func dragEndsWhenTheSameFingerComesDownTwice() {
    start()
    _ = g.move([p(1, 130, 100)], t: 180)
    #expect(kinds(g.down(1, x: 10, y: 10, t: 900)) == ["dragEnd"])
    #expect(kinds(g.up(1, t: 950)) == ["tap"])
  }

  // MARK: two fingers

  private func two() {
    _ = g.down(1, x: 100, y: 100, t: 0)
    _ = g.down(2, x: 200, y: 100, t: 20)
  }
  @Test func twoFingerTapDoesNothing() {
    two()
    #expect(g.up(1, t: 90) == [])
    #expect(g.up(2, t: 110) == [])
    _ = g.down(1, x: 100, y: 100, t: 200)
    #expect(g.up(1, t: 240) == [.tap(x: 100, y: 100, count: 1)])
  }
  @Test func twoFingersPanAndZoomTogether() {
    two()
    #expect(g.move([p(1, 100, 130), p(2, 200, 130)], t: 120) == [.pinchStart, .pinch(x: 150, y: 130, scale: 1, dx: 0, dy: 30)])
    // The distance at which it is seen to be a zoom is where the zoom starts, or the picture would jump.
    #expect(g.move([p(1, 110, 140), p(2, 230, 140)], t: 130) == [.pinch(x: 170, y: 140, scale: 1, dx: 20, dy: 10)])
    #expect(g.move([p(1, 50, 140), p(2, 290, 140)], t: 140) == [.pinch(x: 170, y: 140, scale: 2, dx: 0, dy: 0)])
    #expect(g.up(2, t: 150) == [.pinchEnd(cancelled: false)])
    // The finger that stays behind does not take over the cursor.
    #expect(g.move([p(1, 200, 200)], t: 160) == [])
    #expect(g.up(1, t: 170) == [])
  }
  @Test func nothingIsLostWhileWaitingForAThirdFinger() {
    two()
    #expect(g.move([p(1, 100, 80), p(2, 200, 80)], t: 40) == [])
    #expect(g.move([p(1, 100, 60), p(2, 200, 60)], t: 110) == [.pinchStart, .pinch(x: 150, y: 60, scale: 1, dx: 0, dy: -40)])
  }
  @Test func thePictureDoesNotBreatheWhilePanning() {
    two()
    #expect(g.move([p(1, 100, 130), p(2, 206, 130)], t: 120) == [.pinchStart, .pinch(x: 153, y: 130, scale: 1, dx: 3, dy: 30)])
    #expect(g.move([p(1, 100, 130), p(2, 216, 130)], t: 140) == [.pinch(x: 158, y: 130, scale: 1, dx: 5, dy: 0)])
  }
  @Test func twoFingersNeverScroll() {
    two()
    var all: [GestureAction] = []
    for i in 1...30 { all += g.move([p(1, 100, 100 - Double(i) * 8), p(2, 200, 100 - Double(i) * 8)], t: 20 + Double(i) * 16) }
    all += g.up(1, t: 520) + g.up(2, t: 530)
    #expect(Set(kinds(all)) == ["pinchStart", "pinch", "pinchEnd"])
  }
  @Test func aLateThirdFingerDoesNotDisturbAZoom() {
    two()
    _ = g.move([p(1, 60, 100), p(2, 240, 100)], t: 120)
    #expect(g.down(3, x: 300, y: 300, t: 400) == [])
    #expect(g.up(3, t: 420) == [])
    #expect(kinds(g.move([p(1, 50, 100), p(2, 250, 100)], t: 440)) == ["pinch"])
    #expect(g.up(1, t: 460) == [.pinchEnd(cancelled: false)])
  }

  // MARK: three fingers

  /// They land one after another, as fingers do.
  private func three(_ gap: Double = 20) {
    _ = g.down(1, x: 100, y: 100, t: 0)
    _ = g.down(2, x: 200, y: 100, t: gap)
    _ = g.down(3, x: 300, y: 130, t: gap * 2)
  }
  @Test(arguments: [[1, 2, 3], [1, 3, 2], [2, 1, 3], [2, 3, 1], [3, 1, 2], [3, 2, 1]]) func threeFingerTapInAnyOrder(_ order: [Int]) {
    let x = [1: 100.0, 2: 200.0, 3: 300.0]
    for (i, id) in order.enumerated() { #expect(g.down(id, x: x[id]!, y: 100, t: Double(i) * 45) == []) }
    #expect(g.tick(600) == [])
    #expect(g.move([p(order[0], x[order[0]]! + 4, 103)], t: 130) == [])
    #expect(g.up(order[1], t: 200) == [])
    #expect(g.up(order[0], t: 215) == [])
    #expect(g.up(order[2], t: 230) == [.threeTap(x: 200, y: 100)])
    #expect(!g.active && g.nextDeadline() == nil)
  }
  @Test func threeFingersHeldTooLongAreNoTap() {
    three()
    _ = g.up(1, t: 300)
    _ = g.up(2, t: 310)
    #expect(g.up(3, t: 900) == [])
  }
  @Test func aFingerThatLeavesBeforeTheThirdMakesNothing() {
    two()
    #expect(g.up(1, t: 60) == [])
    #expect(g.down(3, x: 300, y: 100, t: 80) == [])
    #expect(g.move([p(2, 200, 40), p(3, 300, 40)], t: 200) == [])
    #expect(g.up(2, t: 220) == [])
    #expect(g.up(3, t: 230) == [])
    #expect(!g.active)
  }
  @Test func aFingerLiftedEarlyLeavesNoZoomBehind() {
    three()
    #expect(g.up(3, t: 90) == [])
    #expect(g.move([p(1, 40, 100), p(2, 300, 100)], t: 200) == [])
    #expect(g.up(1, t: 210) == [])
    #expect(g.up(2, t: 220) == [])
  }
  @Test func threeFingersScroll() {
    three()
    // Where the third finger joined is where the scrolling starts; the change of the middle is no movement.
    #expect(g.move([p(1, 100, 130), p(2, 200, 130), p(3, 300, 160)], t: 60) == [.scrollStart(x: 200, y: 110), .scroll(dx: 0, dy: 30)])
    #expect(g.move([p(1, 100, 100), p(2, 200, 100), p(3, 300, 130)], t: 80) == [.scroll(dx: 0, dy: -30)])
    #expect(kinds(g.up(2, t: 90)) == ["scrollEnd"])
    #expect(g.move([p(1, 0, 0), p(3, 300, 300)], t: 100) == [])
    #expect(g.up(1, t: 110) == [])
    #expect(g.up(3, t: 120) == [])
  }
  @Test func scrollingNeedsNoWaiting() {
    three(5)
    #expect(kinds(g.move([p(1, 100, 80), p(2, 200, 80), p(3, 300, 110)], t: 20)) == ["scrollStart", "scroll"])
  }
  @Test func aFourthFingerMayRestOnTheGlass() {
    three()
    _ = g.move([p(1, 100, 130), p(2, 200, 130), p(3, 300, 160)], t: 60)
    #expect(g.down(4, x: 350, y: 500, t: 80) == [])
    #expect(g.move([p(4, 350, 300)], t: 90) == [])
    #expect(g.up(4, t: 100) == [])
    #expect(g.move([p(1, 100, 160), p(2, 200, 160), p(3, 300, 190)], t: 110) == [.scroll(dx: 0, dy: 30)])
  }
  @Test func fourFingersMeanNothing() {
    three()
    #expect(g.down(4, x: 350, y: 100, t: 60) == [])
    #expect(g.move([p(1, 100, 200), p(2, 200, 200), p(3, 300, 200), p(4, 350, 200)], t: 120) == [])
    for id in 1...4 { #expect(g.up(id, t: 130) == []) }
  }
  @Test func aZoomThatWasAThreeFingerSwipeIsTakenBack() {
    two()
    #expect(kinds(g.move([p(1, 100, 80), p(2, 200, 80)], t: 110)) == ["pinchStart", "pinch"])
    #expect(g.down(3, x: 300, y: 80, t: 150) == [.pinchEnd(cancelled: true)])
    #expect(kinds(g.move([p(1, 100, 50), p(2, 200, 50), p(3, 300, 50)], t: 170)) == ["scrollStart", "scroll"])
    #expect(kinds(g.up(1, t: 180)) == ["scrollEnd"])
  }
  @Test(arguments: [(104.0, -1.0), (400.0, 0.0)]) func flingVelocity(_ liftAt: Double, _ vy: Double) {
    three(5)
    for i in 1...5 {
      let up = Double(i) * 16
      _ = g.move([p(1, 100, 100 - up), p(2, 200, 100 - up), p(3, 300, 130 - up)], t: 20 + up)
    }
    #expect(g.up(1, t: liftAt).first == .scrollEnd(vx: 0, vy: vy))
  }
  @Test func aMovingFingerJoinedByOthersNeverTaps() {
    _ = g.down(1, x: 100, y: 100, t: 0)
    _ = g.move([p(1, 130, 100)], t: 20)
    #expect(kinds(g.down(2, x: 230, y: 100, t: 40)) == ["moveEnd"])
    #expect(g.down(3, x: 330, y: 100, t: 50) == [])
    #expect(g.up(1, t: 60) == [])
    #expect(g.up(2, t: 70) == [])
    #expect(g.up(3, t: 80) == [])
  }
  @Test func threeFingersRightAfterATapAreNoDrag() {
    _ = g.down(1, x: 100, y: 100, t: 0)
    _ = g.up(1, t: 40)
    #expect(g.down(1, x: 100, y: 100, t: 120) == [])
    #expect(g.down(2, x: 200, y: 100, t: 130) == [])
    #expect(g.down(3, x: 300, y: 100, t: 140) == [])
    #expect(kinds(g.move([p(1, 100, 60), p(2, 200, 60), p(3, 300, 60)], t: 160)) == ["scrollStart", "scroll"])
  }
  @Test func cancelEndsAScrollWithoutInertia() {
    three()
    _ = g.move([p(1, 100, 130), p(2, 200, 130), p(3, 300, 160)], t: 60)
    #expect(g.cancel() == [.scrollEnd(vx: 0, vy: 0)])
  }

  @Test func randomSequencesPairStartsWithEnds() {
    var seed = 7
    func rnd(_ n: Int) -> Int {
      seed = seed * 48271 % 2_147_483_647
      return seed % n
    }
    var t = 0.0, drag = 0, scroll = 0, pinch = 0, bad = 0
    var down = Set<Int>()
    func check(_ list: [GestureAction]) {
      for a in list {
        switch a {
        case .dragStart: drag += 1
        case .dragEnd: drag -= 1
        case .scrollStart: scroll += 1
        case .scrollEnd: scroll -= 1
        case .pinchStart: pinch += 1
        case .pinchEnd: pinch -= 1
        case .pinch: if pinch != 1 { bad += 1 }
        default: break
        }
        if !(0...1).contains(drag) || !(0...1).contains(scroll) || !(0...1).contains(pinch) || pinch + drag + scroll > 1 { bad += 1 }
      }
    }
    for i in 0..<20_000 {
      t += Double(rnd(i % 50 == 0 ? 800 : 60))
      let id = rnd(4), op = rnd(20), size = i % 7 == 0 ? 400 : 60
      if op == 0 {
        check(g.cancel())
        down.removeAll()
      } else if op < 6 {
        check(g.down(id, x: Double(rnd(size)), y: Double(rnd(size)), t: t))
        down.insert(id)
      } else if op < 11 {
        check(g.up(id, t: t))
        down.remove(id)
      } else { check(g.move([p(id, Double(rnd(size)), Double(rnd(size)))], t: t)) }
      if down.isEmpty, drag != 0 || scroll != 0 || pinch != 0 || g.active { bad += 1 }
    }
    #expect(bad == 0)
  }
}
