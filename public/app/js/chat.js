// AI베베 — the chat helper, opened from the floating button on every screen (and from links to #chat).
// Chat-to-log, voice (record → STT → answer → optional TTS), photo modes, editable result cards.
import { S, api, h, clear, toast, fail, busy, field, sheet, saveLog, icon, hm, md, kstDate, kstMs, pickFile, uploadImage, uploadAudio, confirmSheet, bebeSvg, emit, choosePhoto } from './core.js';

const SUGGEST = ['방금 분유 140 먹었어', '열이 38도인데 어떻게 해?', '이번 주 이유식 식단 짜줘', '다음 접종 언제야?', '근처 야간 소아과 알려줘', '이번 주 기록 요약해줘', '다음 주 화요일 오후 3시 소아과 예약 등록해줘'];

let current = null;
/** Open the AI베베 panel over the current screen. opts: { text, image_id, image_url, mode } to send right away. */
export function openBebe(opts = {}) {
  if (current) { if (opts.text || opts.image_id) current.send(opts); return; }
  if (!S.baby) { location.hash = '#more/babies/new'; toast('아기를 먼저 등록하면 AI베베가 기록을 보고 답해 드려요.'); return; }
  const bg = h('div', { class: 'bebe-bg' });
  const face = h('span', { class: 'bebe-face' }); face.innerHTML = bebeSvg();
  const body = h('div', { class: 'bebe-body' });
  const st = { closed: false };
  const close = (fromPop) => {
    if (st.closed) return;
    st.closed = true; current = null;
    chatApi.destroy();
    bg.remove();
    document.body.classList.remove('bebe-open');
    document.removeEventListener('keydown', esc);
    window.removeEventListener('popstate', onPop);
    window.removeEventListener('hashchange', onHash);
    if (!fromPop && history.state?.bebe) history.back();
    emit('refresh'); // records saved in the chat show up on the screen underneath
  };
  const esc = (e) => { if (e.key === 'Escape' && !document.querySelector('.sheet-bg')) close(); };
  const onPop = () => { if (!history.state?.bebe) close(true); };
  const onHash = () => close(true);
  const panel = h('section', { class: 'bebe', role: 'dialog', 'aria-label': 'AI베베' },
    h('header', { class: 'bebe-h' }, face,
      h('div', { class: 'grow' }, h('b', null, 'AI베베'), h('small', null, `${S.baby.name} 기록을 보고 답해요`)),
      h('button', { class: 'btn small ghost', onclick: () => chatApi.sessions() }, '지난 대화'),
      h('button', { class: 'btn small ghost', onclick: () => chatApi.reset() }, '새 대화'),
      h('button', { class: 'icon-btn', 'aria-label': 'AI베베 닫기', onclick: () => close() }, '✕')),
    body);
  bg.append(panel);
  bg.addEventListener('click', (e) => { if (e.target === bg) close(); });
  document.body.append(bg);
  document.body.classList.add('bebe-open');
  history.pushState({ bebe: 1 }, '');
  document.addEventListener('keydown', esc);
  window.addEventListener('popstate', onPop);
  window.addEventListener('hashchange', onHash);
  const chatApi = mountChat(body);
  current = { send: chatApi.send, close };
  chatApi.ready.then(() => { if (opts.text || opts.image_id) chatApi.send(opts); });
  return current;
}
export function closeBebe() { current?.close(); }

