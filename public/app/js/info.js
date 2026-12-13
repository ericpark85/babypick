// "육아정보" — 추천 식단, 예방접종·검진, 주변 소아과, and the other useful pages in one place, with one search box.
// Every block shows the answer for this baby first (today's menu, the next shot, the nearest open clinic) and one action.
import { S, api, h, clear, toast, fail, busy, sheet, md, dday, kstDate, kstMs, locate } from './core.js';
import { needBaby, loadMe } from './main.js';

const ask = (text) => import('./chat.js').then((m) => m.openBebe({ text })).catch(fail);
const DOW = '일월화수목금토';
// 은/는 after a Korean word (받침 → 은)
const eun = (w) => { const c = (w || '').charCodeAt(w.length - 1) - 0xac00; return w + (c >= 0 && c <= 11171 && c % 28 ? '은' : '는'); };
const dayName = (d, i) => (i === 0 ? '오늘' : i === 1 ? '내일' : `${DOW[new Date(d + 'T00:00:00Z').getUTCDay()]} ${+d.slice(8)}일`);

// topics the search box can find (words parents actually type)
const TOPICS = [
  { t: '이번 주 추천 식단', d: '월령·먹어 본 재료에 맞춘 이유식 메뉴', href: '#info/meals', k: '식단 이유식 메뉴 레시피 미음 죽 진밥 간식 유아식 먹을거' },
  { t: '예방접종 달력', d: '다음 접종일과 맞은 접종', href: '#info/vaccines', k: '접종 예방접종 백신 주사 BCG 비씨지 B형간염 DTaP 폴리오 MMR 수두 독감 로타' },
  { t: '영유아 건강검진', d: '검진 시기와 받은 검진', href: '#info/vaccines?tab=CHECKUP', k: '검진 영유아검진 건강검진 구강검진 발달' },
  { t: '주변 소아과·약국', d: '지금 진료 중인 곳, 대기 제보', href: '#local', k: '소아과 병원 약국 근처 주변 진료 대기 의원' },
  { t: '야간·휴일 소아과', d: '달빛어린이병원, 밤에 여는 곳', href: '#local?filter=night', k: '야간 휴일 주말 밤 새벽 달빛 응급 공휴일' },
  { t: '이유식 첫 음식·알레르기', d: '새 재료 3일 관찰, 반응 기록', href: '#foods', k: '알레르기 반응 두드러기 첫음식 재료 테스트' },
  { t: '키·몸무게 성장 그래프', d: '또래 기준 백분위', href: '#growth', k: '키 몸무게 체중 성장 백분위 머리둘레 발달' },
  { t: '병원 기록지', d: '진료 때 보여 줄 최근 기록 한 장', href: '#reports', k: '병원 진료 기록지 의사 리포트 요약' },
  { t: '응급할 때', d: '119, 질병관리청 1339, 응급실 병상', sheet: true, k: '응급 119 경련 숨 열 고열 응급실 1339' },
];

