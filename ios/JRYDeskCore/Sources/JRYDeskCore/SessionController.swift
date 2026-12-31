import Foundation

public enum Phase: String, Sendable {
  case idle, connecting
  /// Password form.
  case auth
  case verifying
  /// Form for the code of the authenticator app.
  case code
  /// Magic packets are on their way, trying until it answers.
  case waking
  /// Someone must press Accept on the PC.
  case pending
  /// Authenticated, waiting for the picture.
  case starting
  case connected, reconnecting, ended
}

public struct ChatItem: Equatable, Identifiable, Sendable {
  public var id: Int
  public var mine: Bool
  public var text: String
  public var at: Double
  public init(id: Int, mine: Bool, text: String, at: Double) {
    self.id = id
    self.mine = mine
    self.text = text
    self.at = at
  }
}

public struct ToastAction: Sendable {
  public var label: String
  public var run: @MainActor @Sendable () -> Void
  public init(_ label: String, _ run: @escaping @MainActor @Sendable () -> Void) {
    self.label = label
    self.run = run
  }
}

public struct Toast: Equatable, Identifiable, Sendable {
  public var id: Int
  public var text: String
  /// Offers to copy this text.
  public var copy: String?
  public var actions: [ToastAction]
  /// Until the user closes it.
  public var stay: Bool
  /// Takes the place of the last one with this key.
  public var key: String?
  public init(id: Int, text: String, copy: String? = nil, actions: [ToastAction] = [], stay: Bool = false, key: String? = nil) {
    self.id = id
    self.text = text
    self.copy = copy
    self.actions = actions
    self.stay = stay
    self.key = key
  }
  /// Nothing about a toast ever changes.
  public static func == (a: Toast, b: Toast) -> Bool { a.id == b.id }
}

public struct ClipboardItem: Equatable, Sendable {
  public var text: String
  public var at: Double
  public init(text: String, at: Double) {
    self.text = text
    self.at = at
  }
}

public struct RemoteCursor: Equatable, Sendable {
  public var x, y: Double
  /// False while the cursor is on another display.
  public var inside: Bool
  public init(x: Double, y: Double, inside: Bool) {
    self.x = x
    self.y = y
    self.inside = inside
  }
}

/// What the screen shows when it is not the desktop. `service`: it can be seen and used from here.
public struct DeskState: Equatable, Sendable {
  public var place: DeskPlace
  public var service: Bool
  public init(place: DeskPlace = .user, service: Bool = false) {
    self.place = place
    self.service = service
  }
}

public struct SessionState: Equatable, Sendable {
  public var phase = Phase.idle
  public var server: ServerAddress?
  public var hostId = ""
  public var hostName = ""
  public var methods: [AuthMethod] = []
  public var error: FailureCode?
  /// Epoch ms until which the host refuses passwords.
  public var lockedUntil = 0.0
  /// Epoch ms until which the host shows no further accept dialog.
  public var promptBlockedUntil = 0.0
  /// False when nothing proved the identity of the host (prompt login).
  public var verified = false
  public var permissions = Permissions.none
  public var displays: [DisplayInfo] = []
  public var activeDisplayId = ""
  public var quality = QualityPreset.balanced
  public var audio = false
  public var unstable = false
  public var rttMs: Double?
  public var chat: [ChatItem] = []
  public var unread = 0
  public var clipboard: ClipboardItem?
  public var toasts: [Toast] = []
  public var cursor: RemoteCursor?
  /// What both sides can do beyond 2.0.
  public var features: Set<Feature> = []
  /// Everyone at this PC, with this device.
  public var people: [Person] = []
  /// This device among them.
  public var you = ""
  public var desk = DeskState()
  /// The screen of the PC is black for the people in front of it.
  public var privacy = false
  public var clip = ClipState()
  /// Epoch ms at which the recording began.
  public var recordingSince: Double?
  /// Windows has just been signed in to: the connection moves to the desktop of the user.
  public var handoff = false
  /// Epoch ms until which a sleeping PC gets the chance to answer.
  public var wakeUntil = 0.0
  /// Epoch ms at which a free connection ends; nil: it does not.
  public var limitUntil: Double?
  public init() {}
  public var activeDisplay: DisplayInfo? { displays.first { $0.id == activeDisplayId } }
  /// Both sides have the feature, and the PC lets this device use it.
  public func can(_ feature: Feature, _ permission: KeyPath<Permissions, Bool>? = nil) -> Bool {
    features.contains(feature) && (permission.map { permissions[keyPath: $0] } ?? true)
  }
}

