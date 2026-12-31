import JRYDeskCore
import SwiftUI
import UIKit

/// Points on the screen for one point of a pad.
private func padScale(_ size: CGSize) -> CGFloat {
    min(1.6, min(size.width, size.height) / 400)
}

/// What is held down now, for drawing.
@MainActor
final class PadPlay: ObservableObject {
    @Published var down: [Int: CGPoint] = [:]
}

struct PadFace: View {
    let pad: Pad
    let scale: CGFloat
    var down = false
    var picked = false
    var knob = CGPoint.zero

    private var width: CGFloat { pad.size * scale }

    var body: some View {
        ZStack {
            if pad.kind == .look {
                RoundedRectangle(cornerRadius: width * 0.18, style: .continuous)
                    .strokeBorder(picked ? Color.pdSun : .white.opacity(0.5), style: StrokeStyle(lineWidth: picked ? 3 : 1.5, dash: [5, 5]))
                Image(systemName: "eye").font(.system(size: 20)).opacity(0.6)
            } else {
                Circle().fill(down ? Color.pdSun : Color(red: 0.08, green: 0.086, blue: 0.1).opacity(0.5))
                Circle().strokeBorder(picked ? Color.pdSun : .white.opacity(0.75), lineWidth: picked ? 3 : 1.5)
                inside
            }
        }
        .foregroundColor(down ? .pdOnSun : .white)
        .frame(width: width, height: width)
        .contentShape(Rectangle())
    }

    @ViewBuilder private var inside: some View {
        switch pad.kind {
        case .key:
            Text(Pads.name(pad.codes[0]))
                .font(.system(size: min(20, max(9, width * 0.3)), weight: .bold))
                .lineLimit(1)
                .minimumScaleFactor(0.6)
                .padding(3)
        case .mouse:
            // The system has no picture for the right button before iOS 17.
            VStack(spacing: 1) {
                Image(systemName: "computermouse").font(.system(size: width * 0.34))
                Text(pad.button == .left ? "L" : pad.button == .right ? "R" : "M").font(.system(size: max(9, width * 0.18), weight: .bold))
            }
        case .stick:
            ForEach(0..<4, id: \.self) { i in
                Text(Pads.name(pad.codes[i]))
                    .font(.system(size: 12, weight: .bold))
                    .offset(x: [0, -1, 0, 1][i] * width * 0.38, y: [-1, 0, 1, 0][i] * width * 0.38)
            }
            Circle().fill(.white.opacity(0.8))
                .frame(width: width * 0.38, height: width * 0.38)
                .offset(x: knob.x * width * 0.25, y: knob.y * width * 0.25)
        case .look:
            EmptyView()
        }
    }
}

/// Only draws; PadTouches has the fingers.
struct PadPictures: View {
    let set: PadSet
    @ObservedObject var play: PadPlay

    var body: some View {
        GeometryReader { room in
            ForEach(set.pads) { pad in
                PadFace(pad: pad, scale: padScale(room.size), down: play.down[pad.id] != nil && pad.kind != .stick, knob: play.down[pad.id] ?? .zero)
                    .opacity(set.opacity)
                    .position(x: room.size.width * pad.x, y: room.size.height * pad.y)
            }
        }
        .ignoresSafeArea()
        .accessibilityHidden(true)
    }
}

/// The fingers on the keys. Those beside them go to the picture below.
final class PadTouches: UIView {
    private let set: PadSet
    private let input: InputSender
    private let play: PadPlay
    var speed = 1.0
    private var fingers: [ObjectIdentifier: Pad] = [:]
    private var keys: Set<String> = []

    init(set: PadSet, input: InputSender, play: PadPlay) {
        self.set = set
        self.input = input
        self.play = play
        super.init(frame: .zero)
        isMultipleTouchEnabled = true
        backgroundColor = .clear
    }

    @available(*, unavailable)
    required init?(coder: NSCoder) {
        fatalError("not used")
    }