export async function info(el, route) {
  if (needBaby(el)) return;
  if (route.parts[1] === 'meals') return meals(el);
  if (route.parts[1] === 'vaccines') return vaccines(el, route.q.get('tab') || 'VACCINE');
  const b = S.baby;
  const search = h('input', { type: 'search', placeholder: '무엇이 궁금하세요? (예: 이유식, 접종, 야간 소아과)', 'aria-label': '육아정보 찾기', enterkeyhint: 'search' });
  const found = h('div');
  const blocks = h('div');
  const drawFound = () => {
    const q = search.value.trim();
    if (!q) { clear(found); blocks.classList.remove('hide'); return; }
    const words = q.split(/\s+/);
    // match '밤에' to '밤', '접종은' to '접종': try the word, then without its last syllable (a particle)
    const hits = TOPICS.filter((x) => words.some((w) => (x.t + x.k).includes(w) || (w.length > 1 && (x.t + x.k).includes(w.slice(0, -1)))));
    blocks.classList.add('hide');
    clear(found).append(h('div', { class: 'list' },
      ...hits.map(topicRow),
      h('button', { class: 'li', onclick: () => ask(q) }, h('span', { class: 'x' }, h('b', null, `AI베베에게 “${q}” 물어보기`), h('small', { class: 'muted' }, `${b.name} 기록을 보고 답해 드려요`)), h('span', { class: 'chev' }, '›'))));
  };
  search.addEventListener('input', drawFound);
  search.addEventListener('keydown', (e) => { if (e.key === 'Enter' && !e.isComposing && search.value.trim()) { e.preventDefault(); const hits = TOPICS.filter((x) => (x.t + x.k).includes(search.value.trim())); if (hits.length === 1) go(hits[0]); else ask(search.value.trim()); } });

  el.append(h('h2', { class: 'page-h' }, '육아정보'), h('div', { class: 'info-search' }, search), found, blocks);

  const mealBox = h('div', { class: 'card info-card' }, h('p', { class: 'muted' }, '불러오는 중…'));
  const vacBox = h('div', { class: 'card info-card' }, h('p', { class: 'muted' }, '불러오는 중…'));
  const placeBox = h('div', { class: 'card info-card' }, h('p', { class: 'muted' }, '불러오는 중…'));
  blocks.append(
    mealBox, vacBox, placeBox,
    h('div', { class: 'sec-h' }, h('h3', null, '더 알아보기')),
    h('div', { class: 'list' }, ...TOPICS.slice(5).map(topicRow)));

  // show the page at once; each block fills in when its data arrives
  api(`/api/foods?baby_id=${b.id}`).then((r) => drawMeal(mealBox, r), (e) => drawMeal(mealBox, null, e));
  api(`/api/schedules?baby_id=${b.id}`).then((r) => drawVac(vacBox, r), (e) => drawVac(vacBox, null, e));
  drawPlaces(placeBox);
}

function topicRow(x) {
  return h('button', { class: 'li', onclick: () => go(x) }, h('span', { class: 'x' }, h('b', null, x.t), h('small', { class: 'muted' }, x.d)), h('span', { class: 'chev' }, '›'));
}
function go(x) { if (x.sheet) emergency(); else location.hash = x.href; }

function emergency() {
  sheet('응급할 때', () => h('div', null,
    h('div', { class: 'notice red' }, h('b', null, '숨쉬기 힘들어하거나, 경련, 의식이 흐리면 바로 119에 전화하세요.'), h('br'), '생후 100일 전 아기가 38℃ 이상이면 바로 진료를 받아 보세요.'),
    h('div', { class: 'list', style: { marginTop: '12px' } },
      h('a', { class: 'li', href: 'tel:119' }, h('span', { class: 'x' }, h('b', null, '119 전화'), h('small', { class: 'muted' }, '구급차·응급 상담')), h('span', { class: 'chev' }, '›')),
      h('a', { class: 'li', href: 'tel:1339' }, h('span', { class: 'x' }, h('b', null, '1339 질병관리청 콜센터'), h('small', { class: 'muted' }, '감염병·예방접종 문의')), h('span', { class: 'chev' }, '›')),
      h('a', { class: 'li', href: 'https://www.e-gen.or.kr/egen/search_emergency_room.do', target: '_blank', rel: 'noopener' }, h('span', { class: 'x' }, h('b', null, '응급실 실시간 병상 (E-GEN)'), h('small', { class: 'muted' }, '중앙응급의료센터')), h('span', { class: 'chev' }, '›')),
      h('a', { class: 'li', href: '#local?filter=night&emergency=1' }, h('span', { class: 'x' }, h('b', null, '야간·휴일 소아과 찾기'), h('small', { class: 'muted' }, '달빛어린이병원 포함')), h('span', { class: 'chev' }, '›')))));
}

// ---- blocks on the hub ----------------------------------------------------------------------------
function blockHead(title, linkText, href) {
  return h('div', { class: 'row between', style: { marginBottom: '8px' } }, h('h3', null, title), linkText ? h('a', { href, class: 'more-link' }, linkText) : null);
}

