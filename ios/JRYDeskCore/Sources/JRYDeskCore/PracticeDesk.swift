import Foundation

/// A make-believe Windows desktop for the gesture tutorial. It stands where the computer would stand, behind a real
/// InputSender, so the fingers do exactly what they do later; but there is no connection behind it.
@MainActor public final class PracticeDesk {
  public enum Step: Int, CaseIterable, Sendable { case move, tap, drag, rightClick, zoom, scroll, menu }

  public struct State: Equatable, Sendable {
    public var step = Step.move
    /// Steps that have been done right.
    public var stamped: Set<Step> = []
    /// In desk pixels, as everything here.
    public var cursor = PaperPoint(1180, 930)
    public var windowOpen = false
    public var window = PracticeDesk.windowHome
    /// Upper left corner of the context menu.
    public var menu: PaperPoint?
    public var scrolled = 0.0
    public var pressed = false
    /// A click missed what this step is about.
    public var missed = false
  }

  public nonisolated static let width = 1600.0, height = 1200.0
  public nonisolated static let folder = PaperPoint(330, 380)
  public nonisolated static let folderSize = 270.0
  public nonisolated static let windowHome = PaperPoint(600, 330)
  public nonisolated static let windowSize = PaperPoint(840, 640)
  public nonisolated static let titleHeight = 120.0
  public nonisolated static let menuSize = PaperPoint(430, 330)
  public nonisolated static let maxScroll = 900.0
  nonisolated static let dragWanted = 150.0, zoomWanted = 1.5, scrollWanted = 260.0

  public private(set) var state = State()
  public var onChange: ((State) -> Void)?
  /// While the app shows how it is done; that earns no stamp.
  public var rehearsing = false
  /// The current step was done right for the first time.
  public var onDone: ((Step) -> Void)?
  public private(set) var input: InputSender!

  private var grip: PaperPoint?
  private var dragStart = PaperPoint(0, 0)

  public init() {
    input = InputSender(transmit: { [weak self] m in self?.receive(m) }, congested: { false })
  }

  /// Sets the scene for a step, also when it is skipped to or repeated.
  public func begin(_ step: Step) {
    input.releaseAll()
    grip = nil
    var s = State()
    s.step = step
    s.stamped = state.stamped
    s.windowOpen = step.rawValue > Step.tap.rawValue
    switch step {
    case .move: break
    case .tap: s.cursor = PaperPoint(Self.folder.x + 20, Self.folder.y + 20)
    case .drag: s.cursor = PaperPoint(Self.windowHome.x + 300, Self.windowHome.y + Self.titleHeight / 2)
    case .rightClick: s.cursor = Self.folder
    case .zoom, .scroll, .menu: s.cursor = PaperPoint(Self.windowHome.x + 420, Self.windowHome.y + 380)
    }
    change { $0 = s }
  }

  /// The picture was zoomed. Computers never hear about that, so it does not arrive as a message.
  public func zoomed(to zoom: Double) {
    if zoom >= Self.zoomWanted { finish(.zoom) }
  }
  public func menuOpened() { finish(.menu) }

  func receive(_ m: InputMessage) {
    switch m {
    case let .rel(dx, dy), let .push(dx, dy): moveCursor(PaperPoint(state.cursor.x + dx, state.cursor.y + dy))
    case let .move(x, y): moveCursor(PaperPoint(x * Self.width, y * Self.height))
    case let .button(b, down, at):
      if let at { moveCursor(PaperPoint(at.x * Self.width, at.y * Self.height)) }
      switch b {
      case .left: down ? pressLeft() : releaseLeft()
      case .right: if !down { openMenu() }
      case .middle: break
      }
    case let .wheel(_, dy): scroll(dy)
    case .release: releaseLeft()
    case .touch: break
    case .key, .text, .combo: break
    }
  }

  private func moveCursor(_ to: PaperPoint) {
    let p = PaperPoint(clamp(to.x, 0, Self.width), clamp(to.y, 0, Self.height))
    change { s in
      s.cursor = p
      if let grip {
        s.window = PaperPoint(clamp(p.x - grip.x, 120 - Self.windowSize.x, Self.width - 120), clamp(p.y - grip.y, 0, Self.height - Self.titleHeight))
      }
    }
    if state.step == .move, Self.onFolder(p) { finish(.move) }
  }

  private func pressLeft() {
    let c = state.cursor, w = state.window
    let onTitle = state.windowOpen && c.x >= w.x && c.x <= w.x + Self.windowSize.x && c.y >= w.y && c.y <= w.y + Self.titleHeight
    if onTitle {
      grip = PaperPoint(c.x - w.x, c.y - w.y)
      dragStart = w
    }
    change {
      $0.pressed = true
      $0.menu = nil
      if $0.step == .drag { $0.missed = !onTitle }
    }
  }

  private func releaseLeft() {
    guard state.pressed else { return }
    let dragged = grip != nil && hypot(state.window.x - dragStart.x, state.window.y - dragStart.y) >= Self.dragWanted
    let onFolder = grip == nil && Self.onFolder(state.cursor)
    grip = nil
    change {
      $0.pressed = false
      if onFolder { $0.windowOpen = true }
      if $0.step == .tap { $0.missed = !onFolder }
    }
    if onFolder { finish(.tap) }
    if dragged { finish(.drag) }
  }

  private func openMenu() {
    let c = state.cursor
    change { $0.menu = PaperPoint(min(c.x, Self.width - Self.menuSize.x - 20), min(c.y, Self.height - Self.menuSize.y - 20)) }
    finish(.rightClick)
  }

  private func scroll(_ dy: Double) {
    guard state.windowOpen else { return }
    let to = clamp(state.scrolled + dy, 0, Self.maxScroll)
    if to != state.scrolled { change { $0.scrolled = to } }
    if to >= Self.scrollWanted { finish(.scroll) }
  }

  private static func onFolder(_ p: PaperPoint) -> Bool {
    abs(p.x - folder.x) <= folderSize / 2 && abs(p.y - folder.y) <= folderSize / 2
  }

  /// Other gestures work at any time, but only the one that is asked for gets the stamp.
  private func finish(_ step: Step) {
    guard !rehearsing, state.step == step, !state.stamped.contains(step) else { return }
    change {
      $0.stamped.insert(step)
      $0.missed = false
    }
    onDone?(step)
  }

  private func change(_ body: (inout State) -> Void) {
    var next = state
    body(&next)
    guard next != state else { return }
    state = next
    onChange?(next)
  }
}
