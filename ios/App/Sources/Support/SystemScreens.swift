import AVKit
import JRYDeskCore
import Photos
import PhotosUI
import UIKit
import UniformTypeIdentifiers

/// The screens of iOS that the app opens: pickers, share sheet, printing, the video player.
@MainActor
final class SystemScreens: NSObject {
    /// Everything else is shown above it.
    weak var root: UIViewController?
    /// Tells the user something.
    var say: (String) -> Void = { _ in }

    private var onDocuments: (([URL]) -> Void)?
    private var onPhotos: (([PHPickerResult]) -> Void)?

    private var top: UIViewController? {
        var top = root
        while let next = top?.presentedViewController, !next.isBeingDismissed { top = next }
        return top
    }

    // MARK: Into the app

    func pickDocuments(_ done: @escaping ([UploadItem]) -> Void) {
        // Copies stay readable for as long as the upload takes, whatever happens to the original.
        let picker = UIDocumentPickerViewController(forOpeningContentTypes: [.item], asCopy: true)
        picker.allowsMultipleSelection = true
        show(picker) { urls in done(urls.map { UploadItem(url: $0, name: $0.lastPathComponent, temporary: true) }) }
    }

    /// Folders cannot be copied by the picker. They are read where they are, with the access that the user just gave.
    func pickFolder(_ done: @escaping ([UploadItem]) -> Void) {
        let picker = UIDocumentPickerViewController(forOpeningContentTypes: [.folder])
        show(picker) { urls in done(urls.map { UploadItem(url: $0, name: $0.lastPathComponent) }) }
    }

    private func show(_ picker: UIDocumentPickerViewController, _ done: @escaping ([URL]) -> Void) {
        onDocuments = done
        picker.delegate = self
        top?.present(picker, animated: true)
    }

    func pickPhotos(_ done: @escaping ([UploadItem]) -> Void) {
        // Runs outside the app, so it needs no access to the photo library.
        var configuration = PHPickerConfiguration()
        configuration.selectionLimit = 0
        configuration.preferredAssetRepresentationMode = .current
        let picker = PHPickerViewController(configuration: configuration)
        onPhotos = { [weak self] results in
            guard let self else { return }
            self.say(t("正在準備照片…"))
            Task { done(await self.copies(of: results.map(\.itemProvider))) }
        }
        picker.delegate = self
        top?.present(picker, animated: true)
    }

    /// Copies of what a picker or the pasteboard offers. Leaves out what cannot be read, and says so.
    func copies(of providers: [NSItemProvider]) async -> [UploadItem] {
        var items: [UploadItem] = []
        for provider in providers {
            if let item = await ItemCopy.make(provider) { items.append(item) }
        }
        if items.count < providers.count { say(items.isEmpty ? t("無法讀取選擇的項目") : t("有 {n} 個項目無法讀取", ["n": providers.count - items.count])) }
        return items
    }

    // MARK: Out of the app

    /// The user chooses a folder of the Files app, or of any provider in it.
    func export(_ urls: [URL]) {
        let picker = UIDocumentPickerViewController(forExporting: urls, asCopy: true)
        show(picker) { [weak self] _ in self?.say(t("已儲存")) }
    }

    /// `anchor`: what the popover of an iPad points at.
    func share(_ urls: [URL], from anchor: UIView? = nil) {
        guard let top else { return }
        let sheet = UIActivityViewController(activityItems: urls, applicationActivities: nil)
        // An iPad raises an exception when the popover has no anchor.
        if let popover = sheet.popoverPresentationController, let view = top.view {
            if let anchor, anchor.window != nil {
                popover.sourceView = anchor
                popover.sourceRect = anchor.bounds
            } else {
                popover.sourceView = view
                popover.sourceRect = CGRect(x: view.bounds.midX, y: view.bounds.midY, width: 0, height: 0)
                popover.permittedArrowDirections = []
            }
        }
        top.present(sheet, animated: true)
    }

    func print(_ url: URL, name: String) {
        guard UIPrintInteractionController.canPrint(url), let view = top?.view else {
            say(t("這份文件無法列印"))
            return
        }
        let printer = UIPrintInteractionController.shared
        let info = UIPrintInfo.printInfo()
        info.jobName = name
        printer.printInfo = info
        printer.printingItem = url
        if UIDevice.current.userInterfaceIdiom == .pad {
            printer.present(from: CGRect(x: view.bounds.midX, y: view.bounds.midY, width: 1, height: 1), in: view, animated: true)
        } else {
            printer.present(animated: true)
        }
    }

    func play(_ video: URL) {
        let screen = AVPlayerViewController()
        let player = AVPlayer(url: video)
        screen.player = player
        // Otherwise the switch at the side of the phone silences the recording.
        try? AVAudioSession.sharedInstance().setCategory(.playback)
        top?.present(screen, animated: true) { player.play() }
    }

    func saveToPhotos(_ video: URL) {
        Task {
            // Adding needs less than reading: iOS asks only for that.
            let access = await PHPhotoLibrary.requestAuthorization(for: .addOnly)
            guard access == .authorized || access == .limited else {
                return say(t("請在「設定」允許加入照片"))
            }
            do {
                try await PHPhotoLibrary.shared().performChanges {
                    _ = PHAssetChangeRequest.creationRequestForAssetFromVideo(atFileURL: video)
                }
                say(t("已存到「照片」"))
            } catch {
                say(t("無法存到「照片」"))
            }
        }
    }
}

extension SystemScreens: UIDocumentPickerDelegate {
    func documentPicker(_ controller: UIDocumentPickerViewController, didPickDocumentsAt urls: [URL]) {
        let done = onDocuments
        onDocuments = nil
        if !urls.isEmpty { done?(urls) }
    }

    func documentPickerWasCancelled(_ controller: UIDocumentPickerViewController) {
        onDocuments = nil
    }
}

extension SystemScreens: PHPickerViewControllerDelegate {
    func picker(_ picker: PHPickerViewController, didFinishPicking results: [PHPickerResult]) {
        picker.dismiss(animated: true)
        let done = onPhotos
        onPhotos = nil
        if !results.isEmpty { done?(results) }
    }
}
