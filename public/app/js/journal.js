// 수유일지 (#feedlog: 하루치 수유·유축·이유식, 합계와 간격) and 육아 리포트 (#weekly, and the card on the dashboard).
import { S, api, h, clear, fail, busy, on, md, dur, kstDate, kstMs, catIcon, icon, seg } from './core.js';
import { needBaby } from './main.js';
import { feedSheet, foodSheet, timeline } from './today.js';

const DAY = 86400e3;
const DOW = '일월화수목금토';
const dayLabel = (d) => { const ms = kstMs(d); return `${md(ms)} (${DOW[new Date(ms + 9 * 3600e3).getUTCDay()]})`; };
const dowOf = (d) => new Date(kstMs(d) + 9 * 3600e3).getUTCDay();
const pad = (n) => String(n).padStart(2, '0');

// ---- 기간: 일간 · 주간(월~일) · 월간(달력 한 달) --------------------------------------------------------
const PERIODS = [['day', '일간'], ['week', '주간'], ['month', '월간']];
export function range(p, anchor) {
  if (p === 'day') return [anchor, anchor];
  if (p === 'week') { const f = kstMs(anchor) - ((dowOf(anchor) + 6) % 7) * DAY; return [kstDate(f), kstDate(f + 6 * DAY)]; }
  const [y, m] = anchor.split('-').map(Number);
  return [`${y}-${pad(m)}-01`, `${y}-${pad(m)}-${pad(new Date(Date.UTC(y, m, 0)).getUTCDate())}`];
}
export function shiftAnchor(p, anchor, dir) {
  if (p === 'day') return kstDate(kstMs(anchor) + dir * DAY);
  if (p === 'week') return kstDate(kstMs(anchor) + dir * 7 * DAY);
  const [y, m] = anchor.split('-').map(Number);
  const d = new Date(Date.UTC(y, m - 1 + dir, 1));
  return `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-01`;
}
function rangeLabel(p, anchor) {
  const today = kstDate();
  const [f, t] = range(p, anchor);
  if (p === 'day') return anchor === today ? `오늘 · ${dayLabel(anchor)}` : dayLabel(anchor);
  if (p === 'week') return `${f <= today && today <= t ? '이번 주 · ' : ''}${md(kstMs(f))} ~ ${md(kstMs(t))}`;
  const [y, m] = f.split('-').map(Number);
  return `${f <= today && today <= t ? '이번 달 · ' : ''}${y}년 ${m}월`;
}
/** 일간·주간·월간 switch plus ‹ label › — calls onChange(p, anchor). */
function periodNav(st, onChange) {
  const today = kstDate();
  const next = shiftAnchor(st.p, st.day, 1);
  const canNext = range(st.p, next)[0] <= today;
  return h('div', { class: 'period' },
    seg(PERIODS, st.p, (v) => onChange(v, st.day)),
    h('div', { class: 'day-nav' },
      h('button', { class: 'btn small', 'aria-label': '이전', onclick: () => onChange(st.p, shiftAnchor(st.p, st.day, -1)) }, '‹'),
      h('b', null, rangeLabel(st.p, st.day)),
      h('button', { class: 'btn small', 'aria-label': '다음', disabled: canNext ? null : true, onclick: () => canNext && onChange(st.p, next > today ? today : next) }, '›')));
}
// per-day totals from the server; days still to come are added empty so a month always shows its whole width
const EMPTY = { feeds: 0, feed_ml: 0, breast_min: 0, pump_ml: 0, pee: 0, poo: 0, sleep_min: 0, max_temp: null, food_n: 0, food_g: 0, feed_gap: null };
const stats = (b, f, t) => api(`/api/stats?baby_id=${b.id}&from=${f}&to=${t > kstDate() ? kstDate() : t}`).then((r) => {
  const days = r.days || [];
  for (let d = kstDate(kstMs(days.length ? days[days.length - 1].date : f) + (days.length ? DAY : 0)); d <= t; d = kstDate(kstMs(d) + DAY)) days.push({ date: d, future: true, ...EMPTY });
  return days;
});