@MainActor public protocol Recording: AnyObject {
  /// Returns when everything has been written. Throws when nothing playable came of it.
  func stop() async throws
}

/// What the app adds to a session.
@MainActor public protocol SessionPlatform: AnyObject {
  /// Records what `peer` receives. `failed` may be called later, when it cannot go on.
  func record(_ peer: any PeerLink, width: Int, height: Int, sound: Bool, failed: @escaping @MainActor () -> Void) async throws -> any Recording
  /// Something was copied on the PC: it can be fetched, is here, or could not be fetched.
  func clipArrived(_ offer: ClipState.Offered)
  func printArrived(_ offer: Offer, _ files: [URL])
}

/// The one session of this app: login, tokens, reconnecting, and everything the screens show.
@MainActor public final class SessionController {
  static let backoffMs: [Double] = [400, 1500, 3000, 6000, 10_000, 15_000]
  static let rateLimitWaitMs = 20_000.0
  /// The server allows 20 connects a minute per address, which other devices may share.
  static let maxAttemptsPerMinute = 10
  /// Resume tokens live for ten minutes after a drop.
  static let reconnectWindowMs = 10 * 60_000.0
  /// Each may hold the only copy of a printed document, so there is room for many.
  static let maxWaitingToasts = 30
  static let pingMs = 3000.0
  static let watchMs = 1000.0
  static let resumeProbeMs = 2500.0
  static let trustReplyMs = 5000.0
  static let wakeMs = 90_000.0
  static let doorRestMs = 5 * 60_000.0
  static let wakeEveryMs = 3000.0
  static let maxWakeAttemptsPerMinute = 18
  /// The time left of a free connection is mentioned when it falls to these.
  static let limitNoticesMs = [5 * 60_000.0, 60_000.0]
  /// Features this client has.
  public static let offered = Set(Feature.allCases)
  /// Key of the toast about a printed document.
  public static func printKey(_ id: String) -> String { "print \(id)" }

  /// Failures that a later attempt may get past.
  private static let transient: Set<FailureCode> = [
    .signalHostOffline, .signalHostBusy, .signalRateLimited, .serverUnreachable, .signalLost, .noResponse,
    .webrtcFailed, .connectionLost, .endHostLeft, .endTimeout, .endError, .endClientLeft, .authTimeout,
    .byeHandoff,
  ]
  /// What a PC that is still starting looks like from here.
  private static let asleep: Set<FailureCode> = [.signalHostOffline, .signalRateLimited, .serverUnreachable, .signalLost, .noResponse]

  private let store: Store
  private let links: any LinkFactory
  private let clientName: String
  private let clock: any CoreScheduler
  var derive: KeyDeriver = { await DeskCrypto.deriveKeyInBackground(password: $0, salt: $1, iterations: $2) }

  var ownNetworks: () -> [Waker.Network] = {
    #if canImport(Darwin)
    return Waker.networks()
    #else
    return []
    #endif
  }
  private var noDoorUntil = 0.0

  /// Magic packets from this phone.
  var wakeNearby: (WakeInfo, ServerAddress) async -> Void = { wake, server in
    #if canImport(Darwin)
    await Task.detached { Waker.send(wake, server: server) }.value
    #endif
  }

  public weak var platform: (any SessionPlatform)?
  /// The badge of this device with that server; see AccountCenter.
  public var badge: (ServerAddress) -> String? = { _ in nil }
  /// What lets this device through to the computers of that server.
  public var pass: (ServerAddress) -> String? = { _ in nil }
  public private(set) var state = SessionState()
  public var onChange: ((SessionState) -> Void)?
  /// Host cursor, many times a second. `state.cursor` follows it without calling onChange.
  public var onCursor: ((RemoteCursor) -> Void)?
  /// Takes a text that was copied on the PC, if both clipboards are to be equal.
  public var onClipboard: ((String) -> Void)?
  public let input: InputSender
  public let transfers: TransferCenter
  public let tunnel: TunnelClient
  public let clip: ClipLink

  private var conn: HostConnection?
  /// Waits for the challenge; dropped as soon as it has been used.
  private var credential: Credential?
  private var usedToken: TokenKind?
  private var trustWanted = false
  private var trustAskedAt = -Double.infinity
  private var wantedDisplay: String?
  private var wantedQuality: QualityPreset?

