import XCTest
@testable import JRYDesk

final class OneAnswerTests: XCTestCase {
    func testTheFirstAnswerCounts() {
        var given: [Bool] = []
        let answer = OneAnswer { given.append($0) }
        answer.give(true)
        answer.give(false)
        XCTAssertEqual(given, [true])
    }

    /// The page is closed together with the connection while its question is on the screen.
    func testADroppedQuestionIsRefused() {
        var given: [Bool] = []
        var answer: OneAnswer? = OneAnswer { given.append($0) }
        XCTAssertNotNil(answer)
        answer = nil
        XCTAssertEqual(given, [false])
    }
}
