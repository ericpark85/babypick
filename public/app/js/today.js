// "오늘" — summary tiles, quick-record buttons, today's timeline, upcoming schedules; plus the full log list.
import { S, api, h, clear, toast, fail, busy, field, sheet, seg, saveLog, on, ago, hm, hm24, md, dday, dur, kstDate, kstMs, CAT_LABEL, catIcon, icon, queue, confirmSheet } from './core.js';
import { needBaby } from './main.js';

const todayStart = () => kstMs(kstDate());

export async function today(el) {
  if (needBaby(el)) return;
  const b = S.baby;
  const wrap = h('div');
  el.append(wrap);
  let timer = null;
  const load = async () => {
    const [sm, lg] = await Promise.all([
      api(`/api/summary?baby_id=${b.id}`),
      api(`/api/care?baby_id=${b.id}&from=${todayStart() - 6 * 3600e3}`),
    ]);
    draw(sm, lg.logs || []);
  };
  const draw = (sm, logs) => {
    const t = sm.today || {};
    const lastFeed = sm.last?.FEEDING;
    const pending = queue().filter((q) => q.baby_id === b.id);
    clear(wrap).append(
      (t.max_temp && t.max_temp >= 38) ? h('div', { class: 'notice red', style: { marginBottom: '12px' } },
        h('b', null, `오늘 최고 체온 ${t.max_temp.toFixed(1)}℃`), h('br'),
        (b.age?.days ?? 999) < 100 ? '생후 100일 미만 아기의 38℃ 이상 발열은 바로 진료가 필요할 수 있어요. ' : '처지거나 잘 먹지 않으면 진료를 받아 보세요. ',
        h('a', { href: '#local?filter=night&emergency=1' }, '야간·응급 소아과 보기'), ' · ', h('a', { href: 'tel:119' }, '119')) : null,
      hero(b, sm, lastFeed),
      h('div', { class: 'tiles' },
        tile('FEEDING', '수유', `${t.feeds || 0}번`, [t.feed_ml ? `${t.feed_ml}ml` : '', t.breast_min ? `모유 ${t.breast_min}분` : ''].filter(Boolean).join(' · ') || '오늘'),
        tile('DIAPER', '기저귀', `${(t.pee || 0) + (t.poo || 0)}번`, `쉬 ${t.pee || 0} · 응가 ${t.poo || 0}`),
        tile('SLEEP', '잠', dur(t.sleep_min || 0), sm.sleeping_since ? '지금 자는 중' : '오늘'),
        tile('TEMP', '체온', t.max_temp ? `${t.max_temp.toFixed(1)}°` : '—', t.max_temp ? '오늘 가장 높은' : '안 쟀어요')),
      h('div', { class: 'sec-h' }, h('h3', null, '눌러서 바로 기록'), h('a', { href: '#chat' }, '말로 적기 →')),
      quickGrid(sm, load),
      h('div', { class: 'sec-h' }, h('h3', null, `${b.name}의 오늘`), h('a', { href: '#logs' }, '지난 기록')),
      timeline(logs.filter((l) => l.logged_at >= todayStart() || (l.category === 'SLEEP' && !l.end_at)), pending, load),
      h('div', { class: 'sec-h' }, h('h3', null, '곧 다가와요'), h('a', { href: '#calendar' }, '일정 전체')),
      upcoming(sm.upcoming || []),
      h('div', { class: 'shortcuts' },
        h('a', { href: '#growth' }, catIcon(['grow', 'ruler']), '키·몸무게'),
        h('a', { href: '#foods' }, catIcon(['food', 'bowl']), '이유식 첫 음식'),
        h('a', { href: '#reports' }, catIcon(['health', 'doctor']), '병원에 보여줄 기록')),
    );
  };
  await load();
  const off = on((type, m) => {
    if ((type === 'rt' && (m.type === 'log' || m.type === 'schedule')) || type === 'refresh') { clearTimeout(timer); timer = setTimeout(() => load().catch(() => {}), 400); }
  });
  const iv = setInterval(() => load().catch(() => {}), 120000);
  return () => { off(); clearInterval(iv); clearTimeout(timer); };
}

