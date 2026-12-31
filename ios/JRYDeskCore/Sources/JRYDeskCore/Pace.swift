import Foundation

/// Keeps bulk data at 256 Mbit/s. A data channel starts by sending ever larger bursts until packets are lost. Without a slow
/// line to stop it early, that is several megabytes at once, and it then stands still for two or three seconds.
struct Pace {
  static let bytesPerMs = 32_000.0
  static let burst = 128.0 * 1024
  private var room = burst
  private var at: Double

  init(at now: Double) { at = now }

  /// 0: these bytes may go now. Otherwise ask again after so many milliseconds.
  mutating func take(_ bytes: Int, at now: Double) -> Double {
    room = min(Self.burst, room + max(0, now - at) * Self.bytesPerMs)
    at = now
    if room <= 0 { return max(1, (-room / Self.bytesPerMs).rounded(.up)) }
    room -= Double(bytes)
    return 0
  }
}
