// 수유일지 (#feedlog: 하루치 수유·유축·이유식, 합계와 간격) and 육아 리포트 (#weekly, and the card on the dashboard).
import { S, api, h, clear, fail, busy, on, md, dur, kstDate, kstMs, catIcon, icon } from './core.js';
import { needBaby } from './main.js';
import { feedSheet, foodSheet, timeline } from './today.js';

const DAY = 86400e3;
const DOW = '일월화수목금토';
const dayLabel = (d) => { const ms = kstMs(d); return `${md(ms)} (${DOW[new Date(ms + 9 * 3600e3).getUTCDay()]})`; };

// ---- 수유일지 ------------------------------------------------------------------------------------
export async function feedlog(el, route) {
  if (needBaby(el)) return;
  const b = S.baby;
  const st = { day: route.q.get('date') || kstDate() };
  const head = h('div');
  const sumBox = h('div');
  const list = h('div');
  const load = async () => {
    const from = kstMs(st.day);
    const r = await api(`/api/care?baby_id=${b.id}&from=${from}&to=${from + DAY}`);
    const rows = (r.logs || []).filter((l) => ['FEEDING', 'PUMP', 'BABY_FOOD'].includes(l.category));
    drawHead();
    clear(sumBox).append(totals(rows));
    clear(list).append(rows.length ? withGaps(rows, load) : h('div', { class: 'timeline' }, h('div', { class: 'empty' }, catIcon(['feed', 'bottle']), '이날은 수유 기록이 없어요.', h('br'), '아래 버튼으로 바로 적을 수 있어요.')));
  };
  const shift = (d) => { const t = kstMs(st.day) + d * DAY; if (t > Date.now()) return; st.day = kstDate(t); history.replaceState(null, '', `#feedlog?date=${st.day}`); load().catch(fail); };
  const drawHead = () => clear(head).append(h('div', { class: 'day-nav' },
    h('button', { class: 'btn small', 'aria-label': '전날', onclick: () => shift(-1) }, '‹'),
    h('b', null, st.day === kstDate() ? `오늘 · ${dayLabel(st.day)}` : dayLabel(st.day)),
    h('button', { class: 'btn small', 'aria-label': '다음날', disabled: st.day >= kstDate() ? true : null, onclick: () => shift(1) }, '›')));
  const reload = () => load().catch(() => {});
  el.append(
    h('a', { class: 'btn small', href: '#today' }, '← 오늘'),
    h('h2', { class: 'page-h', style: { marginTop: '12px' } }, '수유일지'),
    h('p', { class: 'muted', style: { margin: '-6px 0 12px' } }, `${b.name}가 먹은 것을 하루씩 모아 봐요. 분유·모유·유축·이유식이 함께 보여요.`),
    head, sumBox,
    h('div', { class: 'row', style: { gap: '8px', margin: '12px 0' } },
      h('button', { class: 'btn soft grow', onclick: () => feedSheet(null, reload, reload) }, icon('plus'), '수유 기록'),
      h('button', { class: 'btn soft grow', onclick: () => foodSheet(reload) }, icon('plus'), '이유식 기록')),
    h('div', { class: 'sec-h' }, h('h3', null, '먹은 순서'), h('a', { href: '#info/meals' }, '추천 식단 보기')),
    list);
  await load();
  const off = on((type, m) => { if ((type === 'rt' && m.type === 'log') || type === 'refresh') reload(); });
  return off;
}