  private var hidden = false
  private var lostAt = 0.0
  private var attempt = 0
  private var attempts: [Double] = []
  private var retryTimer: (any ScheduledJob)?
  private var pingTimer: (any ScheduledJob)?
  private var watchTimer: (any ScheduledJob)?
  private var slow = SlowWatch()
  private var limitTimer: (any ScheduledJob)?
  private var limitsNoted: Set<Double> = []
  private var shownBadge: String?
  private var probeTimer: (any ScheduledJob)?
  private var pings: [Double: Double] = [:]
  private var nextId = 1
  private var chatOpen = false
  private var recording: (any Recording)?
  /// A recorder is being made.
  private var preparing = false
  private var wakeSocket: (any SignalSocket)?

  /// `transfers` and `scheduler` are for tests.
  public convenience init(store: Store, links: any LinkFactory, clientName: String, transfers: TransferCenter? = nil,
                          scheduler: (any CoreScheduler)? = nil) {
    #if canImport(Network)
    self.init(store: store, links: links, clientName: clientName, transfers: transfers, scheduler: scheduler, ports: NetworkPorts())
    #else
    self.init(store: store, links: links, clientName: clientName, transfers: transfers, scheduler: scheduler, ports: nil)
    #endif
  }
  init(store: Store, links: any LinkFactory, clientName: String, transfers: TransferCenter?, scheduler: (any CoreScheduler)?, ports: (any LocalPorts)?) {
    self.store = store
    self.links = links
    self.clientName = clientName.prefixUTF16(64)
    clock = scheduler ?? SystemScheduler()
    self.transfers = transfers ?? TransferCenter(scheduler: clock)
    tunnel = TunnelClient(store: store, clock: clock, ports: ports)
    clip = ClipLink(files: self.transfers, clock: clock)
    let link = ConnectionBox()
    box = link
    input = InputSender(transmit: { link.conn?.sendInput($0) }, congested: { link.conn?.inputCongested ?? false })
    input.enabled = false
    clip.owner = self
  }

  /// Lets the input sender reach the current connection without keeping the controller alive.
  private final class ConnectionBox { weak var conn: HostConnection? }
  private let box: ConnectionBox

  private func setConnection(_ c: HostConnection?) {
    conn = c
    box.conn = c
  }

  private func update(_ change: (inout SessionState) -> Void) {
    var s = state
    change(&s)
    if s == state { return }
    state = s
    onChange?(s)
  }

  // MARK: - login

  public func connect(server: ServerAddress, hostId: String, password: String?) {
    begin(server, hostId)
    if let password, !password.isEmpty { credential = .password(password) } else { credential = pickToken() }
    open()
  }

  private func begin(_ server: ServerAddress, _ hostId: String) {
    let hostId = HostID.normalize(hostId) ?? hostId
    // Transfers wait for the same computer, and for no other.
    let again = state.hostId == hostId && state.server == server
    leave()
    trustWanted = false
    wantedDisplay = nil
    wantedQuality = nil
    limitsNoted = []
    if !again { transfers.reset() }
    let known = store.host(hostId)
    update { s in
      let toasts = s.toasts
      s = SessionState()
      s.toasts = toasts
      s.server = server
      s.hostId = hostId
      s.phase = .connecting
      s.hostName = known?.displayName ?? ""
    }
    usedToken = nil
  }

  /// After a failure: the same computer again, with the credential if it was never used.
  public func retry() {
    guard let server = state.server else { return }
    var password: String?
    if case .password(let p)? = credential { password = p }
    connect(server: server, hostId: state.hostId, password: password)
  }

  public func submitPassword(_ password: String, trust: Bool) {
    trustWanted = trust
    login(.password(password))
  }

  public func submitCode(_ code: String) {
    guard let conn, conn.readyForCode else { return showForm(.authTimeout) }
    update { s in
      s.phase = .verifying
      s.error = nil
    }
    conn.submitCode(code)
  }

  public func requestAccept() {
    trustWanted = false
    login(.prompt)
  }

  private func login(_ cred: Credential) {
    guard state.server != nil else { return }
    usedToken = nil
    update { $0.error = nil }
    if conn?.readyForCredential == true { return useCredential(cred) }
    credential = cred
    update { $0.phase = .connecting }
    open()
  }

  /// Back to the home screen, ending the session for good.
  public func disconnect() {
    let hostId = state.hostId
    leave()
    if !hostId.isEmpty { store.setToken(.resume, hostId, nil) }
    transfers.reset()
    update { s in
      let toasts = s.toasts.filter(\.stay)
      s = SessionState()
      s.toasts = toasts
    }
  }

  private func leave() {
    retryTimer?.cancel()
    closeWakeSocket()
    credential = nil
    input.releaseAll()
    dropConnection()
  }

