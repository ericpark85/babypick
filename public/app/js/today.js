// "오늘" — summary tiles, quick-record buttons, today's timeline, upcoming schedules; plus the full log list.
import { S, api, h, clear, toast, fail, busy, field, sheet, seg, saveLog, on, emit, ago, hm, hm24, md, dday, dur, kstDate, kstMs, CAT_LABEL, catIcon, icon, queue, confirmSheet, choosePhoto, uploadImage, uploadAudio, babyAvatar, withWait } from './core.js';
import { needBaby, render, loadMe } from './main.js';
import { installCard } from './install.js';

const todayStart = () => kstMs(kstDate());

// Easy-UX rules used on this screen (see the design system's "쉬운 사용" page):
//  1. one status + one next step at the top (Toss: show the first thing to do)
//  2. four big care cards, each both shows the state and records with one tap (one-handed use)
//  3. the rest of the record types stay one row below (progressive disclosure)
//  4. timers instead of typing minutes (Huckleberry: quick timer first, details optional)
//  5. numbers come with what they mean ("어제 8번", "열이 조금 있어요")
export async function today(el) {
  if (needBaby(el)) return;
  const mode = homeMode();
  el.append(homeBar(mode));
  if (mode === 'sitter') return sitter(el);
  const b = S.baby;
  const wrap = h('div');
  el.append(wrap);
  const todoBox = h('div');
  import('./sitter.js').then((m) => { todoBox.prepend(m.todoCard(b, { limit: 2 })); }).catch(() => {});
  import('./checklist.js').then((m) => { todoBox.append(m.checkCard(b)); }).catch(() => {});
  let timer = null, last = null;
  const load = async () => {
    const [sm, lg] = await Promise.all([
      api(`/api/summary?baby_id=${b.id}`),
      api(`/api/care?baby_id=${b.id}&from=${todayStart() - 6 * 3600e3}`),
    ]);
    last = [sm, lg.logs || []];
    draw(...last);
  };
  const redraw = () => { if (last) draw(...last); };
  const draw = (sm, logs) => {
    const t = sm.today || {};
    const L = sm.last || {};
    const sleeping = sm.sleeping_since;
    const pending = queue().filter((q) => q.baby_id === b.id);
    const todays = logs.filter((l) => l.logged_at >= todayStart() || (l.category === 'SLEEP' && !l.end_at));
    const shown = todays.slice(0, 3);
    const oneTap = (category, value, label) => busy(async (e) => {
      e?.stopPropagation?.();
      const r = await saveLog({ category, value });
      if (r.offline) return load().catch(() => {});
      undoToast(`${label} 기록했어요`, r.log?.id, load);
      load();
    });
    const wake = busy(async (e) => { e?.stopPropagation?.(); await api('/api/care', { body: { baby_id: b.id, category: 'SLEEP', action: 'end' } }); toast('잘 잤어요! 깬 시간을 적었어요.'); load(); });
    clear(wrap).append(
      (t.max_temp && t.max_temp >= 38) ? h('div', { class: 'notice red', style: { marginBottom: '12px' } },
        h('b', null, `오늘 최고 체온 ${t.max_temp.toFixed(1)}℃`), h('br'),
        (b.age?.days ?? 999) < 100 ? '생후 100일 미만 아기의 38℃ 이상 발열은 바로 진료가 필요할 수 있어요. ' : '처지거나 잘 먹지 않으면 진료를 받아 보세요. ',
        h('a', { href: '#local?filter=night&emergency=1' }, '야간·응급 소아과 보기'), ' · ', h('a', { href: 'tel:119' }, '119')) : null,
      hero(b, sm, load, redraw, wake),
      h('div', { class: 'sec-h' }, h('h3', null, '기록하기'), h('a', { href: '#logs' }, '지난 기록')),
      h('div', { class: 'rec-grid', role: 'group', 'aria-label': '기록하기' },
        btGet()
          ? tile('feed live', ['feed', 'breast'], '다 먹었어요', h('span', { 'data-bt': 'T' }, clock(btSide(btGet(), 'T'))), () => breastFinish(load, redraw))
          : tile('feed', ['feed', 'bottle'], '수유', L.FEEDING ? short(L.FEEDING.at) : `오늘 ${t.feeds || 0}번`, () => feedSheet(null, load, redraw)),
        tile('diaper', ['diaper', 'diaper'], '기저귀', L.DIAPER ? short(L.DIAPER.at) : `쉬 ${t.pee || 0} · 응가 ${t.poo || 0}`, () => diaperSheet(load)),
        sleeping
          ? tile('sleep live', ['sleep', 'sun'], '깼어요', h('span', { 'data-since': sleeping }, clock(Date.now() - sleeping)), wake)
          : tile('sleep', ['sleep', 'moon'], '잠들었어요', L.SLEEP?.end ? (short(L.SLEEP.end) === '방금' ? '방금 깼어요' : `깬 지 ${short(L.SLEEP.end).replace(' 전', '')}`) : `오늘 ${dur(t.sleep_min || 0)}`, oneTap('SLEEP', {}, '잠든 시간')),
        tile('health', ['health', 'thermo'], '체온', t.max_temp ? `${t.max_temp.toFixed(1)}℃` : '안 쟀어요', () => tempSheet(load)),
        tile('food', ['food', 'bowl'], '이유식', L.BABY_FOOD ? short(L.BABY_FOOD.at) : '', () => foodSheet(load)),
        tile('health', ['health', 'pill'], '약', L.MED ? short(L.MED.at) : '', () => medSheet(load)),
        tile('health', ['health', 'doctor'], '접종', '맞힌 접종', busy(() => vaccineSheet(load))),
        tile('more', ['grow', 'note'], '더보기', '유축·키·목욕', () => moreSheet(load, redraw))),
      h('a', { class: 'photo-rec talk-rec', href: '#voice' }, icon('mic'),
        h('span', null, h('b', null, `${b.name}${((c) => c >= 0 && c < 11172 && c % 28)(b.name.charCodeAt(b.name.length - 1) - 0xac00) ? '과' : '와'} 대화하기`), h('small', null, `쓴 말은 ${b.name} 목소리로, ${b.name} 말은 글로`))),
      h('div', { class: 'sec-h' }, h('h3', null, '오늘 할 일'), h('a', { href: '#checklist' }, '체크리스트 ›')),
      todoBox,
      h('div', { class: 'sec-h' }, h('h3', null, `${b.name}의 오늘 기록`), h('a', { href: '#logs' }, '전체 보기')),
      timeline(shown, pending, load),
      todays.length > shown.length ? h('a', { class: 'btn soft block', style: { marginTop: '8px' }, href: '#logs' }, `오늘 기록 ${todays.length}개 모두 보기`) : null,
      (sm.upcoming || []).length ? h('div', { class: 'sec-h' }, h('h3', null, '곧 다가와요'), h('a', { href: '#calendar' }, '캘린더 보기')) : null,
      (sm.upcoming || []).length ? upcoming(sm.upcoming.slice(0, 2)) : null,
      installCard({ home: true }),
      menuGrid(),
    );
  };
  await load();
  const off = on((type, m) => {
    if ((type === 'rt' && (m.type === 'log' || m.type === 'schedule')) || type === 'refresh') { clearTimeout(timer); timer = setTimeout(() => { load().catch(() => {}); todoBox.firstChild?.reload?.(); }, 400); }
  });
  const iv = setInterval(() => load().catch(() => {}), 120000);
  const tick = setInterval(() => tickClocks(wrap), 1000);
  return () => { off(); clearInterval(iv); clearInterval(tick); clearTimeout(timer); };
}

// ---- home bar: which baby (twins, siblings) and which mode (대시보드 · AI 베이비시터) ----------------------
const homeMode = () => (localStorage.getItem('bp_home_mode') === 'sitter' ? 'sitter' : 'board');
export function homeBar(mode) {
  const kids = S.me.babies.length > 1 ? h('div', { class: 'kid-toggle', role: 'group', 'aria-label': '아기 바꾸기' }, ...S.me.babies.map((k) => h('button', {
    type: 'button', class: k.id === S.baby.id ? 'on' : '', 'aria-pressed': String(k.id === S.baby.id),
    onclick: busy(async () => {
      if (k.id === S.baby.id) return;
      await api('/api/me', { method: 'PATCH', body: { current_baby_id: k.id } });
      await loadMe(); render();
    }),
  }, babyAvatar(k, 28), h('span', null, k.name)))) : null;
  // AI 스튜디오 sits beside the two home modes but is its own screen (#studio)
  const modes = h('div', { class: 'mode-toggle' }, seg([['board', '대시보드'], ['sitter', 'AI 베이비시터'], ['studio', 'AI 스튜디오']], mode, (v) => {
    if (v === 'studio') { location.hash = '#studio'; return; }
    localStorage.setItem('bp_home_mode', v);
    if (location.hash.startsWith('#studio')) location.hash = '#today'; else render();
  }));
  return h('div', { class: 'home-bar' }, kids, modes);
}

// 자주 쓰는 메뉴: the screens parents open most, as a plain 4×2 icon grid (no sideways scrolling)
// every menu, grouped the way parents look for things
export const MENU = [
  ['기록·리포트', [['#checklist', ['grow', 'note'], '체크리스트'], ['#weekly', ['grow', 'note'], '육아 리포트'], ['#feedlog', ['feed', 'bottle'], '수유일지'], ['#growth', ['grow', 'ruler'], '성장 그래프']]],
  ['건강·병원', [['#calendar', ['health', 'doctor'], '일정·접종'], ['#local', ['health', 'thermo'], '병원·약국'], ['#reports', ['health', 'pill'], '병원 기록지'], ['#reminders', ['sleep', 'moon'], '알림 시간']]],
  ['먹거리·정보', [['#info', ['grow', 'note'], '육아정보'], ['#info/meals', ['food', 'bowl'], '추천 식단'], ['#foods', ['food', 'bowl'], '첫 음식'], ['#studio', ['feed', 'breast'], 'AI 스튜디오']]],
  ['우리 동네', [['#community', ['grow', 'note'], '동네 육아방'], ['#market', ['food', 'bowl'], '나눔장터'], ['#more/family', ['feed', 'breast'], '가족 공유'], ['#credits', ['grow', 'note'], '크레딧']]],
];
function menuGrid() {
  const go = ([href, ic, label]) => h('a', { href, class: 'mg' }, catIcon(ic), h('span', null, label));
  return h('nav', { class: 'menu-all', 'aria-label': '전체 메뉴' },
    h('div', { class: 'sec-h' }, h('h3', null, '전체 메뉴')),
    ...MENU.map(([title, items]) => h('div', { class: 'menu-group' }, h('small', null, title), h('div', { class: 'menu-grid' }, ...items.map(go)))));
}
// tiles are narrow: "1시간 전" rather than "1시간 19분 전"
function short(at) {
  const m = Math.floor((Date.now() - at) / 60000);
  if (m < 1) return '방금';
  if (m < 60) return `${m}분 전`;
  if (m < 48 * 60) return `${Math.floor(m / 60)}시간 전`;
  return `${Math.floor(m / 1440)}일 전`;
}
// one big record button: icon, what it records, and where things stand (or a live clock)
function tile(cls, ic, label, status, onTap) {
  return h('button', { type: 'button', class: 'rec ' + cls, onclick: onTap, 'aria-label': `${label}${typeof status === 'string' && status ? ', ' + status : ''}` },
    catIcon(ic), h('b', null, label), h('small', null, status || '\u00a0'));
}
// 더보기: the records parents use less often
function moreSheet(reload, redraw) {
  const item = (ic, label, sub, fn) => h('button', { class: 'li', onclick: () => { close(); fn(); } }, catIcon(ic), h('span', { class: 'x' }, h('b', null, label), h('small', { class: 'muted' }, sub)), h('span', { class: 'chev' }, '›'));
  let close = () => {};
  sheet('다른 기록', (c) => { close = c; return h('div', { class: 'list' },
    item(['feed', 'pump'], '유축', '짠 양과 시간', () => feedSheet('pump', reload, redraw)),
    item(['grow', 'ruler'], '키·몸무게', '성장 그래프에 함께 그려져요', () => growthSheet(reload)),
    item(['grow', 'bath'], '목욕', '지금 시간으로 바로 기록해요', async () => { const r = await saveLog({ category: 'BATH', value: {} }); undoToast('목욕 기록했어요', r.log?.id, reload); reload(); }),
    item(['grow', 'note'], '메모', '아기에 대해 적어 두기', () => noteSheet(reload)),
    item(['health', 'bell'], '알림 시간', '수유·약·이유식 알림 정하기 · AI 베이비시터 추천', () => { location.hash = '#reminders'; }),
    item(['grow', 'mic'], '아이와 대화하기', '쓴 말은 아이 목소리로, 아이 말은 글로', () => { location.hash = '#voice'; }),
    item(['health', 'doctor'], '건강 기록', '병원 진료·증상 메모·진료용 요약', () => healthSheet(reload).catch(fail))); });
}

