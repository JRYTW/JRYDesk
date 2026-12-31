import Foundation

public struct FileEntry: Equatable, Identifiable, Sendable {
  public enum Kind: String, CaseIterable, Sendable { case file, dir, drive }
  public var name: String
  /// Absolute path on the PC.
  public var path: String
  public var kind: Kind
  public var size: Int64
  /// Epoch ms.
  public var modified: Double
  public var id: String { path }
  public init(name: String, path: String, kind: Kind, size: Int64, modified: Double) {
    self.name = name
    self.path = path
    self.kind = kind
    self.size = size
    self.modified = modified
  }

  var json: JSON {
    .obj(["name": .string(name), "path": .string(path), "kind": .string(kind.rawValue), "size": .number(Double(size)), "modified": .number(modified)])
  }
  static func parse(_ v: JSON) -> FileEntry? {
    guard let o = v.asObject, let name = o["name"].str(1024, min: 1), let path = o["path"].str(maxPath, min: 1),
          let kind = o["kind"].oneOf(Kind.self), let size = o["size"].num(0, maxSafeInteger),
          let modified = o["modified"].num(0, maxSafeInteger) else { return nil }
    return FileEntry(name: name, path: path, kind: kind, size: Int64(size), modified: modified)
  }
}

public struct TreeEntry: Equatable, Sendable {
  /// Below the folder that was asked for, with '/'.
  public var rel: String
  /// Absolute path on the PC, for a download.
  public var path: String
  public var size: Int64
  public var dir: Bool
  public init(rel: String, path: String, size: Int64, dir: Bool) {
    self.rel = rel
    self.path = path
    self.size = size
    self.dir = dir
  }

  var json: JSON { .obj(["rel": .string(rel), "path": .string(path), "size": .number(Double(size)), "dir": .bool(dir)]) }
  static func parse(_ v: JSON) -> TreeEntry? {
    guard let o = v.asObject, let rel = o["rel"].relativePath, let path = o["path"].str(maxPath, min: 1), let size = o["size"].size,
          let dir = o["dir"].bool else { return nil }
    return TreeEntry(rel: rel, path: path, size: size, dir: dir)
  }
}

public enum FileErrorCode: String, CaseIterable, Sendable {
  case denied, notFound = "not-found", exists, tooLarge = "too-large", io, busy, cancelled
}

/// One part of an offer.
public struct OfferPart: Equatable, Sendable {
  public var id: String
  public var index: Int
  public init(id: String, index: Int) {
    self.id = id
    self.index = index
  }

  var json: JSON { .obj(["id": .string(id), "index": .number(Double(index))]) }
  static func parse(_ v: JSON) -> OfferPart? {
    guard let o = v.asObject, let id = o["id"].token, let index = o["index"].int(0, Double(Limits.maxOfferItems - 1)) else { return nil }
    return OfferPart(id: id, index: Int(index))
  }
}

public enum FileFromClient: Equatable, Sendable {
  /// path "" lists drives and common folders.
  case list(req: UInt32, path: String)
  /// path is ignored when `offer` is given.
  case download(id: UInt32, path: String, offset: Int64? = nil, stamp: String? = nil, offer: OfferPart? = nil)
  case upload(Upload)
  /// An empty folder.
  case mkdir(req: UInt32, rel: String, batch: String, dir: String? = nil, clip: String? = nil)
  case tree(req: UInt32, path: String)
  case uploadEnd(id: UInt32)
  case cancel(id: UInt32)

  public struct Upload: Equatable, Sendable {
    public var id: UInt32
    public var name: String
    public var size: Int64
    public var dir: String?
    public var rel: String?
    public var batch: String?
    public var key: String?
    /// Into a hidden folder that a later `clipSet` puts on the clipboard.
    public var clip: String?
    public init(id: UInt32, name: String, size: Int64, dir: String? = nil, rel: String? = nil, batch: String? = nil,
                key: String? = nil, clip: String? = nil) {
      self.id = id
      self.name = name
      self.size = size
      self.dir = dir
      self.rel = rel
      self.batch = batch
      self.key = key
      self.clip = clip
    }
  }

