import Combine
import JRYDeskCore
import SwiftUI
import UIKit

/// Shows each gesture with a paper hand, and lets the reader do it on a paper desktop until it is right.
final class TutorialViewController: UIViewController {
    private let model = TutorialModel()
    private let stage: PracticeStage
    private let fan = FanController()
    private let mode: PointerMode
    private let onDone: () -> Void
    private let advance = DelayedCall()
    private lazy var page = UIHostingController(rootView: TutorialPage(model: model, stage: stage, mode: mode, actions: TutorialActions(
        show: { [weak self] in self?.stage.startShow() },
        back: { [weak self] in self?.turn(by: -1) },
        next: { [weak self] in self?.turn(by: 1) },
        close: { [weak self] in self?.onDone() }
    )))

    init(mode: PointerMode, speed: Double, onDone: @escaping () -> Void) {
        self.mode = mode
        self.onDone = onDone
        stage = PracticeStage(mode: mode, speed: speed)
        super.init(nibName: nil, bundle: nil)
        modalPresentationStyle = .fullScreen
    }

    @available(*, unavailable)
    required init?(coder: NSCoder) {
        fatalError("not used")
    }

    override var prefersHomeIndicatorAutoHidden: Bool { true }
    override var preferredScreenEdgesDeferringSystemGestures: UIRectEdge { .all }
    override var editingInteractionConfiguration: UIEditingInteractionConfiguration { .none }

    override func viewDidLoad() {
        super.viewDidLoad()
        view.backgroundColor = Palette.background
        addChild(page)
        page.view.frame = view.bounds
        page.view.autoresizingMask = [.flexibleWidth, .flexibleHeight]
        page.view.backgroundColor = .clear
        view.addSubview(page.view)
        page.didMove(toParent: self)

        fan.attach(to: view)
        fan.button.isHidden = true
        fan.canOpen = { [weak self] in self?.model.step == .menu && self?.model.finished == false }
        fan.contents = {
            [
                FanMenu.Content(item: .keyboard, symbol: "keyboard", title: t("鍵盤"), note: nil),
                FanMenu.Content(item: .mode, symbol: "cursorarrow.motionlines", title: t("輸入模式"), note: nil),
                FanMenu.Content(item: .display, symbol: "display.2", title: t("螢幕"), note: nil),
                FanMenu.Content(item: .actions, symbol: "command", title: t("動作"), note: nil),
                FanMenu.Content(item: .disconnect, symbol: "xmark.circle", title: t("中斷連線"), note: nil),
            ]
        }
        fan.onOpen = { [weak self] in 
            self?.stage.takeOver()
            self?.stage.desk.menuOpened()
        }
        fan.onPick = { [weak self] _ in self?.fan.close() }
        fan.onMore = {}

        stage.onShowing = { [weak self] showing in self?.model.showing = showing }
        stage.onMissed = { [weak self] missed in
            if self?.model.missed != missed { self?.model.missed = missed }
        }
        stage.onDone = { [weak self] step in self?.finished(step) }
    }

    override func viewDidAppear(_ animated: Bool) {
        super.viewDidAppear(animated)
        #if DEBUG
        if DemoScreen.requested == .tutorial {
            // In the middle of the movement, for a picture.
            model.step = DemoScreen.step
            stage.holdsHand = true
        }
        #endif
        begin(model.step)
    }

    override func viewDidDisappear(_ animated: Bool) {
        super.viewDidDisappear(animated)
        advance.cancel()
        stage.shutDown()
    }

    override func viewDidLayoutSubviews() {
        super.viewDidLayoutSubviews()
        let safe = view.safeAreaInsets
        // Above the buttons at the lower edge.
        fan.button.area = CGRect(
            x: safe.left,
            y: safe.top,
            width: max(0, view.bounds.width - safe.left - safe.right),
            height: max(0, view.bounds.height - safe.top - safe.bottom - (view.bounds.height > 500 ? 80 : 0))
        )
    }

    override func viewWillTransition(to size: CGSize, with coordinator: UIViewControllerTransitionCoordinator) {
        super.viewWillTransition(to: size, with: coordinator)
        fan.close()
    }

    // MARK: Steps

    private func begin(_ step: PracticeDesk.Step) {
        advance.cancel()
        fan.close()
        model.step = step
        model.missed = false
        model.justDone = false
        fan.button.isHidden = step != .menu
        stage.begin(step)
        UIAccessibility.post(notification: .screenChanged, argument: nil)
    }

    private func turn(by offset: Int) {
        guard let step = PracticeDesk.Step(rawValue: model.step.rawValue + offset) else {
            if offset > 0 { finish() }
            return
        }
        begin(step)
    }