// AI 베이비시터: the home screen becomes a chat. Say what happened ("방금 분유 120 먹었어") and it's recorded;
// ask anything. A thin strip on top still shows the four states, and tapping one opens its usual sheet.
async function sitter(el) {
  const b = S.baby;
  const strip = h('div', { class: 'sitter-strip' });
  const box = h('div', { class: 'sitter bebe-body' });
  const { todoCard } = await import('./sitter.js');
  const todos = todoCard(b, { limit: 1, compact: true, onAsk: (text) => chatRef?.send({ text }) });
  el.append(strip, todos, box);
  document.body.classList.add('sitter-on');
  let chatRef = null;
  const reload = () => { drawStrip().catch(() => {}); todos.reload?.(); };
  const drawStrip = async () => {
    const sm = await api(`/api/summary?baby_id=${b.id}`);
    const t = sm.today || {}, L = sm.last || {};
    const pill = (cls, ic, label, val, fn) => h('button', { type: 'button', class: 'st-pill ' + cls, onclick: fn }, catIcon(ic), h('span', null, h('small', null, label), h('b', null, String(val).replace(/(\d+시간) \d+분 전/, '$1 전')))); // "1시간 12분 전" → "1시간 전" fits the pill
    clear(strip).append(
      pill('feed', ['feed', 'bottle'], `수유 ${t.feeds || 0}번`, L.FEEDING ? ago(L.FEEDING.at) : '아직', () => feedSheet(null, reload, reload)),
      pill('diaper', ['diaper', 'diaper'], `쉬 ${t.pee || 0} · 응가 ${t.poo || 0}`, L.DIAPER ? ago(L.DIAPER.at) : '아직', () => diaperSheet(reload)),
      pill('sleep', ['sleep', 'moon'], sm.sleeping_since ? '자는 중' : '잠', sm.sleeping_since ? dur((Date.now() - sm.sleeping_since) / 60000) : dur(t.sleep_min || 0), () => chatRef?.send({ text: sm.sleeping_since ? '방금 깼어' : '지금 잠들었어' })),
      pill('health', ['health', 'thermo'], '체온', t.max_temp ? `${t.max_temp.toFixed(1)}℃` : '안 쟀어요', () => tempSheet(reload)));
  };
  await reload();
  const { mountChat } = await import('./chat.js');
  const chat = mountChat(box, {
    hello: `안녕하세요, ${b.name}의 AI 베이비시터 AI베베예요.\n있었던 일을 말하듯 적어 주시면 기록해 두고, 궁금한 건 기록을 보고 답해 드려요.`,
    suggest: ['방금 분유 120 먹었어', '쉬 했어', '응가 했어, 노란색', '지금 잠들었어', '방금 깼어', '오늘 어땠는지 알려줘', '이번 주 육아 리포트 써줘'],
    noFocus: true,
    pageScroll: true,
    onReply: () => reload(),
  });
  chatRef = chat;
  const off = on((type, m) => { if ((type === 'rt' && m.type === 'log') || type === 'refresh') reload(); });
  return () => { off(); chat.destroy(); document.body.classList.remove('sitter-on'); };
}

// ---- live clocks -------------------------------------------------------------------------------------
function clock(ms) {
  const s = Math.max(0, Math.floor(ms / 1000)), hh = Math.floor(s / 3600), mm = Math.floor((s % 3600) / 60), ss = s % 60;
  const p = (n) => String(n).padStart(2, '0');
  return hh ? `${hh}시간 ${mm}분` : `${p(mm)}:${p(ss)}`;
}
function tickClocks(root) {
  root.querySelectorAll('[data-since]').forEach((e) => { e.textContent = clock(Date.now() - Number(e.dataset.since)); });
  const bt = btGet();
  if (bt) root.querySelectorAll('[data-bt]').forEach((e) => { e.textContent = clock(btSide(bt, e.dataset.bt)); });
}

// ---- breastfeeding timer (kept on the phone so it survives closing the app) ---------------------------
const btKey = () => 'bp_bt_' + S.baby?.id;
function btGet() { try { return JSON.parse(localStorage.getItem(btKey()) || 'null'); } catch { return null; } }
function btSet(v) { if (v) localStorage.setItem(btKey(), JSON.stringify(v)); else localStorage.removeItem(btKey()); }
function btSide(bt, side) { if (side === 'T') return btSide(bt, 'L') + btSide(bt, 'R'); return (bt[side] || 0) + (bt.side === side ? Date.now() - bt.since : 0); }
function btStart(side) {
  const bt = btGet() || { L: 0, R: 0, started: Date.now() };
  if (bt.side) bt[bt.side] = btSide(bt, bt.side);
  bt.side = side; bt.since = Date.now();
  btSet(bt);
}


// the greeting card: one status, what it means, and the one next step
// ── score rings ─────────────────────────────────────────────────────────────
// Three numbers at the top, each drawn against this baby's own usual: the average of the
// last six days that have any record. No age norms, no grades — "평소" is the baby itself.
const METRIC = {
  feed: { label: '수유', unit: '번', get: (d) => d.feeds || 0, fmt: (v) => `${Math.round(v)}`, long: (v) => `${Math.round(v)}번` },
  sleep: { label: '잠', unit: '시간', get: (d) => d.sleep_min || 0, fmt: (v) => (v / 60).toFixed(v >= 600 ? 0 : 1), long: (v) => dur(v) },
  diaper: { label: '기저귀', unit: '번', get: (d) => (d.pee || 0) + (d.poo || 0), fmt: (v) => `${Math.round(v)}`, long: (v) => `${Math.round(v)}번` },
};
const hasAny = (d) => (d.feeds || 0) + (d.pee || 0) + (d.poo || 0) + (d.sleep_min || 0) > 0;
function usual(week, key) {
  const past = (week || []).slice(0, 6).filter(hasAny);
  if (past.length < 2) return null;
  return past.reduce((a, d) => a + METRIC[key].get(d), 0) / past.length;
}
function dial(cls, frac, inner) {
  const C = 2 * Math.PI * 32;
  const off = C * (1 - Math.max(0, Math.min(1, frac)));
  const el = h('span', { class: 'dial' });
  el.innerHTML = `<svg viewBox="0 0 76 76" aria-hidden="true"><circle class="trk" cx="38" cy="38" r="32"/><circle class="val" cx="38" cy="38" r="32" stroke-dasharray="${C.toFixed(1)}" stroke-dashoffset="${C.toFixed(1)}"/></svg>`;
  el.append(inner);
  requestAnimationFrame(() => requestAnimationFrame(() => { const v = el.querySelector('.val'); if (v) v.style.strokeDashoffset = off.toFixed(1); }));
  return el;
}
function rings(sm, reload, redraw) {
  const t = sm.today || {};
  return h('div', { class: 'rings' }, ...Object.keys(METRIC).map((k) => {
    const m = METRIC[k], v = m.get(t), u = usual(sm.week, k);
    return h('button', { type: 'button', class: 'ring ' + k, 'aria-label': `${m.label} 오늘 ${m.long(v)}${u ? `, 평소 ${m.long(u)}` : ''}. 자세히 보기`, onclick: () => vitalSheet(k, sm, reload, redraw) },
      dial(k, u ? v / u : 0, h('span', { class: 'n' }, m.fmt(v), h('small', null, m.unit))),
      h('span', { class: 'lb' }, m.label),
      h('span', { class: 'bs' }, u ? `평소 ${m.fmt(u)}${m.unit}` : '평소 값 모으는 중'));
  }));
}
const WD = ['일', '월', '화', '수', '목', '금', '토'];
const dayLabel = (iso) => { const [y, mo, d] = iso.split('-').map(Number); const wd = new Date(Date.UTC(y, mo - 1, d)).getUTCDay(); return `${mo}/${d} ${WD[wd]}`; };
function vitalSheet(k, sm, reload, redraw) {
  const m = METRIC[k], week = sm.week || [], t = sm.today || {}, u = usual(week, k);
  const y = week[5] || {};
  const max = Math.max(1, u || 0, ...week.map(m.get)) * 1.1;
  const note = !u ? '이틀 이상 기록이 쌓이면 평소 값과 비교해 드려요.'
    : (() => { const yv = m.get(y); if (!hasAny(y)) return `평소 하루 ${m.long(u)}쯤이에요.`;
      const r = yv / u; return `어제는 ${m.long(yv)}로 ${r > 1.2 ? '평소보다 많았어요' : r < 0.8 ? '평소보다 적었어요' : '평소와 비슷했어요'}. 하루하루 달라도 괜찮아요.`; })();
  const rows = week.map((d, i) => {
    const v = m.get(d), today = i === week.length - 1;
    return h('div', { class: 'day-row' + (today ? ' today' : '') },
      h('span', { class: 'd' }, today ? '오늘' : dayLabel(d.date)),
      h('span', { class: 'bar' }, h('i', { style: { width: `${(v / max) * 100}%` } }), u ? h('em', { style: { left: `${(u / max) * 100}%` } }) : null),
      h('span', { class: 'v' }, m.fmt(v) + (k === 'sleep' ? 'h' : '')));
  }).reverse();
  const L = sm.last || {};
  const parts = {
    feed: [['먹은 양', t.feed_ml ? `${t.feed_ml}ml` : '—', '분유·유축 합계'], ['모유', t.breast_min ? dur(t.breast_min) : '—', '먹인 시간 합계'],
      ['먹는 간격', sm.rhythm?.feed_every_min ? `${dur(sm.rhythm.feed_every_min)}마다` : '—', '최근 기록으로 계산'], ['마지막 수유', L.FEEDING ? ago(L.FEEDING.at) : '—', L.FEEDING?.text || '']],
    sleep: [['오늘 잔 시간', t.sleep_min ? dur(t.sleep_min) : '—', '자정부터 지금까지'], ['지금', sm.sleeping_since ? `자는 중 · ${dur((Date.now() - sm.sleeping_since) / 60000)}` : '깨어 있어요', ''],
      ['어제', y.sleep_min ? dur(y.sleep_min) : '—', '']],
    diaper: [['쉬', `${t.pee || 0}번`, '오늘'], ['응가', `${t.poo || 0}번`, '오늘'], ['마지막 기저귀', L.DIAPER ? ago(L.DIAPER.at) : '—', L.DIAPER?.text || '']],
  }[k];
  const go = { feed: () => feedSheet(null, reload, redraw), sleep: null, diaper: () => diaperSheet(reload) }[k];
  sheet(`${m.label} · 지난 7일`, (close) => h('div', { class: 'vital-sheet ' + k },
    h('div', { class: 'vital-top' }, h('b', null, m.fmt(m.get(t))), h('span', null, `${m.unit} · 오늘 지금까지`)),
    h('p', { class: 'vital-note' }, note),
    h('div', { class: 'days' }, ...rows),
    u ? h('p', { class: 'muted', style: { fontSize: '12px', margin: '8px 2px 0' } }, '세로 선은 평소 값(최근 6일 중 기록한 날의 평균)이에요.') : null,
    h('div', { class: 'list contrib' }, ...parts.map(([a, v, st]) => h('div', { class: 'li' }, h('div', { class: 'x' }, h('b', null, a), st ? h('small', { class: 'st' }, st) : null), h('span', { class: 'num', style: { fontWeight: 700 } }, v)))),
    go ? h('div', { class: 'actions' }, h('button', { class: 'btn primary', onclick: () => { close(); go(); } }, icon('plus'), `${m.label} 기록하기`)) : null));
}

