import Foundation

/// Runs work on the main actor, in the order of the calls. Unstructured tasks would not keep that order.
func onMain(_ body: @escaping @MainActor () -> Void) {
    DispatchQueue.main.async {
        MainActor.assumeIsolated(body)
    }
}

/// Milliseconds on the clock that touches are stamped with.
func uptimeMs() -> Double {
    ProcessInfo.processInfo.systemUptime * 1000
}
