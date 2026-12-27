import AVFoundation
import UIKit
import XCTest
@testable import JRYDesk

final class RecorderTests: XCTestCase {
    func testPictureAndSoundOfASession() async throws {
        let recorder = try Recorder(width: 640, height: 361, sound: true) { XCTFail("gave up") }
        // The display changes its shape in the middle.
        try await play(into: recorder, seconds: 1, width: 640, height: 361)
        try await play(into: recorder, seconds: 1, width: 300, height: 400)
        let asset = AVURLAsset(url: try await recorder.stop())
        defer { try? FileManager.default.removeItem(at: asset.url) }

        let length = try await asset.load(.duration).seconds
        XCTAssertGreaterThan(length, 1.8)
        XCTAssertLessThan(length, 4)
        let videos = try await asset.loadTracks(withMediaType: .video)
        let sounds = try await asset.loadTracks(withMediaType: .audio)
        XCTAssertEqual(videos.count, 1)
        XCTAssertEqual(sounds.count, 1)
        // Encoders need even numbers.
        let size = try await videos[0].load(.naturalSize)
        XCTAssertEqual(size, CGSize(width: 640, height: 362))
        let heard = try await sounds[0].load(.timeRange).duration.seconds
        XCTAssertEqual(heard, length, accuracy: 0.6)
        let format = try await sounds[0].load(.formatDescriptions)[0]
        XCTAssertEqual(CMAudioFormatDescriptionGetStreamBasicDescription(format)?.pointee.mSampleRate, 48_000)

        // First red all over, then red between two black bars.
        let maker = AVAssetImageGenerator(asset: asset)
        maker.requestedTimeToleranceBefore = .zero
        maker.requestedTimeToleranceAfter = .zero
        let first = average(of: try await maker.image(at: CMTime(seconds: 0.5, preferredTimescale: 600)).image)
        XCTAssertGreaterThan(first.red, 180)
        XCTAssertLessThan(first.blue, 90)
        let second = average(of: try await maker.image(at: CMTime(seconds: 1.7, preferredTimescale: 600)).image)
        XCTAssertGreaterThan(second.red, 70)
        XCTAssertLessThan(second.red, 150)
    }

    /// The time of a still screen passes in the recording too, and so does silence.
    func testStillScreen() async throws {
        let recorder = try Recorder(width: 640, height: 360, sound: true) { XCTFail("gave up") }
        recorder.show(try picture(640, 360))
        try await Task.sleep(nanoseconds: 2_000_000_000)
        let asset = AVURLAsset(url: try await recorder.stop())
        defer { try? FileManager.default.removeItem(at: asset.url) }
        let length = try await asset.load(.duration).seconds
        XCTAssertGreaterThan(length, 1.8)
    }

    func testNothingShownLeavesNothingBehind() async throws {
        let recorder = try Recorder(width: 640, height: 360, sound: false) {}
        do {
            _ = try await recorder.stop()
            XCTFail("a file without a picture")
        } catch {
            XCTAssertFalse(FileManager.default.fileExists(atPath: recorder.url.path))
        }
    }

    @MainActor
    func testNamesFromAComputerStayInTheFolder() throws {
        let recordings = Recordings()
        let file = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        try Data("x".utf8).write(to: file)
        let kept = try recordings.keep(file, of: "../../a/b:c\\d\n")
        defer { try? FileManager.default.removeItem(at: kept) }
        XCTAssertEqual(kept.deletingLastPathComponent().lastPathComponent, "錄影")
        XCTAssertTrue(kept.lastPathComponent.hasPrefix("_.._a_b_c_d_ "))
        let video = try XCTUnwrap(recordings.videos.first { $0.url.lastPathComponent == kept.lastPathComponent })
        recordings.remove(video)
        XCTAssertFalse(FileManager.default.fileExists(atPath: kept.path))
    }

    // MARK: Helpers

    private func play(into recorder: Recorder, seconds: Double, width: Int, height: Int) async throws {
        let image = try picture(width, height)
        for step in 0..<Int(seconds * 50) {
            recorder.show(image)
            // 20 ms of a tone for both ears.
            var tone = Data(capacity: 960 * 4)
            for n in 0..<960 {
                let value = Int16(8000 * sin(Double(step * 960 + n) * 2 * .pi * 440 / 48_000))
                for _ in 0..<2 { withUnsafeBytes(of: value.littleEndian) { tone.append(contentsOf: $0) } }
            }
            recorder.hear(tone)
            try await Task.sleep(nanoseconds: 20_000_000)
        }
    }

    /// All red.
    private func picture(_ width: Int, _ height: Int) throws -> CVPixelBuffer {
        var made: CVPixelBuffer?
        let options = [kCVPixelBufferIOSurfacePropertiesKey: [:] as CFDictionary] as CFDictionary
        CVPixelBufferCreate(nil, width, height, kCVPixelFormatType_32BGRA, options, &made)
        let buffer = try XCTUnwrap(made)
        CVPixelBufferLockBaseAddress(buffer, [])
        defer { CVPixelBufferUnlockBaseAddress(buffer, []) }
        let base = try XCTUnwrap(CVPixelBufferGetBaseAddress(buffer)).assumingMemoryBound(to: UInt32.self)
        let row = CVPixelBufferGetBytesPerRow(buffer) / 4
        for index in 0..<(row * height) { base[index] = 0xFFFF_0000 }
        return buffer
    }

    private func average(of image: CGImage) -> (red: UInt8, blue: UInt8) {
        var pixel = [UInt8](repeating: 0, count: 4)
        let context = CGContext(
            data: &pixel, width: 1, height: 1, bitsPerComponent: 8, bytesPerRow: 4, space: CGColorSpaceCreateDeviceRGB(),
            bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue
        )
        context?.draw(image, in: CGRect(x: 0, y: 0, width: 1, height: 1))
        return (pixel[0], pixel[2])
    }
}
