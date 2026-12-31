import SwiftUI

/// A UI test needs an app to belong to. This one is never opened.
@main
struct Stub: App {
    var body: some Scene { WindowGroup { Text("Stub") } }
}