  public var json: JSON {
    switch self {
    case let .list(req, path): return .obj(["t": .string("list"), "req": .number(Double(req)), "path": .string(path)])
    case let .download(id, path, offset, stamp, offer):
      return .obj(["t": .string("download"), "id": .number(Double(id)), "path": .string(path), "offset": offset.map { .number(Double($0)) },
                   "stamp": stamp.map(JSON.string), "offer": offer?.json])
    case let .upload(u):
      return .obj(["t": .string("upload"), "id": .number(Double(u.id)), "name": .string(u.name), "size": .number(Double(u.size)),
                   "dir": u.dir.map(JSON.string), "rel": u.rel.map(JSON.string), "batch": u.batch.map(JSON.string),
                   "key": u.key.map(JSON.string), "clip": u.clip.map(JSON.string)])
    case let .mkdir(req, rel, batch, dir, clip):
      return .obj(["t": .string("mkdir"), "req": .number(Double(req)), "rel": .string(rel), "batch": .string(batch),
                   "dir": dir.map(JSON.string), "clip": clip.map(JSON.string)])
    case let .tree(req, path): return .obj(["t": .string("tree"), "req": .number(Double(req)), "path": .string(path)])
    case let .uploadEnd(id): return .obj(["t": .string("upload-end"), "id": .number(Double(id))])
    case let .cancel(id): return .obj(["t": .string("file-cancel"), "id": .number(Double(id))])
    }
  }
  public func encode() -> String { json.stringify() }

  public static func parse(_ text: String) -> FileFromClient? { JSON.message(text).flatMap(parse) }
  public static func parse(_ v: JSON) -> FileFromClient? {
    guard let o = v.asObject, case .string(let t)? = o["t"] else { return nil }
    let id = o["id"].u32
    let dir = o.optional("dir") { $0.str(maxPath, min: 1) }, clip = o.optional("clip") { $0.token }
    switch t {
    case "list":
      guard let req = o["req"].u32, let path = o["path"].str(maxPath) else { return nil }
      return .list(req: req, path: path)
    case "download":
      guard let id, let offer = o.optional("offer", { $0.flatMap(OfferPart.parse) }), let offset = o.optional("offset", { $0.size }),
            let stamp = o.optional("stamp", { $0.str(64, min: 1) }), let path = o["path"].str(maxPath, min: offer == nil ? 1 : 0) else { return nil }
      return .download(id: id, path: path, offset: offset, stamp: stamp, offer: offer)
    case "upload":
      guard let id, let name = o["name"].str(1024, min: 1), let size = o["size"].size, let dir, let clip,
            let rel = o.optional("rel", { $0.relativePath }), let batch = o.optional("batch", { $0.token }),
            let key = o.optional("key", { $0.token }) else { return nil }
      return .upload(Upload(id: id, name: name, size: size, dir: dir, rel: rel, batch: batch, key: key, clip: clip))
    case "mkdir":
      guard let req = o["req"].u32, let rel = o["rel"].relativePath, let batch = o["batch"].token, let dir, let clip else { return nil }
      return .mkdir(req: req, rel: rel, batch: batch, dir: dir, clip: clip)
    case "tree":
      guard let req = o["req"].u32, let path = o["path"].str(maxPath, min: 1) else { return nil }
      return .tree(req: req, path: path)
    case "upload-end": return id.map { .uploadEnd(id: $0) }
    case "file-cancel": return id.map { .cancel(id: $0) }
    default: return nil
    }
  }
}

public enum FileFromHost: Equatable, Sendable {
  /// truncated: the folder holds more than fits in one message.
  case listing(req: UInt32, path: String, parent: String?, entries: [FileEntry], truncated: Bool)
  case listError(req: UInt32, code: FileErrorCode)
  case made(req: UInt32)
  /// Pages of one answer, in order. `skipped` counts what could not be read or was beyond the limit.
  case tree(req: UInt32, [TreeEntry], last: Bool, skipped: Int64)
  case start(id: UInt32, name: String, size: Int64, offset: Int64? = nil, stamp: String? = nil)
  case end(id: UInt32)
  case uploadReady(id: UInt32, offset: Int64? = nil)
  case uploadDone(id: UInt32, path: String)
  case error(id: UInt32, code: FileErrorCode)
  case cancel(id: UInt32)

