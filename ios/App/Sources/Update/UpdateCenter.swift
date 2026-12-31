import Foundation
import JRYDeskCore
import UIKit

enum UpdateState: Equatable {
    /// Built without a key, or no server is known.
    case off
    case unknown
    case checking
    case current
    case available(UpdateInfo.Release)
    case failed(String)
}

extension UpdateInfo.Release {
    var label: String { "\(version) (\(build))" }
}

/// Looks for a new version. iOS lets nobody but the signing tool replace an app, so this only shows the way there.
@MainActor
final class UpdateCenter {
    private static let dayMs = 86_400_000.0
    private static let forcedMs = 600_000.0
    private static let foundKey = "pd.update"

    private(set) var state = UpdateState.off {
        didSet { onChange?(state) }
    }
    var onChange: ((UpdateState) -> Void)?

    private let store: Store
    private let defaults: KeyValueStore

    init(store: Store, defaults: KeyValueStore) {
        self.store = store
        self.defaults = defaults
        guard server != nil, let key = AppInfo.updateKey else { return }
        state = .unknown
        // What was found on another day is shown until it is installed; the signature is checked again.
        if let known = defaults.data(forKey: Self.foundKey), let info = try? UpdateInfo.open(String(decoding: known, as: UTF8.self), key: key),
           let release = Self.newer(info) {
            state = .available(release)
        }
    }

    /// The key belongs to the server that the app was built for.
    private var server: ServerAddress? { AppInfo.server ?? store.prefs.server }

    func serverChanged() {
        guard AppInfo.updateKey != nil else { return }
        if server == nil { state = .off } else if state == .off { state = .unknown }
    }

    /// At most once a day.
    func checkIfDue() {
        let now = Date().timeIntervalSince1970 * 1000
        // The clock may have been set back since.
        guard abs(now - store.prefs.updateCheckedAt) >= Self.dayMs else { return }
        Task { await check(quietly: true) }
    }

    /// The server asks for the newest version: once more now, unless it is known or was just looked for.
    func checkForced() {
        if case .available = state { return }
        let now = Date().timeIntervalSince1970 * 1000
        guard abs(now - store.prefs.updateCheckedAt) >= Self.forcedMs else { return }
        Task { await check(quietly: true) }
    }

    func check(quietly: Bool = false) async {
        guard state != .checking else { return }
        guard let key = AppInfo.updateKey, let url = server?.url(UpdateInfo.path(AppInfo.updatesFolder, UpdateInfo.fileName)) else {
            state = .off
            return
        }
        let before = state
        state = .checking
        store.setPrefs { $0.updateCheckedAt = Date().timeIntervalSince1970 * 1000 }
        do {
            let data = try await SmallFetch.get(url, limit: UpdateInfo.maxEnvelopeBytes, timeout: 20)
            let info = try UpdateInfo.open(String(decoding: data, as: UTF8.self), key: key)
            if let release = Self.newer(info) {
                defaults.set(data, forKey: Self.foundKey)
                state = .available(release)
            } else {
                defaults.set(nil, forKey: Self.foundKey)
                state = .current
            }
        } catch {
            state = quietly ? before : .failed(Self.explain(error))
        }
    }

    private static func newer(_ info: UpdateInfo) -> UpdateInfo.Release? {
        info.newer(than: AppInfo.build)
    }

    private static func explain(_ error: Error) -> String {
        switch error {
        case UpdateInfo.Failure.badSignature: return t("更新的簽章不正確（PD-841）")
        case UpdateInfo.Failure.malformed, SmallFetch.Failure.tooLarge: return t("伺服器的更新資訊無法讀取。")
        case SmallFetch.Failure.status(404): return t("伺服器還沒有發布更新。")
        case SmallFetch.Failure.status: return t("伺服器沒有提供更新資訊。")
        default: return t("連不上伺服器，請稍後再試。")
        }
    }

    // MARK: Ways to install

    /// The address that is added to SideStore or AltStore once.
    var sourceURL: URL? { server?.url(UpdateInfo.path(AppInfo.updatesFolder, UpdateInfo.sourceName)) }

    func downloadURL(_ release: UpdateInfo.Release) -> URL? { server?.url(UpdateInfo.path(AppInfo.updatesFolder, release.ipa.file)) }

    enum Installer: String, CaseIterable {
        case sidestore, altstore

        var name: String { self == .sidestore ? "SideStore" : "AltStore" }
    }

    func isInstalled(_ installer: Installer) -> Bool {
        URL(string: installer.rawValue + "://").map { UIApplication.shared.canOpenURL($0) } ?? false
    }

    func open(_ installer: Installer, onFailure: @escaping @MainActor () -> Void) {
        let allowed = CharacterSet(charactersIn: "abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789-._~")
        guard
            let source = sourceURL?.absoluteString.addingPercentEncoding(withAllowedCharacters: allowed),
            let url = URL(string: installer.rawValue + "://source?url=" + source)
        else { return onFailure() }
        UIApplication.shared.open(url, options: [:]) { opened in
            if !opened { onMain(onFailure) }
        }
    }
}