    /// Nothing may stay pressed on the computer when this goes away.
    func letGo() {
        for pad in set.pads where play.down[pad.id] != nil && (pad.kind == .key || pad.kind == .mouse) { press(pad, false) }
        for code in keys { input.key(code, down: false) }
        keys = []
        fingers = [:]
        play.down = [:]
    }

    private func half(_ pad: Pad) -> CGFloat { pad.size * padScale(bounds.size) / 2 }
    private func middle(_ pad: Pad) -> CGPoint { CGPoint(x: bounds.width * pad.x, y: bounds.height * pad.y) }

    private func pad(at point: CGPoint) -> Pad? {
        let hit = set.pads.filter { hypot(point.x - middle($0).x, point.y - middle($0).y) <= half($0) * ($0.kind == .look ? 1.2 : 1.1) }
        // The view area is large and lies below the others.
        return hit.last { $0.kind != .look } ?? hit.last
    }

    override func point(inside point: CGPoint, with event: UIEvent?) -> Bool {
        pad(at: point) != nil
    }

    private func press(_ pad: Pad, _ on: Bool) {
        if pad.kind == .mouse { input.button(pad.button, down: on) } else { input.key(pad.codes[0], down: on) }
    }

    private func steer(_ pad: Pad, _ x: Double, _ y: Double) {
        for (code, on) in zip(pad.codes, Pads.stick(x, y)) where keys.contains(code) != on {
            if on { keys.insert(code) } else { keys.remove(code) }
            input.key(code, down: on)
        }
    }

    private func push(_ pad: Pad, _ point: CGPoint) {
        let (dx, dy) = ((point.x - middle(pad).x) / half(pad), (point.y - middle(pad).y) / half(pad))
        let far = max(1, hypot(dx, dy))
        play.down[pad.id] = CGPoint(x: dx / far, y: dy / far)
        steer(pad, dx / far, dy / far)
    }

    override func touchesBegan(_ touches: Set<UITouch>, with event: UIEvent?) {
        for touch in touches {
            let point = touch.location(in: self)
            guard let pad = pad(at: point) else { continue }
            fingers[ObjectIdentifier(touch)] = pad
            switch pad.kind {
            case .stick: push(pad, point)
            case .look: break
            case .key, .mouse:
                let on = !(pad.hold && play.down[pad.id] != nil)
                play.down[pad.id] = on ? .zero : nil
                press(pad, on)
            }
        }
    }

    override func touchesMoved(_ touches: Set<UITouch>, with event: UIEvent?) {
        for touch in touches {
            guard let pad = fingers[ObjectIdentifier(touch)] else { continue }
            let (now, before) = (touch.location(in: self), touch.previousLocation(in: self))
            switch pad.kind {
            case .stick: push(pad, now)
            case .key: break
            // A finger on a mouse button aims too, as in any game for phones.
            case .look, .mouse: input.moveBy((now.x - before.x) * 2 * speed, (now.y - before.y) * 2 * speed, raw: true)
            }
        }
    }

    override func touchesEnded(_ touches: Set<UITouch>, with event: UIEvent?) { lift(touches) }
    override func touchesCancelled(_ touches: Set<UITouch>, with event: UIEvent?) { lift(touches) }

    private func lift(_ touches: Set<UITouch>) {
        for touch in touches {
            guard let pad = fingers.removeValue(forKey: ObjectIdentifier(touch)) else { continue }
            switch pad.kind {
            case .stick:
                play.down[pad.id] = nil
                steer(pad, 0, 0)
            case .look: break
            case .key, .mouse:
                guard !pad.hold, play.down[pad.id] != nil else { continue }
                play.down[pad.id] = nil
                press(pad, false)
            }
        }
    }
}

/// Which keys are on the screen.
struct PadsPage: View {
    @ObservedObject var model: AppModel
    let onEdit: (PadSet) -> Void
    let onDone: () -> Void

    private var host: String { model.state.hostId }

