import { perks, t } from '@jrydesk/i18n';
import { PERK_ICONS, letPaperFall, memberArt } from '@jrydesk/paper';
import { formatLicence, type AccountDevice, type Me, type Plan } from '@jrydesk/protocol';
import { useEffect, useRef, useState, useSyncExternalStore, type CSSProperties } from 'react';
import { createPortal } from 'react-dom';
import { useApp } from '../app.ts';
import { dateText } from '../lib/text.ts';
import { accountErrorText, type Account, type AccountState } from '../session/account.ts';
import { Avatar } from './Avatar.tsx';
import { Check } from './controls.tsx';
import { useConfirm } from './hooks.ts';
import { Icon } from './icons.tsx';
import { Btn, Cut } from './paper.tsx';
import { Ask, Sheet, useModal } from './Sheet.tsx';

export const planName = (plan: Plan): string => ({ free: 'Free', paid: 'Pro', admin: 'Admin' })[plan];
const planLine = ({ plan, until }: { plan: Plan; until: number | null }): string => (until === null ? planName(plan) : t('{plan}，到 {date}', { plan: planName(plan), date: dateText(until) }));

/** The way in on the first page. A server without accounts has none. */
export function AccountEntry({ account }: { account: Account }) {
  const { info, me, signedIn } = useSyncExternalStore(account.subscribe, account.state);
  if (!info) return null;
  const name = me?.account ? me.account.name || me.account.email : me?.licence ? t('授權碼') : signedIn ? t('帳戶') : t('未登入');
  return (
    <button className="who-entry" aria-haspopup="dialog" onClick={() => account.show()}>
      <Avatar name={me?.account?.name} picture={me?.account?.picture} />
      <span>
        <strong>{name}</strong>
        {me && (
          <small className="plan-badge" data-plan={me.plan}>
            {planName(me.plan)}
          </small>
        )}
      </span>
    </button>
  );
}

const nothing = () => () => {};
const nobody = () => null;
/** Whether somebody with Pro or more uses this browser. */
export const useMember = (account: Account | null | undefined): boolean => {
  const plan = useSyncExternalStore<AccountState | null>(account?.subscribe ?? nothing, account?.state ?? nobody)?.me?.plan;
  return plan === 'paid' || plan === 'admin';
};

/** Wherever it was asked for: on the first page, in a session, or after one that ended because of the plan. */
export function AccountLayer({ account }: { account: Account }) {
  const state = useSyncExternalStore(account.subscribe, account.state);
  if (!state.shown) return null;
  return (
    <Sheet title={t('帳戶')} onClose={() => account.show(false)}>
      <Content account={account} state={state} />
    </Sheet>
  );
}

function Content({ account, state }: { account: Account; state: AccountState }) {
  const { info, me, busy, error } = state;
  const who = me?.account;
  const [leaving, setLeaving] = useState(false);
  return (
    <div className="stack" aria-busy={busy}>
      {error && (
        <p className="notice bad" role="alert">
          {accountErrorText(error)}
        </p>
      )}
      <div className="account-head">
        <Avatar name={who?.name} picture={who?.picture} />
        <span>
          <strong>{who ? who.name || who.email : t('未登入')}</strong>
          {who && <small>{who.email}</small>}
        </span>
        {who && (
          <Btn disabled={busy} onClick={() => setLeaving(true)}>
            {t('登出')}
          </Btn>
        )}
      </div>
      {me && <MemberCard me={me} />}
      {!who && (info?.signIn ? (
        <Btn kind="main" className="wide" disabled={busy} onClick={() => account.signIn()}>
          <GoogleMark />
          {t('使用 Google 登入')}
        </Btn>
      ) : info && <p className="muted">{t('這個伺服器尚未開放登入')}</p>)}
      <Licence account={account} me={me} busy={busy} />
      {who && <Devices account={account} state={state} />}
      {who && <Erase account={account} state={state} email={who.email} />}
      {leaving && who && <Ask question={t('要登出嗎？')} yes={t('登出')} onYes={() => void account.signOut()} onClose={() => setLeaving(false)} />}
    </div>
  );
}

const ART = { __html: memberArt() };
const ICONS = Object.fromEntries(Object.entries(PERK_ICONS).map(([id, inside]) => [id, { __html: inside }])) as Record<keyof typeof PERK_ICONS, { __html: string }>;

