import AVFoundation
import CoreVideo
import VideoToolbox
import WebRTC

enum RecorderError: Error {
    /// This phone cannot encode right now.
    case unavailable
    /// Nothing playable came of it.
    case empty
}

/// Records what the computer shows and plays into an MP4 file. The picture has one size for the whole recording, because
/// the video changes its own with the network and with every switch of the display, which players cannot cope with.
/// Everything that changes is guarded by the lock or stays on the queue.
final class Recorder: NSObject, RTCVideoRenderer, @unchecked Sendable {
    private static let maxEdge = 1920.0
    private static let minGap = 0.030
    /// A still screen sends few frames, but its time has to pass in the recording too.
    private static let still = 0.5
    /// What the sound may lag behind before silence takes its place.
    private static let late = 0.3
    private static let rate = Int(PlaybackAudioDevice.sampleRate)
    /// Bytes of one sample for both ears.
    private static let frame = 4

    let url = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString).appendingPathExtension("mp4")

    private let queue = DispatchQueue(label: "app.jrydesk.recorder", qos: .userInitiated)
    private let writer: AVAssetWriter
    private let video: AVAssetWriterInput
    private let pictures: AVAssetWriterInputPixelBufferAdaptor
    private let audio: AVAssetWriterInput?
    private let pcm: CMAudioFormatDescription
    private let scaler: VTPixelTransferSession
    private let startedAt = CACurrentMediaTime()
    /// Called once, on the main actor, when it cannot go on.
    private let failed: @MainActor () -> Void

    // Guarded by `lock`: frames come faster than they are encoded, and only the newest counts.
    private let lock = NSLock()
    private var newest: CVPixelBuffer?
    private var drawing = false

    // Only used on `queue`.
    private var timer: DispatchSourceTimer?
    private var shown: CVPixelBuffer?
    private var drawnAt = -1.0
    /// Frames of sound that were written.
    private var heard = 0
    private var over = false

    init(width: Int, height: Int, sound: Bool, failed: @escaping @MainActor () -> Void) throws {
        let scale = min(1, Self.maxEdge / Double(max(width, height, 1)))
        // Encoders want even numbers.
        func edge(_ n: Int) -> Int { max(64, Int((Double(n) * scale / 2).rounded()) * 2) }
        let w = edge(width), h = edge(height)
        self.failed = failed

        writer = try AVAssetWriter(outputURL: url, fileType: .mp4)
        video = AVAssetWriterInput(mediaType: .video, outputSettings: [
            AVVideoCodecKey: AVVideoCodecType.h264,
            AVVideoWidthKey: w,
            AVVideoHeightKey: h,
            AVVideoCompressionPropertiesKey: [
                AVVideoAverageBitRateKey: max(1_500_000, w * h * 3),
                AVVideoMaxKeyFrameIntervalDurationKey: 2,
                AVVideoProfileLevelKey: AVVideoProfileLevelH264HighAutoLevel,
            ] as [String: Any],
        ])
        video.expectsMediaDataInRealTime = true
        pictures = AVAssetWriterInputPixelBufferAdaptor(assetWriterInput: video, sourcePixelBufferAttributes: [
            kCVPixelBufferPixelFormatTypeKey as String: kCVPixelFormatType_420YpCbCr8BiPlanarVideoRange,
            kCVPixelBufferWidthKey as String: w,
            kCVPixelBufferHeightKey as String: h,
            kCVPixelBufferIOSurfacePropertiesKey as String: [String: Any](),
        ])
        audio = sound ? AVAssetWriterInput(mediaType: .audio, outputSettings: [
            AVFormatIDKey: kAudioFormatMPEG4AAC,
            AVSampleRateKey: Self.rate,
            AVNumberOfChannelsKey: 2,
            AVEncoderBitRateKey: 128_000,
        ]) : nil
        audio?.expectsMediaDataInRealTime = true

        var description = AudioStreamBasicDescription(
            mSampleRate: PlaybackAudioDevice.sampleRate,
            mFormatID: kAudioFormatLinearPCM,
            mFormatFlags: kAudioFormatFlagIsSignedInteger | kAudioFormatFlagIsPacked,
            mBytesPerPacket: UInt32(Self.frame),
            mFramesPerPacket: 1,
            mBytesPerFrame: UInt32(Self.frame),
            mChannelsPerFrame: 2,
            mBitsPerChannel: 16,
            mReserved: 0
        )
        var format: CMAudioFormatDescription?
        CMAudioFormatDescriptionCreate(
            allocator: nil, asbd: &description, layoutSize: 0, layout: nil, magicCookieSize: 0, magicCookie: nil, extensions: nil, formatDescriptionOut: &format
        )
        var session: VTPixelTransferSession?
        VTPixelTransferSessionCreate(allocator: nil, pixelTransferSessionOut: &session)
        guard let format, let session, writer.canAdd(video) else { throw RecorderError.unavailable }
        pcm = format
        scaler = session
        super.init()

        VTSessionSetProperty(session, key: kVTPixelTransferPropertyKey_ScalingMode, value: kVTScalingMode_Letterbox)
        writer.add(video)
        if let audio, writer.canAdd(audio) { writer.add(audio) }
        guard writer.startWriting() else { throw RecorderError.unavailable }
        writer.startSession(atSourceTime: .zero)
        queue.async { self.startTimer() }
    }

    private var elapsed: Double { CACurrentMediaTime() - startedAt }

    private func startTimer() {
        let timer = DispatchSource.makeTimerSource(queue: queue)
        timer.schedule(deadline: .now() + 0.1, repeating: 0.1)
        timer.setEventHandler { [weak self] in self?.tick() }
        timer.resume()
        self.timer = timer
    }

    private func tick() {
        guard !over else { return }
        if elapsed - drawnAt > Self.still { repeatPicture() }
        silence()
        guard writer.status == .failed else { return }
        over = true
        timer?.cancel()
        let failed = self.failed
        onMain { failed() }
    }

    // MARK: Picture

    func setSize(_ size: CGSize) {}

    /// On a thread of WebRTC.
    func renderFrame(_ frame: RTCVideoFrame?) {
        guard let picture = frame.flatMap(Self.pixels) else { return }
        show(picture)
    }

    func show(_ picture: CVPixelBuffer) {
        lock.lock()
        newest = picture
        let start = !drawing
        drawing = true
        lock.unlock()
        if start { queue.async { self.draw() } }
    }

    private func draw() {
        let early = Self.minGap - (elapsed - drawnAt)
        if early > 0, !over {
            // It waits rather than being lost: it may be the last one for a while.
            queue.asyncAfter(deadline: .now() + early) { self.draw() }
            return
        }
        lock.lock()
        let picture = newest
        newest = nil
        drawing = false
        lock.unlock()
        guard !over, let picture, let pool = pictures.pixelBufferPool else { return }
        var target: CVPixelBuffer?
        CVPixelBufferPoolCreatePixelBuffer(nil, pool, &target)
        guard let target, VTPixelTransferSessionTransferImage(scaler, from: picture, to: target) == noErr else { return }
        write(target)
    }

    private func repeatPicture() {
        if let shown { write(shown) }
    }

    private func write(_ picture: CVPixelBuffer) {
        guard writer.status == .writing, video.isReadyForMoreMediaData else { return }
        // The first picture stands for the time before it as well.
        let at = drawnAt < 0 ? 0 : elapsed
        if pictures.append(picture, withPresentationTime: CMTime(seconds: at, preferredTimescale: 90_000)) {
            shown = picture
            drawnAt = at
        }
    }

    /// The decoder of the phone delivers pixel buffers; those for VP8, VP9 and AV1 deliver planes.
    private static func pixels(_ frame: RTCVideoFrame) -> CVPixelBuffer? {
        if let native = frame.buffer as? RTCCVPixelBuffer, !native.requiresCropping() { return native.pixelBuffer }
        let planes = frame.buffer.toI420()
        var made: CVPixelBuffer?
        CVPixelBufferCreate(nil, Int(planes.width), Int(planes.height), kCVPixelFormatType_420YpCbCr8Planar, nil, &made)
        guard let made, CVPixelBufferLockBaseAddress(made, []) == kCVReturnSuccess else { return nil }
        defer { CVPixelBufferUnlockBaseAddress(made, []) }
        let sources = [
            (planes.dataY, Int(planes.strideY)), (planes.dataU, Int(planes.strideU)), (planes.dataV, Int(planes.strideV)),
        ]
        for (plane, source) in sources.enumerated() {
            guard let to = CVPixelBufferGetBaseAddressOfPlane(made, plane) else { return nil }
            let step = CVPixelBufferGetBytesPerRowOfPlane(made, plane)
            for row in 0..<CVPixelBufferGetHeightOfPlane(made, plane) {
                memcpy(to + row * step, source.0 + row * source.1, min(step, source.1))
            }
        }
        return made
    }

    // MARK: Sound

    /// 16-bit stereo at 48 kHz.
    func hear(_ sound: Data) {
        queue.async {
            self.silence()
            self.feed(sound)
        }
    }

    /// While nothing is played, silence keeps the sound beside the picture.
    private func silence() {
        let missing = Int(elapsed * Double(Self.rate)) - heard
        let late = Int(Self.late * Double(Self.rate))
        if missing > late { feed(Data(count: (missing - late / 2) * Self.frame)) }
    }

    private func feed(_ sound: Data) {
        let count = sound.count / Self.frame
        guard !over, count > 0, let audio, writer.status == .writing, audio.isReadyForMoreMediaData else { return }
        var block: CMBlockBuffer?
        CMBlockBufferCreateWithMemoryBlock(
            allocator: nil, memoryBlock: nil, blockLength: count * Self.frame, blockAllocator: nil, customBlockSource: nil,
            offsetToData: 0, dataLength: count * Self.frame, flags: kCMBlockBufferAssureMemoryNowFlag, blockBufferOut: &block
        )
        guard let block else { return }
        let copied = sound.withUnsafeBytes { bytes in
            CMBlockBufferReplaceDataBytes(with: bytes.baseAddress!, blockBuffer: block, offsetIntoDestination: 0, dataLength: count * Self.frame)
        }
        var sample: CMSampleBuffer?
        CMAudioSampleBufferCreateReadyWithPacketDescriptions(
            allocator: nil, dataBuffer: block, formatDescription: pcm, sampleCount: count,
            presentationTimeStamp: CMTime(value: CMTimeValue(heard), timescale: CMTimeScale(Self.rate)), packetDescriptions: nil, sampleBufferOut: &sample
        )
        guard copied == noErr, let sample, audio.append(sample) else { return }
        heard += count
    }

    // MARK: End

    /// The finished file. Throws when nothing playable came of it.
    func stop() async throws -> URL {
        try await withCheckedThrowingContinuation { (done: CheckedContinuation<URL, Error>) in
            queue.async { self.finish(done) }
        }
    }

    private func finish(_ done: CheckedContinuation<URL, Error>) {
        timer?.cancel()
        if !over, drawnAt >= 0 {
            // Until now, not until the last change.
            if elapsed - drawnAt > Self.minGap { repeatPicture() }
            silence()
        }
        over = true
        guard drawnAt >= 0, writer.status == .writing else {
            writer.cancelWriting()
            try? FileManager.default.removeItem(at: url)
            return done.resume(throwing: RecorderError.empty)
        }
        video.markAsFinished()
        audio?.markAsFinished()
        writer.finishWriting {
            if self.writer.status == .completed {
                done.resume(returning: self.url)
            } else {
                try? FileManager.default.removeItem(at: self.url)
                done.resume(throwing: RecorderError.empty)
            }
        }
    }
}
