import JRYDeskCore
import UIKit
import WebRTC
import XCTest
@testable import JRYDesk

/// A computer in the same process sends red pictures; the remote screen has to show them.
final class PictureTests: XCTestCase {
    @MainActor func testPictureOfTheChip() async throws { try await show(hardware: true) }
    @MainActor func testPictureOfTheProcessor() async throws { try await show(hardware: false) }

    /// A computer that asks for no delay at all, as JRYDesk for Windows does: every picture arrives with the time 0.
    @MainActor func testPictureWithoutDelay() async throws {
        let name = try XCTUnwrap(dlsym(UnsafeMutableRawPointer(bitPattern: -2), "RTCInitFieldTrialDictionary"), "no field trials")
        let trials = unsafeBitCast(name, to: (@convention(c) (NSDictionary) -> Void).self)
        trials(["WebRTC-ForceSendPlayoutDelay": "min_ms:0,max_ms:0/"])
        defer { trials([:]) }
        try await show(hardware: true, timeless: true)
    }

    @MainActor private func show(hardware: Bool, timeless: Bool = false) async throws {
        let model = try XCTUnwrap((UIApplication.shared.delegate as? AppDelegate)?.model)
        let scene = try XCTUnwrap(UIApplication.shared.connectedScenes.compactMap { $0 as? UIWindowScene }.first)
        model.links.hardwareDecoding = hardware
        let peer = try XCTUnwrap(model.links.makePeer(iceServers: []) as? WebRTCPeer)
        let computer = try Computer(())
        computer.onCandidate = { candidate in Task { await peer.add(candidate: candidate) } }
        peer.onLocalCandidate = { candidate in if let candidate { computer.add(candidate) } }
        try await computer.answer(peer.accept(offer: computer.offer()))

        let window = UIWindow(windowScene: scene)
        let screen = RemoteViewController(model: model)
        window.rootViewController = screen
        window.windowLevel = .alert
        window.makeKeyAndVisible()
        defer {
            screen.shutDown()
            window.isHidden = true
            peer.close()
            computer.close()
        }
        // For comparison: what the view of WebRTC makes of the same pictures by itself.
        let plain = RTCMTLVideoView(frame: CGRect(x: 0, y: 0, width: 100, height: 60))
        if timeless {
            window.addSubview(plain)
            peer.videoTrack?.add(plain)
        }
        for step in 0..<240 {
            computer.show(shift: step)
            try await Task.sleep(nanoseconds: 33_000_000)
        }
        let stats = await peer.stats()
        let picture = screen.view.subviews.first?.subviews.first
        let image = UIGraphicsImageRenderer(bounds: window.bounds).image { _ in window.drawHierarchy(in: window.bounds, afterScreenUpdates: true) }
        let shot = XCTAttachment(image: image)
        shot.lifetime = .keepAlways
        add(shot)
        print("PICTURE hardware=\(hardware) stats=\(String(describing: stats)) view=\(String(describing: picture)) last=\(peer.lastFrame.frame.map { "\($0.width)x\($0.height) \(type(of: $0.buffer))" } ?? "none")")
        let red = try centre(of: image)
        print("PICTURE centre=\(red)")
        if timeless {
            let alone = UIGraphicsImageRenderer(bounds: plain.bounds).image { _ in plain.drawHierarchy(in: plain.bounds, afterScreenUpdates: true) }
            print("PICTURE time=\(peer.lastFrame.frame?.timeStampNs ?? -1) plain=\(try centre(of: alone))")
            XCTAssertEqual(peer.lastFrame.frame?.timeStampNs, 0, "the pictures have a time, so this test shows nothing")
        }
        XCTAssertNotNil(peer.lastFrame.frame, "nothing decoded")
        XCTAssertGreaterThan(red[0], 150, "the screen is not red")
    }

    private func centre(of image: UIImage) throws -> [UInt8] {
        let cg = try XCTUnwrap(image.cgImage)
        let spot = try XCTUnwrap(cg.cropping(to: CGRect(x: cg.width / 2 - 2, y: cg.height / 2 - 2, width: 4, height: 4)))
        var pixel = [UInt8](repeating: 0, count: 4)
        let context = CGContext(
            data: &pixel, width: 1, height: 1, bitsPerComponent: 8, bytesPerRow: 4, space: CGColorSpaceCreateDeviceRGB(),
            bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue
        )
        context?.draw(spot, in: CGRect(x: 0, y: 0, width: 1, height: 1))
        return pixel
    }
}