/** The chat itself. Used by the AI베베 panel and by the home screen's AI 베이비시터 mode (opts.hello, opts.suggest). */
export function mountChat(el, opts = {}) {
  const st = { sid: localStorage.getItem('bp_chat_sid') || null, sending: false, rec: null };
  const list = h('div', { class: 'msgs', 'aria-live': 'polite' });
  const input = h('textarea', { rows: 1, placeholder: 'AI베베에게 물어보세요', 'aria-label': '메시지' });
  const sendBtn = h('button', { class: 'icon-btn send', 'aria-label': '보내기' }, icon('send'));
  const micBtn = h('button', { class: 'icon-btn', 'aria-label': '음성으로 말하기' }, icon('mic'));
  const camBtn = h('button', { class: 'icon-btn', 'aria-label': '사진 보내기' }, icon('cam'));

  input.addEventListener('input', () => { input.style.height = 'auto'; input.style.height = Math.min(140, input.scrollHeight) + 'px'; });
  input.addEventListener('keydown', (e) => { if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) { e.preventDefault(); send({ text: input.value }); } });
  sendBtn.onclick = () => send({ text: input.value });
  camBtn.onclick = photoMenu;
  micBtn.onclick = toggleRec;

  el.append(
    h('div', { class: 'disc' }, S.config?.disclaimer || 'AI베베 답변은 참고용이에요. 진단은 꼭 의사 선생님께 받아 주세요.'),
    list,
    h('div', { class: 'composer' },
      h('div', { class: 'suggest' }, ...(opts.suggest || SUGGEST).map((t) => h('button', { onclick: () => send({ text: t }) }, t))),
      h('div', { class: 'row' }, camBtn, micBtn, h('div', { class: 'grow' }, input), sendBtn)));

  // empty chat: a short hello and four ways to start, each one tap
  function drawEmpty() {
    const start = (ic, t, ex, fn) => h('button', { class: 'starter', onclick: fn }, h('span', { class: 'si' }, icon(ic)), h('span', null, h('b', null, t), h('small', null, ex)));
    clear(list).append(
      h('div', { class: 'msg assistant' }, h('div', { class: 'b' }, opts.hello || `안녕하세요, AI베베예요!\n${S.baby.name} 기록을 보고 같이 고민해 드릴게요. 편하게 말하듯 적거나 아래에서 골라 보세요.`)),
      h('div', { class: 'starters' },
        start('ask', '궁금한 것 묻기', '“열이 38도인데 어떻게 해?”', () => send({ text: '열이 38도인데 어떻게 해?' })),
        start('note', '말로 기록하기', '“방금 분유 140 먹었어”', () => send({ text: '방금 분유 140 먹었어' })),
        start('cam', '사진으로 입력하기', '젖병·이유식·체온계·기록지·안내문', photoMenu),
        start('bowl', '이번 주 식단 추천', '월령과 먹어 본 재료에 맞춰서', () => { closeBebe(); location.hash = '#info/meals'; })));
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
  // the panel scrolls its message list; the home screen's sitter mode scrolls the page itself
  function scroll() { requestAnimationFrame(() => { list.scrollTop = list.scrollHeight; if (opts.pageScroll && list.childElementCount > 1) { const go = () => window.scrollTo(0, document.documentElement.scrollHeight); go(); setTimeout(go, 600); } }); }

  async function send({ text = '', image_id = null, image_url = null, audio_id = null, mode = '' }) {
    text = text.trim();
    if (st.sending || (!text && !image_id && !audio_id)) return;
    st.sending = true; sendBtn.disabled = true;
    input.value = ''; input.style.height = 'auto';
    if (list.querySelector('.starters')) clear(list);
    const mine = h('div', { class: 'msg user' }, image_url ? h('img', { class: 'ph', src: image_url, alt: '보낸 사진' }) : null, text || audio_id ? h('div', { class: 'b' }, text || '🎙 음성 메시지') : null);
    list.append(mine);
    const typing = h('div', { class: 'typing' }, audio_id ? '음성을 듣고 있어요…' : image_id ? 'AI베베가 사진을 살펴보는 중…' : 'AI베베가 생각하는 중…');
    list.append(typing); scroll();
    try {
      const r = await api('/api/chat', { body: { text, image_id, audio_id, mode, session_id: st.sid, baby_id: S.baby.id } });
      st.sid = r.session_id; localStorage.setItem('bp_chat_sid', st.sid);
      if (r.transcript) mine.querySelector('.b').textContent = '🎙 ' + r.transcript;
      typing.remove();
      list.append(renderMsg({ role: 'assistant', content: r.reply, cards: r.cards, refs: r.refs, is_red_flag: r.red_flag, created_at: Date.now() }));
      scroll();
      opts.onReply?.(r);
    } catch (e) {
      typing.remove();
      list.append(h('div', { class: 'msg assistant' }, h('div', { class: 'b', style: { color: 'var(--red)' } }, e.message)));
      if (text) input.value = text;
    } finally { st.sending = false; sendBtn.disabled = false; }
  }

  function photoMenu() {
    sheet('사진으로 할 일', (close) => h('div', { class: 'list' },
      h('button', { class: 'li', onclick: busy(async () => {
        const { photoRecord } = await import('./today.js');
        close();
        await photoRecord();
      }) }, h('span', { class: 'x' }, h('b', null, '찍어서 기록하기'), h('small', { class: 'muted' }, '젖병 눈금·이유식·기저귀·체온계·체중계·수유 기록지를 읽어 기록 칸을 채워 드려요.')), h('span', { class: 'chev' }, '›')),
      ...[['ocr', '안내문·예약표로 일정 등록', '조리원·병원 일정표를 찍으면 날짜를 찾아 드려요. 불확실한 날짜는 노랗게 표시해요.'],
        ['symptom', '아기 상태 사진 보여주기', '발진·피부 등. 진단이 아닌 관찰 정보로만 안내해요.']].map(([mode, t, d]) =>
        h('button', { class: 'li', onclick: busy(async () => {
          close();
          const f = await choosePhoto(mode === 'ocr' ? '안내문·예약표 사진' : '아기 상태 사진', mode === 'ocr' ? '글자가 잘 보이게 반듯하게 찍거나, 받은 사진을 골라 주세요.' : '밝은 곳에서 가까이 찍거나 앨범에서 골라 주세요.'); if (!f) return;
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
      if (st.dead) return;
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

  const ready = loadSession();
  if (!opts.noFocus) setTimeout(() => { if (matchMedia('(pointer:fine)').matches) input.focus(); }, 80);
  return {
    send, sessions, ready,
    reset: () => { st.sid = null; localStorage.removeItem('bp_chat_sid'); drawEmpty(); },
    destroy: () => { st.dead = true; st.rec?.stop(); },
  };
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