function hero(b, sm, reload, redraw, wake) {
  const age = b.age || {};
  const hi = ['오늘의 한 가지', age.days != null && age.days >= 0 ? `태어난 지 ${age.days + 1}일째` : (age.label || '')].filter(Boolean).join(' · ');
  const lastFeed = sm.last?.FEEDING;
  const every = sm.rhythm?.feed_every_min;
  const bt = btGet();
  // one card on top: where things stand, today's three rings, then the quick-record buttons.
  // Buttons here only while a timer runs (모유 sides, 깼어요); otherwise the 기록하기 tiles and the AI베베 button cover it.
  let big, sub, acts = [];
  if (bt) {
    const sideBtn = (s, l) => h('button', { class: 'btn' + (bt.side === s ? ' on' : ''), onclick: () => { btStart(s); redraw(); } }, l, ' ', h('span', { class: 'num', 'data-bt': s }, clock(btSide(bt, s))));
    big = h('div', { class: 'big' }, h('span', { class: 'lbl' }, '모유 먹는 중'), h('span', { 'data-bt': 'T' }, clock(btSide(bt, 'T'))));
    sub = '바꿔 물리면 반대쪽을 눌러 주세요.';
    acts = [sideBtn('L', '왼쪽'), sideBtn('R', '오른쪽'), h('button', { class: 'btn primary', onclick: () => breastFinish(reload, redraw) }, '다 먹었어요')];
  } else if (sm.sleeping_since) {
    big = h('div', { class: 'big' }, h('span', { class: 'lbl' }, '꿈나라에 간 지'), h('span', { 'data-since': sm.sleeping_since }, clock(Date.now() - sm.sleeping_since)));
    sub = Date.now() - sm.sleeping_since > 12 * 3600e3 ? '깬 기록을 깜빡하셨나요? ‘깼어요’를 누른 뒤 기록을 눌러 시간을 고칠 수 있어요.' : '깨면 ‘깼어요’를 눌러 주세요.';
    acts = [h('button', { class: 'btn primary', onclick: wake }, icon('sun'), '깼어요')];
  } else if (lastFeed) {
    const gap = (Date.now() - lastFeed.at) / 60000;
    big = h('div', { class: 'big' }, h('span', { class: 'lbl' }, '마지막 수유'), ago(lastFeed.at));
    sub = every
      ? (gap < every ? `보통 ${dur(every)}마다 먹어요. ${dur(every - gap)}쯤 뒤에 배고플 수 있어요.` : `보통 ${dur(every)}마다 먹었어요. 먹을 때가 됐을 수 있어요.`)
      : lastFeed.text;
  } else {
    big = h('div', { class: 'big' }, h('span', { class: 'lbl' }, `${b.name}의 하루`), '시작해 볼까요?');
    sub = '먹인 뒤에 아래 ‘수유’를 한 번만 눌러 주세요.';
  }
  return h('div', { class: 'hero' + (bt || sm.sleeping_since ? ' live' : '') }, h('div', { class: 'hi' }, hi), big, h('div', { class: 'sub' }, sub),
    acts.length ? h('div', { class: 'acts' }, ...acts) : null,
    rings(sm, reload, redraw));
}

// 접종 기록: this baby's vaccinations that are due, late or coming up; tap one to mark it given
export async function vaccineSheet(reload) {
  const b = S.baby;
  const cal = await import('./calendar.js');
  const { row } = cal;
  const r = await api(`/api/schedules?baby_id=${b.id}&from=${Date.now() - 400 * 86400e3}&to=${Date.now() + 75 * 86400e3}`);
  const all = (r.schedules || []).filter((s) => s.type === 'VACCINE');
  const open = all.filter((s) => !s.is_completed).sort((a, c) => (c.overdue ? 1 : 0) - (a.overdue ? 1 : 0) || a.start_at - c.start_at);
  const done = all.filter((s) => s.is_completed).sort((a, c) => (c.completed_at || 0) - (a.completed_at || 0)).slice(0, 3);
  const again = () => { reload?.(); };
  sheet('접종 기록', (close) => {
    const pick = (s) => { close(); cal.detail(s, () => { again(); vaccineSheet(reload).catch(fail); }); };
    // the calendar row opens its own detail on tap; catch the tap first so this sheet closes and only one opens
    const list = (arr) => {
      const box = h('div', { class: 'list vac-list' }, ...arr.map((s) => { const el = row(s, again); el.dataset.i = all.indexOf(s); return el; }));
      box.addEventListener('click', (e) => { const el = e.target.closest('.sched'); if (!el) return; e.stopPropagation(); pick(all[+el.dataset.i]); }, true);
      return box;
    };
    return h('div', null,
      h('p', { class: 'muted', style: { margin: '0 0 10px', fontSize: '13.5px' } }, open.length ? '맞힌 접종을 눌러 날짜와 함께 완료로 표시해 주세요. 다음 차수 일정은 간격에 맞춰 자동으로 옮겨져요.' : '지금 맞힐 접종이 없어요.'),
      open.length ? list(open.slice(0, 6)) : null,
      open.length > 6 ? h('p', { class: 'muted', style: { fontSize: '12.5px', margin: '8px 2px 0' } }, `${open.length - 6}건 더 있어요. 전체 접종 일정에서 볼 수 있어요.`) : null,
      done.length ? h('div', { class: 'sec-h', style: { marginTop: '14px' } }, h('h3', null, '최근에 맞힌 접종')) : null,
      done.length ? list(done) : null,
      h('div', { class: 'actions' },
        h('a', { class: 'btn', href: '#calendar', onclick: close }, '전체 접종 일정'),
        h('button', { class: 'btn primary', onclick: () => { close(); cal.editSheet({ type: 'VACCINE', title: '' }, again); } }, icon('plus'), '다른 접종 추가')));
  });
}

// 건강 기록: one menu for the health records that are otherwise spread over the screen
export async function healthSheet(reload) {
  const cal = await import('./calendar.js');
  sheet('건강 기록', (close) => {
    const go = (fn) => () => { close(); fn(); };
    const item = (ic, t, sub, fn) => h('button', { type: 'button', class: 'li health-pick', onclick: go(fn) }, catIcon(ic), h('div', { class: 'x' }, h('b', null, t), h('small', { class: 'muted' }, sub)), h('span', { class: 'muted' }, '›'));
    return h('div', { class: 'list' },
      item(['health', 'thermo'], '체온', '잰 체온과 시간을 적어요', () => tempSheet(reload)),
      item(['health', 'pill'], '약', '먹인 약 이름과 양', () => medSheet(reload)),
      item(['grow', 'ruler'], '키·몸무게', '성장 그래프에 함께 그려져요', () => growthSheet(reload)),
      item(['health', 'doctor'], '병원 진료', '다녀온 진료나 예약을 일정에 남겨요', () => cal.editSheet({ type: 'HOSPITAL', title: '' }, reload)),
      item(['grow', 'note'], '증상 메모', '기침·콧물·발진처럼 지켜볼 것을 적어요', () => noteSheet(reload)),
      item(['health', 'doctor'], '진료용 요약', '의사 선생님께 보여 줄 최근 기록 정리', () => { location.hash = '#reports'; }));
  });
}

function tempMeaning(c) {
  if (c >= 38) return { cls: 'red', text: '열이 있어요' };
  if (c >= 37.5) return { cls: 'warn', text: '조금 높아요' };
  if (c < 35.5) return { cls: 'warn', text: '낮아요 · 다시 재 보세요' };
  return { cls: 'ok', text: '괜찮은 체온이에요' };
}

function undoToast(msg, id, reload) {
  const t = h('div', { class: 'toast', role: 'status' }, msg, id ? h('button', { class: 'linkbtn', style: { marginLeft: '10px' }, onclick: busy(async () => { await api('/api/care/' + id, { method: 'DELETE' }); t.remove(); toast('취소했어요.'); reload(); }) }, '되돌리기') : null);
  document.body.append(t);
  setTimeout(() => t.remove(), 4500);
}

