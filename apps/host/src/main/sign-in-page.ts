import { randomBytes } from 'node:crypto';
import { language, t } from '@jrydesk/i18n';
import type { Look } from '@jrydesk/paper';

/** Opens the program from a page; the installer tells Windows about it (installer.nsh). It carries nothing. */
export const OPEN_SCHEME = 'jrydesk-open';

/** How the last page of a sign-in looks. */
export interface PageLook {
  look: Look;
  /** The text of paper.css. */
  css: string;
  /** Windows knows OPEN_SCHEME, so that the page can go on to the program by itself. */
  opens: boolean;
}
/** What the browser shows at last. `who`: whose account it is, after a sign-in. */
export interface PageEnd { good: boolean; title: string; who?: { name: string; picture: string } | undefined }

const escape = (s: string) => s.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
const LOGO = '<svg class="logo" viewBox="0 0 16 16" shape-rendering="crispEdges" aria-hidden="true"><path fill="#0a0a0a" d="M0 0h16v16H0z"/><path fill="#f4f4ef" d="M9 3h3v10H9zM4 10h8v3H4zM4 8h3v5H4z"/><path fill="#ff4b1f" d="M4 3h3v3H4z"/></svg>';
const STYLE = `
*{box-sizing:border-box;margin:0}
body{min-height:100vh;display:grid;grid-template-rows:auto 1fr auto;justify-items:center;padding:28px 24px;background:var(--table);color:var(--ink);font:15px/1.6 "Segoe UI Variable Text","Segoe UI","Microsoft JhengHei UI",system-ui,sans-serif;overflow-x:hidden}
header{justify-self:start;display:flex;align-items:center;gap:10px;font-weight:700}.logo{width:26px;height:26px;border-radius:5px}
main{align-self:center;display:grid;justify-items:center;width:min(100%,380px);padding:40px 32px 30px;border-radius:20px;text-align:center;animation:come .6s cubic-bezier(.2,.9,.25,1) both}
.mark{position:relative;width:96px;height:96px;margin-bottom:24px}.mark>svg{position:absolute;inset:0;width:100%;height:100%;fill:none;stroke-linecap:round;stroke-linejoin:round}
.ring{stroke:var(--sheet-2);stroke-width:4}.turn{stroke:var(--tone);stroke-width:4;stroke-dasharray:1;stroke-dashoffset:0;rotate:-90deg;transform-origin:center;animation:draw .9s .25s cubic-bezier(.6,0,.2,1) backwards}
.sign{stroke:var(--tone);stroke-width:5.5;stroke-dasharray:1;animation:draw .4s 1s ease-out backwards}
.face{position:absolute;inset:9px;border-radius:50%;display:grid;place-items:center;overflow:hidden;background:var(--sheet-2);font-size:30px;font-weight:600}.face img{width:100%;height:100%;object-fit:cover}
.badge{position:absolute;right:-2px;bottom:-2px;width:32px;height:32px;border-radius:50%;display:grid;place-items:center;background:var(--tone);box-shadow:0 0 0 4px var(--sheet);animation:pop .45s 1s cubic-bezier(.2,.9,.3,1.6) both}.badge svg{width:18px;height:18px;fill:none;stroke:var(--sheet);stroke-width:3;stroke-linecap:round;stroke-linejoin:round}
h1{font-size:23px;line-height:1.35;font-weight:600;text-wrap:balance}p{margin-top:6px;color:var(--ink-2);overflow-wrap:anywhere}
.btn{width:100%;min-height:46px;margin-top:26px;border-radius:12px;text-decoration:none}footer{color:var(--ink-2);font-size:13px}
@keyframes come{from{opacity:0;transform:translateY(18px)}}@keyframes draw{from{stroke-dashoffset:1}}@keyframes pop{from{opacity:0;transform:scale(.3)}}`;

/** A page of its own, because the browser has nothing else from this program: styles, script and picture are in it. */
export function signInPage({ good, title, who }: PageEnd, { look, css, opens }: PageLook): { html: string; headers: Record<string, string> } {
  const nonce = randomBytes(16).toString('base64');
  const goesOn = good && opens;
  const picture = who && /^data:image\/(png|jpeg|webp);base64,[A-Za-z0-9+/=]+$/.test(who.picture) ? `<img src="${who.picture}" alt="">` : who ? escape([...who.name][0]?.toUpperCase() ?? '') : '';
  const mark = who
    ? `<svg viewBox="0 0 96 96"><circle class="ring" cx="48" cy="48" r="45"/><circle class="turn" cx="48" cy="48" r="45" pathLength="1"/></svg><span class="face">${picture}</span><span class="badge"><svg viewBox="0 0 20 20"><path d="M5 10.500l3.500 3.500 6.500-7"/></svg></span>`
    : `<svg viewBox="0 0 96 96"><circle class="ring" cx="48" cy="48" r="45"/><circle class="turn" cx="48" cy="48" r="45" pathLength="1"/><path class="sign" pathLength="1" d="${good ? 'M31 49.500l12 12 23-25' : 'M35 35l26 26M61 35l-26 26'}"/></svg>`;
  const note = goesOn ? t('瀏覽器詢問時，請選擇開啟 JRYDesk') : good ? t('請回到 JRYDesk') : t('請回到 JRYDesk 再試一次');
  const html = `<!doctype html><html lang="${language()}" data-theme="${look.theme}" data-palette="${look.palette}"${look.contrast ? ' data-contrast' : ''}${look.calm ? ' data-calm' : ''}><meta charset="utf-8"><meta name="viewport" content="width=device-width"><title>${escape(title)} · JRYDesk</title>
<style>${css}${STYLE}</style><header>${LOGO}JRYDesk</header>
<main class="paper" style="--round:20px;--tone:var(${good ? '--lagoon' : '--danger'})"><div class="mark" aria-hidden="true">${mark}</div><h1>${escape(title)}</h1>${who ? `<p>${escape(who.name)}</p>` : ''}<p>${escape(note)}</p>${opens ? `<a class="btn main" href="${OPEN_SCHEME}:">${escape(t('開啟 JRYDesk'))}</a>` : ''}</main>
<footer>${escape(t('可以關閉這個分頁'))}</footer>${goesOn ? `<script nonce="${nonce}">setTimeout(()=>{location.href='${OPEN_SCHEME}:'},1500)</script>` : ''}</html>`;
  return {
    html,
    headers: {
      'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff', 'Referrer-Policy': 'no-referrer', Connection: 'close',
      'Content-Security-Policy': `default-src 'none'; style-src 'unsafe-inline'; img-src data:; script-src 'nonce-${nonce}'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'`,
    },
  };
}
