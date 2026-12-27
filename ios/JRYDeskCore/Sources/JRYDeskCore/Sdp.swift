import Foundation

public enum Sdp {
  /// The video codecs that iOS decodes with its hardware.
  private static let fast: Set<String> = ["H264", "H265"]

  /// The offer of a computer without them, so that both sides agree on one that is decoded in software.
  /// Unchanged when nothing else would be left.
  public static func softwareVideo(_ offer: String) -> String {
    let end = offer.contains("\r\n") ? "\r\n" : "\n"
    var lines = offer.components(separatedBy: end)
    guard let start = lines.firstIndex(where: { $0.hasPrefix("m=video ") }) else { return offer }
    let stop = lines[(start + 1)...].firstIndex { $0.hasPrefix("m=") } ?? lines.count
    /// "a=rtpmap:96 H264/90000": the number, and what follows it.
    func number(_ line: String, _ kind: String) -> (id: String, rest: String)? {
      guard line.hasPrefix(kind) else { return nil }
      let parts = line.dropFirst(kind.count).split(separator: " ", maxSplits: 1).map(String.init)
      return parts.first.map { ($0, parts.count > 1 ? parts[1] : "") }
    }
    var gone: Set<String> = [], real = 0
    for line in lines[start..<stop] {
      guard let map = number(line, "a=rtpmap:"), let name = map.rest.split(separator: "/").first?.uppercased() else { continue }
      if fast.contains(name) { gone.insert(map.id) } else if !["RTX", "RED", "ULPFEC", "FLEXFEC-03"].contains(name) { real += 1 }
    }
    if gone.isEmpty || real == 0 { return offer }
    // Repeated packets have a number of their own.
    for line in lines[start..<stop] {
      if let format = number(line, "a=fmtp:"), format.rest.hasPrefix("apt="), gone.contains(String(format.rest.dropFirst(4))) { gone.insert(format.id) }
    }
    // m=video 9 UDP/TLS/RTP/SAVPF 96 97 …
    let media = lines[start].split(separator: " ").map(String.init)
    lines[start] = (media.prefix(3) + media.dropFirst(3).filter { !gone.contains($0) }).joined(separator: " ")
    let kept = lines[start..<stop].filter { line in
      !["a=rtpmap:", "a=fmtp:", "a=rtcp-fb:"].contains { kind in number(line, kind).map { gone.contains($0.id) } ?? false }
    }
    lines.replaceSubrange(start..<stop, with: kept)
    return lines.joined(separator: end)
  }
}
