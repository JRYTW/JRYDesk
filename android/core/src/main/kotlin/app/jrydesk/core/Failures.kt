package app.jrydesk.core

/** Few words and a number to look up: docs/ERROR_CODES.md. */
enum class FailureCode(private val say: () -> String, private val number: Int) {
    SIGNAL_BAD_VERSION({ t("請更新 JRYDesk") }, 101),
    SIGNAL_BAD_MESSAGE({ t("伺服器無法處理要求") }, 102),
    SIGNAL_BAD_SECRET({ t("伺服器拒絕連線") }, 103),
    SIGNAL_HOST_OFFLINE({ t("找不到這台電腦") }, 104),
    SIGNAL_HOST_BUSY({ t("電腦忙碌中") }, 105),
    SIGNAL_RATE_LIMITED({ t("嘗試太多次，請稍後再試") }, 106),
    SIGNAL_SERVER_KEY({ t("伺服器拒絕連線") }, 107),
    SIGNAL_NO_HELPER({ t("無法喚醒這台電腦") }, 108),
    SIGNAL_BLOCKED({ t("伺服器拒絕連線") }, 109),
    AUTH_WRONG_CREDENTIALS({ t("密碼不正確") }, 201),
    AUTH_LOCKED({ t("密碼錯誤太多次") }, 202),
    AUTH_DENIED({ t("對方拒絕了連線") }, 203),
    AUTH_BUSY({ t("電腦使用中") }, 204),
    AUTH_METHOD_DISABLED({ t("不支援這種登入方式") }, 205),
    AUTH_TIMEOUT({ t("等候逾時") }, 206),
    END_CLIENT_LEFT({ t("連線已結束") }, 301),
    END_HOST_LEFT({ t("裝置已離線") }, 302),
    END_CLOSED_BY_HOST({ t("電腦端已中斷連線") }, 303),
    END_AUTH_FAILED({ t("登入失敗") }, 304),
    END_BUSY({ t("電腦使用中") }, 305),
    END_REPLACED({ t("連線已移到別處") }, 306),
    END_TIMEOUT({ t("連線逾時") }, 307),
    END_ERROR({ t("電腦端發生錯誤") }, 308),
    BYE_CLOSED_BY_HOST({ t("電腦端已中斷連線") }, 303),
    BYE_REPLACED({ t("連線已移到別處") }, 306),
    BYE_HOST_QUIT({ t("電腦上的 JRYDesk 已關閉") }, 309),
    BYE_HANDOFF({ t("電腦正在切換到桌面") }, 310),
    BYE_TIME_LIMIT({ t("免費版一次連線 {n} 分鐘", "n" to 10) }, 311),
    BYE_GUEST_LIMIT({ t("未登入每天可用 {n} 分鐘，今天已用完", "n" to 30) }, 312),
    SERVER_UNREACHABLE({ t("連不上伺服器") }, 401),
    SIGNAL_LOST({ t("連線中斷") }, 402),
    NO_RESPONSE({ t("電腦沒有回應") }, 403),
    TOKEN_REJECTED({ t("請重新輸入密碼") }, 207),
    WRONG_CODE({ t("驗證碼不正確") }, 208),
    WAKE_FAILED({ t("無法喚醒這台電腦") }, 407),
    HOST_UNVERIFIED({ t("無法驗證這台電腦") }, 209),
    OFFER_TAMPERED({ t("連線不安全，已中止") }, 210),
    WEBRTC_FAILED({ t("無法建立連線") }, 404),
    CONNECTION_LOST({ t("連線中斷") }, 406);

    val title get() = say()
    /** The server does not find the computer, or does not let this one in: perhaps because nobody is signed in. */
    val refused get() = this == SIGNAL_HOST_OFFLINE || this == SIGNAL_SERVER_KEY || this == SIGNAL_BLOCKED
    /** What to do about it, where the title does not say enough. */
    val note get() = if (this == SIGNAL_HOST_OFFLINE) t("請確認對方已開機、開啟 JRYDesk 並登入。") else ""
    val text get() = FailureText(title, number)
    val hint get() = text.hint

