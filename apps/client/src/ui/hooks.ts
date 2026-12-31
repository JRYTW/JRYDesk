import { useCallback, useEffect, useRef, useState, type MouseEvent, type PointerEvent } from 'react';

const HOLD_MS = 480;

/** Holding does something else than tapping. The context menu key and a right click count as holding. */
export function useHold(onHold: () => void) {
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const start = useRef({ x: 0, y: 0 });
  const held = useRef(false);
  const stop = () => clearTimeout(timer.current);
  useEffect(() => stop, []);
  const fire = () => {
    stop();
    if (held.current) return;
    held.current = true;
    onHold();
  };
  return {
    onPointerDown: (e: PointerEvent) => {
      held.current = false;
      start.current = { x: e.clientX, y: e.clientY };
      stop();
      if (e.button === 0) timer.current = setTimeout(fire, HOLD_MS);
    },
    onPointerMove: (e: PointerEvent) => {
      if (Math.hypot(e.clientX - start.current.x, e.clientY - start.current.y) > 8) stop();
    },
    onPointerUp: stop,
    onPointerCancel: stop,
    onContextMenu: (e: MouseEvent) => {
      e.preventDefault();
      fire();
    },
    /** The click that ends a hold must not count as a tap. */
    onClickCapture: (e: MouseEvent) => {
      if (!held.current) return;
      held.current = false;
      e.preventDefault();
      e.stopPropagation();
    },
  };
}

/** Second press within three seconds confirms. */
export function useConfirm(action: () => void): [asking: boolean, press: () => void] {
  const [asking, setAsking] = useState(false);
  useEffect(() => {
    if (!asking) return;
    const t = setTimeout(() => setAsking(false), 3000);
    return () => clearTimeout(t);
  }, [asking]);
  const press = useCallback(() => (asking ? action() : setAsking(true)), [asking, action]);
  return [asking, press];
}

/** Seconds left until a point in time. */
export function useCountdown(until: number): number {
  const [now, setNow] = useState(Date.now);
  const left = Math.max(0, Math.ceil((until - now) / 1000));
  const running = until > now;
  useEffect(() => {
    if (until <= Date.now()) return;
    setNow(Date.now());
    const t = setInterval(() => setNow(Date.now()), 500);
    return () => clearInterval(t);
  }, [until, running]);
  return left;
}

export type Reach = 'checking' | 'online' | 'offline';

/** Whether the server of this page answers. */
export function useServer(): Reach {
  const [reach, setReach] = useState<Reach>('checking');
  useEffect(() => {
    let live = true;
    const check = async () => {
      if (document.visibilityState === 'hidden') return;
      const ok = await fetch('/api/health', { cache: 'no-store', signal: AbortSignal.timeout(6000) }).then((r) => r.ok, () => false);
      if (live) setReach(ok ? 'online' : 'offline');
    };
    const offline = () => setReach('offline');
    void check();
    const t = setInterval(check, 30_000);
    window.addEventListener('online', check);
    window.addEventListener('offline', offline);
    document.addEventListener('visibilitychange', check);
    return () => {
      live = false;
      clearInterval(t);
      window.removeEventListener('online', check);
      window.removeEventListener('offline', offline);
      document.removeEventListener('visibilitychange', check);
    };
  }, []);
  return reach;
}
