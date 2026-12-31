import { normalizeHostId } from '@jrydesk/protocol';
import { KEYS, type KeyValue } from './storage.ts';

const LASTS_MS = 10 * 60_000;
export interface Wanted {
  hostId: string;
  password?: string;
}

/** Where somebody was going when the server asked them to sign in. Only for this tab, and not for long: the password is one of the computer. */
export function keepWanted(tab: KeyValue, wanted: Wanted | null, now = Date.now()): void {
  tab.set(KEYS.wanted, wanted && JSON.stringify({ ...wanted, until: now + LASTS_MS }));
}

/** Once. */
export function takeWanted(tab: KeyValue, now = Date.now()): Wanted | null {
  const text = tab.get(KEYS.wanted);
  tab.set(KEYS.wanted, null);
  try {
    const o = JSON.parse(text ?? 'null') as { hostId?: unknown; password?: unknown; until?: unknown } | null;
    const hostId = typeof o?.hostId === 'string' ? normalizeHostId(o.hostId) : null;
    if (!hostId || typeof o!.until !== 'number' || o!.until < now) return null;
    return { hostId, ...(typeof o!.password === 'string' ? { password: o!.password } : {}) };
  } catch {
    return null;
  }
}