    private func finished(_ step: PracticeDesk.Step) {
        model.stamped.insert(step)
        model.justDone = true
        UINotificationFeedbackGenerator().notificationOccurred(.success)
        UIAccessibility.post(notification: .announcement, argument: t("做對了"))
        // In the menu there is time to go on to a leaf with the finger that opened it.
        advance.schedule(afterMs: step == .menu ? 3500 : 1500) { [weak self] in self?.turn(by: 1) }
    }

    private func finish() {
        advance.cancel()
        fan.close()
        fan.button.isHidden = true
        model.justDone = false
        model.finished = true
        UIAccessibility.post(notification: .screenChanged, argument: nil)
    }
}

/// The tutorial inside of SwiftUI.
struct TutorialScreen: UIViewControllerRepresentable {
    let mode: PointerMode
    let speed: Double
    let onDone: () -> Void

    func makeUIViewController(context: Context) -> TutorialViewController {
        TutorialViewController(mode: mode, speed: speed, onDone: onDone)
    }

    func updateUIViewController(_ controller: TutorialViewController, context: Context) {}
}

// MARK: The page around the stage

@MainActor
final class TutorialModel: ObservableObject {
    @Published var step = PracticeDesk.Step.move
    @Published var stamped: Set<PracticeDesk.Step> = []
    @Published var showing = false
    @Published var missed = false
    /// The stamp is on the stage.
    @Published var justDone = false
    @Published var finished = false
}

@MainActor
struct TutorialActions {
    var show: () -> Void
    var back: () -> Void
    var next: () -> Void
    var close: () -> Void
}

struct TutorialPage: View {
    @ObservedObject var model: TutorialModel
    let stage: PracticeStage
    let mode: PointerMode
    let actions: TutorialActions
    @Environment(\.verticalSizeClass) private var verticalSize

    var body: some View {
        Group {
            if model.finished {
                ending
            } else if verticalSize == .compact {
                HStack(spacing: 14) {
                    VStack(alignment: .leading, spacing: 10) {
                        progress
                        ScrollView { card }
                        buttons
                    }
                    .frame(width: 280)
                    stageArea
                }
                .padding(.vertical, 12)
                .padding(.leading, 12)
            } else {
                VStack(spacing: 14) {
                    progress
                        .padding(.horizontal, 20)
                    card
                        .padding(.horizontal, 20)
                    stageArea
                    buttons
                        .padding(.horizontal, 20)
                        .padding(.bottom, 12)
                }
                .frame(maxWidth: 760)
                .frame(maxWidth: .infinity)
            }
        }
        .skinned()
        .onChange(of: model.missed) { missed in
            if missed { UIAccessibility.post(notification: .announcement, argument: Self.words(model.step, mode).missed) }
        }
    }

    // MARK: Parts

    private var progress: some View {
        HStack(spacing: 7) {
            ForEach(PracticeDesk.Step.allCases, id: \.rawValue) { step in
                spot(step)
            }
            Spacer(minLength: 0)
            Button(t("跳過"), action: actions.close)
                .font(.body.weight(.bold))
                .foregroundColor(.pdAccent)
                .frame(minWidth: 52, minHeight: 44)
                .accessibilityIdentifier("tutorial-skip")
        }
        .accessibilityElement(children: .contain)
    }

    private func spot(_ step: PracticeDesk.Step) -> some View {
        let done = model.stamped.contains(step), now = model.step == step
        return ZStack {
            Circle().fill(done ? Color.pdAccent : now ? .pdLive : .pdRaise)
            if done {
                Image(systemName: "checkmark")
                    .font(.system(size: 10, weight: .heavy))
                    .foregroundColor(.pdOnAccent)
            }
        }
        .frame(width: now ? 24 : 18, height: now ? 24 : 18)
        .accessibilityHidden(true)
    }

    private var card: some View {
        let words = Self.words(model.step, mode)
        return VStack(alignment: .leading, spacing: 5) {
            Text(words.title)
                .font(.title3.weight(.heavy))
                .accessibilityAddTraits(.isHeader)
                .accessibilityValue("\(model.step.rawValue + 1) / \(PracticeDesk.Step.allCases.count)")
                .accessibilityIdentifier("tutorial-title")
            Text(model.missed ? words.missed : words.text)
                .font(.callout)
                .foregroundColor(model.missed ? .pdDanger : .pdInk)
                .fixedSize(horizontal: false, vertical: true)
            Text(model.showing ? t("先看紙手示範一次…") : t("換你試試看"))
                .font(.footnote.weight(.bold))
                .foregroundColor(.pdMuted)
        }
        .padding(16)
        .frame(maxWidth: .infinity, alignment: .leading)
        .paper(radius: 16)
        .padding(.bottom, 4)
    }

