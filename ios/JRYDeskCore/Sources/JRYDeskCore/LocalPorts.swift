#if canImport(Network)
import Foundation
import Network

/// Real ports of this phone, on 127.0.0.1 only: nobody else on its network may use them. Everything runs on the main queue.
@MainActor final class NetworkPorts: LocalPorts {
  func listen(_ port: Int, accept: @escaping @MainActor (any LocalStream) -> Void, failed: @escaping @MainActor () -> Void) async throws -> any LocalPort {
    guard let number = NWEndpoint.Port(rawValue: UInt16(clamping: port)) else { throw PortInUse() }
    let tcp = NWParameters.tcp
    tcp.requiredLocalEndpoint = .hostPort(host: .ipv4(.loopback), port: number)
    tcp.allowLocalEndpointReuse = true
    let server = Server(try NWListener(using: tcp), accept: accept, failed: failed)
    try await server.start()
    return server
  }

  @MainActor private final class Server: LocalPort {
    private let listener: NWListener
    private let failed: @MainActor () -> Void
    private var starting: CheckedContinuation<Void, any Error>?
    private var closing: CheckedContinuation<Void, Never>?
    private var over = false

    init(_ listener: NWListener, accept: @escaping @MainActor (any LocalStream) -> Void, failed: @escaping @MainActor () -> Void) {
      self.listener = listener
      self.failed = failed
      listener.newConnectionHandler = { c in
        MainActor.assumeIsolated {
          let stream = Stream(c)
          c.start(queue: .main)
          accept(stream)
        }
      }
    }
    func start() async throws {
      listener.stateUpdateHandler = { [weak self] state in MainActor.assumeIsolated { self?.onState(state) } }
      try await withCheckedThrowingContinuation { c in
        starting = c
        listener.start(queue: .main)
      }
    }
    private func onState(_ state: NWListener.State) {
      switch state {
      case .ready:
        starting?.resume()
        starting = nil
      case .waiting(let e), .failed(let e):
        if let starting {
          self.starting = nil
          starting.resume(throwing: Self.reason(e))
          listener.cancel()
        } else if case .failed = state, !over { failed() }
      case .cancelled:
        over = true
        starting?.resume(throwing: CancellationError())
        starting = nil
        closing?.resume()
        closing = nil
      default: break
      }
    }
    private static func reason(_ e: NWError) -> any Error {
      if case .posix(let code) = e, code == .EADDRINUSE { return PortInUse() }
      return e
    }
    func close() async {
      if over { return }
      over = true
      await withCheckedContinuation { c in
        closing = c
        listener.cancel()
      }
    }
  }

  @MainActor private final class Stream: LocalStream {
    private let connection: NWConnection
    private var ended = false
    init(_ connection: NWConnection) { self.connection = connection }

    func read(_ max: Int) async throws -> Data? {
      while !ended {
        let data: Data? = try await withCheckedThrowingContinuation { c in
          connection.receive(minimumIncompleteLength: 1, maximumLength: max) { data, _, last, error in
            MainActor.assumeIsolated {
              if last { self.ended = true }
              if let error, data == nil { c.resume(throwing: error) } else { c.resume(returning: data) }
            }
          }
        }
        if let data, !data.isEmpty { return data }
      }
      return nil
    }
    func write(_ data: Data) async throws { try await send(data, last: false) }
    func finish() async throws { try await send(nil, last: true) }
    private func send(_ data: Data?, last: Bool) async throws {
      try await withCheckedThrowingContinuation { (c: CheckedContinuation<Void, any Error>) in
        connection.send(content: data, contentContext: last ? .finalMessage : .defaultMessage, isComplete: last, completion: .contentProcessed { error in
          if let error { c.resume(throwing: error) } else { c.resume() }
        })
      }
    }
    func close() { connection.cancel() }
  }
}
#endif
