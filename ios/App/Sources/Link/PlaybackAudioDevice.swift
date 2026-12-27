import AVFoundation
import AudioToolbox
import WebRTC

/// Plays the sound of the computer, and cannot do anything else.
///
/// WebRTC's own iOS audio unit is a voice-processing unit with its input switched on: it is made for calls, wants the
/// `playAndRecord` category, asks for the microphone, and treats music like speech. Choosing `playback` through
/// RTCAudioSessionConfiguration does not switch that input off. WebRTC accepts an audio device of the app instead, so
/// this one drives a RemoteIO unit, which has only its output enabled, with the category `playback`. There is no code
/// path to the microphone. RTCAudioSession, including its manual mode, plays no part then.
///
/// WebRTC starts playout as soon as an audio track is negotiated. The unit and the audio session are only started once
/// the user has turned the sound on as well.
final class PlaybackAudioDevice: NSObject, RTCAudioDevice {
    static let sampleRate = 48_000.0
    private static let channels = 2

    /// Owns the audio unit and the audio session, whose calls may block.
    private let queue = DispatchQueue(label: "app.jrydesk.audio")
    private let lock = NSLock()
    // Guarded by `lock`: asked for by WebRTC from its own threads.
    private var delegateRef: RTCAudioDeviceDelegate?
    private var playoutReady = false
    private var playoutWanted = false
    // Only used on `queue`.
    private var soundOn = false
    private var unit: AudioUnit?
    private var sessionActive = false
    private var observers: [NSObjectProtocol] = []
    /// Set before the unit starts and cleared after it has stopped, so the render thread needs no lock.
    fileprivate var pull: RTCAudioDeviceGetPlayoutDataBlock?
    private let earLock = NSLock()
    private var ear: ((Data) -> Void)?

    override init() {
        super.init()
        observe(AVAudioSession.interruptionNotification) { device, info in
            let raw = info[AVAudioSessionInterruptionTypeKey] as? UInt ?? 0
            if AVAudioSession.InterruptionType(rawValue: raw) == .began {
                device.stopUnit()
                device.sessionActive = false
            } else {
                device.update()
            }
        }
        observe(AVAudioSession.mediaServicesWereResetNotification) { device, _ in
            device.stopUnit()
            device.sessionActive = false
            device.update()
        }
    }

    deinit {
        for observer in observers {
            NotificationCenter.default.removeObserver(observer)
        }
    }

    func setSoundOn(_ on: Bool) {
        queue.async {
            self.soundOn = on
            self.update()
        }
    }

    /// Hands over what is played, as 16-bit stereo at 48 kHz. Called on the render thread, so it must not wait.
    func listen(_ ear: ((Data) -> Void)?) {
        earLock.lock()
        self.ear = ear
        earLock.unlock()
    }

    /// On the render thread, which never waits either: better a gap in a recording than one in the sound.
    fileprivate func played(_ data: UnsafeMutablePointer<AudioBufferList>) {
        guard earLock.try() else { return }
        let ear = self.ear
        earLock.unlock()
        guard let ear, let bytes = data.pointee.mBuffers.mData else { return }
        ear(Data(bytes: bytes, count: Int(data.pointee.mBuffers.mDataByteSize)))
    }

    /// iOS does not always announce the end of an interruption.
    func appDidBecomeActive() {
        queue.async { self.update() }
    }

    private func observe(_ name: Notification.Name, _ handler: @escaping (PlaybackAudioDevice, [AnyHashable: Any]) -> Void) {
        let token = NotificationCenter.default.addObserver(forName: name, object: nil, queue: nil) { [weak self] note in
            let info = note.userInfo ?? [:]
            guard let device = self else { return }
            device.queue.async { handler(device, info) }
        }
        observers.append(token)
    }

    private func locked<T>(_ body: () -> T) -> T {
        lock.lock()
        defer { lock.unlock() }
        return body()
    }

    // MARK: On `queue`

    private func update() {
        let wanted = locked { playoutWanted }
        guard soundOn, wanted else {
            stopUnit()
            deactivateSession()
            return
        }
        guard unit == nil else { return }
        do {
            let session = AVAudioSession.sharedInstance()
            try session.setCategory(.playback, mode: .default, options: [])
            try session.setActive(true)
            sessionActive = true
        } catch {
            return
        }
        if !startUnit() {
            stopUnit()
        }
    }

    private func deactivateSession() {
        guard sessionActive else { return }
        sessionActive = false
        try? AVAudioSession.sharedInstance().setActive(false, options: .notifyOthersOnDeactivation)
    }

