import Combine
import JRYDeskCore
import Network

/// Devices with JRYDesk on this network, while somebody looks for them. iOS asks the user the first time.
@MainActor
final class Finder: ObservableObject {
    @Published private(set) var found: [NearDevice] = []
    private let own: @MainActor () -> ServerAddress?
    private var browser: NWBrowser?

    init(own: @escaping @MainActor () -> ServerAddress?) {
        self.own = own
    }

    func look(_ on: Bool) {
        guard on != (browser != nil) else { return }
        browser?.cancel()
        browser = nil
        found = []
        guard on else { return }
        let browser = NWBrowser(for: .bonjourWithTXTRecord(type: NearDevice.service, domain: nil), using: .tcp)
        self.browser = browser
        browser.browseResultsChangedHandler = { [weak self] results, _ in
            let said = results.compactMap { result -> [String: String]? in
                guard case let .bonjour(text) = result.metadata else { return nil }
                return text.dictionary
            }
            MainActor.assumeIsolated { self?.show(said) }
        }
        browser.start(queue: .main)
    }

    private func show(_ said: [[String: String]]) {
        let own = own()
        var seen: Set<String> = []
        // The same device is there once for every network that both are in.
        found = said.compactMap { NearDevice($0, own: own) }.filter { seen.insert($0.hostId).inserted }
            .sorted { ($0.name, $0.hostId) < ($1.name, $1.hostId) }
    }
}
