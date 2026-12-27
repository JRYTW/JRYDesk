import UIKit
import WebRTC

/// Draws every picture that arrives. RTCMTLVideoView leaves out a picture with the time of the one before, and to a computer
/// that asks for no delay at all WebRTC gives every picture the time 0: the screen would stay black.
final class EveryFrame: NSObject, RTCVideoRenderer {
    private let view: RTCMTLVideoView
    private let lock = NSLock()
    private var count: Int64 = 0
    private var newest: RTCVideoFrame?

    init(_ view: RTCMTLVideoView) {
        self.view = view
    }

    func setSize(_ size: CGSize) {
        view.setSize(size)
    }

    func renderFrame(_ frame: RTCVideoFrame?) {
        guard let frame else { return }
        lock.lock()
        defer { lock.unlock() }
        count += 1
        let next = RTCVideoFrame(buffer: frame.buffer, rotation: frame.rotation, timeStampNs: count)
        newest = next
        view.renderFrame(next)
    }

    /// The same picture once more: a computer whose screen stands still sends no other.
    func again() {
        lock.lock()
        let last = newest
        lock.unlock()
        renderFrame(last)
    }
}
