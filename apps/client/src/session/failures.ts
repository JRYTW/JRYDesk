import { t } from '@jrydesk/i18n';
import { FREE_SESSION_MS, GUEST_DAY_MS, errorCode, type AuthFailReason, type SessionEndReason, type SignalErrorCode } from '@jrydesk/protocol';
import type { TransferError } from './files.ts';

export type FailureCode =
  | `signal:${SignalErrorCode}`
  | `auth:${AuthFailReason}`
  | `end:${SessionEndReason}`
  | 'bye:closed-by-host'
  | 'bye:replaced'
  | 'bye:host-quit'
  | 'bye:handoff'
  | 'bye:time-limit'
  | 'bye:guest-limit'
  | 'server-unreachable'
  | 'signal-lost'
  | 'no-response'
  | 'token-rejected'
  | 'wrong-code'
  | 'wake-failed'
  | 'host-unverified'
  | 'offer-tampered'
  | 'webrtc-failed'
  | 'webrtc-unsupported'
  | 'connection-lost';

/** Few words and a number to look up: docs/ERROR_CODES.md. */
export interface FailureText {
  title: string;
  hint: string;
}

const title = (code: FailureCode): string => ({
  'signal:bad-version': t('請更新 JRYDesk'),
  'signal:bad-message': t('伺服器無法處理要求'),
  'signal:bad-secret': t('伺服器拒絕連線'),
  'signal:host-offline': t('找不到這台電腦'),
  'signal:host-busy': t('電腦忙碌中'),
  'signal:rate-limited': t('嘗試太多次，請稍後再試'),
  'signal:server-key': t('伺服器拒絕連線'), 'signal:blocked': t('伺服器拒絕連線'),
  'signal:no-helper': t('無法喚醒這台電腦'),
  'auth:wrong-credentials': t('密碼不正確'),
  'auth:locked': t('密碼錯誤太多次'),
  'auth:denied': t('對方拒絕了連線'),
  'auth:busy': t('電腦使用中'),
  'auth:method-disabled': t('不支援這種登入方式'),
  'auth:timeout': t('等候逾時'),
  'end:client-left': t('連線已結束'),
  'end:host-left': t('裝置已離線'),
  'end:closed-by-host': t('電腦端已中斷連線'),
  'end:auth-failed': t('登入失敗'),
  'end:busy': t('電腦使用中'),
  'end:replaced': t('連線已移到別處'),
  'end:timeout': t('連線逾時'),
  'end:error': t('電腦端發生錯誤'),
  'bye:closed-by-host': t('電腦端已中斷連線'),
  'bye:replaced': t('連線已移到別處'),
  'bye:host-quit': t('電腦上的 JRYDesk 已關閉'),
  'bye:handoff': t('電腦正在切換到桌面'),
  'bye:time-limit': t('免費版一次連線 {n} 分鐘', { n: FREE_SESSION_MS / 60_000 }),
  'bye:guest-limit': t('未登入每天可用 {n} 分鐘，今天已用完', { n: GUEST_DAY_MS / 60_000 }),
  'server-unreachable': t('連不上伺服器'),
  'signal-lost': t('連線中斷'),
  'no-response': t('電腦沒有回應'),
  'token-rejected': t('請重新輸入密碼'),
  'wrong-code': t('驗證碼不正確'),
  'wake-failed': t('無法喚醒這台電腦'),
  'host-unverified': t('無法驗證這台電腦'),
  'offer-tampered': t('連線不安全，已中止'),
  'webrtc-failed': t('無法建立連線'),
  'webrtc-unsupported': t('不支援這個瀏覽器'),
  'connection-lost': t('連線中斷'),
})[code];

export const failureText = (code: FailureCode): FailureText => ({ title: title(code), hint: errorCode(code) });

/** The server does not find the computer, or does not let this one in. */
const REFUSED = new Set<FailureCode>(['signal:host-offline', 'signal:server-key', 'signal:blocked']);

/** Why there is no connection, for people who do not look up numbers. `out`: nobody is signed in here, but the server wants that. */
export function endedText(code: FailureCode, out: boolean): FailureText & { note: string; signIn: boolean } {
  if (out && REFUSED.has(code)) return { title: t('尚未登入'), hint: 'PD-911', note: t('兩台裝置都要登入 JRYDesk，才能互相連線。'), signIn: true };
  const note = code === 'signal:host-offline' ? t('請確認對方已開機、開啟 JRYDesk 並登入。') : '';
  return { ...failureText(code), note, signIn: false };
}

/** One short sentence and the number to look up. */
export const withCode = (text: string, code: Parameters<typeof errorCode>[0]): string => t('{text}（{code}）', { text, code: errorCode(code) });
export const fileErrorText = (e: TransferError): string => ({
  denied: withCode(t('沒有權限'), 'file:denied'),
  'not-found': withCode(t('找不到檔案'), 'file:not-found'),
  exists: withCode(t('已有同名檔案'), 'file:exists'),
  'too-large': withCode(t('檔案太大'), 'file:too-large'),
  io: withCode(t('讀寫失敗'), 'file:io'),
  busy: withCode(t('電腦忙碌中'), 'file:busy'),
  cancelled: t('已取消'),
  disconnected: withCode(t('連線中斷'), 'file:disconnected'),
  disk: withCode(t('無法寫入'), 'file:unwritable'),
  memory: withCode(t('檔案太大'), 'file:memory'),
  'size-mismatch': withCode(t('檔案不完整'), 'file:size-mismatch'),
  unreadable: withCode(t('無法讀取檔案'), 'file:unreadable'),
})[e];
