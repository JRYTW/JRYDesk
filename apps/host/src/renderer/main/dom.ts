import { language, t } from '@jrydesk/i18n';
import type { PermissionKey, Permissions } from '@jrydesk/protocol';
import type { MainApi } from '../../shared/ipc.ts';
import type { Role } from '../../shared/roles.ts';
import { PERMISSIONS } from '../permissions.ts';

declare global {
  interface Window { jrydesk: MainApi }
}

export const api = window.jrydesk;
export const $ = <T extends HTMLElement = HTMLElement>(id: string) => document.getElementById(id) as T;
export const make = <K extends keyof HTMLElementTagNameMap>(tag: K, className = '', text = ''): HTMLElementTagNameMap[K] =>
  Object.assign(document.createElement(tag), { className, textContent: text });

export const setText = (id: string, text: string) => {
  const el = $(id);
  if (el.textContent !== text) el.textContent = text;
};
export function message(id: string, error: string | null, ok: string): void {
  setText(id, error ?? ok);
  $(id).classList.toggle('bad', error !== null);
}

const SVG = 'http://www.w3.org/2000/svg';
export function icon(name: string): SVGElement {
  const svg = document.createElementNS(SVG, 'svg');
  svg.setAttribute('class', 'i');
  svg.setAttribute('aria-hidden', 'true');
  svg.append(document.createElementNS(SVG, 'use'));
  svg.firstElementChild!.setAttribute('href', `#i-${name}`);
  return svg;
}

export const formatTime = (ms: number) => {
  const s = Math.max(0, Math.floor(ms / 1000));
  const two = (n: number) => String(n).padStart(2, '0');
  return `${s >= 3600 ? `${Math.floor(s / 3600)}:` : ''}${two(Math.floor(s / 60) % 60)}:${two(s % 60)}`;
};
export const ago = (at: number) => {
  const m = Math.round((Date.now() - at) / 60_000);
  if (m < 2) return t('剛剛');
  if (m < 60) return t('{n} 分鐘前', { n: m });
  if (m < 60 * 24) return t('{n} 小時前', { n: Math.round(m / 60) });
  return m < 60 * 24 * 7 ? t('{n} 天前', { n: Math.round(m / 60 / 24) }) : new Date(at).toLocaleDateString(language());
};

export function makeSwitches(into: HTMLElement, change: (key: PermissionKey, on: boolean) => Promise<void>): (p: Permissions) => void {
  const boxes = PERMISSIONS.map(([key, label, about]) => {
    const row = make('label', 'switch', label);
    if (about) row.title = about;
    const box = make('input');
    box.type = 'checkbox';
    box.addEventListener('change', () => void change(key, box.checked));
    row.append(box);
    into.append(row);
    return [key, box] as const;
  });
  return (p) => boxes.forEach(([key, box]) => (box.checked = p[key]));
}

/** `extra`: a first choice that is no role; null for none. */
export function showRoles(select: HTMLSelectElement, roles: readonly Role[], value: string, extra: string | null = null): void {
  const key = JSON.stringify([extra, roles.map((r) => [r.id, r.name])]);
  if (select.dataset.key !== key) {
    select.dataset.key = key;
    select.replaceChildren(...(extra === null ? [] : [new Option(extra, '')]), ...roles.map((r) => new Option(r.name, r.id)));
  }
  if (select.value !== value) select.value = value;
}

/** A second click within four seconds does it. Quieter than a dialog, but nothing is lost by a slip. */
export function askTwice(button: HTMLElement, question: string, action: () => void): void {
  if (button.dataset.sure) {
    delete button.dataset.sure;
    return action();
  }
  const usual = button.textContent;
  button.dataset.sure = '1';
  button.textContent = question;
  setTimeout(() => {
    if (!button.dataset.sure) return;
    delete button.dataset.sure;
    button.textContent = usual;
  }, 4000);
}

/** A question of its own, for what costs somebody more than a click to undo. */
export function ask(question: string, yes: string, action: () => void): void {
  const dialog = $<HTMLDialogElement>('ask-dialog');
  setText('ask-title', question);
  setText('ask-yes', yes);
  dialog.returnValue = '';
  dialog.onclose = () => dialog.returnValue === 'yes' && action();
  dialog.showModal();
}

/** Buttons of which one is chosen: the arrow keys move, and only the chosen one is a stop for the tab key. */
export function radios(group: HTMLElement, pick: (value: string) => void): (value: string) => void {
  group.addEventListener('click', (e) => {
    const b = (e.target as HTMLElement).closest<HTMLElement>('[role=radio]');
    if (b) pick(b.dataset.value!);
  });
  group.addEventListener('keydown', (e) => {
    const step = { ArrowRight: 1, ArrowDown: 1, ArrowLeft: -1, ArrowUp: -1 }[e.key];
    if (!step) return;
    e.preventDefault();
    const all = [...group.querySelectorAll<HTMLElement>('[role=radio]')];
    const next = all[(all.indexOf(document.activeElement as HTMLElement) + step + all.length) % all.length]!;
    next.focus();
    pick(next.dataset.value!);
  });
  return (value) => {
    for (const b of group.querySelectorAll<HTMLElement>('[role=radio]')) {
      const on = b.dataset.value === value;
      b.setAttribute('aria-checked', String(on));
      b.tabIndex = on ? 0 : -1;
    }
  };
}

/** Picture of a person: a data: URL that the main process has checked, else a letter, else an outline. */
export function face(into: HTMLElement, picture: string, name: string): void {
  const key = `${picture.length} ${picture.slice(-40)} ${name}`;
  if (into.dataset.key === key) return;
  into.dataset.key = key;
  into.replaceChildren(picture ? Object.assign(new Image(), { src: picture, alt: '' }) : name ? [...name][0]!.toUpperCase() : icon('person'));
}