function drawMeal(box, r, err) {
  if (!r) return clear(box).append(blockHead('추천 식단'), h('p', { class: 'muted' }, err?.message || '식단을 불러오지 못했어요.'));
  const p = r.plan || {};
  if (!p.meals_per_day) {
    return clear(box).append(blockHead('추천 식단'),
      h('p', { class: 'big-line' }, '아직은 모유·분유만으로 충분해요'),
      h('p', { class: 'ink2' }, '이유식은 보통 생후 4~6개월 사이에 시작해요. 목을 잘 가누고 음식에 관심을 보이면 소아과와 상의해 쌀미음부터 시작해요.'),
      h('div', { class: 'row wrap', style: { marginTop: '10px' } }, h('button', { class: 'btn small', onclick: () => ask('이유식은 언제, 어떻게 시작하면 돼?') }, 'AI베베에게 묻기')));
  }
  const d0 = p.days?.[0] || { meals: [], snacks: [] };
  const newOne = d0.meals.find((m) => m.new);
  clear(box).append(blockHead(`추천 식단 · 이유식 ${p.stage}`, '이번 주 전체', '#info/meals'),
    h('p', { class: 'muted', style: { margin: '0 0 8px' } }, `하루 ${p.meals_per_day}번${p.snacks_per_day ? ` + 간식 ${p.snacks_per_day}번` : ''} · ${p.amount}`),
    h('div', { class: 'meal-today' }, ...[...d0.meals, ...d0.snacks].map((m) => h('div', { class: 'meal-line' }, h('small', null, m.slot), h('b', null, m.name), m.new ? h('span', { class: 'chip warn' }, `새 재료 ${m.new}`) : null))),
    newOne ? h('p', { class: 'muted', style: { fontSize: '13px', marginTop: '8px' } }, `${eun(newOne.new)} 처음 먹는 재료예요. 3일 동안 같은 메뉴로 반응을 지켜봐요.`) : null,
    r.allergy?.length ? h('p', { class: 'muted', style: { fontSize: '13px' } }, `빼고 짠 재료: ${r.allergy.join(', ')}`) : null);
}

function drawVac(box, r, err) {
  if (!r) return clear(box).append(blockHead('예방접종'), h('p', { class: 'muted' }, err?.message || '일정을 불러오지 못했어요.'));
  const all = (r.schedules || []).filter((s) => s.type === 'VACCINE');
  const ck = (r.schedules || []).filter((s) => s.type === 'CHECKUP' && !s.is_completed).sort((a, b) => a.start_at - b.start_at)[0];
  const todo = all.filter((s) => !s.is_completed).sort((a, b) => a.start_at - b.start_at);
  const done = all.length - todo.length;
  const next = todo[0];
  clear(box).append(blockHead('예방접종', '접종 달력', '#info/vaccines'),
    all.length ? h('div', { class: 'progress', 'aria-label': `예방접종 ${done}/${all.length} 완료` }, h('i', { style: { width: `${Math.round((done / all.length) * 100)}%` } })) : null,
    all.length ? h('p', { class: 'muted', style: { margin: '6px 0 10px', fontSize: '13px' } }, `국가예방접종 ${all.length}개 중 ${done}개 맞았어요`) : null,
    next ? h('a', { class: 'next-shot' + (next.overdue ? ' over' : ''), href: '#info/vaccines' },
      h('span', { class: 'dd' }, next.overdue ? '지났어요' : dday(next.start_at)),
      h('span', null, h('b', null, next.title), h('small', null, next.overdue ? `권장 시기가 지났어요 · ${md(next.start_at)}부터` : `${md(next.start_at)}부터${next.detail?.window ? ` · ${next.detail.window}` : ''}`)))
      : h('p', { class: 'ink2' }, all.length ? '지금 맞아야 할 접종은 모두 맞았어요.' : '생년월일을 넣으면 접종 일정을 자동으로 만들어 드려요.'),
    ck ? h('p', { class: 'muted', style: { margin: '10px 0 0', fontSize: '13px' } }, `다음 영유아검진: ${ck.title} · ${ck.overdue ? '받을 때가 지났어요' : md(ck.start_at) + '부터'}`) : null);
}

