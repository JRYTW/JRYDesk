import Foundation
import Testing
@testable import JRYDeskCore

/// Written by scripts/vectors.mjs and vectors3.mjs with the TypeScript implementation.
enum Vectors {
  static let all = load("vectors")
  static func load(_ name: String) -> JSONObject {
    guard let url = Bundle.module.url(forResource: name, withExtension: "json", subdirectory: "Fixtures"),
          let text = try? String(contentsOf: url, encoding: .utf8), case .object(let o)? = JSON.parse(text) else { fatalError("no \(name).json") }
    return o
  }
  static func list(_ key: String) -> [JSONObject] { array(all[key]).compactMap(\.asObject) }
}
func array(_ v: JSON?) -> [JSON] {
  if case .array(let a)? = v { return a }
  return []
}
func string(_ v: JSON?) -> String {
  if case .string(let s)? = v { return s }
  return "missing"
}

@Suite struct CryptoTests {
  @Test func escapesStringsLikeJavaScript() {
    let list = Vectors.list("escapes")
    #expect(list.count > 10)
    for v in list {
      let bytes = array(v["s"]).map { v -> UInt8 in if case .number(let d) = v { return UInt8(d) } else { return 0 } }
      let s = String(decoding: bytes, as: UTF8.self)
      #expect(Array(JSON.string(s).stringify().utf8) == Array(string(v["json"]).utf8))
      #expect(JSON.parse(string(v["json"])) == .string(s))
    }
  }
  @Test func derivesTheSameKeys() {
    for v in Vectors.list("pbkdf2") {
      let key = DeskCrypto.deriveKey(password: string(v["password"]), salt: string(v["salt"]), iterations: Int(v["iterations"].int(1, 1e6)!))
      #expect(key.map(DeskCrypto.toBase64Url) == string(v["key"]), "\(string(v["password"]))")
    }
    #expect(DeskCrypto.deriveKey(password: "x", salt: "abcde", iterations: 1) == nil)
  }
  @Test func computesTheSameMacs() throws {
    let list = Vectors.list("contexts")
    #expect(list.count == 6)
    for v in list {
      let ctx = DeskCrypto.Context(hostId: string(v["hostId"]), method: try #require(AuthMethod(rawValue: string(v["method"]))),
                                   clientNonce: string(v["clientNonce"]), hostNonce: string(v["hostNonce"]), deviceId: string(v["deviceId"]))
      let key = try #require(DeskCrypto.fromBase64Url(string(v["key"])))
      #expect(DeskCrypto.clientProof(key, ctx) == string(v["clientProof"]))
      #expect(DeskCrypto.hostProof(key, ctx) == string(v["hostProof"]))
      let session = DeskCrypto.sessionKey(key, ctx)
      #expect(DeskCrypto.toBase64Url(session) == string(v["sessionKey"]))
      for s in array(v["sdp"]).compactMap(\.asObject) {
        #expect(DeskCrypto.sdpMac(session, .offer, string(s["s"])) == string(s["offer"]))
        #expect(DeskCrypto.sdpMac(session, .answer, string(s["s"])) == string(s["answer"]))
      }
    }
  }
  @Test func base64url() {
    for v in Vectors.list("base64url") {
      let data = DeskCrypto.fromBase64Url(string(v["text"]))
      #expect(data?.map { String(format: "%02x", $0) }.joined() == string(v["hex"]))
      #expect(data.map(DeskCrypto.toBase64Url) == string(v["text"]))
    }
    for v in array(Vectors.all["badBase64url"]) { #expect(DeskCrypto.fromBase64Url(string(v)) == nil) }
    let t = DeskCrypto.randomToken()
    #expect(t.count == 43 && t != DeskCrypto.randomToken())
    #expect(DeskCrypto.safeEqual(t, t))
    #expect(!DeskCrypto.safeEqual(t, t.dropFirst() + "!"))
    #expect(!DeskCrypto.safeEqual("é", "e\u{301}"))
  }
}

@Suite struct MessageTests {
  static func reparse(_ kind: String, _ text: String) -> String? {
    switch kind {
    case "toServer": return ToServer.parse(text)?.encode()
    case "fromServer": return FromServer.parse(text)?.encode()
    case "peerFromClient": return PeerFromClient.parse(text)?.encode()
    case "peerFromHost": return PeerFromHost.parse(text)?.encode()
    case "input": return InputMessage.parse(text)?.encode()
    case "controlFromHost": return ControlFromHost.parse(text)?.encode()
    case "controlFromClient": return ControlFromClient.parse(text)?.encode()
    case "fileFromClient": return FileFromClient.parse(text)?.encode()
    case "fileFromHost": return FileFromHost.parse(text)?.encode()
    default: return "unknown kind"
    }
  }

