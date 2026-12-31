import Foundation
import Testing
@testable import JRYDeskCore

/// Compares with paper.json, written by scripts/paper.mjs with the TypeScript original.
@Suite struct PaperTests {
  static let fixture: JSONObject = {
    guard let url = Bundle.module.url(forResource: "paper", withExtension: "json", subdirectory: "Fixtures"),
          let text = try? String(contentsOf: url, encoding: .utf8), case .object(let o)? = JSON.parse(text) else { fatalError("no paper.json") }
    return o
  }()
  static func number(_ v: JSON?) -> Double {
    if case .number(let d)? = v { return d }
    return .nan
  }

  /// SVG path text of the original as steps; one string can hold several outlines.
  static func steps(_ d: String) -> [PaperStep] {
    var out: [PaperStep] = [], command: Character = " ", text = ""
    func flush() {
      let n = text.split(separator: " ").compactMap { Double($0) }
      switch (command, n.count) {
      case ("M", 2): out.append(.move(PaperPoint(n[0], n[1])))
      case ("L", 2): out.append(.line(PaperPoint(n[0], n[1])))
      case ("C", 6): out.append(.curve(PaperPoint(n[0], n[1]), PaperPoint(n[2], n[3]), to: PaperPoint(n[4], n[5])))
      case ("Z", 0): out.append(.close)
      case (" ", 0): break
      default: Issue.record("cannot read \(command)\(text)")
      }
      text = ""
    }
    for c in d {
      if "MLCZ".contains(c) {
        flush()
        command = c
      } else { text.append(c) }
    }
    flush()
    return out
  }
  /// Sines may differ in the last bit between the two languages, which can tip the rounding to a tenth.
  static func same(_ a: [PaperStep], _ b: [PaperStep]) -> Bool {
    func near(_ p: PaperPoint, _ q: PaperPoint) -> Bool { abs(p.x - q.x) < 0.11 && abs(p.y - q.y) < 0.11 }
    return a.count == b.count && zip(a, b).allSatisfy { x, y in
      switch (x, y) {
      case let (.move(p), .move(q)), let (.line(p), .line(q)): return near(p, q)
      case let (.curve(p1, p2, p), .curve(q1, q2, q)): return near(p1, q1) && near(p2, q2) && near(p, q)
      case (.close, .close): return true
      default: return false
      }
    }
  }
  static func compare(_ scene: PaperScene, _ want: JSON?, _ name: String) {
    let list = array(want).compactMap(\.asObject)
    #expect(scene.sheets.count == list.count, "\(name)")
    for (i, (s, w)) in zip(scene.sheets, list).enumerated() {
      let steps = s.path.steps + (s.opening.map { $0.reversed.steps } ?? [])
      #expect(same(steps, self.steps(string(w["d"]))), "\(name), sheet \(i)")
      #expect(s.ink.rawValue == string(w["ink"]) && abs(s.depth - number(w["depth"])) < 1e-9, "\(name), sheet \(i)")
      #expect(w["hole"] == .bool(s.opening != nil) && w["sun"] == .bool(s.isSun), "\(name), sheet \(i)")
    }
  }
  static func samePalette(_ p: PaperPalette, _ v: JSON?) -> Bool {
    guard case .object(let o)? = v else { return false }
    return PaperInk.allCases.allSatisfy { string(o[$0.rawValue]) == "#" + String(String(p[$0], radix: 16).reversed() + "000000").prefix(6).reversed() }
  }

