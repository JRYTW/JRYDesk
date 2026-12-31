import ImageIO
import UIKit
import UniformTypeIdentifiers
import XCTest
@testable import JRYDesk

final class ItemCopyTests: XCTestCase {
    private var folder: URL!

    override func setUpWithError() throws {
        folder = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
    }

    override func tearDown() {
        try? FileManager.default.removeItem(at: folder)
        super.tearDown()
    }

    /// A photo taken upright is stored on its side.
    func testPhotoBecomesAnUprightPng() async throws {
        let photo = try picture(5000, 200, orientation: .right, type: .jpeg)
        let made = await ItemCopy.png(photo)
        let png = try XCTUnwrap(made)
        defer { try? FileManager.default.removeItem(at: png) }
        let source = try XCTUnwrap(CGImageSourceCreateWithURL(png as CFURL, nil))
        XCTAssertEqual(CGImageSourceGetType(source) as String?, UTType.png.identifier)
        let image = try XCTUnwrap(CGImageSourceCreateImageAtIndex(source, 0, nil))
        XCTAssertEqual(image.height, 4096)
        XCTAssertLessThan(image.width, 200)
    }

    func testPngStaysAsItIs() async throws {
        let shot = try picture(30, 20, orientation: .up, type: .png)
        let made = await ItemCopy.png(shot)
        XCTAssertEqual(made, shot)
    }

    func testWhatIsNoPictureIsRefused() async throws {
        let file = folder.appendingPathComponent("a.png")
        try Data("not a picture".utf8).write(to: file)
        let made = await ItemCopy.png(file)
        XCTAssertNil(made)
    }

    func testKindsOnThePasteboard() async throws {
        let text = NSItemProvider(object: "你好" as NSString)
        XCTAssertTrue(ItemCopy.isText(text))
        let words = await ItemCopy.text(text)
        XCTAssertEqual(words, "你好")
        let link = NSItemProvider(object: NSURL(string: "https://example.com/a")!)
        XCTAssertTrue(ItemCopy.isText(link))
        let picture = NSItemProvider(object: UIImage(systemName: "star")!)
        XCTAssertTrue(ItemCopy.isPicture(picture))
        XCTAssertFalse(ItemCopy.isText(picture))
    }

    func testCopyKeepsTheNameAndTheContents() async throws {
        let file = folder.appendingPathComponent("報表.txt")
        try Data("abc".utf8).write(to: file)
        let provider = try XCTUnwrap(NSItemProvider(contentsOf: file))
        provider.suggestedName = "報表"
        let made = await ItemCopy.make(provider)
        let item = try XCTUnwrap(made)
        defer { try? FileManager.default.removeItem(at: item.url) }
        XCTAssertEqual(item.name, "報表.txt")
        XCTAssertTrue(item.temporary)
        XCTAssertNotEqual(item.url, file)
        XCTAssertEqual(try Data(contentsOf: item.url), Data("abc".utf8))
    }

    private func picture(_ width: Int, _ height: Int, orientation: CGImagePropertyOrientation, type: UTType) throws -> URL {
        let url = folder.appendingPathComponent("picture").appendingPathExtension(for: type)
        let context = try XCTUnwrap(CGContext(
            data: nil, width: width, height: height, bitsPerComponent: 8, bytesPerRow: 0, space: CGColorSpaceCreateDeviceRGB(),
            bitmapInfo: CGImageAlphaInfo.noneSkipLast.rawValue
        ))
        let out = try XCTUnwrap(CGImageDestinationCreateWithURL(url as CFURL, type.identifier as CFString, 1, nil))
        CGImageDestinationAddImage(out, try XCTUnwrap(context.makeImage()), [kCGImagePropertyOrientation: orientation.rawValue] as CFDictionary)
        XCTAssertTrue(CGImageDestinationFinalize(out))
        return url
    }
}
