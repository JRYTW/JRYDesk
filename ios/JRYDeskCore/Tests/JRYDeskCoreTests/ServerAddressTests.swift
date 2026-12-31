import Foundation
import Testing
@testable import JRYDeskCore

@Suite struct ServerAddressTests {
  @Test func theFormerNameOfTheServerMeansThePresentOne() throws {
    let move = ServerAddress.Move(from: "https://old.example.com", to: "https://new.example")
    #expect(try ServerAddress("https://old.example.com:443", move: move).origin == "https://new.example")
    #expect(try ServerAddress("https://old.example.com", move: move) == ServerAddress("https://new.example"))
    #expect(try ServerAddress("old.example.com:8443", move: move).origin == "https://old.example.com:8443")
    #expect(try ServerAddress("other.example.com", move: move).origin == "https://other.example.com")
    #expect(move?.origin("https://old.example.com") == "https://new.example")
    #expect(ServerAddress.Move(from: "", to: "https://new.example") == nil)
  }

  static func parse(_ s: String) -> Result<String, ServerAddressError> {
    do { return .success(try ServerAddress(s).text) } catch { return .failure(error as! ServerAddressError) }
  }

  @Test(arguments: [
    ("192.168.1.5", "http://192.168.1.5:8470"),
    (" 192.168.1.5:9000 \n", "http://192.168.1.5:9000"),
    ("http://192.168.1.5:8471/#id=123456789&pw=x", "http://192.168.1.5:8471"),
    ("HTTP://10.0.0.1/", "http://10.0.0.1:8470"),
    ("172.16.0.1", "http://172.16.0.1:8470"), ("172.31.255.255", "http://172.31.255.255:8470"),
    ("100.64.0.1", "http://100.64.0.1:8470"), ("100.127.9.9", "http://100.127.9.9:8470"),
    ("169.254.1.1", "http://169.254.1.1:8470"), ("127.0.0.1:8571", "http://127.0.0.1:8571"),
    ("localhost", "http://localhost:8470"), ("My-PC", "http://my-pc:8470"), ("desktop.local.", "http://desktop.local:8470"),
    ("[::1]:8470", "http://[::1]:8470"), ("fd00::1", "http://[fd00::1]:8470"), ("[FE80:0:0:0:0:0:0:1]", "http://[fe80::1]:8470"),
    ("http://[::ffff:192.168.1.5]:80", "http://[::ffff:c0a8:105]:80"),
    ("https://example.com", "https://example.com:443"), ("https://example.com:8443/x?y", "https://example.com:8443"),
    ("example.com", "https://example.com:443"), ("8.8.8.8", "https://8.8.8.8:443"), ("https://192.168.1.5", "https://192.168.1.5:443"),
    ("https://[2001:db8:0:0:1:0:0:1]", "https://[2001:db8::1:0:0:1]:443"),
  ]) func accepts(_ input: String, _ want: String) throws {
    let a = try ServerAddress(input)
    #expect(a.text == want)
    #expect(try ServerAddress(a.text) == a)
    #expect(a.webSocketURL.absoluteString == want.replacingOccurrences(of: "http", with: "ws") + "/ws")
    #expect(a.webSocketURL.port == a.port)
    #expect(a.webSocketURL.host?.trimmingCharacters(in: ["[", "]"]) == a.host)
  }

  @Test(arguments: [
    "http://example.com", "http://8.8.8.8", "http://172.32.0.1", "http://172.15.0.1", "http://100.128.0.1", "http://100.63.0.1", "http://192.169.0.1",
    "http://169.253.0.1", "http://11.0.0.1", "http://0.0.0.0", "http://[2001:db8::1]", "http://[::ffff:8.8.8.8]", "http://[64:ff9b::c0a8:101]", "http://[::]",
    "http://192.168.1.5.example.com", "http://local.example", "http://localhost.example.com", "http://notlocal.xlocal", "http://10.0.0.1.nip.io", "http://[::192.168.1.5]",
  ]) func refusesPlainHttpOutside(_ input: String) {
    #expect(Self.parse(input) == .failure(.insecure))
  }