// "언제": 지금 is already chosen; the clock only appears when you pick 직접
function timePicker(at0) {
  const st = { at: at0 || Date.now() };
  const inp = h('input', { type: 'time', value: hm24(st.at), style: { width: '150px', display: 'none', marginTop: '8px' }, 'aria-label': '시각' });
  inp.onchange = () => { const [hh, mm] = inp.value.split(':'); let t = kstMs(kstDate(), `${hh}:${mm}`); if (t > Date.now() + 60000) t -= 86400e3; st.at = t; };
  const chips = h('div', { class: 'filters', style: { paddingBottom: 0 } });
  let cur = at0 && at0 < Date.now() - 90000 ? -1 : 0;
  if (cur === -1) inp.style.display = 'block';
  const draw = () => clear(chips).append(...[[0, '지금'], [10, '10분 전'], [30, '30분 전'], [60, '1시간 전'], [-1, '직접']].map(([m, l]) =>
    h('button', { type: 'button', class: cur === m ? 'on' : '', onclick: () => {
      cur = m;
      if (m >= 0) { st.at = Date.now() - m * 60000; inp.value = hm24(st.at); inp.style.display = 'none'; } else { inp.style.display = 'block'; inp.focus(); }
      draw();
    } }, l)));
  draw();
  st.el = h('div', { class: 'field', style: { marginTop: '14px' } }, h('span', null, '언제'), chips, inp);
  return st;
}

// big value with − / + on either side (thumb-sized), a slider, and the usual amounts as chips
function amountPicker(initial, step, presets, unit, max, opt = {}) {
  const min = opt.min ?? 0;
  const dp = String(step).includes('.') ? String(step).split('.')[1].length : 0;
  const fix = (v) => Number(Math.min(max, Math.max(min, v)).toFixed(dp));
  const st = { v: fix(initial) };
  const big = h('div', { class: 'bigval' });
  const note = h('div', { class: 'meaning' });
  const range = h('input', { type: 'range', min, max, step, value: st.v, 'aria-label': opt.label || '양' });
  const upd = () => { big.textContent = `${st.v.toFixed(dp)}${unit}`; range.value = st.v; if (opt.meaning) { const m = opt.meaning(st.v); note.className = 'meaning ' + m.cls; note.textContent = m.text; } opt.onChange?.(st.v); };
  range.oninput = () => { st.v = fix(Number(range.value)); upd(); };
  st.el = h('div', null,
    h('div', { class: 'amount' },
      h('button', { type: 'button', class: 'pm', 'aria-label': `${step}${unit} 줄이기`, onclick: () => { st.v = fix(st.v - step); upd(); } }, '−'),
      big,
      h('button', { type: 'button', class: 'pm', 'aria-label': `${step}${unit} 늘리기`, onclick: () => { st.v = fix(st.v + step); upd(); } }, '+')),
    opt.meaning ? note : null,
    range,
    h('div', { class: 'steppers center' }, ...presets.map((p) => h('button', { type: 'button', onclick: () => { st.v = fix(p); upd(); } }, `${p}${unit}`))));
  st.refresh = upd;
  setTimeout(upd);
  return st;
}

// ---- photo input: read a bottle, bowl, thermometer, scale or paper log; the parent always checks before saving ----
const SCAN_LABEL = { bottle: '젖병 눈금', food: '이유식', diaper: '기저귀', thermo: '체온계 화면', scale: '체중계 화면', sheet: '수유 기록지' };
const SCAN_HINT = {
  bottle: '젖병을 눈높이에 두고 눈금과 액체 높이가 함께 보이게 찍어 주세요. 읽은 ml를 채워 드려요.',
  diaper: '기저귀를 펼쳐 밝은 곳에서 찍어 주세요. 색·묽기·양을 채워 드려요.',
  thermo: '체온계 숫자가 또렷하게 보이게 찍어 주세요.',
  scale: '체중계 숫자가 또렷하게 보이게 찍어 주세요.',
  food: '그릇 전체가 보이게 위에서 찍어 주세요.',
  sheet: '조리원·병원 수유 기록지를 반듯하게 펴서 찍어 주세요.',
};
export async function readPhoto(kind = 'auto') {
  const f = await choosePhoto(SCAN_LABEL[kind] ? `${SCAN_LABEL[kind]} 사진` : '사진으로 기록', SCAN_HINT[kind] || '찍거나 고른 사진에서 값을 읽어 채워 드려요. 저장 전에 확인해 주세요.');
  if (!f) return null;
  return withWait('사진을 올리는 중이에요', async (step) => {
    const up = await uploadImage(f, 'image', kind === 'sheet' || kind === 'auto' ? 1800 : 1280);
    step('사진을 읽는 중이에요');
    const r = await api('/api/scan', { body: { image_id: up.id, kind } });
    r.image_url = up.url;
    return r;
  }, kind === 'sheet' ? { sub: '기록지는 줄이 많아 20~40초쯤 걸려요.' } : kind === 'auto' ? { sub: '기록지처럼 줄이 많은 사진은 20~40초쯤 걸려요.' } : {});
}
// 수유 창의 '사진으로': one photo for everything. A bottle fills in the amount (onBottle draws what comes next), a 수유
// 기록지 or memo becomes many records at once, and any other photo (이유식·기저귀·체온계·체중계) opens its own record
// sheet already filled in. Nothing is saved until the parent confirms.
function feedPhoto(close, reload, onBottle, pre) {
  const box = h('div');
  const show = (r) => {
    if (r.category === 'FEEDING' && !r.empty && r.value?.ml) return clear(box).append(onBottle(r));
    if (r.items?.length) { close(); return paperLogSheet(r, reload); }
    if (r.category && r.category !== 'FEEDING' && !r.empty) { close(); return routePhoto(r, reload); }
    clear(box).append(
      h('div', { class: 'scan-note warn' }, r.image_url ? h('img', { src: r.image_url, alt: '' }) : null,
        h('div', null, h('b', null, r.kind === 'baby' ? '기록할 값을 찾지 못했어요' : '사진에서 값을 읽지 못했어요'), h('small', null, r.kind === 'baby' ? '젖병 눈금이나 수유 기록지가 보이게 찍어 주세요.' : r.tip || '젖병은 눈높이에서, 기록지는 반듯하게 펴서 밝게 찍어 주세요.'))),
      pick('다시 찍기'),
      h('button', { type: 'button', class: 'linkbtn', style: { display: 'block', margin: '10px auto 0' }, onclick: () => { close(); routePhoto({ ...r, empty: true }, reload); } }, '사진 종류를 직접 고르기'));
  };
  const pick = (label) => h('button', { type: 'button', class: 'in-big', onclick: busy(async () => { const r = await readPhoto('auto'); if (r) show(r); }) },
    icon('cam'), h('b', null, label), h('small', null, '젖병은 눈금을 읽고, 수유 기록지·메모는 여러 줄을 한 번에 기록해요. 이유식·기저귀·체온계 사진도 맞는 기록으로 열어 드려요.'));
  clear(box).append(pick('사진 찍기'));
  if (pre) setTimeout(() => show(pre));
  return box;
}
// the small "사진으로 입력" button inside a record sheet, plus the note that shows what was read
function photoInput(kind, apply) {
  const note = h('div');
  const st = { r: null };
  const btn = h('button', { type: 'button', class: 'btn small photo-btn', onclick: busy(async () => {
    const r = await readPhoto(kind);
    if (!r) return;
    show(r);
  }) }, icon('cam'), `${SCAN_LABEL[kind]} 사진으로 입력`);
  const show = (r) => {
    st.r = r;
    const said = r.empty ? '읽지 못했어요' : apply(r);
    clear(note).append(h('div', { class: 'scan-note' + (r.empty ? ' warn' : '') }, r.image_url ? h('img', { src: r.image_url, alt: '찍은 사진' }) : null,
      h('div', null, h('b', null, r.empty ? '사진에서 값을 읽지 못했어요' : `사진에서 읽었어요 · ${said}`),
        h('small', null, r.tip || '맞는지 확인하고, 다르면 고친 뒤 저장해 주세요.'))));
  };
  st.el = h('div', { class: 'photo-in' }, btn, note);
  st.show = show;
  // what to send with the record: the photo, and whether the parent changed what was read
  st.extra = (changed) => (st.r && !st.r.empty ? { image_id: st.r.image_id, source: 'PHOTO', ai_kind: 'scan', ai_corrected: !!changed } : {});
  return st;
}

