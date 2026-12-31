import '../look.ts';
import { t } from '@jrydesk/i18n';
import { installFilters } from '@jrydesk/paper';
import type { IndicatorApi, IndicatorInfo, IndicatorPerson } from '../../shared/ipc.ts';

declare global {
  interface Window { indicator: IndicatorApi }
}

installFilters();
const $ = (id: string) => document.getElementById(id)!;
let ticks: (() => void)[] = [];

const since = (startedAt: number) => {
  const s = Math.max(0, Math.floor((Date.now() - startedAt) / 1000));
  const two = (n: number) => String(n).padStart(2, '0');
  return `${s >= 3600 ? `${Math.floor(s / 3600)}:` : ''}${two(Math.floor(s / 60) % 60)}:${two(s % 60)}`;
};
const make = (tag: string, className = '', text = '') => Object.assign(document.createElement(tag), { className, textContent: text });

function row(p: IndicatorPerson, single: boolean): HTMLElement {
  const li = make('li');
  const text = make('div', 'text');
  const detail = make('span');
  const tick = () => (detail.textContent = [p.name, since(p.startedAt), ...p.notes].join(' · '));
  tick();
  ticks.push(tick);
  if (single) text.append(make('strong', '', t('正在被遠端控制')));
  text.append(detail);
  const stop = make('button', 'btn stop', t('中斷'));
  stop.setAttribute('aria-label', t('中斷「{name}」', { name: p.name }));
  stop.addEventListener('click', () => window.indicator.disconnect(p.id));
  li.append(...(single ? [make('span', 'dot')] : []), text, stop);
  return li;
}

function show({ people, drawing }: IndicatorInfo): void {
  const single = people.length === 1;
  ticks = [];
  document.body.classList.toggle('single', single);
  $('many').hidden = single;
  $('count').textContent = t('{n} 人正在遠端控制', { n: people.length });
  $('drawing').hidden = !drawing;
  $('people').replaceChildren(...people.map((p) => row(p, single)));
}

window.indicator.onInfo(show);
void window.indicator.info().then(show);
setInterval(() => ticks.forEach((t) => t()), 1000);
$('clear').addEventListener('click', () => window.indicator.clearDrawing());
$('stop-all').addEventListener('click', () => window.indicator.disconnect());
