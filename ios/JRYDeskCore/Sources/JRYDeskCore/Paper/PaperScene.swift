import Foundation

public enum PaperInk: String, CaseIterable, Sendable {
  case sky, halo, sun, far, mid, near, frame1, frame2, frame3, land, trunk, leaf, leaf2, light, pop
}

/// Colours as 0xRRGGBB.
public struct PaperPalette: Equatable, Sendable {
  private let colors: [PaperInk: UInt32]
  public subscript(ink: PaperInk) -> UInt32 { colors[ink] ?? 0 }

  init(sky: UInt32, halo: UInt32, sun: UInt32, far: UInt32, mid: UInt32, near: UInt32, frame3: UInt32, frame2: UInt32, frame1: UInt32,
       land: UInt32, trunk: UInt32, leaf: UInt32, leaf2: UInt32, light: UInt32, pop: UInt32) {
    colors = [.sky: sky, .halo: halo, .sun: sun, .far: far, .mid: mid, .near: near, .frame3: frame3, .frame2: frame2, .frame1: frame1,
              .land: land, .trunk: trunk, .leaf: leaf, .leaf2: leaf2, .light: light, .pop: pop]
  }

  /// lagoon (the colours of the app itself), plum, harbour, orchard, brick, dusk
  public static let day: [PaperPalette] = [
    PaperPalette(sky: 0xFFE6B8, halo: 0xFFD089, sun: 0xFF8552, far: 0x8FD0BD, mid: 0x4BAB94, near: 0x23806D, frame3: 0xBFE5D6, frame2: 0x5CB7A0,
                 frame1: 0x0F5E4E, land: 0xFFD48A, trunk: 0x8A4B32, leaf: 0x0F6A55, leaf2: 0x1F8A6D, light: 0xFFF8E9, pop: 0xFF8552),
    PaperPalette(sky: 0xFFDCCB, halo: 0xFFBFA8, sun: 0xF25F5C, far: 0xD9A5C7, mid: 0xA86AA4, near: 0x734580, frame3: 0xF0C9D8, frame2: 0xA9689F,
                 frame1: 0x4C2A5E, land: 0xFFC9A0, trunk: 0x5D2C3F, leaf: 0x4C2A5E, leaf2: 0x734580, light: 0xFFF3EC, pop: 0xFFB84C),
    PaperPalette(sky: 0xFDF0CF, halo: 0xFFE09A, sun: 0xFFB238, far: 0xA3CFE6, mid: 0x5A9ECB, near: 0x2F6FA3, frame3: 0xC9E4F0, frame2: 0x6AAED3,
                 frame1: 0x1C4A75, land: 0xF7D9A0, trunk: 0x70452F, leaf: 0x1D6B63, leaf2: 0x2F8D7D, light: 0xFFFAF0, pop: 0xFF7657),
    PaperPalette(sky: 0xFFF0C9, halo: 0xFFDC8F, sun: 0xFF9D3C, far: 0xCFD88A, mid: 0x94B04E, near: 0x5E8234, frame3: 0xE6E7AB, frame2: 0xA5BB57,
                 frame1: 0x3F5C26, land: 0xFFD99A, trunk: 0x7A4A2A, leaf: 0x3F6D2B, leaf2: 0x5E8E38, light: 0xFFFBEA, pop: 0xE85D4A),
    PaperPalette(sky: 0xFFE9D1, halo: 0xFFD0A3, sun: 0xFFF6DF, far: 0xF3B48B, mid: 0xDE7F5B, near: 0xB4523D, frame3: 0xFFD3B5, frame2: 0xE28A63,
                 frame1: 0x7D2F2A, land: 0xFFDFAE, trunk: 0x5B2620, leaf: 0x2F6B5C, leaf2: 0x44897A, light: 0xFFF7EC, pop: 0x2F8D7D),
    PaperPalette(sky: 0xD8DCF8, halo: 0xC0C6F3, sun: 0xFFD166, far: 0x9AA4DE, mid: 0x6673C0, near: 0x434C93, frame3: 0xC5CBF0, frame2: 0x7F8AD0,
                 frame1: 0x282F66, land: 0xF3CFA4, trunk: 0x4A2F45, leaf: 0x28506B, leaf2: 0x3A6F87, light: 0xF7F7FF, pop: 0xFF8A5C),
  ]
  /// The lamp behind the box is off: not connected.
  public static let night = PaperPalette(
    sky: 0x2C4A63, halo: 0x3A5D78, sun: 0xF3E3B2, far: 0x2A6470, mid: 0x1F4F5B, near: 0x173E49, frame3: 0x23505A, frame2: 0x173D46,
    frame1: 0x0C252C, land: 0x5D6B62, trunk: 0x241C22, leaf: 0x0F3533, leaf2: 0x17483F, light: 0xE9F1EA, pop: 0xFFB35C)
}

