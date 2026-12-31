/**
 * What every problem is called on every screen: `PD-201`. The numbers are the same on all platforms (vectors/v3.json) and
 * are listed in docs/ERROR_CODES.md. A number never gets another meaning.
 */
export const ERROR_CODES = {
  'signal:bad-version': 101, 'signal:bad-message': 102, 'signal:bad-secret': 103, 'signal:host-offline': 104,
  'signal:host-busy': 105, 'signal:rate-limited': 106, 'signal:server-key': 107, 'signal:no-helper': 108, 'signal:blocked': 109,
  'auth:wrong-credentials': 201, 'auth:locked': 202, 'auth:denied': 203, 'auth:busy': 204, 'auth:method-disabled': 205, 'auth:timeout': 206,
  'token-rejected': 207, 'wrong-code': 208, 'host-unverified': 209, 'offer-tampered': 210,
  'end:client-left': 301, 'end:host-left': 302, 'end:closed-by-host': 303, 'end:auth-failed': 304, 'end:busy': 305,
  'end:replaced': 306, 'end:timeout': 307, 'end:error': 308,
  'bye:closed-by-host': 303, 'bye:replaced': 306, 'bye:host-quit': 309, 'bye:handoff': 310, 'bye:time-limit': 311, 'bye:guest-limit': 312,
  'server-unreachable': 401, 'signal-lost': 402, 'no-response': 403, 'webrtc-failed': 404, 'webrtc-unsupported': 405,
  'connection-lost': 406, 'wake-failed': 407,
  'file:denied': 501, 'file:not-found': 502, 'file:exists': 503, 'file:too-large': 504, 'file:io': 505, 'file:busy': 506, 'file:cancelled': 507,
  'file:disconnected': 508, 'file:unwritable': 509, 'file:memory': 510, 'file:size-mismatch': 511, 'file:unreadable': 512,
  'account:off': 901, 'account:bad-request': 902, 'account:signed-out': 903, 'account:expired': 904, 'account:rate-limited': 905, 'account:full': 906,
  'account:forbidden': 907, 'account:not-found': 908, 'account:unreachable': 909, 'account:cancelled': 910, 'account:other-account': 912, 'account:suspended': 913,
  'account:licence-unknown': 921, 'account:licence-expired': 922, 'account:licence-revoked': 923, 'account:licence-devices': 924,
  'address:empty': 601, 'address:id': 602, 'server:empty': 603, 'server:invalid': 604, 'server:insecure': 605,
} as const;

export const errorCode = (what: keyof typeof ERROR_CODES): string => `PD-${ERROR_CODES[what]}`;
