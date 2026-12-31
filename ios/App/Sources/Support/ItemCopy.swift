import Foundation
import ImageIO
import JRYDeskCore
import UIKit
import UniformTypeIdentifiers

/// Files of the app's own, made from what pickers and the pasteboard offer. Nothing is loaded into memory.
enum ItemCopy {
    static var directory: URL {
        FileManager.default.temporaryDirectory.appendingPathComponent("JRYDeskUploads", isDirectory: true)
    }

    /// The file of a provider disappears when its callback returns, so it is copied first.
    static func make(_ provider: NSItemProvider) async -> UploadItem? {
        guard let type = bestType(provider.registeredTypeIdentifiers) else { return nil }
        let suggested = provider.suggestedName
        return await withCheckedContinuation { (done: CheckedContinuation<UploadItem?, Never>) in
            _ = provider.loadFileRepresentation(forTypeIdentifier: type) { url, _ in
                guard let url, let copy = newFile(url.pathExtension), (try? FileManager.default.copyItem(at: url, to: copy)) != nil else {
                    return done.resume(returning: nil)
                }
                done.resume(returning: UploadItem(url: copy, name: fileName(suggested, original: url), temporary: true))
            }
        }
    }

    private static func bestType(_ types: [String]) -> String? {
        // A copied file also offers its address, which is not what is in it.
        let contents = types.filter { UTType($0)?.conforms(to: .url) != true }
        func first(_ wanted: UTType...) -> String? {
            contents.first { name in UTType(name).map { type in wanted.contains { type.conforms(to: $0) } } ?? false }
        }
        return first(.image, .movie) ?? first(.data) ?? contents.first
    }

    // MARK: The pasteboard

    static func isPicture(_ provider: NSItemProvider) -> Bool {
        !provider.hasItemConformingToTypeIdentifier(UTType.fileURL.identifier) && provider.hasItemConformingToTypeIdentifier(UTType.image.identifier)
    }

    /// Words, or the address of a page; not a file with text in it.
    static func isText(_ provider: NSItemProvider) -> Bool {
        guard !isPicture(provider), !provider.hasItemConformingToTypeIdentifier(UTType.fileURL.identifier) else { return false }
        return provider.canLoadObject(ofClass: String.self) || provider.canLoadObject(ofClass: URL.self)
    }

    static func text(_ provider: NSItemProvider) async -> String? {
        await withCheckedContinuation { (done: CheckedContinuation<String?, Never>) in
            if provider.canLoadObject(ofClass: String.self) {
                _ = provider.loadObject(ofClass: String.self) { text, _ in done.resume(returning: text) }
            } else {
                _ = provider.loadObject(ofClass: URL.self) { url, _ in done.resume(returning: url?.absoluteString) }
            }
        }
    }

    private static func fileName(_ suggested: String?, original: URL) -> String {
        guard let suggested, !suggested.isEmpty else { return original.lastPathComponent }
        let ending = "." + original.pathExtension.lowercased()
        return ending == "." || suggested.lowercased().hasSuffix(ending) ? suggested : suggested + "." + original.pathExtension
    }

    private static func newFile(_ ending: String) -> URL? {
        guard (try? FileManager.default.createDirectory(at: directory, withIntermediateDirectories: true)) != nil else { return nil }
        let file = directory.appendingPathComponent(UUID().uuidString)
        return ending.isEmpty ? file : file.appendingPathExtension(ending)
    }

    /// Copies that an earlier run did not get to upload.
    static func removeLeftovers() {
        let files = FileManager.default
        try? files.removeItem(at: directory)
        if let bundle = Bundle.main.bundleIdentifier {
            try? files.removeItem(at: files.temporaryDirectory.appendingPathComponent(bundle + "-Inbox", isDirectory: true))
        }
    }

    // MARK: Pictures

    /// The clipboard of Windows takes PNG. Everything else becomes one, upright and no longer than 4096 pixels.
    static func png(_ source: URL) async -> URL? {
        await Task.detached(priority: .userInitiated) { () -> URL? in
            guard let image = CGImageSourceCreateWithURL(source as CFURL, nil) else { return nil }
            if CGImageSourceGetType(image) as String? == UTType.png.identifier { return source }
            guard
                let picture = small(image, 4096),
                let copy = newFile("png"),
                let out = CGImageDestinationCreateWithURL(copy as CFURL, UTType.png.identifier as CFString, 1, nil)
            else { return nil }
            CGImageDestinationAddImage(out, picture, nil)
            return CGImageDestinationFinalize(out) ? copy : nil
        }.value
    }

    /// Small, so that a picture of several screens does not fill the memory.
    static func thumbnail(_ source: URL) async -> UIImage? {
        await Task.detached(priority: .userInitiated) { () -> UIImage? in
            guard let image = CGImageSourceCreateWithURL(source as CFURL, nil) else { return nil }
            return small(image, 800).map { UIImage(cgImage: $0) }
        }.value
    }

    private static func small(_ image: CGImageSource, _ edge: Int) -> CGImage? {
        let options: [CFString: Any] = [
            kCGImageSourceCreateThumbnailFromImageAlways: true,
            kCGImageSourceCreateThumbnailWithTransform: true,
            kCGImageSourceThumbnailMaxPixelSize: edge,
        ]
        return CGImageSourceCreateThumbnailAtIndex(image, 0, options as CFDictionary)
    }
}
