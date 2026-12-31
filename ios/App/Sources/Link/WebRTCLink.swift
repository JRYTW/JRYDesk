import Foundation
import JRYDeskCore
import WebRTC

enum WebRTCLinkError: Error {
    case unavailable
    case closed
    case noDescription
}

/// Makes sockets and peers for Core. The peer connection factory is expensive and lives as long as the app.
@MainActor
final class AppLinks: LinkFactory {
    let audio = PlaybackAudioDevice()
    /// The picture of the newest peer. Nil while there is none.
    private(set) var videoTrack: RTCVideoTrack?
    var onVideoTrack: ((RTCVideoTrack?) -> Void)?
    /// For the next connection. Without it the computer sends VP8, which is decoded in software.
    var hardwareDecoding = true

    private weak var newestPeer: WebRTCPeer?
    // The default decoder factory offers H.264 (hardware) before VP8, VP9 and AV1, as the host does in its offer.
    private lazy var factory = RTCPeerConnectionFactory(
        encoderFactory: RTCDefaultVideoEncoderFactory(),
        decoderFactory: RTCDefaultVideoDecoderFactory(),
        audioDevice: audio
    )

    func makeSocket(url: URL) -> any SignalSocket {
        WebSocketLink(url: url)
    }

    func makePeer(iceServers: [IceServer]) -> any PeerLink {
        let peer = WebRTCPeer(factory: factory, iceServers: iceServers, hardwareDecoding: hardwareDecoding)
        newestPeer = peer
        audio.setSoundOn(false)
        // An old peer closes a moment after its successor was made, and must not silence it.
        peer.onSound = { [weak self, weak peer] on in
            guard let self, let peer, self.newestPeer === peer else { return }
            self.audio.setSoundOn(on)
        }
        peer.onVideoTrack = { [weak self, weak peer] track in
            guard let self, let peer, self.newestPeer === peer else { return }
            self.videoTrack = track
            self.onVideoTrack?(track)
        }
        return peer
    }
}

/// Keeps the newest picture. A computer whose screen stands still sends no other for a while, and a recording needs one.
final class LastFrame: NSObject, RTCVideoRenderer {
    private let lock = NSLock()
    private var newest: RTCVideoFrame?

    var frame: RTCVideoFrame? {
        lock.lock()
        defer { lock.unlock() }
        return newest
    }

    func setSize(_ size: CGSize) {}

    func renderFrame(_ frame: RTCVideoFrame?) {
        guard let frame else { return }
        lock.lock()
        newest = frame
        lock.unlock()
    }
}

/// One attempt. The host makes the offer; this side only answers and only receives.
@MainActor
final class WebRTCPeer: PeerLink {
    var onLocalCandidate: ((IceCandidate?) -> Void)?
    var onState: ((PeerState) -> Void)?
    var onChannel: ((any DataChannel) -> Void)?
    var onVideoTrack: ((RTCVideoTrack?) -> Void)?
    var onSound: ((Bool) -> Void)?
    private(set) var videoTrack: RTCVideoTrack?
    let lastFrame = LastFrame()

    // Peer connections hold their delegate weakly.
    private let observer = PeerObserver()
    private var connection: RTCPeerConnection?
    private var channels: [WebRTCDataChannel] = []
    private let reader = StatsReader()
    private let hardwareDecoding: Bool
    private var closed = false

    init(factory: RTCPeerConnectionFactory, iceServers: [IceServer], hardwareDecoding: Bool) {
        self.hardwareDecoding = hardwareDecoding
        let config = RTCConfiguration()
        config.sdpSemantics = .unifiedPlan
        config.bundlePolicy = .maxBundle
        config.rtcpMuxPolicy = .require
        config.continualGatheringPolicy = .gatherOnce
        config.iceServers = iceServers.map {
            RTCIceServer(urlStrings: $0.urls, username: $0.username, credential: $0.credential)
        }
        let constraints = RTCMediaConstraints(mandatoryConstraints: nil, optionalConstraints: nil)
        connection = factory.peerConnection(with: config, constraints: constraints, delegate: observer)
        observer.peer = self
    }