// ---- 수유일지 ------------------------------------------------------------------------------------
export async function feedlog(el, route) {
  if (needBaby(el)) return;
  const b = S.baby;
  const st = { p: ['week', 'month'].includes(route.q.get('p')) ? route.q.get('p') : 'day', day: route.q.get('date') || kstDate() };
  if (st.day > kstDate()) st.day = kstDate();
  const head = h('div');
  const sumBox = h('div');
  const list = h('div');
  const dayOnly = h('div');
  const load = async () => {
    drawHead();
    dayOnly.style.display = st.p === 'day' ? '' : 'none';
    if (st.p !== 'day') {
      const [f, t] = range(st.p, st.day);
      const days = await stats(b, f, t);
      clear(sumBox).append(rangeTotals(days));
      clear(list).append(h('div', { class: 'sec-h' }, h('h3', null, '날짜별 수유 횟수')), dayBars(days, 'feeds', 'feed'),
        h('div', { class: 'sec-h' }, h('h3', null, '날짜별 기록')), dayList(days, (d) => go('day', d)));
      return;
    }
    const from = kstMs(st.day);
    const r = await api(`/api/care?baby_id=${b.id}&from=${from}&to=${from + DAY}`);
    const rows = (r.logs || []).filter((l) => ['FEEDING', 'PUMP', 'BABY_FOOD'].includes(l.category));
    clear(sumBox).append(totals(rows));
    clear(list).append(rows.length ? withGaps(rows, load) : h('div', { class: 'timeline' }, h('div', { class: 'empty' }, catIcon(['feed', 'bottle']), '이날은 수유 기록이 없어요.', h('br'), '아래 버튼으로 바로 적을 수 있어요.')));
  };
  const go = (p, day) => { st.p = p; st.day = day > kstDate() ? kstDate() : day; history.replaceState(null, '', `#feedlog?p=${p}&date=${st.day}`); load().catch(fail); window.scrollTo(0, 0); };
  const drawHead = () => clear(head).append(periodNav(st, go));
  const reload = () => load().catch(() => {});
  el.append(
    h('a', { class: 'btn small', href: '#today' }, '← 홈'),
    h('h2', { class: 'page-h', style: { marginTop: '12px' } }, '수유일지'),
    h('p', { class: 'muted', style: { margin: '-6px 0 12px' } }, `${b.name}${((c) => c >= 0 && c < 11172 && c % 28)(b.name.charCodeAt(b.name.length - 1) - 0xac00) ? '이가' : '가'} 먹은 것을 하루·한 주·한 달씩 모아 봐요. 분유·모유·유축·이유식이 함께 보여요.`),
    head, sumBox,
    h('div', { class: 'row', style: { gap: '8px', margin: '12px 0' } },
      h('button', { class: 'btn soft grow', onclick: () => feedSheet(null, reload, reload) }, icon('plus'), '수유 기록'),
      h('button', { class: 'btn soft grow', onclick: () => foodSheet(reload) }, icon('plus'), '이유식 기록')),
    dayOnly,
    list);
  dayOnly.append(h('div', { class: 'sec-h' }, h('h3', null, '먹은 순서'), h('a', { href: '#info/meals' }, '추천 식단 보기')));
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

// 주간·월간 totals: sums for the period and the average per day that has records
const hasRec = (d) => d.feeds + d.food_n + d.pump_ml + d.pee + d.poo + d.sleep_min > 0;
function rangeTotals(days) {
  const rec = days.filter(hasRec);
  const n = rec.length || 1;
  const sum = (k) => days.reduce((a, d) => a + (Number(d[k]) || 0), 0);
  const gaps = days.map((d) => d.feed_gap).filter((g) => g);
  const gap = gaps.length ? gaps.reduce((a, c) => a + c, 0) / gaps.length : null;
  const per = (v, u) => `하루 평균 ${Math.round(v / n * 10) / 10}${u}`;
  const cell = (label, val, sub) => h('div', null, h('small', null, label), h('b', null, val), sub ? h('small', { class: 'muted' }, sub) : null);
  return h('div', { class: 'card' },
    h('div', { class: 'facts four' },
      cell('수유', `${sum('feeds')}번`, rec.length ? per(sum('feeds'), '번') : null),
      cell('분유·젖병', sum('feed_ml') ? `${sum('feed_ml').toLocaleString()}ml` : '—', sum('feed_ml') ? per(sum('feed_ml'), 'ml').replace(/\.\d/, '') : null),
      cell('유축', sum('pump_ml') ? `${sum('pump_ml').toLocaleString()}ml` : '—'),
      cell('이유식', sum('food_n') ? `${sum('food_n')}번` : '—', sum('food_g') ? `${sum('food_g').toLocaleString()}g` : null)),
    h('p', { class: 'muted', style: { margin: '10px 0 0', fontSize: '12.5px' } },
      rec.length ? `${days.filter((d) => !d.future).length}일 중 ${rec.length}일 기록${gap ? ` · 수유 간격은 평균 ${dur(gap)}` : ''}${sum('breast_min') ? ` · 모유 ${dur(sum('breast_min'))}` : ''}` : '이 기간에는 기록이 없어요.'));
}
/** Bars per day with a few date labels underneath (every day for a week, about weekly for a month). */
export function dayBars(days, k, cls, fmt = (v) => v) {
  const max = Math.max(1, ...days.map((d) => Number(d[k]) || 0));
  const many = days.length > 10;
  return h('div', { class: 'card range-bars ' + cls + (many ? ' many' : '') },
    h('div', { class: 'cols' }, ...days.map((d) => {
      const v = Number(d[k]) || 0;
      return h('div', { class: 'col' + (d.date === kstDate() ? ' today' : '') + (d.future ? ' future' : ''), title: `${dayLabel(d.date)} ${fmt(v)}` },
        many ? null : h('small', { class: 'v' }, v ? fmt(v) : ''),
        h('i', { style: { height: `${v ? Math.max(6, (v / max) * 100) : 0}%` } }));
    })),
    h('div', { class: 'labels' }, ...days.map((d, i) => h('span', null, !many ? DOW[dowOf(d.date)] : (i === 0 || dowOf(d.date) === 1 ? String(+d.date.slice(8)) : '')))));
}
function dayList(days, open) {
  const rows = days.filter((d) => !d.future).slice().reverse();
  return h('div', { class: 'list' }, ...rows.map((d) => h('button', { type: 'button', class: 'li day-li', onclick: () => open(d.date) },
    h('div', { class: 'x' }, h('b', null, d.date === kstDate() ? `오늘 · ${dayLabel(d.date)}` : dayLabel(d.date)),
      h('small', { class: 'muted' }, hasRec(d)
        ? [`수유 ${d.feeds}번`, d.feed_ml ? `${d.feed_ml}ml` : null, d.feed_gap ? `${dur(d.feed_gap)}마다` : null, d.pump_ml ? `유축 ${d.pump_ml}ml` : null, d.food_n ? `이유식 ${d.food_n}번` : null].filter(Boolean).join(' · ')
        : '기록 없음')),
    h('span', { class: 'muted' }, '›'))));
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

// What babies of this age usually do in a day: general guidance at the level of 대한소아과학회·AAP sleep and feeding
// advice, shown as a gentle reference beside the baby's own numbers. Never a judgement: every baby differs.
export function ageRef(days) {
  if (days == null) return {};
  const m = days / 30.4;
  const feeds = m < 1 ? [8, 12] : m < 3 ? [6, 8] : m < 6 ? [5, 7] : m < 12 ? [4, 6] : [3, 4];
  const sleep = m < 4 ? [14, 17] : m < 12 ? [12, 16] : m < 24 ? [11, 14] : [10, 13];
  return {
    feeds: `보통 하루 ${feeds[0]}~${feeds[1]}번${m >= 12 ? ' (우유·간식 포함)' : ''}`,
    sleep_min: `보통 하루 ${sleep[0]}~${sleep[1]}시간 (낮잠 포함)`,
    pee: m < 6 ? '보통 하루 6번 이상' : null,
    food_g: m < 6 ? null : m < 9 ? '이유식 초·중기: 하루 1~2번' : m < 12 ? '이유식 후기: 하루 3번' : '유아식 하루 3번 + 간식',
  };
}

// ---- #weekly: 육아 리포트 for a day, a week or a month, compared with the period before -----------------
const CMP = { day: '평소', week: '지난주', month: '지난달' };
function trendP(cur, prev, p) {
  if (cur == null || prev == null || prev === 0) return { t: '', cls: '' };
  const r = (cur - prev) / prev;
  const who = CMP[p];
  if (Math.abs(r) < 0.1) return { t: `${who}${p === 'month' ? '과' : '와'} 비슷해요`, cls: '' };
  return { t: `${who}보다 ${Math.round(Math.abs(r) * 100)}% ${r > 0 ? '늘었어요' : '줄었어요'}`, cls: r > 0 ? 'up' : 'down' };
}
function periodRows(cur, prev, p) {
  const REF = ageRef(S.baby?.age?.days);
  const today = kstDate();
  // averages leave out today while it is still going, unless today is all we are looking at
  const done = p === 'day' ? cur : cur.filter((d) => d.date < today);
  const rec = done.filter(logged);
  const rows = METRICS.filter((m) => !m.optional || cur.some((d) => d[m.k] > 0)).map((m) => {
    const a = avg(done, m.k), pv = avg(prev, m.k);
    // today is still going: show the usual day next to it instead of a percentage
    const tr = p === 'day' && cur[0]?.date === today ? { t: pv ? `평소 하루 ${m.k === 'sleep_min' ? dur(pv) : `${m.fmt(pv)}${m.unit}`}` : '', cls: '' } : trendP(a, pv, p);
    return h('div', { class: 'rep-row' + (p === 'day' ? ' solo' : '') },
      h('div', { class: 'x' }, h('small', null, p === 'day' ? m.label : `${m.label} · 하루 평균`), h('b', null, a == null ? '—' : `${m.fmt(a)}${m.unit}`), tr.t ? h('small', { class: 'tr ' + tr.cls }, tr.t) : null, REF[m.k] ? h('small', { class: 'ref' }, `이 시기 ${REF[m.k]}`) : null),
      p === 'day' ? null : dayBars(cur, m.k, m.cls + ' inline', (v) => (m.k === 'sleep_min' ? dur(v) : `${m.fmt(v)}${m.unit}`)));
  });
  const temps = cur.map((d) => d.max_temp).filter((c) => c);
  const past = cur.filter((d) => !d.future);
  const span = p === 'day' ? (cur[0]?.date === today ? '오늘 지금까지 · 평소(지난 7일 평균)와 함께 보여요' : `${dayLabel(cur[0].date)} · 지난 7일 평균과 비교했어요`) : `${md(kstMs(past[0].date))}~${md(kstMs(past[past.length - 1].date))} · 기록한 ${rec.length}일 기준${cur.some((d) => d.date === today) ? ' (오늘 제외)' : ''}`;
  return [
    h('p', { class: 'muted', style: { margin: '0 0 10px', fontSize: '13px' } }, rec.length ? span : '이 기간에는 기록이 없어요. 기록이 쌓이면 리포트가 만들어져요.'),
    ...(rec.length ? rows : []),
    temps.length ? h('div', { class: 'notice ' + (Math.max(...temps) >= 38 ? 'red' : 'sage'), style: { marginTop: '10px' } }, `${p === 'day' ? '이날' : '이 기간'} 가장 높은 체온 ${Math.max(...temps).toFixed(1)}℃`) : null,
  ];
}
async function periodData(b, p, anchor) {
  const [f, t] = range(p, anchor);
  // what we compare with: the 7 days before (일간), or the period before
  const [pf, pt] = p === 'day' ? [kstDate(kstMs(f) - 7 * DAY), kstDate(kstMs(f) - DAY)] : range(p, shiftAnchor(p, f, -1));
  const [cur, prev] = await Promise.all([stats(b, f, t), stats(b, pf, pt)]);
  return [cur, prev];
}

export async function weekly(el, route) {
  if (needBaby(el)) return;
  const b = S.baby;
  const st = { p: ['day', 'month'].includes(route?.q.get('p')) ? route.q.get('p') : 'week', day: route?.q.get('date') || kstDate() };
  if (st.day > kstDate()) st.day = kstDate();
  const head = h('div');
  const card = h('div', { class: 'card report-card full' });
  const askBtn = h('button', { class: 'btn primary grow' }, 'AI베베 리포트 듣기');
  const load = async () => {
    clear(head).append(periodNav(st, go));
    clear(card).append(h('p', { class: 'muted', style: { margin: 0 } }, '리포트를 만드는 중…'));
    const [cur, prev] = await periodData(b, st.p, st.day);
    clear(card).append(...periodRows(cur, prev, st.p));
    const [f, t] = range(st.p, st.day);
    const what = st.p === 'day' ? `${dayLabel(f)} 하루` : st.p === 'week' ? `${md(kstMs(f))}~${md(kstMs(t))} 한 주` : `${+f.slice(5, 7)}월 한 달`;
    askBtn.onclick = busy(async () => (await import('./chat.js')).openBebe({ text: `${what} 기록으로 육아 리포트를 써 줘. 잘한 점, 지켜볼 점, 다음에 해 볼 것 순서로.` }));
  };
  const go = (p, day) => { st.p = p; st.day = day > kstDate() ? kstDate() : day; history.replaceState(null, '', `#weekly?p=${p}&date=${st.day}`); load().catch(fail); };
  el.append(
    h('div', { class: 'rep-hero' }, h('small', null, b.age?.label || ''), h('h2', null, `${b.name}의 육아 리포트`),
      h('p', null, '기록이 쌓이면 일간·주간·월간 리포트가 자동으로 만들어져요. 매주 월요일과 매달 1일 아침에는 알림으로도 보내 드려요.')),
    head, card,
    h('p', { class: 'muted', style: { fontSize: '12.5px', margin: '10px 2px' } }, '비교 대상은 다른 아기가 아니라 지난 기간의 우리 아기예요. 하루하루 달라도 괜찮아요.'),
    h('div', { class: 'row', style: { gap: '8px' } }, askBtn, h('a', { class: 'btn grow', href: '#reports' }, '병원 기록지')),
    h('div', { class: 'sec-h' }, h('h3', null, '더 보기')),
    h('div', { class: 'shortcuts' },
      h('a', { href: `#feedlog?p=${st.p}` }, catIcon(['feed', 'bottle']), '수유일지'),
      h('a', { href: '#growth' }, catIcon(['grow', 'ruler']), '키·몸무게 그래프'),
      h('a', { href: '#info/meals' }, catIcon(['food', 'bowl']), '추천 식단')));
  await load();
}
