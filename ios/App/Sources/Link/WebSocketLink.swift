import Foundation
import JRYDeskCore

/// Signaling connection. Everything here runs on the main thread, delegate callbacks included.
final class WebSocketLink: NSObject, SignalSocket, URLSessionWebSocketDelegate {
    var onOpen: (@MainActor () -> Void)?
    var onText: (@MainActor (String) -> Void)?
    var onClose: (@MainActor () -> Void)?

    private let url: URL
    private var session: URLSession?
    private var task: URLSessionWebSocketTask?
    private var finished = false

    init(url: URL) {
        self.url = url
        super.init()
    }

    func open() {
        guard session == nil, !finished else { return }
        let config = URLSessionConfiguration.ephemeral
        // The first connection has to outlast the question about local network access.
        config.waitsForConnectivity = true
        let session = URLSession(configuration: config, delegate: self, delegateQueue: .main)
        let task = session.webSocketTask(with: url)
        self.session = session
        self.task = task
        task.resume()
        receive(on: task)
    }

    func send(_ text: String) {
        guard !finished, let task else { return }
        task.send(.string(text)) { [weak self] error in
            guard error != nil else { return }
            onMain { self?.finish(notify: true) }
        }
    }

    func close() {
        finish(notify: false)
    }

    private func receive(on task: URLSessionWebSocketTask) {
        task.receive { [weak self] result in
            onMain {
                guard let self, !self.finished else { return }
                switch result {
                case .success(let message):
                    if case .string(let text) = message {
                        self.onText?(text)
                    }
                    self.receive(on: task)
                case .failure:
                    self.finish(notify: true)
                }
            }
        }
    }

    private func finish(notify: Bool) {
        guard !finished else { return }
        finished = true
        let closed = onClose
        onOpen = nil
        onText = nil
        onClose = nil
        task?.cancel(with: .goingAway, reason: nil)
        // Lets a last message leave; the session would otherwise keep this object alive.
        session?.finishTasksAndInvalidate()
        task = nil
        session = nil
        if notify {
            onMain { closed?() }
        }
    }

    // MARK: URLSessionWebSocketDelegate

    func urlSession(_ session: URLSession, webSocketTask: URLSessionWebSocketTask, didOpenWithProtocol protocol: String?) {
        onMain { [weak self] in
            guard let self, !self.finished else { return }
            self.onOpen?()
        }
    }

    func urlSession(
        _ session: URLSession,
        webSocketTask: URLSessionWebSocketTask,
        didCloseWith closeCode: URLSessionWebSocketTask.CloseCode,
        reason: Data?
    ) {
        onMain { [weak self] in self?.finish(notify: true) }
    }

    func urlSession(_ session: URLSession, task: URLSessionTask, didCompleteWithError error: Error?) {
        onMain { [weak self] in self?.finish(notify: true) }
    }
}