function tile(cat, k, v, s) { return h('div', { class: 'tile' }, h('div', { class: 'k' }, catIcon(cat), k), h('div', { class: 'v ell' }, v), h('div', { class: 's ell' }, s || '\u00a0')); }

// the greeting card: how old, and the one thing parents check most — when the last feed was
function hero(b, sm, lastFeed) {
  const sleeping = sm.sleeping_since;
  const age = b.age || {};
  const hi = age.days != null && age.days >= 0 ? `태어난 지 ${age.days + 1}일째` : (age.label || '');
  return h('div', { class: 'hero' },
    h('div', { class: 'hi' }, hi),
    sleeping
      ? (ago(sleeping).endsWith(' 전') ? h('div', { class: 'big' }, '꿈나라에 간 지', h('br'), ago(sleeping).replace(' 전', '') + '째') : h('div', { class: 'big' }, '이제 막', h('br'), '잠들었어요'))
      : lastFeed
        ? h('div', { class: 'big' }, '마지막 수유', h('br'), ago(lastFeed.at))
        : h('div', { class: 'big' }, `${b.name}의 하루를`, h('br'), '시작해 볼까요?'),
    h('div', { class: 'sub' }, sleeping ? '깨면 아래 ‘깼어요’를 눌러 주세요.' : lastFeed ? lastFeed.text : '아래 버튼을 한 번만 누르면 기록돼요.'),
    h('div', { class: 'acts' },
      h('a', { class: 'btn primary', href: '#chat' }, icon('ask'), '물어보기'),
      h('a', { class: 'btn', href: '#calendar' }, icon('cal'), '일정')));
}

function quickGrid(sm, reload) {
  const sleeping = !!sm.sleeping_since;
  const b = (ic, label, fn, cls = '') => h('button', { class: cls, onclick: fn }, catIcon(ic), label);
  const oneTap = (category, value, label) => busy(async () => {
    const r = await saveLog({ category, value });
    if (r.offline) return reload().catch(() => {});
    undoToast(`${label} 기록했어요`, r.log?.id, reload);
    reload();
  });
  return h('div', { class: 'quick' },
    b(['feed', 'bottle'], '분유', () => feedSheet('formula', reload)),
    b(['feed', 'breast'], '모유', () => feedSheet('breast', reload)),
    b(['diaper', 'drop'], '쉬', oneTap('DIAPER', { pee: true, poo: false }, '쉬')),
    b(['diaper', 'poo'], '응가', () => diaperSheet(reload)),
    sleeping
      ? b(['sleep', 'sun'], '깼어요', busy(async () => { await api('/api/care', { body: { baby_id: S.baby.id, category: 'SLEEP', action: 'end' } }); toast('잘 잤어요! 잠 기록을 마쳤어요.'); reload(); }), 'live')
      : b(['sleep', 'moon'], '잠들었어요', oneTap('SLEEP', {}, '잠든 시간')),
    b(['health', 'thermo'], '체온', () => tempSheet(reload)),
    b(['health', 'pill'], '약', () => medSheet(reload)),
    b(['food', 'bowl'], '이유식', () => foodSheet(reload)),
    b(['feed', 'pump'], '유축', () => feedSheet('pump', reload)),
    b(['grow', 'ruler'], '키·몸무게', () => growthSheet(reload)),
    b(['grow', 'bath'], '목욕', oneTap('BATH', {}, '목욕')),
    b(['grow', 'note'], '메모', () => noteSheet(reload)));
}

function undoToast(msg, id, reload) {
  const t = h('div', { class: 'toast', role: 'status' }, msg, id ? h('button', { class: 'linkbtn', style: { color: '#ffd9c7', marginLeft: '10px' }, onclick: busy(async () => { await api('/api/care/' + id, { method: 'DELETE' }); t.remove(); toast('취소했어요.'); reload(); }) }, '되돌리기') : null);
  document.body.append(t);
  setTimeout(() => t.remove(), 4500);
}