  private func dropConnection(intended: Bool = true) {
    stopRecording()
    clip.reset()
    // The next welcome says it anew.
    tunnel.allow(false)
    tunnel.detach()
    pingTimer?.cancel()
    watchTimer?.cancel()
    probeTimer?.cancel()
    limitTimer?.cancel()
    pings.removeAll()
    state.cursor = nil
    state.limitUntil = nil
    let old = conn
    setConnection(nil)
    old?.close(intended ? .clientLeft : .error, sayBye: intended)
    input.enabled = false
    input.forget()
    transfers.detach()
  }

  private func pickToken() -> Credential? {
    for kind in [TokenKind.resume, .trusted] {
      guard let t = store.token(kind, state.hostId) else { continue }
      if let end = t.expiresAt, end < clock.now {
        store.setToken(kind, state.hostId, nil)
        continue
      }
      usedToken = kind
      return .token(t.token)
    }
    usedToken = nil
    return nil
  }

  private func open() {
    guard let server = state.server else { return }
    dropConnection(intended: state.phase != .reconnecting)
    attempts.append(clock.now)
    let c = HostConnection(hostId: state.hostId, deviceId: store.deviceId, clientName: clientName, features: Self.offered, url: server.webSocketURL,
                           pass: pass(server), door: door(to: state.hostId), links: links, clock: clock, derive: derive)
    c.onEvent = { [weak self, weak c] e in
      guard let self, let c, self.conn === c else { return }
      self.onEvent(e)
    }
    setConnection(c)
    c.start()
  }

  /// One that just failed gets a rest: the way through the server works everywhere.
  private func door(to id: String) -> Door? {
    if clock.now < noDoorUntil { return nil }
    return store.lan(id)?.door(ownNetworks())
  }

  private func onEvent(_ e: HostConnection.Event) {
    switch e {
    case .challenge(let c): onChallenge(c)
    case .pending: update { $0.phase = .pending }
    case .codeWanted(let retry):
      update { s in
        s.phase = .code
        s.error = retry ? .wrongCode : nil
      }
    case let .authenticated(method, permissions): onAuthenticated(method, permissions)
    case let .authFailed(reason, retry): onAuthFailed(reason, retry)
    case .control(let msg): onControl(msg)
    case .fileChannel(let ch): transfers.attach(ch)
    case .tunnelChannel(let ch): tunnel.attach(ch)
    case .unstable(let v): update { $0.unstable = v }
    case .doorMissed: noDoorUntil = clock.now + Self.doorRestMs
    case .closed(let code):
      if conn?.direct == true, code == .webrtcFailed || code == .noResponse { noDoorUntil = clock.now + Self.doorRestMs }
      onClosed(code)
    }
  }

  private func useCredential(_ cred: Credential) {
    if state.phase != .reconnecting { update { $0.phase = .verifying } }
    conn?.authenticate(cred)
  }

  private func onChallenge(_ c: Challenge) {
    update { s in
      s.methods = c.methods
      if s.hostName.isEmpty { s.hostName = c.hostName }
    }
    let cred = credential
    credential = nil
    if let cred { useCredential(cred) } else { showForm(nil) }
  }

  private func showForm(_ error: FailureCode?) {
    retryTimer?.cancel()
    update { s in
      s.phase = .auth
      s.error = error
      s.wakeUntil = 0
    }
  }

  private func onAuthenticated(_ method: AuthMethod, _ permissions: Permissions) {
    let hostId = state.hostId
    let byToken = method == .token && usedToken.flatMap { store.token($0, hostId) }?.verified == true
    update { s in
      s.verified = method == .password || byToken
      s.permissions = permissions
      s.error = nil
      s.lockedUntil = 0
      if s.phase != .reconnecting { s.phase = .starting }
    }
    store.touchHost(hostId, name: store.host(hostId)?.name ?? state.hostName, server: state.server)
  }

  private func onAuthFailed(_ reason: AuthFailReason, _ retryAfterMs: Double?) {
    if reason == .wrongCredentials, let kind = usedToken {
      store.setToken(kind, state.hostId, nil)
      if let next = pickToken() { useCredential(next) } else { showForm(.tokenRejected) }
      return
    }
    if reason == .wrongCredentials { return showForm(.authWrongCredentials) }
    let phase = state.phase
    dropConnection(intended: false)
    if reason == .timeout, phase == .reconnecting { return scheduleRetry(.authTimeout) }
    let now = clock.now
    update { s in
      if reason == .locked { s.lockedUntil = now + (retryAfterMs ?? 60_000) }
      if reason == .denied, let ms = retryAfterMs, ms > 0 { s.promptBlockedUntil = now + ms }
    }
    showForm(FailureCode(reason))
  }

