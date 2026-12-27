import { t } from '@jrydesk/i18n';
import type { TunnelCloseCode } from '@jrydesk/protocol';
import { useState } from 'react';
import { useApp } from '../app.ts';
import { Icon } from '../ui/icons.tsx';
import { Btn } from '../ui/paper.tsx';
import type { TunnelRule } from './bridge.ts';

const problem = (): Partial<Record<TunnelCloseCode, string>> => ({
  refused: t('對方沒有回應（PD-521）'), unreachable: t('找不到主機（PD-522）'), timeout: t('逾時（PD-523）'),
  denied: t('不允許（PD-524）'), busy: t('連線太多（PD-525）'), error: t('已中斷（PD-526）'),
});
const templates = (): { label: string; rule: Omit<TunnelRule, 'id' | 'on'> }[] => [
  { label: t('遠端桌面'), rule: { localPort: 13389, host: 'localhost', port: 3389 } },
  { label: t('網站'), rule: { localPort: 8080, host: 'localhost', port: 80 } },
];
const EMPTY = { localPort: '', host: 'localhost', port: '' };
type Draft = typeof EMPTY;

const port = (s: string): number | null => (/^\d{1,5}$/.test(s) && Number(s) >= 1 && Number(s) <= 65535 ? Number(s) : null);

/** TCP rules: a port of this PC leads to a program that only the other PC can reach. */
export function TunnelView() {
  const { session, state } = useApp();
  const [draft, setDraft] = useState<Draft>(EMPTY);
  const [error, setError] = useState('');
  const { tunnel } = state;
  if (!tunnel) return null;
  const { rules, states, open, problems } = tunnel;
  const allowed = state.permissions.tunnel;
  const save = (next: TunnelRule[]) => session.tunnel!.setRules(next);
  const add = (rule: Omit<TunnelRule, 'id' | 'on'>) => {
    if (rules.some((r) => r.localPort === rule.localPort)) return setError(t('本機埠 {localPort} 已經有規則了。', { localPort: rule.localPort }));
    setError('');
    setDraft(EMPTY);
    save([...rules, { id: crypto.randomUUID(), ...rule, on: true }]);
  };
  const status = (r: TunnelRule): string => {
    if (!r.on) return t('已關閉');
    if (!allowed) return t('遠端電腦沒有開放 TCP 通道');
    if (states[r.id] === 'in-use') return t('本機埠 {localPort} 使用中（PD-527）', { localPort: r.localPort });
    if (states[r.id] === 'failed') return t('無法使用本機埠 {localPort}', { localPort: r.localPort });
    if (states[r.id] !== 'listening') return t('等待連線');
    if (open[r.id]) return t('使用中，{n} 條連線', { n: open[r.id]! });
    return problem()[problems[r.id]!] ?? t('可以使用');
  };
  const bad = (r: TunnelRule) => r.on && (!allowed || states[r.id] === 'in-use' || states[r.id] === 'failed' || problems[r.id] !== undefined) && !open[r.id];

  return (
    <div className="stack">
      <p className="muted small">{t('本機的 127.0.0.1 埠會連到遠端網路')}</p>
      {rules.length > 0 && (
        <ul className="rules" aria-label={t('規則')}>
          {rules.map((r) => (
            <li key={r.id}>
              <label className="check">
                <input type="checkbox" checked={r.on} onChange={(e) => save(rules.map((x) => (x.id === r.id ? { ...x, on: e.target.checked } : x)))} />
                <span>
                  <span className="digits">
                    127.0.0.1:{r.localPort} → {r.host}:{r.port}
                  </span>
                  <small className={bad(r) ? 'bad' : ''}>{status(r)}</small>
                </span>
              </label>
              <button className="icon-btn" aria-label={t('刪除本機埠 {localPort} 的規則', { localPort: r.localPort })} title={t('刪除本機埠 {localPort} 的規則', { localPort: r.localPort })} onClick={() => save(rules.filter((x) => x.id !== r.id))}>
                <Icon name="trash" />
              </button>
            </li>
          ))}
        </ul>
      )}
      <form
        className="stack rule-form"
        noValidate
        onSubmit={(e) => {
          e.preventDefault();
          const [localPort, remote, host] = [port(draft.localPort), port(draft.port), draft.host.trim()];
          if (!localPort || !remote) return setError(t('埠是 1 到 65535 的數字。'));
          if (!/^[A-Za-z0-9.:_-]{1,253}$/.test(host)) return setError(t('主機不正確（PD-528）'));
          add({ localPort, host, port: remote });
        }}
      >
        <h3>{t('新增規則')}</h3>
        <div className="pair">
          {templates().map(({ label, rule }) => (
            <Btn key={label} onClick={() => add(rule)}>
              {label} {rule.port}
            </Btn>
          ))}
        </div>
        <div className="rule-fields">
          <label className="field">
            <span>{t('本機埠')}</span>
            <input inputMode="numeric" maxLength={5} value={draft.localPort} onChange={(e) => setDraft({ ...draft, localPort: e.target.value })} />
          </label>
          <label className="field">
            <span>{t('遠端主機')}</span>
            <input maxLength={253} spellCheck={false} value={draft.host} onChange={(e) => setDraft({ ...draft, host: e.target.value })} />
          </label>
          <label className="field">
            <span>{t('遠端埠')}</span>
            <input inputMode="numeric" maxLength={5} value={draft.port} onChange={(e) => setDraft({ ...draft, port: e.target.value })} />
          </label>
        </div>
        {error && (
          <p className="error" role="alert">
            {error}
          </p>
        )}
        <Btn kind="go" type="submit">
          <Icon name="add" />
          {t('加入')}
        </Btn>
      </form>
    </div>
  );
}
