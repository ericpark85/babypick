// 알림 시간: 수유·약·이유식·잘 준비·기타 알림을 직접 정하거나, AI 베이비시터가 기록을 보고 추천한 대로
// 한 번에 설정(자동 맞춤을 켜면 매일 새벽 기록에 맞춰 다시 조정).
import { S, api, h, clear, toast, fail, busy, sheet, seg, field, confirmSheet, ago } from './core.js';
import { needBaby } from './main.js';

const KIND = { feed: '수유', med: '약', food: '이유식', bed: '잘 준비', custom: '기타' };
const hmKo = (hm) => { const [h0, m] = hm.split(':').map(Number); return `${h0 < 12 ? '오전' : '오후'} ${h0 % 12 || 12}:${String(m).padStart(2, '0')}`; };
const durKo = (min) => { const hh = Math.floor(min / 60), mm = min % 60; return hh ? (mm ? `${hh}시간 ${mm}분` : `${hh}시간`) : `${mm}분`; };
const when = (r) => (r.mode === 'interval' ? `마지막 수유 ${durKo(r.interval_min)} 뒤` : (r.times || []).map(hmKo).join(', '));
const extra = (r) => [r.lead_min ? `${r.lead_min}분 전에` : null, r.until_day ? `${r.until_day.slice(5).replace('-', '/')}까지` : null, r.note].filter(Boolean).join(' · ');

