import Foundation

/// Something to upload: a file, or a folder on the way to one.
struct Source: Sendable {
  /// Path inside the folder that is uploaded, starting with its name; the file name for a single file.
  var rel: String
  var size: Int64
  var dir = false
  var url: URL

  static let maxItems = 20_000
  struct TooMany: Error {}
  struct Unreadable: Error {}

  /// Links are not followed: they may lead anywhere, also in circles.
  static func of(_ url: URL, name: String) throws -> [Source] {
    let kind = try FileManager.default.attributesOfItem(atPath: url.path)
    let name = name.prefixUTF16(1024)
    switch kind[.type] as? FileAttributeType {
    case .typeRegular?: return [Source(rel: name, size: (kind[.size] as? NSNumber)?.int64Value ?? 0, url: url)]
    case .typeDirectory?:
      var out: [Source] = []
      try walk(url, name, &out)
      return out
    default: throw Unreadable()
    }
  }
  private static func walk(_ url: URL, _ rel: String, _ out: inout [Source]) throws {
    // A name that the other side would refuse, such as one with a backslash, is left out rather than failing the folder.
    guard isRelativePath(rel) else { return }
    if out.count >= maxItems { throw TooMany() }
    out.append(Source(rel: rel, size: 0, dir: true, url: url))
    for name in try FileManager.default.contentsOfDirectory(atPath: url.path).sorted() {
      let child = url.appendingPathComponent(name), path = "\(rel)/\(name)"
      guard let kind = try? FileManager.default.attributesOfItem(atPath: child.path) else { continue }
      switch kind[.type] as? FileAttributeType {
      case .typeDirectory?: try walk(child, path, &out)
      case .typeRegular? where isRelativePath(path):
        if out.count >= maxItems { throw TooMany() }
        out.append(Source(rel: path, size: (kind[.size] as? NSNumber)?.int64Value ?? 0, url: child))
      default: continue
      }
    }
  }
}

/// Collects one download, a file at a time, in a private folder of its own. Used by one task at a time, off the main actor;
/// only `put` and `mkdir` may be called by several at once.
final class Vault: @unchecked Sendable {
  struct Part: Equatable, Sendable {
    var offset: Int64
    var stamp: String
  }
  struct Broken: Error {}

  private struct Open {
    let rel: String
    let stamp: String
    let size: Int64
    let file: FileHandle
    var written: Int64 = 0
  }

  private let folder: URL
  private let partial: URL
  /// Everything goes below a folder of this name.
  private let inside: String?
  private var open: Open?
  private let lock = NSLock()
  private var top: [String] = []

  init(in directory: URL, inside: String?) {
    let id = UUID().uuidString
    folder = directory.appendingPathComponent(id, isDirectory: true)
    partial = directory.appendingPathComponent("\(id).part", isDirectory: false)
    self.inside = inside.map(safeName)
  }

  /// What is there of a file from an attempt before.
  func part(_ rel: String) -> Part? {
    guard let open, open.rel == rel, !open.stamp.isEmpty else { return nil }
    return Part(offset: open.written, stamp: open.stamp)
  }

  func begin(_ rel: String, size: Int64, offset: Int64, stamp: String) throws {
    if offset > 0 {
      guard let open, open.rel == rel, open.written == offset, open.size == size else { throw Broken() }
      return
    }
    discardPart()
    try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
    try Data().write(to: partial)
    open = Open(rel: rel, stamp: stamp, size: size, file: try FileHandle(forWritingTo: partial))
  }
  func write(_ data: Data) throws {
    guard let file = open?.file else { throw Broken() }
    try file.write(contentsOf: data)
    open?.written += Int64(data.count)
  }
  func end() throws {
    guard let o = open else { throw Broken() }
    guard o.written == o.size else { throw Broken() }
    try o.file.close()
    open = nil
    let to = try place(o.rel)
    try FileManager.default.createDirectory(at: to.deletingLastPathComponent(), withIntermediateDirectories: true)
    try FileManager.default.moveItem(at: partial, to: Self.free(to))
  }
  /// A whole file at once.
  func put(_ rel: String, _ data: Data) throws {
    try lock.withLock {
      do {
        try begin(rel, size: Int64(data.count), offset: 0, stamp: "")
        try write(data)
        try end()
      } catch {
        discardPart()
        throw error
      }
    }
  }
  func mkdir(_ rel: String) throws {
    try lock.withLock { try FileManager.default.createDirectory(at: place(rel), withIntermediateDirectories: true) }
  }

  /// The files, or the folders that hold them.
  func finish() throws -> [URL] {
    if let inside { try FileManager.default.createDirectory(at: folder.appendingPathComponent(inside), withIntermediateDirectories: true) }
    return try FileManager.default.contentsOfDirectory(atPath: folder.path).sorted().map { folder.appendingPathComponent($0) }
  }

  func discardPart() {
    try? open?.file.close()
    open = nil
    try? FileManager.default.removeItem(at: partial)
  }
  func discard() {
    discardPart()
    try? FileManager.default.removeItem(at: folder)
  }

  /// The path comes from the other side; every part of it is made safe.
  private func place(_ rel: String) throws -> URL {
    guard isRelativePath(rel) || !rel.contains("/") else { throw Broken() }
    var url = inside.map { folder.appendingPathComponent($0) } ?? folder
    for part in rel.split(separator: "/") { url.appendPathComponent(safeName(String(part))) }
    return url
  }
  private static func free(_ url: URL) -> URL {
    guard FileManager.default.fileExists(atPath: url.path) else { return url }
    let ext = url.pathExtension, stem = url.deletingPathExtension().lastPathComponent
    for n in 2... {
      let next = url.deletingLastPathComponent().appendingPathComponent("\(stem) (\(n))" + (ext.isEmpty ? "" : ".\(ext)"))
      if !FileManager.default.fileExists(atPath: next.path) { return next }
    }
    return url
  }
}

/// A name that cannot lead out of a folder, hide its ending or itself, whatever the PC sends.
func safeName(_ name: String) -> String {
  var out = String.UnicodeScalarView()
  for u in name.unicodeScalars {
    switch u.value {
    case 0..<0x20, 0x7F..<0xA0, 0x200E, 0x200F, 0x202A...0x202E, 0x2066...0x2069: continue // the last ones reorder text
    case 0x2F, 0x5C, 0x3A, 0x2A, 0x3F, 0x22, 0x3C, 0x3E, 0x7C: out.append("_")
    default: out.append(u)
    }
  }
  var s = String(out).trimmingCharacters(in: .whitespaces)
  while s.hasPrefix(".") { s.removeFirst() }
  while s.hasSuffix(".") || s.hasSuffix(" ") { s.removeLast() }
  if s.isEmpty { return "file" }
  func cut(_ s: Substring, _ bytes: Int) -> String {
    var s = s
    while s.utf8.count > bytes { s.removeLast() }
    return String(s)
  }
  guard s.utf8.count > 200 else { return s }
  if let dot = s.lastIndex(of: "."), s[dot...].utf8.count <= 20 { return cut(s[..<dot], 180) + s[dot...] }
  let short = cut(s[...], 200)
  return short.isEmpty ? "file" : short
}
