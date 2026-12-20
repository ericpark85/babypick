// 체크리스트: 오늘 할 일을 시간 순서로 (알림 시간 · 일정·접종 · AI 베이비시터가 기록으로 본 다음 수유·기저귀 · 월령별 기본 일과)
// 와 오늘의 주의사항. 체크는 기기에 하루 단위로 저장된다. 진단·용량 안내는 하지 않는다.
import { S, api, h, clear, fail, hm, hm24, kstDate, kstMs } from './core.js';
import { needBaby } from './main.js';

const KIND = { feed: '수유', med: '약', food: '이유식', bed: '잘 준비', custom: '알림', schedule: '일정', sitter: '지금 할 일', routine: '일과' };
const ckKey = (bid, day) => `bp_check:${bid}:${day}`;
const loadDone = (bid, day) => { try { return new Set(JSON.parse(localStorage.getItem(ckKey(bid, day)) || '[]')); } catch { return new Set(); } };
const saveDone = (bid, day, set) => {
  try {
    localStorage.setItem(ckKey(bid, day), JSON.stringify([...set]));
    // keep a week of days
    for (let i = 0; i < localStorage.length; i++) { const k = localStorage.key(i); if (k?.startsWith(`bp_check:${bid}:`) && k.slice(-10) < kstDate(Date.now() - 7 * 864e5)) localStorage.removeItem(k); }
  } catch { /* private mode */ }
};

/** The baby's usual day by age, when the family has not set its own reminder for that thing. */
export function routine(days, day, has) {
  const m = days / 30.4;
  const at = (t) => kstMs(day, t);
  const out = [
    { key: 'r:morning', at: at('08:00'), kind: 'routine', title: '아침 기저귀 갈고 얼굴·손 닦아 주기' },
    m < 6 ? { key: 'r:tummy', at: at('10:30'), kind: 'routine', title: '깨어 있을 때 터미타임 잠깐', body: '어른이 옆에서 지켜볼 때만, 몇 분씩 짧게요.' }
      : { key: 'r:play', at: at('10:30'), kind: 'routine', title: '눈 맞추고 놀아 주기', body: '그림책 읽기·노래·까꿍 놀이' },
    m >= 1 ? { key: 'r:air', at: at('13:30'), kind: 'routine', title: '환기하고 바깥 공기 쐬기', body: '날씨가 좋으면 짧게 산책해도 좋아요.' } : null,
    { key: 'r:bath', at: at('18:30'), kind: 'routine', title: '목욕', body: '물 온도는 손목 안쪽으로 미지근하게, 5~10분이면 충분해요.' },
    has.bed ? null : { key: 'r:bed', at: at('19:30'), kind: 'routine', title: '잘 준비', body: '불을 줄이고 조용한 놀이로 바꿔요.' },
    { key: 'r:wrap', at: at('21:00'), kind: 'routine', title: '오늘 기록 빠진 것 없는지 확인' },
  ];
  if (m >= 6 && !has.food) {
    out.push({ key: 'r:food1', at: at('11:00'), kind: 'food', title: '이유식', body: '새 재료는 하나씩, 2~3일 지켜보며 늘려요.' });
    if (m >= 8) out.push({ key: 'r:food2', at: at('17:00'), kind: 'food', title: '이유식' });
    if (m >= 10) out.push({ key: 'r:food0', at: at('08:30'), kind: 'food', title: '이유식' });
  }
  return out.filter(Boolean);
}

/** Gentle, general safety notes for this age and season (no diagnosis, no doses). */
export function cautions(days, month) {
  const m = days / 30.4;
  const out = [];
  if (m < 12) out.push('잘 때는 등을 대고, 푹신한 이불·베개·인형 없이 재워요.');
  if (m < 3) out.push('3개월 전 아기가 38℃ 이상이면 바로 소아과나 응급실에 문의하세요.');
  if (m < 6) out.push('달랠 때 세게 흔들지 않아요. 목을 받쳐 안아 주세요.');
  if (m >= 3 && m < 15) out.push('뒤집기·기기가 시작되면 침대·소파 위에 혼자 두지 않아요.');
  if (m >= 6) out.push('작고 단단한 음식(통견과·통포도 등)은 목에 걸릴 수 있어 피하거나 잘게 잘라요.');
  if (m >= 6 && m < 12) out.push('새 이유식 재료는 하루 한 가지, 오전에 먹여 보고 반응을 살펴요.');
  if (m >= 9) out.push('콘센트 덮개·모서리 보호대·안전문을 한 번 더 확인해요.');
  if (m >= 12) out.push('약·세제·동전처럼 삼킬 수 있는 물건은 손이 닿지 않게 치워요.');
  if ([11, 12, 1, 2].includes(month)) out.push('겨울철 실내는 20~22℃, 습도 40~60%로 맞추고 하루 2~3번 환기해요.');
  if ([6, 7, 8].includes(month)) out.push('더운 날엔 한낮 외출을 피하고, 땀띠가 생기지 않게 시원하게 입혀요.');
  if ([3, 4, 5].includes(month)) out.push('미세먼지가 나쁜 날은 외출을 줄이고 환기는 짧게 해요.');
  return out;
}