export async function reminders(el) {
  if (needBaby(el)) return;
  const b = S.baby;
  const box = h('div');
  el.append(h('div', { class: 'row between' }, h('a', { class: 'btn small', href: '#today' }, '← 홈'), h('a', { class: 'btn small', href: '#calendar' }, '캘린더로 보기')),
    h('h3', { style: { margin: '12px 0 4px' } }, '알림 시간'),
    h('p', { class: 'muted', style: { margin: '0 0 12px' } }, `${b.name}의 수유·약·이유식 시간을 정해 두면 가족 모두에게 알려 드려요.`),
    box);
  let d;
  const load = async () => { d = await api(`/api/reminders?baby_id=${b.id}`); draw(); };

  function suggestCard() {
    const sg = d.suggest || [];
    const autoBox = h('input', { type: 'checkbox', checked: d.auto.on ? true : null, disabled: d.helper ? true : null, onchange: busy(async (e) => {
      const on = e.target.checked;
      const r = await api('/api/reminders/auto', { body: { baby_id: b.id, on, apply: on } });
      d.auto.on = on; if (on) { d.items = r.items; d.auto.tuned_at = Date.now(); }
      toast(on ? `자동 맞춤을 켰어요. 추천 알림 ${r.set}개를 설정했어요.` : '자동 맞춤을 껐어요. 지금 알림은 그대로 둬요.');
      draw();
    }) });
    return h('div', { class: 'card remind-ai' },
      h('div', { class: 'row between' }, h('b', null, 'AI 베이비시터 추천'), d.auto.tuned_at ? h('small', { class: 'muted' }, `${ago(d.auto.tuned_at)} 맞춤`) : null),
      h('p', { class: 'muted', style: { fontSize: '13px', margin: '6px 0 10px' } }, `${b.name}의 지난 7일 기록과 나이를 보고 알림 시간을 골랐어요.`),
      sg.length ? h('div', { class: 'remind-sg' }, ...sg.map((x) => h('div', { class: 'remind-sg-i' },
        h('b', null, x.title), h('div', { class: 'remind-when' }, when(x)),
        h('small', { class: 'muted' }, x.reason))))
        : h('p', { class: 'muted' }, '추천하려면 기록이 조금 더 필요해요. 수유를 며칠 기록해 주세요.'),
      d.helper ? h('p', { class: 'muted', style: { fontSize: '12.5px', margin: '10px 0 0' } }, '알림 설정은 가족(보호자)만 바꿀 수 있어요.') : h('div', null,
        h('button', { class: 'btn primary block', style: { marginTop: '12px' }, disabled: sg.length ? null : true, onclick: busy(async () => {
          const r = await api('/api/reminders/auto', { body: { baby_id: b.id, apply: true } });
          d.items = r.items; d.auto.tuned_at = Date.now(); toast(`추천대로 알림 ${r.set}개를 설정했어요.`); draw();
        }) }, '추천대로 설정하기'),
        h('label', { class: 'check', style: { alignItems: 'flex-start', marginTop: '12px' } }, autoBox,
          h('span', null, h('b', null, '자동 맞춤'), h('br'), h('small', { class: 'muted' }, '매일 새벽 4시, 전날까지의 기록에 맞춰 추천 알림 시간을 다시 맞춰요. 직접 고친 알림은 바꾸지 않아요.')))));
  }

  function row(r) {
    const sw = h('input', { type: 'checkbox', 'aria-label': `${r.title} 알림 켜기`, checked: r.enabled ? true : null, disabled: d.helper ? true : null, onchange: busy(async (e) => {
      await api(`/api/reminders/${r.id}`, { method: 'PATCH', body: { enabled: e.target.checked } }); r.enabled = e.target.checked; toast(r.enabled ? '알림을 켰어요.' : '알림을 껐어요.');
    }) });
    return h('div', { class: 'li remind-li' + (r.enabled ? '' : ' off') },
      h('button', { type: 'button', class: 'x', disabled: d.helper ? true : null, onclick: () => editor(r) },
        h('b', null, r.title, r.source === 'auto' ? h('span', { class: 'chip sage', style: { marginLeft: '6px' } }, '추천') : null),
        h('small', { class: 'muted' }, [when(r), extra(r)].filter(Boolean).join(' · '))),
      h('label', { class: 'switch' }, sw, h('i')));
  }

  function draw() {
    const groups = Object.keys(KIND).map((k) => [k, d.items.filter((r) => r.kind === k)]).filter(([, l]) => l.length);
    clear(box).append(
      suggestCard(),
      h('div', { class: 'sec-h' }, h('h3', null, '설정한 알림'), d.helper ? null : h('button', { class: 'btn small primary', onclick: () => editor(null) }, '+ 알림 추가')),
      groups.length ? h('div', null, ...groups.map(([k, l]) => h('div', { class: 'remind-g' }, h('small', { class: 'muted remind-gh' }, KIND[k]), h('div', { class: 'list' }, ...l.map(row)))))
        : h('div', { class: 'card muted' }, '아직 정한 알림이 없어요. 위의 추천을 쓰거나 직접 추가해 보세요.'),
      h('p', { class: 'muted', style: { fontSize: '12px', marginTop: '14px' } }, '알림은 앱 안 알림(종 모양)과, 알림을 켠 휴대폰으로 와요. 약은 의사·약사가 알려 준 횟수와 양을 따라 주세요. 베이비픽은 약의 양이나 횟수를 정하지 않아요.'),
      h('a', { class: 'btn block', href: '#more', style: { marginTop: '8px' } }, '휴대폰 알림 켜기·끄기'));
  }

  function editor(r) {
    const st = {
      kind: r?.kind || 'feed', mode: r?.mode || 'times', times: r?.times?.length ? [...r.times] : ['09:00'],
      interval: r?.interval_min || 180, lead: r?.lead_min || 0,
    };
    const title = h('input', { type: 'text', maxlength: 30, value: r ? r.title.replace(/^약:\s*/, '') : '', placeholder: '예: 해열제, 항생제 시럽' });
    const until = h('input', { type: 'date', value: r?.until_day || '' });
    const note = h('input', { type: 'text', maxlength: 60, value: r?.note || '', placeholder: '예: 5ml, 식후에 (처방대로)' });
    const iv = h('select', null, ...[90, 120, 150, 180, 210, 240, 270, 300, 360, 420, 480].map((m) => h('option', { value: m, selected: m === st.interval || null }, durKo(m))));
    const body = h('div');
    const timesBox = h('div', { class: 'remind-times' });
    const drawTimes = () => {
      clear(timesBox).append(...st.times.map((t, k) => h('div', { class: 'row', style: { gap: '6px' } },
        h('input', { type: 'time', value: t, 'aria-label': `${k + 1}번째 시각`, onchange: (e) => { st.times[k] = e.target.value; } }),
        st.times.length > 1 ? h('button', { type: 'button', class: 'btn small', onclick: () => { st.times.splice(k, 1); drawTimes(); } }, '빼기') : null)),
      st.times.length < 8 ? h('button', { type: 'button', class: 'btn small', onclick: () => { st.times.push('12:00'); drawTimes(); } }, '+ 시각 추가') : null);
    };
    const preset = (n) => { st.times = { 1: ['09:00'], 2: ['09:00', '21:00'], 3: ['08:00', '13:00', '19:00'], 4: ['08:00', '12:00', '16:00', '20:00'] }[n]; drawTimes(); };
    const drawBody = () => {
      drawTimes();
      clear(body).append(
        field('종류', seg(Object.entries(KIND), st.kind, (v) => { st.kind = v; if (v !== 'feed') st.mode = 'times'; drawBody(); })),
        st.kind === 'med' ? field('약 이름', title) : st.kind === 'custom' ? field('알림 이름', title) : null,
        st.kind === 'feed' ? field('언제 알릴까요', seg([['times', '정해진 시각'], ['interval', '마지막 수유 후']], st.mode, (v) => { st.mode = v; drawBody(); })) : null,
        st.mode === 'interval' ? field('마지막 수유 후', iv, '수유를 기록할 때마다 다음 알림이 다시 맞춰져요.') : h('div', { class: 'field' }, h('span', null, '시각'),
          st.kind === 'med' ? h('div', { class: 'row wrap', style: { gap: '6px', marginBottom: '8px' } }, h('small', { class: 'muted', style: { width: '100%' } }, '처방전에 적힌 횟수를 고르면 시각을 채워 드려요'), ...[1, 2, 3, 4].map((n) => h('button', { type: 'button', class: 'chip', onclick: () => preset(n) }, `하루 ${n}번`))) : null,
          timesBox),
        st.mode === 'times' ? field('미리 알림', seg([['0', '정각에'], ['10', '10분 전'], ['30', '30분 전']], String(st.lead), (v) => { st.lead = Number(v); })) : null,
        st.kind === 'med' ? field('끝나는 날', until, '먹이는 기간이 끝나면 알림도 멈춰요. 비워 두면 계속 알려요.') : null,
        field('메모', note),
        h('div', { class: 'actions' },
          r ? h('button', { class: 'btn danger', onclick: busy(async () => {
            if (!(await confirmSheet('알림 삭제', `‘${r.title}’ 알림을 지울까요?`, '삭제', true))) return;
            await api(`/api/reminders/${r.id}`, { method: 'DELETE' }); close(); toast('알림을 지웠어요.'); load();
          }) }, '삭제') : null,
          h('button', { class: 'btn primary', onclick: busy(async () => {
            const nm = title.value.trim();
            if (st.kind === 'med' && !nm) throw new Error('약 이름을 적어 주세요.');
            const payload = {
              baby_id: b.id, kind: st.kind, mode: st.mode,
              title: st.kind === 'med' ? `약: ${nm}` : st.kind === 'custom' ? nm : KIND[st.kind],
              times: st.mode === 'times' ? st.times.filter(Boolean) : [], interval_min: st.mode === 'interval' ? Number(iv.value) : null,
              lead_min: st.mode === 'times' ? st.lead : 0, until_day: st.kind === 'med' ? until.value || null : null, note: note.value.trim() || null,
            };
            if (r) await api(`/api/reminders/${r.id}`, { method: 'PATCH', body: payload }); else await api('/api/reminders', { body: payload });
            close(); toast(r ? '알림을 고쳤어요.' : '알림을 만들었어요.'); load();
          }) }, r ? '저장' : '만들기')),
        r?.source === 'auto' ? h('p', { class: 'muted', style: { fontSize: '12px', margin: '8px 0 0' } }, '고쳐 저장하면 내가 정한 알림이 되어 자동 맞춤이 바꾸지 않아요.') : null);
    };
    const close = sheet(r ? '알림 고치기' : '알림 추가', body);
    drawBody();
  }

  await load().catch((e) => { clear(box).append(h('p', { class: 'muted' }, e.message)); fail(e); });
}
