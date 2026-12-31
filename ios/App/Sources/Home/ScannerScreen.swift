import AVFoundation
import JRYDeskCore
import SwiftUI
import UIKit

/// What a code of this product leads to.
enum ScannedCode {
    case computer(ServerLink)
    /// Joins the synced list of computers.
    case sync(String)
}

/// Full-screen QR scanner. Calls back once, with nil when it was closed.
struct ScannerScreen: View {
    /// Codes of computers are wrong here.
    var syncOnly = false
    let onDone: (ScannedCode?) -> Void
    @State private var access = Access.unknown
    @State private var wrongCode = false

    private enum Access { case unknown, granted, denied, noCamera }

    var body: some View {
        ZStack {
            Color.black.ignoresSafeArea()
            switch access {
            case .unknown:
                ProgressView().tint(.white)
            case .granted:
                CameraView(onCode: found, onFailure: { access = .noCamera })
                    .ignoresSafeArea()
                guide
            case .denied:
                explanation(
                    symbol: "camera",
                    title: t("無法使用相機"),
                    text: syncOnly ? t("請在「設定」允許相機，或輸入同步碼。") : t("請在「設定」允許相機，或輸入電腦的 ID。"),
                    settings: true
                )
            case .noCamera:
                explanation(
                    symbol: "camera",
                    title: t("找不到相機"),
                    text: syncOnly ? t("請輸入同步碼。") : t("請輸入裝置的 ID。"),
                    settings: false
                )
            }
        }
        .foregroundColor(.white)
        .overlay(alignment: .topLeading) {
            Button {
                onDone(nil)
            } label: {
                Label(t("取消"), systemImage: "xmark")
            }
            .buttonStyle(SlipStyle())
            .padding(16)
        }
        .task {
            await askForCamera()
        }
    }

    private var guide: some View {
        VStack(spacing: 20) {
            RoundedRectangle(cornerRadius: 28, style: .continuous)
                .strokeBorder(.white, lineWidth: 4)
                .aspectRatio(1, contentMode: .fit)
                .frame(maxWidth: 260)
                .accessibilityHidden(true)
            Text(guideText)
                .font(.headline)
                .multilineTextAlignment(.center)
                .padding(.horizontal, 16)
                .padding(.vertical, 12)
                .foregroundColor(wrongCode ? .pdDanger : .pdInk)
                .paper(wrongCode ? .pdDangerBackground : .pdSurface, radius: 13)
        }
        .padding(24)
        .onAppear { UIAccessibility.post(notification: .announcement, argument: guideText) }
        .onChange(of: wrongCode) { _ in UIAccessibility.post(notification: .announcement, argument: guideText) }
    }

    private var guideText: String {
        if syncOnly { return wrongCode ? t("這不是同步碼") : t("對準另一台裝置的同步碼") }
        return wrongCode ? t("這不是 JRYDesk 的 QR code") : t("對準電腦上 JRYDesk 顯示的 QR code")
    }

    private func explanation(symbol: String, title: String, text: String, settings: Bool) -> some View {
        VStack(spacing: 12) {
            Image(systemName: symbol)
                .font(.largeTitle)
                .accessibilityHidden(true)
            Text(title)
                .font(.title3.weight(.bold))
            Text(text)
                .font(.callout)
                .multilineTextAlignment(.center)
                .opacity(0.8)
            if settings {
                Button(t("開啟設定"), action: openSettings)
                    .buttonStyle(PaperButtonStyle(kind: .main))
                    .frame(maxWidth: 240)
                    .padding(.top, 8)
            }
        }
        .padding(32)
    }

    private func askForCamera() async {
        guard AVCaptureDevice.default(for: .video) != nil else {
            access = .noCamera
            return
        }
        switch AVCaptureDevice.authorizationStatus(for: .video) {
        case .authorized:
            access = .granted
        case .notDetermined:
            access = await AVCaptureDevice.requestAccess(for: .video) ? .granted : .denied
        default:
            access = .denied
        }
    }

    /// True when the code was accepted, which ends the scan.
    private func found(_ text: String) -> Bool {
        let code: ScannedCode
        if SyncKey.parseLink(text) != nil {
            code = .sync(text)
        } else if !syncOnly, let link = try? ServerLink(text), link.hostId != nil {
            // Codes of this product always carry the ID; any web address would be a valid ServerLink.
            code = .computer(link)
        } else {
            wrongCode = true
            return false
        }
        UINotificationFeedbackGenerator().notificationOccurred(.success)
        onDone(code)
        return true
    }
}