// time picker shared by sheets: "지금" or minutes ago or explicit time
function timePicker() {
  const st = { at: Date.now() };
  const inp = h('input', { type: 'time', value: hm24(st.at), style: { width: '150px' } });
  inp.onchange = () => { const [hh, mm] = inp.value.split(':'); let t = kstMs(kstDate(), `${hh}:${mm}`); if (t > Date.now() + 60000) t -= 86400e3; st.at = t; };
  const set = (m) => { st.at = Date.now() - m * 60000; inp.value = hm24(st.at); };
  st.el = h('div', { class: 'field' }, h('span', { style: { display: 'block', fontSize: '13px', fontWeight: 600, color: 'var(--ink-2)', marginBottom: '4px' } }, '언제'),
    h('div', { class: 'row wrap' }, inp, h('div', { class: 'steppers', style: { marginTop: 0 } }, ...[[0, '지금'], [10, '10분 전'], [30, '30분 전'], [60, '1시간 전']].map(([m, l]) => h('button', { type: 'button', onclick: () => set(m) }, l)))));
  return st;
}

function amountPicker(initial, step, presets, unit, max) {
  const st = { v: initial };
  const big = h('div', { class: 'bigval' });
  const range = h('input', { type: 'range', min: 0, max, step, value: initial });
  const upd = () => { big.textContent = `${st.v}${unit}`; range.value = st.v; };
  range.oninput = () => { st.v = Number(range.value); upd(); };
  upd();
  st.el = h('div', null, big, range, h('div', { class: 'steppers' },
    h('button', { type: 'button', onclick: () => { st.v = Math.max(0, st.v - step); upd(); } }, `−${step}`),
    h('button', { type: 'button', onclick: () => { st.v = Math.min(max, st.v + step); upd(); } }, `+${step}`),
    ...presets.map((p) => h('button', { type: 'button', onclick: () => { st.v = p; upd(); } }, `${p}${unit}`))));
  return st;
}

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

function feedSheet(kind, reload) {
  const tp = timePicker();
  if (kind === 'pump') {
    const am = amountPicker(lastValue('PUMP', 'ml', 100), 10, [60, 100, 150, 200], 'ml', 400);
    return sheet('유축', (close) => h('div', null, am.el, tp.el, h('div', { class: 'actions' }, h('button', { class: 'btn primary', onclick: busy(async () => { remember('PUMP', { ml: am.v }); await submitLog(close, reload, 'PUMP', { ml: am.v }, tp.at); }) }, '저장'))));
  }
  if (kind === 'formula') {
    const am = amountPicker(lastValue('FEED', 'ml', 120), 10, [60, 90, 120, 150, 180], 'ml', 400);
    const st = { k: 'formula' };
    return sheet('분유 먹이기', (close) => h('div', null,
      seg([['formula', '분유'], ['breast_bottle', '유축 모유']], 'formula', (v) => (st.k = v)),
      am.el, tp.el,
      h('div', { class: 'actions' }, h('button', { class: 'btn primary', onclick: busy(async () => { if (!am.v) throw new Error('양을 입력해 주세요.'); remember('FEED', { ml: am.v }); await submitLog(close, reload, 'FEEDING', { kind: st.k, ml: am.v }, tp.at); }) }, '저장'))));
  }
  const L = amountPicker(lastValue('BREAST', 'l', 10), 1, [5, 10, 15], '분', 60);
  const Rr = amountPicker(lastValue('BREAST', 'r', 10), 1, [5, 10, 15], '분', 60);
  return sheet('모유 먹이기', (close) => h('div', null,
    h('div', { class: 'grid2' }, h('div', null, h('b', null, '왼쪽'), L.el), h('div', null, h('b', null, '오른쪽'), Rr.el)),
    tp.el,
    h('div', { class: 'actions' }, h('button', { class: 'btn primary', onclick: busy(async () => {
      if (!L.v && !Rr.v) throw new Error('수유 시간을 입력해 주세요.');
      remember('BREAST', { l: L.v, r: Rr.v });
      await submitLog(close, reload, 'FEEDING', { kind: 'breast', left_min: L.v || null, right_min: Rr.v || null }, tp.at);
    }) }, '저장'))));
}