  private func onClosed(_ code: FailureCode) {
    let phase = state.phase
    dropConnection(intended: false)
    // The host stopped waiting while the password was being typed; submitting opens a new connection.
    if phase == .auth { return }
    if phase == .code { return showForm(.authTimeout) }
    let asleep = Self.asleep.contains(code)
    if asleep, clock.now < state.wakeUntil {
      update { $0.phase = .waking }
      return retryIn(Self.wakeEveryMs)
    }
    let running = phase == .connected || phase == .reconnecting
    if running, Self.transient.contains(code) { return scheduleRetry(code) }
    if running { store.setToken(.resume, state.hostId, nil) }
    end(asleep && state.wakeUntil > 0 ? .wakeFailed : code)
  }

  private func end(_ code: FailureCode) {
    update { s in
      s.phase = .ended
      s.error = code
      s.wakeUntil = 0
    }
  }

  // MARK: - waking

  /// Asks for magic packets, here and from its neighbours, and tries to connect until it answers.
  public func wake(server: ServerAddress, hostId: String) {
    begin(server, hostId)
    guard let wake = store.host(state.hostId)?.wake else { return end(.wakeFailed) }
    let until = clock.now + Self.wakeMs
    update { s in
      s.phase = .waking
      s.wakeUntil = until
    }
    Task { await wakeNearby(wake, server) }
    askNeighbours(server, wake)
    retryIn(Self.wakeEveryMs)
  }

  private func askNeighbours(_ server: ServerAddress, _ wake: WakeInfo) {
    let socket = links.makeSocket(url: server.webSocketURL)
    wakeSocket = socket
    let hostId = state.hostId, pass = pass(server)
    socket.onOpen = { [weak socket] in socket?.send(ToServer.clientWake(v: Limits.protocolVersion, hostId: hostId, key: wake.key, pass: pass).encode()) }
    socket.onText = { [weak self] text in
      // Without a helper, the packets of this phone may still do it.
      switch FromServer.parse(text) {
      case .clientWoken?, .error?: self?.closeWakeSocket()
      default: break
      }
    }
    socket.open()
  }

  private func closeWakeSocket() {
    guard let socket = wakeSocket else { return }
    wakeSocket = nil
    socket.onOpen = nil
    socket.onText = nil
    socket.close()
  }

  // MARK: - reconnecting

  private func scheduleRetry(_ code: FailureCode) {
    let now = clock.now
    if state.phase != .reconnecting {
      lostAt = now
      attempt = 0
      update { s in
        s.phase = .reconnecting
        s.unstable = false
        s.rttMs = nil
        s.handoff = code == .byeHandoff
        s.people = []
        s.desk = DeskState()
      }
    }
    if now - lostAt > Self.reconnectWindowMs { return end(.connectionLost) }
    let backoff = Self.backoffMs[min(attempt, Self.backoffMs.count - 1)]
    attempt += 1
    retryIn(code == .signalRateLimited ? Self.rateLimitWaitMs : code == .byeHandoff ? 0 : backoff)
  }

  private func retryIn(_ ms: Double) {
    retryTimer?.cancel()
    let now = clock.now
    attempts.removeAll { now - $0 >= 60_000 }
    let most = state.phase == .waking ? Self.maxWakeAttemptsPerMinute : Self.maxAttemptsPerMinute
    var wait = ms
    if attempts.count >= most { wait = max(ms, attempts[attempts.count - most] + 60_000 - now) }
    retryTimer = clock.after(wait) { [weak self] in
      // In the background nothing would survive anyway; willEnterForeground() carries on.
      guard let self, self.state.phase == .reconnecting || self.state.phase == .waking, self.conn == nil, !self.hidden else { return }
      self.credential = self.pickToken()
      if self.credential != nil || self.state.phase == .waking { self.open() } else { self.showForm(.tokenRejected) }
    }
  }

  /// While reconnecting or waking: try now instead of waiting. After the end: the same as retry().
  public func retryNow() {
    if state.phase == .reconnecting || state.phase == .waking { if conn == nil { retryIn(0) } }
    else if state.phase == .ended { retry() }
  }

  public func willEnterForeground() {
    hidden = false
    noteLimit()
    tunnel.willEnterForeground()
    if state.phase == .reconnecting || state.phase == .waking {
      attempt = 0
      return retryNow()
    }
    guard state.phase == .connected, let c = conn else { return }
    if !c.alive { return onClosed(.connectionLost) }
    // Timers stood still in the background, so earlier unanswered pings say nothing.
    pings.removeAll()
    probeTimer?.cancel()
    let probe = ping()
    // Only this one counts: the next of the heartbeat may just be on its way.
    probeTimer = clock.after(Self.resumeProbeMs) { [weak self] in
      if let self, self.pings[probe] != nil { self.onClosed(.connectionLost) }
    }
  }

