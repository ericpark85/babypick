// #studio : AI베베 스튜디오.
//  · 추억 영상 (free): photos from the phone + the child's own recorded voice (아이 목소리) + captions, made into a
//    9:16 video on the phone itself (canvas + MediaRecorder). Nothing leaves the phone.
//  · 움직이는 사진 (monthly allowance): one photo -> a 5-second moving video made by an outside service (Seedance),
//    only with a parent's consent each time. Finished videos can be dropped into a 추억 영상 too.
import { S, api, h, clear, toast, fail, busy, uploadImage, icon, kstDate, ago, confirmSheet } from './core.js';
import { needBaby } from './main.js';
import { homeBar } from './today.js';

const W = 720, H = 1280, FPS = 30;
const PHOTO_S = 3.2, FADE_S = 0.6, END_S = 1.6, MAX_ITEMS = 10;
const ga = (n) => n + (((c) => c >= 0 && c < 11172 && c % 28)(n.charCodeAt(n.length - 1) - 0xac00) ? '이가' : '가');
const FONT = "-apple-system, 'Apple SD Gothic Neo', 'Noto Sans KR', 'Malgun Gothic', sans-serif";

function pickMany(accept = 'image/*') {
  return new Promise((res) => {
    const i = h('input', { type: 'file', accept, multiple: true, style: { display: 'none' } });
    i.onchange = () => { res([...i.files]); i.remove(); };
    i.addEventListener('cancel', () => { res([]); i.remove(); });
    document.body.append(i); i.click();
  });
}
async function bitmap(file) {
  const bmp = await createImageBitmap(file);
  const sc = Math.min(1, 1600 / Math.max(bmp.width, bmp.height));
  if (sc === 1) return bmp;
  const c = h('canvas', { width: Math.round(bmp.width * sc), height: Math.round(bmp.height * sc) });
  c.getContext('2d').drawImage(bmp, 0, 0, c.width, c.height);
  bmp.close?.();
  return c;
}
function videoEl(url) {
  return new Promise((res, rej) => {
    const v = h('video', { muted: true, playsinline: true, preload: 'auto', src: url });
    v.muted = true;
    v.oncanplaythrough = () => res(v); v.onerror = () => rej(new Error('영상을 불러오지 못했어요.'));
    v.load();
  });
}
export function pickMime() {
  if (!window.MediaRecorder) return null;
  return ['video/mp4;codecs=avc1,mp4a.40.2', 'video/mp4', 'video/webm;codecs=vp9,opus', 'video/webm;codecs=vp8,opus', 'video/webm']
    .find((m) => MediaRecorder.isTypeSupported?.(m)) ?? '';
}

// ---- drawing ---------------------------------------------------------------------------------
function cover(sw, sh, dw, dh) { const s = Math.max(dw / sw, dh / sh); return [sw * s, sh * s]; }
function contain(sw, sh, dw, dh) { const s = Math.min(dw / sw, dh / sh); return [sw * s, sh * s]; }
function wrapText(g, text, maxW) {
  const out = []; let line = '';
  for (const ch of text) {
    if (g.measureText(line + ch).width > maxW && line) { out.push(line); line = ch.trimStart(); } else line += ch;
  }
  if (line) out.push(line);
  return out.slice(0, 3);
}
function caption(g, text, y, size = 40) {
  if (!text) return;
  g.font = `700 ${size}px ${FONT}`;
  const lines = wrapText(g, text, W - 160);
  const lh = size * 1.35, bh = lines.length * lh + 36;
  g.fillStyle = 'rgba(20,20,24,.55)';
  g.beginPath();
  if (g.roundRect) g.roundRect(60, y - bh / 2, W - 120, bh, 28); else g.rect(60, y - bh / 2, W - 120, bh);
  g.fill();
  g.fillStyle = '#fff'; g.textAlign = 'center'; g.textBaseline = 'middle';
  lines.forEach((l, i) => g.fillText(l, W / 2, y - bh / 2 + 18 + lh * (i + 0.5)));
}
function drawSource(g, src, sw, sh, k, n) {
  // soft background: the same picture, filling the frame, dimmed
  const [cw, ch] = cover(sw, sh, W, H);
  g.save(); g.globalAlpha = 0.45;
  if ('filter' in g) g.filter = 'blur(28px)';
  g.drawImage(src, (W - cw) / 2, (H - ch) / 2, cw, ch);
  g.restore();
  g.fillStyle = 'rgba(255,250,245,.25)'; g.fillRect(0, 0, W, H);
  // the picture itself, slowly zooming and drifting (direction alternates per item)
  const [fw, fh] = contain(sw, sh, W - 40, H - 260);
  const z = 1 + 0.1 * k, dx = (n % 2 ? -1 : 1) * 18 * k, dy = -12 * k;
  const w = fw * z, hh = fh * z;
  g.drawImage(src, (W - w) / 2 + dx, (H - hh) / 2 - 40 + dy, w, hh);
}

