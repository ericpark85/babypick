// "AI 대화" — chat-to-log, voice (record → STT → answer → optional TTS), photo modes, editable result cards.
import { S, api, h, clear, toast, fail, busy, field, sheet, saveLog, icon, hm, md, kstDate, kstMs, pickFile, uploadImage, uploadAudio, confirmSheet } from './core.js';
import { needBaby } from './main.js';

const SUGGEST = ['방금 분유 140 먹었어', '20분 전에 쉬하고 응가했어', '지금 잠들었어', '열이 38도인데 어떻게 해?', '이번 주 기록 요약해줘', '근처 야간 소아과 알려줘', '다음 주 화요일 오후 3시 소아과 예약 등록해줘'];

export async function chat(el, route, mainEl) {
  if (needBaby(el)) return;
  mainEl.classList.add('chatmode');
  el.style.cssText = 'display:flex;flex-direction:column;flex:1;min-height:0';
  const st = { sid: localStorage.getItem('bp_chat_sid') || null, sending: false, rec: null };
  const list = h('div', { class: 'msgs', 'aria-live': 'polite' });
  const input = h('textarea', { rows: 1, placeholder: '말하듯 적어 보세요 (예: 방금 분유 140 먹었어)', 'aria-label': '메시지' });
  const sendBtn = h('button', { class: 'icon-btn send', 'aria-label': '보내기' }, icon('send'));
  const micBtn = h('button', { class: 'icon-btn', 'aria-label': '음성으로 말하기' }, icon('mic'));
  const camBtn = h('button', { class: 'icon-btn', 'aria-label': '사진 보내기' }, icon('cam'));
  const sessBtn = h('button', { class: 'btn small' }, '대화 목록');

  input.addEventListener('input', () => { input.style.height = 'auto'; input.style.height = Math.min(140, input.scrollHeight) + 'px'; });
  input.addEventListener('keydown', (e) => { if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) { e.preventDefault(); send({ text: input.value }); } });
  sendBtn.onclick = () => send({ text: input.value });
  camBtn.onclick = photoMenu;
  micBtn.onclick = toggleRec;
  sessBtn.onclick = sessions;

  el.append(
    h('div', { class: 'chat-top' }, h('div', { class: 'disc grow' }, S.config?.disclaimer || '도우미 답변은 참고용이에요. 진단은 꼭 의사 선생님께 받아 주세요.'), sessBtn,
      h('button', { class: 'btn small', onclick: () => { st.sid = null; localStorage.removeItem('bp_chat_sid'); drawEmpty(); } }, '새 대화')),
    list,
    h('div', { class: 'composer' },
      h('div', { class: 'suggest' }, ...SUGGEST.map((t) => h('button', { onclick: () => send({ text: t }) }, t))),
      h('div', { class: 'row' }, camBtn, micBtn, h('div', { class: 'grow' }, input), sendBtn)));

  // empty chat: a short hello and three ways to start, each one tap (no reading a manual first)
  function drawEmpty() {
    const start = (ic, t, ex, fn) => h('button', { class: 'starter', onclick: fn }, h('span', { class: 'si' }, icon(ic)), h('span', null, h('b', null, t), h('small', null, ex)));
    clear(list).append(
      h('div', { class: 'msg assistant' }, h('div', { class: 'b' }, `안녕하세요! ${S.baby.name} 기록을 도와드릴게요.\n편하게 말하듯 적거나, 아래에서 골라 보세요.`)),
      h('div', { class: 'starters' },
        start('note', '말로 기록하기', '“방금 분유 140 먹었어”', () => send({ text: '방금 분유 140 먹었어' })),
        start('ask', '궁금한 것 묻기', '“열이 38도인데 어떻게 해?”', () => send({ text: '열이 38도인데 어떻게 해?' })),
        start('cam', '사진으로 보내기', '젖병 눈금·병원 안내문', photoMenu)));
  }
  async function loadSession() {
    if (!st.sid) return drawEmpty();
    try {
      const r = await api('/api/chat/sessions/' + st.sid);
      clear(list);
      if (!r.messages.length) drawEmpty();
      r.messages.forEach((m) => list.append(renderMsg(m)));
      scroll();
    } catch (e) { st.sid = null; localStorage.removeItem('bp_chat_sid'); drawEmpty(); }
  }
  function scroll() { requestAnimationFrame(() => { list.scrollTop = list.scrollHeight; window.scrollTo(0, document.body.scrollHeight); }); }

  async function send({ text = '', image_id = null, image_url = null, audio_id = null, mode = '' }) {
    text = text.trim();
    if (st.sending || (!text && !image_id && !audio_id)) return;
    st.sending = true; sendBtn.disabled = true;
    input.value = ''; input.style.height = 'auto';
    if (list.querySelector('.msg.assistant:only-child')) clear(list);
    const mine = h('div', { class: 'msg user' }, image_url ? h('img', { class: 'ph', src: image_url, alt: '보낸 사진' }) : null, text || audio_id ? h('div', { class: 'b' }, text || '🎙 음성 메시지') : null);
    list.append(mine);
    const typing = h('div', { class: 'typing' }, audio_id ? '음성을 듣고 있어요…' : image_id ? '사진을 살펴보는 중…' : '생각하는 중…');
    list.append(typing); scroll();
    try {
      const r = await api('/api/chat', { body: { text, image_id, audio_id, mode, session_id: st.sid, baby_id: S.baby.id } });
      st.sid = r.session_id; localStorage.setItem('bp_chat_sid', st.sid);
      if (r.transcript) mine.querySelector('.b').textContent = '🎙 ' + r.transcript;
      typing.remove();
      list.append(renderMsg({ role: 'assistant', content: r.reply, cards: r.cards, refs: r.refs, is_red_flag: r.red_flag, created_at: Date.now() }));
      scroll();
    } catch (e) {
      typing.remove();
      list.append(h('div', { class: 'msg assistant' }, h('div', { class: 'b', style: { color: 'var(--red)' } }, e.message)));
      if (text) input.value = text;
    } finally { st.sending = false; sendBtn.disabled = false; }
  }

  function photoMenu() {
    sheet('사진으로 할 일', (close) => h('div', { class: 'list' },
      ...[['bottle', '젖병 사진으로 먹은 양 기록', '남은 양의 눈금을 읽어 기록 카드로 보여 드려요.'],
        ['ocr', '안내문·예약표로 일정 등록', '조리원·병원 일정표를 찍으면 날짜를 찾아 드려요. 불확실한 날짜는 노랗게 표시해요.'],
        ['symptom', '증상 사진 보여주기', '발진·대변 색 등. 진단이 아닌 관찰 정보로만 안내해요.']].map(([mode, t, d]) =>
        h('button', { class: 'li', onclick: busy(async () => {
          close();
          const f = await pickFile('image/*', mode === 'ocr' ? null : 'environment'); if (!f) return;
          const up = await uploadImage(f, 'image', mode === 'ocr' ? 1800 : 1280);
          await send({ text: input.value, image_id: up.id, image_url: up.url, mode });
        }) }, h('span', { class: 'x' }, h('b', null, t), h('small', { class: 'muted' }, d)), h('span', { class: 'chev' }, '›')))));
  }

  async function toggleRec() {
    if (st.rec) { st.rec.stop(); return; }
    if (!navigator.mediaDevices?.getUserMedia || !window.MediaRecorder) return toast('이 브라우저는 음성 녹음을 지원하지 않아요. 키보드의 마이크 버튼을 써 주세요.', true);
    let stream;
    try { stream = await navigator.mediaDevices.getUserMedia({ audio: true }); } catch { return toast('마이크 권한을 허용해 주세요.', true); }
    const mime = ['audio/webm;codecs=opus', 'audio/mp4', 'audio/ogg'].find((m) => MediaRecorder.isTypeSupported?.(m)) || '';
    const rec = new MediaRecorder(stream, mime ? { mimeType: mime } : undefined);
    const chunks = [];
    const startedAt = Date.now();
    rec.ondataavailable = (e) => e.data.size && chunks.push(e.data);
    rec.onstop = async () => {
      stream.getTracks().forEach((t) => t.stop());
      st.rec = null; micBtn.classList.remove('rec'); clear(micBtn).append(icon('mic'));
      clearTimeout(st.recTimer);
      if (Date.now() - startedAt < 700) return toast('조금 더 길게 말해 주세요.');
      const blob = new Blob(chunks, { type: (rec.mimeType || 'audio/webm').split(';')[0] });
      try { const up = await uploadAudio(blob); await send({ audio_id: up.id }); } catch (e) { fail(e); }
    };
    rec.start();
    st.rec = rec; micBtn.classList.add('rec'); clear(micBtn).append(icon('stop'));
    st.recTimer = setTimeout(() => rec.state === 'recording' && rec.stop(), 30000);
    toast('말씀하세요. 다시 누르면 보내요 (최대 30초).');
  }

  async function sessions() {
    const r = await api('/api/chat/sessions').catch((e) => { fail(e); return null; });
    if (!r) return;
    sheet('지난 대화', (close) => h('div', null, r.sessions.length ? h('div', { class: 'list' }, ...r.sessions.map((s) => h('div', { class: 'li' },
      h('button', { class: 'x linkbtn', style: { textAlign: 'left', color: 'inherit' }, onclick: () => { st.sid = s.id; localStorage.setItem('bp_chat_sid', s.id); close(); loadSession(); } }, h('b', { class: 'ell' }, s.title || '대화'), h('small', { class: 'muted' }, `${md(s.updated_at)} ${hm(s.updated_at)}`)),
      h('button', { class: 'btn small ghost', onclick: busy(async () => { if (!(await confirmSheet('대화 삭제', '이 대화를 삭제할까요? 저장된 기록은 지워지지 않아요.', '삭제', true))) return; await api('/api/chat/sessions/' + s.id, { method: 'DELETE' }); if (st.sid === s.id) { st.sid = null; localStorage.removeItem('bp_chat_sid'); drawEmpty(); } close(); toast('삭제했어요.'); }) }, '삭제')))) : h('p', { class: 'muted' }, '지난 대화가 없어요.')));
  }

  await loadSession();
  setTimeout(() => input.focus(), 50);
  return () => { st.rec?.stop(); mainEl.classList.remove('chatmode'); };
}

