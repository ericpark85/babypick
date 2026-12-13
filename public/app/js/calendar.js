// "일정" — month view, NIP vaccine / checkup windows, custom events, completion & rescheduling, supplies.
import { S, api, h, clear, toast, fail, busy, field, sheet, seg, md, hm, dday, dow, kstDate, kstMs, on, pickFile, uploadImage, confirmSheet, withWait } from './core.js';
import { needBaby } from './main.js';

const TYPE = { VACCINE: ['접종', 'sky'], CHECKUP: ['검진', 'sage'], HOSPITAL: ['병원', 'brand'], POSTPARTUM: ['산후', 'warn'], MARKET: ['거래', ''], CUSTOM: ['일정', ''] };

export async function calendar(el) {
  if (needBaby(el)) return;
  const now = kstDate();
  const st = { y: +now.slice(0, 4), m: +now.slice(5, 7), sel: now, view: 'month', all: [] };
  const calBox = h('div', { class: 'cal' });
  const listBox = h('div');
  const supBox = h('div');
  const nextBox = h('div', { style: { marginBottom: '14px' } });
  const load = async () => {
    const r = await api(`/api/schedules?baby_id=${S.baby.id}`);
    st.all = (r.schedules || []).sort((a, b) => a.start_at - b.start_at);
    draw();
  };
  const draw = () => { drawNext(); drawCal(); drawList(); };
  // the one thing to take care of first, above the month grid
  function drawNext() {
    const first = st.all.find((s) => !s.is_completed && s.overdue) || st.all.find((s) => !s.is_completed && s.start_at >= kstMs(now));
    clear(nextBox).append(first ? [h('div', { class: 'sec-h', style: { marginTop: '4px' } }, h('h3', null, '가장 먼저 챙길 일')), h('div', { class: 'list' }, row(first, load))] : null);
  }
  const dayOf = (s) => kstDate(s.start_at);

  function drawCal() {
    const first = Date.UTC(st.y, st.m - 1, 1);
    const startDow = new Date(first).getUTCDay();
    const days = new Date(Date.UTC(st.y, st.m, 0)).getUTCDate();
    const byDay = {};
    st.all.forEach((s) => { (byDay[dayOf(s)] ||= []).push(s); });
    const cells = [];
    for (let i = 0; i < 42; i++) {
      const d = new Date(first + (i - startDow) * 86400e3).toISOString().slice(0, 10);
      const other = +d.slice(5, 7) !== st.m;
      if (i >= 35 && other && i % 7 === 0) break;
      const evs = byDay[d] || [];
      cells.push(h('button', { class: 'day' + (other ? ' other' : '') + (d === now ? ' today' : '') + (d === st.sel ? ' sel' : ''), onclick: () => { st.sel = d; draw(); }, 'aria-label': `${d} 일정 ${evs.length}개` },
        h('b', null, +d.slice(8)), h('div', { class: 'dots' }, ...evs.slice(0, 3).map((e) => h('i', { class: e.is_completed ? 'c' : e.type === 'VACCINE' ? 'v' : '' })))));
    }
    clear(calBox).append(
      h('div', { class: 'row between', style: { padding: '2px 4px 8px' } },
        h('button', { class: 'btn small ghost', onclick: () => { st.m--; if (st.m < 1) { st.m = 12; st.y--; } draw(); }, 'aria-label': '이전 달' }, '‹'),
        h('b', null, `${st.y}년 ${st.m}월`),
        h('button', { class: 'btn small ghost', onclick: () => { st.m++; if (st.m > 12) { st.m = 1; st.y++; } draw(); }, 'aria-label': '다음 달' }, '›')),
      h('div', { class: 'grid' }, ...'일월화수목금토'.split('').map((d) => h('div', { class: 'dow' }, d)), ...cells));
  }

  function drawList() {
    const today0 = kstMs(now);
    const selItems = st.all.filter((s) => dayOf(s) === st.sel);
    const overdue = st.all.filter((s) => !s.is_completed && s.overdue);
    const upcoming = st.all.filter((s) => !s.is_completed && !s.overdue && s.start_at >= today0).slice(0, 8);
    const pastAuto = st.all.filter((s) => !s.is_completed && s.source === 'AUTO' && s.window_end && s.window_end < Date.now());
    clear(listBox).append(
      h('div', { class: 'sec-h' }, h('h3', null, `${md(kstMs(st.sel))} (${dow(kstMs(st.sel))})`), h('button', { class: 'linkbtn', onclick: () => editSheet({ date: st.sel }, load) }, '+ 일정 추가')),
      selItems.length ? h('div', { class: 'list' }, ...selItems.map((s) => row(s, load))) : h('div', { class: 'list' }, h('div', { class: 'empty' }, '이 날은 일정이 없어요.')),
      overdue.length ? [h('div', { class: 'sec-h' }, h('h3', { style: { color: 'var(--red)' } }, `권장 시기가 지난 항목 ${overdue.length}`)), h('div', { class: 'list' }, ...overdue.slice(0, 6).map((s) => row(s, load)))] : null,
      pastAuto.length > 2 ? h('div', { class: 'notice info', style: { marginTop: '10px' } }, `이미 맞힌 접종·검진이 있다면 한 번에 완료 처리할 수 있어요 (${pastAuto.length}건). `,
        h('button', { class: 'linkbtn', onclick: busy(async () => { if (!(await confirmSheet('지난 항목 완료 처리', '권장 기간이 이미 지난 자동 일정을 모두 완료로 표시할까요? 실제로 맞히지 않은 접종이 있다면 나중에 개별로 되돌릴 수 있어요.', '완료 처리'))) return; const r = await api('/api/schedules/complete-past', { body: { baby_id: S.baby.id } }); toast(`${r.completed}건을 완료로 표시했어요.`); load(); }) }, '모두 완료로 표시')) : null,
      h('div', { class: 'sec-h' }, h('h3', null, '다가오는 일정')),
      upcoming.length ? h('div', { class: 'list' }, ...upcoming.map((s) => row(s, load))) : h('div', { class: 'list' }, h('div', { class: 'empty' }, '다가오는 일정이 없어요.')),
    );
  }

  async function loadSupplies() {
    const r = await api('/api/supplies');
    clear(supBox).append(h('div', { class: 'sec-h' }, h('h3', null, '소모품 재고'), h('button', { class: 'linkbtn', onclick: () => supplySheet(loadSupplies) }, '+ 추가')),
      (r.supplies || []).length ? h('div', { class: 'list' }, ...r.supplies.map((x) => h('div', { class: 'li' },
        h('div', { class: 'x' }, h('b', null, x.name), h('small', { class: 'muted' }, `${x.quantity}${x.unit} · 하루 ${x.daily_use}${x.unit} 사용`)),
        x.runout_at ? h('span', { class: 'chip ' + (x.runout_at - Date.now() < 3 * 86400e3 ? 'red' : '') }, `${md(x.runout_at)} 소진 예상`) : null,
        h('button', { class: 'btn small ghost', onclick: busy(async () => { await api('/api/supplies/' + x.id, { method: 'DELETE' }); loadSupplies(); }) }, '삭제')))) :
        h('div', { class: 'list' }, h('div', { class: 'empty' }, '기저귀·분유를 등록하면 떨어지기 3일 전에 알려 드려요.')));
  }

  const g = S.me?.user?.google_linked;
  el.append(
    h('div', { class: 'row wrap', style: { marginBottom: '10px' } },
      h('button', { class: 'btn small', onclick: busy(async () => {
        const f = await pickFile('image/*'); if (!f) return;
        const r = await withWait('사진을 올리는 중이에요', async (step) => {
          const up = await uploadImage(f, 'image', 1800);
          step('안내문을 읽는 중이에요');
          return api('/api/chat', { body: { image_id: up.id, mode: 'ocr', baby_id: S.baby.id, text: '일정표' } });
        });
        if (!r) return;
        const card = (r.cards || []).find((c) => c.type === 'schedule_preview');
        if (!card || !card.items.length) throw new Error(r.reply || '일정을 찾지 못했어요.');
        const { renderScheduleCard } = await import('./calendar.js');
        sheet('안내문에서 찾은 일정', renderScheduleCard(card, load));
      }) }, '📷 안내문으로 등록'),
      g ? h('button', { class: 'btn small', onclick: busy(async () => { const r = await api('/api/google/calendar/sync', { body: {} }); toast(`구글 캘린더와 맞췄어요 (보냄 ${r.pushed || 0}, 받음 ${r.pulled || 0}${r.remaining ? `, 남은 ${r.remaining}건은 다시 눌러 주세요` : ''}).`); load(); }) }, '구글 캘린더와 맞추기')
        : h('a', { class: 'btn small', href: '#more/google' }, '구글 캘린더 연결')),
    nextBox, calBox, listBox, supBox);
  await Promise.all([load(), loadSupplies()]);
  const off = on((type, m) => { if (type === 'rt' && m.type === 'schedule') load().catch(() => {}); });
  return off;
}

