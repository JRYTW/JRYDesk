import Foundation

/// One pending call at a time; a new one replaces it.
@MainActor
final class DelayedCall {
    private var generation = 0

    func schedule(afterMs ms: Double, _ body: @escaping @MainActor () -> Void) {
        generation += 1
        let mine = generation
        DispatchQueue.main.asyncAfter(deadline: .now() + max(0, ms) / 1000) { [weak self] in
            MainActor.assumeIsolated {
                guard let self, self.generation == mine else { return }
                body()
            }
        }
    }

    func cancel() {
        generation += 1
    }
}
