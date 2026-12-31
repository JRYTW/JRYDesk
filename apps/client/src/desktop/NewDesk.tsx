import { t } from '@jrydesk/i18n';
import { formatHostId } from '@jrydesk/protocol';
import { useEffect, useState } from 'react';
import { Btn, Cut, Picture } from '../ui/paper.tsx';
import type { DeskBridge, KnownDesk } from './bridge.ts';

const LOOK_MS = 5000;

/** An empty window: once a computer is chosen, it becomes the window of that computer. */
export function NewDesk({ bridge }: { bridge: DeskBridge }) {
  const [desks, setDesks] = useState<KnownDesk[]>([]);
  const [address, setAddress] = useState('');
  const [error, setError] = useState('');
  useEffect(() => {
    const look = () => void bridge.desks().then(setDesks);
    look();
    const timer = setInterval(look, LOOK_MS);
    return () => clearInterval(timer);
  }, [bridge]);
  const go = async (to: { address: string } | { key: string }) => setError((await bridge.go(to)) ?? '');

  return (
    <main className="page home">
      <div className="address-row new-desk">
        <form
          className="address sheeted"
          noValidate
          onSubmit={(e) => {
            e.preventDefault();
            if (address.trim()) void go({ address });
          }}
        >
          <Cut round={16} />
          <div className="address-line">
            <input
              autoFocus
              aria-label={t('遠端裝置的 ID')}
              aria-describedby="new-error"
              autoComplete="off"
              spellCheck={false}
              maxLength={1024}
              placeholder={t('輸入遠端裝置的 ID')}
              value={address}
              onChange={(e) => {
                setAddress(e.target.value);
                setError('');
              }}
            />
            <Btn kind="main" type="submit">
              {t('連線')}
            </Btn>
          </div>
        </form>
        <p id="new-error" className="error" role="alert">
          {error}
        </p>
      </div>
      <section className="wall" aria-label={t('遠端裝置')}>
        <div className="wall-head">
          <h2>{t('遠端裝置')}</h2>
        </div>
        {desks.length === 0 && <p className="empty muted">{t('連線過的電腦會出現在這裡')}</p>}
        <ul className="tiles-wall">
          {desks.map((d) => (
            <li key={d.key} className={`host${d.online === false ? ' off' : ''}`}>
              <button className="host-open" onClick={() => void go({ key: d.key })}>
                <span className="host-art">
                  <Picture hostId={d.hostId} />
                </span>
                <strong>
                  <span>{d.alias || d.name}</span>
                </strong>
                <small>
                  {d.open ? <b className="online">{t('連線中')}</b> : d.online !== null && <b className={d.online ? 'online' : 'offline'}>{d.online ? t('上線') : t('離線')}</b>}
                  <span>{formatHostId(d.hostId)}</span>
                </small>
              </button>
            </li>
          ))}
        </ul>
      </section>
    </main>
  );
}