export function row(s, reload) {
  const [label, cls] = TYPE[s.type] || TYPE.CUSTOM;
  return h('button', { class: 'sched' + (s.is_completed ? ' done' : '') + (s.overdue ? ' overdue' : '') + (s.uncertain ? ' uncertain' : ''), style: { width: '100%', border: 0, borderTop: '1px solid var(--line-2)', background: s.uncertain ? 'var(--warn-soft)' : 'none', textAlign: 'left', cursor: 'pointer', font: 'inherit' }, onclick: () => detail(s, reload) },
    h('div', { class: 'd' }, h('b', null, s.is_completed ? '완료' : dday(s.start_at)), h('small', { class: 'muted' }, md(s.start_at))),
    h('div', { class: 'grow' }, h('b', null, s.title), h('div', { class: 'muted', style: { fontSize: '12px' } },
      [s.all_day ? null : hm(s.start_at), s.location, s.detail?.window ? `권장 ${s.detail.window}` : null, s.uncertain ? '날짜 확인 필요' : null, s.google_event_id ? '구글 연동' : null].filter(Boolean).join(' · '))),
    h('span', { class: 'chip ' + cls }, label));
}

export function detail(s, reload) {
  const done = !!s.is_completed;
  const date = h('input', { type: 'date', value: kstDate(), max: kstDate() });
  sheet(s.title, (close) => h('div', null,
    h('p', { class: 'ink2' }, `${md(s.start_at)} (${dow(s.start_at)})${s.all_day ? '' : ' ' + hm(s.start_at)}`, s.window_end && s.source === 'AUTO' ? ` ~ 권장 마감 ${md(s.window_end)}` : ''),
    s.note ? h('p', { class: 'muted' }, s.note) : null,
    s.prep ? h('div', { class: 'notice info', style: { marginBottom: '10px' } }, '준비물: ', s.prep) : null,
    s.location ? h('p', null, '장소: ', s.location) : null,
    s.completed_at ? h('p', { class: 'muted' }, `${md(s.completed_at)} 완료`) : null,
    !done && (s.type === 'VACCINE' || s.type === 'CHECKUP') ? field('맞힌 날 / 받은 날', date, s.type === 'VACCINE' ? '완료하면 다음 차수 일정이 최소 간격에 맞춰 자동으로 조정돼요.' : null) : null,
    h('div', { class: 'actions' },
      h('button', { class: 'btn', onclick: () => { close(); editSheet(s, reload); } }, '수정·연기'),
      done
        ? h('button', { class: 'btn', onclick: busy(async () => { await api(`/api/schedules/${s.id}/complete`, { body: { undo: true } }); close(); toast('완료를 취소했어요.'); reload(); }) }, '완료 취소')
        : h('button', { class: 'btn primary', onclick: busy(async () => { const r = await api(`/api/schedules/${s.id}/complete`, { body: { date: date.value || kstDate() } }); close(); toast(r.rescheduled ? `완료! 다음 차수(${r.rescheduled.title})를 최소 간격에 맞춰 ${md(r.rescheduled.start_at)}로 옮겼어요.` : '완료로 표시했어요.'); reload(); }) }, '완료'))));
}

