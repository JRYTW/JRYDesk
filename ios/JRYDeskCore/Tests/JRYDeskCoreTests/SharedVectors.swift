import Foundation
@testable import JRYDeskCore

/// The files of packages/protocol/vectors, which every client is held against.
enum SharedVectors {
  static func load(_ name: String, file: String = #filePath) -> JSONObject {
    let root = (0..<5).reduce(URL(fileURLWithPath: file)) { u, _ in u.deletingLastPathComponent() }
    guard let text = try? String(contentsOf: root.appendingPathComponent("packages/protocol/vectors/\(name)"), encoding: .utf8),
          case .object(let o)? = JSON.parse(text) else { fatalError("no \(name)") }
    return o
  }
}

func number(_ v: JSON?) -> Double {
  if case .number(let d)? = v { return d }
  return .nan
}
func object(_ v: JSON?) -> JSONObject { v?.asObject ?? JSONObject() }
