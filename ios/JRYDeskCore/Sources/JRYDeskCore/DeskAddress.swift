import Foundation

public enum DeskAddressError: Error, Equatable, Sendable {
  case empty
  /// No nine-digit id where one belongs.
  case id
  case server(ServerAddressError)
}

/// Where a computer is found: `482 915 037`, `482915037@desk.example.com`, or the whole link of the QR code.
/// Port of packages/protocol/src/address.ts, with the stricter reading of servers of this app.
public struct DeskAddress: Equatable, Sendable {
  public var hostId: String
  /// nil: the server the app itself uses.
  public var server: ServerAddress?
  public var password: String?

  public init(hostId: String, server: ServerAddress? = nil, password: String? = nil) {
    self.hostId = hostId
    self.server = server
    self.password = password
  }

  public init(_ input: String) throws {
    let text = input.trimmingCharacters(in: .whitespacesAndNewlines)
    guard !text.isEmpty else { throw DeskAddressError.empty }
    guard text.utf16.count <= 1024 else { throw DeskAddressError.id }
    let start = text.prefix(8).lowercased()
    if start.hasPrefix("http://") || start.hasPrefix("https://") {
      let link: ServerLink
      do { link = try ServerLink(text) } catch let e as ServerAddressError { throw DeskAddressError.server(e) }
      guard let id = link.hostId else { throw DeskAddressError.id }
      self.init(hostId: id, server: link.server, password: link.password)
      return
    }
    let at = text.firstIndex(of: "@")
    guard let id = HostID.normalize(String(text[..<(at ?? text.endIndex)])) else { throw DeskAddressError.id }
    guard let at else {
      self.init(hostId: id)
      return
    }
    do { self.init(hostId: id, server: try ServerAddress(String(text[text.index(after: at)...]))) }
    catch let e as ServerAddressError { throw DeskAddressError.server(e) }
  }

  /// "482 915 037 @ desk.example.com"
  public var text: String { HostID.format(hostId) + (server.map { " @ " + $0.shortText } ?? "") }

  /// While typing: groups the digits of an id, and leaves everything else alone.
  public static func formatPartial(_ s: String) -> String {
    let digits = s.utf8.filter { (0x30...0x39).contains($0) }.count
    let plain = digits > 0 && digits <= 9 && s.utf8.allSatisfy { (0x30...0x39).contains($0) || $0 == 0x20 || $0 == 0x2D }
    return plain ? HostID.formatPartial(s) : s
  }
}
