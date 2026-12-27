import Foundation
import Testing
@testable import JRYDeskCore

/// Against packages/protocol/vectors/v3.json.
@Suite struct V3VectorsTests {
  let v = SharedVectors.load("v3.json")
  private func bytes(_ v: JSON?) -> Data { DeskCrypto.fromBase64Url(string(v)) ?? Data() }

  @Test func readsEveryNewMessage() {
    for p in object(v["good"]).pairs {
      for m in array(p.value) {
        let got = MessageTests.reparse(p.key, m.stringify()).flatMap { JSON.parse($0) }
        #expect(got.map(MessageTests.normal) == MessageTests.normal(m), "\(p.key) \(m.stringify())")
      }
    }
  }
  @Test func refusesTheBadOnes() {
    for p in object(v["bad"]).pairs {
      for m in array(p.value) { #expect(MessageTests.reparse(p.key, m.stringify()) == nil, "\(p.key) \(m.stringify())") }
    }
  }
  @Test func missingPermissionsAreRefused() {
    let p = object(v["permissions"])
    #expect(Permissions.parse(p["from"])?.json == p["to"])
  }
  @Test func ignoresFeaturesOfLaterVersions() {
    let n = String(repeating: "c", count: 22)
    let m = PeerFromClient.parse(#"{"t":"hello","clientNonce":"\#(n)","clientName":"x","deviceId":"\#(n)","features":["clip","telepathy",5]}"#)
    #expect(m == .hello(clientNonce: n, clientName: "x", deviceId: n, features: [.clip]))
  }
  @Test func provesCodesAndWakeKeys() {
    let c = object(v["code"]), w = object(v["wake"])
    #expect(DeskCrypto.codeProof(bytes(c["session"]), string(c["typed"])) == string(c["proof"]))
    #expect(DeskCrypto.codeProof(bytes(c["session"]), string(c["recovery"])) == string(c["recoveryProof"]))
    #expect(DeskCrypto.normalizeCode(" １２３－456\u{3000}ab") == "123456AB")
    #expect(DeskCrypto.wakeProof(string(w["key"])) == string(w["proof"]))
    let l = object(v["lan"])
    #expect(DeskCrypto.lanProof(string(l["key"]), hostId: string(l["hostId"]), nonce: string(l["nonce"])) == string(l["proof"]))
  }

  @Test func provesPresenceAndSignsIn() throws {
    let p = object(v["presence"]), a = object(v["account"])
    #expect(DeskCrypto.presenceProof(string(p["key"])) == string(p["proof"]))
    var attempt = SignIn()
    attempt.verifier = string(a["verifier"])
    attempt.state = string(a["state"])
    #expect(SignIn.challenge(attempt.verifier) == string(a["challenge"]))
    #expect(attempt.url("https://desk.example.com") == string(a["url"]))
    #expect(try attempt.code(string(a["back"])) == string(a["code"]))
    for end in ["#", "&v=1#", "#_=_"] { #expect(try attempt.code(string(a["back"]) + end) == string(a["code"])) }
    #expect(throws: AccountProblem.badRequest) { try SignIn().code(string(a["back"])) }
    #expect(throws: AccountProblem.cancelled) { try attempt.code("jrydesk://signin?error=cancelled&state=\(attempt.state)") }
    for pair in array(a["licences"]).map(array) {
      #expect(Licence.normalize(string(pair[0])) == (pair[1] == .null ? nil : string(pair[1])), "\(pair[0])")
    }
  }
  @Test func usesTheSharedErrorNumbers() {
    let codes = object(v["codes"])
    for c in FailureCode.allCases { #expect(Failures.text(c).hint == "PD-\(Int(number(codes[c.rawValue])))", "\(c)") }
    for p in AccountProblem.allCases { #expect(Failures.text(p).hint == "PD-\(Int(number(codes["account:" + p.rawValue])))", "\(p)") }
  }

  @Test func readsAndWritesTheBook() throws {
    let b = object(v["book"])
    let server = try ServerAddress("https://desk.example.com")
    let key = try #require(SyncKey(string(b["key"])))
    #expect(key.text == string(b["key"]))
    #expect(key.bookId == string(b["id"]))
    #expect(key.bookAuth == string(b["auth"]))
    #expect(key.link(server) == string(b["link"]))
    let read = try #require(SyncKey.parseLink(string(b["link"])))
    #expect(read.server == server && read.key == key)
    let items = array(b["items"]).compactMap(BookItem.parse)
    let wake = WakeInfo(macs: ["0a:1b:2c:3d:4e:5f"], broadcasts: ["192.168.1.255"], key: String(repeating: "BQUF", count: 10) + "BQU")
    #expect(items.prefix(2) == [
      BookItem(hostId: "482915037", server: server.origin, name: "書房電腦", alias: "", favorite: true, wake: wake, editedAt: 1000),
      BookItem(hostId: "123456789", server: server.origin, name: "書房電腦", alias: "客廳 🌴", favorite: false, wake: nil, editedAt: 2000),
    ])
    var sealed = bytes(b["sealed"])
    #expect(key.open(sealed) == items)
    #expect(key.seal(items).flatMap(key.open) == items)
    sealed[20] &+= 1
    #expect(key.open(sealed) == nil)
    #expect(SyncKey.random().open(bytes(b["sealed"])) == nil)
    #expect(key.open(Data(count: 10)) == nil)
  }
  @Test func mergesBooksInAnyOrder() {
    let m = object(object(v["book"])["merge"])
    func read(_ k: String) -> [BookItem] { array(m[k]).compactMap(BookItem.parse) }
    let now = Int64(number(m["now"])), a = read("a"), b = read("b"), out = read("out")
    #expect(!out.isEmpty)
    #expect(Book.merge(a, b, now: now) == out)
    #expect(Book.merge(b, a, now: now) == out)
    #expect(Book.merge(out, a, now: now) == out)
    #expect(Book.merge(a, b, now: now + Book.tombstoneMs).map(\.hostId) == ["111111111", "333333333", "444444444"])
  }
  @Test func syncKeysAreForgivingToType() {
    let key = SyncKey.random()
    #expect(SyncKey(" " + key.text.lowercased().replacingOccurrences(of: "-", with: " ")) == key)
    #expect(SyncKey.random() != key)
    for bad in ["", "ABCD", key.text + "AA", "1" + key.text.dropFirst()] { #expect(SyncKey(bad) == nil, "\(bad)") }
    for bad in ["jrydesk-sync:http://evil.example#\(key.text)", "https://desk.example.com#\(key.text)", "jrydesk-sync:https://a#AAAA",
                "jrydesk-sync:https://a/b#\(key.text)", "jrydesk-sync:https://a.example#\(key.text)#x"] {
      #expect(SyncKey.parseLink(bad) == nil, "\(bad)")
    }
  }

  @Test func framesTheTunnel() throws {
    let t = object(v["tunnel"])
    let frame = TunnelFrame(UInt32(number(t["id"])), try #require(TunnelOp(rawValue: UInt8(number(t["op"])))), bytes(t["payload"]))
    #expect(DeskCrypto.toBase64Url(frame.encode()) == string(t["frame"]))
    #expect(TunnelFrame.decode(frame.encode()) == frame)
    // A slice does not start at index 0.
    #expect(TunnelFrame.decode((Data([9]) + frame.encode()).dropFirst()) == frame)
    for bad in [Data(count: 4), Data([0, 0, 0, 1, 6]), Data([0, 0, 0, 1, 255]), Data(count: 6 + TunnelFrame.dataBytes)] {
      #expect(TunnelFrame.decode(bad) == nil)
    }
  }
  @Test func relativePaths() {
    let r = object(v["relative"])
    for s in array(r["good"]).map(string) { #expect(isRelativePath(s), "\(s)") }
    for s in array(r["bad"]).map(string) { #expect(!isRelativePath(s), "\(s)") }
  }
}