// ---- rendering ----------------------------------------------------------------------------------
function renderMsg(m) {
  const user = m.role === 'user';
  const el = h('div', { class: 'msg ' + (user ? 'user' : 'assistant') + (m.is_red_flag && !user ? ' red' : '') });
  if (m.image_url) el.append(h('img', { class: 'ph', src: m.image_url, alt: '사진' }));
  if (m.content) el.append(h('div', { class: 'b' }, m.content));
  for (const c of m.cards || []) { const n = card(c); if (n) el.append(n); }
  if (!user && (m.refs || []).length) el.append(h('div', { class: 'refs' }, '참고: ', m.refs.map((r, i) => `[${i + 1}] ${r.title}${r.source ? ` (${r.source})` : ''}`).join(' · ')));
  if (!user && m.content) el.append(h('div', { class: 'meta' }, m.created_at ? hm(m.created_at) : '', h('button', { class: 'linkbtn', style: { fontSize: '12px' }, onclick: busy(() => speak(m.content)) }, '🔊 읽어주기')));
  return el;
}

let audioEl = null;
async function speak(text) {
  const r = await api('/api/voice/tts', { body: { text: text.slice(0, 400) } });
  if (!r.audio) {
    if ('speechSynthesis' in window) { const u = new SpeechSynthesisUtterance(text.slice(0, 400)); u.lang = 'ko-KR'; speechSynthesis.cancel(); speechSynthesis.speak(u); return; }
    throw new Error('지금은 음성으로 읽어 드릴 수 없어요.');
  }
  audioEl?.pause();
  audioEl = new Audio(`data:${r.mime || 'audio/mpeg'};base64,${r.audio}`);
  await audioEl.play();
}