  @Test(arguments: [
    // Other spellings of IPv4 addresses, which resolvers accept.
    "http://134744072", "http://0x08080808", "http://010.0.0.1", "http://10.1", "http://192.168.257", "http://0x7f.1", "http://192.168.1.256", "http://192.168.1.05",
    "http://127.0.0.1.1", "http://foo.1", "http://1.2.3.0x4", "http://0x", "2130706433", "http://１９２.168.1.5", "http://192。168。1。5", "http://%31%30.0.0.1",
    // Things that make a URL look like it leads elsewhere.
    "http://192.168.1.1@evil.com", "http://192.168.1.1:80@evil.com", "http://user:pw@192.168.1.1", "http://evil.com\\@192.168.1.1", "http://192.168.1.1\\.evil.com",
    "http://10.0.0.1 .evil.com", "http://10.0.0.1\n.evil.com", "http://10.0.0.1\t", "https://exa mple.com", "https://例え.jp",
    "ftp://10.0.0.1", "javascript:alert(1)", "file:///c:/x", "ws://10.0.0.1", "//10.0.0.1", "http://", "http:///x", "http://:80", ":80", "http://10.0.0.1:", "http://10.0.0.1:0",
    "http://10.0.0.1:65536", "http://10.0.0.1:+80", "http://10.0.0.1:8a", "http://10.0.0.1:99999999999999999999", "http://a..b", "http://.local", ".", "#id=123456789",
    "http://[::1", "http://[::1]x", "http://[127.0.0.1]", "http://[1:2:3:4:5:6:7]", "http://[1::2::3]", "http://[:::1]", "http://[1:2:3:4:5:6:7:8:9]", "http://[12345::]", "http://[+1::]",
    "http://[fe80::1%]", "http://[::1.2.3]",
  ]) func refuses(_ input: String) {
    // Trimming makes one of these valid; that is fine.
    if input == "http://10.0.0.1\t" { return #expect(Self.parse(input) == .success("http://10.0.0.1:8470")) }
    #expect(Self.parse(input) == .failure(.invalid))
  }

  @Test func refusesNothingAndTooMuch() {
    #expect(Self.parse(" \n") == .failure(.empty))
    #expect(Self.parse("http://" + String(repeating: "a", count: 5000)) == .failure(.invalid))
    #expect(Self.parse(String(repeating: "a", count: 64)) == .failure(.invalid))
    for e in [ServerAddressError.empty, .invalid, .insecure] { #expect(!Failures.text(e).title.isEmpty) }
  }

  @Test func readsTheQRCode() throws {
    let link = try ServerLink("http://192.168.1.5:8470/#id=123456789&pw=Ab%2B3xYz9")
    #expect(link.server.text == "http://192.168.1.5:8470")
    #expect(link.hostId == "123456789" && link.password == "Ab+3xYz9")
    let bare = try ServerLink("http://192.168.1.5:8470/")
    #expect(bare.hostId == nil && bare.password == nil)
    #expect(throws: ServerAddressError.insecure) { try ServerLink("http://evil.com/#id=123456789&pw=x") }
  }

  @Test func readsTheFragment() {
    func login(_ s: String) -> [String?]? { ServerLink.login(s).map { [$0.hostId, $0.password] } }
    #expect(login("#id=123456789&pw=Ab%2B3xYz9") == ["123456789", "Ab+3xYz9"])
    #expect(login("#id=123%20456%20789") == ["123456789", nil])
    #expect(login("#id=123+456+789&pw=%E5%AF%86%zz%4") == ["123456789", "密%zz%4"])
    #expect(login("#id=123456789&id=999999999&pw=") == ["123456789", nil])
    for bad in ["", "#", "#pw=x", "#id=12", "#id=<script>", "#id=123456789&pw=" + String(repeating: "x", count: 2000)] { #expect(login(bad) == nil) }
  }
}

@Suite struct LibTests {
  @Test func normalizesHostIds() {
    #expect(HostID.normalize("123 456-789") == "123456789")
    #expect(HostID.normalize("023456789") == nil)
    #expect(HostID.normalize("１２３４５６７８９") == nil)
    #expect(HostID.format("123456789") == "123 456 789")
  }
  @Test func groupsDigitsWhileTyping() {
    #expect(HostID.formatPartial("1234") == "123 4")
    #expect(HostID.formatPartial("123") == "123")
    #expect(HostID.formatPartial("12a3-456 7890123") == "123 456 789")
  }
  @Test func keepsTheCaretAfterTheSameDigit() {
    #expect(HostID.digitCaret("123 4", 4) == 5)
    #expect(HostID.digitCaret("123 4", 3) == 3)
    #expect(HostID.digitCaret("123 456 789", 9) == 11)
  }
  @Test func formatsSizes() {
    #expect([0, 1023, 1536, 150 * 1024 * 1024, 1_288_490_189].map(formatBytes) == ["0 B", "1023 B", "1.5 KB", "150 MB", "1.2 GB"])
  }
  @Test func everyFailureHasAText() {
    let codes = Dictionary(uniqueKeysWithValues: object(SharedVectors.load("v3.json")["codes"]).pairs.map {
      ($0.key.replacingOccurrences(of: "-", with: "").lowercased(), "PD-" + $0.value.stringify())
    })
    for c in FailureCode.allCases { #expect(Failures.text(c).hint == codes[c.rawValue.replacingOccurrences(of: "-", with: "")]) }
    for c in TransferError.allCases where c != .cancelled {
      #expect(Failures.text(c).hasSuffix("（\(codes["file:" + c.rawValue.lowercased()] ?? "?")）"))
    }
    #expect(Failures.text(DeskAddressError.id).hint == codes["address:id"] && Failures.text(ServerAddressError.insecure).hint == codes["server:insecure"])
    for c in SignalErrorCode.allCases { #expect(FailureCode(c).rawValue == "signal:" + c.rawValue) }
    for c in AuthFailReason.allCases { #expect(FailureCode(c).rawValue == "auth:" + c.rawValue) }
    for c in SessionEndReason.allCases { #expect(FailureCode(c).rawValue == "end:" + c.rawValue) }
    for c in ByeReason.allCases { #expect(FailureCode(c).rawValue == "bye:" + c.rawValue) }
  }
  @MainActor @Test func aBackgroundLivesAsLongAsItsComputer() {
    let defaults = MemoryStore(), secure = MemoryStore()
    let s = Store(defaults: defaults, secure: secure)
    s.touchHost("123456789", name: "PC", server: nil)
    s.setCover("123456789", "/9jA")
    #expect(Store(defaults: defaults, secure: secure).cover("123456789") == Data([0xff, 0xd8, 0xc0]))
    s.removeHost("123456789")
    #expect(s.cover("123456789") == nil && Store(defaults: defaults, secure: secure).cover("123456789") == nil)
  }
  @Test func readsStatistics() {
    let reader = StatsReader()
    func rows(_ bytes: Double, _ frames: Int, _ at: Double) -> [StatsReader.Row] {
      [.init(id: "V", type: "inbound-rtp", timestampMs: at, values: ["kind": "video", "bytesReceived": bytes, "framesDecoded": frames, "frameWidth": 1920, "frameHeight": 1080.0, "codecId": "C"]),
       .init(id: "C", type: "codec", timestampMs: at, values: ["mimeType": "video/H264"]),
       .init(id: "T", type: "transport", timestampMs: at, values: ["selectedCandidatePairId": "P"]),
       .init(id: "P", type: "candidate-pair", timestampMs: at, values: ["localCandidateId": "L", "remoteCandidateId": "R", "currentRoundTripTime": 0.012]),
       .init(id: "L", type: "local-candidate", timestampMs: at, values: ["candidateType": "host"]),
       .init(id: "R", type: "remote-candidate", timestampMs: at, values: ["candidateType": "relay"])]
    }
    #expect(reader.read(rows(1000, 10, 1000)) == LinkStats(rttMs: 12, width: 1920, height: 1080, codec: "H264", relayed: true, lan: false))
    #expect(reader.read(rows(126_000, 40, 2000)) == LinkStats(rttMs: 12, fps: 30, kbps: 1000, width: 1920, height: 1080, codec: "H264", relayed: true, lan: false))
    #expect(StatsReader().read([]) == LinkStats())
    func decoder(_ values: [String: Any]) -> LinkStats {
      StatsReader().read([.init(id: "V", type: "inbound-rtp", timestampMs: 1, values: values.merging(["kind": "video"]) { a, _ in a })])
    }
    let fast = decoder(["decoderImplementation": "VideoToolbox"]), slow = decoder(["decoderImplementation": "libvpx"]), none = decoder(["decoderImplementation": "unknown"])
    #expect(fast.decoder == "VideoToolbox" && fast.hardware == true)
    #expect(slow.decoder == "libvpx" && slow.hardware == false)
    #expect(decoder(["decoderImplementation": "X", "powerEfficientDecoder": NSNumber(value: true)]).hardware == true)
    #expect(none.decoder == nil && none.hardware == nil)
    func path(_ address: String) -> Bool? {
      StatsReader().read(rows(0, 0, 1000).dropLast() + [.init(id: "R", type: "remote-candidate", timestampMs: 1000, values: ["candidateType": "prflx", "address": address])]).lan
    }
    #expect(["192.168.1.9", "172.31.0.1", "fe80::1", "172.32.0.1", "8.8.8.8", "fdic.example"].map(path) == [true, true, true, false, false, false])
  }
  @Test func noticesWhenPicturesPileUp() {
    let reader = StatsReader()
    func wait(_ at: Double, _ delay: Double, _ count: Int) -> Double? {
      reader.read([.init(id: "V", type: "inbound-rtp", timestampMs: at, values: [
        "kind": "video", "bytesReceived": 1, "jitterBufferDelay": delay, "jitterBufferEmittedCount": count])]).waitMs
    }
    let waits = [wait(1000, 1, 100), wait(2000, 11, 120), wait(2100, 99, 121), wait(3000, 12, 140), wait(4000, 12, 140)]
    #expect(waits == [nil, 500, 500, 50, nil])
    var slow = SlowWatch()
    let said = [900, 80, 900, 1800, 2700, 3600, nil].map { slow.add(LinkStats(fps: 15, waitMs: $0)) }
    #expect(said == [nil, nil, nil, 15, nil, 15, nil])
    #expect(slow.add(nil) == nil)
  }
}

final class MemoryStore: KeyValueStore {
  var map: [String: Data] = [:]
  func data(forKey key: String) -> Data? { map[key] }
  func set(_ data: Data?, forKey key: String) { map[key] = data }
  var text: String { map.sorted { $0.key < $1.key }.map { $0.key + "=" + String(decoding: $0.value, as: UTF8.self) }.joined(separator: "\n") }
}
final class BrokenStore: KeyValueStore {
  func data(forKey key: String) -> Data? { nil }
  func set(_ data: Data?, forKey key: String) {}
}

@MainActor @Suite struct StoreTests {
  @Test func worksWhenStorageIsBroken() {
    let s = Store(defaults: BrokenStore(), secure: BrokenStore())
    #expect(s.deviceId.count == 32)
    s.setToken(.trusted, "123456789", StoredToken(token: DeskCrypto.randomToken(), expiresAt: nil, verified: true))
    #expect(s.remembers("123456789"))
    s.removeHost("123456789")
    #expect(!s.remembers("123456789"))
  }
  @Test func forgetsALoginButKeepsTheComputer() throws {
    let defaults = MemoryStore(), secure = MemoryStore()
    let s = Store(defaults: defaults, secure: secure)
    let trusted = StoredToken(token: DeskCrypto.randomToken(), expiresAt: nil, verified: true)
    let other = StoredToken(token: DeskCrypto.randomToken(), expiresAt: nil, verified: true)
    s.touchHost("123456789", name: "書房電腦", server: try ServerAddress("192.168.1.5"))
    s.setFavorite("123456789", true)
    let host = s.host("123456789")
    s.setToken(.trusted, "123456789", trusted)
    s.setToken(.resume, "123456789", StoredToken(token: DeskCrypto.randomToken(), expiresAt: nil, verified: true))
    s.setToken(.trusted, "999999999", other)
    var changes = 0
    s.onChange = { changes += 1 }
    s.forgetLogin("123456789")
    #expect(!s.remembers("123456789") && s.token(.trusted, "123456789") == nil && s.token(.resume, "123456789") == nil)
    #expect(changes > 0 && host != nil && s.host("123456789") == host)
    #expect(!secure.text.contains(trusted.token))
    // Also after a restart, and without touching other computers.
    let again = Store(defaults: defaults, secure: secure)
    #expect(!again.remembers("123456789") && again.host("123456789") == host)
    #expect(again.token(.trusted, "999999999") == other)
    s.forgetLogin("555555555")
    #expect(s.hosts.count == 1)
  }
  @Test func startsVersionTwoWithItsOwnGestures() {
    let kv = MemoryStore()
    kv.map["pd.prefs"] = Data(#"{"mode":"touch","speed":1.4,"helpSeen":true}"#.utf8)
    #expect(Store(defaults: kv, secure: MemoryStore()).prefs == Prefs(mode: .trackpad, speed: 1.4, helpSeen: false))
  }
  @Test func keepsADeviceId() {
    let kv = MemoryStore()
    let id = Store(defaults: MemoryStore(), secure: kv).deviceId
    #expect(Store(defaults: MemoryStore(), secure: kv).deviceId == id)
    kv.map["pd.device"] = Data("short!".utf8)
    #expect(Store(defaults: MemoryStore(), secure: kv).deviceId.count == 32)
  }
  @Test func keepsFavouritesBeyondTheRecentLimitAndIgnoresDamagedData() async throws {
    let kv = MemoryStore()
    kv.map["pd.hosts"] = Data(#"[{"id":"1"},5,null]"#.utf8)
    kv.map["pd.prefs"] = Data("[]".utf8)
    let clock = TestScheduler()
    let s = Store(defaults: kv, secure: MemoryStore(), scheduler: clock)
    #expect(s.hosts.isEmpty && s.prefs == Prefs())
    let server = try ServerAddress("192.168.1.5")
    s.touchHost("100000000", name: "fav", server: server)
    let start = clock.now
    await clock.advance(1)
    s.setFavorite("100000000", true)
    s.setAlias("100000000", " 老家 ")
    for i in 1...25 {
      await clock.advance(1)
      s.touchHost(String(100_000_000 + i), name: "pc\(i)", server: nil)
    }
    #expect(s.hosts.count == 21)
    #expect(s.hosts.first?.name == "pc25")
    s.setPrefs { $0.mode = .touch; $0.speed = 1.5; $0.server = server; $0.updateCheckedAt = 7; $0.autoPictures = false }
    let again = Store(defaults: kv, secure: MemoryStore())
    #expect(again.hosts == s.hosts)
    #expect(again.host("100000000") == KnownHost(id: "100000000", name: "fav", alias: "老家", favorite: true, lastAt: start, editedAt: start + 2, server: server))
    #expect(again.prefs == Prefs(mode: .touch, speed: 1.5, server: server, updateCheckedAt: 7, autoPictures: false))
    // A later login without a name or address keeps what is known.
    await clock.advance(1)
    s.touchHost("100000000", name: "", server: nil)
    #expect(s.hosts.first?.editedAt == start + 2)
    #expect(s.hosts.first?.displayName == "老家" && s.hosts.first?.server == server)
  }
}

@Suite struct SdpTests {
  private let offer = [
    "v=0", "a=group:BUNDLE 0 1 2", "m=audio 9 UDP/TLS/RTP/SAVPF 111", "a=mid:0", "a=rtpmap:111 opus/48000/2",
    "m=video 9 UDP/TLS/RTP/SAVPF 96 97 98 99 100 101", "c=IN IP4 0.0.0.0", "a=mid:1", "a=rtpmap:96 H264/90000", "a=rtcp-fb:96 nack pli",
    "a=fmtp:96 packetization-mode=1", "a=rtpmap:97 rtx/90000", "a=fmtp:97 apt=96", "a=rtpmap:98 VP8/90000", "a=rtcp-fb:98 nack pli",
    "a=rtpmap:99 rtx/90000", "a=fmtp:99 apt=98", "a=rtpmap:100 H265/90000", "a=rtpmap:101 red/90000", "a=ssrc:1 cname:x",
    "m=application 9 UDP/DTLS/SCTP webrtc-datachannel", "a=mid:2", "",
  ].joined(separator: "\r\n")

  @Test func withoutHardwareOnlySoftwareCodecsAreLeft() {
    let made = Sdp.softwareVideo(offer).components(separatedBy: "\r\n")
    #expect(made.contains("m=video 9 UDP/TLS/RTP/SAVPF 98 99 101"))
    #expect(!made.contains { $0.contains("H26") || $0.hasPrefix("a=rtcp-fb:96") || $0.hasPrefix("a=fmtp:96") || $0.contains(":97 ") })
    // Everything else stays, in its place.
    #expect(made == offer.components(separatedBy: "\r\n").compactMap { line in
      if line.hasPrefix("m=video") { return "m=video 9 UDP/TLS/RTP/SAVPF 98 99 101" }
      return ["a=rtpmap:96", "a=rtcp-fb:96", "a=fmtp:96", "a=rtpmap:97", "a=fmtp:97", "a=rtpmap:100"].contains { line.hasPrefix($0) } ? nil : line
    })
  }
  @Test func anOfferWithoutAChoiceStays() {
    let only = "v=0\nm=video 9 UDP/TLS/RTP/SAVPF 96 97\na=rtpmap:96 H264/90000\na=rtpmap:97 rtx/90000\na=fmtp:97 apt=96\n"
    #expect(Sdp.softwareVideo(only) == only)
    for sdp in ["", "v=0\r\n", "v=0\nm=audio 9 X 111\n", "v=0\nm=video 9 UDP/TLS/RTP/SAVPF 98\na=rtpmap:98 VP8/90000\n"] { #expect(Sdp.softwareVideo(sdp) == sdp) }
  }
}
