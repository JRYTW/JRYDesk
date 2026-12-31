import Foundation

/// How the user wants the app to look. Port of packages/paper/src/look.ts.
public struct Look: Hashable, Sendable {
  public enum Theme: String, CaseIterable, Sendable { case system, light, dark }
  public enum Colours: String, CaseIterable, Sendable { case ember, ocean, graphite, terracotta, plum }
  public static let sizes = [90, 100, 115, 130, 150]

  public var theme = Theme.dark
  public var colours = Colours.ember
  /// Percent, on top of the text size of the system.
  public var size = 100
  /// Stronger edges and text, nothing half transparent.
  public var contrast = false
  /// No movement; the setting of the system counts as well.
  public var calm = false
  /// "system" or a Language.
  public var language = "system"
  public init() {}

  /// Steps of the text size of the system that come closest to `size`.
  public var typeStep: Int { [90: -1, 115: 1, 130: 2, 150: 4][size] ?? 0 }

  var json: JSON {
    .obj(["theme": .string(theme.rawValue), "palette": .string(colours.rawValue), "size": .number(Double(size)), "contrast": .bool(contrast),
          "calm": .bool(calm), "language": .string(language)])
  }
  /// Whatever is stored becomes a look.
  static func parse(_ v: JSON?) -> Look {
    var out = Look()
    guard let o = v?.asObject else { return out }
    out.theme = o["theme"].oneOf(Theme.self) ?? out.theme
    out.colours = o["palette"].oneOf(Colours.self) ?? out.colours
    if let n = o["size"].int(1, 1000), sizes.contains(Int(n)) { out.size = Int(n) }
    out.contrast = o["contrast"].bool ?? false
    out.calm = o["calm"].bool ?? false
    if let s = o["language"].str(12, min: 2), Language(rawValue: s) != nil { out.language = s }
    return out
  }
}

/// The colours of one look as 0xRRGGBB, the same as in packages/paper/paper.css.
public struct PaperTones: Equatable, Sendable {
  /// The window, cards on it, and wells in them.
  public var table: UInt32, sheet: UInt32, well: UInt32
  public var ink: UInt32, muted: UInt32, edge: UInt32
  /// Of 255: an edge is ink that is hardly there, except in high contrast.
  public var edgeAlpha: UInt32
  /// What can be tapped, is chosen or has the focus.
  public var accent: UInt32, onAccent: UInt32
  /// Somebody is connected, something is recorded.
  public var live: UInt32, onLive: UInt32
  public var sun: UInt32, onSun: UInt32
  public var danger: UInt32, dangerSheet: UInt32, warnSheet: UInt32