// one button on 오늘 (and in AI베베): take any photo, we work out what it is and open the right sheet, prefilled
export async function photoRecord(reload = () => emit('refresh')) {
  const r = await readPhoto('auto');
  if (r) routePhoto(r, reload);
}
function routePhoto(r, reload) {
  const open = { FEEDING: () => feedSheet(null, reload, reload, r), BABY_FOOD: () => foodSheet(reload, r), DIAPER: () => diaperSheet(reload, 'poo', r), TEMP: () => tempSheet(reload, r), GROWTH: () => growthSheet(reload, r) }[r.category];
  if (open && !r.empty) return open();
  if (r.kind === 'sheet' && r.items?.length) return paperLogSheet(r, reload);
  // a baby photo, or nothing readable: read it again as a chosen kind, or show it to AI베베
  sheet('어떤 사진인가요?', (close) => h('div', null,
    h('div', { class: 'scan-note' + (r.kind === 'baby' ? '' : ' warn') }, h('img', { src: r.image_url, alt: '찍은 사진' }),
      h('div', null, h('b', null, r.kind === 'baby' ? '아기 사진이네요' : '값을 읽지 못했어요'), h('small', null, r.kind === 'baby' ? '피부 같은 상태는 AI베베에게 보여 주세요. 진단 대신 관찰한 내용을 알려 드려요. 기저귀 사진이면 아래 ‘기저귀 사진으로 다시 읽기’를 눌러 주세요.' : '아래에서 사진 종류를 고르면 다시 읽어 볼게요.'))),
    h('div', { class: 'list', style: { marginTop: '12px' } },
      h('button', { class: 'li', onclick: async () => { close(); const { openBebe } = await import('./chat.js'); openBebe({ image_id: r.image_id, image_url: r.image_url, mode: 'symptom' }); } },
        h('span', { class: 'x' }, h('b', null, 'AI베베에게 보여주기'), h('small', { class: 'muted' }, '아기 상태·피부 사진')), h('span', { class: 'chev' }, '›')),
      ...Object.entries(SCAN_LABEL).map(([k, l]) => h('button', { class: 'li', onclick: busy(async () => {
        const r2 = await withWait('사진을 다시 읽는 중이에요', () => api('/api/scan', { body: { image_id: r.image_id, kind: k } }), { steps: [] });
        if (!r2) return;
        r2.image_url = r.image_url; close();
        if (r2.empty && k !== 'sheet') toast(r2.tip || '값을 읽지 못했어요. 직접 입력해 주세요.', true);
        const fn = { bottle: () => feedSheet(null, reload, reload, r2), food: () => foodSheet(reload, r2), diaper: () => diaperSheet(reload, 'poo', r2), thermo: () => tempSheet(reload, r2), scale: () => growthSheet(reload, r2), sheet: () => (r2.items?.length ? paperLogSheet(r2, reload) : toast('기록지에서 읽은 줄이 없어요.', true)) }[k];
        fn();
      }) }, h('span', { class: 'x' }, h('b', null, `${l} 사진으로 다시 읽기`)), h('span', { class: 'chev' }, '›'))))));
}
// 조리원·병원 수유 기록지: every row becomes a record the parent can untick before saving
// The sheet may hold several children (twins: one column group each) and several days. Rows are shown per child
// (matched to our babies by name, changeable) and per day, oldest first; rows already recorded are left unticked.
async function paperLogSheet(r, reload) {
  const babies = S.me?.babies || [];
  const norm = (s) => String(s || '').replace(/\s/g, '');
  const match = (name) => babies.find((b) => name && (norm(b.name).includes(norm(name)) || norm(name).includes(norm(b.name))));
  const rows = r.items.map((it, n) => ({ ...it, n, on: true, dup: false })).sort((a, c) => a.logged_at - c.logged_at);
  const names = [...new Set(rows.map((x) => x.child || ''))];
  // which baby each column group goes to: a name match, else (one group) the baby being viewed
  const who = Object.fromEntries(names.map((nm, i) => [nm, (match(nm) || (names.length === 1 ? S.baby : babies[i]) || S.baby)?.id]));
  // already recorded: same baby, category and minute
  try {
    const from = Math.min(...rows.map((x) => x.logged_at)) - 60000, to = Math.max(...rows.map((x) => x.logged_at)) + 60000;
    const have = {};
    for (const bid of new Set(Object.values(who))) {
      const d = await api(`/api/care?baby_id=${bid}&from=${from}&to=${to}`);
      have[bid] = new Set((d.logs || []).map((l) => `${l.category}:${Math.round(l.logged_at / 60000)}`));
    }
    for (const x of rows) if (have[who[x.child || '']]?.has(`${x.category}:${Math.round(x.logged_at / 60000)}`)) { x.dup = true; x.on = false; }
  } catch { /* offline: show everything ticked */ }
  const label = (it) => {
    const v = it.value;
    if (it.category === 'FEEDING') return v.kind === 'breast' ? `모유 ${v.minutes}분` : v.kind === 'breast_bottle' ? `유축 모유 ${v.ml}ml` : `분유 ${v.ml}ml`;
    if (it.category === 'PUMP') return `유축 ${v.ml}ml`;
    if (it.category === 'DIAPER') return v.pee && v.poo ? '쉬·응가' : v.poo ? '응가' : '쉬';
    if (it.category === 'TEMP') return `체온 ${v.c}℃`;
    if (it.category === 'BABY_FOOD') return '이유식';
    return CAT_LABEL[it.category] || '기록';
  };
  const dayOf = (t) => kstDate(t);
  sheet(`기록지에서 ${rows.length}개를 읽었어요`, (close) => {
    const go = cta('', async () => {
      const sel = rows.filter((x) => x.on);
      if (!sel.length) throw new Error('저장할 줄을 골라 주세요.');
      for (const it of sel) await saveLog({ baby_id: who[it.child || ''], category: it.category, value: it.value, logged_at: it.logged_at, image_id: r.image_id, source: 'PHOTO' });
      close(); toast(`${sel.length}개를 기록했어요.`); reload();
    });
    const upd = () => { const n = rows.filter((x) => x.on).length; go.set(n ? `${n}개 기록하기` : '저장할 줄을 골라 주세요'); };
    upd();
    const group = (nm) => {
      const mine = rows.filter((x) => (x.child || '') === nm);
      const pick = babies.length > 1 ? h('select', { class: 'sheet-who', 'aria-label': '어느 아기 기록인가요', onchange: (e) => { who[nm] = e.target.value; } },
        ...babies.map((b) => h('option', { value: b.id, selected: who[nm] === b.id ? true : null }, b.name))) : null;
      const days = [...new Set(mine.map((x) => dayOf(x.logged_at)))];
      return h('div', { class: 'sheet-group' },
        h('div', { class: 'sheet-group-h' }, h('b', null, nm ? `기록지의 '${nm}'` : '기록지'), pick ? h('span', { class: 'muted' }, '→') : null, pick,
          h('span', { class: 'muted' }, `${mine.length}개`)),
        ...days.map((d) => h('div', null,
          h('div', { class: 'sheet-day' }, `${md(kstMs(d))} (${['일', '월', '화', '수', '목', '금', '토'][new Date(kstMs(d) + 9 * 3600e3).getUTCDay()]})`),
          h('div', { class: 'list' }, ...mine.filter((x) => dayOf(x.logged_at) === d).map((it) => h('label', { class: 'li' + (it.dup ? ' dim' : '') },
            h('input', { type: 'checkbox', checked: it.on ? true : null, onchange: (e) => { it.on = e.target.checked; upd(); } }),
            h('span', { class: 'x' }, h('b', null, label(it)), h('small', { class: 'muted' }, `${hm(it.logged_at)}${it.dup ? ' · 이미 기록돼 있어요' : ''}`))))))));
    };
    return h('div', null,
      h('div', { class: 'scan-note' }, h('img', { src: r.image_url, alt: '찍은 기록지' }), h('div', null, h('b', null, '날짜·시간·양이 맞는지 확인해 주세요'),
        h('small', null, r.tip || (names.length > 1 ? '아이별로 나눠 읽었어요. 잘못 읽은 줄은 체크를 풀면 저장하지 않아요.' : '잘못 읽은 줄은 체크를 풀면 저장하지 않아요.')))),
      ...names.map(group),
      go.el);
  });
}

// a primary button whose words say exactly what will happen ("120ml 기록하기")
function cta(label, fn) { const b = h('button', { class: 'btn primary', onclick: busy(fn) }, label); return { el: h('div', { class: 'actions' }, b), set: (t) => { b.textContent = t; } }; }

async function submitLog(close, reload, category, value, at, extra = {}) {
  const r = await saveLog({ category, value, logged_at: at, ...extra });
  close();
  if (!r.offline) {
    undoToast(`${r.log?.text || CAT_LABEL[category]} 기록했어요`, r.log?.id, reload);
    if (r.log?.alerts?.length) alertSheet(r.log.alerts);
  }
  reload();
}

function alertSheet(alerts) {
  sheet('확인이 필요해요', (close) => h('div', null,
    ...alerts.map((a) => h('div', { class: 'notice red', style: { marginBottom: '8px' } }, a)),
    h('p', { class: 'muted', style: { fontSize: '13px' } }, '베이비픽은 진단을 하지 않아요. 아기 상태가 걱정되면 바로 의료진과 상담하세요.'),
    h('div', { class: 'actions' }, h('a', { class: 'btn danger', href: 'tel:119' }, '119 전화'), h('a', { class: 'btn primary', href: '#local?filter=night&emergency=1', onclick: close }, '야간·응급 소아과'))));
}

function lastValue(cat, key, fallback) {
  try { return JSON.parse(localStorage.getItem('bp_last_' + cat) || '{}')[key] ?? fallback; } catch { return fallback; }
}
function remember(cat, obj) { localStorage.setItem('bp_last_' + cat, JSON.stringify(obj)); }

// 수유: one sheet, three tabs; opens on whatever you fed last time
export function feedSheet(kind, reload, redraw, pre) {
  const k0 = pre ? 'formula' : kind || lastValue('FEEDKIND', 'k', 'formula');
  const box = h('div');
  return sheet(kind === 'pump' ? '유축' : '수유', (close) => {
    const draw = (k) => {
      if (k !== 'pump') remember('FEEDKIND', { k });
      clear(box).append(k === 'breast' ? breastBody(close, reload, redraw) : mlBody(k, close, reload, k === k0 ? pre : null));
    };
    draw(k0);
    return h('div', null, kind === 'pump' ? null : seg([['formula', '분유'], ['breast', '모유'], ['pump', '유축']], k0, draw), box);
  });
}

// 분유·유축 양: three simple ways in — 직접 입력 (the amount picker), 사진 (the bottle's marks are read) or 음성
// ("분유 120 먹었어"). 사진 and 음성 end on one confirm card; the picker only shows in 직접 입력 (or 고치기).
const IN_MODES = [['direct', '직접 입력'], ['photo', '사진으로'], ['voice', '음성으로']];
function mlBody(k, close, reload, pre) {
  const pump = k === 'pump';
  const memKey = pump ? 'PUMP' : 'FEED';
  const v = { ml: lastValue(memKey, 'ml', pump ? 100 : 120), k: pre?.value?.kind === 'breast_bottle' ? 'breast_bottle' : 'formula', at: Date.now(), extra: {}, read: null };
  const st = { mode: pre ? 'photo' : lastValue('FEEDIN', 'm', 'direct') };
  const tabs = h('div', { class: 'in-modes', role: 'tablist' });
  const body = h('div');
  const save = async (ml, kind, at, extra) => {
    if (!ml) throw new Error('양을 골라 주세요.');
    remember(memKey, { ml });
    await submitLog(close, reload, pump ? 'PUMP' : 'FEEDING', pump ? { ml } : { kind, ml }, at, extra);
  };
  const setMode = (m) => {
    st.mode = m; remember('FEEDIN', { m });
    clear(tabs).append(...IN_MODES.map(([key, l]) => h('button', { type: 'button', role: 'tab', class: key === m ? 'on' : '', 'aria-selected': String(key === m), onclick: () => setMode(key) },
      icon(key === 'direct' ? 'note' : key === 'photo' ? 'cam' : 'mic'), h('span', null, l))));
    clear(body).append(m === 'direct' ? direct() : m === 'photo' ? photo() : voiceIn());
  };
  // 직접 입력: the original picker form
  const direct = () => {
    const go = cta('', () => save(am.v, v.k, tp.at, v.read ? { ...v.extra, ai_corrected: v.read.ml !== am.v || v.read.k !== v.k } : {}));
    const kindBox = h('div');
    const drawKind = () => clear(kindBox).append(seg([['formula', '분유'], ['breast_bottle', '유축한 모유']], v.k, (x) => (v.k = x)));
    drawKind();
    const am = amountPicker(v.ml, 10, pump ? [60, 100, 150, 200] : [60, 90, 120, 150, 180], 'ml', 400,
      { label: pump ? '유축한 양' : '먹은 양', onChange: (x) => { v.ml = x; go.set(`${x}ml ${pump ? '유축' : '수유'} 기록하기`); } });
    const tp = timePicker(v.at);
    return h('div', null,
      pump ? null : h('div', { class: 'field', style: { marginBottom: '6px' } }, h('span', null, '젖병에 담은 것'), kindBox),
      am.el, tp.el, go.el);
  };
  // 사진 / 음성 end here: what was understood, one button to save, a link to fix it in 직접 입력
  const confirmCard = (from, sub, img) => h('div', { class: 'in-result' },
    img ? h('img', { src: img, alt: '찍은 사진' }) : null,
    h('small', null, from),
    h('b', { class: 'num' }, `${v.ml}ml`),
    h('span', null, [pump ? '유축' : v.k === 'breast_bottle' ? '유축한 모유' : '분유', v.at < Date.now() - 90000 ? `${hm(v.at)}` : '지금'].join(' · ')),
    sub ? h('p', { class: 'muted' }, sub) : null,
    h('div', { class: 'actions' }, h('button', { class: 'btn primary', onclick: busy(() => save(v.ml, v.k, v.at, v.extra)) }, `${v.ml}ml ${pump ? '유축' : '수유'} 기록하기`)),
    h('button', { type: 'button', class: 'linkbtn', onclick: () => setMode('direct') }, '양이나 시간 고치기'));
  const photo = () => {
    const p0 = pre; pre = null;
    return feedPhoto(close, reload, (r) => {
      v.ml = r.value.ml; if (!pump && r.value.kind) v.k = r.value.kind; v.at = Date.now();
      v.read = { ml: v.ml, k: v.k };
      v.extra = { image_id: r.image_id, source: 'PHOTO', ai_kind: 'scan', ai_corrected: false };
      return confirmCard('젖병 사진에서 읽었어요', r.tip, r.image_url);
    }, p0);
  };
  const voiceIn = () => voicePad(pump ? '예: "유축 150 했어"' : '예: "분유 120 먹었어", "모유 90, 30분 전"', (text, again) => {
    const p = parseFeedSpeech(text);
    if (!p.ml) return again(`"${text}" 에서 양을 찾지 못했어요. 숫자와 함께 다시 말해 주세요.`);
    v.ml = Math.min(400, p.ml); if (!pump && p.kind) v.k = p.kind; v.at = Date.now() - (p.agoMin || 0) * 60000;
    v.read = { ml: v.ml, k: v.k }; v.extra = { source: 'VOICE' };
    return confirmCard(`"${text}"`, null);
  });
  setMode(st.mode);
  return h('div', { style: { marginTop: '12px' } }, tabs, h('div', { class: 'in-body' }, body));
}