function diaperSheet(reload) {
  const st = { pee: false, poo: true, color: '노란색', texture: '보통' };
  const tp = timePicker();
  const colors = ['노란색', '황록색', '초록색', '갈색', '검은색', '흰색·회색', '빨간색(피)'];
  const colorSeg = h('div', { class: 'filters' });
  const drawColors = () => { clear(colorSeg).append(...colors.map((c) => h('button', { type: 'button', class: st.color === c ? 'on' : '', onclick: () => { st.color = c; drawColors(); } }, c))); };
  drawColors();
  const photo = { id: null };
  const photoBtn = h('button', { class: 'btn small', type: 'button', onclick: busy(async () => {
    const { pickFile, uploadImage } = await import('./core.js');
    const f = await pickFile('image/*', 'environment'); if (!f) return;
    const r = await uploadImage(f); photo.id = r.id; photoBtn.textContent = '사진 첨부됨 ✓';
  }) }, '사진 첨부 (진료 시 보여 주기)');
  return sheet('응가 기록', (close) => h('div', null,
    seg([['poo', '응가만'], ['both', '응가+쉬']], 'poo', (v) => { st.pee = v === 'both'; }),
    h('div', { class: 'field', style: { marginTop: '12px' } }, h('span', { style: { display: 'block', fontSize: '13px', fontWeight: 600, color: 'var(--ink-2)', marginBottom: '4px' } }, '색'), colorSeg),
    h('div', { style: { marginBottom: '12px' } }, seg([['묽음', '묽음'], ['보통', '보통'], ['단단함', '단단함']], '보통', (v) => (st.texture = v))),
    photoBtn, tp.el,
    h('div', { class: 'actions' }, h('button', { class: 'btn primary', onclick: busy(async () => { await submitLog(close, reload, 'DIAPER', { pee: st.pee, poo: true, color: st.color, texture: st.texture }, tp.at, photo.id ? { image_id: photo.id, source: 'PHOTO' } : {}); }) }, '저장'))));
}

function tempSheet(reload) {
  const am = amountPicker(lastValue('TEMP', 'c', 36.8), 0.1, [36.5, 37.5, 38.0, 38.5], '℃', 42);
  am.el.querySelector('input[type=range]').min = 35;
  const st = { site: '귀' };
  const tp = timePicker();
  const fix = (v) => Math.round(v * 10) / 10;
  return sheet('체온', (close) => h('div', null, am.el, h('div', { style: { margin: '10px 0' } }, seg([['귀', '귀'], ['겨드랑이', '겨드랑이'], ['이마', '이마'], ['항문', '항문']], '귀', (v) => (st.site = v))), tp.el,
    h('div', { class: 'actions' }, h('button', { class: 'btn primary', onclick: busy(async () => { const c = fix(am.v); remember('TEMP', { c }); await submitLog(close, reload, 'TEMP', { c, site: st.site }, tp.at); }) }, '저장'))));
}

function medSheet(reload) {
  const name = h('input', { type: 'text', placeholder: '예: 해열제(아세트아미노펜)', value: lastValue('MED', 'name', ''), list: 'medlist' });
  const dose = h('input', { type: 'number', step: '0.5', inputmode: 'decimal', placeholder: '용량', value: lastValue('MED', 'dose', '') });
  const unit = h('select', null, ...['ml', 'mg', '포', '정', '방울'].map((u) => h('option', { value: u, selected: lastValue('MED', 'unit', 'ml') === u || null }, u)));
  const tp = timePicker();
  return sheet('약 먹이기', (close) => h('div', null,
    h('datalist', { id: 'medlist' }, ...['해열제(아세트아미노펜)', '해열제(이부프로펜)', '해열제(덱시부프로펜)', '정장제', '항생제', '기침·가래약', '콧물약', '비타민D'].map((x) => h('option', { value: x }))),
    field('약 이름', name), h('div', { class: 'row' }, h('div', { class: 'grow' }, field('용량', dose)), h('div', { style: { width: '110px' } }, field('단위', unit))),
    h('p', { class: 'muted', style: { fontSize: '13px' } }, '용량은 처방전·약 설명서·약사 안내를 따라 주세요. 해열제는 종류별로 투약 간격이 달라요.'),
    tp.el,
    h('div', { class: 'actions' }, h('button', { class: 'btn primary', onclick: busy(async () => {
      const v = { name: name.value.trim(), dose: dose.value ? Number(dose.value) : null, unit: unit.value };
      remember('MED', v); await submitLog(close, reload, 'MED', v, tp.at);
    }) }, '저장'))));
}