async function drawPlaces(box) {
  const head = blockHead('주변 소아과', '지도·전체', '#local');
  try {
    const r = await api('/api/local/places?kind=hospital&filter=open&radius=5');
    const { placeRow } = await import('./local.js');
    clear(box).append(head,
      r.places.length ? h('div', { class: 'list flat' }, ...r.places.slice(0, 3).map(placeRow))
        : h('p', { class: 'ink2' }, '지금 진료 중인 소아과를 근처에서 찾지 못했어요.'),
      h('div', { class: 'row wrap', style: { marginTop: '10px' } },
        h('a', { class: 'btn small', href: '#local?filter=night' }, '야간·휴일'),
        h('a', { class: 'btn small', href: '#local?filter=moonlight' }, '소아 야간·휴일 진료'),
        h('a', { class: 'btn small', href: '#local?kind=pharmacy' }, '약국')),
      r.note ? h('p', { class: 'muted', style: { fontSize: '12px', marginTop: '8px' } }, r.note) : null);
  } catch (e) {
    if (e.status !== 412) return clear(box).append(head, h('p', { class: 'muted' }, e.message));
    clear(box).append(head, h('p', { class: 'ink2' }, '내 위치를 알려 주시면 가까운 소아과를 찾아 드려요.'),
      h('button', { class: 'btn primary', onclick: busy(async () => {
        const p = await locate();
        await api('/api/me/location', { body: { lat: p.lat, lng: p.lng } });
        await loadMe(); toast('동네를 설정했어요.'); drawPlaces(box);
      }) }, '현재 위치로 찾기'),
      h('p', { class: 'muted', style: { fontSize: '12px', marginTop: '8px' } }, '정확한 좌표는 거리 계산에만 쓰고, 다른 사람에게는 동 이름만 보여요.'));
  }
}

// ---- #info/meals: this week's plan ---------------------------------------------------------------
async function meals(el) {
  const b = S.baby;
  const st = { day: 0 };
  const r = await api(`/api/foods?baby_id=${b.id}`);
  const p = r.plan || {};
  const dayBox = h('div');
  const chips = h('div', { class: 'filters' });
  const drawDay = () => {
    clear(chips).append(...(p.days || []).map((d, i) => h('button', { class: st.day === i ? 'on' : '', onclick: () => { st.day = i; drawDay(); } }, dayName(d.date, i))));
    const d = p.days?.[st.day];
    if (!d) return clear(dayBox);
    clear(dayBox).append(h('div', { class: 'list' }, ...[...d.meals, ...d.snacks].map((m) => h('div', { class: 'li meal-row' },
      h('div', { class: 'x' },
        h('small', { class: 'muted' }, m.slot),
        h('b', null, m.name),
        m.ingredients.length ? h('div', { class: 'row wrap', style: { gap: '4px', marginTop: '6px' } }, ...m.ingredients.map((g) => h('span', { class: 'chip' + (g === m.new ? ' warn' : '') }, g === m.new ? `${g} · 새 재료` : g))) : null),
      m.ingredients.length ? h('div', { class: 'meal-acts' },
        h('button', { class: 'btn small', onclick: () => ask(`${b.age?.months ?? ''}개월 아기 ${m.name} 만드는 법 알려줘`) }, '만드는 법'),
        h('button', { class: 'btn small primary', onclick: async () => { const { foodSheet } = await import('./today.js'); foodSheet(() => {}, { menu: m.name, ingredients: m.ingredients }); } }, '먹였어요')) : null))));
  };
  el.append(h('a', { class: 'btn small', href: '#info' }, '← 육아정보'),
    h('h2', { class: 'page-h', style: { marginTop: '12px' } }, '이번 주 추천 식단'));
  if (!p.meals_per_day) {
    el.append(h('div', { class: 'card' }, h('b', null, `${r.months}개월 · 아직 이유식 전이에요`), h('p', { class: 'ink2', style: { margin: '6px 0 0' } }, r.guide)),
      h('button', { class: 'btn block', style: { marginTop: '12px' }, onclick: () => ask('이유식은 언제, 어떻게 시작하면 돼?') }, 'AI베베에게 이유식 시작 묻기'));
    return;
  }
  el.append(
    h('div', { class: 'card' },
      h('b', null, `${r.months}개월 · 이유식 ${p.stage}`),
      h('div', { class: 'facts' },
        h('div', null, h('small', null, '하루'), h('b', null, `${p.meals_per_day}번${p.snacks_per_day ? ` + 간식 ${p.snacks_per_day}` : ''}`)),
        h('div', null, h('small', null, '한 번에'), h('b', null, p.amount.replace('한 번에 ', ''))),
        h('div', null, h('small', null, '질감'), h('b', null, p.texture.split(' (')[0]))),
      h('p', { class: 'muted', style: { margin: '8px 0 0', fontSize: '13px' } }, p.texture)),
    r.testing_note ? h('div', { class: 'notice warn', style: { marginTop: '10px' } }, r.testing_note) : null,
    (p.avoid || []).length ? h('div', { class: 'notice red', style: { marginTop: '10px' } }, `${eun([...new Set(p.avoid)].join(', '))} 빼고 짰어요. 다시 먹이기 전에 소아과와 상의하세요.`) : null,
    h('div', { class: 'sec-h' }, h('h3', null, '날짜별 메뉴'), h('a', { href: '#foods' }, '먹어 본 재료')),
    chips, dayBox,
    h('p', { class: 'muted', style: { fontSize: '12px', marginTop: '14px' } }, '새 재료는 3일에 하나씩, 같은 메뉴로 반응을 지켜보도록 짰어요. 일반적인 이유식 진행 안내라 아기마다 시작 시기와 양이 다를 수 있어요. 알레르기가 걱정되면 소아과와 상의하세요.'),
    h('button', { class: 'btn block', style: { marginTop: '6px' }, onclick: () => ask('이번 주 이유식 식단을 우리 아기에 맞게 짜줘') }, 'AI베베에게 식단 더 물어보기'));
  drawDay();
}