  public func didEnterBackground() {
    hidden = true
    input.releaseAll()
  }

  @discardableResult private func ping() -> Double {
    let id = Double(nextId)
    nextId += 1
    if conn?.sendControl(.ping(id: id)) == true { pings[id] = clock.uptime }
    return id
  }

  private func heartbeat() {
    pingTimer = clock.after(Self.pingMs) { [weak self] in self?.heartbeat() }
    if hidden { return }
    if pings.count >= 3 { onClosed(.connectionLost) } else { ping() }
  }

  private func watchPictures() {
    watchTimer = clock.after(Self.watchMs) { [weak self] in self?.watchPictures() }
    guard !hidden, let c = conn else { return }
    Task { [weak self] in
      let stats = await c.peer?.stats()
      guard let self, self.conn === c, let fps = self.slow.add(stats) else { return }
      c.sendControl(.behind(fps: fps))
    }
  }

  // MARK: - messages

  private func onControl(_ msg: ControlFromHost) {
    switch msg {
    case let .welcome(name, permissions, displays, active, quality, features):
      onWelcome(name, permissions, displays, active, quality, features ?? [])
    case let .displays(list, active):
      update { s in
        s.displays = list
        s.activeDisplayId = active
      }
    case .permissions(let p): onPermissions(p)
    case .quality(let q): update { $0.quality = q }
    case let .cursor(x, y, inside):
      let c = RemoteCursor(x: x, y: y, inside: inside)
      state.cursor = c
      onCursor?(c)
    case .clipboard(let text):
      if text.isEmpty { break }
      clip.dropOffer()
      let now = clock.now
      update { $0.clipboard = ClipboardItem(text: text, at: now) }
      if let onClipboard, store.prefs.autoPictures { onClipboard(text) } else { toast(t("電腦剪貼簿有新內容"), copy: text) }
    case let .chat(text, at):
      addChat(mine: false, text, at)
      // In a group the text begins with the name of the sender already.
      if !chatOpen { toast("\(state.hostName)：\(text.prefixUTF16(80))") }
    case let .token(token, expiresAt, persistent): onToken(token, expiresAt, persistent)
    case .pong(let id):
      guard let sent = pings[id] else { break }
      pings.removeAll()
      let rtt = clock.uptime - sent
      update { $0.rttMs = rtt }
    case .notice(.permissionDenied, _) where clock.now - trustAskedAt < Self.trustReplyMs:
      trustAskedAt = -.infinity
      toast(t("無法信任這台裝置（PD-701）"))
    case let .notice(.permissionDenied, detail):
      // detail is either a permission key or a sentence meant for the user.
      let detail = detail ?? ""
      toast(detail.isEmpty || Permissions.all.json.asObject?[detail] != nil ? t("沒有這項權限（PD-702）") : detail)
    case let .notice(.actionFailed, detail):
      let detail = detail ?? ""
      toast(detail.isEmpty ? t("無法完成（PD-703）") : detail)
    case let .people(you, list): onPeople(you, list)
    case let .desk(place, service): update { $0.desk = DeskState(place: place, service: service) }
    case .privacy(let on): update { $0.privacy = on }
    case .offer(let offer): clip.onOffer(offer)
    case .offerGone(let id): clip.onGone(id)
    case let .clipDone(id, ok): clip.onDone(id, ok)
    case .lan(let lan): store.setLan(state.hostId, lan)
    case .wake(let wake): store.setWake(state.hostId, wake)
    case .wallpaper(let image): store.setCover(state.hostId, image)
    case .presence(let key): store.setPresence(state.hostId, key)
    case .limit(let left): onLimit(left)
    case .bye: break
    }
  }

  // MARK: - time limit

  /// Lifts the limit of the free plan, or not: that is up to the computer. Also when the plan has changed meanwhile.
  public func showBadge() {
    guard state.phase == .connected, state.can(.limit), let server = state.server, let badge = badge(server), badge != shownBadge else { return }
    if conn?.sendControl(.badge(badge)) == true { shownBadge = badge }
  }

  private func onLimit(_ leftMs: Double?) {
    let until = leftMs.map { clock.now + $0 }
    update { $0.limitUntil = until }
    noteLimit()
  }

