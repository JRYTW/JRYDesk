import Foundation

public struct Insets: Equatable, Sendable {
  public var top, right, bottom, left: Double
  public init(top: Double = 0, right: Double = 0, bottom: Double = 0, left: Double = 0) {
    self.top = top
    self.right = right
    self.bottom = bottom
    self.left = left
  }
}

func clamp(_ v: Double, _ lo: Double, _ hi: Double) -> Double { min(hi, max(lo, v)) }

/// Maps between stage points and the remote display, through letterboxing, zoom and pan.
@MainActor public final class ViewTransform {
  public static let minZoom = 1.0, maxZoom = 6.0

  public private(set) var width = 0.0
  public private(set) var height = 0.0
  public private(set) var videoWidth = 0.0
  public private(set) var videoHeight = 0.0
  public private(set) var zoom = 1.0
  public private(set) var left = 0.0
  public private(set) var top = 0.0
  public var onChange: (() -> Void)?
  private var safe = Insets()
  private var keyboard = 0.0

  public init() {}

  /// Scale at zoom 1. The keyboard does not shrink the picture; it only limits what is visible.
  public var fit: Double {
    guard videoWidth > 0, videoHeight > 0, width > 0, height > 0 else { return 0 }
    return max(0, min((width - safe.left - safe.right) / videoWidth, (height - safe.top - safe.bottom) / videoHeight))
  }
  public var contentWidth: Double { videoWidth * fit * zoom }
  public var contentHeight: Double { videoHeight * fit * zoom }
  private var area: (x0: Double, x1: Double, y0: Double, y1: Double) {
    (safe.left, width - safe.right, safe.top, height - max(safe.bottom, keyboard))
  }
  /// True when part of the picture is out of sight, so dragging should pan.
  public var pannable: Bool {
    let a = area
    return contentWidth > a.x1 - a.x0 + 1 || contentHeight > a.y1 - a.y0 + 1
  }

  public func setStage(width: Double, height: Double, safe: Insets, keyboard: Double) {
    let centre = fit > 0 ? toNorm(self.width / 2, self.height / 2) : nil
    let resized = width != self.width || height != self.height
    self.width = width
    self.height = height
    self.safe = safe
    self.keyboard = keyboard
    if resized, let centre {
      left = width / 2 - centre.x * contentWidth
      top = height / 2 - centre.y * contentHeight
    }
    settle()
  }

  public func setVideo(width: Double, height: Double) {
    guard width > 0, height > 0, width != videoWidth || height != videoHeight else { return }
    let aspect = videoHeight > 0 ? videoWidth / videoHeight : 0
    videoWidth = width
    videoHeight = height
    // The encoder changes resolution under load; only another shape means another display.
    if abs(aspect - width / height) > 0.02 { zoom = 1 }
    settle()
  }

  /// Stage point to 0..1 of the remote display, clamped to its edges.
  public func toNorm(_ x: Double, _ y: Double) -> NormPoint {
    let w = contentWidth, h = contentHeight
    guard w > 0, h > 0 else { return NormPoint(x: 0, y: 0) }
    return NormPoint(x: clamp((x - left) / w, 0, 1), y: clamp((y - top) / h, 0, 1))
  }

  /// Whether a stage point is on the picture, give or take `margin`.
  public func contains(_ x: Double, _ y: Double, margin: Double = 0) -> Bool {
    fit > 0 && x >= left - margin && y >= top - margin && x <= left + contentWidth + margin && y <= top + contentHeight + margin
  }

  public func zoomAt(_ x: Double, _ y: Double, factor: Double) {
    let next = clamp(zoom * factor, Self.minZoom, Self.maxZoom)
    let k = next / zoom
    zoom = next
    left = x - (x - left) * k
    top = y - (y - top) * k
    settle()
  }

  public func panBy(_ dx: Double, _ dy: Double) {
    left += dx
    top += dy
    settle()
  }

  public struct Place: Equatable, Sendable { public var zoom, left, top: Double }
  public var place: Place { Place(zoom: zoom, left: left, top: top) }
  public func go(to p: Place) {
    zoom = clamp(p.zoom, Self.minZoom, Self.maxZoom)
    left = p.left
    top = p.top
    settle()
  }

  /// Pans as little as needed to keep a remote point away from the edges of the visible area.
  public func reveal(_ nx: Double, _ ny: Double) {
    guard pannable else { return }
    let a = area
    let mx = (a.x1 - a.x0) * 0.2, my = (a.y1 - a.y0) * 0.2
    let px = left + nx * contentWidth, py = top + ny * contentHeight
    let dx = clamp(px, a.x0 + mx, a.x1 - mx) - px
    let dy = clamp(py, a.y0 + my, a.y1 - my) - py
    if dx != 0 || dy != 0 { panBy(dx, dy) }
  }

  private func settle() {
    func place(_ pos: Double, _ size: Double, _ lo: Double, _ hi: Double) -> Double {
      let room = hi - lo
      return size <= room ? lo + (room - size) / 2 : clamp(pos, hi - size, lo)
    }
    let a = area
    left = place(left, contentWidth, a.x0, a.x1)
    top = place(top, contentHeight, a.y0, a.y1)
    onChange?()
  }
}
