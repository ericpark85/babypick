// Unread notifications as a card deck that drops in from the top: one notice at a time, "2 / 5", swipe or ‹ ›
// to page, 열기 goes to it, 확인 marks it read and shows the next one, 모두 확인 clears the deck.
// It opens when the app starts with unread notices (once per new notice) and when a new one arrives while open.
import { api, h, clear, ago, emit, S } from './core.js';

const KIND = { remind: '알림 시간', sitter: 'AI 베이비시터', redflag: '꼭 확인', schedule: '일정', vaccine: '접종', market: '나눔장터', community: '동네 육아방', growth: '성장', chat: 'AI베베', mail: '메일', family: '가족', report: '육아 리포트', supply: '소모품', graduate: '졸업템' };
const SEEN = 'bp_deck_seen';

let deck = null;

export function kindLabel(k) { return KIND[k] || '알림'; }

/** Show unread notices. force: also the ones already shown once (the bell's "넘겨 보기"). */
export async function showDeck({ force = false } = {}) {
  if (deck) { await deck.refresh(); return; }
  const r = await api('/api/notifications').catch(() => null);
  const seen = Number(localStorage.getItem(SEEN) || 0);
  let list = (r?.notifications || []).filter((n) => !n.read_at).slice(0, 12);
  if (!list.length || (!force && list[0].created_at <= seen)) return;
  localStorage.setItem(SEEN, String(list[0].created_at));

  let at = 0;
  const card = h('div', { class: 'deck-card', role: 'group', 'aria-roledescription': '알림 카드' });
  const dots = h('div', { class: 'deck-dots', 'aria-hidden': 'true' });
  const count = h('b', { class: 'deck-count num' });
  const el = h('div', { class: 'deck', role: 'dialog', 'aria-label': '새 알림', 'aria-live': 'polite' },
    h('div', { class: 'deck-head' },
      h('span', null, '새 알림 ', count),
      h('div', { class: 'deck-nav' },
        h('button', { type: 'button', 'aria-label': '이전 알림', onclick: () => go(at - 1) }, '‹'),
        h('button', { type: 'button', 'aria-label': '다음 알림', onclick: () => go(at + 1) }, '›'),
        h('button', { type: 'button', class: 'x', 'aria-label': '닫기', onclick: () => close() }, '✕'))),
    card, dots);

  const unread = () => list.filter((n) => !n.read_at).length;
  function draw(dir = 0) {
    const n = list[at];
    count.textContent = `${at + 1} / ${list.length}`;
    clear(dots).append(...list.map((x, i) => h('i', { class: (i === at ? 'on' : '') + (x.read_at ? ' read' : '') })));
    const link = (n.link || '#today').replace(/^\/app\//, '');
    clear(card).append(
      h('div', { class: 'deck-meta' }, h('span', { class: 'deck-kind k-' + (n.kind || 'x') }, kindLabel(n.kind)), h('small', null, ago(n.created_at))),
      h('b', { class: 'deck-title' }, n.title),
      n.body ? h('p', { class: 'deck-body' }, n.body) : null,
      h('div', { class: 'deck-acts' },
        h('button', { type: 'button', class: 'btn small primary', onclick: () => { read(n); close(); location.hash = link.startsWith('#') ? link : '#' + link; } }, '열기'),
        h('button', { type: 'button', class: 'btn small', onclick: () => { read(n); if (unread()) go(nextUnread()); else close(); } }, n.read_at ? '다음' : '확인'),
        list.length > 1 ? h('button', { type: 'button', class: 'linkbtn', onclick: () => { readAll(); close(); } }, '모두 확인') : null));
    card.classList.remove('in-l', 'in-r'); void card.offsetWidth;
    if (dir) card.classList.add(dir > 0 ? 'in-r' : 'in-l');
  }
  const nextUnread = () => { for (let k = 1; k <= list.length; k++) { const j = (at + k) % list.length; if (!list[j].read_at) return j; } return at; };
  function go(i) { if (!list.length) return; const j = (i + list.length) % list.length; const dir = j > at || (at === list.length - 1 && j === 0) ? 1 : -1; at = j; draw(dir); }
  function read(n) {
    if (n.read_at) return;
    n.read_at = Date.now();
    api('/api/notifications/read', { body: { id: n.id } }).catch(() => {});
    if (S.me) emit('unread', Math.max(0, (S.me.unread || 1) - 1));
  }
  function readAll() { list.forEach((n) => { n.read_at = n.read_at || Date.now(); }); api('/api/notifications/read', { body: {} }).catch(() => {}); emit('unread', 0); }
  function close() {
    el.classList.add('out'); document.removeEventListener('keydown', onKey);
    setTimeout(() => el.remove(), 220); deck = null;
  }
  const onKey = (e) => { if (e.key === 'ArrowRight') go(at + 1); if (e.key === 'ArrowLeft') go(at - 1); if (e.key === 'Escape') close(); };
  document.addEventListener('keydown', onKey);
  // swipe: sideways pages, up closes
  let x0 = null, y0 = null;
  card.addEventListener('touchstart', (e) => { x0 = e.touches[0].clientX; y0 = e.touches[0].clientY; }, { passive: true });
  card.addEventListener('touchend', (e) => {
    if (x0 === null) return;
    const dx = e.changedTouches[0].clientX - x0, dy = e.changedTouches[0].clientY - y0;
    if (Math.abs(dx) > 45 && Math.abs(dx) > Math.abs(dy)) go(at + (dx < 0 ? 1 : -1));
    else if (dy < -45) close();
    x0 = null;
  });

  deck = {
    async refresh() {
      const r2 = await api('/api/notifications').catch(() => null);
      const fresh = (r2?.notifications || []).filter((n) => !n.read_at && !list.some((x) => x.id === n.id));
      if (!fresh.length) return;
      list = [...fresh, ...list].slice(0, 12); at = 0;
      localStorage.setItem(SEEN, String(list[0].created_at));
      draw(-1);
    },
  };
  draw();
  document.body.append(el);
}
