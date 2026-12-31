import { t } from '@jrydesk/i18n';
import { formatDeskAddress, formatHostId, parseDeskAddress, type DeskAddress } from '@jrydesk/protocol';
import { useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore } from 'react';
import { useApp } from '../app.ts';
import { byTouch, canAirPlay, installWay } from '../lib/env.ts';
import type { ScannedCode } from '../lib/qr.ts';
import { digitCaret, formatPartialId } from '../lib/id.ts';
import type { KnownHost } from '../lib/storage.ts';
import { dateText } from '../lib/text.ts';
import { withCode } from '../session/failures.ts';
import { AccountEntry, useMember } from './AccountSheet.tsx';
import { BookSheet } from './BookSheet.tsx';
import { Check, Hidden, Segments } from './controls.tsx';
import { Help, SpeedField } from './Help.tsx';
import { useConfirm, useHold, useServer } from './hooks.ts';
import { Icon, type IconName } from './icons.tsx';
import { LookSheet } from './LookSheet.tsx';
import { Btn, Cover, Cut } from './paper.tsx';
import { Scanner } from './Scanner.tsx';
import { Sheet } from './Sheet.tsx';
import { Tutorial } from './Tutorial.tsx';

type Open = 'settings' | 'look' | 'sync' | 'scan' | 'scan-sync' | 'install' | 'cast' | 'help' | 'tutorial' | null;
/** Written by the build from package.json. */
declare const __VERSION__: string;

export function Home() {
  const { session, storage, hosts, prefs, account, presence } = useApp();
  const [open, setOpen] = useState<Open>(null);
  const [editing, setEditing] = useState<string | null>(null);
  const [elsewhere, setElsewhere] = useState<DeskAddress | null>(null);
  const [favourites, setFavourites] = useState(false);
  const reach = useServer();
  const online = useSyncExternalStore(presence?.subscribe ?? never, presence?.state ?? nobody);
  useEffect(() => presence?.watch(), [presence]);
  const touch = byTouch();
  const casts = useMember(account) && canAirPlay();
  const list = favourites ? hosts.filter((h) => h.favorite) : hosts;
  const edited = hosts.find((h) => h.id === editing);
  const [joining, setJoining] = useState('');
  const close = () => {
    setOpen(null);
    setJoining('');
  };
  const go = (a: DeskAddress) => (a.server && a.server !== location.origin ? setElsewhere(a) : session.connect(a.hostId, a.password));
  const scanned = (code: ScannedCode | null) => {
    if (code && 'sync' in code) {
      setJoining(code.sync);
      return setOpen('sync');
    }
    setOpen(open === 'scan-sync' ? 'sync' : null);
    if (code) go(code.computer);
  };

  return (
    <main className="page home">
      <header className="top">
        {account && <AccountEntry account={account} />}
        <span className="spring" />
        <div className="top-buttons">
        {touch && (
          <button className="icon-btn" aria-label={t('掃描 QR code')} title={t('掃描 QR code')} onClick={() => setOpen('scan')}>
            <Icon name="scan" />
          </button>
        )}
        <button className="icon-btn" aria-label={t('設定')} title={t('設定')} onClick={() => setOpen('settings')}>
          <Icon name="gear" />
        </button>
        </div>
      </header>
      <h1 className="home-title">JRYDesk</h1>
      <p className="reach" role="status">
        {reach === 'offline' && withCode(t('連不上伺服器'), 'server-unreachable')}
      </p>
      <div className="address-row">
        <AddressForm onSubmit={go} />
      </div>
      <section className="wall" aria-label={t('遠端裝置')}>
        <div className="wall-head">
          <h2>{t('遠端裝置')}</h2>
          <Segments label={t('篩選')} value={favourites ? 'favourites' : 'recent'} onPick={(v) => setFavourites(v === 'favourites')} items={[['recent', t('最近')], ['favourites', t('最愛')]]} />
        </div>
        {list.length > 0 ? (
          <ul className="tiles-wall">
            {list.map((h) => (
              <HostTile key={h.id} host={h} online={online.get(h.id)} onOpen={() => session.connect(h.id)} onEdit={() => setEditing(h.id)} />
            ))}
          </ul>
        ) : favourites ? (
          <p className="empty muted">{t('還沒有最愛的電腦')}</p>
        ) : (
          <div className="nobody">
            <Icon name="display" />
            <h3>{t('還沒有裝置')}</h3>
            <p className="muted">{touch ? t('在電腦上開啟 JRYDesk，再掃描 QR code') : t('在上方輸入對方 JRYDesk 顯示的 ID')}</p>
            {touch && (
              <Btn onClick={() => setOpen('scan')}>
                <Icon name="scan" />
                {t('掃描 QR code')}
              </Btn>
            )}
          </div>
        )}
        {casts && (
          <button className="cast-row sheeted" aria-haspopup="dialog" onClick={() => setOpen('cast')}>
            <Cut round={14} />
            <Icon name="airplay" />
            <span>
              <strong>{t('投影到電腦')}</strong>
              <small>AirPlay</small>
            </span>
            <Icon name="chevron" />
          </button>
        )}
        {installWay() && !prefs.installDismissed && (
          <aside className="install sheeted">
            <Cut />
            <Icon name="addSquare" />
            <button className="install-open" onClick={() => setOpen('install')}>
              <strong>{t('加入主畫面')}</strong>
            </button>
            <button className="icon-btn" aria-label={t('不再顯示')} title={t('不再顯示')} onClick={() => storage.setPrefs({ installDismissed: true })}>
              <Icon name="close" />
            </button>
          </aside>
        )}
      </section>
      {edited && <HostSheet key={edited.id} host={edited} onClose={() => setEditing(null)} />}
      {elsewhere && <ElsewhereSheet address={elsewhere} onClose={() => setElsewhere(null)} />}
      {open === 'settings' && <SettingsSheet onClose={close} onOpen={setOpen} />}
      {open === 'look' && <LookSheet onClose={close} onBack={() => setOpen('settings')} />}
      {open === 'sync' && <BookSheet joining={joining} onClose={close} onScan={() => setOpen('scan-sync')} />}
      {(open === 'scan' || open === 'scan-sync') && <Scanner syncOnly={open === 'scan-sync'} onDone={scanned} />}
      {open === 'install' && <InstallSheet onClose={close} />}
      {open === 'cast' && <CastSheet onClose={close} />}
      {open === 'help' && <Help onClose={close} onTutorial={() => setOpen('tutorial')} />}
      {open === 'tutorial' && <Tutorial onClose={close} />}
    </main>
  );
}