  public var json: JSON {
    func n(_ v: UInt32) -> JSON { .number(Double(v)) }
    switch self {
    case let .listing(req, path, parent, entries, truncated):
      return .obj(["t": .string("listing"), "req": n(req), "path": .string(path), "parent": parent.map(JSON.string) ?? .null,
                   "entries": .array(entries.map(\.json)), "truncated": .bool(truncated)])
    case let .listError(req, code): return .obj(["t": .string("list-error"), "req": n(req), "code": .string(code.rawValue)])
    case let .made(req): return .obj(["t": .string("made"), "req": n(req)])
    case let .tree(req, entries, last, skipped):
      return .obj(["t": .string("tree"), "req": n(req), "entries": .array(entries.map(\.json)), "last": .bool(last), "skipped": .number(Double(skipped))])
    case let .start(id, name, size, offset, stamp):
      return .obj(["t": .string("file-start"), "id": n(id), "name": .string(name), "size": .number(Double(size)),
                   "offset": offset.map { .number(Double($0)) }, "stamp": stamp.map(JSON.string)])
    case let .end(id): return .obj(["t": .string("file-end"), "id": n(id)])
    case let .uploadReady(id, offset):
      return .obj(["t": .string("upload-ready"), "id": n(id), "offset": offset.map { .number(Double($0)) }])
    case let .uploadDone(id, path): return .obj(["t": .string("upload-done"), "id": n(id), "path": .string(path)])
    case let .error(id, code): return .obj(["t": .string("file-error"), "id": n(id), "code": .string(code.rawValue)])
    case let .cancel(id): return .obj(["t": .string("file-cancel"), "id": n(id)])
    }
  }
  public func encode() -> String { json.stringify() }

  public static func parse(_ text: String) -> FileFromHost? { JSON.message(text).flatMap(parse) }
  public static func parse(_ v: JSON) -> FileFromHost? {
    guard let o = v.asObject, case .string(let t)? = o["t"] else { return nil }
    let id = o["id"].u32
    switch t {
    case "listing":
      guard let req = o["req"].u32, let path = o["path"].str(maxPath), let entries = o["entries"].list(5000, FileEntry.parse),
            let truncated = o["truncated"].bool else { return nil }
      let parent = o["parent"].str(maxPath)
      if parent == nil, o["parent"] != .null { return nil }
      return .listing(req: req, path: path, parent: parent, entries: entries, truncated: truncated)
    case "list-error":
      guard let req = o["req"].u32, let code = o["code"].oneOf(FileErrorCode.self) else { return nil }
      return .listError(req: req, code: code)
    case "file-start":
      guard let id, let name = o["name"].str(1024, min: 1), let size = o["size"].size else { return nil }
      return .start(id: id, name: name, size: size, offset: o["offset"].int(0, Double(size)), stamp: o["stamp"].str(64, min: 1))
    case "made": return o["req"].u32.map { .made(req: $0) }
    case "tree":
      guard let req = o["req"].u32, let entries = o["entries"].list(5000, TreeEntry.parse), let last = o["last"].bool,
            let skipped = o["skipped"].size else { return nil }
      return .tree(req: req, entries, last: last, skipped: skipped)
    case "upload-done":
      guard let id, let path = o["path"].str(maxPath, min: 1) else { return nil }
      return .uploadDone(id: id, path: path)
    case "file-error":
      guard let id, let code = o["code"].oneOf(FileErrorCode.self) else { return nil }
      return .error(id: id, code: code)
    case "file-end": return id.map { .end(id: $0) }
    case "upload-ready": return id.map { .uploadReady(id: $0, offset: o["offset"].size) }
    case "file-cancel": return id.map { .cancel(id: $0) }
    default: return nil
    }
  }
}

/// Four bytes of big-endian transfer id, then up to 32 KiB of data.
public enum FileChunk {
  public static func encode(id: UInt32, _ data: Data) -> Data {
    var out = Data(capacity: 4 + data.count)
    out.appendU32(id)
    out.append(data)
    return out
  }
  public static func decode(_ buf: Data) -> (id: UInt32, data: Data)? {
    guard buf.count >= 4, buf.count <= 4 + Limits.fileChunkBytes else { return nil }
    return (buf.readU32(), buf.dropFirst(4))
  }
}
