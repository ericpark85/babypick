// 수유일지 (#feedlog: 하루치 수유·유축·이유식, 합계와 간격) and 육아 리포트 (#weekly, and the card on the dashboard).
import { S, api, h, clear, fail, busy, on, md, dur, kstDate, kstMs, catIcon, icon, seg, toast } from './core.js';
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
  days.insight = r.insight || null;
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
  let done = p === 'day' ? cur : cur.filter((d) => d.date < today);
  // a family that only started today still sees today's numbers
  const withToday = p !== 'day' && !done.some(logged) && cur.some(logged);
  if (withToday) done = cur;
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
  const span = p === 'day' ? (cur[0]?.date === today ? '오늘 지금까지 · 평소(지난 7일 평균)와 함께 보여요' : `${dayLabel(cur[0].date)} · 지난 7일 평균과 비교했어요`) : `${md(kstMs(past[0].date))}~${md(kstMs(past[past.length - 1].date))} · 기록한 ${rec.length}일 기준${cur.some((d) => d.date === today) && !withToday ? ' (오늘 제외)' : ''}`;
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

// ---- what the records say: short plain sentences, then the day's rhythm and a card per topic ------------
// a usual time over many days is said to the nearest ten minutes ("오후 9:20쯤")
const clockK = (t, round) => { if (!t) return ''; let [hh, mm] = t.split(':').map(Number); if (round) { const m = Math.round((hh * 60 + mm) / 10) * 10 % 1440; hh = Math.floor(m / 60); mm = m % 60; } return `${hh < 12 ? '오전' : '오후'} ${hh % 12 || 12}:${pad(mm)}`; };
const num1 = (v) => String(Math.round(v * 10) / 10);
const grams = (kg) => { const g = Math.round(Math.abs(kg) * 1000); return g >= 1000 ? `${num1(g / 1000)}kg` : `${g}g`; };
/** Up to six sentences about the period, each { cls, t }. Facts only; the baby is compared with its own earlier days. */
export function highlights(ci, pi, p) {
  if (!ci || !ci.days) return [];
  const who = CMP[p];
  const out = [];
  const add = (cls, t) => out.push({ cls, t });
  if (p !== 'day' && ci.span > 1) add('grow', ci.days >= ci.span && ci.span >= 5 ? `${ci.span}일 동안 하루도 빠짐없이 기록했어요.` : `${ci.span}일 중 ${ci.days}일을 기록했어요.`);
  const sl = ci.sleep || {}, ps = pi?.sleep || {};
  if (sl.longest_min >= 60) add('sleep', `가장 길게 잔 잠은 ${dur(sl.longest_min)}이에요.`);
  if (p !== 'day' && sl.night_min && ps.night_min && Math.abs(sl.night_min - ps.night_min) >= 20) add('sleep', `밤잠이 ${who}보다 하루 평균 ${dur(Math.abs(sl.night_min - ps.night_min))} ${sl.night_min > ps.night_min ? '늘었어요' : '줄었어요'}.`);
  if (sl.bed && sl.wake) add('sleep', `${p === 'day' ? '' : '보통 '}${clockK(sl.bed, p !== 'day')}쯤 잠들고 ${clockK(sl.wake, p !== 'day')}쯤 깼어요.`);
  const fd = ci.feed || {}, pf = pi?.feed || {};
  if (fd.gap_min) add('feed', `수유는 ${p === 'day' ? '' : '보통 '}${dur(fd.gap_min)}마다 했어요.`);
  if (p !== 'day' && pi?.days && pf.night != null && fd.night != null && pf.night - fd.night >= 0.3) add('feed', `밤 수유(자정~새벽 6시)가 하루 평균 ${num1(pf.night)}번에서 ${num1(fd.night)}번으로 줄었어요.`);
  const w = ci.growth?.weight_kg;
  if (w?.now) add('grow', w.before ? `몸무게 ${w.now}kg · 지난 측정보다 ${grams(w.now - w.before)} ${w.now >= w.before ? '늘었어요' : '줄었어요'}.` : `몸무게 ${w.now}kg을 쟀어요.`);
  if (ci.diaper?.watch) add('warn', `빨간색·검은색·흰색 변이 ${ci.diaper.watch}번 기록됐어요. 소아과에 사진을 보여 주세요.`);
  if (ci.fever_days) add('warn', p === 'day' ? '38℃ 이상 체온이 기록됐어요.' : `38℃ 이상 체온이 기록된 날이 ${ci.fever_days}일 있어요.`);
  // the two things to look at never fall off the end
  return [...out.filter((x) => x.cls !== 'warn').slice(0, 6 - out.filter((x) => x.cls === 'warn').length), ...out.filter((x) => x.cls === 'warn')];
}
function highlightCard(lines, p) {
  if (!lines.length) return null;
  return h('div', { class: 'card rep-high' }, h('h3', null, p === 'day' ? '이날 한눈에' : p === 'week' ? '이번 기간 한눈에' : '한 달 한눈에'),
    h('ul', null, ...lines.map((l) => h('li', { class: l.cls }, l.t))));
}
// 24 columns: how much of each hour the baby slept (bars) and when feeds happened (dots)
function flowCard(ci, p) {
  const sl = ci?.hours?.sleep || [], fe = ci?.hours?.feeds || [];
  if (!sl.some((x) => x) && !fe.some((x) => x)) return null;
  const fmax = Math.max(1, ...fe);
  return h('div', { class: 'card rep-flow' },
    h('h3', null, p === 'day' ? '이날의 흐름' : '하루 흐름'),
    h('p', { class: 'muted' }, p === 'day' ? '막대는 잔 시간, 점은 수유한 시간이에요.' : '기록한 날을 겹쳐 본 평균이에요. 막대가 높을수록 그 시간에 자주 잤고, 점이 클수록 자주 먹었어요.'),
    h('div', { class: 'flow', role: 'img', 'aria-label': '시간대별 잠과 수유' }, ...Array.from({ length: 24 }, (_, k) => h('i', { class: k >= 19 || k < 6 ? 'night' : '', style: { height: `${sl[k] ? Math.max(6, Math.min(100, (sl[k] / 60) * 100)) : 0}%` }, title: `${k}시 · 잠 ${sl[k] || 0}분 · 수유 ${fe[k] || 0}번` }))),
    h('div', { class: 'flow-feeds', 'aria-hidden': 'true' }, ...Array.from({ length: 24 }, (_, k) => h('span', null, fe[k] ? h('i', { style: { transform: `scale(${0.55 + 0.45 * (fe[k] / fmax)})` } }) : null))),
    h('div', { class: 'flow-labels', 'aria-hidden': 'true' }, ...['0시', '6시', '12시', '18시', '24시'].map((x) => h('span', null, x))),
    h('div', { class: 'flow-key' }, h('span', { class: 'k-sleep' }, '잠'), h('span', { class: 'k-feed' }, '수유')));
}
const fact = (label, val, sub) => h('div', null, h('small', null, label), h('b', null, val), sub ? h('small', { class: 'muted' }, sub) : null);
function sleepCard(ci, p) {
  const s = ci?.sleep;
  if (!s || !(s.night_min || s.nap_min || s.longest_min)) return null;
  const per = p === 'day' ? '' : ' · 하루 평균';
  return h('div', { class: 'card rep-sec' }, h('h3', null, '잠'),
    h('div', { class: 'facts four' },
      fact(`밤잠${per}`, s.night_min ? dur(s.night_min) : '—', '저녁 7시 뒤 잠든 잠'),
      fact(`낮잠${per}`, s.nap_min ? dur(s.nap_min) : '—', s.naps ? `${p === 'day' ? '' : '하루 '}${num1(s.naps)}번` : null),
      fact('가장 긴 잠', s.longest_min ? dur(s.longest_min) : '—'),
      fact('잠든 시각', s.bed ? clockK(s.bed, p !== 'day') : '—', s.wake ? `깬 시각 ${clockK(s.wake, p !== 'day')}` : null)));
}
function feedCard(ci, p) {
  const f = ci?.feed;
  if (!f || !f.n) return null;
  const kinds = [['분유', f.formula], ['모유', f.breast], ['유축 모유', f.bottle_milk]].filter((x) => x[1]).sort((a, c) => c[1] - a[1]);
  return h('div', { class: 'card rep-sec' }, h('h3', null, '수유'),
    h('div', { class: 'facts four' },
      fact('수유 간격', f.gap_min ? dur(f.gap_min) : '—', f.gap_min ? '가운데 값' : '두 번 넘게 먹으면 나와요'),
      fact('한 번에', f.per_ml ? `${f.per_ml}ml` : '—', f.per_ml ? '분유·젖병 평균' : null),
      fact('밤 수유', `${num1(f.night)}번`, p === 'day' ? '자정~새벽 6시' : '하루 평균 · 자정~6시'),
      fact(kinds[0][0], `${kinds[0][1]}번`, kinds.slice(1).map((x) => `${x[0]} ${x[1]}번`).join(' · ') || null)),
    h('a', { class: 'rep-more', href: `#feedlog?p=${p}` }, '수유일지에서 자세히 ›'));
}
// plain share bars: a name, how many, and a bar as wide as its share
function shareRows(rows, cls) {
  const max = Math.max(1, ...rows.map((r) => r.n));
  return h('div', { class: 'rep-share ' + cls }, ...rows.map((r) => h('div', null, h('span', null, r.name), h('i', null, h('u', { style: { width: `${Math.max(4, (r.n / max) * 100)}%` } })), h('b', null, `${r.n}번`))));
}
function diaperCard(ci) {
  const d = ci?.diaper;
  if (!d || (!d.colors?.length && !(d.no_poo_days && ci.days > 1))) return null;
  return h('div', { class: 'card rep-sec' }, h('h3', null, '기저귀'),
    d.colors?.length ? h('p', { class: 'muted' }, '기록한 응가 색') : null,
    d.colors?.length ? shareRows(d.colors.map((c) => ({ name: c.color, n: c.n })), 'diaper') : null,
    d.no_poo_days && ci.days > 1 ? h('p', { class: 'muted', style: { marginTop: '10px' } }, `응가 기록이 없던 날이 ${d.no_poo_days}일 있어요.`) : null,
    d.watch ? h('div', { class: 'notice red', style: { marginTop: '10px' } }, '빨간색·검은색·흰색 변은 소아과에 사진을 보여 주세요. 진단이 아니라 기록에 적힌 색이에요.') : null);
}
function growthCard(ci) {
  const g = ci?.growth;
  if (!g || (!g.weight_kg?.now && !g.height_cm?.now)) return null;
  const cell = (label, x, unit, diff) => (x?.now ? fact(label, `${x.now}${unit}`, x.before ? `지난 측정보다 ${diff(x.now - x.before)}` : '이 기간에 처음 쟀어요') : null);
  return h('div', { class: 'card rep-sec' }, h('h3', null, '성장'),
    h('div', { class: 'facts' },
      cell('몸무게', g.weight_kg, 'kg', (d) => `${d >= 0 ? '+' : '−'}${grams(d)}`),
      cell('키', g.height_cm, 'cm', (d) => `${d >= 0 ? '+' : '−'}${num1(Math.abs(d))}cm`)),
    h('a', { class: 'rep-more', href: '#growth' }, '성장 그래프 보기 ›'));
}
function whoCard(ci) {
  if (!ci?.who || ci.who.length < 2) return null;
  return h('div', { class: 'card rep-sec' }, h('h3', null, '함께 기록한 가족'), shareRows(ci.who, 'who'),
    h('p', { class: 'muted', style: { marginTop: '10px' } }, `이 기간에 모두 ${ci.logs}번 기록했어요.`));
}
/** The report as a few lines of text, to send to family. */
function reportText(b, st, cur, lines) {
  const today = kstDate();
  let done = st.p === 'day' ? cur : cur.filter((d) => d.date < today);
  if (!done.some(logged)) done = cur;
  const parts = METRICS.map((m) => { const a = avg(done, m.k); return a ? `${m.label} ${m.fmt(a)}${m.unit}` : null; }).filter(Boolean);
  return [`${b.name} 육아 리포트 · ${rangeLabel(st.p, st.day)}`, parts.length ? `${st.p === 'day' ? '' : '하루 평균 '}${parts.join(' · ')}` : null, ...lines.map((l) => `· ${l.t}`), '베이비픽 https://babypick.net'].filter(Boolean).join('\n');
}