    private func startUnit() -> Bool {
        guard let delegate = locked({ delegateRef }) else { return false }
        var description = AudioComponentDescription(
            componentType: kAudioUnitType_Output,
            componentSubType: kAudioUnitSubType_RemoteIO,
            componentManufacturer: kAudioUnitManufacturer_Apple,
            componentFlags: 0,
            componentFlagsMask: 0
        )
        guard let component = AudioComponentFindNext(nil, &description) else { return false }
        var created: AudioUnit?
        guard AudioComponentInstanceNew(component, &created) == noErr, let unit = created else { return false }
        self.unit = unit
        pull = delegate.getPlayoutData

        let frameBytes = UInt32(MemoryLayout<Int16>.size * Self.channels)
        var format = AudioStreamBasicDescription(
            mSampleRate: Self.sampleRate,
            mFormatID: kAudioFormatLinearPCM,
            mFormatFlags: kAudioFormatFlagIsSignedInteger | kAudioFormatFlagIsPacked,
            mBytesPerPacket: frameBytes,
            mFramesPerPacket: 1,
            mBytesPerFrame: frameBytes,
            mChannelsPerFrame: UInt32(Self.channels),
            mBitsPerChannel: 16,
            mReserved: 0
        )
        var callback = AURenderCallbackStruct(
            inputProc: renderPlayout,
            inputProcRefCon: Unmanaged.passUnretained(self).toOpaque()
        )
        let formatSize = UInt32(MemoryLayout<AudioStreamBasicDescription>.size)
        let callbackSize = UInt32(MemoryLayout<AURenderCallbackStruct>.size)
        // Bus 0 is the output; its input scope is what the app delivers.
        guard
            AudioUnitSetProperty(unit, kAudioUnitProperty_StreamFormat, kAudioUnitScope_Input, 0, &format, formatSize) == noErr,
            AudioUnitSetProperty(unit, kAudioUnitProperty_SetRenderCallback, kAudioUnitScope_Input, 0, &callback, callbackSize) == noErr,
            AudioUnitInitialize(unit) == noErr
        else { return false }
        return AudioOutputUnitStart(unit) == noErr
    }

    private func stopUnit() {
        guard let unit else { return }
        AudioOutputUnitStop(unit)
        AudioUnitUninitialize(unit)
        AudioComponentInstanceDispose(unit)
        self.unit = nil
        pull = nil
        // The next unit may render on another thread, which WebRTC wants to know.
        if let delegate = locked({ delegateRef }) {
            delegate.dispatchAsync { delegate.notifyAudioOutputInterrupted() }
        }
    }

    // MARK: RTCAudioDevice, called on a thread of WebRTC

    var deviceInputSampleRate: Double { Self.sampleRate }
    var inputIOBufferDuration: TimeInterval { 0.01 }
    var inputNumberOfChannels: Int { 1 }
    var inputLatency: TimeInterval { 0 }

    var deviceOutputSampleRate: Double { Self.sampleRate }
    var outputIOBufferDuration: TimeInterval { AVAudioSession.sharedInstance().ioBufferDuration }
    var outputNumberOfChannels: Int { Self.channels }
    var outputLatency: TimeInterval { AVAudioSession.sharedInstance().outputLatency }

    var isInitialized: Bool { locked { delegateRef != nil } }

    func initialize(with delegate: RTCAudioDeviceDelegate) -> Bool {
        locked { delegateRef = delegate }
        return true
    }

    func terminateDevice() -> Bool {
        _ = stopPlayout()
        locked { delegateRef = nil }
        return true
    }

    var isPlayoutInitialized: Bool { locked { playoutReady } }

    func initializePlayout() -> Bool {
        locked { playoutReady = true }
        return true
    }

    var isPlaying: Bool { locked { playoutWanted } }

    func startPlayout() -> Bool {
        locked { playoutWanted = true }
        queue.async { self.update() }
        return true
    }

    func stopPlayout() -> Bool {
        locked {
            playoutWanted = false
            playoutReady = false
        }
        // Nothing may be pulled any more once this has returned.
        queue.sync { self.update() }
        return true
    }

    var isRecordingInitialized: Bool { false }
    func initializeRecording() -> Bool { false }
    var isRecording: Bool { false }
    func startRecording() -> Bool { false }
    func stopRecording() -> Bool { true }
}

private let renderPlayout: AURenderCallback = { context, flags, timestamp, bus, frames, data in
    guard let data else { return noErr }
    let device = Unmanaged<PlaybackAudioDevice>.fromOpaque(context).takeUnretainedValue()
    if let pull = device.pull {
        let status = pull(flags, timestamp, Int(bus), frames, data)
        if status == noErr { device.played(data) }
        return status
    }
    for buffer in UnsafeMutableAudioBufferListPointer(data) {
        if let bytes = buffer.mData {
            memset(bytes, 0, Int(buffer.mDataByteSize))
        }
    }
    flags.pointee.insert(.unitRenderAction_OutputIsSilence)
    return noErr
}