const hourLabel = (ms) => { const hh = new Date(ms + 9 * 3600e3).getUTCHours(); return `${hh < 12 ? '오전' : '오후'} ${hh % 12 || 12}시`; };

export async function checklist(el) {
  if (needBaby(el)) return;
  const b = S.baby;
  const day = kstDate();
  const done = loadDone(b.id, day);
  const box = h('div', null, h('p', { class: 'muted' }, '오늘 할 일을 모으는 중…'));
  el.append(
    h('div', { class: 'rep-hero' }, h('small', null, `${+day.slice(5, 7)}월 ${+day.slice(8)}일 · ${b.age?.label || ''}`), h('h2', null, `${b.name}의 오늘 체크리스트`),
      h('p', null, '알림 시간·일정·기록을 모아 시간 순서로 정리했어요. 끝낸 일은 눌러서 체크하세요.')),
    box);
  const t0 = kstMs(day), t1 = t0 + 864e5;
  const [sit, rem, sch] = await Promise.all([
    api(`/api/sitter?baby_id=${b.id}`).catch(() => ({ todos: [] })),
    api(`/api/reminders?baby_id=${b.id}`).catch(() => ({ items: [] })),
    api(`/api/schedules?baby_id=${b.id}&from=${t0}&to=${t1}`).catch(() => ({ items: [] })),
  ]);
  const items = [];
  const has = {};
  for (const r of rem.items || []) {
    if (!r.enabled) continue;
    has[r.kind] = true;
    if (r.mode === 'interval') continue; // the next feed comes from the sitter below, from the real last feed
    for (const tm of r.times || []) items.push({ key: `rem:${r.id}:${tm}`, at: kstMs(day, tm), kind: r.kind, title: r.title || KIND[r.kind], body: r.note || '' });
  }
  for (const s of sch.items || sch.schedules || []) {
    if (s.start_at < t0 || s.start_at >= t1) continue;
    items.push({ key: `sch:${s.id}`, at: s.start_at, kind: 'schedule', title: s.title, body: s.all_day ? '하루 일정' : '', link: '#calendar', allDay: !!s.all_day, doneAlready: !!s.is_completed });
  }
  const urgent = [];
  for (const td of sit.todos || []) {
    if (td.kind === 'schedule') continue; // already listed from the calendar
    if (td.kind === 'food' && has.food) continue; // the family's own 이유식 times are listed
    const it = { key: `sit:${td.key || td.kind + ':' + td.at}`, at: td.at || Date.now(), kind: td.kind === 'feed' ? 'feed' : 'sitter', title: td.title, body: td.body, link: td.link, urgent: td.urgent };
    if (td.urgent) urgent.push(it);
    else if (it.at >= t0 && it.at < t1) items.push(it);
  }
  if (b.age?.days != null) items.push(...routine(b.age.days, day, has));
  items.sort((a, c) => (a.allDay ? -1 : c.allDay ? 1 : a.at - c.at));

  const total = () => items.length + urgent.length;
  const doneN = () => [...items, ...urgent].filter((x) => done.has(x.key) || x.doneAlready).length;
  const prog = h('div', { class: 'ck-prog' });
  const drawProg = () => {
    const n = doneN(), all = total();
    clear(prog).append(h('div', { class: 'row between' }, h('b', null, `${all}개 중 ${n}개 했어요`), h('small', { class: 'muted' }, n === all && all ? '오늘도 잘하셨어요' : '')),
      h('div', { class: 'ck-bar' }, h('i', { style: { width: `${all ? Math.round((n / all) * 100) : 0}%` } })));
  };
  const row = (it) => {
    const on = done.has(it.key) || it.doneAlready;
    const past = it.at < Date.now() - 30 * 60e3;
    const input = h('input', { type: 'checkbox', checked: on ? true : null, disabled: it.doneAlready ? true : null, 'aria-label': `${it.title} 했어요`, onchange: (e) => {
      if (e.target.checked) done.add(it.key); else done.delete(it.key);
      saveDone(b.id, day, done); li.classList.toggle('on', e.target.checked); drawProg();
    } });
    const li = h('label', { class: 'ck-item' + (on ? ' on' : '') + (past && !on ? ' late' : '') + (it.urgent ? ' urgent' : '') },
      input,
      h('span', { class: 'ck-time' }, it.allDay ? '하루' : hm24(it.at)),
      h('span', { class: 'x' }, h('b', null, it.title), it.body ? h('small', null, it.body) : null),
      h('span', { class: 'ck-kind' }, KIND[it.kind] || ''),
      it.link && it.link !== '#today' && it.link !== '#checklist' ? h('a', { class: 'btn small', href: it.link, onclick: (e) => e.stopPropagation() }, '보기') : null);
    return li;
  };
  // group by hour; all-day items first
  const groups = [];
  for (const it of items) {
    const g = it.allDay ? '오늘 하루' : hourLabel(it.at);
    if (!groups.length || groups[groups.length - 1].g !== g) groups.push({ g, at: it.allDay ? 0 : it.at, list: [] });
    groups[groups.length - 1].list.push(it);
  }
  const nowH = hourLabel(Date.now());
  const caution = b.age?.days != null ? cautions(b.age.days, +day.slice(5, 7)) : ['아기 생년월일을 넣으면 월령에 맞는 주의사항을 알려 드려요.'];
  drawProg();
  clear(box).append(
    prog,
    urgent.length ? h('div', { class: 'card ck-urgent' }, h('div', { class: 'sec-t' }, '지금 먼저 챙겨요'), ...urgent.map(row)) : null,
    h('div', { class: 'sec-h' }, h('h3', null, '시간별 할 일'), h('a', { class: 'btn small', href: '#reminders' }, '알림 시간 정하기')),
    items.length ? h('div', { class: 'card ck-list' }, ...groups.map((g) => h('div', { class: 'ck-hour' + (g.g === nowH ? ' now' : ''), 'data-at': g.at },
      h('div', { class: 'ck-h' }, g.g, g.g === nowH ? h('span', { class: 'ck-now' }, '지금') : null), ...g.list.map(row))))
      : h('p', { class: 'muted' }, '오늘 할 일이 아직 없어요. 알림 시간을 정하거나 일정을 추가해 보세요.'),
    h('div', { class: 'sec-h' }, h('h3', null, '오늘의 주의사항')),
    h('div', { class: 'card ck-caution' }, h('ul', null, ...caution.map((c) => h('li', null, c))),
      h('p', { class: 'muted', style: { fontSize: '12px', margin: '8px 0 0' } }, '일반적인 육아 안내예요. 아기 상태가 걱정되면 소아과에 문의하세요.')),
    h('div', { class: 'row', style: { gap: '8px', marginTop: '12px' } },
      h('a', { class: 'btn grow', href: '#calendar' }, '일정 추가'),
      h('a', { class: 'btn grow', href: '#weekly?p=day' }, '오늘 리포트')));
  // scroll to the current hour
  // scroll to this hour, or the next hour that has something
  const hourStart = Date.now() - (Date.now() + 9 * 3600e3) % 3600e3;
  setTimeout(() => [...box.querySelectorAll('.ck-hour')].find((g) => +g.dataset.at >= hourStart)?.scrollIntoView({ block: 'start', behavior: 'smooth' }), 150);
}