function card(c) {
  switch (c.type) {
    case 'log': return logCard(c.log);
    case 'redflag': return h('div', { class: 'ccard red', role: 'alert' },
      h('div', { class: 't' }, '⚠ 확인이 필요한 신호: ', (c.labels || []).join(', ')), h('div', null, c.message),
      h('div', { class: 'acts' }, ...(c.actions || []).map((a) => a.tel ? h('a', { class: 'btn small danger', href: 'tel:' + a.tel }, a.label) : h('a', { class: 'btn small', href: a.link.replace('/app/', '') }, a.label))));
    case 'confirm_log': return bottleCard(c);
    case 'schedule_preview': return scheduleCard(c);
    case 'report': return h('div', { class: 'ccard' }, h('div', { class: 't' }, `최근 ${c.days}일 병원 기록지`), h('div', { class: 'acts' }, h('a', { class: 'btn small primary', href: `/report/#${c.id}` }, '기록지 열기'), h('a', { class: 'btn small', href: '#reports' }, '공유·전송')));
    case 'local': return h('div', { class: 'ccard' }, h('a', { class: 'btn small', href: `#local?filter=${c.filter}` }, c.label || '지도에서 보기'));
    case 'observation': return h('div', { class: 'ccard' }, h('div', { class: 't' }, '사진에서 보이는 것'), h('div', { class: 'ink2' }, c.text), h('div', { class: 'muted', style: { fontSize: '12px', marginTop: '4px' } }, '사진만으로는 진단할 수 없어요. 진료 때 이 사진을 보여 주세요.'));
    case 'info': return h('div', { class: 'ccard' }, c.message);
    default: return null;
  }
}