private struct CameraView: UIViewControllerRepresentable {
    let onCode: (String) -> Bool
    let onFailure: () -> Void

    func makeUIViewController(context: Context) -> CameraViewController {
        CameraViewController(onCode: onCode, onFailure: onFailure)
    }

    func updateUIViewController(_ controller: CameraViewController, context: Context) {}
}

private final class CameraViewController: UIViewController {
    private let onCode: (String) -> Bool
    private let onFailure: () -> Void
    private let camera = CodeCamera()
    private lazy var preview = AVCaptureVideoPreviewLayer(session: camera.session)
    private var done = false

    init(onCode: @escaping (String) -> Bool, onFailure: @escaping () -> Void) {
        self.onCode = onCode
        self.onFailure = onFailure
        super.init(nibName: nil, bundle: nil)
    }

    @available(*, unavailable)
    required init?(coder: NSCoder) {
        fatalError("not used")
    }

    override func viewDidLoad() {
        super.viewDidLoad()
        view.backgroundColor = .black
        preview.videoGravity = .resizeAspectFill
        view.layer.addSublayer(preview)
        camera.onCode = { [weak self] text in
            guard let self, !self.done else { return }
            self.done = self.onCode(text)
        }
        camera.onFailure = { [weak self] in self?.onFailure() }
    }

    override func viewWillAppear(_ animated: Bool) {
        super.viewWillAppear(animated)
        camera.start()
    }

    override func viewDidDisappear(_ animated: Bool) {
        super.viewDidDisappear(animated)
        camera.stop()
    }

    override func viewDidLayoutSubviews() {
        super.viewDidLayoutSubviews()
        preview.frame = view.bounds
        guard let connection = preview.connection, connection.isVideoOrientationSupported else { return }
        connection.videoOrientation = videoOrientation
    }

    private var videoOrientation: AVCaptureVideoOrientation {
        switch view.window?.windowScene?.interfaceOrientation {
        case .landscapeLeft: return .landscapeLeft
        case .landscapeRight: return .landscapeRight
        case .portraitUpsideDown: return .portraitUpsideDown
        default: return .portrait
        }
    }
}

/// The capture session. Its slow calls stay off the main thread; results arrive on it.
private final class CodeCamera: NSObject, AVCaptureMetadataOutputObjectsDelegate {
    let session = AVCaptureSession()
    var onCode: (@MainActor (String) -> Void)?
    var onFailure: (@MainActor () -> Void)?

    private let queue = DispatchQueue(label: "app.jrydesk.camera")
    /// Only used on `queue`.
    private var configured = false

    func start() {
        queue.async {
            if !self.configured {
                guard self.configure() else {
                    onMain { self.onFailure?() }
                    return
                }
                self.configured = true
            }
            if !self.session.isRunning {
                self.session.startRunning()
            }
        }
    }

    func stop() {
        queue.async {
            if self.session.isRunning {
                self.session.stopRunning()
            }
        }
    }

    private func configure() -> Bool {
        guard
            let device = AVCaptureDevice.default(for: .video),
            let input = try? AVCaptureDeviceInput(device: device)
        else { return false }
        session.beginConfiguration()
        defer { session.commitConfiguration() }
        let output = AVCaptureMetadataOutput()
        guard session.canAddInput(input) else { return false }
        session.addInput(input)
        guard session.canAddOutput(output) else { return false }
        session.addOutput(output)
        output.setMetadataObjectsDelegate(self, queue: .main)
        // The types are only known once the output belongs to a session with a camera.
        guard output.availableMetadataObjectTypes.contains(.qr) else { return false }
        output.metadataObjectTypes = [.qr]
        return true
    }

    func metadataOutput(
        _ output: AVCaptureMetadataOutput,
        didOutput metadataObjects: [AVMetadataObject],
        from connection: AVCaptureConnection
    ) {
        for object in metadataObjects {
            if let code = object as? AVMetadataMachineReadableCodeObject, let text = code.stringValue {
                onMain { self.onCode?(text) }
                return
            }
        }
    }
}