  @Test func countsTheSameRandomNumbers() {
    for v in array(Self.fixture["seeds"]).compactMap(\.asObject) {
      let seed = PaperSeed.of(string(v["id"]))
      #expect(Double(seed) == Self.number(v["seed"]))
      var r = PaperRandom(seed)
      for n in array(v["random"]) { #expect(r.next() == Self.number(n)) }
    }
  }
  @Test func givesEveryComputerTheSamePicture() {
    let list = array(Self.fixture["hosts"]).compactMap(\.asObject)
    #expect(list.count == 9)
    for v in list {
      let scene = PaperScene.of(hostId: string(v["id"]), width: Self.number(v["w"]), height: Self.number(v["h"]))
      Self.compare(scene, v["sheets"], string(v["id"]))
      #expect(Self.samePalette(scene.palette, v["palette"]))
    }
  }
  @Test func drawsEveryMotif() throws {
    let list = array(Self.fixture["scenes"]).compactMap(\.asObject)
    #expect(list.count == 18)
    for v in list {
      let motif = try #require(PaperScene.Motif(rawValue: string(v["motif"])))
      let scene = PaperScene(width: Self.number(v["w"]), height: Self.number(v["h"]), seed: UInt32(Self.number(v["seed"])), motif: motif, open: Self.number(v["open"]))
      Self.compare(scene, v["sheets"], motif.rawValue)
    }
  }
  @Test func hasTheSameColours() {
    let list = array(Self.fixture["palettes"])
    #expect(list.count == PaperPalette.day.count)
    for (p, v) in zip(PaperPalette.day, list) { #expect(Self.samePalette(p, v)) }
    #expect(Self.samePalette(.night, Self.fixture["night"]))
  }
  @Test func cutsTheSameHandsAndLeaves() {
    for (i, v) in array(Self.fixture["hands"]).enumerated() {
      let parts = PaperHand.parts(i + 1), want = array(v).compactMap(\.asObject)
      #expect(parts.count == want.count)
      for (p, w) in zip(parts, want) {
        #expect(Self.same(p.path.steps, Self.steps(string(w["d"]))) && p.tone.rawValue == string(w["tone"]))
      }
    }
    #expect(Self.same(PaperPath.leaf(length: 158, width: 80).steps, Self.steps(string(Self.fixture["leaf"]))))
    #expect(Self.same(PaperPath.capsule(3, 4, 3, 4, 5).steps, Self.steps(string(Self.fixture["capsule"]))))
  }

  /// Twice the signed area of the polygon through the end points: its sign is the direction.
  static func turn(_ path: PaperPath) -> Double {
    let p = path.steps.compactMap { s -> PaperPoint? in
      switch s {
      case .move(let a), .line(let a), .curve(_, _, let a): return a
      case .close: return nil
      }
    }
    return p.indices.reduce(0) { $0 + p[$1].x * p[($1 + 1) % p.count].y - p[($1 + 1) % p.count].x * p[$1].y }
  }
  @Test func openingsRunAgainstTheirFrame() {
    for s in PaperScene.of(hostId: "482915037", width: 240, height: 150).sheets {
      if let hole = s.opening { #expect(Self.turn(s.path) * Self.turn(hole) < 0) }
    }
    let leaf = PaperPath.leaf(length: 100, width: 40)
    #expect(leaf.reversed.reversed == leaf)
  }

  @Test(arguments: [(335.0, 180.0, 22.0), (60.0, 60.0, 30.0), (120.0, 44.0, 12.0), (44.0, 300.0, 40.0), (900.0, 50.0, 14.0)])
  func cutsAGentleEdge(_ w: Double, _ h: Double, _ r: Double) {
    for seed in 1...20 {
      let path = PaperOutline.path(width: w, height: h, radius: r, wander: 2.5, seed: UInt32(seed))
      #expect(path == PaperOutline.path(width: w, height: h, radius: r, wander: 2.5, seed: UInt32(seed)))
      let ends = path.steps.compactMap { s -> PaperPoint? in
        if case .curve(_, _, let a) = s { return a } else { return nil }
      }
      let r = min(r, w / 2, h / 2)
      var off: [Double] = []
      for p in ends {
        // Distance to the straight rounded rectangle.
        let qx = abs(p.x - w / 2) - w / 2 + r, qy = abs(p.y - h / 2) - h / 2 + r
        off.append(hypot(max(qx, 0), max(qy, 0)) + min(max(qx, qy), 0) - r)
      }
      #expect(off.allSatisfy { abs($0) <= 2.6 })
      #expect(off.max()! - off.min()! > 0.8)
      // No tears: neighbours never differ by more than the paper wanders.
      for i in off.indices { #expect(abs(off[i] - off[(i + 1) % off.count]) < 3.2) }
      #expect(Self.turn(path) > 0)
    }
    #expect(PaperOutline.path(width: 0, height: 0, radius: 5, wander: 2, seed: 1).steps.count == 5)
  }
}

@Suite struct FanTests {
  /// Safe areas of real screens: iPhone SE, 15 Pro, 16 Pro Max, iPad, in both orientations, and a third of an iPad.
  static let screens: [(Double, Double, Double, Double)] = [
    (0, 20, 375, 647), (0, 0, 667, 375), (0, 59, 393, 759), (59, 0, 734, 372), (0, 62, 440, 860), (0, 24, 820, 1136), (0, 24, 1180, 776), (0, 24, 320, 1136),
  ]
  @Test func everyLeafStaysOnTheScreen() {
    for s in Self.screens {
      for right in [false, true] {
        for down in stride(from: 0.0, through: 1, by: 0.1) {
          let x = right ? s.0 + s.2 - 36 : s.0 + 36, y = s.1 + 36 + down * (s.3 - 72)
          let fan = FanLayout(count: 5, x: x, y: y, right: right, area: (s.0, s.1, s.2, s.3))
          #expect(fan.length == FanLayout.leafLength)
          let leaf = PaperPath.leaf(length: fan.length, width: fan.width).points
          for l in fan.leaves {
            for p in leaf {
              let px = fan.origin.x + p.x * cos(l.angle) - p.y * sin(l.angle), py = fan.origin.y + p.x * sin(l.angle) + p.y * cos(l.angle)
              #expect(px >= s.0 - 0.5 && px <= s.0 + s.2 + 0.5 && py >= s.1 - 0.5 && py <= s.1 + s.3 + 0.5, "\(s) \(right) \(down)")
            }
            // Room for a target of 44 points around the text.
            #expect(l.label.x >= s.0 + 32 && l.label.x <= s.0 + s.2 - 32)
          }
          for (a, b) in zip(fan.leaves, fan.leaves.dropFirst()) {
            #expect(a.label.y < b.label.y)
            #expect(hypot(a.label.x - b.label.x, a.label.y - b.label.y) > 68)
          }
        }
      }
    }
  }
  @Test func shrinksWhereThereIsNoRoom() {
    let fan = FanLayout(count: 5, x: 600, y: 100, right: true, area: (0, 0, 640, 240))
    #expect(fan.length < 125 && fan.origin.y == 120)
  }
  @Test func aFingerPicksTheLeafItIsOn() {
    for right in [false, true] {
      let fan = FanLayout(count: 5, x: right ? 339 : 36, y: 330, right: right, area: (0, 20, 375, 647))
      func at(_ i: Int, _ far: Double, _ turn: Double = 0) -> Int? {
        let a = fan.leaves[i].angle + turn * .pi / 180
        return fan.leaf(atX: fan.origin.x + sin(a) * fan.length * far, y: fan.origin.y - cos(a) * fan.length * far)
      }
      for i in 0..<5 {
        #expect(at(i, 0.4) == i && at(i, 0.7) == i && at(i, 1.2) == i && at(i, 0.7, 18) == i && at(i, 0.7, -18) == i)
        #expect(at(i, 0.2) == nil && at(i, 1.5) == nil)
      }
      // Behind the palm.
      #expect(fan.leaf(atX: fan.origin.x + (right ? 60 : -60), y: fan.origin.y) == nil)
    }
  }
  @Test func dragging() {
    let fan = FanLayout(count: 5, x: 36, y: 330, right: false, area: (0, 20, 375, 647))
    var drag = FanDrag(fan, x: 20, y: 330, at: 0)
    // A flick only opens the fan.
    drag.move(x: 146, y: 330, at: 100)
    #expect(drag.hot == nil)
    // The finger rests there, or goes on.
    drag.tick(220)
    #expect(drag.hot == 2)
    drag.move(x: fan.leaves[0].label.x, y: fan.leaves[0].label.y, at: 300)
    #expect(drag.hot == 0)
    drag.move(x: 40, y: 330, at: 400)
    #expect(drag.hot == nil)
  }
  @Test func aFingerThatRushesOnOnlyOpensTheFan() {
    let fan = FanLayout(count: 5, x: 36, y: 330, right: false, area: (0, 20, 375, 647))
    func sweep(_ ms: Double, _ rest: Double) -> Int? {
      var drag = FanDrag(fan, x: 20, y: 330, at: 0)
      for t in stride(from: 0, through: ms, by: 10) { drag.move(x: 20 + 130 * t / ms, y: 330, at: t) }
      return drag.pick(ms + rest)
    }
    #expect([sweep(180, 5), sweep(240, 10), sweep(240, 90), sweep(500, 5)] == [nil, nil, 2, 2])
  }
  @Test func aPalmThatMovesInUnderAStillFingerPicksNothing() {
    let fan = FanLayout(count: 5, x: 36, y: 30, right: false, area: (0, 20, 375, 647))
    #expect(fan.leaf(atX: 34, y: 30) != nil)
    var drag = FanDrag(fan, x: 34, y: 30, at: 0)
    drag.tick(500)
    drag.move(x: 40, y: 36, at: 600)
    #expect(drag.hot == nil)
    drag.move(x: 100, y: 100, at: 700)
    #expect(drag.hot != nil)
  }
}

@MainActor @Suite struct PracticeTests {
  let desk = PracticeDesk()
  let view = ViewTransform()
  let g = GestureRecognizer()
  let pointer: PointerController
  final class Log { var done: [PracticeDesk.Step] = [] }
  let log = Log()

  init() {
    view.setStage(width: 353, height: 420, safe: Insets(), keyboard: 0)
    view.setVideo(width: PracticeDesk.width, height: PracticeDesk.height)
    pointer = PointerController(sender: desk.input, view: view, displaySize: { (PracticeDesk.width, PracticeDesk.height) }, takeModifiers: { [] })
    let log = self.log
    desk.onDone = { log.done.append($0) }
  }
  private func run(_ a: [GestureAction], _ t: Double) {
    for x in a { pointer.handle(x, now: t) }
    desk.input.flush()
  }
  private func swipe(_ ids: [Int], dx: Double, dy: Double, from t0: Double) {
    for i in ids { run(g.down(i, x: 80 + Double(i) * 50, y: 200, t: t0), t0) }
    for k in 1...20 {
      let t = t0 + Double(k) * 16, f = Double(k) / 20
      run(g.move(ids.map { GesturePoint(id: $0, x: 80 + Double($0) * 50 + dx * f, y: 200 + dy * f) }, t: t), t)
    }
    for i in ids { run(g.up(i, t: t0 + 340), t0 + 340) }
    pointer.stopFling()
  }
  private func tap(_ t: Double) {
    run(g.down(1, x: 130, y: 200, t: t), t)
    run(g.up(1, t: t + 50), t + 50)
  }

  @Test func theWholeLessonWithRealFingers() {
    desk.begin(.move)
    for k in 0..<4 where log.done.isEmpty { swipe([1], dx: -90, dy: -58, from: Double(k) * 1000) }
    #expect(log.done == [.move])
    desk.begin(.tap)
    tap(10_000)
    #expect(log.done == [.move, .tap] && desk.state.windowOpen)
    desk.begin(.drag)
    tap(20_000)
    swipe([1], dx: 60, dy: 60, from: 20_150)
    #expect(log.done.last == .drag && desk.state.window != PracticeDesk.windowHome && !desk.state.pressed)
    desk.begin(.rightClick)
    run(g.down(1, x: 100, y: 100, t: 30_000), 30_000)
    run(g.tick(30_500), 30_500)
    run(g.up(1, t: 30_600), 30_600)
    #expect(log.done.last == .rightClick && desk.state.menu != nil)
    desk.begin(.zoom)
    #expect(desk.state.menu == nil)
    view.zoomAt(100, 200, factor: 1.6)
    desk.zoomed(to: view.zoom)
    desk.begin(.scroll)
    swipe([1, 2, 3], dx: 0, dy: -110, from: 50_000)
    #expect(log.done.last == .scroll)
    desk.begin(.menu)
    desk.menuOpened()
    #expect(log.done == PracticeDesk.Step.allCases)
    #expect(desk.state.stamped.count == 7)
  }
  @Test func aClickBesideTheFolderSaysSo() {
    desk.begin(.tap)
    pointer.mode = .touch
    run(g.down(1, x: 340, y: 300, t: 0), 0)
    run(g.up(1, t: 40), 40)
    #expect(desk.state.missed && log.done.isEmpty)
    let at = (x: view.left + PracticeDesk.folder.x / PracticeDesk.width * view.contentWidth, y: view.top + PracticeDesk.folder.y / PracticeDesk.height * view.contentHeight)
    run(g.down(1, x: at.x, y: at.y, t: 2000), 2000)
    run(g.up(1, t: 2040), 2040)
    #expect(!desk.state.missed && log.done == [.tap])
  }
  @Test func theDemonstrationEarnsNoStamp() {
    desk.begin(.scroll)
    desk.rehearsing = true
    swipe([1, 2, 3], dx: 0, dy: -110, from: 0)
    #expect(desk.state.scrolled > 0 && log.done.isEmpty && desk.state.stamped.isEmpty)
    desk.rehearsing = false
    desk.begin(.scroll)
    #expect(desk.state.scrolled == 0)
    swipe([1, 2, 3], dx: 0, dy: -110, from: 5000)
    #expect(log.done == [.scroll])
  }
  @Test func twoFingersDoNotPassTheScrollingStep() {
    desk.begin(.scroll)
    swipe([1, 2], dx: 0, dy: -150, from: 0)
    #expect(log.done.isEmpty && desk.state.scrolled == 0)
  }
}