function AddressForm({ onSubmit }: { onSubmit(a: DeskAddress): void }) {
  const [value, setValue] = useState('');
  const [error, setError] = useState('');
  const ref = useRef<HTMLInputElement>(null);
  const caret = useRef<number | null>(null);
  // Reformatting moves the caret to the end; put it back next to the digit it was at.
  useLayoutEffect(() => {
    if (caret.current !== null) ref.current?.setSelectionRange(caret.current, caret.current);
    caret.current = null;
  });
  return (
    <form
      className="address sheeted"
      noValidate
      onSubmit={(e) => {
        e.preventDefault();
        const address = parseDeskAddress(value);
        if (address) return onSubmit(address);
        setError(value.trim() ? withCode(t('ID 不正確'), 'address:id') : '');
        ref.current?.focus();
      }}
    >
      <Cut round={16} />
      <div className="address-line">
        <input
          aria-label={t('遠端裝置的 ID')}
          ref={ref}
          inputMode="numeric"
          autoComplete="off"
          autoCorrect="off"
          autoCapitalize="none"
          spellCheck={false}
          enterKeyHint="go"
          maxLength={1024}
          className={/[^\d\s]/.test(value) ? 'long' : ''}
          placeholder={t('輸入遠端裝置的 ID')}
          aria-invalid={error !== ''}
          aria-describedby="host-id-error"
          value={value}
          onChange={(e) => {
            const raw = e.target.value;
            setError('');
            // Letters mean an address or a link, which is left as it is.
            if (/[^\d\s-]/.test(raw)) return setValue(raw);
            const before = raw.slice(0, e.target.selectionStart ?? raw.length).replace(/\D/g, '').length;
            const next = formatPartialId(raw);
            caret.current = digitCaret(next, before);
            setValue(next);
          }}
        />
        <Btn kind="main" type="submit">
          {t('連線')}
        </Btn>
      </div>
      <p id="host-id-error" className="error" role="alert">
        {error}
      </p>
    </form>
  );
}