function foodSheet(reload) {
  const menu = h('input', { type: 'text', placeholder: '예: 소고기 애호박 미음' });
  const ings = h('input', { type: 'text', placeholder: '새로 먹인 재료 (쉼표로 구분, 예: 애호박)' });
  const amount = h('input', { type: 'number', inputmode: 'numeric', placeholder: '먹은 양 (g)' });
  const reaction = h('input', { type: 'text', placeholder: '이상 반응이 있었다면 (예: 입 주변 발진)' });
  const tp = timePicker();
  return sheet('이유식', (close) => h('div', null, field('메뉴', menu), field('재료', ings, '처음 먹는 재료는 3일 동안 반응을 지켜보도록 알려 드려요.'), field('먹은 양', amount), field('반응', reaction), tp.el,
    h('div', { class: 'actions' }, h('button', { class: 'btn primary', onclick: busy(async () => {
      const v = { menu: menu.value.trim() || null, amount: amount.value ? Number(amount.value) : null, unit: 'g', ingredients: ings.value.split(/[,、]/).map((x) => x.trim()).filter(Boolean), reaction: reaction.value.trim() || null };
      if (!v.menu && !v.ingredients.length) throw new Error('메뉴나 재료를 입력해 주세요.');
      await submitLog(close, reload, 'BABY_FOOD', v, tp.at);
    }) }, '저장'))));
}

function growthSheet(reload) {
  const w = h('input', { type: 'number', step: '0.01', inputmode: 'decimal', placeholder: '예: 6.2' });
  const ht = h('input', { type: 'number', step: '0.1', inputmode: 'decimal', placeholder: '예: 62.5' });
  const hc = h('input', { type: 'number', step: '0.1', inputmode: 'decimal', placeholder: '예: 40.1' });
  const date = h('input', { type: 'date', value: kstDate(), max: kstDate() });
  return sheet('키·몸무게', (close) => h('div', null, h('div', { class: 'grid3' }, field('체중 kg', w), field('키 cm', ht), field('머리둘레 cm', hc)), field('측정일', date),
    h('div', { class: 'actions' }, h('button', { class: 'btn primary', onclick: busy(async () => {
      const v = { weight_kg: w.value ? Number(w.value) : null, height_cm: ht.value ? Number(ht.value) : null, head_cm: hc.value ? Number(hc.value) : null };
      if (!v.weight_kg && !v.height_cm && !v.head_cm) throw new Error('하나 이상 입력해 주세요.');
      const at = date.value === kstDate() ? Date.now() : kstMs(date.value, '12:00');
      await submitLog(close, reload, 'GROWTH', v, at);
    }) }, '저장'))));
}

function noteSheet(reload) {
  const t = h('textarea', { placeholder: '예: 오늘 처음 뒤집기 성공!', maxlength: 300 });
  const tp = timePicker();
  return sheet('메모', (close) => h('div', null, t, tp.el, h('div', { class: 'actions' }, h('button', { class: 'btn primary', onclick: busy(async () => { if (!t.value.trim()) throw new Error('내용을 입력해 주세요.'); await submitLog(close, reload, 'NOTE', { text: t.value.trim() }, tp.at); }) }, '저장'))));
}

export function timeline(logs, pending, reload, withDate = false) {
  if (!logs.length && !pending?.length) return h('div', { class: 'timeline' }, h('div', { class: 'empty' }, catIcon(['feed', 'heart']), '아직 기록이 없어요.', h('br'), '위 버튼을 누르거나 ‘물어보기’에서 말로 적어 보세요.'));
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
      }) }, '저장'))));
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
  el.append(h('div', { class: 'row between', style: { marginBottom: '10px' } }, h('a', { class: 'btn small', href: '#today' }, '← 오늘'), h('div', { class: 'row' }, h('button', { class: 'btn small', onclick: () => shift(-1) }, '‹'), dayInp, h('button', { class: 'btn small', onclick: () => shift(1) }, '›'))), cats, body);
  await load();
}
