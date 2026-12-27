import Foundation
import Testing
@testable import JRYDeskCore

/// The cases of packages/protocol/test/address-update.test.ts, and some of this app.
@Suite struct DeskAddressTests {
  static func parse(_ s: String) -> [String?]? { (try? DeskAddress(s)).map { [$0.hostId, $0.server?.origin, $0.password] } }
  static func error(_ s: String) -> DeskAddressError? {
    do { _ = try DeskAddress(s) } catch { return error as? DeskAddressError }
    return nil
  }

  @Test(arguments: [
    ("482 915 037", ["482915037", nil, nil]),
    ("482-915-037@desk.example.com", ["482915037", "https://desk.example.com", nil]),
    ("482915037@192.168.1.5", ["482915037", "http://192.168.1.5:8470", nil]),
    ("482915037@192.168.1.5:9000", ["482915037", "http://192.168.1.5:9000", nil]),
    ("https://desk.example.com/#id=482915037&pw=Ab%2B1", ["482915037", "https://desk.example.com", "Ab+1"]),
    (" 482 915 037 @ desk.example.com ", ["482915037", "https://desk.example.com", nil]),
    ("HTTPS://desk.example.com:8443/#id=482915037", ["482915037", "https://desk.example.com:8443", nil]),
  ] as [(String, [String?])]) func reads(_ text: String, _ want: [String?]) { #expect(Self.parse(text) == want) }

  @Test(arguments: ["", "123", "082915037", "482915037@", "482915037@a b", "482915037@http://evil.example", "https://desk.example.com", "javascript:alert(1)",
                    "http://desk.example.com/#id=482915037&pw=x", "482915037@user:pw@10.0.0.1", "@desk.example.com"])
  func refuses(_ text: String) { #expect(Self.parse(text) == nil) }

  @Test func saysWhatIsWrong() {
    #expect(Self.error("  ") == .empty)
    #expect(Self.error("48291503") == .id)
    #expect(Self.error("https://desk.example.com/") == .id)
    #expect(Self.error("482915037@http://8.8.8.8:8470") == .server(.insecure))
    #expect(Self.error("482915037@") == .server(.empty))
  }
  @Test func neverPlainHttpToAPublicServer() throws {
    for s in ["http://desk.example.com", "http://8.8.8.8:8470", "http://user:pw@192.168.1.5"] { #expect((try? ServerAddress(s)) == nil) }
    #expect(try ServerAddress("http://10.0.0.2:8470/x").origin == "http://10.0.0.2:8470")
  }
  @Test func writesAddresses() throws {
    #expect(DeskAddress(hostId: "482915037").text == "482 915 037")
    let a = DeskAddress(hostId: "482915037", server: try ServerAddress("desk.example.com"))
    #expect(a.text == "482 915 037 @ desk.example.com")
    #expect(try DeskAddress(a.text) == a)
    #expect(a.server?.url("/api/health")?.absoluteString == "https://desk.example.com/api/health")
    #expect(try ServerAddress("[fd00::1]").shortText == "[fd00::1]:8470")
  }
  @Test func groupsOnlyDigitsWhileTyping() {
    #expect(DeskAddress.formatPartial("4829") == "482 9")
    #expect(DeskAddress.formatPartial("482-915037") == "482 915 037")
    #expect(DeskAddress.formatPartial("482915037@10.0.0.1") == "482915037@10.0.0.1")
    #expect(DeskAddress.formatPartial("https://a") == "https://a")
    #expect(DeskAddress.formatPartial("4829150371") == "4829150371")
    #expect(DeskAddress.formatPartial("") == "")
  }
}

@Suite struct UpdateTests {
  /// Made with node:crypto, as the release script does.
  static let key = "QXl05FmcU2cdFf7WpI2ie+XKx/88+i3dDArpTYXrqOA="
  static let signed = #"{"payload":"eyJzY2hlbWEiOjEsInB1Ymxpc2hlZEF0IjoxLCJpb3MiOnsidmVyc2lvbiI6IjIuMS4wIiwiYnVpbGQiOiI3Iiwibm90ZXMiOlsi6YCj57ea5pu05b+rIl0sIm1pbk9TIjoiMTYuMCIsImlwYSI6eyJzaXplIjoxMCwic2hhMjU2IjoiYWFhYWFhYWFhYWFhYWFhYWFhYWFhYWFhYWFhYWFhYWFhYWFhYWFhYWFhYWFhYWFhYWFhYWFhYWFhYWFhYWFhYSIsImZpbGUiOiJQYWxtRGVzay0yLjEuMC5pcGEifX19","signature":"V4GM8MLlLVKQ6DrMy/FCi+b1O3TYSFINkLhjcMMojyobv7Xtwjpe7ybUFDGT06jfUrdIO28YawQ0C+Es3fwGBA=="}"#
  static let hash = String(repeating: "a", count: 64)

  static func text(ios: String = "2.0.0", file: String = "JRYDesk-2.0.0.ipa", size: String = "10", hash: String = hash, build: String = "7", minOS: String = "16.0", notes: String = "[]") -> String {
    """
    {"schema":1,"publishedAt":1,
     "windows":{"version":"2.0.0","notes":["x"],"setup":{"file":"JRYDesk-Setup-2.0.0.exe","size":10,"sha256":"\(Self.hash)"}},
     "ios":{"version":"\(ios)","build":"\(build)","notes":\(notes),"minOS":"\(minOS)","ipa":{"file":"\(file)","size":\(size),"sha256":"\(hash)"}}}
    """
  }

  @Test func readsACompleteFile() {
    let ipa = UpdateFile(file: "JRYDesk-2.0.0.ipa", size: 10, sha256: Self.hash)
    #expect(UpdateInfo.parse(Self.text()) == UpdateInfo(publishedAt: 1, ios: .init(version: "2.0.0", build: "7", notes: [], minOS: "16.0", ipa: ipa)))
    #expect(UpdateInfo.parse(#"{"schema":1,"publishedAt":5}"#) == UpdateInfo(publishedAt: 5, ios: nil))
  }
  @Test(arguments: ["../x.ipa", "a/b.ipa", "C:\\\\x.ipa", "a..ipa", "", ".ipa", String(repeating: "a", count: 101)]) func refusesFileNames(_ name: String) {
    #expect(UpdateInfo.parse(Self.text(file: name)) == nil)
  }
  @Test func refusesOddValues() {
    for v in ["2.0", "2.0.0-beta", "02.0.0", "2.0.100000", "2..0", ""] { #expect(UpdateInfo.parse(Self.text(ios: v)) == nil) }
    for s in ["0", "1e12", "1.5", "-1", "\"5\""] { #expect(UpdateInfo.parse(Self.text(size: s)) == nil) }
    #expect(UpdateInfo.parse(Self.text(hash: String(repeating: "A", count: 64))) == nil)
    #expect(UpdateInfo.parse(Self.text(build: "7a")) == nil)
    #expect(UpdateInfo.parse(Self.text(minOS: "16.")) == nil)
    #expect(UpdateInfo.parse(Self.text().replacingOccurrences(of: "\"schema\":1", with: "\"schema\":2")) == nil)
    #expect(UpdateInfo.parse(Self.text() + String(repeating: " ", count: 65 * 1024)) == nil)
  }
  @Test func limitsTheNotes() {
    let long = "\"" + String(repeating: "字", count: 300) + "\""
    let info = UpdateInfo.parse(Self.text(notes: "[5," + Array(repeating: long, count: 30).joined(separator: ",") + "]"))
    #expect(info?.ios?.notes.count == 20 && info?.ios?.notes.allSatisfy { $0.count == 200 } == true)
  }
  @Test func readsTheEnvelope() {
    #expect(UpdateInfo.envelope(#"{"payload":"YQ==","signature":"Yg=="}"#).map { [$0.payload, $0.signature] } == ["YQ==", "Yg=="])
    for bad in ["", "[]", #"{"payload":"*","signature":"a"}"#, #"{"payload":1}"#, #"{"payload":"","signature":"Yg=="}"#, #"{"payload":"YQ===","signature":"Yg=="}"#] {
      #expect(UpdateInfo.envelope(bad) == nil)
    }
  }
  @Test func comparesNumerically() {
    #expect(UpdateInfo.compare("2.10.0", "2.9.9") > 0)
    #expect(UpdateInfo.compare("2.0.0", "2.0.0") == 0)
    #expect(UpdateInfo.compare("junk", "0.0.0") < 0)
  }
  @Test func opensOnlyWhatTheKeySigned() throws {
    let key = try #require(UpdateKey(Self.key))
    let info = try UpdateInfo.open(Self.signed, key: key)
    #expect(info.ios?.version == "2.1.0" && info.ios?.notes == ["連線更快"])
    // One changed character of the payload, a damaged signature, and the key of somebody else.
    #expect(throws: UpdateInfo.Failure.badSignature) { try UpdateInfo.open(Self.signed.replacingOccurrences(of: "eyJzY2", with: "eyJzY3"), key: key) }
    #expect(throws: UpdateInfo.Failure.badSignature) { try UpdateInfo.open(Self.signed.replacingOccurrences(of: "V4GM8", with: "V4GM9"), key: key) }
    #expect(throws: UpdateInfo.Failure.badSignature) { try UpdateInfo.open(#"{"payload":"YQ==","signature":"Yg=="}"#, key: key) }
    #expect(throws: UpdateInfo.Failure.malformed) { try UpdateInfo.open("<html>", key: key) }
    let other = try #require(UpdateKey(Data(repeating: 9, count: 32).base64EncodedString()))
    #expect(throws: UpdateInfo.Failure.badSignature) { try UpdateInfo.open(Self.signed, key: other) }
  }
  @Test func updatesLieInAFolderThatOnlyTheAppsKnow() {
    #expect(UpdateInfo.path("abc", UpdateInfo.fileName) == "/updates/abc/latest.json")
    #expect(UpdateInfo.path("", UpdateInfo.sourceName) == "/updates/altstore.json")
  }
  @Test func noKeyMeansNoUpdates() {
    for bad in ["", " ", "abc", "$(PD_UPDATE_KEY)", Data(repeating: 1, count: 31).base64EncodedString()] { #expect(UpdateKey(bad) == nil) }
  }
}