/// One sheet of paper. Sheets are listed from the back to the front.
public struct PaperSheetPart: Equatable, Sendable {
  public var path: PaperPath
  /// The opening of a frame. It runs against `path`, so both rules of filling leave it open.
  public var opening: PaperPath?
  public var ink: PaperInk
  /// 0 is glued to the back, 1 is nearest to the viewer: how far it moves and how long its shadow is.
  public var depth: Double
  /// Moves with the state of the connection.
  public var isSun = false
}

public struct PaperScene: Equatable, Sendable {
  public enum Motif: String, CaseIterable, Sendable { case palm, boat, peaks, house, balloon, cactus }

  public var width, height: Double
  public var sheets: [PaperSheetPart]
  public var palette: PaperPalette

  /// A light box: frames with hand-cut openings, and behind them a small landscape.
  public init(width w: Double, height h: Double, seed: UInt32, motif: Motif? = nil, open: Double = 1, palette: PaperPalette? = nil) {
    width = w
    height = h
    self.palette = palette ?? PaperPalette.day[0]
    let motif = motif ?? Motif.allCases[Int(seed) % Motif.allCases.count]
    var rnd = PaperRandom(seed)
    let u = min(w, h), cx = w / 2, cy = h / 2
    let sunX = cx + (rnd.next() - 0.5) * w * 0.24
    let sunY = h * 0.4
    var out = [
      PaperSheetPart(path: .rect(-60, -60, w + 120, h + 120), ink: .sky, depth: 0),
      PaperSheetPart(path: .blob(sunX, sunY, u * 0.42, u * 0.42, wobble: 0.05, points: 11, &rnd), ink: .halo, depth: 0.06, isSun: true),
      PaperSheetPart(path: .ellipse(sunX, sunY, u * 0.23), ink: .sun, depth: 0.12, isSun: true),
      PaperSheetPart(path: .ridge(w, h, top: h * 0.6, swing: u * 0.055, bumps: 5, &rnd), ink: .far, depth: 0.2),
    ]
    out += Self.draw(motif, w, h, u, &rnd)
    out.append(PaperSheetPart(path: .ridge(w, h, top: h * 0.82, swing: u * 0.04, bumps: 6, &rnd), ink: .near, depth: 0.55))
    let frames: [(PaperInk, Double, Double, Int, Double)] = [(.frame3, 0.475, 0.055, 13, 0.68), (.frame2, 0.52, 0.06, 12, 0.82), (.frame1, 0.57, 0.065, 11, 1)]
    for (ink, size, wobble, points, depth) in frames {
      let hole = PaperPath.blob(cx, cy, w * size * open, h * size * open, wobble: wobble, points: points, &rnd)
      out.append(PaperSheetPart(path: .rect(-80, -80, w + 160, h + 160), opening: hole.reversed, ink: ink, depth: depth))
    }
    sheets = out
  }