  public init(_ colours: Look.Colours, dark: Bool, contrast: Bool) {
    var deep: UInt32
    // Ember; the others change what gives them their character.
    if dark {
      (table, sheet, well, ink, muted, edge, edgeAlpha) = (0x111111, 0x1A1A1A, 0x282828, 0xFAFAFA, 0xA6A6A6, 0xFAFAFA, 0x1F)
      (accent, onAccent, deep, live, onLive, sun, onSun) = (0xFF6B3D, 0x240A02, 0xFFA384, 0x5CC6B9, 0x03231F, 0xFFCB66, 0x3B2600)
      (danger, dangerSheet, warnSheet) = (0xFF9C90, 0x3F1C19, 0x443616)
    } else {
      (table, sheet, well, ink, muted, edge, edgeAlpha) = (0xF5F5F5, 0xFFFFFF, 0xEBEBEB, 0x111111, 0x5B5B5B, 0x111111, 0x1F)
      (accent, onAccent, deep, live, onLive, sun, onSun) = (0xBB380C, 0xFFFFFF, 0x7F2405, 0x33AB9D, 0x03231F, 0xFFC24D, 0x3B2600)
      (danger, dangerSheet, warnSheet) = (0xB3201C, 0xFDE5E2, 0xFFF1CF)
    }
    // The accent is warm itself: what is live turns to sea green, and danger towards crimson. Not so next to a cool one.
    if colours != .ember, colours != .terracotta {
      (live, onLive) = (dark ? 0xFF7A50 : 0xFF6B3D, 0x2B0C02)
      (danger, dangerSheet) = dark ? (0xFFAB98, 0x45251F) : (0xB3301F, 0xFDE7E1)
    }
    switch (colours, dark) {
    case (.ember, _): break
    case (.ocean, false):
      (table, sheet, well, ink, muted, edge, edgeAlpha) = (0xF0F4F9, 0xFFFFFF, 0xE6EDF6, 0x12202F, 0x51627A, 0x12202F, 0x1C)
      (accent, onAccent, deep) = (0x1759A8, 0xFFFFFF, 0x0D3F80)
    case (.ocean, true):
      (table, sheet, well, ink, muted, edge, edgeAlpha) = (0x10161F, 0x18212E, 0x222E3E, 0xEAF0F8, 0x9FB1C8, 0xEAF0F8, 0x1F)
      (accent, onAccent, deep) = (0x82B6F7, 0x061C38, 0xB3D4FF)
    case (.graphite, false):
      (table, sheet, well, ink, muted, edge, edgeAlpha) = (0xF3F4F5, 0xFFFFFF, 0xE9EBED, 0x1A1D21, 0x5A6068, 0x1A1D21, 0x1F)
      (accent, onAccent, deep) = (0x38414D, 0xFFFFFF, 0x252C35)
    case (.graphite, true):
      (table, sheet, well, ink, muted, edge, edgeAlpha) = (0x131416, 0x1D1F22, 0x292C30, 0xEFF0F2, 0xA7ADB5, 0xEFF0F2, 0x20)
      (accent, onAccent, deep) = (0xC6CED8, 0x171B20, 0xE3E8EE)
    case (.terracotta, false):
      (table, sheet, well, ink, muted, edge, edgeAlpha) = (0xF8F2EC, 0xFFFDFA, 0xF2E7DE, 0x2B1B14, 0x705A4D, 0x2B1B14, 0x20)
      (accent, onAccent, deep) = (0x9B4722, 0xFFFFFF, 0x6F2E12)
      (danger, dangerSheet) = (0xA81B3F, 0xFCE4E8)
    case (.terracotta, true):
      (table, sheet, well, ink, muted, edge, edgeAlpha) = (0x1B1411, 0x271D19, 0x362923, 0xF6EEEA, 0xC0A89C, 0xF6EEEA, 0x1F)
      (accent, onAccent, deep) = (0xEFA27F, 0x35140A, 0xFFC9B0)
      (danger, dangerSheet) = (0xFFA5B1, 0x4A1F2A)
    case (.plum, false):
      (table, sheet, well, ink, muted, edge, edgeAlpha) = (0xF6F2F7, 0xFFFFFF, 0xEFE7F1, 0x251A29, 0x685A6E, 0x251A29, 0x1C)
      (accent, onAccent, deep) = (0x7A3B87, 0xFFFFFF, 0x572463)
    case (.plum, true):
      (table, sheet, well, ink, muted, edge, edgeAlpha) = (0x181319, 0x231B25, 0x312634, 0xF4EEF5, 0xB8A7BD, 0xF4EEF5, 0x1F)
      (accent, onAccent, deep) = (0xD9A6E4, 0x2C0F34, 0xEFCDF6)
    }
    guard contrast else { return }
    (accent, onLive, onSun, edgeAlpha) = (deep, 0x000000, 0x000000, 0xFF)
    if dark {
      (table, sheet, well, ink, muted, edge, onAccent) = (0x000000, 0x0B0B0B, 0x1D1D1D, 0xFFFFFF, 0xDEDEDE, 0xB3B3B3, 0x000000)
      (danger, dangerSheet, warnSheet) = (0xFFC2B8, 0x35120E, 0x2E2408)
    } else {
      (table, sheet, well, ink, muted, edge, onAccent) = (0xFFFFFF, 0xFFFFFF, 0xF0F0F0, 0x000000, 0x303030, 0x4D4D4D, 0xFFFFFF)
      (danger, dangerSheet, warnSheet) = (0x7D0F14, 0xFFEEEA, 0xFFF4D6)
    }
  }

  /// WCAG contrast of two colours: 1 to 21.
  public static func ratio(_ a: UInt32, _ b: UInt32) -> Double {
    let x = luminance(a), y = luminance(b)
    return (max(x, y) + 0.05) / (min(x, y) + 0.05)
  }
  private static func luminance(_ c: UInt32) -> Double {
    func part(_ shift: UInt32) -> Double {
      let v = Double(c >> shift & 0xFF) / 255
      return v <= 0.04045 ? v / 12.92 : pow((v + 0.055) / 1.055, 2.4)
    }
    return 0.2126 * part(16) + 0.7152 * part(8) + 0.0722 * part(0)
  }
}

/// The controls over the remote picture, which are dark in every theme. Their accent is the one of the palette in the dark.
public struct StageTones: Equatable, Sendable {
  public var surface: UInt32, key: UInt32
  public var ink: UInt32, muted: UInt32
  public var accent: UInt32, sun: UInt32
  public init(_ colours: Look.Colours, contrast: Bool) {
    let tones = PaperTones(colours, dark: true, contrast: contrast)
    (surface, key, ink, muted, accent, sun) = (tones.sheet, tones.well, tones.ink, tones.muted, tones.accent, tones.sun)
  }
}