/** A compact card for the home screen: the next few unchecked things today. */
export function checkCard(b) {
  const box = h('a', { class: 'card ck-card', href: '#checklist' }, h('small', { class: 'muted' }, '오늘 할 일을 모으는 중…'));
  (async () => {
    const day = kstDate(), t0 = kstMs(day), done = loadDone(b.id, day);
    const rem = await api(`/api/reminders?baby_id=${b.id}`).catch(() => ({ items: [] }));
    const has = {}, items = [];
    for (const r of rem.items || []) { if (!r.enabled) continue; has[r.kind] = true; if (r.mode !== 'interval') for (const tm of r.times || []) items.push({ key: `rem:${r.id}:${tm}`, at: kstMs(day, tm), title: r.title || KIND[r.kind] }); }
    if (b.age?.days != null) items.push(...routine(b.age.days, day, has));
    const left = items.filter((x) => !done.has(x.key) && x.at >= Date.now() - 30 * 60e3 && x.at < t0 + 864e5).sort((a, c) => a.at - c.at);
    const n = items.filter((x) => done.has(x.key)).length;
    clear(box).append(
      h('div', { class: 'row between' }, h('b', null, '오늘 체크리스트'), h('small', { class: 'muted' }, `${n}/${items.length} 완료 ›`)),
      left.length ? h('ul', { class: 'ck-mini' }, ...left.slice(0, 3).map((x) => h('li', null, h('span', null, hm(x.at)), x.title))) : h('small', { class: 'muted' }, '남은 할 일이 없어요.'));
  })().catch(fail);
  return box;
}