  /// Every computer gets a picture of its own that never changes, the same on the phone, on Windows and on the web.
  public static func of(hostId: String, width: Double, height: Double) -> PaperScene {
    let seed = PaperSeed.of(hostId)
    return PaperScene(width: width, height: height, seed: seed, palette: PaperPalette.day[Int(seed >> 8) % PaperPalette.day.count])
  }

  private static func draw(_ motif: Motif, _ w: Double, _ h: Double, _ u: Double, _ rnd: inout PaperRandom) -> [PaperSheetPart] {
    typealias S = PaperSheetPart
    func pt(_ x: Double, _ y: Double) -> PaperPoint { PaperPoint(x, y) }
    let mid = PaperPath.ridge(w, h, top: h * 0.71, swing: u * 0.045, bumps: 5, &rnd)
    func ground(_ depth: Double) -> S { S(path: mid, ink: .mid, depth: depth) }
    let x = w * (0.42 + rnd.next() * 0.16)
    let base = h * 0.75
    switch motif {
    case .palm:
      return [ground(0.32)] + palm(x - u * 0.12, base, size: u * 0.5, depth: 0.45)
    case .boat:
      let s = u * 0.2
      let sail: [PaperPoint] = [pt(x, base - s * 1.75), pt(x, base - s * 0.28), pt(x - s * 0.85, base - s * 0.28)]
      let jib: [PaperPoint] = [pt(x + s * 0.1, base - s * 1.5), pt(x + s * 0.1, base - s * 0.28), pt(x + s * 0.8, base - s * 0.28)]
      let hull: [PaperPoint] = [pt(x - s, base - s * 0.16), pt(x + s, base - s * 0.16), pt(x + s * 0.62, base + s * 0.34), pt(x - s * 0.66, base + s * 0.34)]
      return [
        S(path: .polygon(sail), ink: .light, depth: 0.38), S(path: .polygon(jib), ink: .pop, depth: 0.42),
        S(path: .polygon(hull), ink: .trunk, depth: 0.44), ground(0.48),
      ]
    case .peaks:
      func peak(_ px: Double, _ top: Double, _ half: Double) -> PaperPath {
        .polygon([pt(px - half, base + u * 0.1), pt(px, top), pt(px + half, base + u * 0.1)])
      }
      func cap(_ px: Double, _ top: Double, _ s: Double) -> PaperPath {
        let low = top + s * 0.72, high = top + s * 0.55
        let points: [PaperPoint] = [pt(px, top), pt(px + s * 0.5, low), pt(px + s * 0.18, high), pt(px - s * 0.06, top + s * 0.8), pt(px - s * 0.24, high), pt(px - s * 0.5, low)]
        return .polygon(points)
      }
      return [
        S(path: peak(x + u * 0.2, h * 0.42, u * 0.3), ink: .mid, depth: 0.28), S(path: cap(x + u * 0.2, h * 0.42, u * 0.16), ink: .light, depth: 0.3),
        S(path: peak(x - u * 0.1, h * 0.3, u * 0.38), ink: .near, depth: 0.36), S(path: cap(x - u * 0.1, h * 0.3, u * 0.22), ink: .light, depth: 0.38),
        ground(0.46),
      ]
    case .house:
      let s = u * 0.17
      let roof: [PaperPoint] = [pt(x - s * 1.35, base - s * 0.98), pt(x, base - s * 2.05), pt(x + s * 1.35, base - s * 0.98)]
      return [
        ground(0.32),
        S(path: .rect(x + s * 0.42, base - s * 1.9, s * 0.3, s * 0.7), ink: .trunk, depth: 0.38),
        S(path: .rect(x - s, base - s * 1.05, s * 2, s * 1.4), ink: .light, depth: 0.4),
        S(path: .rect(x - s * 0.2, base - s * 0.55, s * 0.45, s * 0.9), ink: .near, depth: 0.42),
        S(path: .rect(x - s * 0.75, base - s * 0.65, s * 0.36, s * 0.36), ink: .sun, depth: 0.42),
        S(path: .polygon(roof), ink: .pop, depth: 0.46),
      ] + palm(x + s * 2.1, base + s * 0.3, size: u * 0.32, depth: 0.5)
    case .balloon:
      let r = u * 0.17, y = h * 0.36
      let ropes: [PaperPoint] = [pt(x - r * 0.55, y + r * 0.8), pt(x + r * 0.55, y + r * 0.8), pt(x + r * 0.22, y + r * 1.55), pt(x - r * 0.22, y + r * 1.55)]
      return [
        ground(0.32),
        S(path: .polygon(ropes), ink: .trunk, depth: 0.4),
        S(path: .rect(x - r * 0.26, y + r * 1.5, r * 0.52, r * 0.42), ink: .land, depth: 0.42),
        S(path: .ellipse(x, y, r, r * 1.08), ink: .pop, depth: 0.46),
        S(path: .ellipse(x, y, r * 0.62, r * 1.08), ink: .light, depth: 0.48),
        S(path: .ellipse(x, y, r * 0.26, r * 1.08), ink: .pop, depth: 0.5),
      ]
    case .cactus:
      let s = u * 0.2
      return [
        ground(0.32),
        S(path: .capsule(x - s * 0.62, base - s * 0.55, x - s * 0.62, base - s * 1.1, s * 0.17), ink: .leaf2, depth: 0.4),
        S(path: .capsule(x - s * 0.62, base - s * 0.55, x, base - s * 0.45, s * 0.17), ink: .leaf2, depth: 0.4),
        S(path: .capsule(x + s * 0.62, base - s * 0.85, x + s * 0.62, base - s * 1.45, s * 0.16), ink: .leaf2, depth: 0.4),
        S(path: .capsule(x + s * 0.62, base - s * 0.85, x, base - s * 0.75, s * 0.16), ink: .leaf2, depth: 0.4),
        S(path: .capsule(x, base + s * 0.4, x, base - s * 1.75, s * 0.27), ink: .leaf, depth: 0.45),
        S(path: .ellipse(x + s * 0.05, base - s * 2.02, s * 0.17, s * 0.13), ink: .pop, depth: 0.5),
      ]
    }
  }