  private func noteLimit() {
    limitTimer?.cancel()
    guard let until = state.limitUntil, !hidden else { return }
    let left = until - clock.now
    let due = Self.limitNoticesMs.filter { left <= $0 }
    if left > 0, !limitsNoted.isSuperset(of: due) {
      let n = Int((left / 60_000).rounded(.up))
      toast(t("連線還剩 {n} 分鐘", ["n": n]))
    }
    limitsNoted.formUnion(due)
    if let next = Self.limitNoticesMs.first(where: { left > $0 }) { limitTimer = clock.after(left - next) { [weak self] in self?.noteLimit() } }
  }

  private func onPermissions(_ p: Permissions) {
    let before = state.permissions
    if !p.audio, state.audio { conn?.peer?.setAudioEnabled(false) }
    input.enabled = p.input
    if before.input, !p.input { input.forget() }
    update { s in
      s.permissions = p
      if !p.audio { s.audio = false }
    }
    if state.recordingSince != nil, !p.record {
      stopRecording()
      toast(t("錄影已停止並存檔"))
    }
    applyPermissions()
  }
  private func applyPermissions() {
    transfers.permitted = state.permissions.files
    tunnel.allow(state.can(.tunnel, \.tunnel))
  }

  private func onPeople(_ you: String, _ list: [Person]) {
    let before = Dictionary(state.people.map { ($0.id, $0) }, uniquingKeysWith: { a, _ in a })
    update { s in
      s.you = you
      s.people = list
    }
    // Who was here first needs no announcement.
    if before.isEmpty { return }
    for p in list where p.id != you {
      if before[p.id] == nil { toast(t("{name} 也連上了這台電腦", ["name": p.name])) }
      else if p.recording, before[p.id]?.recording == false { toast(t("{name} 開始錄影", ["name": p.name])) }
    }
  }

  private func onWelcome(_ name: String, _ permissions: Permissions, _ displays: [DisplayInfo], _ active: String, _ quality: QualityPreset,
                         _ features: Set<Feature>) {
    let hostId = state.hostId
    let hadPrivacy = state.privacy
    conn?.markEstablished()
    attempt = 0
    store.touchHost(hostId, name: name, server: state.server)
    let alias = store.host(hostId)?.alias
    input.enabled = permissions.input
    update { s in
      s.phase = .connected
      s.hostName = alias ?? name
      s.permissions = permissions
      s.displays = displays
      s.activeDisplayId = active
      s.quality = quality
      s.unstable = false
      s.error = nil
      s.audio = s.audio && permissions.audio
      s.features = features.intersection(Self.offered)
      s.desk = DeskState()
      s.privacy = false
      s.handoff = false
      s.wakeUntil = 0
    }
    applyPermissions()
    transfers.resume(state.can(.resume))
    shownBadge = nil
    showBadge()
    if hadPrivacy { toast(t("黑屏已解除")) }
    // A new connection starts from the host's defaults; bring back what was chosen before the drop.
    if state.audio, conn?.sendControl(.setAudio(true)) == true { conn?.peer?.setAudioEnabled(true) }
    let wanted = wantedQuality ?? (state.can(.auto) ? .auto : quality)
    if wanted != quality, wanted != .auto || state.can(.auto) { sendQuality(wanted) }
    if let d = wantedDisplay, d != active, displays.contains(where: { $0.id == d }) { setDisplay(d) }
    if trustWanted {
      trustAskedAt = clock.now
      conn?.sendControl(.trust)
    }
    pingTimer?.cancel()
    pingTimer = clock.after(Self.pingMs) { [weak self] in self?.heartbeat() }
    ping()
    watchTimer?.cancel()
    slow = SlowWatch()
    if state.can(.auto) { watchPictures() }
  }

  private func onToken(_ token: String, _ expiresAt: Double?, _ persistent: Bool) {
    // Nothing is stored for good unless the user asked for it.
    let keep = persistent && trustWanted
    store.setToken(keep ? .trusted : .resume, state.hostId, StoredToken(token: token, expiresAt: expiresAt, verified: state.verified))
    if keep {
      trustWanted = false
      trustAskedAt = -.infinity
      toast(t("已信任此裝置"))
    }
  }

  // MARK: - actions