/** Make the video. items: [{bmp}|{video,url}, caption]. voice: decoded AudioBuffers to lay over it. */
async function render({ items, title, voice, ac, onProgress, signal, live, withAudio = true }) {
  // the canvas is shown while recording: iOS Safari only captures frames from a canvas that is on the page
  const c = h('canvas', { width: W, height: H, class: 'studio-live' });
  clear(live).append(c);
  const g = c.getContext('2d');
  const segs = items.map((it) => ({ ...it, dur: it.video ? Math.min(it.video.duration || 5, 8) : PHOTO_S }));
  let total = segs.reduce((a, s) => a + s.dur, 0) + END_S;
  const voiceStart = 0.5, gap = 0.25;
  const voiceLen = voice.reduce((a, b) => a + b.duration + gap, 0);
  if (voiceStart + voiceLen + 0.5 > total) { const extra = voiceStart + voiceLen + 0.5 - total; segs[segs.length - 1].dur += extra; total += extra; }
  const starts = []; segs.reduce((t, s) => { starts.push(t); return t + s.dur; }, 0);

  const stream = c.captureStream(FPS);
  const vtrack = stream.getVideoTracks()[0];
  let dest = null;
  if (withAudio && voice.length) {
    await ac.resume?.();
    dest = ac.createMediaStreamDestination();
    // a silent tone keeps audio samples flowing between clips (Safari's recorder stalls the video without them)
    const keep = ac.createOscillator(); const mute = ac.createGain(); mute.gain.value = 0.0001;
    keep.connect(mute).connect(dest); keep.start();
    dest.stream.getAudioTracks().forEach((tr) => stream.addTrack(tr));
  }
  const mime = pickMime();
  const rec = new MediaRecorder(stream, { ...(mime ? { mimeType: mime } : {}), videoBitsPerSecond: 2_500_000 });
  const chunks = [];
  rec.ondataavailable = (e) => e.data.size && chunks.push(e.data);
  const done = new Promise((res) => { rec.onstop = res; });

  const frame = (t) => {
    const ix = t >= total - END_S ? -1 : starts.findLastIndex((s0) => t >= s0);
    g.fillStyle = '#fff8f1'; g.fillRect(0, 0, W, H);
    const paint = (j, alpha) => {
      const s = segs[j]; const k = Math.min(1, Math.max(0, (t - starts[j]) / s.dur));
      g.save(); g.globalAlpha = alpha;
      if (s.video) drawSource(g, s.video, s.video.videoWidth || W, s.video.videoHeight || H, 0, j);
      else drawSource(g, s.bmp, s.bmp.width, s.bmp.height, k, j);
      caption(g, s.caption, H - 150, 38);
      g.restore();
    };
    if (ix >= 0) {
      paint(ix, 1);
      const into = t - starts[ix];
      if (ix > 0 && into < FADE_S) paint(ix - 1, 1 - into / FADE_S);
      if (ix === 0 && title && t < 2.6) caption(g, title, 150, 46);
    } else {
      // closing card
      paint(segs.length - 1, Math.max(0, 1 - (t - (total - END_S)) / 0.6));
      g.fillStyle = `rgba(255,248,241,${Math.min(1, (t - (total - END_S)) / 0.6)})`; g.fillRect(0, 0, W, H);
      g.fillStyle = '#3a2f2a'; g.textAlign = 'center'; g.textBaseline = 'middle';
      g.font = `800 52px ${FONT}`; g.fillText(title || S.baby.name, W / 2, H / 2 - 30);
      g.font = `600 30px ${FONT}`; g.fillStyle = '#8a7a70'; g.fillText(`${kstDate().replaceAll('-', '.')} · BabyPick`, W / 2, H / 2 + 36);
    }
  };

  frame(0);
  // no timeslice: one file at the end (iOS Safari's fragmented chunks played back only the first second)
  rec.start();
  if (dest) {
    let at = ac.currentTime + 0.05 + voiceStart;
    for (const b of voice) { const s = ac.createBufferSource(); s.buffer = b; s.connect(dest); s.start(at); at += b.duration + gap; }
  }
  const wall0 = performance.now();
  let playing = -1, hidden = false;
  await new Promise((res) => {
    const step = () => {
      if (signal.aborted) return res();
      if (document.hidden) { hidden = true; return res(); }
      const t = (performance.now() - wall0) / 1000;
      const ix = starts.findLastIndex((s0) => t >= s0);
      if (ix !== playing) { playing = ix; const v = segs[ix]?.video; if (v) { v.currentTime = 0; v.play().catch(() => {}); } }
      frame(Math.min(t, total));
      vtrack.requestFrame?.();
      onProgress(Math.min(1, t / total));
      if (t >= total) return res();
      setTimeout(step, 1000 / FPS); // a timer, not requestAnimationFrame: rAF stops whenever the page isn't painted
    };
    step();
  });
  rec.stop(); await done;
  stream.getTracks().forEach((tr) => tr.stop());
  if (hidden) throw new Error('화면이 꺼지거나 다른 앱으로 넘어가서 멈췄어요. 만드는 동안 이 화면을 켜 두세요.');
  segs.forEach((s) => s.video?.pause());
  if (signal.aborted) return null;
  const type = (rec.mimeType || mime || 'video/webm').split(';')[0];
  return { blob: new Blob(chunks, { type }), total };
}

