import { AppStorage, COVER, KEYS, type KeyValue, type KnownHost, type StoredToken } from '../lib/storage.ts';
import type { DeskBridge, DeskInfo } from './bridge.ts';

function memory(seed: Record<string, string>, changed?: (key: string, value: string | null) => void): KeyValue {
  const map = new Map(Object.entries(seed));
  return {
    get: (key) => map.get(key) ?? null,
    set(key, value) {
      if (map.get(key) === (value ?? undefined)) return;
      if (value === null) map.delete(key);
      else map.set(key, value);
      changed?.(key, value);
    },
  };
}

/** The main window decides about the look; what this window saved with its preferences is older. */
function withLook({ prefs, look }: DeskInfo): string {
  try {
    return JSON.stringify({ ...(JSON.parse(prefs || '{}') as object), look });
  } catch {
    return JSON.stringify({ look });
  }
}

/**
 * The storage of a controller window. It lives in memory; the trusted login and the preferences go to the main
 * process, which encrypts them. Nothing is written to the storage of the page.
 */
export function deskStorage(info: DeskInfo, bridge: Pick<DeskBridge, 'saveToken' | 'savePrefs' | 'saveWake' | 'savePresence' | 'saveWallpaper'>): AppStorage {
  const { hostId, name, wake, cover } = info;
  let known = JSON.stringify(wake);
  let presence: string | undefined;
  const saveKeys = (hosts: string) => {
    const now = (JSON.parse(hosts) as KnownHost[]).find((h) => h.id === hostId);
    if (now?.presence && now.presence !== presence) void bridge.savePresence((presence = now.presence));
    if (!now?.wake || JSON.stringify(now.wake) === known) return;
    known = JSON.stringify(now.wake);
    void bridge.saveWake(now.wake);
  };
  const local = memory(
    {
      [KEYS.device]: info.deviceId,
      [KEYS.prefs]: withLook(info),
      // An alias, so that the name the PC reports does not replace it on the screen.
      [KEYS.hosts]: JSON.stringify(name ? [{ id: hostId, name, alias: name, favorite: false, lastAt: 0, ...(wake ? { wake } : {}) }] : []),
      ...(cover ? { [COVER + hostId]: cover } : {}),
      ...(info.token ? { [KEYS.trusted]: JSON.stringify({ [hostId]: info.token }) } : {}),
    },
    (key, value) => {
      if (key === KEYS.prefs) void bridge.savePrefs(value ?? '');
      if (key === COVER + hostId) void bridge.saveWallpaper(value ?? '');
      if (key === KEYS.hosts) saveKeys(value ?? '[]');
      if (key !== KEYS.trusted) return;
      const all = JSON.parse(value ?? '{}') as Record<string, StoredToken>;
      void bridge.saveToken(all[hostId] ?? null);
    },
  );
  return new AppStorage(local, memory({}));
}
