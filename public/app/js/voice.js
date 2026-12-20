// #voice : 아이와 대화하기. Three tabs:
//  · 대화: a chat with the child. The parent types a line and the phone says it in the child's voice (the child's
//    own recorded words, and babble for the rest: the child's own sound pieces, mixed with real baby recordings
//    until there are enough). The mic records the child; it comes back written down with a gentle guess at what
//    it means, and the parent can teach the real word and meaning — next time that sound is understood.
//  · 목소리 모음: every recording of the child (named, renamed, deleted). Recording here works as before.
//  · 아는 말: the words the app has learned this child says, with what they mean.
// Nothing is made up as the child's speech: babble is babble, and a word is only "said" from a real recording.
import { S, api, h, clear, toast, fail, busy, sheet, confirmSheet, uploadAudio, icon, ago } from './core.js';
import { needBaby } from './main.js';
import * as bv from './babyvoice.js';

const MAX_MS = 15000;
const fin = (n) => ((c) => c >= 0 && c < 11172 && c % 28)(n.charCodeAt(n.length - 1) - 0xac00);
const ga = (n) => n + (fin(n) ? '이가' : '가'); // 하늘 -> 하늘이가
const wa = (n) => n + (fin(n) ? '과' : '와'); // 하늘과, 바다와
const secs = (ms) => (ms ? `${Math.max(1, Math.round(ms / 1000))}초` : '');
const KIND = { word: '말', babble: '옹알이', laugh: '웃음', cry: '울음', quiet: '조용' };

/** A record button: tap to start, tap again (or 15 s) to stop. onDone(blob, ms). */
function recorder(btn, draw, onDone) {
  let rec = null;
  btn.onclick = async () => {
    if (rec) { rec.stop(); return; }
    if (!navigator.mediaDevices?.getUserMedia || !window.MediaRecorder) return toast('이 브라우저는 녹음을 지원하지 않아요.', true);
    let stream;
    try { stream = await navigator.mediaDevices.getUserMedia({ audio: true }); } catch { return toast('마이크 권한을 허용해 주세요.', true); }
    bv.stop();
    const mime = ['audio/webm;codecs=opus', 'audio/mp4', 'audio/ogg'].find((m) => MediaRecorder.isTypeSupported?.(m)) || '';
    const r = new MediaRecorder(stream, mime ? { mimeType: mime } : undefined);
    const chunks = []; const t0 = Date.now();
    const tick = setInterval(() => draw(true, Math.floor((Date.now() - t0) / 1000)), 250);
    const limit = setTimeout(() => r.state === 'recording' && r.stop(), MAX_MS);
    r.ondataavailable = (e) => e.data.size && chunks.push(e.data);
    r.onstop = () => {
      stream.getTracks().forEach((t) => t.stop());
      clearInterval(tick); clearTimeout(limit); rec = null; draw(false);
      const ms = Date.now() - t0;
      if (!btn.isConnected) return;
      if (ms < 600) return toast('조금 더 길게 들려주세요.');
      onDone(new Blob(chunks, { type: (r.mimeType || 'audio/webm').split(';')[0] }), ms);
    };
    r.start(); rec = r; draw(true, 0);
  };
  return { stop: () => rec?.state === 'recording' && rec.stop() };
}