function totals(rows) {
  const feeds = rows.filter((l) => l.category === 'FEEDING');
  const sum = (arr, k) => arr.reduce((a, l) => a + (Number(l.value?.[k]) || 0), 0);
  const ml = sum(feeds.filter((l) => l.value?.kind !== 'breast'), 'ml');
  const breastMin = sum(feeds.filter((l) => l.value?.kind === 'breast'), 'minutes');
  const pump = sum(rows.filter((l) => l.category === 'PUMP'), 'ml');
  const foods = rows.filter((l) => l.category === 'BABY_FOOD');
  const g = sum(foods, 'amount');
  const at = feeds.map((l) => l.logged_at).sort((a, c) => a - c);
  const gaps = at.slice(1).map((t, n) => (t - at[n]) / 60000).filter((m) => m >= 20 && m <= 360);
  const gap = gaps.length ? gaps.reduce((a, c) => a + c, 0) / gaps.length : null;
  const cell = (label, val, sub) => h('div', null, h('small', null, label), h('b', null, val), sub ? h('small', { class: 'muted' }, sub) : null);
  return h('div', { class: 'card' }, h('div', { class: 'facts four' },
    cell('수유', `${feeds.length}번`, gap ? `평균 ${dur(gap)}마다` : null),
    cell('분유·젖병', ml ? `${ml}ml` : '—', breastMin ? `모유 ${dur(breastMin)}` : null),
    cell('유축', pump ? `${pump}ml` : '—'),
    cell('이유식', foods.length ? `${foods.length}번` : '—', g ? `${g}g` : null)));
}

// the day's feeds, newest first, each with "N시간 만에" since the feed before it
function withGaps(rows, reload) {
  const feedsAsc = rows.filter((l) => l.category === 'FEEDING').map((l) => l.logged_at).sort((a, c) => a - c);
  const tl = timeline(rows, [], reload);
  [...tl.querySelectorAll('.tl-item')].forEach((item, n) => {
    const l = rows[n];
    if (l.category !== 'FEEDING') return;
    const k = feedsAsc.indexOf(l.logged_at);
    if (k > 0) item.querySelector('.who')?.prepend(document.createTextNode(`${dur((l.logged_at - feedsAsc[k - 1]) / 60000)} 만에 · `));
  });
  return tl;
}

// ---- 육아 리포트 -----------------------------------------------------------------------------------
// Last 7 finished days vs the 7 before. Wording stays gentle: compare with the baby's own last week, never with a chart.
const METRICS = [
  { k: 'feeds', label: '수유', unit: '번', cls: 'feed', fmt: (v) => v.toFixed(1).replace(/\.0$/, '') },
  { k: 'feed_ml', label: '분유·젖병 양', unit: 'ml', cls: 'feed', fmt: (v) => Math.round(v / 5) * 5, optional: true },
  { k: 'sleep_min', label: '잠', unit: '', cls: 'sleep', fmt: (v) => dur(v) },
  { k: 'pee', label: '쉬', unit: '번', cls: 'diaper', fmt: (v) => v.toFixed(1).replace(/\.0$/, '') },
  { k: 'poo', label: '응가', unit: '번', cls: 'diaper', fmt: (v) => v.toFixed(1).replace(/\.0$/, '') },
  { k: 'food_g', label: '이유식', unit: 'g', cls: 'food', fmt: (v) => Math.round(v), optional: true },
];
async function weekPair(b) {
  const y = kstDate(Date.now() - DAY);
  const [cur, prev] = await Promise.all([
    api(`/api/summary?baby_id=${b.id}&date=${y}`),
    api(`/api/summary?baby_id=${b.id}&date=${kstDate(kstMs(y) - 7 * DAY)}`),
  ]);
  return [cur.week || [], prev.week || []];
}
const logged = (d) => (d.feeds || 0) + (d.pee || 0) + (d.poo || 0) + (d.sleep_min || 0) + (d.food_g || 0) > 0;
function avg(week, k) { const days = week.filter(logged); return days.length ? days.reduce((a, d) => a + (Number(d[k]) || 0), 0) / days.length : null; }
function trend(cur, prev) {
  if (cur == null || prev == null || prev === 0) return { t: '', cls: '' };
  const p = (cur - prev) / prev;
  if (Math.abs(p) < 0.1) return { t: '지난주와 비슷해요', cls: '' };
  return { t: `지난주보다 ${Math.round(Math.abs(p) * 100)}% ${p > 0 ? '늘었어요' : '줄었어요'}`, cls: p > 0 ? 'up' : 'down' };
}
function bars(week, k, cls) {
  const max = Math.max(1, ...week.map((d) => Number(d[k]) || 0));
  return h('div', { class: 'mini-bars ' + cls, 'aria-hidden': 'true' }, ...week.map((d) => h('i', { style: { height: `${Math.max(4, ((Number(d[k]) || 0) / max) * 100)}%` } })));
}
function reportRows(cur, prev, full) {
  const days = cur.filter(logged).length;
  const rows = METRICS.filter((m) => !m.optional || cur.some((d) => d[m.k] > 0)).map((m) => {
    const a = avg(cur, m.k), p = avg(prev, m.k), tr = trend(a, p);
    return h('div', { class: 'rep-row' },
      h('div', { class: 'x' }, h('small', null, `${m.label} · 하루 평균`), h('b', null, a == null ? '—' : `${m.fmt(a)}${m.unit}`), tr.t ? h('small', { class: 'tr ' + tr.cls }, tr.t) : null),
      bars(cur, m.k, m.cls),
      full ? h('div', { class: 'rep-days' }, ...cur.map((d) => h('span', null, DOW[new Date(kstMs(d.date) + 9 * 3600e3).getUTCDay()]))) : null);
  });
  const temps = cur.map((d) => d.max_temp).filter((c) => c);
  return [
    h('p', { class: 'muted', style: { margin: '0 0 10px', fontSize: '13px' } }, days ? `${md(kstMs(cur[0].date))}~${md(kstMs(cur[6].date))} · 기록한 ${days}일 기준` : '지난 7일 동안 기록이 없어요. 오늘부터 적으면 다음 주에 리포트가 만들어져요.'),
    ...(days ? rows : []),
    temps.length ? h('div', { class: 'notice ' + (Math.max(...temps) >= 38 ? 'red' : 'sage'), style: { marginTop: '10px' } }, `이번 주 가장 높은 체온 ${Math.max(...temps).toFixed(1)}℃`) : null,
  ];
}

