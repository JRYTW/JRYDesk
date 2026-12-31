import Foundation

/// A device with JRYDesk on the same network.
public struct NearDevice: Equatable, Identifiable, Sendable {
  public enum System: String, Sendable { case windows, android }

  public let hostId: String
  public let name: String
  public let system: System
  public let server: ServerAddress
  public let address: String
  public var id: String { hostId }

  /// For multicast DNS.
  public static let service = "_jrydesk._tcp"

  /// What a device says about itself; nil when it cannot be true. Computers belong to the server of this app, or are their
  /// own server: any other address could lead a password to somebody else.
  public init?(_ said: [String: String], own: ServerAddress?) {
    guard said["v"] == "1", let id = said["id"], isHostId(id), let system = said["o"].flatMap(System.init(rawValue:)),
      let server = said["s"].flatMap({ try? ServerAddress($0) })
    else { return nil }
    address = said["a"] ?? ""
    guard server == own || (server.isLocal && server.host == address) else { return nil }
    hostId = id
    self.system = system
    self.server = server
    let name = String((said["n"] ?? "").unicodeScalars.filter { $0.properties.generalCategory != .control }).trimmingCharacters(in: .whitespacesAndNewlines)
    self.name = name.isEmpty ? HostID.format(id) : String(name.prefix(64))
  }
}
