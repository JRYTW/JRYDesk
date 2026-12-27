import Foundation

/// Magic packets for a sleeping computer. iOS gives apps no broadcast without an entitlement that sideloaded ones cannot
/// have, so every address of the computer's network gets a packet of its own; the neighbours of the PC, asked through the
/// server, are the surer way.
enum Waker {
  static let port: UInt16 = 9

  /// Six bytes 0xFF, then the address sixteen times.
  static func magicPacket(_ mac: String) -> Data {
    let address = mac.split(separator: ":").compactMap { UInt8($0, radix: 16) }
    return Data(repeating: 0xFF, count: 6) + Data((0..<16).flatMap { _ in address })
  }

  struct Network: Equatable { var address, mask: [UInt8] }

  /// Addresses worth a packet: the server, which may be the sleeping computer itself, and the 254 neighbours of a
  /// broadcast address whose network this device is in as well. Other networks have nothing to do with it.
  static func targets(_ wake: WakeInfo, server: ServerAddress, own: [Network]) -> [String] {
    var out = server.isLocal && parseIPv4(server.host) != nil ? [server.host] : []
    for broadcast in wake.broadcasts {
      guard let b = parseIPv4(broadcast), own.contains(where: { n in (0..<4).allSatisfy { n.address[$0] & n.mask[$0] == b[$0] & n.mask[$0] } }) else { continue }
      for last in 1...254 where UInt8(last) != b[3] { out.append("\(b[0]).\(b[1]).\(b[2]).\(last)") }
    }
    var seen = Set<String>()
    return out.filter { seen.insert($0).inserted }
  }

  #if canImport(Darwin)
  /// Blocking, but only for a moment. What cannot be sent is left out.
  static func send(_ wake: WakeInfo, server: ServerAddress) {
    let s = socket(AF_INET, SOCK_DGRAM, 0)
    guard s >= 0 else { return }
    defer { close(s) }
    let packets = wake.macs.map(magicPacket)
    for target in targets(wake, server: server, own: networks()) {
      var to = sockaddr_in()
      to.sin_len = UInt8(MemoryLayout<sockaddr_in>.size)
      to.sin_family = sa_family_t(AF_INET)
      to.sin_port = port.bigEndian
      guard inet_pton(AF_INET, target, &to.sin_addr) == 1 else { continue }
      for packet in packets {
        _ = packet.withUnsafeBytes { bytes in
          withUnsafePointer(to: &to) { p in
            p.withMemoryRebound(to: sockaddr.self, capacity: 1) { sendto(s, bytes.baseAddress, bytes.count, 0, $0, socklen_t(MemoryLayout<sockaddr_in>.size)) }
          }
        }
      }
    }
  }

  static func networks() -> [Network] {
    var first: UnsafeMutablePointer<ifaddrs>?
    guard getifaddrs(&first) == 0 else { return [] }
    defer { freeifaddrs(first) }
    func bytes(_ a: UnsafeMutablePointer<sockaddr>?) -> [UInt8]? {
      guard let a, a.pointee.sa_family == sa_family_t(AF_INET) else { return nil }
      return a.withMemoryRebound(to: sockaddr_in.self, capacity: 1) { p in withUnsafeBytes(of: p.pointee.sin_addr) { Array($0) } }
    }
    var out: [Network] = []
    var next = first
    while let i = next {
      next = i.pointee.ifa_next
      let flags = Int32(i.pointee.ifa_flags)
      guard flags & IFF_UP != 0, flags & (IFF_LOOPBACK | IFF_POINTOPOINT) == 0, let address = bytes(i.pointee.ifa_addr), let mask = bytes(i.pointee.ifa_netmask)
      else { continue }
      out.append(Network(address: address, mask: mask))
    }
    return out
  }
  #endif
}
