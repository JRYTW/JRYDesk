import Testing
@testable import JRYDeskCore

/// Every touch of packages/protocol/vectors/gestures.json, compared with what the TypeScript original made of it.
@MainActor @Suite struct GestureVectorsTests {
  let file = SharedVectors.load("gestures.json")

  private func json(_ a: GestureAction) -> JSON {
    func o(_ t: String, _ fields: KeyValuePairs<String, Double> = [:], cancelled: Bool? = nil) -> JSON {
      var out = JSONObject()
      out.pairs.append(.init(key: "t", value: .string(t)))
      for (k, v) in fields { out.pairs.append(.init(key: k, value: .number(v))) }
      if let cancelled { out.pairs.append(.init(key: "cancelled", value: .bool(cancelled))) }
      return .object(out)
    }
    switch a {
    case let .tap(x, y, count): return o("tap", ["x": x, "y": y, "count": Double(count)])
    case let .longPress(x, y): return o("longpress", ["x": x, "y": y])
    case let .threeTap(x, y): return o("three-tap", ["x": x, "y": y])
    case let .move(x, y, dx, dy, dt): return o("move", ["x": x, "y": y, "dx": dx, "dy": dy, "dt": dt])
    case .moveEnd: return o("move-end")
    case let .dragStart(x, y, dx, dy): return o("drag-start", ["x": x, "y": y, "dx": dx, "dy": dy])
    case let .dragMove(x, y, dx, dy, dt): return o("drag-move", ["x": x, "y": y, "dx": dx, "dy": dy, "dt": dt])
    case let .dragEnd(x, y, cancelled): return o("drag-end", ["x": x, "y": y], cancelled: cancelled)
    case let .scrollStart(x, y): return o("scroll-start", ["x": x, "y": y])
    case let .scroll(dx, dy): return o("scroll", ["dx": dx, "dy": dy])
    case let .scrollEnd(vx, vy): return o("scroll-end", ["vx": vx, "vy": vy])
    case .pinchStart: return o("pinch-start")
    case let .pinch(x, y, scale, dx, dy): return o("pinch", ["x": x, "y": y, "scale": scale, "dx": dx, "dy": dy])
    case let .pinchEnd(cancelled): return o("pinch-end", cancelled: cancelled)
    }
  }

  private func same(_ want: JSON?, _ got: JSON?) -> Bool {
    switch (want, got) {
    case let (.number(a)?, .number(b)?): return abs(a - b) < 2e-6
    case let (.array(a)?, .array(b)?): return a.count == b.count && zip(a, b).allSatisfy { same($0, $1) }
    case let (.object(a)?, .object(b)?): return a.pairs.count == b.pairs.count && a.pairs.allSatisfy { same($0.value, b[$0.key]) }
    default: return want == got
    }
  }

  @Test func usesTheSameLimits() {
    let c = object(file["config"]), own = GestureConfig()
    #expect(["slop", "doubleTapMs", "doubleTapSlop", "longPressMs", "multiTapMs", "scrollSlop", "pinchSlop", "settleMs", "joinMs"].map { number(c[$0]) }
      == [own.slop, own.doubleTapMs, own.doubleTapSlop, own.longPressMs, own.multiTapMs, own.scrollSlop, own.pinchSlop, own.settleMs, own.joinMs])
    #expect(c.pairs.count == 9)
  }

  @Test func doesTheSameWithEveryTouch() {
    let stage = object(file["stage"]), safe = object(stage["safe"])
    let video = array(stage["video"]).map(number), zoom = array(stage["zoom"]).map(number)
    let traces = array(file["traces"]).map(object)
    #expect(traces.count > 120)
    for trace in traces {
      for mode in PointerMode.allCases {
        let name = "\(string(trace["name"])), \(mode.rawValue)"
        let want = object(trace[mode.rawValue])
        let mods = array(trace["mods"]).compactMap { Modifier(rawValue: string($0)) }
        var sent: [JSON] = []
        let sender = InputSender(transmit: { sent.append($0.json) }, congested: { false })
        let view = ViewTransform()
        view.setStage(width: number(stage["width"]), height: number(stage["height"]),
                      safe: Insets(top: number(safe["top"]), right: number(safe["right"]), bottom: number(safe["bottom"]), left: number(safe["left"])),
                      keyboard: 0)
        view.setVideo(width: video[0], height: video[1])
        view.zoomAt(zoom[0], zoom[1], factor: zoom[2])
        let pointer = PointerController(sender: sender, view: view, displaySize: { (video[0], video[1]) }, takeModifiers: { mods })
        pointer.mode = mode
        let g = GestureRecognizer()
        for step in array(want["steps"]).map(array) {
          let t = number(step[1])
          let actions: [GestureAction]
          switch string(step[0]) {
          case "down": actions = g.down(Int(number(step[2])), x: number(step[3]), y: number(step[4]), t: t)
          case "move":
            let points = array(step[2]).map(array).map { GesturePoint(id: Int(number($0[0])), x: number($0[1]), y: number($0[2])) }
            actions = g.move(points, t: t)
          case "up": actions = g.up(Int(number(step[2])), t: t)
          case "cancel": actions = g.cancel()
          case "timer":
            #expect(g.nextDeadline() == t, "\(name)")
            actions = g.tick(t)
          default:
            pointer.frame(t)
            sender.flush()
            continue
          }
          let got = JSON.array(actions.map(json))
          #expect(same(step.last, got), "\(name) at \(t): wanted \(step.last!.stringify()), got \(got.stringify())")
          for a in actions { pointer.handle(a, now: t) }
        }
        #expect(same(want["sent"], .array(sent)), "\(name), sent: wanted \(want["sent"]!.stringify()), got \(JSON.array(sent).stringify())")
        #expect(same(want["view"], .obj(["zoom": .number(view.zoom), "left": .number(view.left), "top": .number(view.top)])), "\(name), view")
        #expect(!pointer.flinging && !sender.needsFlush && !sender.holding, "\(name)")
      }
    }
  }
}