export async function weekly(el, route) {
  if (needBaby(el)) return;
  const b = S.baby;
  const st = { p: ['day', 'month'].includes(route?.q.get('p')) ? route.q.get('p') : 'week', day: route?.q.get('date') || kstDate() };
  if (st.day > kstDate()) st.day = kstDate();
  const head = h('div');
  const high = h('div');
  const card = h('div', { class: 'card report-card full' });
  const more = h('div', { class: 'rep-more-box' });
  const askBtn = h('button', { class: 'btn primary grow' }, 'AI베베 리포트 듣기');
  const shareBtn = h('button', { class: 'btn grow' }, '가족에게 보내기');
  const load = async () => {
    clear(head).append(periodNav(st, go));
    clear(card).append(h('p', { class: 'muted', style: { margin: 0 } }, '리포트를 만드는 중…'));
    const [cur, prev] = await periodData(b, st.p, st.day);
    const ci = cur.insight, pi = prev.insight;
    const lines = highlights(ci, pi, st.p);
    clear(high).append(highlightCard(lines, st.p) || '');
    clear(card).append(h('h3', { class: 'rep-h' }, st.p === 'day' ? '하루 기록' : '하루 평균'), ...periodRows(cur, prev, st.p));
    clear(more).append(...[flowCard(ci, st.p), sleepCard(ci, st.p), feedCard(ci, st.p), diaperCard(ci), growthCard(ci), whoCard(ci)].filter(Boolean));
    const [f, t] = range(st.p, st.day);
    const what = st.p === 'day' ? `${dayLabel(f)} 하루` : st.p === 'week' ? `${md(kstMs(f))}~${md(kstMs(t))} 한 주` : `${+f.slice(5, 7)}월 한 달`;
    askBtn.onclick = busy(async () => (await import('./chat.js')).openBebe({ text: `${what} 기록으로 육아 리포트를 써 줘. 잘한 점, 지켜볼 점, 다음에 해 볼 것 순서로.` }));
    shareBtn.onclick = busy(async () => {
      const text = reportText(b, st, cur, lines);
      if (navigator.share) { try { await navigator.share({ title: `${b.name} 육아 리포트`, text }); } catch (e) { if (e?.name !== 'AbortError') throw e; } return; }
      await navigator.clipboard.writeText(text);
      toast('리포트를 복사했어요. 메신저에 붙여 넣어 보내세요.');
    });
  };
  const go = (p, day) => { st.p = p; st.day = day > kstDate() ? kstDate() : day; history.replaceState(null, '', `#weekly?p=${p}&date=${st.day}`); load().catch(fail); };
  el.append(
    h('div', { class: 'rep-hero' }, h('small', null, b.age?.label || ''), h('h2', null, `${b.name}의 육아 리포트`),
      h('p', null, '기록을 모아 하루·한 주·한 달의 잠과 수유 흐름을 정리해 드려요. 매주 월요일과 매달 1일 아침에는 알림으로도 보내 드려요.')),
    head, high, card,
    h('p', { class: 'muted', style: { fontSize: '12.5px', margin: '10px 2px' } }, '비교 대상은 다른 아기가 아니라 지난 기간의 우리 아기예요. 하루하루 달라도 괜찮아요.'),
    more,
    h('div', { class: 'row', style: { gap: '8px', marginTop: '12px' } }, askBtn, shareBtn),
    h('a', { class: 'btn', style: { width: '100%', marginTop: '8px' }, href: '#reports' }, '병원에 보여 줄 기록지 만들기'),
    h('div', { class: 'sec-h' }, h('h3', null, '더 보기')),
    h('div', { class: 'shortcuts' },
      h('a', { href: `#feedlog?p=${st.p}` }, catIcon(['feed', 'bottle']), '수유일지'),
      h('a', { href: '#growth' }, catIcon(['grow', 'ruler']), '키·몸무게 그래프'),
      h('a', { href: '#info/meals' }, catIcon(['food', 'bowl']), '추천 식단')));
  await load();
}