  public func setDisplay(_ id: String) {
    wantedDisplay = id
    conn?.sendControl(.setDisplay(id: id))
  }
  public func setQuality(_ q: QualityPreset) {
    wantedQuality = q
    sendQuality(q)
  }
  private func sendQuality(_ q: QualityPreset) {
    if conn?.sendControl(.setQuality(q)) == true { update { $0.quality = q } }
  }
  public func setAudio(_ on: Bool) {
    guard conn?.sendControl(.setAudio(on)) == true else { return }
    conn?.peer?.setAudioEnabled(on)
    update { $0.audio = on }
  }
  /// A key of the phone on the other side.
  public func nav(_ key: NavKey) { conn?.sendControl(.nav(key)) }
  public func system(_ a: SystemAction) { conn?.sendControl(.system(a)) }
  /// The PC answers with `privacy` when its screen really is black.
  public func setPrivacy(_ on: Bool) { conn?.sendControl(.privacy(on)) }
  public func makePen(_ style: PenStyle) -> Pen {
    Pen(style: style, clock: clock) { [weak self] in self?.conn?.sendControl($0) }
  }

  public func startRecording() {
    guard let peer = conn?.peer, let platform, recording == nil, !preparing, state.recordingSince == nil, state.can(.record, \.record) else { return }
    let display = state.activeDisplay, sound = state.permissions.audio, now = clock.now
    // Everyone is told before the first picture is kept.
    conn?.sendControl(.recording(true))
    update { $0.recordingSince = now }
    preparing = true
    Task {
      defer { preparing = false }
      do {
        let r = try await platform.record(peer, width: display?.width ?? 1920, height: display?.height ?? 1080, sound: sound) { [weak self] in
          guard let self, self.state.recordingSince != nil else { return }
          self.stopRecording()
          self.toast(t("錄影中斷，已存檔"))
        }
        // It may have been stopped before it had begun.
        if state.recordingSince != nil { recording = r } else { await finish(r) }
      } catch {
        if state.recordingSince == nil { return }
        update { $0.recordingSince = nil }
        conn?.sendControl(.recording(false))
        toast(t("無法開始錄影"))
      }
    }
  }
  public func stopRecording() {
    if state.recordingSince == nil { return }
    update { $0.recordingSince = nil }
    conn?.sendControl(.recording(false))
    guard let r = recording else { return }
    recording = nil
    Task { await finish(r) }
  }
  private func finish(_ r: any Recording) async {
    do { try await r.stop() } catch { toast(t("錄影存檔失敗")) }
  }

  @discardableResult public func sendClipboard(_ text: String) -> Bool {
    conn?.sendControl(.clipboard(text.prefixUTF16(Limits.maxClipboardChars))) ?? false
  }
  @discardableResult public func sendChat(_ text: String) -> Bool {
    let body = text.trimmingCharacters(in: .whitespacesAndNewlines).prefixUTF16(Limits.maxChatChars)
    let at = clock.now.rounded()
    guard !body.isEmpty, conn?.sendControl(.chat(text: body, at: at)) == true else { return false }
    addChat(mine: true, body, at)
    return true
  }
  public func setChatOpen(_ open: Bool) {
    chatOpen = open
    if open { update { $0.unread = 0 } }
  }

  public func stats() async -> LinkStats? { await conn?.peer?.stats() }

  public func toast(_ text: String, copy: String? = nil, actions: [ToastAction] = [], stay: Bool = false, key: String? = nil) {
    let toast = Toast(id: nextId, text: text, copy: copy, actions: actions, stay: stay, key: key)
    nextId += 1
    update { s in
      let others = s.toasts.filter { key == nil || $0.key != key }
      s.toasts = others.filter(\.stay).suffix(Self.maxWaitingToasts) + others.filter { !$0.stay }.suffix(1) + [toast]
    }
    if stay { return }
    _ = clock.after(copy == nil && actions.isEmpty ? 4000 : 6000) { [weak self] in self?.dismissToast(toast.id) }
  }
  public func dismissToast(_ id: Int) { update { $0.toasts.removeAll { $0.id == id } } }

  private func addChat(mine: Bool, _ text: String, _ at: Double) {
    let item = ChatItem(id: nextId, mine: mine, text: text, at: at)
    nextId += 1
    update { s in
      s.chat = s.chat.suffix(499) + [item]
      s.unread = mine || chatOpen ? 0 : s.unread + 1
    }
  }
}

extension SessionController: ClipOwner {
  func clipSend(_ msg: ControlFromClient) -> Bool { conn?.sendControl(msg) ?? false }
  func clipChanged(_ clip: ClipState) { update { $0.clip = clip } }
  var clipAuto: Bool { store.prefs.autoPictures }
  func clipArrived(_ offer: ClipState.Offered) { platform?.clipArrived(offer) }
  func printed(_ offer: Offer, _ files: [URL]) { platform?.printArrived(offer, files) }
  func printGone(_ id: String) { update { $0.toasts.removeAll { $0.key == Self.printKey(id) } } }
}
