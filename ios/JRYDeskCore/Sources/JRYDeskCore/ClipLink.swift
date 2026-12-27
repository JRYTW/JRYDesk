import Foundation

public struct ClipState: Equatable, Sendable {
  public enum Step: Sendable { case there, coming, ready, failed }
  public struct Offered: Equatable, Sendable {
    public var offer: Offer
    public var step: Step
    public var transfer: UInt32?
    /// What was fetched; private to the app.
    public var files: [URL]
    public init(offer: Offer, step: Step, transfer: UInt32? = nil, files: [URL] = []) {
      self.offer = offer
      self.step = step
      self.transfer = transfer
      self.files = files
    }
  }
  public struct Sending: Equatable, Sendable {
    public var name: String
    public var transfer: UInt32
    public init(name: String, transfer: UInt32) {
      self.name = name
      self.transfer = transfer
    }
  }
  /// What the PC has on its clipboard, when that is not text.
  public var offer: Offered?
  /// On its way to the clipboard of the PC.
  public var sending: Sending?
  public init(offer: Offered? = nil, sending: Sending? = nil) {
    self.offer = offer
    self.sending = sending
  }
}

@MainActor protocol ClipOwner: AnyObject {
  func clipSend(_ msg: ControlFromClient) -> Bool
  func clipChanged(_ state: ClipState)
  /// Pictures come without asking.
  var clipAuto: Bool { get }
  /// Something new was copied on the PC: it can be fetched, is here, or could not be fetched.
  func clipArrived(_ offer: ClipState.Offered)
  func printed(_ offer: Offer, _ files: [URL])
  func printGone(_ id: String)
}

/// Pictures and files between the clipboards, and documents that were printed on the PC.
@MainActor public final class ClipLink {
  static let doneMs = 20_000.0
  /// Printed documents come without asking, too.
  static let maxPrintBytes: Int64 = 200 * 1024 * 1024

  weak var owner: (any ClipOwner)?
  private let files: TransferCenter
  private let clock: any CoreScheduler
  private var state = ClipState() {
    didSet { if state != oldValue { owner?.clipChanged(state) } }
  }
  private var waiting: (id: String, answer: Answer<Bool>)?
  /// The PC offers a document again when the link comes back; one of them is enough.
  private var prints: Set<String> = []

  init(files: TransferCenter, clock: any CoreScheduler) {
    self.files = files
    self.clock = clock
  }

  // MARK: - from the PC

  func onOffer(_ offer: Offer) {
    if offer.kind == .print { return print(offer) }
    dropOffer()
    let there = ClipState.Offered(offer: offer, step: .there)
    state.offer = there
    if offer.kind == .image, offer.size <= Limits.autoClipBytes, owner?.clipAuto == true { fetch(limit: Limits.autoClipBytes) } else { owner?.clipArrived(there) }
  }

  func onGone(_ id: String) {
    owner?.printGone(id)
    // What is here already can still be used.
    if let offer = state.offer, offer.offer.id == id, offer.step != .ready { dropOffer() }
  }

  /// Something else is on the clipboard of the PC now, so there is nothing left to fetch.
  func dropOffer() {
    guard let offer = state.offer else { return }
    state.offer = nil
    if let transfer = offer.transfer { discard(transfer) }
  }

  public func fetch() { fetch(limit: nil) }

  private func fetch(limit: Int64?) {
    guard let offered = state.offer, offered.step == .there || offered.step == .failed else { return }
    let ticket = files.fetch(offered.offer, .clip, limit: limit)
    var coming = offered
    coming.step = .coming
    coming.transfer = ticket.id
    state.offer = coming
    Task { [weak self] in
      let saved = await ticket.result
      guard let self, self.state.offer == coming else { return }
      var next = saved == nil ? offered : coming
      next.step = saved == nil ? .failed : .ready
      next.files = saved ?? []
      self.state.offer = next
      self.owner?.clipArrived(next)
    }
  }

  private func print(_ offer: Offer) {
    guard prints.insert(offer.id).inserted else { return }
    let ticket = files.fetch(offer, .print, limit: Self.maxPrintBytes)
    Task { [weak self] in
      if let saved = await ticket.result { self?.owner?.printed(offer, saved) } else { self?.prints.remove(offer.id) }
    }
  }

  // MARK: - to the PC

  /// True once it is on the clipboard of the PC, nil when it was cancelled. A second call takes the place of the first.
  public func put(_ kind: OfferKind, name: String, _ items: [UploadItem]) async -> Bool? {
    cancel()
    let id = DeskCrypto.randomToken(12)
    let ticket = files.uploadClip(id, name: name, items)
    let mine = ClipState.Sending(name: name, transfer: ticket.id)
    state.sending = mine
    let sent = await ticket.result != nil
    var ok = false
    if sent, state.sending == mine { ok = await commit(id, kind) }
    guard state.sending == mine else { return nil }
    state.sending = nil
    files.dismiss(ticket.id)
    return ok
  }

  private func commit(_ id: String, _ kind: OfferKind) async -> Bool {
    let answer = Answer<Bool>()
    waiting = (id, answer)
    guard owner?.clipSend(.clipSet(id: id, kind: kind)) == true else { return false }
    let timer = clock.after(Self.doneMs) { answer.give(false) }
    defer { timer.cancel() }
    return await answer.get()
  }

  func onDone(_ id: String, _ ok: Bool) {
    if waiting?.id == id { waiting?.answer.give(ok) }
  }

  public func cancel() {
    guard let sending = state.sending else { return }
    state.sending = nil
    waiting?.answer.give(false)
    discard(sending.transfer)
  }

  /// The link is gone, and with it the clipboard as it was.
  func reset() {
    cancel()
    dropOffer()
  }

  private func discard(_ transfer: UInt32) {
    files.cancel(transfer)
    files.dismiss(transfer)
  }
}
