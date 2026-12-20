// 앱 설치 card for 홈 and 마이페이지, on top of /assets/install.js (window.bpInstall).
import { h, sheet, toast } from './core.js';

const I = () => window.bpInstall;
const HIDE = 'bp_install_hide';

export function canInstall() {
  const i = I();
  return !!i && !i.installed();
}

/** The steps sheet (iPhone, Samsung Internet, in-app browsers, or when the browser has no install dialog). */
export function installSheet() {
  const i = I();
  const inapp = i.platform() === 'inapp';
  sheet('베이비픽 앱 설치', (close) => h('div', null,
    h('ol', { class: 'inst-steps' }, ...i.steps().map((s) => h('li', null, s))),
    inapp ? h('button', { class: 'btn primary block', onclick: () => { if (!i.openInBrowser()) close(); } }, '다른 브라우저로 열기') : null,
    h('p', { class: 'muted', style: { fontSize: '13px', margin: '12px 0 0' } }, '설치하면 앱 목록과 홈 화면에서 바로 열리고, 앱을 닫아도 알림을 받을 수 있어요.')));
}

export async function install() {
  const r = await I().prompt();
  if (r === 'manual') installSheet();
  else if (r === 'installed') toast('설치했어요. 앱 목록이나 홈 화면에서 베이비픽을 열어 주세요.');
}

/** opts.home: the 홈 version, which can be put away for 30 days. Null when installed already. */
export function installCard(opts = {}) {
  if (!canInstall()) return null;
  if (opts.home) {
    const until = Number(localStorage.getItem(HIDE) || 0);
    if (until > Date.now()) return null;
  }
  const i = I();
  const ios = i.platform().startsWith('ios');
  const card = h('div', { class: 'card inst-card' },
    h('div', { class: 'grow' },
      h('b', null, '베이비픽을 앱으로 설치해요'),
      h('small', { class: 'muted' }, ios ? 'Safari 공유 버튼 → ‘홈 화면에 추가’로 설치하면 알림도 받을 수 있어요.' : '앱 목록에서 바로 열고, 앱을 닫아도 알림을 받아요.')),
    h('div', { class: 'inst-acts' },
      h('button', { class: 'btn primary small', onclick: install }, ios ? '설치 방법' : '앱 설치'),
      opts.home ? h('button', { class: 'linkbtn', onclick: () => { localStorage.setItem(HIDE, String(Date.now() + 30 * 864e5)); card.remove(); } }, '나중에') : null));
  i.onChange(() => { if (!canInstall()) card.remove(); });
  return card;
}