/** How long the recorded file really plays (webm from some recorders reports Infinity until seeked). */
async function playLength(blob) {
  const v = h('video', { muted: true, playsinline: true, preload: 'metadata' });
  const url = URL.createObjectURL(blob);
  try {
    v.src = url;
    await new Promise((res, rej) => { v.onloadedmetadata = res; v.onerror = rej; setTimeout(res, 4000); });
    if (v.duration === Infinity || Number.isNaN(v.duration)) {
      v.currentTime = 1e6;
      await new Promise((res) => { v.ontimeupdate = res; setTimeout(res, 3000); });
    }
    return Number.isFinite(v.duration) ? v.duration : 0;
  } catch { return 0; } finally { URL.revokeObjectURL(url); }
}

export async function studio(el) {
  if (needBaby(el)) return;
  const b = S.baby;
  const st = { tab: 'free', items: [], info: null, abort: null, poll: null, url: null };
  const body = h('div');

  // ---- 추억 영상 (free) ------------------------------------------------------------------------
  const grid = h('div', { class: 'studio-grid' });
  const titleIn = h('input', { type: 'text', maxlength: 30, placeholder: `예: ${b.name}의 첫 봄나들이`, 'aria-label': '영상 제목' });
  const sayIn = h('input', { type: 'text', maxlength: 100, placeholder: '예: 엄마 사랑해 (비우면 목소리 없이)', 'aria-label': '아이 목소리로 넣을 말' });
  const sayNote = h('div');
  const prog = h('div', { class: 'studio-prog', hidden: true }, h('i'));
  const live = h('div', { class: 'studio-live-box' });
  const out = h('div');

  function drawGrid() {
    clear(grid).append(...st.items.map((it, n) => h('div', { class: 'studio-item' },
      it.thumb ? h('img', { src: it.thumb, alt: '' }) : h('video', { src: it.url, muted: true, playsinline: true }),
      h('span', { class: 'chip' }, it.video || it.url ? '움직이는 사진' : `${n + 1}`),
      h('input', { type: 'text', maxlength: 40, value: it.caption || '', placeholder: '한 줄 글귀', 'aria-label': `${n + 1}번째 글귀`, oninput: (e) => { it.caption = e.target.value; } }),
      h('div', { class: 'row' },
        n > 0 ? h('button', { class: 'btn small ghost', 'aria-label': '앞으로', onclick: () => { [st.items[n - 1], st.items[n]] = [st.items[n], st.items[n - 1]]; drawGrid(); } }, '◀') : null,
        h('button', { class: 'btn small ghost', onclick: () => { st.items.splice(n, 1); drawGrid(); } }, '빼기')))),
    st.items.length < MAX_ITEMS ? h('button', { class: 'studio-add', onclick: busy(addPhotos) }, icon('plus'), h('span', null, '사진 고르기')) : null);
  }
  async function addPhotos() {
    const files = (await pickMany()).slice(0, MAX_ITEMS - st.items.length);
    for (const f of files) {
      try { st.items.push({ bmp: await bitmap(f), thumb: URL.createObjectURL(f), caption: '' }); } catch { toast('열 수 없는 사진이 있어 뺐어요.', true); }
    }
    drawGrid();
  }

  async function voiceBuffers(ac) {
    const text = sayIn.value.trim();
    clear(sayNote);
    if (!text) return [];
    const r = await api('/api/voice/say', { body: { baby_id: b.id, text } });
    if (r.missing.length) sayNote.append(h('p', { class: 'muted', style: { fontSize: '13px', margin: '6px 0 0' } }, `‘${r.missing.join('’, ‘')}’ 말은 녹음이 없어 빼고 넣었어요.`));
    const out2 = [];
    for (const p of r.parts) {
      if (!p.clip) continue;
      try { out2.push(await ac.decodeAudioData(await (await fetch(p.clip.url)).arrayBuffer())); } catch { toast('이 휴대폰에서 열지 못한 녹음이 있어 뺐어요.', true); }
    }
    return out2;
  }

  const makeBtn = h('button', { class: 'btn primary block', onclick: async (e) => {
    if (st.abort) { st.abort.abort(); return; }
    if (!st.items.length) return toast('사진을 한 장 이상 골라 주세요.', true);
    if (!window.MediaRecorder || !HTMLCanvasElement.prototype.captureStream) return toast('이 브라우저에서는 영상을 만들 수 없어요. 최신 크롬이나 사파리에서 열어 주세요.', true);
    const ac = new (window.AudioContext || window.webkitAudioContext)(); // created on the tap so it may play
    ac.resume?.();
    st.abort = new AbortController();
    const btn = e.currentTarget;
    clear(btn).append('그만 만들기');
    prog.hidden = false; prog.firstChild.style.width = '0%';
    clear(out).append(h('p', { class: 'muted', style: { fontSize: '13px' } }, '영상을 만드는 동안 이 화면을 켜 두세요. 영상 길이만큼 걸려요.'));
    try {
      const voice = await voiceBuffers(ac);
      const items = [];
      for (const it of st.items) items.push(it.url ? { video: await videoEl(it.url), caption: it.caption } : it);
      const opts = { items, title: titleIn.value.trim(), voice, ac, live, signal: st.abort.signal, onProgress: (p) => { prog.firstChild.style.width = `${Math.round(p * 100)}%`; } };
      let made = await render(opts);
      if (!made) { clear(out); clear(live); toast('만들기를 멈췄어요.'); return; }
      // some phones record only the first moment: check the real length, and try once more without sound
      if ((await playLength(made.blob)) < made.total * 0.6 && voice.length) {
        clear(out).append(h('p', { class: 'muted', style: { fontSize: '13px' } }, '한 번 더 만들고 있어요. 이 휴대폰에서는 목소리 없이 만들어요.'));
        made = await render({ ...opts, withAudio: false });
        if (!made) { clear(out); clear(live); toast('만들기를 멈췄어요.'); return; }
      }
      clear(live);
      if ((await playLength(made.blob)) < made.total * 0.6) throw new Error('이 휴대폰 브라우저에서는 영상이 제대로 만들어지지 않았어요. 크롬이나 사파리를 최신 버전으로 업데이트한 뒤 다시 해 주세요.');
      showResult(made.blob);
    } catch (err) { clear(out); clear(live); fail(err); } finally {
      st.abort = null; ac.close?.(); prog.hidden = true; clear(btn).append(icon('play'), ' 영상 만들기');
    }
  } }, icon('play'), ' 영상 만들기');

  function showResult(blob) {
    if (st.url) URL.revokeObjectURL(st.url);
    st.url = URL.createObjectURL(blob);
    const ext = blob.type.includes('mp4') ? 'mp4' : 'webm';
    const name = `${b.name}-${kstDate()}.${ext}`;
    const file = new File([blob], name, { type: blob.type });
    clear(out).append(h('div', { class: 'card', style: { marginTop: '12px' } },
      h('video', { class: 'studio-video', src: st.url, controls: true, playsinline: true }),
      h('div', { class: 'row', style: { gap: '8px', marginTop: '10px' } },
        h('a', { class: 'btn primary grow', href: st.url, download: name }, '휴대폰에 저장'),
        navigator.canShare?.({ files: [file] }) ? h('button', { class: 'btn grow', onclick: () => navigator.share({ files: [file], title: titleIn.value.trim() || `${b.name} 추억 영상` }).catch(() => {}) }, '공유하기') : null),
      ext === 'webm' ? h('p', { class: 'muted', style: { fontSize: '12px', margin: '8px 0 0' } }, '이 휴대폰은 WebM 형식으로 저장돼요. 아이폰에서는 재생되지 않을 수 있어요.') : null));
  }

  const freeView = () => h('div', null,
    h('div', { class: 'studio-plan' }, h('span', { class: 'chip sage' }, '무료'), h('b', null, '추억 영상'),
      h('p', null, `사진 여러 장에 글귀와 ${b.name} 목소리를 넣어 세로 영상으로 만들어요. 몇 번을 만들어도 무료이고, 사진은 휴대폰 밖으로 나가지 않아요.`)),
    grid,
    h('div', { class: 'card', style: { marginTop: '12px' } },
      h('label', { class: 'field' }, h('span', null, '영상 제목'), titleIn),
      h('label', { class: 'field' }, h('span', null, `${b.name} 목소리로 넣을 말`), sayIn,
        h('small', { class: 'muted' }, h('a', { href: '#voice' }, '아이 목소리'), '에 녹음해 둔 말만 넣을 수 있어요.')),
      sayNote),
    h('div', { style: { marginTop: '12px' } }, makeBtn, prog, live),
    out);

  // ---- 움직이는 사진 (paid engine, monthly allowance) --------------------------------------------
  const jobsBox = h('div', { class: 'list' });
  const paidBox = h('div');
  let photo = null, motionKey = 'smile', agreed = false;

  function jobRow(j) {
    const media = j.status === 'done' ? h('video', { class: 'studio-video small', src: j.video, controls: true, playsinline: true, preload: 'metadata' }) : h('img', { class: 'studio-thumb', src: j.photo, alt: '' });
    return h('div', { class: 'card studio-job' }, media,
      h('div', { class: 'x' },
        h('b', null, j.motion_label || '움직이는 사진'),
        h('small', { class: 'muted' }, j.status === 'running' ? '만드는 중이에요 · 보통 1~3분' : j.status === 'failed' ? (j.error || '만들지 못했어요.') : `${ago(j.created_at)} · AI베베가 만든 영상`),
        h('div', { class: 'row wrap', style: { gap: '6px', marginTop: '6px' } },
          j.status === 'done' ? h('a', { class: 'btn small', href: j.video, download: `${b.name}-${j.motion}.mp4` }, '저장') : null,
          j.status === 'done' ? h('button', { class: 'btn small', onclick: () => { if (st.items.length >= MAX_ITEMS) return toast('사진은 10개까지 넣을 수 있어요.', true); st.items.push({ url: j.video, caption: '' }); drawGrid(); setTab('free'); toast('추억 영상에 넣었어요.'); } }, '추억 영상에 넣기') : null,
          j.status !== 'running' ? h('button', { class: 'btn small ghost', onclick: busy(async () => {
            if (j.status === 'done' && !(await confirmSheet('영상 삭제', '이 영상을 지울까요? 지우면 되돌릴 수 없어요. 이번 달 만든 횟수는 돌아오지 않아요.', '삭제', true))) return;
            await api('/api/studio/jobs/' + j.id, { method: 'DELETE' });
            st.info.jobs = st.info.jobs.filter((x) => x.id !== j.id); drawJobs(); toast('삭제했어요.');
          }) }, '삭제') : null)));
  }
  function drawJobs() {
    const jobs = st.info?.jobs || [];
    clear(jobsBox).append(...(jobs.length ? jobs.map(jobRow) : [h('div', { class: 'empty' }, '아직 만든 영상이 없어요.')]));
    clearInterval(st.poll); st.poll = null;
    if (jobs.some((j) => j.status === 'running')) st.poll = setInterval(pollJobs, 6000);
  }
  async function pollJobs() {
    if (document.hidden) return;
    for (const j of st.info.jobs.filter((x) => x.status === 'running')) {
      try {
        const r = await api('/api/studio/jobs/' + j.id);
        if (r.job.status !== 'running') {
          Object.assign(j, r.job); drawJobs();
          if (j.status === 'done') toast('움직이는 사진이 완성됐어요.');
          else { st.info.paid.balance += st.info.paid.cost; drawPaid(); }
        }
      } catch { /* try again next tick */ }
    }
  }

  function drawPaid() {
    const p = st.info.paid;
    const head = h('div', { class: 'studio-plan' }, h('span', { class: 'chip brand' }, '유료'), h('b', null, '움직이는 사진'),
      h('p', null, `${b.name} 사진 한 장이 방긋 웃거나 손을 꼼지락거리는 5초 영상이 돼요. 영상 1개에 ${p.cost ?? 150} 크레딧을 써요. 만들지 못하면 크레딧은 돌려드려요.`));
    if (!p.enabled) { clear(paidBox).append(head, h('div', { class: 'card' }, h('b', null, '준비 중이에요'), h('p', { class: 'muted', style: { margin: '6px 0 0' } }, '곧 열어요.'))); return; }
    if (p.helper) { clear(paidBox).append(head, h('div', { class: 'card muted' }, '움직이는 사진은 가족(보호자)만 만들 수 있어요. 만든 영상은 아래에서 볼 수 있어요.')); return; }
    const has = p.balance >= p.cost;
    const wallet = h('div', { class: 'card row between' },
      h('div', null, h('b', null, '우리 가족 크레딧'), h('div', { class: 'credit-bal' }, p.balance.toLocaleString('ko-KR'))),
      h('a', { class: 'btn' + (has ? '' : ' primary'), href: '#credits' }, p.pay ? '충전하기' : '크레딧 보기'));
    const prev = h('div', { class: 'studio-pick' }, photo ? h('img', { src: photo.thumb, alt: '고른 사진' }) : h('span', { class: 'muted' }, '사진을 골라 주세요'));
    const consent = h('input', { type: 'checkbox', id: 'studio-consent', onchange: (e) => { agreed = e.target.checked; } });
    consent.checked = agreed;
    const motions = h('div', { class: 'row wrap', style: { gap: '6px' } }, ...st.info.motions.map((m) => h('button', {
      type: 'button', class: 'chip' + (m.key === motionKey ? ' brand' : ''), 'aria-pressed': String(m.key === motionKey),
      onclick: () => { motionKey = m.key; drawPaid(); } }, m.label)));
    clear(paidBox).append(head, wallet, h('div', { class: 'card', style: { marginTop: '12px' } },
      h('b', null, '영상 만들기'),
      h('p', { class: 'muted', style: { fontSize: '13px', margin: '6px 0 10px' } }, `얼굴이 잘 보이는 ${b.name} 사진 한 장을 골라 주세요. 소리 없이 만들어지고, 1~3분 걸려요.`),
      prev,
      h('button', { class: 'btn block', style: { marginTop: '8px' }, onclick: busy(async () => {
        const [f] = await pickMany(); if (!f) return;
        const up = await uploadImage(f, 'image', 1280);
        photo = { id: up.id, thumb: URL.createObjectURL(f) }; drawPaid();
      }) }, icon('image'), photo ? ' 다른 사진 고르기' : ' 사진 고르기'),
      h('div', { style: { margin: '12px 0 6px' } }, h('b', { style: { fontSize: '14px' } }, '어떻게 움직일까요')), motions,
      h('label', { class: 'studio-consent', for: 'studio-consent' }, consent,
        h('span', null, '영상을 만들기 위해 이 사진을 외부 영상 서비스(BytePlus Seedance, 싱가포르)로 보내는 데 보호자로서 동의해요. 만든 영상에는 AI로 만든 영상이라는 표시가 들어가요.')),
      h('button', { class: 'btn primary block', onclick: busy(async () => {
        if (!has) throw new Error(`크레딧이 부족해요. 영상 1개에 ${p.cost} 크레딧이 필요해요.`);
        if (!photo) throw new Error('사진을 먼저 골라 주세요.');
        if (!consent.checked) throw new Error('사진을 보내는 데 동의해 주세요.');
        const r = await api('/api/studio/jobs', { body: { baby_id: b.id, photo_id: photo.id, motion: motionKey, consent: true } });
        st.info.jobs.unshift(r.job); p.balance -= p.cost; photo = null; agreed = false; drawPaid(); drawJobs();
        toast('만들기 시작했어요. 이 화면을 떠나도 계속 만들어요.');
      }) }, has ? `${p.cost} 크레딧으로 영상 만들기` : '크레딧을 충전해 주세요')));
  }

  const paidView = () => h('div', null, paidBox, h('div', { class: 'sec-h' }, h('h3', null, '만든 영상')), jobsBox,
    h('p', { class: 'muted', style: { fontSize: '12px', marginTop: '12px' } }, '만든 영상은 가족 공간에만 암호화해 저장돼요. 사진을 보낸 뒤에는 영상 서비스의 정책에 따라 처리돼요.'));

  const tabs = h('div', { class: 'seg', role: 'tablist' });
  function setTab(t) {
    st.tab = t;
    clear(tabs).append(...[['free', '무료 · 추억 영상'], ['paid', '유료 · 움직이는 사진']].map(([k, l]) => h('button', { type: 'button', role: 'tab', 'aria-selected': String(k === t), class: k === t ? 'on' : '', onclick: () => setTab(k) }, l)));
    clear(body).append(t === 'free' ? freeView() : paidView());
  }

  el.append(homeBar('studio'),
    h('h3', { style: { margin: '12px 0 4px' } }, 'AI베베 스튜디오'),
    h('p', { class: 'muted', style: { margin: '0 0 12px' } }, `${b.name} 사진과 목소리로 영상을 만들어요.`),
    tabs, h('div', { style: { marginTop: '12px' } }, body));
  drawGrid();
  setTab('free');
  try { st.info = await api(`/api/studio?baby_id=${b.id}`); drawPaid(); drawJobs(); } catch (e) { fail(e); st.info = { paid: { enabled: false }, motions: [], jobs: [] }; drawPaid(); drawJobs(); }
  return () => {
    st.abort?.abort(); clearInterval(st.poll);
    if (st.url) URL.revokeObjectURL(st.url);
    st.items.forEach((it) => { it.bmp?.close?.(); if (it.thumb) URL.revokeObjectURL(it.thumb); });
  };
}