/// The side of the computer: makes the offer and only sends.
private final class Computer: NSObject, RTCPeerConnectionDelegate {
    var onCandidate: ((IceCandidate) -> Void)?
    private let factory = RTCPeerConnectionFactory(encoderFactory: RTCDefaultVideoEncoderFactory(), decoderFactory: RTCDefaultVideoDecoderFactory())
    private var connection: RTCPeerConnection!
    private let source: RTCVideoSource
    private let capturer: RTCVideoCapturer
    private let constraints = RTCMediaConstraints(mandatoryConstraints: nil, optionalConstraints: nil)

    override init() {
        source = factory.videoSource()
        capturer = RTCVideoCapturer(delegate: source)
        super.init()
    }

    convenience init(_: Void = ()) throws {
        self.init()
        let config = RTCConfiguration()
        config.sdpSemantics = .unifiedPlan
        connection = try XCTUnwrap(factory.peerConnection(with: config, constraints: constraints, delegate: self))
        let way = RTCRtpTransceiverInit()
        way.direction = .sendOnly
        connection.addTransceiver(with: factory.videoTrack(with: source, trackId: "screen"), init: way)
        _ = connection.dataChannel(forLabel: "control", configuration: RTCDataChannelConfiguration())
    }

    func offer() async throws -> String {
        let offer: RTCSessionDescription = try await withCheckedThrowingContinuation { done in
            connection.offer(for: constraints) { sdp, error in
                if let sdp { done.resume(returning: sdp) } else { done.resume(throwing: error ?? URLError(.unknown)) }
            }
        }
        try await set { self.connection.setLocalDescription(offer, completionHandler: $0) }
        return offer.sdp
    }

    func answer(_ sdp: String) async throws {
        try await set { self.connection.setRemoteDescription(RTCSessionDescription(type: .answer, sdp: sdp), completionHandler: $0) }
    }

    func add(_ c: IceCandidate) {
        connection.add(RTCIceCandidate(sdp: c.candidate, sdpMLineIndex: Int32(c.sdpMLineIndex ?? 0), sdpMid: c.sdpMid)) { _ in }
    }

    func close() { connection.close() }

    /// Red, with a line that moves.
    func show(shift: Int) {
        var made: CVPixelBuffer?
        let options = [kCVPixelBufferIOSurfacePropertiesKey: [:] as CFDictionary] as CFDictionary
        CVPixelBufferCreate(nil, 1920, 1080, kCVPixelFormatType_32BGRA, options, &made)
        guard let buffer = made else { return }
        CVPixelBufferLockBaseAddress(buffer, [])
        let base = CVPixelBufferGetBaseAddress(buffer)!.assumingMemoryBound(to: UInt32.self)
        let row = CVPixelBufferGetBytesPerRow(buffer) / 4
        base.update(repeating: 0xFFFF_0000, count: row * 1080)
        (base + row * (shift * 4 % 200)).update(repeating: 0xFFFF_FFFF, count: row * 4)
        CVPixelBufferUnlockBaseAddress(buffer, [])
        source.capturer(capturer, didCapture: RTCVideoFrame(buffer: RTCCVPixelBuffer(pixelBuffer: buffer), rotation: ._0, timeStampNs: Int64(CACurrentMediaTime() * 1e9)))
    }

    private func set(_ job: (@escaping (Error?) -> Void) -> Void) async throws {
        try await withCheckedThrowingContinuation { (done: CheckedContinuation<Void, Error>) in
            job { error in if let error { done.resume(throwing: error) } else { done.resume() } }
        }
    }

    func peerConnection(_ peerConnection: RTCPeerConnection, didGenerate candidate: RTCIceCandidate) {
        onCandidate?(IceCandidate(candidate: candidate.sdp, sdpMid: candidate.sdpMid, sdpMLineIndex: Int(candidate.sdpMLineIndex)))
    }
    func peerConnection(_ peerConnection: RTCPeerConnection, didChange stateChanged: RTCSignalingState) {}
    func peerConnection(_ peerConnection: RTCPeerConnection, didAdd stream: RTCMediaStream) {}
    func peerConnection(_ peerConnection: RTCPeerConnection, didRemove stream: RTCMediaStream) {}
    func peerConnectionShouldNegotiate(_ peerConnection: RTCPeerConnection) {}
    func peerConnection(_ peerConnection: RTCPeerConnection, didChange newState: RTCIceConnectionState) {}
    func peerConnection(_ peerConnection: RTCPeerConnection, didChange newState: RTCIceGatheringState) {}
    func peerConnection(_ peerConnection: RTCPeerConnection, didRemove candidates: [RTCIceCandidate]) {}
    func peerConnection(_ peerConnection: RTCPeerConnection, didOpen dataChannel: RTCDataChannel) {}
}