// "분유 백이십 먹었어", "모유 90ml 30분 전에" -> { ml, kind, agoMin }
const KN = { 한: 1, 두: 2, 세: 3, 일: 1, 이: 2, 삼: 3, 사: 4, 오: 5, 육: 6, 칠: 7, 팔: 8, 구: 9 };
function korNum(w) {
  let n = 0, cur = 0;
  for (const ch of w) {
    if (KN[ch]) cur = KN[ch];
    else if (ch === '십') { n += (cur || 1) * 10; cur = 0; } else if (ch === '백') { n += (cur || 1) * 100; cur = 0; } else return 0;
  }
  return n + cur;
}
export function parseFeedSpeech(text) {
  let s = String(text || '').replace(/,/g, ' ');
  const out = {};
  const ago = s.match(/(\d+|[한두세일이삼사오육칠팔구십]+)\s*(분|시간)\s*(전|쯤 전)/);
  if (ago) { const n = /\d/.test(ago[1]) ? +ago[1] : korNum(ago[1]); out.agoMin = ago[2] === '시간' ? n * 60 : n; s = s.replace(ago[0], ' '); }
  if (/모유|유축/.test(s)) out.kind = 'breast_bottle'; else if (/분유/.test(s)) out.kind = 'formula';
  const d = s.match(/(\d{2,3})\s*(ml|mL|ML|밀리|미리|cc|씨씨|㎖)?/);
  if (d) out.ml = +d[1];
  else { const w = s.match(/[일이삼사오육칠팔구]?[백십][일이삼사오육칠팔구십]*/); if (w) out.ml = korNum(w[0]); }
  if (out.ml && (out.ml < 5 || out.ml > 400)) delete out.ml;
  return out;
}

// 음성 입력 pad shared by the record sheets: tap, speak, tap again; the words go to onText(text, again), which returns
// what to show next (or calls again(msg) to ask once more).
function voicePad(hint, onText) {
  const box = h('div');
  let rec = null;
  const idle = (msg) => clear(box).append(h('button', { type: 'button', class: 'in-big mic', onclick: startRec }, icon('mic'), h('b', null, '눌러서 말하기'), h('small', null, msg || hint)));
  async function startRec() {
    if (!navigator.mediaDevices?.getUserMedia || !window.MediaRecorder) return toast('이 브라우저는 음성 녹음을 지원하지 않아요. 직접 입력을 써 주세요.', true);
    let stream;
    try { stream = await navigator.mediaDevices.getUserMedia({ audio: true }); } catch { return toast('마이크 권한을 허용해 주세요.', true); }
    const mime = ['audio/webm;codecs=opus', 'audio/mp4', 'audio/ogg'].find((m) => MediaRecorder.isTypeSupported?.(m)) || '';
    rec = new MediaRecorder(stream, mime ? { mimeType: mime } : undefined);
    const chunks = [], t0 = Date.now();
    rec.ondataavailable = (e) => e.data.size && chunks.push(e.data);
    rec.onstop = async () => {
      stream.getTracks().forEach((x) => x.stop()); clearTimeout(timer);
      if (!box.isConnected) return;
      if (Date.now() - t0 < 700) return idle('조금 더 길게 말해 주세요.');
      clear(box).append(h('div', { class: 'in-big busy' }, h('span', { class: 'spin' }), h('b', null, '알아듣는 중이에요')));
      try {
        const up = await uploadAudio(new Blob(chunks, { type: (rec.mimeType || 'audio/webm').split(';')[0] }));
        const r = await api('/api/voice/stt', { body: { audio_id: up.id } });
        const next = onText(r.text, idle);
        if (next) clear(box).append(next);
      } catch (e) { fail(e); idle(); }
    };
    rec.start();
    const timer = setTimeout(() => rec.state === 'recording' && rec.stop(), 15000);
    clear(box).append(h('button', { type: 'button', class: 'in-big mic rec', onclick: () => rec.state === 'recording' && rec.stop() }, icon('stop'), h('b', null, '듣고 있어요'), h('small', null, '다 말했으면 한 번 더 눌러 주세요')));
  }
  idle();
  return box;
}

// 모유: the same three ways in. 직접 입력 is the side timer (and "이미 먹였어요" minutes); 사진 is the shared feedPhoto
// (a 조리원·병원 수유 기록지 or a memo, or a bottle); 음성 takes "왼쪽 10분 오른쪽 5분", "모유 15분 30분 전".
function breastBody(close, reload, redraw) {
  const st = { mode: lastValue('BREASTIN', 'm', 'direct'), pre: null };
  const tabs = h('div', { class: 'in-modes', role: 'tablist' });
  const body = h('div');
  const setMode = (m) => {
    st.mode = m; remember('BREASTIN', { m });
    clear(tabs).append(...IN_MODES.map(([key, l]) => h('button', { type: 'button', role: 'tab', class: key === m ? 'on' : '', 'aria-selected': String(key === m), onclick: () => setMode(key) },
      icon(key === 'direct' ? 'note' : key === 'photo' ? 'cam' : 'mic'), h('span', null, l))));
    clear(body).append(m === 'direct' ? breastDirect(close, reload, redraw, st.pre) : m === 'photo' ? photo() : voiceIn());
    st.pre = null;
  };
  // a bottle photo taken here is a bottle feed: carry it over to the 분유 tab, already read
  const photo = () => feedPhoto(close, reload, (r) => { close(); feedSheet(null, reload, redraw, r); return h('div'); });
  const voiceIn = () => voicePad('예: "왼쪽 10분 오른쪽 5분", "모유 15분 30분 전"', (text, again) => {
    const p = parseBreastSpeech(text);
    if (!p.l && !p.r && !p.total) return again(`"${text}" 에서 수유 시간을 찾지 못했어요. "왼쪽 10분"처럼 다시 말해 주세요.`);
    const at = Date.now() - (p.agoMin || 0) * 60000;
    const total = p.total || (p.l || 0) + (p.r || 0);
    const sides = p.total ? '양쪽 합쳐서' : [p.l ? `왼쪽 ${p.l}분` : null, p.r ? `오른쪽 ${p.r}분` : null].filter(Boolean).join(' · ');
    return h('div', { class: 'in-result' },
      h('small', null, `"${text}"`),
      h('b', { class: 'num' }, `${total}분`),
      h('span', null, [sides, at < Date.now() - 90000 ? hm(at) : '지금'].join(' · ')),
      h('div', { class: 'actions' }, h('button', { class: 'btn primary', onclick: busy(async () => {
        if (!p.total) remember('BREAST', { l: p.l || 0, r: p.r || 0 });
        await submitLog(close, reload, 'FEEDING', p.total ? { kind: 'breast', minutes: p.total } : { kind: 'breast', left_min: p.l || null, right_min: p.r || null }, at, { source: 'VOICE' });
      }) }, `${total}분 모유 수유 기록하기`)),
      h('button', { type: 'button', class: 'linkbtn', onclick: () => { st.pre = { l: p.l || (p.total || 0), r: p.r || 0, at }; setMode('direct'); } }, '시간 고치기'));
  });
  setMode(st.mode);
  return h('div', { style: { marginTop: '12px' } }, tabs, h('div', { class: 'in-body' }, body));
}

// "왼쪽 10분 오른쪽 오분", "모유 15분 30분 전" -> { l, r, total, agoMin }
export function parseBreastSpeech(text) {
  let s = String(text || '').replace(/,/g, ' ');
  const out = {};
  const num = (w) => (/\d/.test(w) ? +w : korNum(w));
  const ago = s.match(/(\d+|[한두세일이삼사오육칠팔구십]+)\s*(분|시간)\s*(전|쯤 전)/);
  if (ago) { const n = num(ago[1]); out.agoMin = ago[2] === '시간' ? n * 60 : n; s = s.replace(ago[0], ' '); }
  const side = (re) => { const m = s.match(re); if (!m) return 0; s = s.replace(m[0], ' '); return num(m[1]); };
  out.l = side(/(?:왼쪽|왼편|왼|좌측?)\D{0,6}?(\d+|[일이삼사오육칠팔구십]+)\s*분/);
  out.r = side(/(?:오른쪽|오른편|오른|우측?)\D{0,6}?(\d+|[일이삼사오육칠팔구십]+)\s*분/);
  if (!out.l && !out.r) { const m = s.match(/(\d+|[일이삼사오육칠팔구십]+)\s*분/); if (m) out.total = num(m[1]); }
  for (const k of ['l', 'r', 'total']) if (out[k] && (out[k] < 1 || out[k] > 120)) out[k] = 0;
  return out;
}

// 직접 입력 for 모유: start a side and go — the timer keeps running on the 오늘 screen
function breastDirect(close, reload, redraw, pre) {
  const start = (s) => () => { btStart(s); close(); toast(`${s === 'L' ? '왼쪽' : '오른쪽'}부터 시작했어요. 다 먹으면 ‘다 먹었어요’를 눌러 주세요.`); redraw(); };
  const manual = h('div');
  const showManual = () => {
    const L = amountPicker(pre ? pre.l : lastValue('BREAST', 'l', 10), 1, [5, 10, 15], '분', 60, { label: '왼쪽' });
    const R = amountPicker(pre ? pre.r : lastValue('BREAST', 'r', 10), 1, [5, 10, 15], '분', 60, { label: '오른쪽' });
    const tp = timePicker(pre?.at);
    clear(manual).append(h('div', { class: 'grid2' }, h('div', null, h('b', null, '왼쪽'), L.el), h('div', null, h('b', null, '오른쪽'), R.el)), tp.el,
      cta('모유 수유 기록하기', async () => {
        if (!L.v && !R.v) throw new Error('수유 시간을 골라 주세요.');
        remember('BREAST', { l: L.v, r: R.v });
        await submitLog(close, reload, 'FEEDING', { kind: 'breast', left_min: L.v || null, right_min: R.v || null }, tp.at, pre ? { source: 'VOICE' } : {});
      }).el);
  };
  if (pre) setTimeout(showManual);
  return h('div', null,
    h('p', { class: 'ink2 center', style: { margin: '0 0 10px' } }, '먹이기 시작할 때 누르면 시간을 대신 재 드려요.'),
    h('div', { class: 'choice' },
      h('button', { type: 'button', onclick: start('L') }, catIcon(['feed', 'breast']), '왼쪽부터'),
      h('button', { type: 'button', onclick: start('R') }, catIcon(['feed', 'breast']), '오른쪽부터')),
    h('p', { class: 'center', style: { marginTop: '14px' } }, h('button', { class: 'linkbtn', onclick: showManual }, '이미 먹였어요 · 시간 직접 넣기')),
    manual);
}

