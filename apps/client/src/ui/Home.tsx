import { t } from '@jrydesk/i18n';
import { formatDeskAddress, formatHostId, parseDeskAddress, type DeskAddress } from '@jrydesk/protocol';
import { useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore } from 'react';
import { useApp } from '../app.ts';
import { isStandalone } from '../lib/env.ts';
import { digitCaret, formatPartialId } from '../lib/id.ts';
import type { KnownHost } from '../lib/storage.ts';
import { dateText } from '../lib/text.ts';
import { withCode } from '../session/failures.ts';
import { AccountEntry } from './AccountSheet.tsx';
import { BookSheet } from './BookSheet.tsx';
import { Check, Hidden, Segments } from './controls.tsx';
import { Help, ModePicker, SpeedField } from './Help.tsx';
import { useConfirm, useHold, useServer } from './hooks.ts';
import { Icon, Logo } from './icons.tsx';
import { LookSheet } from './LookSheet.tsx';
import { Btn, Cover, Cut } from './paper.tsx';
import { Sheet } from './Sheet.tsx';
import { Tutorial } from './Tutorial.tsx';

type Open = 'settings' | 'look' | 'sync' | 'scan' | 'install' | 'help' | 'tutorial' | null;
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
  const list = favourites ? hosts.filter((h) => h.favorite) : hosts;
  const edited = hosts.find((h) => h.id === editing);
  const close = () => setOpen(null);

  return (
    <main className="page home">
      <header className="top">
        <Logo />
        <h1>JRYDesk</h1>
        <span className="spring" />
        {account && <AccountEntry account={account} />}
        <button className="icon-btn" aria-label={t('設定')} title={t('設定')} onClick={() => setOpen('settings')}>
          <Icon name="gear" />
        </button>
      </header>
      <p className="reach" role="status">
        {reach === 'offline' && withCode(t('連不上伺服器'), 'server-unreachable')}
      </p>
      <div className="address-row">
        <AddressForm
          onScan={() => setOpen('scan')}
          onSubmit={(a) => (a.server && a.server !== location.origin ? setElsewhere(a) : session.connect(a.hostId, a.password))}
        />
      </div>
      <section className="wall" aria-label={t('遠端電腦')}>
        <div className="wall-head">
          <h2>{t('遠端電腦')}</h2>
          <Segments label={t('篩選')} value={favourites ? 'favourites' : 'recent'} onPick={(v) => setFavourites(v === 'favourites')} items={[['recent', t('最近')], ['favourites', t('最愛')]]} />
        </div>
        {list.length > 0 ? (
          <ul className="tiles-wall">
            {list.map((h) => (
              <HostTile key={h.id} host={h} online={online.get(h.id)} onOpen={() => session.connect(h.id)} onEdit={() => setEditing(h.id)} />
            ))}
          </ul>
        ) : (
          <p className="empty muted">
            {favourites ? t('還沒有最愛的電腦') : t('輸入電腦上 JRYDesk 顯示的 ID')}
          </p>
        )}
        {!isStandalone() && !prefs.installDismissed && (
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
      {open === 'sync' && <BookSheet onClose={close} />}
      {open === 'scan' && <ScanSheet onClose={close} />}
      {open === 'install' && <InstallSheet onClose={close} />}
      {open === 'help' && <Help onClose={close} onTutorial={() => setOpen('tutorial')} />}
      {open === 'tutorial' && <Tutorial onClose={close} />}
    </main>
  );
}

function AddressForm({ onSubmit, onScan }: { onSubmit(a: DeskAddress): void; onScan(): void }) {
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
          aria-label={t('遠端電腦的 ID')}
          ref={ref}
          inputMode="numeric"
          autoComplete="off"
          autoCorrect="off"
          autoCapitalize="none"
          spellCheck={false}
          enterKeyHint="go"
          maxLength={1024}
          className={/[^\d\s]/.test(value) ? 'long' : ''}
          placeholder={t('輸入遠端電腦的 ID')}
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
        <button type="button" className="icon-btn" aria-label={t('掃描 QR code')} title={t('掃描 QR code')} onClick={onScan}>
          <Icon name="scan" />
        </button>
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
          {online !== undefined && <b className={online ? 'online' : 'offline'}>{online ? t('上線') : t('離線')}</b>}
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

function SettingsSheet({ onClose, onOpen }: { onClose(): void; onOpen(o: Open): void }) {
  const { prefs, storage } = useApp();
  return (
    <Sheet title={t('設定')} onClose={onClose}>
      <div className="stack">
        <div className="field">
          <span>{t('輸入模式')}</span>
          <ModePicker value={prefs.mode} onChange={(mode) => storage.setPrefs({ mode })} />
        </div>
        {prefs.mode === 'trackpad' && <SpeedField />}
        <div className="rows">
          <button className="row" onClick={() => onOpen('look')}>
            <Icon name="palette" />
            {t('外觀')}
          </button>
          <button className="row" onClick={() => onOpen('sync')}>
            <Icon name="sync" />
            {t('同步電腦清單')}
          </button>
          <button className="row" onClick={() => onOpen('tutorial')}>
            <Icon name="touch" />
            {t('練習手勢')}
          </button>
          <button className="row" onClick={() => onOpen('help')}>
            <Icon name="hand" />
            {t('手勢一覽')}
          </button>
          {!isStandalone() && (
            <button className="row" onClick={() => onOpen('install')}>
              <Icon name="addSquare" />
              {t('加入主畫面')}
            </button>
          )}
        </div>
        <a className="colophon" href="https://desk.jrytw.com/" target="_blank" rel="noopener noreferrer">
          <strong>JRYDesk {__VERSION__}</strong>
          <span>© 2026 JRYTW · {t('以 GPL-3.0 授權開放原始碼')}</span>
          <span className="site">desk.jrytw.com</span>
        </a>
      </div>
    </Sheet>
  );
}

function ScanSheet({ onClose }: { onClose(): void }) {
  return (
    <Sheet title={t('掃描 QR code')} onClose={onClose}>
      <ol className="steps">
        <li>
          <Icon name="display" />
          <span>{t('在電腦的 JRYDesk 按 QR code 圖示')}</span>
        </li>
        <li>
          <Icon name="scan" />
          <span>{t('用手機的「相機」對準它')}</span>
        </li>
        <li>
          <Icon name="touch" />
          <span>{t('點一下跳出的連結')}</span>
        </li>
      </ol>
    </Sheet>
  );
}

function InstallSheet({ onClose }: { onClose(): void }) {
  return (
    <Sheet title={t('加入主畫面')} onClose={onClose}>
      <ol className="steps">
        <li>
          <Icon name="share" />
          <span>{t('在 Safari 點「分享」')}</span>
        </li>
        <li>
          <Icon name="addSquare" />
          <span>{t('選「加入主畫面」')}</span>
        </li>
        <li>
          <Icon name="check" />
          <span>{t('點「加入」')}</span>
        </li>
      </ol>
    </Sheet>
  );
}

function when(at: number): string {
  const min = Math.floor((Date.now() - at) / 60_000);
  if (min < 1) return t('剛剛');
  if (min < 60) return t('{n} 分鐘前', { n: min });
  if (min < 24 * 60) return t('{n} 小時前', { n: Math.floor(min / 60) });
  if (min < 7 * 24 * 60) return t('{n} 天前', { n: Math.floor(min / 1440) });
  return dateText(at, { dateStyle: 'short' });
}