/** What a member has. */
const Perks = () => (
  <ul className="perks">
    {perks().map(({ id, title }, i) => (
      <li key={id} style={{ '--n': i } as CSSProperties}>
        <svg viewBox="0 0 24 24" aria-hidden="true" dangerouslySetInnerHTML={ICONS[id]} />
        <strong>{title}</strong>
      </li>
    ))}
  </ul>
);

/** Once, when this browser belongs to a member for the first time. */
export function UnlockLayer({ account }: { account: Account }) {
  const { storage, prefs } = useApp();
  const { info, me } = useSyncExternalStore(account.subscribe, account.state);
  if (prefs.welcomed || !info?.limits || !me || me.plan === 'free') return null;
  return <Unlock me={me} onClose={() => storage.setPrefs({ welcomed: true })} />;
}

function Unlock({ me, onClose }: { me: Me; onClose(): void }) {
  const ref = useRef<HTMLDivElement>(null);
  const paper = useRef<HTMLCanvasElement>(null);
  useModal(ref);
  useEffect(() => letPaperFall(paper.current!), []);
  const title = t('🎉 恭喜，已解鎖 {plan}', { plan: planName(me.plan) });
  return createPortal(
    <div className="sheet-layer centred">
      <div className="scrim" onClick={onClose} />
      <div ref={ref} className="unlock sheeted" role="dialog" aria-modal="true" aria-label={title} tabIndex={-1} onKeyDown={(e) => e.key === 'Escape' && onClose()}>
        <Cut round={22} />
        <MemberCard me={me} />
        <h2>{title}</h2>
        <Perks />
        <Btn kind="go" className="wide" onClick={onClose}>
          {t('開始使用')}
        </Btn>
        <canvas ref={paper} className="confetti" aria-hidden="true" />
      </div>
    </div>,
    document.getElementById('overlays')!,
  );
}

/** Which plan, like the card of a club. */
function MemberCard({ me }: { me: Me }) {
  return (
    <div className="member" data-plan={me.plan}>
      <svg viewBox="0 0 320 200" aria-hidden="true" dangerouslySetInnerHTML={ART} />
      <span className="brand-name">JRYDesk</span>
      <strong>{planName(me.plan)}</strong>
      <div className="foot">
        <span>{me.account?.name || me.account?.email}</span>
        <span>{me.plan === 'free' ? '' : me.until === null ? t('永久有效') : t('{date} 到期', { date: dateText(me.until) })}</span>
      </div>
    </div>
  );
}

function Licence({ account, me, busy }: { account: Account; me: Me | null; busy: boolean }) {
  const { session } = useApp();
  const [code, setCode] = useState('');
  const [asking, drop] = useConfirm(() => void account.dropLicence());
  if (me?.licence) {
    return (
      <div className="account-row">
        <span>
          <strong>{t('授權碼 …{end}', { end: me.licence.hint })}</strong>
          <small>{planLine(me.licence)}</small>
        </span>
        <button className="link bad" disabled={busy} onClick={drop}>
          {asking ? t('確定移除？') : t('移除')}
        </button>
      </div>
    );
  }
  return (
    <form
      className="field"
      onSubmit={(e) => {
        e.preventDefault();
        void account.activate(code).then((ok) => {
          if (!ok) return;
          setCode('');
          session.toast(t('授權碼已啟用'));
        });
      }}
    >
      <label htmlFor="licence">{t('授權碼')}</label>
      <div className="inline-field">
        <input
          id="licence" className="digits" value={code} maxLength={60} placeholder={formatLicence('X'.repeat(20))}
          autoComplete="off" autoCapitalize="characters" autoCorrect="off" spellCheck={false} enterKeyHint="go"
          onChange={(e) => setCode(e.target.value.toUpperCase())}
        />
        <Btn type="submit" disabled={busy || !code.trim()}>
          {t('啟用')}
        </Btn>
      </div>
    </form>
  );
}

function Devices({ account, state }: { account: Account; state: AccountState }) {
  useEffect(() => {
    if (!state.devices) void account.loadDevices();
  // Once when the sheet opens; the answer may well be a failure.
  }, [account, state.me?.account?.id]);
  return (
    <section>
      <h3>{t('裝置')}</h3>
      <ul className="people">
        {(state.devices ?? []).map((d) => (
          <Device key={d.id} device={d} busy={state.busy} onDrop={() => void account.dropDevice(d.id)} />
        ))}
      </ul>
    </section>
  );
}