function breastFinish(reload, redraw) {
  const bt = btGet(); if (!bt) return;
  const mins = (s) => { const ms = btSide(bt, s); return ms ? Math.max(1, Math.round(ms / 60000)) : 0; };
  sheet('모유 수유 마치기', (close) => {
    const go = cta('', async () => {
      if (!L.v && !R.v) throw new Error('수유 시간을 골라 주세요.');
      remember('BREAST', { l: L.v, r: R.v });
      await submitLog(close, reload, 'FEEDING', { kind: 'breast', left_min: L.v || null, right_min: R.v || null }, bt.started);
      btSet(null);
    });
    const label = () => go.set(`${(L?.v || 0) + (R?.v || 0)}분 기록하기`);
    const L = amountPicker(mins('L'), 1, [], '분', 120, { label: '왼쪽', onChange: () => L && R && label() });
    const R = amountPicker(mins('R'), 1, [], '분', 120, { label: '오른쪽', onChange: () => L && R && label() });
    return h('div', null,
      h('p', { class: 'ink2 center', style: { marginTop: 0 } }, `${hm(bt.started)}에 시작했어요. 잰 시간이 맞는지 확인해 주세요.`),
      h('div', { class: 'grid2' }, h('div', null, h('b', null, '왼쪽'), L.el), h('div', null, h('b', null, '오른쪽'), R.el)),
      go.el,
      h('p', { class: 'center', style: { marginTop: '10px' } }, h('button', { class: 'linkbtn', style: { color: 'var(--ink-3)' }, onclick: () => { btSet(null); close(); toast('타이머를 껐어요. 기록은 남기지 않았어요.'); redraw(); } }, '기록하지 않고 끄기')));
  });
}

// 기저귀: pick 쉬 / 응가 / 둘 다; colour is a row of swatches; the rest is optional
// 기저귀: 쉬/응가/둘 다, 응가 색·묽기·양, 쉬 양. 기저귀 사진을 찍으면 이 칸들을 채워 줘요 (저장은 부모가 확인한 뒤에).
export function diaperSheet(reload, mode = 'poo', pre) {
  const st = { mode, color: '노란색', texture: '보통', amount: '보통', pee_amount: '보통' };
  const tp = timePicker();
  const SW = [['노란색', '#f4c430'], ['황록색', '#b5b832'], ['초록색', '#5f8f3a'], ['갈색', '#8a5a2b'], ['검은색', '#2a2522'], ['흰색·회색', '#e8e4dc'], ['빨간색(피)', '#c8312a']];
  const sw = h('div', { class: 'swatches' });
  const drawSw = () => clear(sw).append(...SW.map(([n, c]) => h('button', { type: 'button', class: st.color === n ? 'on' : '', 'aria-pressed': String(st.color === n), onclick: () => { st.color = n; drawSw(); } }, h('i', { style: { background: c } }), n.replace('(피)', ''))));
  const segWrap = (key, opts) => { const w = h('div'); const draw = () => clear(w).append(seg(opts, st[key], (v) => { st[key] = v; })); draw(); return { el: w, draw }; };
  const texture = segWrap('texture', [['묽음', '묽어요'], ['보통', '보통'], ['단단함', '단단해요']]);
  const amount = segWrap('amount', [['적음', '조금'], ['보통', '보통'], ['많음', '많이']]);
  const peeAmount = segWrap('pee_amount', [['적음', '조금'], ['보통', '보통'], ['많음', '많이']]);
  const pooBox = h('div', null,
    h('div', { class: 'field', style: { marginTop: '14px' } }, h('span', null, '응가 색'), sw),
    h('div', { class: 'field' }, h('span', null, '묽기'), texture.el),
    h('div', { class: 'field' }, h('span', null, '응가 양'), amount.el));
  const peeBox = h('div', { class: 'field', style: { marginTop: '14px' } }, h('span', null, '쉬 양 (몰라도 돼요)'), peeAmount.el);
  const LBL = { pee: '쉬 기록하기', poo: '응가 기록하기', both: '쉬·응가 기록하기' };
  const show = () => { pooBox.style.display = st.mode === 'pee' ? 'none' : ''; peeBox.style.display = st.mode === 'poo' ? 'none' : ''; go.set(LBL[st.mode]); drawChoice(); };
  const read = {};
  const photo = photoInput('diaper', (r) => {
    const v = r.value || {};
    st.mode = v.pee && v.poo ? 'both' : v.poo ? 'poo' : 'pee';
    if (v.color) st.color = v.color === '빨간색' ? '빨간색(피)' : v.color;
    if (v.texture) st.texture = v.texture;
    if (v.amount) st.amount = v.amount;
    if (v.pee_amount) st.pee_amount = v.pee_amount;
    Object.assign(read, { mode: st.mode, color: st.color, texture: st.texture, amount: st.amount, pee_amount: st.pee_amount });
    drawSw(); texture.draw(); amount.draw(); peeAmount.draw(); show();
    return [{ pee: '쉬', poo: '응가', both: '쉬+응가' }[st.mode], v.poo ? v.color : null, v.poo ? v.texture : null, v.poo && v.amount ? `양 ${v.amount}` : null].filter(Boolean).join(' · ');
  });
  const go = cta(LBL[mode], async () => {
    const poo = st.mode !== 'pee', pee = st.mode !== 'poo';
    const changed = ['mode', 'color', 'texture', 'amount', 'pee_amount'].some((k) => read[k] !== undefined && read[k] !== st[k]);
    const value = { pee, poo, ...(poo ? { color: st.color, texture: st.texture, amount: st.amount } : {}), ...(pee ? { pee_amount: st.pee_amount } : {}) };
    await submitLog(close_, reload, 'DIAPER', value, tp.at, photo.extra(changed));
  });
  const choice = h('div', { class: 'choice three' });
  function drawChoice() {
    clear(choice).append(...[['pee', '쉬', 'drop'], ['poo', '응가', 'poo'], ['both', '둘 다', 'diaper']].map(([k, l, ic]) =>
      h('button', { type: 'button', class: st.mode === k ? 'on' : '', 'aria-pressed': String(st.mode === k), onclick: () => { st.mode = k; show(); } }, catIcon(['diaper', ic]), l)));
  }
  drawSw();
  let close_;
  const el = sheet('기저귀', (close) => { close_ = close; return h('div', null, photo.el, choice, pooBox, peeBox, tp.el, go.el); });
  show();
  if (pre) photo.show(pre);
  return el;
}

export function tempSheet(reload, pre) {
  const st = { site: lastValue('TEMP', 'site', '귀') };
  const tp = timePicker();
  let go;
  const am = amountPicker(lastValue('TEMP', 'c', 36.8), 0.1, [36.5, 37.0, 37.5, 38.0], '℃', 42, { min: 34, label: '체온', meaning: tempMeaning, onChange: (v) => go?.set(`${v.toFixed(1)}℃ 기록하기`) });
  return sheet('체온', (close) => {
    go = cta('체온 기록하기', async () => { remember('TEMP', { c: am.v, site: st.site }); await submitLog(close, reload, 'TEMP', { c: am.v, site: st.site }, tp.at, ph.extra(ph.r0 != null && ph.r0 !== am.v)); });
    const ph = photoInput('thermo', (r) => { am.v = r.value.c; am.refresh(); ph.r0 = am.v; return `${am.v.toFixed(1)}℃`; });
    if (pre) setTimeout(() => ph.show(pre));
    return h('div', null, ph.el, am.el,
      h('div', { class: 'field', style: { marginTop: '14px' } }, h('span', null, '어디서 쟀나요'), seg([['귀', '귀'], ['겨드랑이', '겨드랑이'], ['이마', '이마'], ['항문', '엉덩이']], st.site, (v) => (st.site = v))),
      tp.el, go.el);
  });
}

function medSheet(reload) {
  const name = h('input', { type: 'text', placeholder: '예: 해열제(아세트아미노펜)', value: lastValue('MED', 'name', ''), list: 'medlist' });
  const dose = h('input', { type: 'number', step: '0.5', inputmode: 'decimal', placeholder: '얼마나', value: lastValue('MED', 'dose', '') });
  const unit = h('select', null, ...['ml', 'mg', '포', '정', '방울'].map((u) => h('option', { value: u, selected: lastValue('MED', 'unit', 'ml') === u || null }, u)));
  const tp = timePicker();
  const quick = h('div', { class: 'filters' }, ...['해열제(아세트아미노펜)', '해열제(이부프로펜)', '정장제', '비타민D'].map((x) => h('button', { type: 'button', onclick: () => { name.value = x; } }, x.replace('해열제', '해열제 ').replace('(', '· ').replace(')', ''))));
  return sheet('약 먹이기', (close) => h('div', null,
    h('datalist', { id: 'medlist' }, ...['해열제(아세트아미노펜)', '해열제(이부프로펜)', '해열제(덱시부프로펜)', '정장제', '항생제', '기침·가래약', '콧물약', '비타민D'].map((x) => h('option', { value: x }))),
    quick,
    field('약 이름', name), h('div', { class: 'row' }, h('div', { class: 'grow' }, field('먹인 양', dose)), h('div', { style: { width: '110px' } }, field('단위', unit))),
    h('p', { class: 'muted', style: { fontSize: '13px' } }, '양은 처방전·약 설명서·약사 안내를 따라 주세요. 해열제는 종류마다 먹이는 간격이 달라요.'),
    tp.el,
    cta('약 기록하기', async () => {
      const v = { name: name.value.trim(), dose: dose.value ? Number(dose.value) : null, unit: unit.value };
      if (!v.name) throw new Error('약 이름을 적어 주세요.');
      remember('MED', v); await submitLog(close, reload, 'MED', v, tp.at);
    }).el));
}