    func accept(offer: String) async throws -> String {
        guard let connection, !closed else { throw WebRTCLinkError.unavailable }
        let remote = RTCSessionDescription(type: .offer, sdp: hardwareDecoding ? offer : Sdp.softwareVideo(offer))
        try await withCheckedThrowingContinuation { (done: CheckedContinuation<Void, Error>) in
            connection.setRemoteDescription(remote, completionHandler: { error in
                if let error { done.resume(throwing: error) } else { done.resume() }
            })
        }
        if closed { throw WebRTCLinkError.closed }
        publishVideo(of: connection)

        let constraints = RTCMediaConstraints(mandatoryConstraints: nil, optionalConstraints: nil)
        let answer = try await withCheckedThrowingContinuation { (done: CheckedContinuation<RTCSessionDescription, Error>) in
            connection.answer(for: constraints, completionHandler: { description, error in
                if let description {
                    done.resume(returning: description)
                } else {
                    done.resume(throwing: error ?? WebRTCLinkError.noDescription)
                }
            })
        }
        if closed { throw WebRTCLinkError.closed }
        try await withCheckedThrowingContinuation { (done: CheckedContinuation<Void, Error>) in
            connection.setLocalDescription(answer, completionHandler: { error in
                if let error { done.resume(throwing: error) } else { done.resume() }
            })
        }
        if closed { throw WebRTCLinkError.closed }
        guard let local = connection.localDescription else { throw WebRTCLinkError.noDescription }
        return local.sdp
    }

    func add(candidate: IceCandidate?) async {
        // The native library has no marker for the end of the candidates.
        guard let candidate, let connection, !closed else { return }
        let native = RTCIceCandidate(
            sdp: candidate.candidate,
            sdpMLineIndex: Int32(clamping: candidate.sdpMLineIndex ?? 0),
            sdpMid: candidate.sdpMid
        )
        await withCheckedContinuation { (done: CheckedContinuation<Void, Never>) in
            // One unusable candidate does not doom the others.
            connection.add(native, completionHandler: { _ in done.resume() })
        }
    }

    func setAudioEnabled(_ enabled: Bool) {
        guard !closed else { return }
        onSound?(enabled)
    }

    func stats() async -> LinkStats? {
        guard let connection, !closed else { return nil }
        let rows = await withCheckedContinuation { (done: CheckedContinuation<[StatsReader.Row], Never>) in
            connection.statistics(completionHandler: { report in
                let rows = report.statistics.values.map { item in
                    StatsReader.Row(id: item.id, type: item.type, timestampMs: item.timestamp_us / 1000, values: item.values)
                }
                done.resume(returning: rows)
            })
        }
        return closed ? nil : reader.read(rows)
    }

    func close() {
        guard !closed else { return }
        closed = true
        onLocalCandidate = nil
        onState = nil
        onChannel = nil
        observer.peer = nil
        onSound?(false)
        onSound = nil
        for channel in channels {
            channel.detach()
        }
        channels = []
        connection?.delegate = nil
        connection?.close()
        connection = nil
        onVideoTrack?(nil)
        onVideoTrack = nil
    }

    private func publishVideo(of connection: RTCPeerConnection) {
        for transceiver in connection.transceivers where transceiver.mediaType == .video {
            if let track = transceiver.receiver.track as? RTCVideoTrack {
                if videoTrack !== track {
                    videoTrack = track
                    track.add(lastFrame)
                }
                onVideoTrack?(track)
                return
            }
        }
    }

    // MARK: From the observer, on the main actor

    fileprivate func stateChanged(_ state: PeerState) {
        onState?(state)
    }

    fileprivate func candidateFound(_ candidate: IceCandidate?) {
        onLocalCandidate?(candidate)
    }

    fileprivate func channelOpened(_ channel: WebRTCDataChannel) {
        guard !closed else {
            channel.detach()
            return
        }
        guard !channels.contains(where: { $0 === channel }) else { return }
        channels.append(channel)
        onChannel?(channel)
    }
}

/// Receives the callbacks of WebRTC on its signaling thread and passes them on, in order.
private final class PeerObserver: NSObject, RTCPeerConnectionDelegate {
    /// Only read and written on the main thread.
    weak var peer: WebRTCPeer?
    /// Only used on the signaling thread, until the channel is handed over.
    private var opening: [WebRTCDataChannel] = []

    private func forward(_ body: @escaping @MainActor (WebRTCPeer) -> Void) {
        onMain {
            guard let peer = self.peer else { return }
            body(peer)
        }
    }

    func peerConnection(_ peerConnection: RTCPeerConnection, didChange newState: RTCPeerConnectionState) {
        let state: PeerState
        switch newState {
        case .new: return
        case .connecting: state = .connecting
        case .connected: state = .connected
        case .disconnected: state = .disconnected
        case .failed: state = .failed
        case .closed: state = .closed
        @unknown default: return
        }
        forward { $0.stateChanged(state) }
    }

