import Foundation

public enum FailureCode: String, CaseIterable, Sendable {
  case signalBadVersion = "signal:bad-version", signalBadMessage = "signal:bad-message", signalBadSecret = "signal:bad-secret"
  case signalHostOffline = "signal:host-offline", signalHostBusy = "signal:host-busy", signalRateLimited = "signal:rate-limited"
  case signalServerKey = "signal:server-key", signalNoHelper = "signal:no-helper", signalBlocked = "signal:blocked"
  case authWrongCredentials = "auth:wrong-credentials", authLocked = "auth:locked", authDenied = "auth:denied"
  case authBusy = "auth:busy", authMethodDisabled = "auth:method-disabled", authTimeout = "auth:timeout"
  case endClientLeft = "end:client-left", endHostLeft = "end:host-left", endClosedByHost = "end:closed-by-host"
  case endAuthFailed = "end:auth-failed", endBusy = "end:busy", endReplaced = "end:replaced", endTimeout = "end:timeout", endError = "end:error"
  case byeClosedByHost = "bye:closed-by-host", byeReplaced = "bye:replaced", byeHostQuit = "bye:host-quit", byeHandoff = "bye:handoff"
  case byeTimeLimit = "bye:time-limit"
  case byeGuestLimit = "bye:guest-limit"
  case serverUnreachable = "server-unreachable", signalLost = "signal-lost", noResponse = "no-response", tokenRejected = "token-rejected"
  case wrongCode = "wrong-code", wakeFailed = "wake-failed"
  case hostUnverified = "host-unverified", offerTampered = "offer-tampered", webrtcFailed = "webrtc-failed", connectionLost = "connection-lost"

  init(_ c: SignalErrorCode) {
    switch c {
    case .badVersion: self = .signalBadVersion
    case .badMessage: self = .signalBadMessage
    case .badSecret: self = .signalBadSecret
    case .hostOffline: self = .signalHostOffline
    case .hostBusy: self = .signalHostBusy
    case .rateLimited: self = .signalRateLimited
    case .serverKey: self = .signalServerKey
    case .noHelper: self = .signalNoHelper
    case .blocked: self = .signalBlocked
    }
  }
  init(_ r: AuthFailReason) {
    switch r {
    case .wrongCredentials: self = .authWrongCredentials
    case .locked: self = .authLocked
    case .denied: self = .authDenied
    case .busy: self = .authBusy
    case .methodDisabled: self = .authMethodDisabled
    case .timeout: self = .authTimeout
    }
  }
  init(_ r: SessionEndReason) {
    switch r {
    case .clientLeft: self = .endClientLeft
    case .hostLeft: self = .endHostLeft
    case .closedByHost: self = .endClosedByHost
    case .authFailed: self = .endAuthFailed
    case .busy: self = .endBusy
    case .replaced: self = .endReplaced
    case .timeout: self = .endTimeout
    case .error: self = .endError
    }
  }
  init(_ r: ByeReason) {
    switch r {
    case .closedByHost: self = .byeClosedByHost
    case .replaced: self = .byeReplaced
    case .hostQuit: self = .byeHostQuit
    case .handoff: self = .byeHandoff
    case .timeLimit: self = .byeTimeLimit
    case .guestLimit: self = .byeGuestLimit
    }
  }
}

public enum TransferError: String, CaseIterable, Sendable {
  case denied, notFound, exists, tooLarge, io, busy, cancelled
  case disconnected, sizeMismatch
  /// The file on the phone cannot be read.
  case unreadable
  /// The phone cannot store the download.
  case unwritable

  init(_ c: FileErrorCode) {
    switch c {
    case .denied: self = .denied
    case .notFound: self = .notFound
    case .exists: self = .exists
    case .tooLarge: self = .tooLarge
    case .io: self = .io
    case .busy: self = .busy
    case .cancelled: self = .cancelled
    }
  }
}

/// Few words and a number to look up: docs/ERROR_CODES.md.
public struct FailureText: Equatable, Sendable {
  public var title: String
  /// `PD-201`
  public var hint: String
  public init(title: String, hint: String) {
    self.title = title
    self.hint = hint
  }
  fileprivate init(_ title: String, _ number: Int) { self.init(title: title, hint: "PD-\(number)") }
  /// Where there is only one line.
  public var line: String { Texts.shared.language == .en ? "\(title) (\(hint))" : "\(title)（\(hint)）" }
}

public enum Failures {
  /// Why there is no connection, for people who do not look up numbers. `isOut`: nobody is signed in here, but the server wants that.
  public static func ended(_ code: FailureCode, isOut: Bool) -> (text: FailureText, note: String, signIn: Bool) {
    if isOut, [.signalHostOffline, .signalServerKey, .signalBlocked].contains(code) {
      return (.init(t("尚未登入"), 911), t("兩台裝置都要登入 JRYDesk，才能互相連線。"), true)
    }
    return (text(code), code == .signalHostOffline ? t("請確認對方已開機、開啟 JRYDesk 並登入。") : "", false)
  }