const never = () => () => {};
const EMPTY: ReadonlyMap<string, boolean> = new Map();
const nobody = () => EMPTY;

/** `online`: undefined when nobody can tell. */
function HostTile({ host, online, onOpen, onEdit }: { host: KnownHost; online: boolean | undefined; onOpen(): void; onEdit(): void }) {
  const hold = useHold(onEdit);
  const name = host.alias || host.name;
  return (
    <li className={`host${online === false ? ' off' : ''}`}>
      <button className="host-open" onClick={onOpen} {...hold}>
        <span className="host-art">
          <Cover hostId={host.id} />
          {online !== undefined && <b className={online ? 'online' : 'offline'}>{online ? t('上線') : t('離線')}</b>}
        </span>
        <strong>
          <span>{name}</span>
          {host.favorite && (
            <>
              <Icon name="star" />
              <Hidden>{t('最愛')}</Hidden>
            </>
          )}
        </strong>
        <small>
          <span>{host.lastAt ? when(host.lastAt) : formatHostId(host.id)}</span>
        </small>
      </button>
      <button className="icon-btn host-more" aria-label={t('{name} 的選項', { name })} title={t('{name} 的選項', { name })} onClick={onEdit}>
        <Icon name="more" />
      </button>
    </li>
  );
}

function HostSheet({ host, onClose }: { host: KnownHost; onClose(): void }) {
  const { session, storage } = useApp();
  const [alias, setAlias] = useState(host.alias ?? '');
  const trusted = storage.token('trusted', host.id) !== null;
  const [asking, remove] = useConfirm(() => {
    storage.removeHost(host.id);
    onClose();
  });
  return (
    <Sheet title={host.alias || host.name} onClose={onClose}>
      <form
        className="stack"
        onSubmit={(e) => {
          e.preventDefault();
          storage.updateHost(host.id, { alias: alias.trim() });
          onClose();
        }}
      >
        <div className="host-head">
          <span className="host-art">
            <Cover hostId={host.id} />
          </span>
          <p className="digits muted">{formatHostId(host.id)}</p>
        </div>
        <label className="field">
          <span>{t('顯示名稱')}</span>
          <input value={alias} maxLength={40} placeholder={host.name} onChange={(e) => setAlias(e.target.value)} />
        </label>
        <Check label={t('我的最愛')} checked={host.favorite} onChange={(favorite) => storage.updateHost(host.id, { favorite })} />
        {host.wake && (
          <Btn
            className="wide"
            onClick={() => {
              onClose();
              session.wake(host.id);
            }}
          >
            <Icon name="power" />
            {t('喚醒並連線')}
          </Btn>
        )}
        <div className="links">
          {trusted ? (
            <button type="button" className="link" onClick={() => storage.setToken('trusted', host.id, null)}>
              {t('忘記登入')}
            </button>
          ) : (
            <span />
          )}
          <button type="button" className="link bad" onClick={remove}>
            {asking ? t('確定移除？') : t('從清單移除')}
          </button>
        </div>
        <Btn kind="go" type="submit" className="wide">
          {t('儲存')}
        </Btn>
      </form>
    </Sheet>
  );
}

