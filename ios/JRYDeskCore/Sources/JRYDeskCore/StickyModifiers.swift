import Foundation

public enum Modifier: String, CaseIterable, Sendable {
  case control = "ControlLeft", alt = "AltLeft", shift = "ShiftLeft", meta = "MetaLeft"
}
public enum StickyState: Equatable, Sendable { case off, once, locked }

/// Tap: once. A second tap soon after: locked. Any other tap: off.
@MainActor public final class StickyModifiers {
  private static let allOff = Dictionary(uniqueKeysWithValues: Modifier.allCases.map { ($0, StickyState.off) })
  public private(set) var snapshot = StickyModifiers.allOff {
    didSet { onChange?() }
  }
  private var tappedAt = -Double.infinity
  public var onChange: (() -> Void)?

  public init() {}

  public func state(_ m: Modifier) -> StickyState { snapshot[m] ?? .off }

  public func tap(_ m: Modifier, t: Double) {
    let quick = t - tappedAt < 400
    tappedAt = t
    switch state(m) {
    case .off: snapshot[m] = .once
    case .once: snapshot[m] = quick ? .locked : .off
    case .locked: snapshot[m] = .off
    }
  }

  /// The modifiers for one action; the ones set to `once` are used up.
  public func take() -> [Modifier] {
    let on = Modifier.allCases.filter { state($0) != .off }
    if on.contains(where: { state($0) == .once }) { snapshot = snapshot.mapValues { $0 == .once ? .off : $0 } }
    return on
  }

  public func clear() { snapshot = Self.allOff }
}