// ---- #info/vaccines: shots and check-ups ----------------------------------------------------------
async function vaccines(el, tab) {
  const { row } = await import('./calendar.js');
  const box = h('div');
  const load = async () => {
    const r = await api(`/api/schedules?baby_id=${S.baby.id}`);
    const all = (r.schedules || []).filter((s) => s.type === tab).sort((a, b) => a.start_at - b.start_at);
    const now0 = kstMs(kstDate());
    const due = all.filter((s) => !s.is_completed && (s.overdue || s.start_at <= now0 + 14 * 86400e3));
    const later = all.filter((s) => !s.is_completed && !due.includes(s));
    const done = all.filter((s) => s.is_completed);
    const word = tab === 'VACCINE' ? '접종' : '검진';
    clear(box).append(
      all.length ? h('div', { class: 'card' },
        h('b', null, `${all.length}개 중 ${done.length}개 ${tab === 'VACCINE' ? '맞았어요' : '받았어요'}`),
        h('div', { class: 'progress', style: { marginTop: '8px' } }, h('i', { style: { width: `${Math.round((done.length / all.length) * 100)}%` } }))) : h('div', { class: 'card' }, h('p', { class: 'ink2', style: { margin: 0 } }, '생년월일이 있으면 일정을 자동으로 만들어 드려요.')),
      due.length ? [h('div', { class: 'sec-h' }, h('h3', null, `지금 챙길 ${word}`)), h('div', { class: 'list' }, ...due.map((s) => row(s, load)))] : null,
      later.length ? [h('div', { class: 'sec-h' }, h('h3', null, '다가오는 ' + word)), h('div', { class: 'list' }, ...later.slice(0, 12).map((s) => row(s, load)))] : null,
      done.length ? h('details', { class: 'opt', style: { marginTop: '14px' } }, h('summary', null, `${tab === 'VACCINE' ? '맞은' : '받은'} ${word} ${done.length}개`), h('div', { class: 'list', style: { marginTop: '8px' } }, ...done.slice().reverse().map((s) => row(s, load)))) : null,
      h('p', { class: 'muted', style: { fontSize: '12px', marginTop: '14px' } }, '질병관리청 표준 예방접종 일정과 영유아 건강검진 시기를 기준으로 만들었어요. 항목을 누르면 완료로 표시하거나 날짜를 옮길 수 있어요. 실제 접종 내역은 ',
        h('a', { href: 'https://nip.kdca.go.kr', target: '_blank', rel: 'noopener' }, '예방접종도우미'), '에서 확인할 수 있어요.'));
  };
  el.append(h('a', { class: 'btn small', href: '#info' }, '← 육아정보'),
    h('h2', { class: 'page-h', style: { marginTop: '12px' } }, tab === 'VACCINE' ? '예방접종 달력' : '영유아 건강검진'),
    h('div', { class: 'seg', style: { marginBottom: '12px' } },
      h('button', { class: tab === 'VACCINE' ? 'on' : '', onclick: () => (location.hash = '#info/vaccines') }, '예방접종'),
      h('button', { class: tab === 'CHECKUP' ? 'on' : '', onclick: () => (location.hash = '#info/vaccines?tab=CHECKUP') }, '영유아검진')),
    box,
    h('button', { class: 'btn block', style: { marginTop: '12px' }, onclick: () => ask(tab === 'VACCINE' ? '다음 예방접종 전에 알아 둘 것 알려줘' : '다음 영유아검진 때 무엇을 보나요?') }, 'AI베베에게 묻기'));
  await load();
}
