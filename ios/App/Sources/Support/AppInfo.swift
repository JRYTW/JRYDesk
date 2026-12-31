import Foundation
import JRYDeskCore

/// What the build put into Info.plist.
enum AppInfo {
    /// Kept on this device only: shows the settings that are not meant for everyday use.
    static let developerKey = "pd.developer"
    static let version = text("CFBundleShortVersionString")
    static let build = text("CFBundleVersion")
    /// From jrydesk.config.json. Nil when it was left empty.
    static let server = try? ServerAddress(text("PDServerURL"))
    /// Without a key there is nothing to check a signature with, so updates are off.
    static let updateKey = UpdateKey(text("PDUpdateKey"))
    /// Where the server keeps the updates; not to be guessed.
    static let updatesFolder = text("PDUpdatesFolder")

    static let website = URL(string: "https://desk.jrytw.com/")!

    private static func text(_ key: String) -> String {
        Bundle.main.object(forInfoDictionaryKey: key) as? String ?? ""
    }
}