export function editSheet(s, reload) {
  const isNew = !s.id;
  const title = h('input', { type: 'text', value: s.title || '', placeholder: '예: 소아과 진료', maxlength: 60 });
  const date = h('input', { type: 'date', value: s.date || (s.start_at ? kstDate(s.start_at) : kstDate()) });
  const time = h('input', { type: 'time', value: s.start_at && !s.all_day ? new Date(s.start_at + 9 * 3600e3).toISOString().slice(11, 16) : '' });
  const loc = h('input', { type: 'text', value: s.location || '', placeholder: '선택' });
  const prep = h('input', { type: 'text', value: s.prep || '', placeholder: '예: 아기수첩, 산모수첩' });
  const st = { type: s.type || 'HOSPITAL', alerts: (s.alert_offsets || [-10080, -1440, 0]).map(Number) };
  const alertOpts = [[-10080, '7일 전'], [-1440, '하루 전'], [-120, '2시간 전'], [0, '당일 오전 9시']];
  const alertBox = h('div', { class: 'filters' });
  const drawAlerts = () => clear(alertBox).append(...alertOpts.map(([v, l]) => h('button', { type: 'button', class: st.alerts.includes(v) ? 'on' : '', onclick: () => { st.alerts = st.alerts.includes(v) ? st.alerts.filter((x) => x !== v) : [...st.alerts, v]; drawAlerts(); } }, l)));
  drawAlerts();
  sheet(isNew ? '일정 추가' : '일정 수정', (close) => h('div', null,
    field('제목', title),
    !isNew && s.source === 'AUTO' ? null : h('div', { style: { marginBottom: '12px' } }, seg([['HOSPITAL', '병원'], ['VACCINE', '접종'], ['CHECKUP', '검진'], ['POSTPARTUM', '산후'], ['CUSTOM', '기타']], st.type, (v) => (st.type = v))),
    h('div', { class: 'grid2' }, field('날짜', date), field('시간 (비우면 종일)', time)),
    field('장소', loc), field('준비물', prep),
    h('div', { class: 'field' }, h('span', { style: { display: 'block', fontSize: '13px', fontWeight: 600, color: 'var(--ink-2)', marginBottom: '4px' } }, '알림'), alertBox),
    s.id && S.me?.user?.google_linked ? h('p', { class: 'muted', style: { fontSize: '13px' } }, '저장하면 구글 캘린더에도 반영돼요.') : null,
    h('div', { class: 'actions' },
      isNew ? null : h('button', { class: 'btn', onclick: busy(async () => { if (!(await confirmSheet('일정 삭제', `'${s.title}' 일정을 삭제할까요?`, '삭제', true))) return; await api('/api/schedules/' + s.id, { method: 'DELETE' }); close(); toast('삭제했어요.'); reload(); }) }, '삭제'),
      h('button', { class: 'btn primary', onclick: busy(async () => {
        if (!title.value.trim()) throw new Error('제목을 입력해 주세요.');
        const body = { title: title.value.trim(), type: st.type, baby_id: S.baby.id, start_at: time.value ? `${date.value} ${time.value}` : date.value, all_day: !time.value, location: loc.value.trim() || null, prep: prep.value.trim() || null, note: s.note || null, alert_offsets: st.alerts };
        if (isNew) {
          const r = await api('/api/schedules', { body });
          toast(r.created ? '일정을 추가했어요.' : '같은 날 같은 일정이 이미 있어요.');
        } else { await api('/api/schedules/' + s.id, { method: 'PATCH', body }); toast('수정했어요.'); }
        close(); reload();
      }) }, '저장'))));
}

