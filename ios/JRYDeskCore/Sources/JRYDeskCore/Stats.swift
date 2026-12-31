import Foundation

public struct LinkStats: Equatable, Sendable {
  public var rttMs, fps, kbps: Double?
  public var width, height: Int?
  public var codec: String?
  /// Whether packets go through a TURN relay.
  public var relayed: Bool?
  /// Both devices are on one network, and nothing leaves it.
  public var lan: Bool?
  /// How long a picture waited here for its turn, on average since the last reading.
  public var waitMs: Double?
  /// What decodes the video, as WebRTC calls it: "VideoToolbox", "libvpx".
  public var decoder: String?
  /// The chip does it, not the processor.
  public var hardware: Bool?
  public init(rttMs: Double? = nil, fps: Double? = nil, kbps: Double? = nil, width: Int? = nil, height: Int? = nil,
              codec: String? = nil, relayed: Bool? = nil, lan: Bool? = nil, waitMs: Double? = nil,
              decoder: String? = nil, hardware: Bool? = nil) {
    self.rttMs = rttMs
    self.fps = fps
    self.kbps = kbps
    self.width = width
    self.height = height
    self.codec = codec
    self.relayed = relayed
    self.lan = lan
    self.waitMs = waitMs
    self.decoder = decoder
    self.hardware = hardware
  }
}

/// Turns WebRTC statistics into LinkStats. Remembers the last sample, so keep one per peer connection.
public final class StatsReader {
  public struct Row {
    var id: String
    var type: String
    var timestampMs: Double
    var values: [String: Any]
    public init(id: String, type: String, timestampMs: Double, values: [String: Any]) {
      self.id = id
      self.type = type
      self.timestampMs = timestampMs
      self.values = values
    }
    func num(_ key: String) -> Double? {
      let v = values[key]
      guard let d = (v as? Double) ?? (v as? Int).map(Double.init) ?? (v as? NSNumber)?.doubleValue, d.isFinite else { return nil }
      return d
    }
    func text(_ key: String) -> String? { values[key] as? String }
  }

  private var last: (bytes: Double, frames: Double, at: Double, waited: Double?, shown: Double?)?
  private var answer: LinkStats?
  public init() {}

  /// Addresses that no router passes on.
  static func isPrivate(_ address: String) -> Bool {
    if let a = parseIPv4(address) {
      return a[0] == 10 || a[0] == 127 || a[0] == 192 && a[1] == 168 || a[0] == 172 && (16...31).contains(a[1]) || a[0] == 169 && a[1] == 254
    }
    let a = address.lowercased()
    return a.contains(":") && ["fc", "fd", "fe8", "fe9", "fea", "feb"].contains { a.hasPrefix($0) }
  }

  public func read(_ rows: [Row]) -> LinkStats {
    func row(_ id: String?) -> Row? { id.flatMap { id in rows.first { $0.id == id } } }
    let video = rows.first { $0.type == "inbound-rtp" && $0.text("kind") == "video" }
    // Two askers must not spoil each other's averages.
    if let answer, let video, let last, video.timestampMs - last.at < 500 { return answer }
    let pair = row(rows.first { $0.type == "transport" && $0.text("selectedCandidatePairId") != nil }?.text("selectedCandidatePairId"))
      ?? rows.first { $0.type == "candidate-pair" && $0.text("state") == "succeeded" && ($0.num("nominated") == 1 || $0.values["nominated"] as? Bool == true) }
    let local = row(pair?.text("localCandidateId")), remote = row(pair?.text("remoteCandidateId"))

    var out = LinkStats(rttMs: pair?.num("currentRoundTripTime").map { $0 * 1000 }, fps: video?.num("framesPerSecond"))
    if let video, let bytes = video.num("bytesReceived") {
      let frames = video.num("framesDecoded")
      let at = video.timestampMs
      let waited = video.num("jitterBufferDelay"), shown = video.num("jitterBufferEmittedCount")
      if let last, at > last.at {
        let s = (at - last.at) / 1000
        out.kbps = max(0, (bytes - last.bytes) * 8 / 1000 / s)
        if let waited, let shown, let before = last.waited, let count = last.shown, shown > count {
          out.waitMs = max(0, (waited - before) * 1000 / (shown - count))
        }
        if out.fps == nil { out.fps = frames.map { max(0, ($0 - last.frames) / s) } }
      }
      last = (bytes, frames ?? 0, at, waited, shown)
    }
    out.width = video?.num("frameWidth").flatMap { Int(exactly: $0.rounded()) }
    out.height = video?.num("frameHeight").flatMap { Int(exactly: $0.rounded()) }
    if let mime = row(video?.text("codecId"))?.text("mimeType") {
      out.codec = mime.lowercased().hasPrefix("video/") ? String(mime.dropFirst(6)) : mime
    }
    if let name = video?.text("decoderImplementation"), !name.isEmpty, name != "unknown" {
      out.decoder = name
      out.hardware = name.contains("VideoToolbox") || video?.values["powerEfficientDecoder"] as? Bool == true || video?.num("powerEfficientDecoder") == 1
    }
    if local != nil || remote != nil { out.relayed = local?.text("candidateType") == "relay" || remote?.text("candidateType") == "relay" }
    if let remote, let relayed = out.relayed { out.lan = !relayed && Self.isPrivate(remote.text("address") ?? remote.text("ip") ?? "") }
    answer = out
    return out
  }
}

/// Says when pictures pile up because they cannot be decoded in time: then the computer has to send fewer.
struct SlowWatch {
  private var late = 0

  /// To be called once a second. Frames per second that this device manages, if the computer should be told now.
  mutating func add(_ s: LinkStats?) -> Double? {
    // No connection worth using needs that long to put its packets in order.
    guard let fps = s?.fps, fps > 0, let wait = s?.waitMs, wait > 500 else {
      late = 0
      return nil
    }
    late += 1
    return late % 2 == 0 ? fps : nil
  }
}
