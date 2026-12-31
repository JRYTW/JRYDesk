import Foundation

public enum TunnelOp: UInt8, CaseIterable, Sendable { case open, opened, data, end, close, credit }

/// Payload of close, in ASCII.
public enum TunnelCloseCode: String, CaseIterable, Sendable { case done, refused, unreachable, timeout, denied, busy, error }

/// Frame of the channel `tunnel`: u32 connection id, u8 operation, payload.
public struct TunnelFrame: Equatable, Sendable {
  public static let dataBytes = 16 * 1024
  /// Bytes of data that may be on the way per connection and direction.
  public static let window = 512 * 1024
  public static let maxConnections = 128

  public var id: UInt32
  public var op: TunnelOp
  public var payload: Data
  public init(_ id: UInt32, _ op: TunnelOp, _ payload: Data = Data()) {
    self.id = id
    self.op = op
    self.payload = payload
  }

  public func encode() -> Data {
    var out = Data(capacity: 5 + payload.count)
    out.appendU32(id)
    out.append(op.rawValue)
    out.append(payload)
    return out
  }

  public static func decode(_ buf: Data) -> TunnelFrame? {
    guard buf.count >= 5, buf.count <= 5 + dataBytes, let op = TunnelOp(rawValue: buf[buf.startIndex + 4]) else { return nil }
    return TunnelFrame(buf.readU32(), op, Data(buf.dropFirst(5)))
  }
}

extension Data {
  mutating func appendU32(_ v: UInt32) {
    for shift in [24, 16, 8, 0] as [UInt32] { append(UInt8(truncatingIfNeeded: v >> shift)) }
  }
  /// The first four bytes, big-endian. There must be that many.
  func readU32() -> UInt32 { prefix(4).reduce(UInt32(0)) { $0 << 8 | UInt32($1) } }
}