function logCard(log) {
  if (!log) return null;
  const box = h('div', { class: 'ccard log' });
  const draw = (l, deleted) => {
    clear(box).append(h('div', null, deleted ? h('s', { class: 'muted' }, l.text) : [h('b', { style: { color: 'var(--sage)' } }, '✓ 저장 '), l.text]),
      deleted ? null : h('div', { class: 'acts' },
        h('button', { class: 'btn small', onclick: () => fixLog(l, (nl) => draw(nl)) }, '고치기'),
        h('button', { class: 'btn small ghost', onclick: busy(async () => { await api('/api/care/' + l.id, { method: 'DELETE' }); draw(l, true); }) }, '취소')));
  };
  draw(log);
  return box;
}

function fixLog(l, done) {
  const v = { ...l.value };
  const at = h('input', { type: 'datetime-local', value: new Date(l.logged_at + 9 * 3600e3).toISOString().slice(0, 16) });
  const inputs = {};
  const keys = { FEEDING: v.kind === 'breast' ? [['minutes', '시간 (분)']] : [['ml', '양 (ml)']], PUMP: [['ml', '양 (ml)']], TEMP: [['c', '체온 ℃']], GROWTH: [['weight_kg', '체중 kg'], ['height_cm', '키 cm']], MED: [['dose', '용량']] }[l.category] || [];
  sheet('기록 고치기', (close) => h('div', null, h('p', { class: 'ink2' }, l.text),
    ...keys.map(([k, lab]) => { inputs[k] = h('input', { type: 'number', step: 'any', value: v[k] ?? '' }); return field(lab, inputs[k]); }),
    l.category === 'DIAPER' ? h('div', { class: 'row', style: { marginBottom: '10px' } },
      h('label', { class: 'check' }, (inputs.pee = h('input', { type: 'checkbox', checked: v.pee || null })), '쉬'),
      h('label', { class: 'check' }, (inputs.poo = h('input', { type: 'checkbox', checked: v.poo || null })), '응가')) : null,
    field('시각', at),
    h('div', { class: 'actions' }, h('button', { class: 'btn primary', onclick: busy(async () => {
      for (const [k, i] of Object.entries(inputs)) v[k] = i.type === 'checkbox' ? i.checked : i.value === '' ? null : Number(i.value);
      if (l.category === 'FEEDING' && v.kind === 'breast') { v.left_min = null; v.right_min = null; }
      const r = await api('/api/care/' + l.id, { method: 'PATCH', body: { value: v, logged_at: Date.parse(at.value + ':00+09:00'), ai_corrected: true, ai_kind: 'chat_log' } });
      close(); toast('고쳤어요. 알려 주셔서 고마워요.'); done(r.log || { ...l, value: v });
    }) }, '저장'))));
}

