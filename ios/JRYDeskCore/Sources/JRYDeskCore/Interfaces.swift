import Foundation

// Implemented by the App; see API.md for what is expected of the implementations.

public protocol SignalSocket: AnyObject {
  var onOpen: (@MainActor () -> Void)? { get set }
  var onText: (@MainActor (String) -> Void)? { get set }
  var onClose: (@MainActor () -> Void)? { get set }
  func open()
  func send(_ text: String)
  func close()
}

public enum PeerState: Equatable, Sendable { case connecting, connected, disconnected, failed, closed }

public protocol DataChannel: AnyObject {
  var label: String { get }
  var isOpen: Bool { get }
  var bufferedAmount: UInt64 { get }
  var onText: (@MainActor (String) -> Void)? { get set }
  var onData: (@MainActor (Data) -> Void)? { get set }
  var onClose: (@MainActor () -> Void)? { get set }
  /// Called when bufferedAmount went down.
  var onDrain: (@MainActor () -> Void)? { get set }
  @discardableResult func send(text: String) -> Bool
  @discardableResult func send(data: Data) -> Bool
}

@MainActor public protocol PeerLink: AnyObject {
  var onLocalCandidate: ((IceCandidate?) -> Void)? { get set }
  var onState: ((PeerState) -> Void)? { get set }
  var onChannel: ((any DataChannel) -> Void)? { get set }
  /// Sets the remote offer, creates and applies the answer, and returns the sdp of localDescription.
  func accept(offer: String) async throws -> String
  func add(candidate: IceCandidate?) async
  func setAudioEnabled(_ enabled: Bool)
  func stats() async -> LinkStats?
  func close()
}

@MainActor public protocol LinkFactory: AnyObject {
  func makeSocket(url: URL) -> any SignalSocket
  func makePeer(iceServers: [IceServer]) -> any PeerLink
}

public protocol KeyValueStore: AnyObject {
  func data(forKey key: String) -> Data?
  func set(_ data: Data?, forKey key: String)
}

// MARK: - time

@MainActor public protocol ScheduledJob: AnyObject {
  func cancel()
}

/// Time and timers, replaceable so that tests need not wait.
@MainActor public protocol CoreScheduler: AnyObject {
  /// Epoch ms.
  var now: Double { get }
  /// Monotonic ms.
  var uptime: Double { get }
  func after(_ ms: Double, _ job: @escaping @MainActor () -> Void) -> any ScheduledJob
}

@MainActor public final class SystemScheduler: CoreScheduler {
  private final class Job: ScheduledJob {
    var task: Task<Void, Never>?
    func cancel() { task?.cancel() }
  }
  public init() {}
  public var now: Double { Date().timeIntervalSince1970 * 1000 }
  public var uptime: Double { ProcessInfo.processInfo.systemUptime * 1000 }
  public func after(_ ms: Double, _ job: @escaping @MainActor () -> Void) -> any ScheduledJob {
    let j = Job()
    j.task = Task { @MainActor in
      try? await Task.sleep(nanoseconds: UInt64(max(0, min(ms, 86_400_000)) * 1_000_000))
      // cancel() runs on the main actor too, so nothing can come between this check and the job.
      if !Task.isCancelled { job() }
    }
    return j
  }
}