    companion object {
        internal fun of(c: SignalErrorCode) = when (c) {
            SignalErrorCode.BAD_VERSION -> SIGNAL_BAD_VERSION
            SignalErrorCode.BAD_MESSAGE -> SIGNAL_BAD_MESSAGE
            SignalErrorCode.BAD_SECRET -> SIGNAL_BAD_SECRET
            SignalErrorCode.HOST_OFFLINE -> SIGNAL_HOST_OFFLINE
            SignalErrorCode.HOST_BUSY -> SIGNAL_HOST_BUSY
            SignalErrorCode.RATE_LIMITED -> SIGNAL_RATE_LIMITED
            SignalErrorCode.SERVER_KEY -> SIGNAL_SERVER_KEY
            SignalErrorCode.NO_HELPER -> SIGNAL_NO_HELPER
            SignalErrorCode.BLOCKED -> SIGNAL_BLOCKED
        }

        internal fun of(r: AuthFailReason) = when (r) {
            AuthFailReason.WRONG_CREDENTIALS -> AUTH_WRONG_CREDENTIALS
            AuthFailReason.LOCKED -> AUTH_LOCKED
            AuthFailReason.DENIED -> AUTH_DENIED
            AuthFailReason.BUSY -> AUTH_BUSY
            AuthFailReason.METHOD_DISABLED -> AUTH_METHOD_DISABLED
            AuthFailReason.TIMEOUT -> AUTH_TIMEOUT
        }

        internal fun of(r: SessionEndReason) = when (r) {
            SessionEndReason.CLIENT_LEFT -> END_CLIENT_LEFT
            SessionEndReason.HOST_LEFT -> END_HOST_LEFT
            SessionEndReason.CLOSED_BY_HOST -> END_CLOSED_BY_HOST
            SessionEndReason.AUTH_FAILED -> END_AUTH_FAILED
            SessionEndReason.BUSY -> END_BUSY
            SessionEndReason.REPLACED -> END_REPLACED
            SessionEndReason.TIMEOUT -> END_TIMEOUT
            SessionEndReason.ERROR -> END_ERROR
        }

        internal fun of(r: ByeReason) = when (r) {
            ByeReason.CLOSED_BY_HOST -> BYE_CLOSED_BY_HOST
            ByeReason.REPLACED -> BYE_REPLACED
            ByeReason.HOST_QUIT -> BYE_HOST_QUIT
            ByeReason.HANDOFF -> BYE_HANDOFF
            ByeReason.TIME_LIMIT -> BYE_TIME_LIMIT
            ByeReason.GUEST_LIMIT -> BYE_GUEST_LIMIT
        }
    }
}

enum class TransferError(private val say: () -> String, private val number: Int?) {
    DENIED({ t("沒有權限") }, 501),
    NOT_FOUND({ t("找不到檔案") }, 502),
    EXISTS({ t("已有同名檔案") }, 503),
    TOO_LARGE({ t("檔案太大") }, 504),
    IO({ t("讀寫失敗") }, 505),
    BUSY({ t("電腦忙碌中") }, 506),
    CANCELLED({ t("已取消") }, null),
    DISCONNECTED({ t("連線中斷") }, 508),
    UNWRITABLE({ t("無法寫入") }, 509),
    SIZE_MISMATCH({ t("檔案不完整") }, 511),
    UNREADABLE({ t("無法讀取檔案") }, 512);

    val text get() = if (number == null) say() else FailureText(say(), number).line

    companion object {
        internal fun of(c: FileErrorCode) = when (c) {
            FileErrorCode.DENIED -> DENIED
            FileErrorCode.NOT_FOUND -> NOT_FOUND
            FileErrorCode.EXISTS -> EXISTS
            FileErrorCode.TOO_LARGE -> TOO_LARGE
            FileErrorCode.IO -> IO
            FileErrorCode.BUSY -> BUSY
            FileErrorCode.CANCELLED -> CANCELLED
        }
    }
}

data class FailureText(val title: String, private val number: Int) {
    val hint get() = "PD-$number"
    /** Where there is only one line. */
    val line get() = t("{text}（{code}）", "text" to title, "code" to hint)
}

val DeskAddressError.text: FailureText
    get() = when (this) {
        DeskAddressError.Empty -> FailureText(t("請輸入裝置的 ID"), 601)
        DeskAddressError.Id -> FailureText(t("ID 不正確"), 602)
        is DeskAddressError.Server -> error.text
    }

val ServerAddressError.text: FailureText
    get() = when (this) {
        ServerAddressError.EMPTY -> FailureText(t("請輸入位址"), 603)
        ServerAddressError.INVALID -> FailureText(t("位址不正確"), 604)
        ServerAddressError.INSECURE -> FailureText(t("必須使用 https"), 605)
    }