/** The report card on the dashboard. */
export function reportCard(b) {
  const box = h('div', { class: 'card report-card' }, h('p', { class: 'muted', style: { margin: 0 } }, '이번 주 리포트를 만드는 중…'));
  weekPair(b).then(([cur, prev]) => {
    clear(box).append(...reportRows(cur, prev, false),
      h('div', { class: 'row', style: { gap: '8px', marginTop: '12px' } },
        h('a', { class: 'btn small', href: '#weekly' }, '날짜별로 보기'),
        h('button', { class: 'btn small', onclick: () => import('./chat.js').then((m) => m.openBebe({ text: '지난 7일 기록으로 육아 리포트를 써 줘. 잘한 점, 지켜볼 점, 다음 주에 해 볼 것 순서로.' })) }, 'AI베베 리포트 듣기')));
  }).catch((e) => clear(box).append(h('p', { class: 'muted', style: { margin: 0 } }, e.message || '리포트를 불러오지 못했어요.')));
  return box;
}

/** #weekly: the same report, bigger, with day labels. */
export async function weekly(el) {
  if (needBaby(el)) return;
  const b = S.baby;
  const [cur, prev] = await weekPair(b);
  el.append(
    h('a', { class: 'btn small', href: '#today' }, '← 오늘'),
    h('h2', { class: 'page-h', style: { marginTop: '12px' } }, `${b.name}의 육아 리포트`),
    h('div', { class: 'card report-card full' }, ...reportRows(cur, prev, true)),
    h('p', { class: 'muted', style: { fontSize: '12.5px', margin: '10px 2px' } }, '비교 대상은 다른 아기가 아니라 지난주의 우리 아기예요. 하루하루 달라도 괜찮아요.'),
    h('div', { class: 'row', style: { gap: '8px' } },
      h('button', { class: 'btn primary grow', onclick: busy(async () => (await import('./chat.js')).openBebe({ text: '지난 7일 기록으로 육아 리포트를 써 줘. 잘한 점, 지켜볼 점, 다음 주에 해 볼 것 순서로.' })) }, 'AI베베 리포트 듣기'),
      h('a', { class: 'btn grow', href: '#reports' }, '병원 기록지')),
    h('div', { class: 'sec-h' }, h('h3', null, '더 보기')),
    h('div', { class: 'shortcuts' },
      h('a', { href: '#feedlog' }, catIcon(['feed', 'bottle']), '수유일지'),
      h('a', { href: '#growth' }, catIcon(['grow', 'ruler']), '키·몸무게 그래프'),
      h('a', { href: '#info/meals' }, catIcon(['food', 'bowl']), '추천 식단')));
}

