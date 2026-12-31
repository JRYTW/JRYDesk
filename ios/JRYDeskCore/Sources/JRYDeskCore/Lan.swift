import Foundation

/// Where a client on the same network finds this computer without the server. No addresses: nowhere now.
public struct LanInfo: Equatable, Sendable {
  public var addresses: [String]
  public var port: Int
  /// For DeskCrypto.lanProof.
  public var key: String
  public init(addresses: [String], port: Int, key: String) {
    self.addresses = addresses
    self.port = port
    self.key = key
  }

  var json: JSON { .obj(["addresses": .strings(addresses), "port": .number(Double(port)), "key": .string(key)]) }
  /// Also for what this app stored.
  static func parse(_ v: JSON?) -> LanInfo? {
    guard let o = v?.asObject, let port = o["port"].int(1, 65_535), let key = o["key"].b64(43, 43),
          let addresses = o["addresses"].list(4, { Optional($0).str(15).flatMap { parseIPv4($0) == nil ? nil : $0 } }) else { return nil }
    return LanInfo(addresses: addresses, port: Int(port), key: key)
  }

  /// The way in, when this device is on one of its networks.
  func door(_ own: [Waker.Network]) -> Door? {
    let there = addresses.first { a in own.contains { $0.reaches(a) } }
    return there.flatMap { URL(string: "ws://\($0):\(port)/ws") }.map { Door(url: $0, key: key) }
  }
}

struct Door {
  var url: URL
  var key: String
}

extension Waker.Network {
  func reaches(_ other: String) -> Bool {
    guard let to = parseIPv4(other).map(Array.init), to.count == 4, address.count == 4, mask.count == 4, to != address else { return false }
    // A mask of 31 or 32 bits, or of none, is no network with neighbours.
    return mask[0] != 0 && mask[3] < 254 && (0..<4).allSatisfy { to[$0] & mask[$0] == address[$0] & mask[$0] }
  }
}
