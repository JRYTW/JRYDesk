import { t } from '@jrydesk/i18n';
import { memberArt } from '@jrydesk/paper';
import { formatLicence, type AccountDevice, type Me, type Plan } from '@jrydesk/protocol';
import { useEffect, useState, useSyncExternalStore } from 'react';
import { useApp } from '../app.ts';
import { dateText } from '../lib/text.ts';
import { accountErrorText, type Account, type AccountState } from '../session/account.ts';
import { Avatar } from './Avatar.tsx';
import { useConfirm } from './hooks.ts';
import { Icon } from './icons.tsx';
import { Btn } from './paper.tsx';
import { Sheet } from './Sheet.tsx';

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
          <Btn disabled={busy} onClick={() => void account.signOut()}>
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
      {who && <Erase account={account} busy={busy} />}
    </div>
  );
}

const ART = { __html: memberArt() };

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
  const [asking, drop] = useConfirm(onDrop);
  return (
    <li>
      <Icon name={d.kind === 'windows' ? 'display' : d.kind === 'web' ? 'globe' : 'phone'} />
      <span className="entry-text">
        <span>{d.name}</span>
        <small className="muted">{d.current ? t('這台裝置') : d.online ? t('上線') : t('上次使用：{date}', { date: dateText(d.seenAt) })}</small>
      </span>
      {!d.current && (
        <button className="link bad" disabled={busy} aria-label={t('登出 {name}', { name: d.name })} onClick={drop}>
          {asking ? t('確定登出？') : t('登出')}
        </button>
      )}
    </li>
  );
}

function Erase({ account, busy }: { account: Account; busy: boolean }) {
  const [asked, setAsked] = useState(false);
  if (!asked) {
    return (
      <div className="links">
        <button className="link bad" onClick={() => setAsked(true)}>
          {t('刪除帳戶')}
        </button>
      </div>
    );
  }
  return (
    <div className="stack" role="group" aria-label={t('刪除帳戶')}>
      <p>{t('帳戶、裝置和同步的電腦清單會從伺服器刪除，無法復原。')}</p>
      <div className="pair">
        <Btn autoFocus onClick={() => setAsked(false)}>
          {t('取消')}
        </Btn>
        <Btn kind="stop" disabled={busy} onClick={() => void account.erase()}>
          {t('刪除帳戶')}
        </Btn>
      </div>
    </div>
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