function supplySheet(reload) {
  const name = h('input', { type: 'text', placeholder: '예: 기저귀 2단계', list: 'suplist' });
  const qty = h('input', { type: 'number', inputmode: 'numeric', placeholder: '예: 120' });
  const daily = h('input', { type: 'number', inputmode: 'decimal', placeholder: '비우면 월령 기준으로 추정' });
  sheet('소모품 추가', (close) => h('div', null,
    h('datalist', { id: 'suplist' }, ...['기저귀', '분유', '물티슈', '젖병 세정제', '수유패드'].map((x) => h('option', { value: x }))),
    field('품목', name), h('div', { class: 'grid2' }, field('수량', qty), field('하루 사용량', daily)),
    h('div', { class: 'actions' }, h('button', { class: 'btn primary', onclick: busy(async () => {
      await api('/api/supplies', { body: { name: name.value.trim(), quantity: Number(qty.value), daily_use: daily.value ? Number(daily.value) : null } });
      close(); toast('등록했어요. 떨어지기 전에 알려 드릴게요.'); reload();
    }) }, '저장'))));
}

/** Schedule preview (OCR) inside a sheet — reuses the chat card logic with a callback. */
export function renderScheduleCard(c, reload) {
  return (close) => {
    const items = c.items.map((it) => ({ ...it, on: !it.duplicate, date: it.start_at ? kstDate(it.start_at) : '', time: it.start_at && !it.all_day ? new Date(it.start_at + 9 * 3600e3).toISOString().slice(11, 16) : '' }));
    const box = h('div');
    const draw = () => {
      clear(box).append(h('p', { class: 'muted', style: { fontSize: '13px' } }, '노란색은 날짜가 불확실한 항목이에요. 확인 후 등록해 주세요.'),
        h('div', { class: 'list' }, ...items.map((it) => h('div', { class: 'li', style: it.uncertain ? { background: 'var(--warn-soft)' } : {} },
          h('input', { type: 'checkbox', checked: it.on || null, onchange: (e) => (it.on = e.target.checked) }),
          h('div', { class: 'x' },
            h('input', { type: 'text', value: it.title, oninput: (e) => { it.title = e.target.value; it.edited = true; } }),
            h('div', { class: 'row', style: { marginTop: '4px' } },
              h('input', { type: 'date', value: it.date, oninput: (e) => { it.date = e.target.value; it.uncertain = false; it.edited = true; draw(); } }),
              h('input', { type: 'time', value: it.time, oninput: (e) => { it.time = e.target.value; it.edited = true; } })),
            it.duplicate ? h('small', { class: 'chip warn' }, '이미 있는 일정') : null)))),
        h('div', { class: 'actions' }, h('button', { class: 'btn primary', onclick: busy(async () => {
          const sel = items.filter((x) => x.on);
          if (!sel.length) throw new Error('등록할 일정을 선택해 주세요.');
          if (sel.some((x) => !x.date)) throw new Error('날짜가 비어 있는 일정이 있어요.');
          const r = await api('/api/schedules/bulk', { body: { source: 'OCR', edited: sel.some((x) => x.edited), items: sel.map((x) => ({ title: x.title, type: x.type, baby_id: S.baby.id, start_at: x.time ? `${x.date} ${x.time}` : x.date, all_day: !x.time, location: x.location, prep: x.prep })) } });
          close(); toast(`일정 ${r.created}개를 등록했어요.`); reload();
        }) }, '선택한 일정 등록')));
    };
    draw();
    return box;
  };
}
