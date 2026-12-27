import { language, t } from '@jrydesk/i18n';
import type { News, NewsKind } from '@jrydesk/protocol';
import type { AppState } from '../../shared/ipc.ts';
import { $, api, make, setText } from './dom.ts';

const KINDS: Record<NewsKind, string> = { news: t('消息'), notice: t('公告'), alert: t('重要') };
const list = $('news');
let known = '';
let opened = '';

const about = (n: News) => `${KINDS[n.kind]} · ${new Date(n.at).toLocaleDateString(language(), { month: 'long', day: 'numeric' })}`;

function card(n: News): HTMLLIElement {
  const li = make('li', n.kind);
  const open = make('button');
  const sign = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  sign.setAttribute('aria-hidden', 'true');
  sign.append(document.createElementNS('http://www.w3.org/2000/svg', 'use'));
  sign.firstElementChild!.setAttribute('href', `#i-${n.kind}`);
  open.append(sign, make('strong', '', n.title));
  if (n.body) open.append(make('span', 'body', n.body));
  const foot = make('span', 'foot');
  foot.append(make('small', '', about(n)));
  if (n.link) foot.append(make('u', '', t('了解更多')));
  open.append(foot);
  if (n.image) {
    // The colour of the kind stays until the picture is there, and when it cannot be had.
    void api.newsPicture(n.image).then((src) => {
      if (!src) return;
      const pic = make('img');
      pic.alt = '';
      pic.src = src;
      open.prepend(pic);
      li.classList.add('pictured');
    });
  }
  open.addEventListener('click', () => void read(n));
  li.append(open);
  return li;
}

async function read(n: News): Promise<void> {
  opened = n.id;
  const pic = $<HTMLImageElement>('news-dialog-picture');
  pic.hidden = true;
  setText('news-dialog-about', about(n));
  setText('news-dialog-title', n.title);
  setText('news-dialog-body', n.body);
  $('news-dialog-link').hidden = !n.link;
  $<HTMLDialogElement>('news-dialog').showModal();
  const src = n.image ? await api.newsPicture(n.image) : null;
  if (!src || opened !== n.id) return;
  pic.src = src;
  pic.hidden = false;
}

export function showNews({ news, settings }: AppState): void {
  $('news-box').hidden = news.length === 0;
  $('news-box').classList.toggle('folded', settings.newsFolded);
  $('news-fold').setAttribute('aria-expanded', String(!settings.newsFolded));
  $('news-body').inert = settings.newsFolded;
  setText('news-latest', settings.newsFolded ? (news[0]?.title ?? '') : '');
  const now = JSON.stringify(news);
  if (now !== known) {
    known = now;
    list.replaceChildren(...news.map(card));
  }
  arrows();
}

/** Only where there is more to see on that side. */
function arrows(): void {
  const rest = list.scrollWidth - list.clientWidth;
  $('news-back').hidden = $('news-on').hidden = rest < 2 || $('news-body').inert;
  $<HTMLButtonElement>('news-back').disabled = list.scrollLeft < 2;
  $<HTMLButtonElement>('news-on').disabled = list.scrollLeft > rest - 2;
}
const turn = (way: number) => list.scrollBy({ left: way * list.clientWidth * 0.8, behavior: matchMedia('(prefers-reduced-motion: reduce)').matches || document.documentElement.hasAttribute('data-calm') ? 'auto' : 'smooth' });
list.addEventListener('scroll', arrows, { passive: true });
new ResizeObserver(arrows).observe(list);
$('news-back').addEventListener('click', () => turn(-1));
$('news-on').addEventListener('click', () => turn(1));
$('news-fold').addEventListener('click', () => void api.setNewsFolded(!$('news-body').inert));
$('news-dialog-link').addEventListener('click', () => void api.openNews(opened));