    var body: some View {
        let book = model.prefs.pads
        let used = book.usedWith(host)?.id
        VStack(spacing: 12) {
            ChoiceRow(title: t("不使用"), note: "", selected: used == nil) { use(nil) }
            ForEach(book.sets) { set in
                HStack(spacing: 4) {
                    ChoiceRow(title: set.name, note: "", selected: used == set.id) { use(set.id) }
                    IconButton(symbol: "pencil", label: t("編輯 {name}", ["name": set.name])) {
                        model.store.setPrefs { $0.pads.use(host, set.id) }
                        onEdit(set)
                    }
                }
            }
            if book.sets.count < Pads.maxSets {
                Button(t("新增一組"), action: add)
                    .buttonStyle(PaperButtonStyle())
            }
        }
    }

    private func use(_ id: Int?) {
        model.store.setPrefs { $0.pads.use(host, id) }
        onDone()
    }

    private func add() {
        let book = model.prefs.pads
        let set = Pads.starter(book.nextId, t("按鍵 {n}", ["n": book.nextId]))
        model.store.setPrefs {
            $0.pads.save(set)
            $0.pads.use(host, set.id)
        }
        onEdit(set)
    }
}

/// Moves the keys around, and says what they are.
struct PadEditor: View {
    let model: AppModel
    let start: PadSet
    let onClose: () -> Void
    @State private var draft: PadSet
    @State private var picked: Int?
    @State private var from: CGPoint?
    @State private var choosing = false
    @State private var asking = false

    init(model: AppModel, start: PadSet, onClose: @escaping () -> Void) {
        self.model = model
        self.start = start
        self.onClose = onClose
        _draft = State(initialValue: start)
    }

    private var index: Int? { draft.pads.firstIndex { $0.id == picked } }

    var body: some View {
        ZStack(alignment: .top) {
            GeometryReader { room in
                Color.black.opacity(0.35)
                    .contentShape(Rectangle())
                    .onTapGesture { picked = nil }
                ForEach(draft.pads) { pad in
                    PadFace(pad: pad, scale: padScale(room.size), picked: pad.id == picked)
                        .opacity(max(0.7, draft.opacity))
                        .position(x: room.size.width * pad.x, y: room.size.height * pad.y)
                        .gesture(drag(pad, in: room.size))
                }
            }
            .ignoresSafeArea()
            bar
                .padding(8)
        }
        .environment(\.colorScheme, .dark)
        .dynamicTypeSize(...DynamicTypeSize.xLarge)
        .skinned()
        .sheet(isPresented: $choosing) { keys }
    }

    private func drag(_ pad: Pad, in room: CGSize) -> some Gesture {
        DragGesture(minimumDistance: 0, coordinateSpace: .global)
            .onChanged { move in
                guard let i = draft.pads.firstIndex(where: { $0.id == pad.id }) else { return }
                let origin = from ?? CGPoint(x: draft.pads[i].x, y: draft.pads[i].y)
                from = origin
                picked = pad.id
                draft.pads[i].x = min(1, max(0, origin.x + move.translation.width / room.width))
                draft.pads[i].y = min(1, max(0, origin.y + move.translation.height / room.height))
            }
            .onEnded { _ in from = nil }
    }

    private var bar: some View {
        Flow(spacing: 8, lineSpacing: 4, alignment: .center) {
            if let i = index {
                chosen(i)
            } else {
                if draft.pads.count < Pads.maxPads {
                    ForEach([PadKind.key, .stick, .look, .mouse], id: \.self) { kind in
                        small("+ " + name(kind)) {
                            let pad = Pad(draft.nextId, kind, 0.5, 0.45)
                            draft.pads.append(pad)
                            picked = pad.id
                        }
                    }
                }
                TextField(t("名稱"), text: Binding(get: { draft.name }, set: { draft.name = String($0.prefix(Pads.maxName)) }))
                    .padding(.horizontal, 12)
                    .frame(width: 130, height: 44)
                    .background(Color.pdRaise, in: RoundedRectangle(cornerRadius: 10, style: .continuous))
                Slider(value: $draft.opacity, in: 0.2...1)
                    .frame(width: 110)
                    .accessibilityLabel(t("不透明度"))
                IconButton(symbol: "trash", label: asking ? t("再按一次刪除") : t("刪除這一組"), tint: asking ? .pdDanger : .pdInk, action: remove)
            }
            Button(t("完成"), action: done)
                .buttonStyle(PaperButtonStyle(kind: .go, wide: false))
                .accessibilityIdentifier("pads-done")
        }
        .padding(.horizontal, 10)
        .padding(.vertical, 6)
        .foregroundColor(.pdInk)
        .tint(.pdAccent)
        .paper(radius: 16, lift: 1.2)
    }

