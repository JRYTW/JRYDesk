import Foundation
import Testing

@testable import JRYDeskCore

@Suite struct NearbyTests {
  let own = try! ServerAddress("https://desk.example.com")
  let said = ["v": "1", "id": "300000001", "n": "客廳", "o": "windows", "s": "https://desk.example.com", "a": "192.168.1.9", "c": "7080"]

  @Test func readsADevice() {
    let d = NearDevice(said, own: own)
    #expect(d?.hostId == "300000001" && d?.name == "客廳" && d?.system == .windows && d?.server == own)
    #expect(NearDevice(said.merging(["n": " "]) { $1 }, own: own)?.name == "300 000 001")
    #expect(NearDevice(said.merging(["s": "http://192.168.1.9:7070"]) { $1 }, own: own)?.server.host == "192.168.1.9")
  }

  @Test func refusesOtherServersAndNonsense() {
    #expect(NearDevice(said, own: nil) == nil)
    for bad in [["s": "https://evil.example"], ["s": "http://192.168.1.8:7070"], ["id": "12"], ["o": "x"], ["v": "2"]] {
      #expect(NearDevice(said.merging(bad) { $1 }, own: own) == nil)
    }
  }
}
