import JRYDeskCore
import SwiftUI
import UIKit

typealias FlowController = UIHostingController<FlowView>

/// Everything before and after the remote screen.
struct FlowView: View {
    @ObservedObject var model: AppModel
    // Kept here so that a failed attempt does not empty the form.
    @State private var form = ConnectForm()

    var body: some View {
        ZStack {
            Color.pdBackground.ignoresSafeArea()
            if model.state.phase == .idle {
                HomeView(model: model, form: $form)
            } else {
                ConnectView(model: model)
            }
        }
        .overlay(alignment: .top) {
            ToastStack(toasts: model.state.toasts, moving: model.files.moving, model: model)
                .padding(.top, 10)
                .padding(.horizontal, 10)
        }
        .skinned()
    }
}
