import Foundation
import JRYDeskCore

/// Requests of the address book.
final class WebHttp: Http {
    func request(_ method: String, _ url: URL, headers: [String: String], body: Data?, maxBytes: Int) async throws -> HttpAnswer {
        var request = URLRequest(url: url)
        request.httpMethod = method
        request.httpBody = body
        for (name, value) in headers { request.setValue(value, forHTTPHeaderField: name) }
        return try await SmallFetch.send(request, limit: maxBytes, timeout: 20)
    }
}

/// A small request that follows no redirect and gives up beyond a size limit.
final class SmallFetch: NSObject, URLSessionDataDelegate {
    enum Failure: Error, Equatable {
        case status(Int)
        case tooLarge
        case network
    }

    private let limit: Int
    private var body = Data()
    private var head: HTTPURLResponse?
    private var failure: Failure?
    private var done: ((Result<HttpAnswer, Failure>) -> Void)?

    private init(limit: Int, done: @escaping (Result<HttpAnswer, Failure>) -> Void) {
        self.limit = limit
        self.done = done
    }

    static func get(_ url: URL, limit: Int, timeout: TimeInterval) async throws -> Data {
        let answer = try await send(URLRequest(url: url), limit: limit, timeout: timeout)
        guard answer.status == 200 else { throw Failure.status(answer.status) }
        return answer.body
    }

    static func send(_ request: URLRequest, limit: Int, timeout: TimeInterval) async throws -> HttpAnswer {
        let result: Result<HttpAnswer, Failure> = await withCheckedContinuation { continuation in
            let fetch = SmallFetch(limit: limit) { continuation.resume(returning: $0) }
            let configuration = URLSessionConfiguration.ephemeral
            configuration.timeoutIntervalForRequest = timeout
            configuration.timeoutIntervalForResource = timeout
            configuration.httpShouldSetCookies = false
            // The session keeps its delegate until it is finished. One queue, so the callbacks come one by one.
            let queue = OperationQueue()
            queue.maxConcurrentOperationCount = 1
            let session = URLSession(configuration: configuration, delegate: fetch, delegateQueue: queue)
            var request = request
            request.cachePolicy = .reloadIgnoringLocalCacheData
            session.dataTask(with: request).resume()
            session.finishTasksAndInvalidate()
        }
        return try result.get()
    }

    func urlSession(
        _ session: URLSession,
        task: URLSessionTask,
        willPerformHTTPRedirection response: HTTPURLResponse,
        newRequest request: URLRequest,
        completionHandler: @escaping (URLRequest?) -> Void
    ) {
        completionHandler(nil)
    }

    func urlSession(
        _ session: URLSession,
        dataTask: URLSessionDataTask,
        didReceive response: URLResponse,
        completionHandler: @escaping (URLSession.ResponseDisposition) -> Void
    ) {
        head = response as? HTTPURLResponse
        if response.expectedContentLength > Int64(limit) {
            failure = .tooLarge
        }
        completionHandler(failure == nil ? .allow : .cancel)
    }

    func urlSession(_ session: URLSession, dataTask: URLSessionDataTask, didReceive data: Data) {
        guard failure == nil else { return }
        body.append(data)
        if body.count > limit {
            failure = .tooLarge
            dataTask.cancel()
        }
    }

    func urlSession(_ session: URLSession, task: URLSessionTask, didCompleteWithError error: Error?) {
        if let failure {
            done?(.failure(failure))
        } else if error == nil, let head {
            let headers = head.allHeaderFields.reduce(into: [String: String]()) { all, field in
                if let name = field.key as? String, let value = field.value as? String { all[name] = value }
            }
            done?(.success(HttpAnswer(status: head.statusCode, body: body, headers: headers)))
        } else {
            done?(.failure(.network))
        }
        done = nil
    }
}