  /// The palm of the logo: a leaning trunk and seven fronds.
  public static func palm(_ x: Double, _ base: Double, size: Double, depth: Double) -> [PaperSheetPart] {
    let top = PaperPoint(x + size * 0.17, base - size * 0.72)
    let trunk: [PaperPoint] = [
      PaperPoint(x - size * 0.055, base + size * 0.12), PaperPoint(x - size * 0.02, base - size * 0.3), PaperPoint(top.x - size * 0.028, top.y),
      PaperPoint(top.x + size * 0.028, top.y), PaperPoint(x + size * 0.05, base - size * 0.28), PaperPoint(x + size * 0.06, base + size * 0.12),
    ]
    func f(_ deg: Double, _ len: Double, _ ink: PaperInk, _ dz: Double) -> PaperSheetPart {
      let a = deg * .pi / 180
      let path = PaperPath.frond(top.x, top.y, length: size * len, width: size * 0.105, angle: a, bend: cos(a) >= 0 ? 0.5 : -0.5, notches: 7)
      return PaperSheetPart(path: path, ink: ink, depth: depth + dz)
    }
    return [
      f(-118, 0.44, .leaf2, 0), f(-62, 0.44, .leaf2, 0),
      PaperSheetPart(path: .polygon(trunk), ink: .trunk, depth: depth + 0.02),
      f(-172, 0.5, .leaf, 0.04), f(-8, 0.5, .leaf, 0.04), f(-146, 0.52, .leaf2, 0.06), f(-34, 0.52, .leaf2, 0.06), f(-90, 0.4, .leaf, 0.07),
      PaperSheetPart(path: .ellipse(top.x, top.y + size * 0.02, size * 0.045), ink: .pop, depth: depth + 0.09),
    ]
  }
}