  /// Order of fields does not matter, a fractional file size is cut to whole bytes, and permissions of 2.0 lack those
  /// that came later.
  static func normal(_ v: JSON) -> JSON {
    switch v {
    case .array(let a): return .array(a.map(normal))
    case .object(var o):
      o.pairs = o.pairs.map { p in
        if p.key == "size", case .number(let d) = p.value { return .init(key: p.key, value: .number(d.rounded(.towardZero))) }
        return .init(key: p.key, value: normal(p.value))
      }
      if ["input", "clipboard", "files", "audio", "system"].allSatisfy({ o[$0] != nil }) {
        for key in ["draw", "record", "print", "privacy", "tunnel"] where o[key] == nil { o.pairs.append(.init(key: key, value: .bool(false))) }
      }
      o.pairs.sort { $0.key < $1.key }
      return .object(o)
    default: return v
    }
  }

  @Test(arguments: ["vectors", "vectors3"]) func agreesWithTheOriginalOnEverySample(_ file: String) {
    let samples = array(Vectors.load(file)["samples"])
    #expect(samples.count > 5000)
    var wrong = 0
    for s in samples {
      let s = array(s)
      let kind = string(s[0]), text = string(s[1])
      let want: JSON? = s[2] == .null ? nil : JSON.parse(string(s[2])).map(Self.normal)
      let got = Self.reparse(kind, text).flatMap { JSON.parse($0) }.map(Self.normal)
      if want != got {
        wrong += 1
        if wrong <= 20 { Issue.record("\(kind) \(text.prefix(300)): expected \(string(s[2]).prefix(200)), got \(got?.stringify().prefix(200) ?? "nil")") }
      }
    }
    #expect(wrong == 0)
  }

  @Test func survivesHostileInput() {
    let kinds = ["toServer", "fromServer", "peerFromClient", "peerFromHost", "input", "controlFromHost", "controlFromClient", "fileFromClient", "fileFromHost"]
    let deep = String(repeating: "[", count: 200_000)
    let deepObject = String(repeating: "{\"t\":", count: 100_000)
    let relayed = "{\"t\":\"relay\",\"sessionId\":\"s\",\"data\":" + String(repeating: "[", count: 5000) + String(repeating: "]", count: 5000) + "}"
    var nested = "{\"t\":\"release\"}"
    for _ in 0..<8 { nested = JSON.string(nested).stringify() }
    for text in [deep, deepObject, relayed, nested, "\"" + String(repeating: "\\ud800", count: 10_000) + "\"", String(repeating: "9", count: 200_000)] {
      for k in kinds { #expect(Self.reparse(k, text) == nil) }
    }
    // Truncations and byte flips of real messages must never trap.
    var rng = SplitMix(state: 1)
    let samples = array(Vectors.all["samples"]).map { array($0) }.filter { string($0[1]).utf8.count < 600 }
    for _ in 0..<20_000 {
      let s = samples[Int(rng.next() % UInt64(samples.count))]
      var b = Array(string(s[1]).utf8)
      if b.isEmpty { continue }
      if rng.next() % 2 == 0 { b.removeLast(Int(rng.next() % UInt64(b.count))) }
      for _ in 0..<(rng.next() % 4) where !b.isEmpty { b[Int(rng.next() % UInt64(b.count))] = UInt8(truncatingIfNeeded: rng.next()) }
      _ = Self.reparse(string(s[0]), String(decoding: b, as: UTF8.self))
    }
  }

  @Test func tellsBooleansFromNumbers() {
    #expect(InputMessage.parse(#"{"t":"key","code":"KeyA","down":1}"#) == nil)
    #expect(InputMessage.parse(#"{"t":"move","x":true,"y":0}"#) == nil)
    #expect(ControlFromHost.parse(#"{"t":"pong","id":false}"#) == nil)
  }

  @Test func fileChunks() {
    let c = FileChunk.decode(FileChunk.encode(id: 0xFFFF_FFFE, Data([1, 2, 3])))
    #expect(c?.id == 0xFFFF_FFFE && c?.data == Data([1, 2, 3]))
    #expect(FileChunk.encode(id: 1, Data([9])) == Data([0, 0, 0, 1, 9]))
    // A slice does not start at index 0.
    #expect(FileChunk.decode(Data([7, 7, 0, 0, 1, 0, 5]).dropFirst(2)).map { $0.id == 256 && $0.data == Data([5]) } == true)
    #expect(FileChunk.decode(Data(count: 3)) == nil)
    #expect(FileChunk.decode(Data(count: 5 + Limits.fileChunkBytes)) == nil)
  }

  @Test func cutsTextWithoutBreakingSurrogates() {
    #expect("a😀b".prefixUTF16(2) == "a")
    #expect("a😀b".prefixUTF16(3) == "a😀")
    #expect("abc".prefixUTF16(3) == "abc")
  }
}

struct SplitMix: RandomNumberGenerator {
  var state: UInt64
  mutating func next() -> UInt64 {
    state &+= 0x9E37_79B9_7F4A_7C15
    var z = state
    z = (z ^ (z >> 30)) &* 0xBF58_476D_1CE4_E5B9
    z = (z ^ (z >> 27)) &* 0x94D0_49BB_1331_11EB
    return z ^ (z >> 31)
  }
}