export async function voice(el) {
  if (needBaby(el)) return;
  const b = S.baby;
  const st = { tab: 'talk', data: { messages: [], words: [], own: [], learn: { clips: 0, pieces: 0, words: 0, pitch: 0 } }, clips: [], recs: [] };
  const body = h('div');
  const seg = h('div', { class: 'seg', role: 'tablist', style: { margin: '10px 0 12px' } });
  const drawSeg = () => clear(seg).append(...[['talk', '대화'], ['clips', '목소리 모음'], ['words', '아는 말']].map(([k, l]) =>
    h('button', { type: 'button', role: 'tab', 'aria-selected': String(st.tab === k), class: st.tab === k ? 'on' : '', onclick: () => { st.tab = k; drawSeg(); draw(); } }, l)));

  // ---- 대화 --------------------------------------------------------------------------------------------
  const learnBox = h('div');
  const msgs = h('div', { class: 'msgs talk-msgs', 'aria-live': 'polite' });
  const input = h('input', { type: 'text', maxlength: 100, placeholder: `${b.name}에게 할 말`, 'aria-label': `${b.name}에게 할 말`, enterkeyhint: 'send' });
  const sendBtn = h('button', { class: 'icon-btn send', 'aria-label': `${b.name} 목소리로 말하기` }, icon('send'));
  const micBtn = h('button', { class: 'icon-btn', 'aria-label': `${b.name} 말 듣기` }, icon('mic'));
  const status = h('div', { class: 'talk-status muted', 'aria-live': 'polite' });

  function drawLearn() {
    const L = st.data.learn;
    const share = Math.round(bv.ownShare(L.pieces) * 100);
    clear(learnBox).append(h('div', { class: 'talk-learn' },
      h('div', { class: 'row between' }, h('b', null, `${b.name} 목소리 배우는 중`), h('span', { class: 'num' }, `${share}%`)),
      h('div', { class: 'bar' }, h('i', { style: { width: `${Math.max(3, share)}%` } })),
      h('small', { class: 'muted' }, `녹음 ${L.clips}개 · 소리 조각 ${L.pieces}개 · 아는 말 ${L.words}개`),
      h('p', null, share < 90
        ? `옹알이는 아직 다른 아기들의 실제 소리를 섞어서 내요. ${ga(b.name)} 내는 소리를 들려줄수록 ${b.name} 목소리로 바뀌어요.`
        : `이제 옹알이도 거의 ${b.name} 목소리로 해요.`)));
  }

  async function say(parts, text, words) {
    const own = await bv.ownPieces(st.data.own);
    if (words) clear(words).append(...parts.map((p) => h('span', { class: 'talk-w' + (p.clip ? ' own' : '') }, p.clip ? (p.clip.text || '…') : p.babble)));
    const chips = words ? [...words.children] : [];
    await bv.speak(parts, { own, pitch: st.data.learn.pitch, text, onPart: (i) => chips.forEach((c, k) => c.classList.toggle('on', k === i)) });
  }

  function parentBubble(m, parts) {
    const words = h('div', { class: 'talk-words' });
    const replay = h('button', { class: 'linkbtn', onclick: busy(async () => {
      const r = await api('/api/talk/say', { body: { baby_id: b.id, text: m.text, replay: true } });
      await say(r.parts, m.text, words);
    }) }, '다시 듣기');
    const [own, bab] = (m.voice.match(/\d+/g) || [0, 0]).map(Number);
    return h('div', { class: 'msg user' },
      h('div', { class: 'b' }, m.text, words),
      h('div', { class: 'meta' }, ago(m.created_at), own ? `${b.name} 목소리 ${own}` : null, bab ? `옹알이 ${bab}` : null, replay));
  }

  function babyBubble(m) {
    const play = h('button', { class: 'btn small soft talk-play', 'aria-label': `${b.name} 목소리 듣기`, onclick: busy(async () => {
      const clip = st.clips.find((c) => c.id === m.clip_id);
      if (!clip) return toast('이 녹음은 지워졌어요.');
      await bv.playUrl(clip.url).catch(() => toast('이 휴대폰에서 재생하지 못했어요.', true));
    }) }, icon('play'));
    return h('div', { class: 'msg talk-baby' },
      h('div', { class: 'talk-who' }, b.name),
      h('div', { class: 'b' },
        h('div', { class: 'row', style: { gap: '8px', alignItems: 'center' } }, m.clip_id ? play : null, h('b', { class: 'talk-said' }, m.text || '(소리)')),
        m.meaning ? h('div', { class: 'talk-meaning' }, m.meaning) : null),
      h('div', { class: 'meta' }, ago(m.created_at), h('span', { class: 'chip' + (m.learned ? ' brand' : '') }, m.learned ? '배운 말' : KIND[m.kind] || '소리'),
        h('button', { class: 'linkbtn', onclick: () => teach(m) }, m.learned ? '고치기' : '알려 주기')));
  }

  function drawMsgs() {
    clear(msgs).append(...(st.data.messages.length ? st.data.messages.map((m) => (m.who === 'baby' ? babyBubble(m) : parentBubble(m))) : [
      h('div', { class: 'talk-empty' },
        h('b', null, `${wa(b.name)} 이야기해 보세요`),
        h('p', null, `아래 칸에 말을 쓰면 ${b.name} 목소리로 들려줘요. 마이크를 누르고 ${ga(b.name)} 내는 소리를 들려주면 무슨 말인지 글로 보여 드려요.`))]));
  }
  const toEnd = () => requestAnimationFrame(() => msgs.lastElementChild?.scrollIntoView({ block: 'end', behavior: 'smooth' }));
  const add = (node) => { if (!msgs.querySelector('.msg')) clear(msgs); msgs.append(node); toEnd(); };

  const send = busy(async () => {
    const text = input.value.trim();
    if (!text) { input.focus(); return; }
    bv.audioCtx(); // on the tap, so sound may play
    const r = await api('/api/talk/say', { body: { baby_id: b.id, text } });
    input.value = '';
    st.data.messages.push(r.message);
    const node = parentBubble(r.message);
    add(node);
    status.textContent = `${ga(b.name)} 말하는 중…`;
    try { await say(r.parts, text, node.querySelector('.talk-words')); } catch { toast('소리를 내지 못했어요. 휴대폰 소리를 켜 주세요.', true); } finally { status.textContent = ''; }
  });
  sendBtn.onclick = send;
  input.addEventListener('keydown', (e) => { if (e.key === 'Enter' && !e.isComposing) { e.preventDefault(); send(); } });

  const drawMic = (on, s) => { micBtn.classList.toggle('rec', on); clear(micBtn).append(icon(on ? 'stop' : 'mic')); status.textContent = on ? `듣는 중… ${s}초 / 15초 · 다 들었으면 한 번 더 눌러 주세요` : ''; };
  st.recs.push(recorder(micBtn, drawMic, async (blob, ms) => {
    micBtn.disabled = true; status.textContent = `${ga(b.name)} 한 말을 알아듣는 중…`;
    try {
      const [{ units, kind }, up] = await Promise.all([bv.pieces(blob), uploadAudio(blob)]);
      const r = await api('/api/talk/listen', { body: { baby_id: b.id, audio_id: up.id, duration_ms: ms, units, kind } });
      st.clips.unshift(r.clip);
      if (r.clip.units.length) { st.data.own.unshift({ url: r.clip.url, units: r.clip.units }); st.data.learn.pieces += r.clip.units.length; }
      st.data.learn.clips++;
      st.data.messages.push(r.message);
      add(babyBubble(r.message)); drawLearn();
    } catch (e) { fail(e); } finally { micBtn.disabled = false; status.textContent = ''; }
  }));

  function teach(m) {
    const said = h('input', { type: 'text', maxlength: 30, value: m.text.startsWith('(') ? '' : m.text, placeholder: '예: 맘마, 까까, 엄마' });
    const meaning = h('input', { type: 'text', maxlength: 80, value: m.learned ? m.meaning : '', placeholder: '예: 배고파요, 과자 주세요' });
    sheet('무슨 말이었나요?', (close) => h('div', null,
      h('p', { class: 'ink2', style: { fontSize: '14px' } }, `알려 주시면 ${b.name} 말 사전에 담아 두고, 다음에 이 소리를 내면 바로 알아들어요.`),
      h('label', { class: 'field' }, h('span', null, `${ga(b.name)} 한 말`), said),
      h('label', { class: 'field' }, h('span', null, '뜻 (비워도 돼요)'), meaning),
      h('div', { class: 'actions' },
        m.clip_id ? h('button', { class: 'btn', onclick: () => { const c = st.clips.find((x) => x.id === m.clip_id); if (c) bv.playUrl(c.url).catch(() => {}); } }, icon('play'), '다시 듣기') : null,
        h('button', { class: 'btn primary', onclick: busy(async () => {
          if (!said.value.trim()) throw new Error(`${ga(b.name)} 한 말을 적어 주세요.`);
          const r = await api('/api/talk/messages/' + m.id, { method: 'PATCH', body: { text: said.value.trim(), meaning: meaning.value.trim() } });
          Object.assign(m, r.message);
          const c = st.clips.find((x) => x.id === m.clip_id); if (c) c.text = r.message.text;
          st.data.words = [r.word, ...st.data.words.filter((w) => w.id !== r.word.id)];
          st.data.learn.words = st.data.words.length;
          close(); drawMsgs(); drawLearn(); toast(`‘${r.word.said}’ 배웠어요.`);
        }) }, '배우기'))), { focus: true });
  }

  // ---- 목소리 모음 ---------------------------------------------------------------------------------------
  const listBox = h('div', { class: 'list' });
  const countEl = h('h3', null, '저장된 목소리');
  const label = h('input', { type: 'text', placeholder: '무슨 말인지 (비우면 받아 적어요)', maxlength: 100, 'aria-label': '녹음 이름' });
  const recBtn = h('button', { class: 'btn primary block voice-rec' });
  const timer = h('span', { class: 'num muted' });
  const drawRec = (on, s) => { clear(recBtn).append(icon(on ? 'stop' : 'mic'), on ? ' 녹음 끝내기' : ' 녹음 시작'); recBtn.classList.toggle('rec', !!on); timer.textContent = on ? `${s}초 / 15초` : ''; };
  drawRec(false);
  st.recs.push(recorder(recBtn, drawRec, async (blob, ms) => {
    recBtn.disabled = true; timer.textContent = '받아 적는 중…';
    try {
      const [{ units }, up] = await Promise.all([bv.pieces(blob), uploadAudio(blob)]);
      const r = await api('/api/voice/clips', { body: { baby_id: b.id, audio_id: up.id, text: label.value.trim(), duration_ms: ms, units } });
      label.value = '';
      st.clips.unshift(r.clip); st.data.learn.clips++;
      if (r.clip.units.length) { st.data.own.unshift({ url: r.clip.url, units: r.clip.units }); st.data.learn.pieces += r.clip.units.length; }
      drawClips();
      toast(r.clip.text ? `‘${r.clip.text}’ 저장했어요.` : '저장했어요. 알아듣지 못한 소리는 이름을 붙여 주세요.');
      if (!r.clip.text) rename(r.clip);
    } catch (e) { fail(e); } finally { recBtn.disabled = false; timer.textContent = ''; }
  }));

  function rename(c) {
    const inp = h('input', { type: 'text', value: c.text, placeholder: '예: 엄마, 까르르, 맘마', maxlength: 100 });
    sheet('목소리 이름 붙이기', (close) => h('div', null,
      c.heard && c.heard !== c.text ? h('p', { class: 'muted', style: { fontSize: '13px' } }, `처음 받아 적은 말: ${c.heard}`) : null,
      h('p', { class: 'ink2', style: { fontSize: '14px' } }, `대화에서 이 말을 쓰면 이 녹음으로 ${b.name} 목소리를 들려줘요.`),
      inp,
      h('div', { class: 'actions' },
        h('button', { class: 'btn', onclick: () => bv.playUrl(c.url).catch(() => {}) }, icon('play'), '들어 보기'),
        h('button', { class: 'btn primary', onclick: busy(async () => {
          const r = await api('/api/voice/clips/' + c.id, { method: 'PATCH', body: { text: inp.value.trim() } });
          Object.assign(c, r.clip); close(); drawClips(); toast('이름을 저장했어요.');
        }) }, '저장'))), { focus: true });
  }

  function row(c) {
    return h('div', { class: 'li voice-li' },
      h('button', { class: 'btn small soft', 'aria-label': `${c.text || '이름 없는 목소리'} 듣기`, onclick: () => bv.playUrl(c.url).catch(() => toast('이 휴대폰에서 재생하지 못한 녹음이에요.', true)) }, icon('play')),
      h('span', { class: 'x' }, c.text ? h('b', null, c.text) : h('b', { class: 'muted' }, '이름 없음 · 알아듣지 못했어요'),
        h('small', { class: 'muted' }, [secs(c.duration_ms), c.units?.length ? `소리 조각 ${c.units.length}` : null, c.plays ? `${c.plays}번 들려줌` : null].filter(Boolean).join(' · '))),
      h('button', { class: 'btn small ghost', onclick: () => rename(c) }, '이름'),
      h('button', { class: 'btn small ghost', onclick: busy(async () => {
        if (!(await confirmSheet('목소리 삭제', `‘${c.text || '이름 없는 목소리'}’ 녹음을 지울까요? 지우면 되돌릴 수 없어요.`, '삭제', true))) return;
        await api('/api/voice/clips/' + c.id, { method: 'DELETE' });
        st.clips = st.clips.filter((x) => x.id !== c.id);
        st.data.own = st.data.own.filter((x) => x.url !== c.url);
        drawClips(); toast('삭제했어요.');
      }) }, '삭제'));
  }
  function drawClips() {
    countEl.textContent = `저장된 목소리 ${st.clips.length}개`;
    clear(listBox).append(...(st.clips.length ? st.clips.map(row) : [h('div', { class: 'empty' }, `아직 녹음이 없어요. ${ga(b.name)} 말하거나 옹알이할 때 녹음해 보세요.`)]));
  }

  // ---- 아는 말 -------------------------------------------------------------------------------------------
  const wordsBox = h('div', { class: 'list' });
  function drawWords() {
    clear(wordsBox).append(...(st.data.words.length ? st.data.words.map((w) => h('div', { class: 'li' },
      h('span', { class: 'x' }, h('b', null, w.said), h('small', { class: 'muted' }, [w.meaning, `${w.heard}번 들었어요`].filter(Boolean).join(' · '))),
      h('button', { class: 'btn small ghost', onclick: busy(async () => {
        if (!(await confirmSheet('아는 말 지우기', `‘${w.said}’를 ${b.name} 말 사전에서 지울까요? 녹음은 남아 있어요.`, '지우기', true))) return;
        await api('/api/talk/words/' + w.id, { method: 'DELETE' });
        st.data.words = st.data.words.filter((x) => x.id !== w.id); st.data.learn.words = st.data.words.length; drawWords(); drawLearn();
      }) }, '지우기'))) : [h('div', { class: 'empty' }, `아직 배운 말이 없어요. 대화에서 ${b.name} 말을 듣고 ‘알려 주기’를 누르면 여기에 쌓여요.`)]));
  }

  function draw() {
    if (st.tab === 'talk') {
      clear(body).append(learnBox, msgs,
        h('div', { class: 'composer talk-composer' }, status, h('div', { class: 'row' }, micBtn, h('div', { class: 'grow' }, input), sendBtn),
          h('p', { class: 'muted talk-credit' }, '옹알이 소리 일부는 공개(CC0) 아기 녹음이에요. ', h('a', { href: '/voicebank/credits.html', target: '_blank', rel: 'noopener' }, '출처'))));
      drawLearn(); drawMsgs(); toEnd();
    } else if (st.tab === 'clips') {
      clear(body).append(
        h('div', { class: 'card' }, h('div', { class: 'row between' }, h('b', null, '녹음하기'), timer),
          h('div', { style: { margin: '8px 0' } }, label), recBtn,
          (b.age?.months ?? 99) < 12 ? h('p', { class: 'muted', style: { fontSize: '13px', margin: '8px 0 0' } }, '아직 옹알이 시기라면 받아 적을 말이 없을 수 있어요. “까르르”, “엄마”처럼 직접 이름을 붙여 주세요.') : null),
        h('div', { class: 'sec-h' }, countEl), listBox,
        h('p', { class: 'muted', style: { fontSize: '12px', marginTop: '12px' } }, '녹음은 가족 공간에만 암호화해 저장돼요. 아이 귀 가까이에서 너무 크게 틀지 마세요.'));
      drawClips();
    } else {
      clear(body).append(h('p', { class: 'muted', style: { margin: '0 0 8px', fontSize: '14px' } }, `${ga(b.name)} 하는 말과 그 뜻이에요. 대화에서 알려 준 말이 쌓여요.`), wordsBox);
      drawWords();
    }
  }

  el.append(h('a', { class: 'btn small', href: '#today' }, '← 홈'),
    h('h3', { style: { margin: '12px 0 0' } }, `${wa(b.name)} 대화하기`),
    seg, body);
  drawSeg(); draw();
  bv.loadBank().catch(() => {});
  try {
    const [d, c] = await Promise.all([api(`/api/talk?baby_id=${b.id}`), api(`/api/voice/clips?baby_id=${b.id}`)]);
    st.data = d; st.clips = c.clips; draw();
  } catch (e) { fail(e); }
  return () => { bv.stop(); st.recs.forEach((r) => r.stop()); };
}