export function foodSheet(reload, pre) {
  const menu = h('input', { type: 'text', placeholder: '예: 소고기 애호박 미음' });
  const ings = h('input', { type: 'text', placeholder: '예: 애호박, 소고기' });
  const st = { amount: lastValue('FOOD', 'g', 0) };
  const amt = amountPicker(st.amount, 10, [30, 50, 80, 100], 'g', 300, { label: '먹은 양' });
  const reaction = h('input', { type: 'text', placeholder: '예: 입 주변이 빨개졌어요' });
  const tp = timePicker();
  const ph = photoInput('food', (r) => {
    const v = r.value || {};
    if (v.menu) menu.value = v.menu;
    if (v.ingredients?.length) ings.value = v.ingredients.join(', ');
    if (v.amount) { amt.v = v.amount; amt.refresh(); }
    ph.r0 = JSON.stringify([menu.value, ings.value, amt.v]);
    return [v.menu, v.amount ? `${v.amount}g` : ''].filter(Boolean).join(' · ') || (v.ingredients || []).join(', ');
  });
  if (pre?.category === 'BABY_FOOD') setTimeout(() => ph.show(pre));
  else if (pre) { menu.value = pre.menu || ''; ings.value = (pre.ingredients || []).join(', '); }
  return sheet('이유식', (close) => h('div', null, ph.el, field('메뉴', menu), field('먹인 재료', ings, '처음 먹는 재료는 3일 동안 반응을 지켜보도록 알려 드려요.'),
    h('div', { class: 'field' }, h('span', null, '먹은 양'), amt.el),
    h('details', { class: 'opt' }, h('summary', null, '이상한 반응이 있었나요?'), h('div', { style: { marginTop: '8px' } }, reaction)),
    tp.el,
    cta('이유식 기록하기', async () => {
      const v = { menu: menu.value.trim() || null, amount: amt.v || null, unit: 'g', ingredients: ings.value.split(/[,、]/).map((x) => x.trim()).filter(Boolean), reaction: reaction.value.trim() || null };
      if (!v.menu && !v.ingredients.length) throw new Error('메뉴나 재료를 적어 주세요.');
      remember('FOOD', { g: amt.v });
      await submitLog(close, reload, 'BABY_FOOD', v, tp.at, ph.extra(ph.r0 != null && ph.r0 !== JSON.stringify([menu.value, ings.value, amt.v])));
    }).el), { focus: true });
}

export function growthSheet(reload, pre) {
  const w = h('input', { type: 'number', step: '0.01', inputmode: 'decimal', placeholder: '예: 6.2' });
  const ht = h('input', { type: 'number', step: '0.1', inputmode: 'decimal', placeholder: '예: 62.5' });
  const hc = h('input', { type: 'number', step: '0.1', inputmode: 'decimal', placeholder: '예: 40.1' });
  const date = h('input', { type: 'date', value: kstDate(), max: kstDate() });
  const ph = photoInput('scale', (r) => { w.value = r.value.weight_kg; ph.r0 = String(r.value.weight_kg); return `${r.value.weight_kg}kg`; });
  if (pre) setTimeout(() => ph.show(pre));
  return sheet('키·몸무게', (close) => h('div', null, ph.el,
    h('p', { class: 'muted', style: { marginTop: 0, fontSize: '13px' } }, '잰 것만 적어도 돼요.'),
    h('div', { class: 'grid3' }, field('몸무게 kg', w), field('키 cm', ht), field('머리둘레 cm', hc)), field('잰 날', date),
    cta('키·몸무게 저장하기', async () => {
      const v = { weight_kg: w.value ? Number(w.value) : null, height_cm: ht.value ? Number(ht.value) : null, head_cm: hc.value ? Number(hc.value) : null };
      if (!v.weight_kg && !v.height_cm && !v.head_cm) throw new Error('하나 이상 적어 주세요.');
      const at = date.value === kstDate() ? Date.now() : kstMs(date.value, '12:00');
      await submitLog(close, reload, 'GROWTH', v, at, ph.extra(ph.r0 != null && ph.r0 !== w.value));
    }).el));
}

function noteSheet(reload) {
  const t = h('textarea', { placeholder: '예: 오늘 처음 뒤집기 성공!', maxlength: 300 });
  const tp = timePicker();
  return sheet('메모', (close) => h('div', null, t, tp.el, cta('메모 남기기', async () => { if (!t.value.trim()) throw new Error('내용을 적어 주세요.'); await submitLog(close, reload, 'NOTE', { text: t.value.trim() }, tp.at); }).el), { focus: true });
}

export function timeline(logs, pending, reload, withDate = false) {
  if (!logs.length && !pending?.length) return h('div', { class: 'timeline' }, h('div', { class: 'empty' }, catIcon(['feed', 'heart']), '아직 오늘 기록이 없어요.', h('br'), '위 카드를 한 번 누르면 바로 기록돼요.'));
  return h('div', { class: 'timeline' },
    ...(pending || []).map((p) => h('div', { class: 'tl-item' }, h('span', { class: 't' }, hm(p.logged_at)), catIcon(p.category),
      h('span', { class: 'x' }, CAT_LABEL[p.category] || p.category, h('div', { class: 'who' }, '폰에 잠시 보관 중 · 인터넷이 되면 저장돼요')))),
    ...logs.map((l) => h('button', { class: 'tl-item', onclick: () => editLog(l, reload) },
      h('span', { class: 't' }, withDate ? `${md(l.logged_at)}\n${hm(l.logged_at)}` : hm(l.logged_at)),
      catIcon(l.category),
      h('span', { class: 'x' }, l.text.replace(/\s*\([^)]*\)$/, ''), h('div', { class: 'who' }, [l.recorder, l.source !== 'MANUAL' ? { CHAT: '말로 적음', VOICE: '목소리로', PHOTO: '사진으로', OFFLINE: '오프라인' }[l.source] : null].filter(Boolean).join(' · '))),
      l.image_url ? h('img', { src: l.image_url, alt: '', style: { width: '36px', height: '36px', objectFit: 'cover', borderRadius: '8px' } }) : null)));
}

function editLog(l, reload) {
  const v = { ...l.value };
  const at = h('input', { type: 'datetime-local', value: new Date(l.logged_at + 9 * 3600e3).toISOString().slice(0, 16) });
  const end = l.category === 'SLEEP' ? h('input', { type: 'datetime-local', value: l.end_at ? new Date(l.end_at + 9 * 3600e3).toISOString().slice(0, 16) : '' }) : null;
  const inputs = {};
  const num = (k, label, step = '1') => { inputs[k] = h('input', { type: 'number', step, value: v[k] ?? '' }); return field(label, inputs[k]); };
  const fields = {
    FEEDING: () => v.kind === 'breast' ? [num('left_min', '왼쪽 (분)'), num('right_min', '오른쪽 (분)')] : [num('ml', '양 (ml)')],
    PUMP: () => [num('ml', '양 (ml)')],
    TEMP: () => [num('c', '체온 (℃)', '0.1')],
    MED: () => [num('dose', '용량', '0.5')],
    GROWTH: () => [num('weight_kg', '체중 kg', '0.01'), num('height_cm', '키 cm', '0.1'), num('head_cm', '머리둘레 cm', '0.1')],
    BABY_FOOD: () => [num('amount', '먹은 양 (g)')],
  }[l.category]?.() || [];
  const toMs = (s) => Date.parse(s + ':00+09:00');
  sheet(`${CAT_LABEL[l.category] || '기록'} 수정`, (close) => h('div', null,
    h('p', { class: 'ink2' }, l.text), l.image_url ? h('img', { src: l.image_url, alt: '첨부 사진', style: { borderRadius: '12px', marginBottom: '10px', maxHeight: '260px' } }) : null,
    ...fields, field(l.category === 'SLEEP' ? '잠든 시각' : '시각', at), end ? field('깬 시각', end) : null,
    h('div', { class: 'actions' },
      h('button', { class: 'btn', onclick: busy(async () => { if (!(await confirmSheet('기록 삭제', '이 기록을 삭제할까요?', '삭제', true))) return; await api('/api/care/' + l.id, { method: 'DELETE' }); close(); toast('삭제했어요.'); reload(); }) }, '삭제'),
      h('button', { class: 'btn primary', onclick: busy(async () => {
        for (const [k, i] of Object.entries(inputs)) v[k] = i.value === '' ? null : Number(i.value);
        const body = { value: v, logged_at: toMs(at.value), ai_corrected: l.source === 'CHAT' || l.source === 'VOICE' || l.source === 'PHOTO' };
        if (end && end.value) body.end_at = toMs(end.value);
        await api('/api/care/' + l.id, { method: 'PATCH', body });
        close(); toast('수정했어요.'); reload();
      }) }, '고친 내용 저장하기'))));
}

function upcoming(list) {
  if (!list.length) return h('div', { class: 'list' }, h('div', { class: 'empty' }, '예정된 일정이 없어요.'));
  return h('div', { class: 'list' }, ...list.slice(0, 4).map((s) => h('a', { class: 'sched' + (s.start_at < kstMs(kstDate()) ? ' overdue' : ''), href: '#calendar', style: { color: 'inherit', textDecoration: 'none' } },
    h('div', { class: 'd' }, h('b', null, dday(s.start_at)), h('small', { class: 'muted' }, md(s.start_at))),
    h('div', { class: 'grow' }, h('b', null, s.title), h('div', { class: 'muted', style: { fontSize: '12px' } }, s.window_end && s.type !== 'CUSTOM' ? `권장 기간 ~ ${md(s.window_end)}` : '')),
    h('span', { class: 'chip ' + ({ VACCINE: 'sky', CHECKUP: 'sage', HOSPITAL: 'brand' }[s.type] || '') }, { VACCINE: '접종', CHECKUP: '검진', HOSPITAL: '병원', POSTPARTUM: '산후', MARKET: '거래' }[s.type] || '일정'))));
}

// ---- #logs : full history by day -----------------------------------------------------------------
export async function logs(el) {
  if (needBaby(el)) return;
  const st = { day: kstDate(), cat: '' };
  const body = h('div');
  const dayInp = h('input', { type: 'date', value: st.day, max: kstDate(), style: { width: '160px' } });
  const load = async () => {
    const from = kstMs(st.day), to = from + 86400e3;
    const r = await api(`/api/care?baby_id=${S.baby.id}&from=${from}&to=${to}${st.cat ? '&category=' + st.cat : ''}`);
    clear(body).append(timeline(r.logs || [], [], load));
  };
  const shift = (d) => { const t = kstMs(st.day) + d * 86400e3; if (t > Date.now()) return; st.day = kstDate(t); dayInp.value = st.day; load().catch(fail); };
  dayInp.onchange = () => { st.day = dayInp.value || kstDate(); load().catch(fail); };
  const cats = h('div', { class: 'filters' });
  const drawCats = () => clear(cats).append(...[['', '전체'], ...Object.entries(CAT_LABEL)].map(([k, l]) => h('button', { class: st.cat === k ? 'on' : '', onclick: () => { st.cat = k; drawCats(); load().catch(fail); } }, l)));
  drawCats();
  el.append(h('div', { class: 'row between', style: { marginBottom: '10px' } }, h('a', { class: 'btn small', href: '#today' }, '← 홈'), h('div', { class: 'row' }, h('button', { class: 'btn small', onclick: () => shift(-1) }, '‹'), dayInp, h('button', { class: 'btn small', onclick: () => shift(1) }, '›'))), cats, body);
  await load();
}
