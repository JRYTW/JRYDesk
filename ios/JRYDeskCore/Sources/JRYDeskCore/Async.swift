import Foundation

/// Messages for one reader. What had arrived before it was closed is still read first.
@MainActor final class Inbox<Item: Sendable> {
  private var items: [Item] = []
  private var error: (any Error)?
  private var reader: CheckedContinuation<Void, Never>?

  func put(_ item: Item) {
    if error != nil { return }
    items.append(item)
    wake()
  }
  func close(_ error: any Error) {
    if self.error != nil { return }
    self.error = error
    wake()
  }
  private func wake() {
    reader?.resume()
    reader = nil
  }
  /// Everything that is there, at least one.
  func takeAll() async throws -> [Item] {
    while items.isEmpty {
      if let error { throw error }
      await withCheckedContinuation { reader = $0 }
    }
    defer { items = [] }
    return items
  }
  func take() async throws -> Item {
    var all = try await takeAll()
    let first = all.removeFirst()
    items = all + items
    return first
  }
}

/// A value that comes later, once.
@MainActor final class Answer<Value: Sendable> {
  private var value: Value?
  private var waiting: [CheckedContinuation<Value, Never>] = []

  func give(_ value: Value) {
    if self.value != nil { return }
    self.value = value
    for w in waiting { w.resume(returning: value) }
    waiting = []
  }
  func get() async -> Value {
    if let value { return value }
    return await withCheckedContinuation { waiting.append($0) }
  }
}