    private var stageArea: some View {
        StageHolder(stage: stage)
            .frame(maxWidth: .infinity, maxHeight: .infinity)
            .overlay {
                if model.justDone { Stamp() }
            }
    }

    private var buttons: some View {
        HStack(spacing: 10) {
            Button(action: actions.back) {
                Image(systemName: "chevron.left")
            }
            .buttonStyle(PaperButtonStyle(kind: .plain, wide: false))
            .disabled(model.step.rawValue == 0)
            .accessibilityLabel(t("上一步"))
            Button(t("看示範"), action: actions.show)
                .buttonStyle(PaperButtonStyle(kind: .plain))
                .disabled(model.showing)
            Button(model.stamped.contains(model.step) ? t("下一步") : t("略過這步"), action: actions.next)
                .buttonStyle(PaperButtonStyle(kind: .go))
                .accessibilityIdentifier("tutorial-next")
        }
    }

    private var ending: some View {
        VStack(spacing: 18) {
            Stamp()
                .frame(height: 150)
            Text(t("都練習完了"))
                .font(.title2.weight(.heavy))
                .accessibilityAddTraits(.isHeader)
            Text(t("可以在「設定」再次練習"))
                .font(.callout)
                .foregroundColor(.pdMuted)
                .multilineTextAlignment(.center)
            Button(t("開始使用"), action: actions.close)
                .buttonStyle(PaperButtonStyle(kind: .main))
                .frame(maxWidth: 320)
                .accessibilityIdentifier("tutorial-done")
        }
        .padding(28)
        .frame(maxWidth: .infinity, maxHeight: .infinity)
    }

    // MARK: Words

    private struct Words {
        var title: String
        var text: String
        var missed = ""
    }

    private static func words(_ step: PracticeDesk.Step, _ mode: PointerMode) -> Words {
        let touch = mode == .touch
        switch step {
        case .move:
            return Words(title: t("移動游標"), text: touch
                ? t("單指滑動，把游標移到「相片」。")
                : t("畫面就是觸控板。單指滑動，把游標移到「相片」。"))
        case .tap:
            return Words(
                title: t("點一下是左鍵"),
                text: touch ? t("直接點「相片」資料夾，把它打開。") : t("點一下畫面任何地方，打開它。"),
                missed: t("先讓游標停在資料夾上。")
            )
        case .drag:
            return Words(
                title: t("拖曳"),
                text: touch ? t("點一下標題列，馬上再按住並滑動。") : t("點一下，馬上再按住並滑動。"),
                missed: t("請從標題列開始拖。")
            )
        case .rightClick:
            return Words(title: t("長按是右鍵"), text: t("按住不動，出現右鍵選單。"))
        case .zoom:
            return Words(title: t("縮放畫面"), text: t("張開放大，一起移動就平移。"))
        case .scroll:
            return Words(title: t("三指捲動"), text: t("三指往上滑，看後面的相片。"))
        case .menu:
            return Words(title: t("叫出選單"), text: t("從左右邊緣往內滑，不放手滑到要的功能再放開。也可以點浮球。"))
        }
    }
}

private struct Stamp: View {
    @State private var landed = false
    private let still = Skin.isCalm

    var body: some View {
        VStack(spacing: 2) {
            Image(systemName: "checkmark")
                .font(.system(size: 34, weight: .heavy))
            Text(t("會了"))
                .font(.system(size: 20, weight: .heavy))
        }
        .foregroundColor(.white)
        .frame(width: 118, height: 118)
        .background(Color(uiColor: Palette.palm), in: Circle())
        .rotationEffect(.degrees(-9))
        .scaleEffect(landed || still ? 1 : 1.9)
        .opacity(landed || still ? 1 : 0)
        .onAppear {
            withAnimation(still ? nil : .spring(response: 0.26, dampingFraction: 0.62)) { landed = true }
        }
        .allowsHitTesting(false)
        .accessibilityHidden(true)
    }
}

/// Lets SwiftUI place a view that belongs to the view controller.
private struct StageHolder: UIViewRepresentable {
    let stage: PracticeStage

    func makeUIView(context: Context) -> UIView {
        // A box of its own: turning the phone makes a new one, and taking the old one away must not take the stage along.
        let box = UIView()
        stage.frame = box.bounds
        stage.autoresizingMask = [.flexibleWidth, .flexibleHeight]
        box.addSubview(stage)
        return box
    }

    func updateUIView(_ box: UIView, context: Context) {}
}