function Device({ device: d, busy, onDrop }: { device: AccountDevice; busy: boolean; onDrop(): void }) {
  const [asking, setAsking] = useState(false);
  return (
    <li>
      <Icon name={d.kind === 'windows' ? 'display' : d.kind === 'web' ? 'globe' : 'phone'} />
      <span className="entry-text">
        <span>{d.name}</span>
        <small className="muted">{d.current ? t('這台裝置') : d.online ? t('上線') : t('上次使用：{date}', { date: dateText(d.seenAt) })}</small>
      </span>
      {!d.current && (
        <button className="link bad" disabled={busy} aria-label={t('登出 {name}', { name: d.name })} onClick={() => setAsking(true)}>
          {t('登出')}
        </button>
      )}
      {asking && <Ask question={t('要登出「{name}」嗎？', { name: d.name })} yes={t('登出')} onYes={onDrop} onClose={() => setAsking(false)} />}
    </li>
  );
}

/** What it is, that it is the same person, and that they mean this account: one after the other. */
function Erase({ account, state: { busy, sure }, email }: { account: Account; state: AccountState; email: string }) {
  const [asked, setAsked] = useState(false);
  const [known, setKnown] = useState(false);
  const [typed, setTyped] = useState('');
  // Google sends the browser back to a new page.
  const step = sure ? 3 : asked ? 1 : 0;
  const cancel = () => {
    setAsked(false);
    if (sure) account.show();
  };
  if (!step) {
    return (
      <div className="links">
        <button className="link bad" onClick={() => setAsked(true)}>
          {t('刪除帳戶')}
        </button>
      </div>
    );
  }
  return (
    <form
      className="stack erase" aria-label={t('刪除帳戶')}
      onSubmit={(e) => {
        e.preventDefault();
        if (sure) void account.erase(typed.trim());
        else account.confirm();
      }}
    >
      <h3>{t('刪除帳戶')}</h3>
      {sure ? (
        <label className="field">
          <span>{t('輸入 {email}', { email })}</span>
          <input value={typed} onChange={(e) => setTyped(e.target.value)} type="email" autoComplete="off" autoCapitalize="none" spellCheck={false} maxLength={254} />
        </label>
      ) : (
        <>
          <ul>
            <li>{t('帳戶與所有已登入的裝置')}</li>
            <li>{t('同步的裝置清單')}</li>
            <li>{t('會員資格，除非來自授權碼')}</li>
          </ul>
          <Check label={t('我了解刪除後無法復原')} checked={known} onChange={setKnown} />
          <p className="muted">{t('用這個帳戶的 Google 帳號再登入一次，確認是你本人')}</p>
        </>
      )}
      <div className="pair">
        <Btn onClick={cancel}>{t('取消')}</Btn>
        <Btn kind={sure ? 'stop' : 'main'} type="submit" disabled={busy || (sure ? typed.trim().toLowerCase() !== email.toLowerCase() : !known)}>
          {sure ? t('刪除帳戶') : t('使用 Google 確認')}
        </Btn>
      </div>
    </form>
  );
}

/** Google wants its sign next to its name. */
const GoogleMark = () => (
  <svg className="google" viewBox="0 0 48 48" aria-hidden="true">
    <path fill="#EA4335" d="M24 9.500c3.540 0 6.710 1.220 9.210 3.600l6.850-6.850C35.900 2.380 30.470 0 24 0 14.620 0 6.510 5.380 2.560 13.220l7.980 6.190C12.430 13.720 17.740 9.500 24 9.500z" />
    <path fill="#4285F4" d="M46.980 24.550c0-1.570-.15-3.090-.38-4.550H24v9.020h12.940c-.58 2.960-2.260 5.480-4.780 7.180l7.730 6c4.510-4.180 7.090-10.360 7.090-17.650z" />
    <path fill="#FBBC05" d="M10.530 28.590c-.48-1.450-.76-2.990-.76-4.590s.27-3.140.76-4.590l-7.980-6.190C.92 16.460 0 20.120 0 24c0 3.880.92 7.540 2.560 10.780l7.970-6.190z" />
    <path fill="#34A853" d="M24 48c6.480 0 11.930-2.130 15.890-5.810l-7.730-6c-2.150 1.450-4.920 2.300-8.160 2.300-6.260 0-11.570-4.220-13.470-9.910l-7.980 6.190C6.510 42.620 14.620 48 24 48z" />
  </svg>
);
