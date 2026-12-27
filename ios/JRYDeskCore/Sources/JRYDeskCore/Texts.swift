import Foundation

/// The languages of packages/i18n; the raw value is the name of the dictionary.
public enum Language: String, CaseIterable, Sendable {
  case hant = "zh-Hant", hans = "zh-Hans", en, ja

  /// In the language itself, so never translated.
  public var name: String {
    switch self {
    case .hant: return "繁體中文"
    case .hans: return "简体中文"
    case .en: return "English"
    case .ja: return "日本語"
    }
  }

  /// `wish`: what the user chose, or "system". `system`: BCP 47 tags, the preferred one first.
  public static func pick(_ wish: String, system: [String]) -> Language {
    if let chosen = Language(rawValue: wish) { return chosen }
    for tag in system {
      let parts = tag.lowercased().split(whereSeparator: { $0 == "-" || $0 == "_" }).map(String.init)
      switch parts.first {
      case "zh":
        if parts.contains("hans") { return .hans }
        return !parts.contains("hant") && (parts.contains("cn") || parts.contains("sg")) ? .hans : .hant
      case "en": return .en
      case "ja": return .ja
      default: break
      }
    }
    return .hant
  }
}

/// The text in the source is Traditional Chinese and is the key at the same time. The app hands in the dictionaries.
public final class Texts: @unchecked Sendable {
  public static let shared = Texts()
  private let lock = NSLock()
  private var words: [String: String] = [:]
  private var current = Language.hant

  public var language: Language {
    lock.lock()
    defer { lock.unlock() }
    return current
  }
  /// `dictionary`: a file of packages/i18n/src. Without one, or for what it lacks, the text stays as it is in the source.
  public func use(_ language: Language, dictionary: Data?) {
    var found: [String: String] = [:]
    if let dictionary, case .object(let o)? = JSON.parse(String(decoding: dictionary, as: UTF8.self)) {
      for p in o.pairs { if case .string(let s) = p.value, !s.isEmpty { found[p.key] = s } }
    }
    lock.lock()
    words = found
    current = language
    lock.unlock()
  }
  private func find(_ text: String) -> String {
    lock.lock()
    defer { lock.unlock() }
    return words[text] ?? text
  }

  func callAsFunction(_ text: String, _ vars: [String: any CustomStringConvertible]) -> String {
    let found = find(text)
    if vars.isEmpty { return found }
    // In one pass: a name that somebody gave a computer may look like a variable.
    var out = "", rest = found[...]
    while let open = rest.firstIndex(of: "{") {
      out += rest[..<open]
      rest = rest[open...]
      guard let close = rest.firstIndex(of: "}"), let value = vars[String(rest[rest.index(after: open)..<close])] else {
        out += "{"
        rest = rest.dropFirst()
        continue
      }
      out += value.description
      rest = rest[rest.index(after: close)...]
    }
    return out + rest
  }
}

/// `{name}` in the text becomes the variable of that name.
public func t(_ text: String, _ vars: [String: any CustomStringConvertible] = [:]) -> String { Texts.shared(text, vars) }
