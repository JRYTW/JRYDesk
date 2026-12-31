import '../look.ts';
import { t } from '@jrydesk/i18n';
import type { PromptApi } from '../../shared/ipc.ts';
import { describe } from '../permissions.ts';

declare global {
  interface Window { prompt_: PromptApi }
}

const $ = (id: string) => document.getElementById(id)!;
const yes = $('yes') as HTMLButtonElement;
let role: string | null = null;
let cast = false;

void window.prompt_.info().then((info) => {
  if (!info) return;
  $('name').textContent = info.name;
  for (const e of document.querySelectorAll('.ip')) e.textContent = info.ip;
  cast = info.code !== undefined;
  $('text').hidden = document.querySelector('fieldset')!.hidden = $('may').hidden = cast;
  $('cast').hidden = $('cast-text').hidden = !cast;
  $('code').textContent = info.code ?? '';
  // Without a number there is nothing to compare: the phone was chosen by hand in its own list.
  $('code').hidden = $('compare').hidden = !info.code;
  if (info.code === '') ($('always') as HTMLInputElement).checked = true;
  const choose = (r: (typeof info.roles)[number]) => {
    role = r.id;
    $('may').textContent = describe(r.permissions);
  };
  for (const r of info.roles) {
    const label = document.createElement('label');
    const radio = Object.assign(document.createElement('input'), { type: 'radio', name: 'role', checked: r.id === info.role });
    radio.addEventListener('change', () => choose(r));
    label.append(radio, r.name);
    $('roles').append(label);
    if (radio.checked) choose(r);
  }
  const end = Date.now() + info.seconds * 1000;
  const tick = () => ($('left').textContent = t('{n} 秒', { n: Math.max(0, Math.ceil((end - Date.now()) / 1000)) }));
  tick();
  setInterval(tick, 500);
  // The window may pop up under someone's typing; nothing has focus and accepting takes a moment.
  setTimeout(() => (yes.disabled = role === null && !cast), 800);
});
yes.addEventListener('click', () => window.prompt_.answer(cast ? ($('always') as HTMLInputElement).checked ? 'always' : 'once' : role));
$('no').addEventListener('click', () => window.prompt_.answer(null));
$('block').addEventListener('change', (e) => Number((e.target as HTMLSelectElement).value) && window.prompt_.answer(null, Number((e.target as HTMLSelectElement).value)));
addEventListener('keydown', (e) => e.key === 'Escape' && window.prompt_.answer(null));
