import Foundation

enum Credential: Equatable {
  case password(String)
  case token(String)
  case prompt

  var method: AuthMethod {
    switch self {
    case .password: return .password
    case .token: return .token
    case .prompt: return .prompt
    }
  }
}

/// (password, salt, iterations) → key
typealias KeyDeriver = @Sendable (String, String, Int) async -> Data?

/// Client side of guide section 3.2. Knows nothing about sockets or WebRTC.
@MainActor final class Handshake {
  enum Event {
    case send(PeerFromClient)
    case challenge(Challenge)
    case pending
    /// The password was right, and the host has proved that it knows it too; now it wants a code.
    case codeWanted(retry: Bool)
    case authenticated(AuthMethod, Permissions, [IceServer]?)
    /// After wrong-credentials another authenticate() on the same challenge is allowed.
    case failed(AuthFailReason, retryAfterMs: Double?)
    /// The other side is not who it should be. The session must be torn down.
    case untrusted(FailureCode)
  }
  private enum State { case new, hello, challenged, deriving, waiting, code, done, dead }

  private var state = State.new
  private var ctx: DeskCrypto.Context
  private var challenge: Challenge?
  private var key: Data?
  private var session: Data?
  private var attempt = 0
  private let clientName: String
  private let features: Set<Feature>
  private let derive: KeyDeriver
  private let emit: (Event) -> Void

  init(hostId: String, deviceId: String, clientName: String, features: Set<Feature>, derive: @escaping KeyDeriver,
       emit: @escaping (Event) -> Void) {
    ctx = .init(hostId: hostId, method: .prompt, clientNonce: DeskCrypto.randomToken(24), hostNonce: "", deviceId: deviceId)
    self.clientName = clientName
    self.features = features
    self.derive = derive
    self.emit = emit
  }

  var authenticated: Bool { state == .done }
  var readyForCredential: Bool { state == .challenged }
  var readyForCode: Bool { state == .code }

  func start() {
    state = .hello
    emit(.send(.hello(clientNonce: ctx.clientNonce, clientName: clientName, deviceId: ctx.deviceId, features: features)))
  }

  func authenticate(_ cred: Credential) {
    guard state == .challenged, let c = challenge else { return }
    // A token is tried even if not listed; a password or prompt must have been offered.
    if cred.method != .token, !c.methods.contains(cred.method) { return emit(.failed(.methodDisabled, retryAfterMs: nil)) }
    state = .deriving
    attempt += 1
    ctx.method = cred.method
    switch cred {
    case .prompt: sendAuth(nil)
    case .token(let token): sendAuth(DeskCrypto.fromBase64Url(token) ?? Data())
    case .password(let password):
      let current = attempt
      let derive = self.derive
      Task { @MainActor [weak self] in
        let key = await derive(password, c.salt, c.iterations)
        // A malformed salt leaves us here until the connection times out.
        guard let self, let key, current == self.attempt, self.state == .deriving else { return }
        self.sendAuth(key)
      }
    }
  }

  private func sendAuth(_ key: Data?) {
    self.key = key
    state = .waiting
    emit(.send(.auth(method: ctx.method, mac: key.map { DeskCrypto.clientProof($0, ctx) } ?? "")))
  }

  func submitCode(_ code: String) {
    guard state == .code, let session else { return }
    state = .waiting
    emit(.send(.code(mac: DeskCrypto.codeProof(session, code))))
  }

  func handle(_ msg: PeerFromHost) {
    switch msg {
    case .challenge(let c):
      guard state == .hello else { return }
      challenge = c
      ctx.hostNonce = c.hostNonce
      state = .challenged
      emit(.challenge(c))
    case .authPending:
      if state == .waiting { emit(.pending) }
    case let .authCode(mac, retry):
      // An impostor would only want to collect codes.
      guard state == .waiting, ctx.method == .password, prove(mac) else { return }
      state = .code
      emit(.codeWanted(retry: retry))
    case let .authOk(mac, permissions, ice):
      guard state == .waiting, ctx.method == .prompt || prove(mac) else { return }
      key = nil
      state = .done
      emit(.authenticated(ctx.method, permissions, ice))
    case let .authFail(reason, retry):
      guard state == .waiting else { return }
      key = nil
      session = nil
      state = .challenged
      emit(.failed(reason, retryAfterMs: retry))
    case .offer, .ice: break
    }
  }

  /// Checks that the host knows the key as well. Aborts when it does not.
  private func prove(_ mac: String) -> Bool {
    guard let key, DeskCrypto.safeEqual(mac, DeskCrypto.hostProof(key, ctx)) else {
      abort(.hostUnverified)
      return false
    }
    session = DeskCrypto.sessionKey(key, ctx)
    return true
  }

  /// True only for an offer that belongs to this authenticated session. Aborts on a bad MAC.
  func acceptOffer(sdp: String, mac: String) -> Bool {
    guard state == .done else { return false }
    if ctx.method == .prompt { return true }
    if let session, DeskCrypto.safeEqual(mac, DeskCrypto.sdpMac(session, .offer, sdp)) { return true }
    abort(.offerTampered)
    return false
  }

  func signAnswer(_ sdp: String) -> String { session.map { DeskCrypto.sdpMac($0, .answer, sdp) } ?? "" }

  func dispose() {
    state = .dead
    attempt += 1
    key = nil
    session = nil
  }

  private func abort(_ code: FailureCode) {
    dispose()
    emit(.untrusted(code))
  }
}
