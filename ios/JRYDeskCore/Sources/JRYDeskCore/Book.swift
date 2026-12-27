import Foundation

/// One computer of the address book that travels between the devices of a person. Passwords and tokens never go in here.
public struct BookItem: Equatable, Sendable {
  public var hostId: String
  /// Origin of the server that knows the computer.
  public var server: String
  public var name, alias: String
  public var favorite: Bool
  public var wake: WakeInfo?
  /// With this key one may ask the server whether the computer is online.
  public var presence: String?
  /// Epoch ms of the last change by a person; the newest wins.
  public var editedAt: Int64
  public var deleted = false

  public var key: String { "\(server)|\(hostId)" }

  /// The order of the fields decides ties between equal edits, so it is the one of book.ts.
  var json: JSON {
    .obj(["hostId": .string(hostId), "server": .string(server), "name": .string(name), "alias": .string(alias), "favorite": .bool(favorite),
          "wake": wake?.json, "presence": presence.map(JSON.string), "editedAt": .number(Double(editedAt)), "deleted": deleted ? .bool(true) : nil])
  }

  static func parse(_ v: JSON) -> BookItem? {
    guard case .object(let o) = v, let id = o["hostId"].hostId, let editedAt = o["editedAt"].size,
          case .string(let server)? = o["server"], isOrigin(server) else { return nil }
    func text(_ key: String, _ max: Int) -> String {
      if case .string(let s)? = o[key] { return s.prefixUTF16(max) }
      return ""
    }
    return BookItem(hostId: id, server: ServerAddress.move?.origin(server) ?? server, name: text("name", 64), alias: text("alias", 40), favorite: o["favorite"].bool == true,
                    wake: WakeInfo.parse(o["wake"]), presence: o["presence"].b64(43, 43), editedAt: editedAt, deleted: o["deleted"].bool == true)
  }
  private static func isOrigin(_ s: String) -> Bool {
    for scheme in ["https://", "http://"] where s.hasPrefix(scheme) {
      let rest = s.dropFirst(scheme.count)
      return (1...255).contains(rest.utf16.count) && !rest.unicodeScalars.contains { $0 == "/" || isSpace($0) }
    }
    return false
  }
}

/// 20 random bytes from which the address of the book, the right to it and its encryption come.
public struct SyncKey: Equatable, Sendable {
  private static let size = 20
  private static let scheme = "jrydesk-sync:"
  private let bytes: Data
  private init(_ bytes: Data) { self.bytes = bytes }

  public static func random() -> SyncKey { SyncKey(DeskCrypto.randomBytes(size)) }
  public init?(_ text: String) {
    guard let bytes = Base32.decode(text), bytes.count == Self.size else { return nil }
    self.bytes = bytes
  }

  /// XXXX-XXXX-… , 32 letters and digits.
  public var text: String {
    let all = Array(Base32.encode(bytes))
    return stride(from: 0, to: all.count, by: 4).map { String(all[$0..<min($0 + 4, all.count)]) }.joined(separator: "-")
  }
  public var bookId: String { DeskCrypto.toBase64Url(derive("id", 16)) }
  var bookAuth: String { DeskCrypto.toBase64Url(derive("auth", 32)) }

  /// For a QR code: also tells the new device which server to use.
  public func link(_ server: ServerAddress) -> String { "\(Self.scheme)\(server.origin)#\(text)" }
  public static func parseLink(_ text: String) -> (server: ServerAddress, key: SyncKey)? {
    let text = text.trimmingCharacters(in: .whitespacesAndNewlines)
    guard text.hasPrefix(scheme) else { return nil }
    let parts = text.dropFirst(scheme.count).split(separator: "#", omittingEmptySubsequences: false)
    guard parts.count == 2, parts[0].hasPrefix("https://") || parts[0].hasPrefix("http://"),
          !parts[0].drop(while: { $0 != "/" }).dropFirst(2).contains("/"), !parts[0].unicodeScalars.contains(where: isSpace),
          let server = try? ServerAddress(String(parts[0])), let key = SyncKey(String(parts[1])) else { return nil }
    return (server, key)
  }

  private func derive(_ info: String, _ count: Int) -> Data { DeskCrypto.hkdf(bytes, info: "palmdesk/1 book \(info)", count: count) }

  /// 12 bytes nonce, then AES-256-GCM of the JSON, bound to the id.
  func seal(_ items: [BookItem]) -> Data? {
    let text = JSON.obj(["v": .number(1), "items": .array(items.map(\.json))]).stringify()
    return DeskCrypto.seal(Data(text.utf8), key: derive("data", 32), aad: Data(bookId.utf8))
  }
  /// nil when the data was changed, belongs to another key, or is no book.
  func open(_ data: Data) -> [BookItem]? {
    guard data.count >= 28, data.count <= Book.maxBytes, let plain = DeskCrypto.open(data, key: derive("data", 32), aad: Data(bookId.utf8)),
          case .object(let book)? = JSON.parse(String(decoding: plain, as: UTF8.self)), book["v"] == .number(1),
          case .array(let items)? = book["items"] else { return nil }
    return items.prefix(Book.maxItems).compactMap(BookItem.parse)
  }
}

public enum Book {
  static let path = "/api/book/"
  static let maxBytes = 256 * 1024
  static let maxItems = 1000
  /// Deleted entries are kept this long, so that a device that was off learns about them.
  static let tombstoneMs: Int64 = 90 * 24 * 3600 * 1000

  /// Same result in every order: newest edit wins, at the same moment a deletion, then the greater JSON. Sorted by key.
  static func merge(_ a: [BookItem], _ b: [BookItem], now: Int64) -> [BookItem] {
    var out: [String: BookItem] = [:]
    for item in a + b {
      if let old = out[item.key], !wins(item, old) { continue }
      out[item.key] = item
    }
    return Array(out.values.filter { !$0.deleted || now - $0.editedAt < tombstoneMs }.sorted { less($0.key, $1.key) }.prefix(maxItems))
  }

  private static func wins(_ x: BookItem, _ y: BookItem) -> Bool {
    if x.editedAt != y.editedAt { return x.editedAt > y.editedAt }
    if x.deleted != y.deleted { return x.deleted }
    return less(y.json.stringify(), x.json.stringify())
  }
  /// As JavaScript compares, which every device must do alike.
  private static func less(_ a: String, _ b: String) -> Bool { a.utf16.lexicographicallyPrecedes(b.utf16) }
}