/** This page can only talk to the server it came from. */
function ElsewhereSheet({ address, onClose }: { address: DeskAddress; onClose(): void }) {
  const server = address.server!;
  const name = server.replace(/^https?:\/\//, '');
  return (
    <Sheet title={t('這台電腦在另一個伺服器')} onClose={onClose}>
      <div className="stack">
        <p>
          <strong className="digits">{formatDeskAddress(address)}</strong>
        </p>
        <p className="muted">{t('只開啟你信任的伺服器。')}</p>
        <Btn
          kind="main"
          className="wide"
          onClick={() => {
            // Behind the #, so that not even that server's log gets to see it.
            const q = new URLSearchParams({ id: address.hostId, ...(address.password ? { pw: address.password } : {}) });
            onClose();
            location.assign(`${server}/#${q}`);
          }}
        >
          {t('開啟 {name}', { name })}
        </Btn>
        <Btn className="wide" onClick={onClose}>
          {t('取消')}
        </Btn>
      </div>
    </Sheet>
  );
}

function Row({ icon, onClick, children }: { icon: IconName; onClick(): void; children: string }) {
  return (
    <button className="row" onClick={onClick}>
      <Icon name={icon} />
      <span>{children}</span>
      <Icon name="chevron" />
    </button>
  );
}

function SettingsSheet({ onClose, onOpen }: { onClose(): void; onOpen(o: Open): void }) {
  const { prefs, storage } = useApp();
  const touch = byTouch();
  return (
    <Sheet title={t('設定')} onClose={onClose}>
      <div className="stack">
        {touch && (
          <section className="group">
            <h3>{t('操作方式')}</h3>
            <div className="group-card">
              <Segments label={t('輸入模式')} value={prefs.mode} onPick={(mode) => storage.setPrefs({ mode })} items={[['trackpad', t('滑鼠模式')], ['touch', t('觸控模式')]]} />
              {prefs.mode === 'trackpad' && <SpeedField />}
              <Row icon="touch" onClick={() => onOpen('tutorial')}>{t('練習手勢')}</Row>
              <Row icon="hand" onClick={() => onOpen('help')}>{t('手勢一覽')}</Row>
            </div>
          </section>
        )}
        <section className="group">
          <h3>{t('一般')}</h3>
          <div className="group-card">
            <Row icon="palette" onClick={() => onOpen('look')}>{t('外觀')}</Row>
            <Row icon="sync" onClick={() => onOpen('sync')}>{t('同步電腦清單')}</Row>
            {!touch && <Row icon="mouse" onClick={() => onOpen('help')}>{t('操作方式')}</Row>}
            {installWay() && <Row icon="addSquare" onClick={() => onOpen('install')}>{t('加入主畫面')}</Row>}
          </div>
        </section>
        <a className="colophon" href="https://desk.jrytw.com/" target="_blank" rel="noopener noreferrer">
          <strong>JRYDesk {__VERSION__}</strong>
          <span>© 2026 JRYTW · {t('以 GPL-3.0 授權開放原始碼')}</span>
          <span className="site">desk.jrytw.com</span>
        </a>
      </div>
    </Sheet>
  );
}

function InstallSheet({ onClose }: { onClose(): void }) {
  const android = installWay() === 'android';
  return (
    <Sheet title={t('加入主畫面')} onClose={onClose}>
      <ol className="steps">
        <li>
          <Icon name={android ? 'more' : 'share'} />
          <span>{android ? t('點瀏覽器右上角的選單') : t('在 Safari 點「分享」')}</span>
        </li>
        <li>
          <Icon name="addSquare" />
          <span>{t('選「加入主畫面」')}</span>
        </li>
        <li>
          <Icon name="check" />
          <span>{android ? t('點「安裝」或「新增」') : t('點「加入」')}</span>
        </li>
      </ol>
    </Sheet>
  );
}

/** iOS itself shows its screen on the computer; no page can start that. */
const CastSheet = ({ onClose }: { onClose(): void }) => (
  <Sheet title={t('投影到電腦')} onClose={onClose}>
    <ol className="group-card cast-steps">
      <li>
        <Icon name="display" />
        <span>{t('在同一個區域網路的電腦開啟 JRYDesk')}</span>
      </li>
      <li>
        <Icon name="switches" />
        <span>{t('打開控制中心，點「螢幕鏡像輸出」')}</span>
      </li>
      <li>
        <Icon name="airplay" />
        <span>{t('選擇你的電腦')}</span>
      </li>
    </ol>
  </Sheet>
);

function when(at: number): string {
  const min = Math.floor((Date.now() - at) / 60_000);
  if (min < 1) return t('剛剛');
  if (min < 60) return t('{n} 分鐘前', { n: min });
  if (min < 24 * 60) return t('{n} 小時前', { n: Math.floor(min / 60) });
  if (min < 7 * 24 * 60) return t('{n} 天前', { n: Math.floor(min / 1440) });
  return dateText(at, { dateStyle: 'short' });
}
