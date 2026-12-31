import Foundation
import Testing

@testable import JRYDeskCore

@Suite struct PadsTests {
  @Test func whatIsStoredComesBack() {
    var book = PadBook()
    let set = Pads.starter(1, "動作遊戲")
    book.save(set)
    book.use("123456789", 1)
    #expect(PadBook(JSON.parse(book.json.stringify())) == book)
    #expect(book.usedWith("123456789") == set)
    #expect(set.nextId == 11)
    book.drop(1)
    #expect(book == PadBook())
  }

  @Test func nonsenseDoesNot() {
    let read = PadBook(JSON.parse(#"{"sets":[{"id":2,"name":"a","pads":[{"id":1,"kind":"x"},{"id":3,"kind":"stick","x":9,"size":1,"codes":["KeyW"]}]},{"id":0}],"used":{"a":9}}"#))
    #expect(read.sets == [PadSet(id: 2, name: "a", pads: [Pad(3, .stick, 0.5, 0.5)])])
    #expect(read.used.isEmpty)
    #expect(PadBook(nil) == PadBook())
  }

  @Test func aStickHasEightDirections() {
    #expect(Pads.stick(0, -1) == [true, false, false, false])
    #expect(Pads.stick(0.7, 0.7) == [false, false, true, true])
    #expect(Pads.stick(0.1, 0.1) == [false, false, false, false])
    #expect(Pads.name("Numpad5") == "Num 5")
  }

  @Test func gamesGetRawMovement() {
    let m = InputMessage.push(dx: 3, dy: -4)
    #expect(m.encode() == #"{"t":"rel","dx":3,"dy":-4,"raw":true}"#)
    #expect(InputMessage.parse(m.encode()) == m)
  }
}
