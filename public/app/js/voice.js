// #voice : 아이 목소리. Record what the child says (it is written down for you), then type a sentence and
// the app plays the recordings that say those words, in order, in the child's own voice. Nothing is made up:
// a word with no recording is shown as missing.
import { S, api, h, clear, toast, fail, busy, sheet, confirmSheet, uploadAudio, icon } from './core.js';
import { needBaby } from './main.js';

const MAX_MS = 15000;
// 하늘 -> 하늘이가, 바다 -> 바다가
const ga = (n) => n + (((c) => c >= 0 && c < 11172 && c % 28)(n.charCodeAt(n.length - 1) - 0xac00) ? '이가' : '가');
const secs = (ms) => (ms ? `${Math.max(1, Math.round(ms / 1000))}초` : '');

let player = null;
function stopAll() { if (player) { player.pause(); player = null; } }
function play(url) {
  stopAll();
  return new Promise((res) => {
    const a = new Audio(url); player = a;
    a.onended = () => res(true); a.onerror = () => res(false);
    a.play().catch(() => res(false));
  });
}

export async function voice(el) {
  if (needBaby(el)) return;
  const b = S.baby;
  const st = { clips: [], rec: null };
  const listBox = h('div', { class: 'list' });
  const countEl = h('h3', null, '저장된 목소리');

  // ---- 들려주기 ----
  const said = h('input', { type: 'text', placeholder: '예: 엄마 사랑해', maxlength: 100, 'aria-label': '들려줄 말' });
  const result = h('div', { class: 'voice-say' });
  const sayBtn = h('button', { class: 'btn primary', onclick: busy(async () => {
    const text = said.value.trim();
    if (!text) throw new Error('들려줄 말을 적어 주세요.');
    const r = await api('/api/voice/say', { body: { baby_id: b.id, text } });
    const chips = r.parts.map((p) => h('span', { class: 'chip' + (p.clip ? ' brand' : ' warn') }, p.clip ? (p.clip.text || '목소리') : p.missing));
    clear(result).append(h('div', { class: 'row wrap', style: { gap: '6px' } }, ...chips),
      r.missing.length ? h('p', { class: 'muted', style: { fontSize: '13px', margin: '8px 0 0' } },
        `‘${r.missing.join('’, ‘')}’ 말은 아직 녹음이 없어요. ${ga(b.name)} 이 말을 할 때 녹음해 두면 다음부터 들려줄 수 있어요.`) : null);
    if (!r.parts.some((p) => p.clip)) return;
    for (const [i, p] of r.parts.entries()) {
      if (!p.clip) continue;
      chips[i].classList.add('on');
      const ok = await play(p.clip.url);
      chips[i].classList.remove('on');
      if (!ok) { toast('이 휴대폰에서 재생하지 못한 녹음이 있어요. 다른 기기에서 녹음한 파일일 수 있어요.', true); break; }
    }
  }) }, icon('play'), '들려주기');

  // ---- 녹음하기 ----
  const label = h('input', { type: 'text', placeholder: '무슨 말인지 (비우면 받아 적어요)', maxlength: 100, 'aria-label': '녹음 이름' });
  const recBtn = h('button', { class: 'btn primary block voice-rec' });
  const timer = h('span', { class: 'num muted' });
  const drawRec = () => { clear(recBtn).append(icon(st.rec ? 'stop' : 'mic'), st.rec ? ' 녹음 끝내기' : ' 녹음 시작'); recBtn.classList.toggle('rec', !!st.rec); };
  drawRec();
  recBtn.onclick = async () => {
    if (st.rec) { st.rec.stop(); return; }
    if (!navigator.mediaDevices?.getUserMedia || !window.MediaRecorder) return toast('이 브라우저는 녹음을 지원하지 않아요.', true);
    let stream;
    try { stream = await navigator.mediaDevices.getUserMedia({ audio: true }); } catch { return toast('마이크 권한을 허용해 주세요.', true); }
    stopAll();
    const mime = ['audio/webm;codecs=opus', 'audio/mp4', 'audio/ogg'].find((m) => MediaRecorder.isTypeSupported?.(m)) || '';
    const rec = new MediaRecorder(stream, mime ? { mimeType: mime } : undefined);
    const chunks = []; const t0 = Date.now();
    const tick = setInterval(() => { timer.textContent = `${Math.floor((Date.now() - t0) / 1000)}초 / 15초`; }, 250);
    const limit = setTimeout(() => rec.state === 'recording' && rec.stop(), MAX_MS);
    rec.ondataavailable = (e) => e.data.size && chunks.push(e.data);
    rec.onstop = async () => {
      stream.getTracks().forEach((t) => t.stop());
      clearInterval(tick); clearTimeout(limit); timer.textContent = '';
      st.rec = null; drawRec();
      if (!el.isConnected) return;
      const ms = Date.now() - t0;
      if (ms < 500) return toast('조금 더 길게 녹음해 주세요.');
      recBtn.disabled = true; timer.textContent = '받아 적는 중…';
      try {
        const blob = new Blob(chunks, { type: (rec.mimeType || 'audio/webm').split(';')[0] });
        const up = await uploadAudio(blob);
        const r = await api('/api/voice/clips', { body: { baby_id: b.id, audio_id: up.id, text: label.value.trim(), duration_ms: ms } });
        label.value = '';
        st.clips.unshift(r.clip); draw();
        toast(r.clip.text ? `‘${r.clip.text}’ 저장했어요.` : '저장했어요. 알아듣지 못한 소리는 이름을 붙여 주세요.');
        if (!r.clip.text) rename(r.clip);
      } catch (e) { fail(e); } finally { recBtn.disabled = false; timer.textContent = ''; }
    };
    rec.start(); st.rec = rec; drawRec();
  };

  function rename(c) {
    const inp = h('input', { type: 'text', value: c.text, placeholder: '예: 엄마, 까르르, 맘마', maxlength: 100 });
    sheet('목소리 이름 붙이기', (close) => h('div', null,
      c.heard && c.heard !== c.text ? h('p', { class: 'muted', style: { fontSize: '13px' } }, `처음 받아 적은 말: ${c.heard}`) : null,
      h('p', { class: 'ink2', style: { fontSize: '14px' } }, '들려주기에서 이 이름으로 찾아요. 옹알이나 웃음소리도 이름을 붙이면 쓸 수 있어요.'),
      inp,
      h('div', { class: 'actions' },
        h('button', { class: 'btn', onclick: () => play(c.url) }, icon('play'), '들어 보기'),
        h('button', { class: 'btn primary', onclick: busy(async () => {
          const r = await api('/api/voice/clips/' + c.id, { method: 'PATCH', body: { text: inp.value.trim() } });
          Object.assign(c, r.clip); close(); draw(); toast('이름을 저장했어요.');
        }) }, '저장'))), { focus: true });
  }

  function row(c) {
    return h('div', { class: 'li voice-li' },
      h('button', { class: 'btn small soft', 'aria-label': `${c.text || '이름 없는 목소리'} 듣기`, onclick: () => play(c.url) }, icon('play')),
      h('span', { class: 'x' }, c.text ? h('b', null, c.text) : h('b', { class: 'muted' }, '이름 없음 · 알아듣지 못했어요'),
        h('small', { class: 'muted' }, [secs(c.duration_ms), c.plays ? `${c.plays}번 들려줌` : null].filter(Boolean).join(' · '))),
      h('button', { class: 'btn small ghost', onclick: () => rename(c) }, '이름'),
      h('button', { class: 'btn small ghost', onclick: busy(async () => {
        if (!(await confirmSheet('목소리 삭제', `‘${c.text || '이름 없는 목소리'}’ 녹음을 지울까요? 지우면 되돌릴 수 없어요.`, '삭제', true))) return;
        await api('/api/voice/clips/' + c.id, { method: 'DELETE' });
        st.clips = st.clips.filter((x) => x.id !== c.id); draw(); toast('삭제했어요.');
      }) }, '삭제'));
  }

  function draw() {
    countEl.textContent = `저장된 목소리 ${st.clips.length}개`;
    clear(listBox).append(...(st.clips.length ? st.clips.map(row) : [h('div', { class: 'empty' }, `아직 녹음이 없어요. ${ga(b.name)} 말하거나 옹알이할 때 녹음해 보세요.`)]));
  }

  const months = b.age?.months ?? 99;
  el.append(h('a', { class: 'btn small', href: '#today' }, '← 홈'),
    h('h3', { style: { margin: '12px 0 4px' } }, `${b.name}의 목소리`),
    h('p', { class: 'muted', style: { margin: '0 0 12px' } }, `${ga(b.name)} 말하는 소리를 녹음하면 글자로 받아 적어요. 들려줄 말을 쓰면 그 말이 담긴 ${b.name} 목소리를 찾아 순서대로 들려줘요.`),
    h('div', { class: 'card' }, h('b', null, '들려주기'),
      h('div', { class: 'row', style: { marginTop: '8px', alignItems: 'stretch' } }, h('div', { class: 'grow' }, said), sayBtn),
      result),
    h('div', { class: 'card', style: { marginTop: '12px' } }, h('div', { class: 'row between' }, h('b', null, '녹음하기'), timer),
      h('div', { style: { margin: '8px 0' } }, label), recBtn,
      months < 12 ? h('p', { class: 'muted', style: { fontSize: '13px', margin: '8px 0 0' } }, '아직 옹알이 시기라면 받아 적을 말이 없을 수 있어요. “까르르”, “엄마”처럼 직접 이름을 붙여 주세요.') : null),
    h('div', { class: 'sec-h' }, countEl),
    listBox,
    h('p', { class: 'muted', style: { fontSize: '12px', marginTop: '12px' } }, '녹음은 가족 공간에만 암호화해 저장돼요. 아이 귀 가까이에서 너무 크게 틀지 마세요.'));
  draw();
  try { st.clips = (await api(`/api/voice/clips?baby_id=${b.id}`)).clips; draw(); } catch (e) { fail(e); }
  return () => { stopAll(); if (st.rec?.state === 'recording') st.rec.stop(); };
}
