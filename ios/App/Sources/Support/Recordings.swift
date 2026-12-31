import Combine
import Foundation

struct SavedVideo: Identifiable, Equatable {
    var url: URL
    var at: Date
    var size: Int64

    var id: String { url.path }
    var name: String { url.deletingPathExtension().lastPathComponent }
}

/// Recordings of sessions. They lie in the folder of the app that the Files app shows too.
@MainActor
final class Recordings: ObservableObject {
    @Published private(set) var videos: [SavedVideo] = []
    private let folder = FileManager.default.urls(for: .documentDirectory, in: .userDomainMask)[0].appendingPathComponent("錄影", isDirectory: true)

    init() {
        refresh()
    }

    #if DEBUG
    init(demo: [SavedVideo]) {
        videos = demo
    }
    #endif

    func refresh() {
        let keys: Set<URLResourceKey> = [.contentModificationDateKey, .fileSizeKey]
        let files = (try? FileManager.default.contentsOfDirectory(at: folder, includingPropertiesForKeys: Array(keys))) ?? []
        videos = files.filter { $0.pathExtension == "mp4" }.map { url in
            let values = try? url.resourceValues(forKeys: keys)
            return SavedVideo(url: url, at: values?.contentModificationDate ?? .distantPast, size: Int64(values?.fileSize ?? 0))
        }.sorted { $0.at > $1.at }
    }

    /// Takes a finished recording in, under the name of the computer and the time.
    func keep(_ file: URL, of computer: String) throws -> URL {
        try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
        let format = DateFormatter()
        format.locale = Locale(identifier: "en_US_POSIX")
        format.dateFormat = "yyyy-MM-dd HH.mm.ss"
        let safe = String(computer.drop { $0 == "." }.map { "/:\\".contains($0) || $0.isNewline ? "_" : $0 }.prefix(60))
        let target = folder.appendingPathComponent(safe + " " + format.string(from: Date())).appendingPathExtension("mp4")
        try FileManager.default.moveItem(at: file, to: target)
        refresh()
        return target
    }

    func remove(_ video: SavedVideo) {
        try? FileManager.default.removeItem(at: video.url)
        refresh()
    }
}