    @ViewBuilder private func chosen(_ i: Int) -> some View {
        let pad = draft.pads[i]
        switch pad.kind {
        case .stick:
            small(pad.codes.map(Pads.name).joined(separator: " ")) { draft.pads[i].codes = pad.codes == Pads.wasd ? Pads.arrows : Pads.wasd }
        case .mouse:
            small(pad.button == .left ? t("左鍵") : pad.button == .right ? t("右鍵") : t("中鍵")) {
                draft.pads[i].button = pad.button == .left ? .right : pad.button == .right ? .middle : .left
            }
        case .key:
            small(Pads.name(pad.codes[0])) { choosing = true }
        case .look:
            EmptyView()
        }
        if pad.kind == .key || pad.kind == .mouse {
            small(t("按住"), on: pad.hold) { draft.pads[i].hold.toggle() }
        }
        Slider(value: Binding(get: { pad.size }, set: { size in if draft.pads.indices.contains(i) { draft.pads[i].size = size } }), in: Pads.sizes)
            .frame(width: 130)
            .accessibilityLabel(t("大小"))
        IconButton(symbol: "trash", label: t("刪除"), tint: .pdInk) {
            picked = nil
            draft.pads.removeAll { $0.id == pad.id }
        }
    }

    private var keys: some View {
        NavigationStack {
            ScrollView {
                LazyVGrid(columns: [GridItem(.adaptive(minimum: 58), spacing: 8)], spacing: 8) {
                    ForEach(Pads.codes, id: \.self) { code in
                        small(Pads.name(code), on: index.map { draft.pads[$0].codes.first == code } ?? false, wide: true) {
                            if let i = index { draft.pads[i].codes = [code] }
                            choosing = false
                        }
                    }
                }
                .padding(18)
            }
            .background(Color.pdBackground.ignoresSafeArea())
            .navigationTitle(t("選擇按鍵"))
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .navigationBarTrailing) { Button(t("取消")) { choosing = false } }
            }
        }
        .skinned()
    }

    private func name(_ kind: PadKind) -> String {
        switch kind {
        case .key: return t("按鍵")
        case .stick: return t("搖桿")
        case .look: return t("視角")
        case .mouse: return t("滑鼠")
        }
    }

    private func small(_ title: String, on: Bool = false, wide: Bool = false, _ run: @escaping () -> Void) -> some View {
        Button(action: run) {
            Text(title)
                .font(.subheadline.weight(.semibold))
                .lineLimit(1)
                .minimumScaleFactor(0.7)
                .padding(.horizontal, wide ? 4 : 12)
                .frame(minWidth: 44, maxWidth: wide ? .infinity : nil, minHeight: 44)
                .foregroundColor(on ? .pdOnAccent : .pdInk)
                .background(on ? Color.pdAccent : .pdRaise, in: RoundedRectangle(cornerRadius: 10, style: .continuous))
                .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .accessibilityAddTraits(on ? .isSelected : [])
    }

    private func done() {
        var saved = draft
        saved.name = draft.name.trimmingCharacters(in: .whitespaces)
        if saved.name.isEmpty { saved.name = start.name }
        model.store.setPrefs { $0.pads.save(saved) }
        onClose()
    }

    private func remove() {
        guard asking else {
            asking = true
            DispatchQueue.main.asyncAfter(deadline: .now() + 3) { asking = false }
            return
        }
        model.store.setPrefs { $0.pads.drop(draft.id) }
        onClose()
    }
}