function bottleCard(c) {
  const st = { ml: c.value?.ml ?? 0, kind: c.value?.kind || 'formula' };
  const big = h('div', { class: 'bigval', style: { fontSize: '26px' } });
  const range = h('input', { type: 'range', min: 0, max: Math.max(300, c.capacity_ml || 0), step: 5, value: st.ml });
  const upd = () => (big.textContent = `${st.ml}ml`);
  range.oninput = () => { st.ml = Number(range.value); upd(); };
  upd();
  const box = h('div', { class: 'ccard' });
  box.append(h('div', { class: 't' }, '젖병 사진 판독'), c.tip ? h('div', { class: 'notice warn', style: { margin: '4px 0 8px', fontSize: '13px' } }, c.tip) : null,
    big, range, h('div', { class: 'muted', style: { fontSize: '12px' } }, `읽은 신뢰도 ${Math.round((c.confidence || 0) * 100)}% · 실제와 다르면 슬라이더로 맞춰 주세요.`),
    h('div', { class: 'acts' }, h('button', { class: 'btn small primary', onclick: busy(async () => {
      if (!st.ml) throw new Error('양을 맞춰 주세요.');
      const r = await saveLog({ category: 'FEEDING', value: { kind: st.kind, ml: st.ml }, image_id: c.image_id, source: 'PHOTO', logged_at: c.logged_at || Date.now() });
      if (r.log && c.value?.ml != null && c.value.ml !== st.ml) api('/api/care/' + r.log.id, { method: 'PATCH', body: { value: { kind: st.kind, ml: st.ml }, ai_corrected: true, ai_kind: 'bottle' } }).catch(() => {});
      clear(box).append(r.log ? logCard(r.log) : h('div', null, '기기에 보관했어요.'));
    }) }, '이대로 기록')));
  return box;
}

function scheduleCard(c) {
  const items = (c.items || []).map((it) => ({ ...it, on: !it.duplicate, date: it.start_at ? kstDate(it.start_at) : '', time: it.start_at && !it.all_day && it.start_at % 86400e3 !== 15 * 3600e3 ? new Date(it.start_at + 9 * 3600e3).toISOString().slice(11, 16) : '' }));
  const box = h('div', { class: 'ccard', style: { maxWidth: '100%' } });
  if (!items.length) return null;
  const draw = () => {
    const tb = h('table');
    items.forEach((it) => {
      const title = h('input', { type: 'text', value: it.title, oninput: (e) => { it.title = e.target.value; it.edited = true; } });
      const date = h('input', { type: 'date', value: it.date, oninput: (e) => { it.date = e.target.value; it.uncertain = false; it.edited = true; draw(); } });
      const time = h('input', { type: 'time', value: it.time, oninput: (e) => { it.time = e.target.value; it.edited = true; } });
      tb.append(h('tr', { class: it.uncertain ? 'unc' : '' },
        h('td', { style: { width: '26px' } }, h('input', { type: 'checkbox', checked: it.on || null, onchange: (e) => (it.on = e.target.checked), 'aria-label': '선택' })),
        h('td', null, title, h('div', { class: 'row', style: { marginTop: '4px' } }, date, time), it.duplicate ? h('small', { class: 'chip warn' }, '이미 있는 일정') : null, it.uncertain ? h('small', { class: 'chip warn' }, '날짜 확인 필요') : null)));
    });
    clear(box).append(h('div', { class: 't' }, `일정 ${items.length}개`), tb,
      h('div', { class: 'acts' }, h('button', { class: 'btn small primary', onclick: busy(async () => {
        const sel = items.filter((x) => x.on);
        if (!sel.length) throw new Error('등록할 일정을 선택해 주세요.');
        if (sel.some((x) => !x.date)) throw new Error('날짜가 비어 있는 일정이 있어요.');
        const r = await api('/api/schedules/bulk', { body: {
          source: c.image_id ? 'OCR' : 'CHAT', edited: sel.some((x) => x.edited),
          items: sel.map((x) => ({ title: x.title, type: x.type, baby_id: S.baby?.id, start_at: x.time ? `${x.date} ${x.time}` : x.date, all_day: !x.time, location: x.location, prep: x.prep, uncertain: false })),
        } });
        clear(box).append(h('div', null, h('b', { style: { color: 'var(--sage)' } }, '✓ '), `일정 ${r.created ?? sel.length}개를 등록했어요.`, ' ', h('a', { href: '#calendar' }, '일정 보기')));
      }) }, '선택한 일정 등록')));
  };
  draw();
  return box;
}