  public static func text(_ code: FailureCode) -> FailureText {
    switch code {
    case .signalBadVersion: return .init(t("請更新 JRYDesk"), 101)
    case .signalBadMessage: return .init(t("伺服器無法處理要求"), 102)
    case .signalBadSecret: return .init(t("伺服器拒絕連線"), 103)
    case .signalHostOffline: return .init(t("找不到這台電腦"), 104)
    case .signalHostBusy: return .init(t("電腦忙碌中"), 105)
    case .signalRateLimited: return .init(t("嘗試太多次，請稍後再試"), 106)
    case .signalServerKey: return .init(t("伺服器拒絕連線"), 107)
    case .signalNoHelper: return .init(t("無法喚醒這台電腦"), 108)
    case .signalBlocked: return .init(t("伺服器拒絕連線"), 109)
    case .authWrongCredentials: return .init(t("密碼不正確"), 201)
    case .authLocked: return .init(t("密碼錯誤太多次"), 202)
    case .authDenied: return .init(t("對方拒絕了連線"), 203)
    case .authBusy: return .init(t("電腦使用中"), 204)
    case .authMethodDisabled: return .init(t("不支援這種登入方式"), 205)
    case .authTimeout: return .init(t("等候逾時"), 206)
    case .endClientLeft: return .init(t("連線已結束"), 301)
    case .endHostLeft: return .init(t("裝置已離線"), 302)
    case .endClosedByHost: return .init(t("電腦端已中斷連線"), 303)
    case .endAuthFailed: return .init(t("登入失敗"), 304)
    case .endBusy: return .init(t("電腦使用中"), 305)
    case .endReplaced: return .init(t("連線已移到別處"), 306)
    case .endTimeout: return .init(t("連線逾時"), 307)
    case .endError: return .init(t("電腦端發生錯誤"), 308)
    case .byeClosedByHost: return .init(t("電腦端已中斷連線"), 303)
    case .byeReplaced: return .init(t("連線已移到別處"), 306)
    case .byeHostQuit: return .init(t("電腦上的 JRYDesk 已關閉"), 309)
    case .byeHandoff: return .init(t("電腦正在切換到桌面"), 310)
    case .byeTimeLimit: return .init(t("免費版一次連線 {n} 分鐘", ["n": "10"]), 311)
    case .byeGuestLimit: return .init(t("未登入每天可用 {n} 分鐘，今天已用完", ["n": "30"]), 312)
    case .serverUnreachable: return .init(t("連不上伺服器"), 401)
    case .signalLost: return .init(t("連線中斷"), 402)
    case .noResponse: return .init(t("電腦沒有回應"), 403)
    case .tokenRejected: return .init(t("請重新輸入密碼"), 207)
    case .wrongCode: return .init(t("驗證碼不正確"), 208)
    case .wakeFailed: return .init(t("無法喚醒這台電腦"), 407)
    case .hostUnverified: return .init(t("無法驗證這台電腦"), 209)
    case .offerTampered: return .init(t("連線不安全，已中止"), 210)
    case .webrtcFailed: return .init(t("無法建立連線"), 404)
    case .connectionLost: return .init(t("連線中斷"), 406)
    }
  }

  public static func text(_ problem: AccountProblem) -> FailureText {
    switch problem {
    case .off: return .init(t("這個伺服器尚未開放登入"), 901)
    case .badRequest: return .init(t("伺服器無法處理要求"), 902)
    case .signedOut: return .init(t("請重新登入"), 903)
    case .expired: return .init(t("登入已逾時，請再試一次"), 904)
    case .rateLimited: return .init(t("嘗試太多次，請稍後再試"), 905)
    case .full: return .init(t("名額已滿"), 906)
    case .forbidden: return .init(t("沒有權限"), 907)
    case .notFound: return .init(t("找不到這個項目"), 908)
    case .otherAccount: return .init(t("請選擇這個帳戶的 Google 帳號"), 912)
    case .suspended: return .init(t("這個帳號已停用"), 913)
    case .unreachable: return .init(t("連不上伺服器"), 909)
    case .cancelled: return .init(t("已取消登入"), 910)
    case .licenceUnknown: return .init(t("授權碼不正確"), 921)
    case .licenceExpired: return .init(t("授權碼已過期"), 922)
    case .licenceRevoked: return .init(t("授權碼已停用"), 923)
    case .licenceDevices: return .init(t("授權碼的裝置數已滿"), 924)
    }
  }

  public static func text(_ error: TransferError) -> String {
    switch error {
    case .cancelled: return t("已取消")
    case .denied: return FailureText(t("沒有權限"), 501).line
    case .notFound: return FailureText(t("找不到檔案"), 502).line
    case .exists: return FailureText(t("已有同名檔案"), 503).line
    case .tooLarge: return FailureText(t("檔案太大"), 504).line
    case .io: return FailureText(t("讀寫失敗"), 505).line
    case .busy: return FailureText(t("電腦忙碌中"), 506).line
    case .disconnected: return FailureText(t("連線中斷"), 508).line
    case .unwritable: return FailureText(t("無法寫入"), 509).line
    case .sizeMismatch: return FailureText(t("檔案不完整"), 511).line
    case .unreadable: return FailureText(t("無法讀取檔案"), 512).line
    }
  }

  public static func text(_ error: DeskAddressError) -> FailureText {
    switch error {
    case .empty: return .init(t("請輸入裝置的 ID"), 601)
    case .id: return .init(t("ID 不正確"), 602)
    case .server(let e): return text(e)
    }
  }

  public static func text(_ error: ServerAddressError) -> FailureText {
    switch error {
    case .empty: return .init(t("請輸入位址"), 603)
    case .invalid: return .init(t("位址不正確"), 604)
    case .insecure: return .init(t("必須使用 https"), 605)
    }
  }
}