    func peerConnection(_ peerConnection: RTCPeerConnection, didGenerate candidate: RTCIceCandidate) {
        let found = IceCandidate(
            candidate: candidate.sdp,
            sdpMid: candidate.sdpMid,
            sdpMLineIndex: Int(candidate.sdpMLineIndex)
        )
        forward { $0.candidateFound(found) }
    }

    func peerConnection(_ peerConnection: RTCPeerConnection, didChange newState: RTCIceGatheringState) {
        guard newState == .complete else { return }
        forward { $0.candidateFound(nil) }
    }

    func peerConnection(_ peerConnection: RTCPeerConnection, didOpen dataChannel: RTCDataChannel) {
        // The channel may still be on its way to `open`. Core gets it once it can be used.
        let channel = WebRTCDataChannel(dataChannel) { [weak self] opened in
            guard let self else { return }
            self.opening.removeAll { $0 === opened }
            self.forward { $0.channelOpened(opened) }
        }
        opening.append(channel)
        channel.checkOpen()
    }

    func peerConnection(_ peerConnection: RTCPeerConnection, didChange stateChanged: RTCSignalingState) {}
    func peerConnection(_ peerConnection: RTCPeerConnection, didChange newState: RTCIceConnectionState) {}
    func peerConnection(_ peerConnection: RTCPeerConnection, didAdd stream: RTCMediaStream) {}
    func peerConnection(_ peerConnection: RTCPeerConnection, didRemove stream: RTCMediaStream) {}
    func peerConnection(_ peerConnection: RTCPeerConnection, didRemove candidates: [RTCIceCandidate]) {}
    func peerConnectionShouldNegotiate(_ peerConnection: RTCPeerConnection) {}
}

final class WebRTCDataChannel: NSObject, DataChannel, RTCDataChannelDelegate {
    var onText: (@MainActor (String) -> Void)?
    var onData: (@MainActor (Data) -> Void)?
    var onClose: (@MainActor () -> Void)?
    var onDrain: (@MainActor () -> Void)?
    let label: String

    private let channel: RTCDataChannel
    /// Used on the signaling thread only; nil once the channel was announced.
    private var announce: ((WebRTCDataChannel) -> Void)?
    private var finished = false

    init(_ channel: RTCDataChannel, announce: @escaping (WebRTCDataChannel) -> Void) {
        self.channel = channel
        self.label = channel.label
        self.announce = announce
        super.init()
        // Set within the callback that brought the channel, so that no message is missed.
        channel.delegate = self
    }

    var isOpen: Bool {
        !finished && channel.readyState == .open
    }

    var bufferedAmount: UInt64 {
        finished ? 0 : channel.bufferedAmount
    }

    @discardableResult
    func send(text: String) -> Bool {
        send(Data(text.utf8), isBinary: false)
    }

    @discardableResult
    func send(data: Data) -> Bool {
        send(data, isBinary: true)
    }

    private func send(_ data: Data, isBinary: Bool) -> Bool {
        guard isOpen else { return false }
        return channel.sendData(RTCDataBuffer(data: data, isBinary: isBinary))
    }

    fileprivate func checkOpen() {
        guard channel.readyState == .open, let announce else { return }
        self.announce = nil
        announce(self)
    }

    /// No callbacks after this.
    fileprivate func detach() {
        finished = true
        channel.delegate = nil
        onText = nil
        onData = nil
        onClose = nil
        onDrain = nil
    }

    // MARK: RTCDataChannelDelegate, on the signaling thread

    func dataChannelDidChangeState(_ dataChannel: RTCDataChannel) {
        checkOpen()
        let state = dataChannel.readyState
        guard state == .closing || state == .closed else { return }
        onMain {
            guard !self.finished else { return }
            let closed = self.onClose
            self.detach()
            closed?()
        }
    }

    func dataChannel(_ dataChannel: RTCDataChannel, didReceiveMessageWith buffer: RTCDataBuffer) {
        let data = buffer.data
        if buffer.isBinary {
            onMain { self.onData?(data) }
        } else if let text = String(data: data, encoding: .utf8) {
            onMain { self.onText?(text) }
        }
    }

    func dataChannel(_ dataChannel: RTCDataChannel, didChangeBufferedAmount amount: UInt64) {
        onMain { self.onDrain?() }
    }
}
