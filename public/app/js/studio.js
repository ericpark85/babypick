// #studio : AI 스튜디오. Two tabs:
//  · AI 영상
//     - 무료 영상 (cheapest Seedance, once a day, up to 3 photos) and 크레딧 영상 (720p, credits per photo, up to 5):
//       one or more photos, then a template or the parent's own words; each photo becomes its own 5-second clip.
//     - 한 편으로 완성하기: the clips (or one) are joined on the phone (canvas + MediaRecorder) into one video with
//       a title, a caption per scene, a mood and the child's own recorded voice (아이 목소리). Shots change with a
//       dissolve, slide or zoom, and each caption belongs to its own scene. No credits for this step.
//       The frame takes the clips' own shape (세로 · 가로 · 정사각) unless the parent picks one; a clip whose shape
//       differs is shown whole over a soft blurred copy of itself, never cut down to fit.
//  · AI 이미지 (credits): a photo edited by an outside service (Seedream): a theme, the parent's own words, or a
//    family member who is not in the photo added in from another photo. A before/after slider shows the change.
// Photos go outside only with a parent's consent each time.
import { S, api, h, clear, toast, fail, busy, uploadImage, icon, kstDate, ago, confirmSheet, sheet, withWait, emit } from './core.js';
import { needBaby } from './main.js';
import { homeBar } from './today.js';

let W = 720, H = 1280; // the frame of the video being made (set by render)
const FPS = 30;
const FRAMES = { portrait: [720, 1280], landscape: [1280, 720], square: [960, 960] };
const SHAPES = [['auto', '사진에 맞춤'], ['portrait', '세로'], ['landscape', '가로'], ['square', '정사각']];
/** A video big enough to watch: fills the screen, big buttons for 전체화면 / 저장 / 닫기 (back key closes it too). */
export function openViewer(src, { title = '', name = '', onShare = null, onSave = null } = {}) {
  sheet(title, (close) => {
    const v = h('video', { class: 'viewer-video', src, controls: true, playsinline: true, autoplay: true, loop: true });
    const full = async () => {
      try {
        if (v.requestFullscreen) await v.requestFullscreen();
        else if (v.webkitRequestFullscreen) v.webkitRequestFullscreen();
        else if (v.webkitEnterFullscreen) v.webkitEnterFullscreen(); // iPhone
        // a wide video turns the phone sideways where the browser allows it
        if (v.videoWidth > v.videoHeight) await screen.orientation?.lock?.('landscape').catch(() => {});
      } catch { v.webkitEnterFullscreen?.(); }
    };
    return h('div', { class: 'viewer' }, v,
      h('div', { class: 'actions viewer-actions' },
        h('button', { type: 'button', class: 'btn', onclick: full }, '전체화면'),
        onSave ? h('button', { type: 'button', class: 'btn', onclick: busy(onSave) }, '저장') : name ? h('a', { class: 'btn', href: src, download: name }, '저장') : null,
        onShare ? h('button', { type: 'button', class: 'btn', onclick: () => { close(); setTimeout(onShare, 60); } }, '공유') : null,
        h('button', { type: 'button', class: 'btn primary', onclick: () => close() }, '닫기')));
  }, { cls: 'sheet-viewer', onClose: () => { if (document.fullscreenElement) document.exitFullscreen?.().catch(() => {}); } });
}

/** Where a shared link can go. Apps without a web share address (카카오톡, 인스타그램) use the phone's own share. */
const SNS = [
  ['카카오톡', null], ['인스타그램', null],
  ['페이스북', (u) => 'https://www.facebook.com/sharer/sharer.php?u=' + encodeURIComponent(u)],
  ['X', (u, t) => 'https://twitter.com/intent/tweet?url=' + encodeURIComponent(u) + '&text=' + encodeURIComponent(t)],
  ['밴드', (u, t) => 'https://band.us/plugin/share?body=' + encodeURIComponent(t + '\n' + u) + '&route=' + encodeURIComponent(location.host)],
  ['라인', (u) => 'https://social-plugins.line.me/lineit/share?url=' + encodeURIComponent(u)],
  ['문자', (u, t) => 'sms:?&body=' + encodeURIComponent(t + ' ' + u)],
];
async function copyText(u) {
  try { await navigator.clipboard.writeText(u); return true; } catch { return false; }
}
/** 영상 링크 공유: make (or show) the public link of one finished video, copy it, send it to SNS, or stop it. */
export function shareSheet(job, onChange) {
  sheet('영상 공유하기', (close) => {
    const box = h('div', { class: 'share-box' });
    const draw = () => {
      if (!job.share) {
        const ti = h('input', { type: 'text', maxlength: 40, placeholder: '예: 첫 비눗방울 놀이 (비워도 돼요)' });
        clear(box).append(
          h('p', { class: 'ink2', style: { marginTop: 0 } }, '링크를 만들면 링크를 받은 누구나 로그인 없이 이 영상을 볼 수 있어요. 카카오톡·인스타그램·페이스북 같은 SNS에도 올릴 수 있어요.'),
          h('label', { class: 'field' }, h('span', null, '영상 제목'), ti),
          h('p', { class: 'muted', style: { fontSize: '12.5px' } }, '아이 이름·생일처럼 알리고 싶지 않은 정보는 제목에 적지 않는 걸 권해요. 공유는 언제든 멈출 수 있어요.'),
          h('div', { class: 'actions' }, h('button', { class: 'btn primary', onclick: busy(async () => {
            const res = await api(`/api/studio/jobs/${job.id}/share`, { body: { title: ti.value.trim() } });
            job.share = res.url; onChange?.(); draw();
            if (await copyText(res.url)) toast('링크를 만들고 복사했어요.');
          }) }, '공유 링크 만들기')));
        return;
      }
      const u = job.share, text = '베이비픽 AI 영상';
      const native = async (files) => {
        if (!navigator.share) { if (await copyText(u)) toast('링크를 복사했어요. 앱에 붙여 넣어 주세요.'); return; }
        try { await navigator.share(files ? { files } : { title: text, url: u }); } catch { /* closed */ }
      };
      clear(box).append(
        h('div', { class: 'share-link' }, h('input', { type: 'text', readOnly: true, value: u, 'aria-label': '공유 링크', onfocus: (e) => e.target.select() }),
          h('button', { class: 'btn primary', onclick: async () => toast(await copyText(u) ? '링크를 복사했어요.' : '링크를 길게 눌러 복사해 주세요.') }, '복사')),
        h('div', { class: 'share-grid' }, ...SNS.map(([name, make]) => h('button', { type: 'button', class: 'share-sns', onclick: async () => {
          if (make) { const to = make(u, text); if (to.startsWith('sms:')) location.href = to; else window.open(to, '_blank', 'noopener'); return; }
          if (name === '인스타그램') toast('인스타그램은 링크 대신 아래 "영상 파일로 보내기"가 더 잘 돼요.');
          await native();
        } }, name)),
        h('button', { type: 'button', class: 'share-sns', onclick: () => native() }, '더보기')),
        h('button', { type: 'button', class: 'btn block', style: { marginTop: '12px' }, onclick: busy(async () => {
          const file = await clipFile(job, 'babypick-ai.mp4');
          if (navigator.canShare?.({ files: [file] })) await native([file]);
          else { saveFile(file); toast('이 기기는 파일 공유가 안 돼서 저장했어요.'); }
        }) }, '영상 파일로 보내기 (인스타그램·카카오톡)'),
        h('p', { class: 'muted', style: { fontSize: '12.5px', margin: '10px 0 0' } }, '링크를 받은 누구나 볼 수 있어요. 영상을 지우거나 공유를 멈추면 링크가 바로 닫혀요.'),
        h('div', { class: 'actions' }, h('button', { class: 'btn danger', onclick: busy(async () => {
          if (!(await confirmSheet('공유 멈추기', '이 링크로는 더 이상 영상을 볼 수 없게 돼요. 이미 SNS에 올린 글의 영상도 보이지 않아요.', '멈추기', true))) return;
          await api(`/api/studio/jobs/${job.id}/share`, { method: 'DELETE' });
          job.share = null; onChange?.(); toast('공유를 멈췄어요.'); close();
        }) }, '공유 멈추기')));
    };
    draw();
    return box;
  });
}

/** The frame for these pictures: the shape most of them have (a photo within 15% of square counts as square). */
export function frameFor(dims, pick = 'auto') {
  if (FRAMES[pick]) return pick;
  const vote = { portrait: 0, landscape: 0, square: 0 };
  for (const [w, h] of dims) { if (!w || !h) continue; const a = w / h; vote[a > 1.15 ? 'landscape' : a < 0.87 ? 'portrait' : 'square']++; }
  const [best, n] = Object.entries(vote).sort((x, y) => y[1] - x[1])[0];
  return n ? best : 'portrait';
}
const bar = () => Math.round(H * 0.094); // 시네마 필름 letterbox
const PHOTO_S = 3.4, TR_S = 0.7, END_S = 3.2, TITLE_S = 3.4;
/** The mark on every video that leaves the app (the video service's own "AI generated" is turned off). */
export const AI_MARK = 'Prototie AI generated';
const FONT = "-apple-system, 'Apple SD Gothic Neo', 'Noto Sans KR', 'Malgun Gothic', sans-serif";
const STYLES = [['full', '꽉 찬 화면'], ['album', '포근한 앨범'], ['film', '시네마 필름']];

function pickMany(accept = 'image/*', multiple = true) {
  return new Promise((res) => {
    const i = h('input', { type: 'file', accept, multiple: multiple || null, style: { display: 'none' } });
    i.onchange = () => { res([...i.files]); i.remove(); };
    i.addEventListener('cancel', () => { res([]); i.remove(); });
    document.body.append(i); i.click();
  });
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
const ease = (x) => 0.5 - Math.cos(Math.PI * Math.min(1, Math.max(0, x))) / 2;
const lerp = (a, b, k) => a + (b - a) * k;
// camera moves, one per photo in turn: zoom (z), drift as a share of the frame (x, y), turn in degrees (r)
const MOVES = [
  { z: [1.02, 1.16], x: [0, 0], y: [0.01, -0.02], r: [0, 0] }, // push in
  { z: [1.18, 1.04], x: [0.03, -0.03], y: [0, 0], r: [0, 0] }, // pull out with a drift
  { z: [1.12, 1.12], x: [-0.05, 0.05], y: [0, 0], r: [0, 0] }, // pan right
  { z: [1.14, 1.05], x: [0, 0], y: [0.045, -0.035], r: [-1.2, 0.5] }, // tilt up, a little turn
  { z: [1.12, 1.12], x: [0.05, -0.05], y: [0.01, 0], r: [0.6, -0.6] }, // pan left
];
const TRANSITIONS = ['fade', 'slide', 'zoom'];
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
function rrect(g, x, y, w, hh, r) { g.beginPath(); if (g.roundRect) g.roundRect(x, y, w, hh, r); else g.rect(x, y, w, hh); }
/** Letters that rise in one after another (centered at cx). spacing: extra px between letters. */
function revealLine(g, line, cx, y, t, { stagger = 0.045, dur = 0.6, rise = 22, spacing = 0 } = {}) {
  const chars = [...line], ws = chars.map((c) => g.measureText(c).width);
  let x = cx - (ws.reduce((a, b) => a + b, 0) + spacing * (chars.length - 1)) / 2;
  g.textAlign = 'left';
  chars.forEach((c, i) => {
    const k = ease((t - i * stagger) / dur);
    if (k > 0) { g.save(); g.globalAlpha *= k; g.fillText(c, x, y + (1 - k) * rise); g.restore(); }
    x += ws[i] + spacing;
  });
  return chars.length * stagger + dur; // when the last letter is in
}
/** Lines broken between words (a word longer than a line is broken by letters). */
function wrapWords(g, text, maxW) {
  const out = []; let line = '';
  for (const w of text.trim().split(/\s+/)) {
    const next = line ? line + ' ' + w : w;
    if (g.measureText(next).width <= maxW) { line = next; continue; }
    if (line) out.push(line);
    if (g.measureText(w).width <= maxW) line = w; else { const parts = wrapText(g, w, maxW); line = parts.pop() || ''; out.push(...parts); }
  }
  if (line) out.push(line);
  return out;
}
/** The largest size (down to 60%) at which the title fits in one line, else two balanced lines. */
function fitTitle(g, text, maxW, size, weight) {
  const font = (s) => { g.font = `${weight} ${s}px ${FONT}`; };
  for (let s = size; s >= size * 0.82; s -= 2) { font(s); if (g.measureText(text).width <= maxW) return { size: s, lines: [text] }; }
  let s = size, lines;
  for (; s > size * 0.6; s -= 2) {
    font(s);
    // two lines of about the same width read better than a long line and a short one
    lines = wrapWords(g, text, Math.max(maxW * 0.55, g.measureText(text).width / 2 + s));
    if (lines.length <= 2 && lines.every((l) => g.measureText(l).width <= maxW)) break;
  }
  return { size: s, lines: lines.slice(0, 2) };
}
const spaced = (s) => [...s].join('\u200a');
/** Bottom-right "Prototie AI generated" (inside the lower bar for 시네마 필름). */
function aiMark(g, style) {
  const s = Math.max(14, Math.round(Math.min(W, H) * 0.026)), m = Math.round(s * 1.15);
  g.save();
  g.font = `600 ${s}px ${FONT}`; g.textAlign = 'right'; g.textBaseline = 'middle';
  // a soft dark backing keeps it readable on white or bright pictures
  const tw = g.measureText(AI_MARK).width, px = Math.round(s * 0.55), ph = Math.round(s * 1.6);
  const cy = style === 'film' ? H - Math.round(s * 1.25) : H - m - ph / 2;
  g.fillStyle = 'rgba(0,0,0,.34)'; rrect(g, W - m - tw - px * 2, cy - ph / 2, tw + px * 2, ph, ph / 2); g.fill();
  g.fillStyle = 'rgba(255,255,255,.92)';
  g.fillText(AI_MARK, W - m - px, cy + 1);
  g.restore();
}
/** Opening title over the first shot: a soft dim, the date, a short line drawn out, then the title letter by letter. */
function openingTitle(g, title, t) {
  const out = ease((TITLE_S - t) / 0.6), dim = Math.min(ease(t / 0.5), out);
  if (dim <= 0) return;
  g.save();
  g.fillStyle = `rgba(10,16,14,${0.42 * dim})`; g.fillRect(0, 0, W, H);
  g.globalAlpha = out; g.translate(0, (1 - out) * -16);
  const cy = W > H ? H * 0.52 : H * 0.6;
  const { size, lines } = fitTitle(g, title, W * 0.82, Math.round(Math.min(W, H) * 0.092), 700);
  const lh = size * 1.22, top = cy - (lines.length - 1) * lh / 2;
  g.fillStyle = '#fff'; g.textBaseline = 'middle'; g.shadowColor = 'rgba(0,0,0,.55)'; g.shadowBlur = 22; g.shadowOffsetY = 2;
  // date above, a line between
  const ds = Math.round(size * 0.34);
  g.font = `500 ${ds}px ${FONT}`;
  g.save(); g.globalAlpha *= 0.9; revealLine(g, kstDate().replaceAll('-', '. '), W / 2, top - lh * 0.5 - ds * 2.1, t - 0.25, { stagger: 0.02, rise: 8, spacing: ds * 0.18 }); g.restore();
  const lw = W * 0.09 * ease((t - 0.55) / 0.6);
  if (lw > 0) { g.fillRect(W / 2 - lw / 2, top - lh * 0.5 - ds * 0.9, lw, Math.max(2, size * 0.035)); }
  g.font = `700 ${size}px ${FONT}`;
  lines.forEach((l, i) => revealLine(g, l, W / 2, top + i * lh, t - 0.75 - i * 0.25));
  g.restore();
}
/** Closing card: the last shot frosts over, the title comes in letter by letter, then the date and BabyPick. */
function closingCard(g, last, title, p0, style) {
  const film = style === 'film', e = ease(p0 / 0.9);
  g.save();
  if (!film && last?.back) { g.globalAlpha = e; g.drawImage(last.back, 0, 0, W, H); g.globalAlpha = 1; }
  g.fillStyle = film ? `rgba(11,11,12,${0.9 * e})` : `rgba(255,248,241,${0.8 * e})`; g.fillRect(0, 0, W, H);
  const ink = film ? '#fff' : '#22302b', soft = film ? 'rgba(255,255,255,.62)' : 'rgba(34,48,43,.58)';
  const { size, lines } = fitTitle(g, title, W * 0.8, Math.round(Math.min(W, H) * 0.078), 700);
  const lh = size * 1.22, cy = H * 0.47, top = cy - (lines.length - 1) * lh / 2;
  g.textBaseline = 'middle'; g.fillStyle = ink;
  g.font = `700 ${size}px ${FONT}`;
  lines.forEach((l, i) => revealLine(g, l, W / 2, top + i * lh, p0 - 0.45 - i * 0.2, { rise: 16 }));
  const below = top + (lines.length - 1) * lh + lh * 0.5;
  const lw = W * 0.07 * ease((p0 - 1.0) / 0.6);
  if (lw > 0) { g.fillStyle = soft; g.fillRect(W / 2 - lw / 2, below + size * 0.45, lw, Math.max(2, size * 0.03)); }
  const ds = Math.round(size * 0.36);
  g.fillStyle = soft; g.font = `500 ${ds}px ${FONT}`;
  revealLine(g, kstDate().replaceAll('-', '. '), W / 2, below + size * 0.45 + ds * 1.9, p0 - 1.15, { stagger: 0.02, rise: 8, spacing: ds * 0.18 });
  const bk = ease((p0 - 1.6) / 0.7);
  if (bk > 0) {
    g.globalAlpha = bk; g.fillStyle = soft; g.font = `700 ${Math.round(ds * 0.95)}px ${FONT}`; g.textAlign = 'center';
    g.fillText(spaced('BabyPick'), W / 2, H - Math.round(Math.min(W, H) * 0.12));
  }
  g.restore();
}
/** A caption that rises in (k 0→1) and sinks away (k 1→0). */
function caption(g, text, y, k, style, size = 40) {
  if (!text || k <= 0) return;
  g.save();
  g.globalAlpha *= k;
  g.font = `${style === 'film' ? 600 : 800} ${size}px ${FONT}`;
  const lines = wrapText(g, text, W - 170);
  const lh = size * 1.35, bh = lines.length * lh + 38;
  const yy = y + (1 - k) * 26;
  if (style === 'film') {
    g.fillStyle = '#fff'; g.textAlign = 'center'; g.textBaseline = 'middle';
    g.shadowColor = 'rgba(0,0,0,.6)'; g.shadowBlur = 12;
    lines.forEach((l, i) => g.fillText(l, W / 2, yy - (lines.length - 1) * lh / 2 + i * lh));
  } else {
    g.fillStyle = style === 'album' ? 'rgba(255,255,255,.92)' : 'rgba(18,24,22,.62)';
    rrect(g, 64, yy - bh / 2, W - 128, bh, bh / 2 > 44 ? 30 : bh / 2); g.fill();
    g.fillStyle = style === 'album' ? '#23302c' : '#fff'; g.textAlign = 'center'; g.textBaseline = 'middle';
    lines.forEach((l, i) => g.fillText(l, W / 2, yy - bh / 2 + 19 + lh * (i + 0.5)));
  }
  g.restore();
}
/** A small, soft copy of the picture for the 포근한 앨범 background (blurring every frame is too slow on phones). */
function softBack(src, sw, sh) {
  const c = h('canvas', { width: W / 6, height: H / 6 });
  const g = c.getContext('2d');
  const [cw, ch] = cover(sw, sh, c.width, c.height);
  if ('filter' in g) g.filter = 'blur(5px)';
  g.drawImage(src, (c.width - cw) / 2, (c.height - ch) / 2, cw, ch);
  return c;
}
/** One shot: the picture with its camera move at k (0..1); dx/sc/alpha come from the transition. */
function shot(g, s, k, style, { dx = 0, sc = 1, alpha = 1 } = {}) {
  const src = s.video || s.bmp;
  const sw = s.video ? s.video.videoWidth || W : s.bmp.width, sh = s.video ? s.video.videoHeight || H : s.bmp.height;
  const m = s.video ? { z: [1, 1], x: [0, 0], y: [0, 0], r: [0, 0] } : s.move;
  const e = ease(k);
  const z = lerp(m.z[0], m.z[1], e) * sc, x = lerp(m.x[0], m.x[1], e) * W + dx, y = lerp(m.y[0], m.y[1], e) * H, r = lerp(m.r[0], m.r[1], e) * Math.PI / 180;
  g.save(); g.globalAlpha = alpha;
  if (style === 'album') {
    if (s.back) g.drawImage(s.back, dx * 0.4, 0, W, H);
    g.fillStyle = 'rgba(255,250,245,.32)'; g.fillRect(0, 0, W, H);
    const [fw, fh] = contain(sw, sh, W * 0.866, H * 0.72);
    g.translate(W / 2 + x * 0.5, H / 2 - 50 + y * 0.5); g.rotate(r); g.scale(z * 0.94, z * 0.94);
    g.shadowColor = 'rgba(40,60,50,.28)'; g.shadowBlur = 40; g.shadowOffsetY = 16;
    g.fillStyle = '#fff'; rrect(g, -fw / 2 - 14, -fh / 2 - 14, fw + 28, fh + 28, 26); g.fill();
    g.shadowColor = 'transparent';
    g.save(); rrect(g, -fw / 2, -fh / 2, fw, fh, 16); g.clip(); g.drawImage(src, -fw / 2, -fh / 2, fw, fh); g.restore();
  } else {
    const [cw, ch] = cover(sw, sh, W, H);
    if (Math.min(W / cw, H / ch) >= 0.88) {
      g.translate(W / 2 + x, H / 2 + y); g.rotate(r); g.scale(z, z);
      g.drawImage(src, -cw / 2, -ch / 2, cw, ch);
    } else {
      // the shapes differ: the whole picture, over a blurred copy of itself (or dark, for film)
      if (style !== 'film' && s.back) { g.drawImage(s.back, dx, 0, W, H); g.fillStyle = 'rgba(255,250,245,.18)'; g.fillRect(0, 0, W, H); }
      const room = style === 'film' ? H - bar() * 2 : H;
      const [fw, fh] = contain(sw, sh, W, room);
      g.translate(W / 2 + x * 0.4, H / 2 + y * 0.4); g.rotate(r * 0.5); g.scale(Math.min(z, 1.04), Math.min(z, 1.04));
      g.drawImage(src, -fw / 2, -fh / 2, fw, fh);
    }
  }
  g.restore();
}
function makeSparks(n = 16) {
  return Array.from({ length: n }, (_, i) => ({ x: (i * 97) % W, y: (i * 233) % H, r: 3 + (i % 5) * 2.2, v: 14 + (i % 7) * 5, a: 0.1 + (i % 4) * 0.05, ph: i }));
}
function sparks(g, list, t) {
  g.save(); g.fillStyle = '#fff';
  for (const p of list) {
    const y = (p.y - p.v * t + H * 10) % (H + 40) - 20, x = p.x + Math.sin(t * 0.8 + p.ph) * 14;
    g.globalAlpha = p.a * (0.6 + 0.4 * Math.sin(t * 1.7 + p.ph));
    g.beginPath(); g.arc(x, y, p.r, 0, Math.PI * 2); g.fill();
  }
  g.restore();
}
let grainTile = null;
function filmLook(g, frameNo) {
  // vignette, a fine moving grain and the letterbox bars
  const v = g.createRadialGradient(W / 2, H / 2, H * 0.28, W / 2, H / 2, H * 0.72);
  v.addColorStop(0, 'rgba(0,0,0,0)'); v.addColorStop(1, 'rgba(0,0,0,.42)');
  g.fillStyle = v; g.fillRect(0, 0, W, H);
  if (!grainTile) {
    grainTile = h('canvas', { width: 128, height: 128 });
    const gg = grainTile.getContext('2d'), d = gg.createImageData(128, 128);
    for (let i = 0; i < d.data.length; i += 4) { const n = Math.random() * 255; d.data[i] = d.data[i + 1] = d.data[i + 2] = n; d.data[i + 3] = 22; }
    gg.putImageData(d, 0, 0);
  }
  const ox = (frameNo * 37) % 128, oy = (frameNo * 61) % 128;
  g.save(); g.translate(-ox, -oy); g.fillStyle = g.createPattern(grainTile, 'repeat'); g.fillRect(0, 0, W + 128, H + 128); g.restore();
  g.fillStyle = '#0b0b0c'; g.fillRect(0, 0, W, bar()); g.fillRect(0, H - bar(), W, bar());
}

/** Make the video. items: [{bmp}|{video}, caption]. voice: decoded AudioBuffers to lay over it. */
async function render({ items, title, voice, ac, onProgress, signal, live, style = 'full', withAudio = true, shape = 'auto' }) {
  [W, H] = FRAMES[frameFor(items.map((it) => (it.video ? [it.video.videoWidth, it.video.videoHeight] : [it.bmp.width, it.bmp.height])), shape)];
  // the canvas is shown while recording: iOS Safari only captures frames from a canvas that is on the page
  const c = h('canvas', { width: W, height: H, class: 'studio-live' + (W > H ? ' wide' : W === H ? ' square' : '') });
  clear(live).append(c);
  const g = c.getContext('2d');
  const segs = items.map((it, n) => ({
    ...it, dur: it.video ? Math.min(it.video.duration || 5, 8) : PHOTO_S,
    move: MOVES[n % MOVES.length], tr: TRANSITIONS[n % TRANSITIONS.length],
    back: style !== 'film' ? softBack(it.video || it.bmp, it.video ? it.video.videoWidth || W : it.bmp.width, it.video ? it.video.videoHeight || H : it.bmp.height) : null,
  }));
  if (title && segs[0].dur < TITLE_S + 1.4) segs[0].dur = TITLE_S + 1.4;
  let total = segs.reduce((a, s) => a + s.dur, 0) + END_S;
  const voiceStart = 0.5, gap = 0.25;
  const voiceLen = voice.reduce((a, b) => a + b.duration + gap, 0);
  if (voiceStart + voiceLen + 0.5 > total) { const extra = voiceStart + voiceLen + 0.5 - total; segs[segs.length - 1].dur += extra; total += extra; }
  const starts = []; segs.reduce((t, s) => { starts.push(t); return t + s.dur; }, 0);
  const endAt = total - END_S;
  const dots = makeSparks();
  const capY = style === 'film' ? H - bar() / 2 : H - Math.round(H * 0.133);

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
  const rec = new MediaRecorder(stream, { ...(mime ? { mimeType: mime } : {}), videoBitsPerSecond: 3_000_000 });
  const chunks = [];
  rec.ondataavailable = (e) => e.data.size && chunks.push(e.data);
  const done = new Promise((res) => { rec.onstop = res; });

  let frameNo = 0;
  const frame = (t) => {
    frameNo++;
    g.fillStyle = style === 'film' ? '#0b0b0c' : '#fff8f1'; g.fillRect(0, 0, W, H);
    const ix = t >= endAt ? segs.length - 1 : Math.max(0, starts.findLastIndex((s0) => t >= s0));
    const s = segs[ix], into = t - starts[ix];
    const kOf = (j, tt) => Math.min(1.15, Math.max(0, (tt - starts[j]) / (segs[j].dur + TR_S)));
    if (ix > 0 && into < TR_S) {
      // the change between two shots: the last one keeps moving underneath
      const p = ease(into / TR_S), prev = ix - 1;
      if (s.tr === 'slide') {
        shot(g, segs[prev], kOf(prev, t), style, { dx: -p * W * 0.6 });
        shot(g, s, kOf(ix, t), style, { dx: (1 - p) * W });
      } else if (s.tr === 'zoom') {
        shot(g, segs[prev], kOf(prev, t), style, { sc: 1 + p * 0.25, alpha: 1 });
        shot(g, s, kOf(ix, t), style, { sc: 1.18 - 0.18 * p, alpha: p });
      } else {
        shot(g, segs[prev], kOf(prev, t), style);
        shot(g, s, kOf(ix, t), style, { alpha: p });
      }
    } else {
      shot(g, s, kOf(ix, t), style);
    }
    if (style !== 'film') sparks(g, dots, t); else filmLook(g, frameNo);
    // the caption of the photo on screen, and only while it is on screen
    if (t < endAt) {
      const next = ix < segs.length - 1 ? starts[ix + 1] : endAt;
      const inK = ix === 0 && title ? ease((into - TITLE_S - 0.1) / 0.45) : ease((into - TR_S * 0.7) / 0.45);
      const outK = ease((next - t) / 0.35);
      caption(g, s.caption, capY, Math.min(inK, outK), style, 40);
      if (ix === 0 && title) openingTitle(g, title, t);
    } else {
      closingCard(g, segs[segs.length - 1], title || S.baby.name, t - endAt, style);
    }
    aiMark(g, style);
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

/** One AI clip with "Prototie AI generated" drawn on it, recorded on the phone (as long as the clip plays). */
export async function withMark(url, onProgress = () => {}) {
  const v = await videoEl(url);
  const keep = [W, H];
  [W, H] = [v.videoWidth || 720, v.videoHeight || 1280];
  const c = h('canvas', { width: W, height: H, style: { position: 'fixed', left: '-9999px', top: '0', width: '2px', height: '2px' } });
  document.body.append(c);
  const g = c.getContext('2d');
  const stream = c.captureStream(FPS), vtrack = stream.getVideoTracks()[0];
  const mime = pickMime();
  const rec = new MediaRecorder(stream, { ...(mime ? { mimeType: mime } : {}), videoBitsPerSecond: 4_000_000 });
  const chunks = []; rec.ondataavailable = (e) => e.data.size && chunks.push(e.data);
  const done = new Promise((res) => { rec.onstop = res; });
  const draw = () => { g.drawImage(v, 0, 0, W, H); aiMark(g, 'full'); vtrack.requestFrame?.(); };
  try {
    draw(); rec.start(); v.currentTime = 0; await v.play();
    let hidden = false;
    await new Promise((res) => {
      const step = () => {
        if (document.hidden) { hidden = true; return res(); }
        draw(); onProgress(Math.min(1, v.currentTime / (v.duration || 5)));
        if (v.ended || v.currentTime >= (v.duration || 5) - 0.02) return res();
        setTimeout(step, 1000 / FPS);
      };
      step();
    });
    rec.stop(); await done;
    if (hidden) throw new Error('화면이 꺼지거나 다른 앱으로 넘어가서 멈췄어요. 이 화면을 켜 두세요.');
    const type = (rec.mimeType || mime || 'video/webm').split(';')[0];
    return new Blob(chunks, { type });
  } finally {
    v.pause(); stream.getTracks().forEach((tr) => tr.stop()); c.remove(); [W, H] = keep;
  }
}
/** The file to save or send for one clip: the service's file as it is if it already carries its mark, else with ours. */
async function clipFile(j, name) {
  if (j.provider_mark !== false) return new File([await (await fetch(j.video)).blob()], name, { type: 'video/mp4' });
  const blob = await withWait('영상에 표시를 넣는 중', () => withMark(j.video), { sub: '영상 길이만큼 걸려요. 이 화면을 켜 두세요.' });
  const ext = blob.type.includes('mp4') ? 'mp4' : 'webm';
  return new File([blob], name.replace(/\.mp4$/, '.' + ext), { type: blob.type });
}
function saveFile(file) {
  const u = URL.createObjectURL(file), a = h('a', { href: u, download: file.name });
  document.body.append(a); a.click(); a.remove(); setTimeout(() => URL.revokeObjectURL(u), 60_000);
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

/** Before/after: the new picture over the old one, cut where the parent drags. */
function compare(before, after) {
  const top = h('img', { src: after, alt: '만든 이미지', class: 'cmp-after', draggable: false });
  const base = h('img', { src: before, alt: '원래 사진', class: 'cmp-before', draggable: false });
  const bar = h('i', { class: 'cmp-bar' }, h('b'));
  const tagL = h('span', { class: 'cmp-tag l' }, '원래'), tagR = h('span', { class: 'cmp-tag r' }, 'AI');
  const box = h('div', { class: 'cmp', role: 'slider', 'aria-label': '원래 사진과 비교', 'aria-valuemin': '0', 'aria-valuemax': '100', tabindex: '0' }, base, top, bar, tagL, tagR);
  const set = (p) => { p = Math.max(0, Math.min(100, p)); top.style.clipPath = `inset(0 0 0 ${p}%)`; bar.style.left = `${p}%`; box.setAttribute('aria-valuenow', String(Math.round(p))); };
  const at = (e) => { const r = box.getBoundingClientRect(); set(((e.touches?.[0] || e).clientX - r.left) / r.width * 100); };
  let drag = false;
  box.addEventListener('pointerdown', (e) => { drag = true; box.setPointerCapture?.(e.pointerId); at(e); });
  box.addEventListener('pointermove', (e) => { if (drag) at(e); });
  box.addEventListener('pointerup', () => { drag = false; });
  box.addEventListener('keydown', (e) => { const v = Number(box.getAttribute('aria-valuenow')); if (e.key === 'ArrowLeft') set(v - 5); if (e.key === 'ArrowRight') set(v + 5); });
  top.onload = () => { if (top.naturalWidth) box.style.aspectRatio = `${top.naturalWidth} / ${top.naturalHeight}`; };
  // a short sweep so the parent sees it can be dragged
  set(100);
  setTimeout(() => { box.classList.add('sweep'); set(50); setTimeout(() => box.classList.remove('sweep'), 900); }, 350);
  return box;
}

async function imageDims(file) {
  try { const b = await createImageBitmap(file); const d = { w: b.width, h: b.height }; b.close?.(); return d; } catch { return { w: 0, h: 0 }; }
}

export async function studio(el, route) {
  if (needBaby(el)) return;
  const b = S.baby;
  const st = { tab: route?.parts?.[1] === 'image' ? 'image' : 'video', vtab: 'free', info: null, abort: null, poll: null, url: null };
  const body = h('div', { class: 'studio-body' });

  // ---- 한 편으로 완성하기: AI clips (one or several) joined on the phone, with a title, captions, mood and the child's voice
  function joinSheet(clips) {
    const items = clips.map((j) => ({ url: j.video, thumb: j.photo, caption: '' }));
    let style = clips[0]?.style || 'full', shape = 'auto', url = null;
    sheet(clips.length > 1 ? `영상 ${clips.length}개를 한 편으로` : '자막·목소리 넣기', (close) => {
      const titleIn = h('input', { type: 'text', maxlength: 30, placeholder: `예: ${b.name}의 첫 봄나들이`, 'aria-label': '영상 제목' });
      const sayIn = h('input', { type: 'text', maxlength: 100, placeholder: '예: 엄마 사랑해 (비우면 목소리 없이)', 'aria-label': '아이 목소리로 넣을 말' });
      const sayNote = h('div');
      const prog = h('div', { class: 'studio-prog', hidden: true }, h('i'));
      const live = h('div', { class: 'studio-live-box' });
      const out = h('div');
      const list = h('div', { class: 'studio-grid' });
      const styleBox = h('div', { class: 'studio-styles', role: 'radiogroup', 'aria-label': '영상 분위기' });
      const drawStyles = () => clear(styleBox).append(...STYLES.map(([k, l]) => h('button', {
        type: 'button', role: 'radio', 'aria-checked': String(style === k), class: 'studio-style ' + k + (style === k ? ' on' : ''),
        onclick: () => { style = k; drawStyles(); },
      }, h('i'), h('span', null, l))));
      const drawList = () => clear(list).append(...items.map((it, n) => h('div', { class: 'studio-item' },
        h('img', { src: it.thumb, alt: '' }),
        h('span', { class: 'chip' }, `${n + 1}`),
        h('input', { type: 'text', maxlength: 40, value: it.caption, placeholder: '이 장면의 한 줄', 'aria-label': `${n + 1}번째 글귀`, oninput: (e) => { it.caption = e.target.value; } }),
        items.length > 1 ? h('div', { class: 'row' },
          n > 0 ? h('button', { class: 'btn small ghost', 'aria-label': '앞으로', onclick: () => { [items[n - 1], items[n]] = [items[n], items[n - 1]]; drawList(); } }, '◀') : null,
          h('button', { class: 'btn small ghost', onclick: () => { items.splice(n, 1); drawList(); } }, '빼기')) : null)));
      const shapeBox = h('div', { class: 'studio-chips', role: 'radiogroup', 'aria-label': '화면 모양' });
      const drawShapes = () => clear(shapeBox).append(...SHAPES.map(([k, l]) => h('button', {
        type: 'button', role: 'radio', 'aria-checked': String(shape === k), class: 'chip' + (shape === k ? ' on' : ''),
        onclick: () => { shape = k; drawShapes(); },
      }, l)));
      drawStyles(); drawShapes(); drawList();
      const voiceBuffers = async (ac) => {
        const text = sayIn.value.trim();
        clear(sayNote);
        if (!text) return [];
        const r = await api('/api/voice/say', { body: { baby_id: b.id, text } });
        if (r.missing.length) sayNote.append(h('p', { class: 'muted', style: { fontSize: '13px', margin: '6px 0 0' } }, `‘${r.missing.join('’, ‘')}’ 말은 녹음이 없어 빼고 넣었어요.`));
        const bufs = [];
        for (const p of r.parts) {
          if (!p.clip) continue;
          try { bufs.push(await ac.decodeAudioData(await (await fetch(p.clip.url)).arrayBuffer())); } catch { toast('이 휴대폰에서 열지 못한 녹음이 있어 뺐어요.', true); }
        }
        return bufs;
      };
      const showResult = (blob) => {
        if (url) URL.revokeObjectURL(url);
        url = st.url = URL.createObjectURL(blob);
        const ext = blob.type.includes('mp4') ? 'mp4' : 'webm';
        const name = `${b.name}-${kstDate()}.${ext}`;
        const file = new File([blob], name, { type: blob.type });
        clear(out).append(h('div', { class: 'card studio-result', style: { marginTop: '12px' } },
          h('video', { class: 'studio-video', src: url, controls: true, playsinline: true, autoplay: true, muted: true }),
          h('button', { type: 'button', class: 'btn block', style: { marginTop: '10px' }, onclick: () => openViewer(url, { title: titleIn.value.trim() || `${b.name} 영상`, name }) }, '크게 보기'),
          h('div', { class: 'row', style: { gap: '8px', marginTop: '8px' } },
            h('a', { class: 'btn primary grow', href: url, download: name }, '휴대폰에 저장'),
            navigator.canShare?.({ files: [file] }) ? h('button', { class: 'btn grow', onclick: () => navigator.share({ files: [file], title: titleIn.value.trim() || `${b.name} 영상` }).catch(() => {}) }, '공유하기') : null),
          ext === 'webm' ? h('p', { class: 'muted', style: { fontSize: '12px', margin: '8px 0 0' } }, '이 휴대폰은 WebM 형식으로 저장돼요. 아이폰에서는 재생되지 않을 수 있어요.') : null));
        out.scrollIntoView({ behavior: 'smooth', block: 'start' });
      };
      const makeBtn = h('button', { class: 'btn primary block studio-cta', onclick: async (e) => {
        if (st.abort) { st.abort.abort(); return; }
        if (!items.length) return toast('영상을 한 개 이상 남겨 주세요.', true);
        if (!window.MediaRecorder || !HTMLCanvasElement.prototype.captureStream) return toast('이 브라우저에서는 영상을 만들 수 없어요. 최신 크롬이나 사파리에서 열어 주세요.', true);
        const ac = new (window.AudioContext || window.webkitAudioContext)(); // created on the tap so it may play
        ac.resume?.();
        st.abort = new AbortController();
        const btn = e.currentTarget;
        clear(btn).append('그만 만들기');
        prog.hidden = false; prog.firstChild.style.width = '0%';
        clear(out).append(h('p', { class: 'muted', style: { fontSize: '13px' } }, '완성하는 동안 이 화면을 켜 두세요. 영상 길이만큼 걸려요.'));
        try {
          const voice = await voiceBuffers(ac);
          const its = [];
          for (const it of items) its.push({ video: await videoEl(it.url), caption: it.caption });
          const opts = { items: its, title: titleIn.value.trim(), voice, ac, live, style, shape, signal: st.abort.signal, onProgress: (p) => { prog.firstChild.style.width = `${Math.round(p * 100)}%`; } };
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
          st.abort = null; ac.close?.(); prog.hidden = true; clear(btn).append(icon('play'), ' 한 편으로 완성하기');
        }
      } }, icon('play'), ' 한 편으로 완성하기');
      return h('div', null,
        h('p', { class: 'studio-lead' }, `${items.length > 1 ? 'AI 영상들을 순서대로 이어 붙이고' : 'AI 영상에'} 제목과 장면마다 한 줄 글귀, ${b.name} 목소리를 넣어요. 휴대폰 안에서 만들어서 크레딧이 들지 않아요.`),
        list,
        h('div', { class: 'studio-sec' }, h('b', null, '분위기'), styleBox),
        h('div', { class: 'studio-sec' }, h('b', null, '화면 모양'), shapeBox,
          h('small', { class: 'muted', style: { display: 'block', marginTop: '6px' } }, '사진에 맞춤은 영상의 모양을 따라가요. 모양이 다른 장면도 잘리지 않고 전체가 보여요.')),
        h('div', { class: 'card', style: { marginTop: '12px' } },
          h('label', { class: 'field' }, h('span', null, '영상 제목 (처음에 크게 나와요)'), titleIn),
          h('label', { class: 'field' }, h('span', null, `${b.name} 목소리로 넣을 말`), sayIn,
            h('small', { class: 'muted' }, h('a', { href: '#voice', onclick: () => close() }, '아이와 대화하기'), '의 목소리 모음에 녹음해 둔 말만 넣을 수 있어요.')),
          sayNote),
        h('div', { style: { marginTop: '12px' } }, makeBtn, prog, live),
        out);
    });
  }

  // ---- AI 영상 (무료 · 크레딧): one or more photos, a template or the parent's own words -----------------------
  const jobsBox = h('div', { class: 'list' });
  const paidBox = h('div');
  const vid = { photos: [], mode: 'template', tpl: 'smile', prompt: '', agreed: false, secs: 5 };
  const V_EXAMPLES = ['비눗방울이 날아다니고 아기가 신기하게 바라봐요', '꽃잎이 흩날리는 공원에서 방긋 웃어요', '카메라를 보고 손을 흔들어요', '엄마 품에서 살며시 잠들어요', '눈 내리는 창가에서 두리번거려요'];

  function clipThumb(j) {
    if (j.status !== 'done') return h('img', { class: 'studio-thumb', src: j.photo, alt: '' });
    // the whole picture is the button: a tap opens it big (tiny native controls were too hard to hit)
    return h('button', { type: 'button', class: 'studio-play', 'aria-label': '영상 크게 보기', onclick: () => openViewer(j.video, { title: j.motion_label || 'AI 영상', onSave: async () => saveFile(await clipFile(j, `${b.name}-${j.motion}.mp4`)), onShare: st.info?.paid?.helper ? null : () => shareSheet(j, drawJobs) }) },
      h('video', { class: 'studio-video small', src: j.video + '#t=0.5', muted: true, playsinline: true, preload: 'metadata' }),
      h('span', { class: 'studio-play-i' }, '▶'), j.secs ? h('span', { class: 'studio-secs' }, `${j.secs}초`) : null);
  }
  async function removeJobs(list, ask) {
    if (ask && !(await confirmSheet('영상 삭제', `${list.length > 1 ? `영상 ${list.length}개를` : '이 영상을'} 지울까요? 지우면 되돌릴 수 없어요. 쓴 크레딧은 돌아오지 않아요.`, '삭제', true))) return;
    for (const j of list) await api('/api/studio/jobs/' + j.id, { method: 'DELETE' });
    const ids = new Set(list.map((j) => j.id));
    st.info.jobs = st.info.jobs.filter((x) => !ids.has(x.id)); drawJobs(); toast('삭제했어요.');
  }
  function jobRow(j) {
    return h('div', { class: 'card studio-job' }, clipThumb(j),
      h('div', { class: 'x' },
        h('b', null, j.motion_label || 'AI 영상', ' ', h('span', { class: 'studio-tier' + (j.label === 'free' ? '' : ' hd') }, j.label === 'free' ? '무료' : '크레딧')),
        h('small', { class: 'muted' }, j.status === 'running' ? '만드는 중이에요 · 보통 1~3분' : j.status === 'failed' ? (j.error || '만들지 못했어요.') : `${ago(j.created_at)} · AI로 만든 영상`),
        h('div', { class: 'row wrap', style: { gap: '6px', marginTop: '6px' } },
          j.status === 'done' ? h('button', { class: 'btn small', onclick: busy(async () => saveFile(await clipFile(j, `${b.name}-${j.motion}.mp4`))) }, '저장') : null,
          j.status === 'done' && !st.info?.paid?.helper ? h('button', { class: 'btn small' + (j.share ? ' primary' : ''), onclick: () => shareSheet(j, drawJobs) }, j.share ? '공유 중' : '공유') : null,
          j.status === 'done' ? h('button', { class: 'btn small', onclick: () => joinSheet([j]) }, '자막·목소리 넣기') : null,
          j.status !== 'running' ? h('button', { class: 'btn small ghost', onclick: busy(() => removeJobs([j], j.status === 'done')) }, '삭제') : null)));
  }
  function groupCard(list) {
    if (list.length === 1) return jobRow(list[0]);
    const done = list.filter((j) => j.status === 'done'), running = list.filter((j) => j.status === 'running').length, failed = list.length - done.length - running;
    const j0 = list[0];
    return h('div', { class: 'card studio-group' },
      h('div', { class: 'row between' },
        h('b', null, j0.motion_label || 'AI 영상', ' ', h('span', { class: 'studio-tier' + (j0.label === 'free' ? '' : ' hd') }, j0.label === 'free' ? '무료' : '크레딧')),
        h('small', { class: 'muted' }, running ? `${done.length}/${list.length} 완성 · 만드는 중` : `${ago(j0.created_at)} · 사진 ${list.length}장`)),
      h('div', { class: 'studio-strip' }, ...list.map((j, n) => h('div', { class: 'studio-clip ' + j.status },
        clipThumb(j), h('span', null, j.status === 'running' ? `${n + 1} · 만드는 중` : j.status === 'failed' ? `${n + 1} · 실패` : `${n + 1}`)))),
      failed ? h('small', { class: 'muted', style: { display: 'block', marginTop: '6px' } }, `${failed}장은 만들지 못했어요.${j0.label === 'free' ? '' : ' 그 크레딧은 돌려드렸어요.'} 나머지로 완성할 수 있어요.`) : null,
      h('div', { class: 'row wrap', style: { gap: '6px', marginTop: '10px' } },
        done.length && !running ? h('button', { class: 'btn small primary', onclick: () => joinSheet(done) }, `${done.length}개를 한 편으로 완성하기`) : null,
        running ? h('small', { class: 'muted' }, '다 만들어지면 한 편으로 이어 붙일 수 있어요. 이 화면을 떠나도 계속 만들어요.') : null,
        !running ? h('button', { class: 'btn small ghost', onclick: busy(() => removeJobs(list, done.length > 0)) }, '모두 삭제') : null));
  }
  function drawJobs() {
    const jobs = (st.info?.jobs || []).filter((j) => j.kind !== 'image');
    const groups = [];
    const at = {};
    for (const j of jobs) {
      const k = j.grp || j.id;
      if (!(k in at)) { at[k] = groups.length; groups.push([]); }
      groups[at[k]].push(j);
    }
    groups.forEach((g) => g.sort((a, c) => (a.seq || 0) - (c.seq || 0)));
    clear(jobsBox).append(...(groups.length ? groups.map(groupCard) : [h('div', { class: 'empty' }, '아직 만든 영상이 없어요.')]));
    clearInterval(st.poll); st.poll = null;
    if (jobs.some((j) => j.status === 'running')) st.poll = setInterval(pollJobs, 6000);
  }
  async function pollJobs() {
    if (document.hidden) return;
    let changed = false, failed = false;
    for (const j of st.info.jobs.filter((x) => x.status === 'running' && x.kind !== 'image')) {
      try {
        const r = await api('/api/studio/jobs/' + j.id);
        if (r.job.status !== 'running') { Object.assign(j, r.job); changed = true; if (j.status === 'failed') failed = true; }
      } catch { /* try again next tick */ }
    }
    if (!changed) return;
    if (failed) return reloadInfo(); // credits and the free quota come back: read them again
    drawJobs();
    if (!st.info.jobs.some((x) => x.status === 'running' && x.kind !== 'image')) toast('AI 영상이 완성됐어요.');
  }
  const wallet = (cost) => {
    const p = st.info.paid, has = p.balance >= cost;
    if (S.me && typeof p.balance === 'number' && S.me.credits !== p.balance) emit('credits', p.balance); // keep the top bar in step
    return h('div', { class: 'studio-wallet' },
      h('div', null, h('small', null, '우리 가족 크레딧'), h('b', { class: 'num' }, p.balance.toLocaleString('ko-KR'))),
      h('a', { class: 'btn small' + (has ? '' : ' primary'), href: '#credits' }, p.pay ? (has ? '충전하기' : '충전하고 만들기') : '크레딧 보기'));
  };

  // the service refused our key: say so before anyone picks photos (no credits are taken meanwhile)
  const downCard = () => h('div', { class: 'card' }, h('b', null, '잠시 점검 중이에요'), h('p', { class: 'muted', style: { margin: '6px 0 0' } }, 'AI 영상·이미지 서비스를 점검하고 있어요. 곧 다시 열어요. 그동안 크레딧은 쓰이지 않아요.'));
  const nextFree = (t) => {
    if (!t) return '내일';
    const d = new Date(t), hh = d.getHours(), mm = String(d.getMinutes()).padStart(2, '0');
    return `${d.getDate() !== new Date().getDate() ? '내일 ' : ''}${hh < 12 ? '오전' : '오후'} ${hh % 12 || 12}:${mm}`;
  };
  function drawPaid() {
    if (!st.info) return;
    const p = st.info.paid, fr = st.info.free || { enabled: false, left: 0, per_day: 1 };
    const free = st.vtab === 'free';
    const max = (st.info.max_photos || {})[free ? 'free' : 'paid'] || (free ? 3 : 5);
    if (vid.photos.length > max) { vid.photos = vid.photos.slice(0, max); toast(`${free ? '무료 영상' : '크레딧 영상'}은 사진 ${max}장까지예요. 앞의 ${max}장만 남겼어요.`); }
    const lengths = p.lengths?.length ? p.lengths : [{ secs: 5, cost: p.cost ?? 150 }];
    if (!lengths.some((l) => l.secs === vid.secs)) vid.secs = lengths[0].secs;
    const secs = free ? 5 : vid.secs;
    const n = Math.max(1, vid.photos.length), cost = free ? 0 : lengths.find((l) => l.secs === secs).cost, total = cost * n;
    const head = free
      ? h('p', { class: 'studio-lead' }, `${b.name} 사진을 AI가 5초 영상으로 움직여요. 여러 장을 고르면 장마다 5초씩 만들어 한 편으로 이어 붙일 수 있어요. 하루 한 번, 사진 ${max}장까지 무료예요.`)
      : h('p', { class: 'studio-lead' }, `무료보다 한 단계 위 모델로 더 선명하게(720p), 움직임도 더 자연스럽게 만들어요. 길이는 5초·8초·12초 중에 고르고, 길수록 크레딧이 더 들어요(사진 최대 ${max}장). 만들지 못한 장은 돌려드려요.`);
    if (st.info.down) { clear(paidBox).append(head, downCard()); return; }
    const enabled = free ? fr.enabled : p.enabled;
    if (!enabled) { clear(paidBox).append(head, h('div', { class: 'card' }, h('b', null, '준비 중이에요'), h('p', { class: 'muted', style: { margin: '6px 0 0' } }, '곧 열어요.'))); return; }
    if (p.helper) { clear(paidBox).append(head, h('div', { class: 'card muted' }, 'AI 영상은 가족(보호자)만 만들 수 있어요. 만든 영상은 아래에서 볼 수 있어요.')); return; }
    const has = free ? fr.left > 0 : p.balance >= total;
    const quota = h('div', { class: 'studio-wallet' },
      h('div', null, h('small', null, '오늘 남은 무료 영상'), h('b', { class: 'num' }, `${fr.left} / ${fr.per_day}`)),
      fr.left > 0 ? h('small', { class: 'muted' }, `기본 화질(480p) · 사진 ${max}장까지`) : h('small', { class: 'muted' }, `${nextFree(fr.next_at)}부터 다시 무료`));
    if (free && !has) {
      clear(paidBox).append(head, quota, h('div', { class: 'card studio-upsell' },
        h('b', null, '오늘 무료 영상을 만들었어요'),
        h('p', { class: 'muted' }, `${nextFree(fr.next_at)}부터 다시 무료로 만들 수 있어요. 지금 더 만들고 싶다면 크레딧 영상으로 만들어 보세요.`),
        h('button', { class: 'btn small primary', onclick: () => setVTab('paid') }, '크레딧 영상 보기')));
      return;
    }
    // 1. photos
    const photos = h('div', { class: 'studio-refs vids' },
      ...vid.photos.map((ph, i) => h('div', { class: 'studio-ref' }, h('img', { src: ph.thumb, alt: `${i + 1}번째 사진` }), h('span', { class: 'n' }, String(i + 1)),
        h('button', { type: 'button', 'aria-label': `${i + 1}번째 사진 빼기`, onclick: () => { vid.photos.splice(i, 1); drawPaid(); } }, '×'))),
      vid.photos.length < max ? h('button', { type: 'button', class: 'studio-ref add' + (vid.photos.length ? '' : ' first'), onclick: busy(async () => {
        const files = (await pickMany('image/*', true)).slice(0, max - vid.photos.length);
        for (const f of files) {
          const up = await uploadImage(f, 'image', 1280);
          vid.photos.push({ id: up.id, thumb: URL.createObjectURL(f) });
        }
        drawPaid();
      }) }, icon('plus'), vid.photos.length ? null : h('span', null, '사진 고르기')) : null);
    // 2. template or own words
    const modeSeg = h('div', { class: 'studio-modes', role: 'tablist' }, ...[['template', '템플릿', '골라서 바로 만들기'], ['prompt', '직접 적기', '원하는 장면을 글로']].map(([k, l, s2]) => h('button', {
      type: 'button', role: 'tab', 'aria-selected': String(vid.mode === k), class: vid.mode === k ? 'on' : '', onclick: () => { vid.mode = k; drawPaid(); },
    }, h('b', null, l), h('small', null, s2))));
    let modeBody;
    if (vid.mode === 'template') {
      modeBody = h('div', { class: 'studio-themes' }, ...(st.info.templates || []).map((t) => h('button', {
        type: 'button', class: 'studio-theme' + (vid.tpl === t.key ? ' on' : ''), 'aria-pressed': String(vid.tpl === t.key), onclick: () => { vid.tpl = t.key; drawPaid(); },
      }, h('b', null, t.label), h('small', null, t.hint))));
    } else {
      const count = h('small', { class: 'muted' }, `${vid.prompt.length}/200`);
      const ta = h('textarea', { rows: 3, maxlength: 200, placeholder: '예: 비눗방울이 날아다니고 아기가 신기하게 바라봐요', oninput: (e) => { vid.prompt = e.target.value; count.textContent = `${e.target.value.length}/200`; } });
      ta.value = vid.prompt;
      modeBody = h('div', null,
        h('label', { class: 'field' }, h('span', null, '어떤 영상으로 만들까요'), ta, count),
        h('div', { class: 'studio-chips' }, ...V_EXAMPLES.map((x) => h('button', { type: 'button', class: 'chip', onclick: () => { vid.prompt = x; drawPaid(); } }, x))),
        h('p', { class: 'muted', style: { fontSize: '12px', margin: '8px 0 0' } }, '얼굴은 사진 그대로 두고, 적은 대로 움직임과 배경을 만들어요. 사진이 여러 장이면 장마다 같은 장면으로 만들어요.'));
    }
    const consent = h('input', { type: 'checkbox', id: 'studio-consent', onchange: (e) => { vid.agreed = e.target.checked; } });
    consent.checked = vid.agreed;
    const label = free
      ? `무료로 영상 만들기${vid.photos.length > 1 ? ` · ${vid.photos.length}장` : ''}`
      : has ? `${total.toLocaleString('ko-KR')} 크레딧으로 만들기${vid.photos.length > 1 ? ` · ${vid.photos.length}장` : ''}` : '크레딧을 충전해 주세요';
    clear(paidBox).append(head, free ? quota : wallet(total), h('div', { class: 'card studio-maker', style: { marginTop: '12px' } },
      h('div', { class: 'studio-step' }, h('i', null, '1'), h('b', null, `사진 (${vid.photos.length}/${max})`)),
      h('p', { class: 'muted', style: { fontSize: '12.5px', margin: '0 0 8px' } }, '얼굴이 잘 보이는 사진일수록 자연스러워요. 고른 순서대로 이어져요.'),
      photos,
      h('div', { class: 'studio-step' }, h('i', null, '2'), h('b', null, '어떻게 만들까요')), modeSeg, h('div', { class: 'studio-mode-body' }, modeBody),
      free ? null : h('div', { class: 'studio-step' }, h('i', null, '3'), h('b', null, '영상 길이')),
      free ? null : h('div', { class: 'studio-lengths', role: 'radiogroup', 'aria-label': '영상 길이' }, ...lengths.map((l) => h('button', {
        type: 'button', role: 'radio', 'aria-checked': String(secs === l.secs), class: 'studio-len' + (secs === l.secs ? ' on' : ''), onclick: () => { vid.secs = l.secs; drawPaid(); },
      }, h('b', null, `${l.secs}초`), h('small', null, `${l.cost.toLocaleString('ko-KR')} 크레딧`)))),
      free ? null : h('p', { class: 'muted', style: { fontSize: '12px', margin: '6px 0 0' } }, vid.photos.length > 1 ? `사진마다 ${secs}초씩, 한 편으로 이으면 약 ${secs * vid.photos.length}초예요.` : '사진 한 장당 길이예요. 여러 장이면 이어 붙여 더 긴 영상이 돼요.'),
      h('label', { class: 'studio-consent', for: 'studio-consent' }, consent,
        h('span', null, '영상을 만들기 위해 고른 사진을 외부 영상 서비스(BytePlus Seedance, 싱가포르)로 보내는 데 보호자로서 동의해요. 다른 사람이 나온 사진은 그 사람도 동의한 사진만 써 주세요. 만든 영상에는 AI로 만든 영상이라는 표시가 들어가요.')),
      h('button', { class: 'btn primary block studio-cta', onclick: busy(async () => {
        if (!free && !has) { location.hash = '#credits'; throw new Error(`크레딧이 부족해요. ${secs}초 영상 ${n}개면 ${total} 크레딧이 필요해요.`); }
        if (!vid.photos.length) throw new Error('사진을 한 장 이상 골라 주세요.');
        if (vid.mode === 'prompt' && vid.prompt.trim().length < 2) throw new Error('어떤 영상으로 만들지 적어 주세요.');
        if (!consent.checked) throw new Error('사진을 보내는 데 동의해 주세요.');
        let r;
        try {
          r = await withWait('영상 만들기를 시작하는 중', async () => api('/api/studio/jobs', { body: {
            baby_id: b.id, photo_ids: vid.photos.map((x) => x.id), mode: vid.mode, template: vid.tpl, prompt: vid.mode === 'prompt' ? vid.prompt.trim() : '', consent: true, tier: free ? 'free' : 'paid', secs,
          } }), { sub: vid.photos.length > 1 ? `사진 ${vid.photos.length}장을 차례로 보내고 있어요.` : '사진을 보내고 있어요.' });
        } catch (e) { if (e.status === 429 || e.status === 402) await reloadInfo(); throw e; }
        if (!r) return;
        st.info.jobs.unshift(...r.jobs);
        if (free) { fr.left = Math.max(0, fr.left - 1); if (!fr.left) fr.next_at = Date.now() + 86400000; } else p.balance -= cost * r.jobs.length;
        if (r.skipped) toast(r.skipped, true);
        vid.photos = []; vid.agreed = false; drawPaid(); drawJobs();
        toast(r.jobs.length > 1 ? `${r.jobs.length}개 영상을 만들기 시작했어요. 다 되면 한 편으로 이어 붙일 수 있어요.` : '만들기 시작했어요. 보통 1~2분 걸리고, 이 화면을 떠나도 계속 만들어요.');
        jobsBox.scrollIntoView({ behavior: 'smooth', block: 'start' });
      }) }, label)));
  }

  const paidView = () => h('div', null, paidBox, h('div', { class: 'sec-h' }, h('h3', null, '만든 영상')), jobsBox,
    h('p', { class: 'muted', style: { fontSize: '12px', marginTop: '12px' } }, '만든 영상은 가족 공간에만 암호화해 저장돼요. 사진을 보낸 뒤에는 영상 서비스의 정책에 따라 처리돼요.'));

  // ---- AI 이미지 (credits) ---------------------------------------------------------------------
  const img = { mode: 'theme', photo: null, refs: [], theme: 'hanbok', who: 'grandma', pose: 'beside', prompt: '', extra: '', agreed: false, last: null };
  const imgBox = h('div');
  const galBox = h('div');
  const EXAMPLES = ['배경을 눈 내리는 겨울 숲으로 바꿔 줘', '생일 고깔모자를 씌워 줘', '햇살 가득한 창가로 옮겨 줘', '엄마 아빠랑 커플 옷을 입혀 줘', '꽃 왕관을 씌워 줘'];

  async function pickPhoto(max = 1) {
    const files = (await pickMany('image/*', max > 1)).slice(0, max);
    const out2 = [];
    for (const f of files) {
      const [up, d] = await Promise.all([uploadImage(f, 'image', 1600), imageDims(f)]);
      out2.push({ id: up.id, thumb: URL.createObjectURL(f), w: d.w, h: d.h });
    }
    return out2;
  }

  function drawImage() {
    if (!st.info) return;
    const p = st.info.paid, cost = p.image_cost ?? 30;
    const lead = h('p', { class: 'studio-lead' }, `사진 한 장을 테마로 꾸미거나, 말로 바꾸거나, 사진에 없는 가족을 함께 넣어요. 한 장에 ${cost} 크레딧, 만들지 못하면 돌려드려요.`);
    if (st.info.down) { clear(imgBox).append(lead, downCard()); return; }
    if (!p.enabled) { clear(imgBox).append(lead, h('div', { class: 'card' }, h('b', null, '준비 중이에요'), h('p', { class: 'muted', style: { margin: '6px 0 0' } }, '곧 열어요.'))); return; }
    if (p.helper) { clear(imgBox).append(lead, h('div', { class: 'card muted' }, 'AI 이미지는 가족(보호자)만 만들 수 있어요. 만든 이미지는 아래에서 볼 수 있어요.')); return; }
    const has = p.balance >= cost;
    const main = h('button', { type: 'button', class: 'studio-pick big' + (img.photo ? ' has' : ''), onclick: busy(async () => {
      const [ph] = await pickPhoto(1); if (!ph) return; img.photo = ph; drawImage();
    }) }, img.photo ? [h('img', { src: img.photo.thumb, alt: '고른 사진' }), h('span', { class: 'studio-pick-change' }, '바꾸기')]
      : h('span', null, icon('image'), h('b', null, '꾸밀 사진 고르기'), h('small', null, `${b.name} 얼굴이 잘 보이는 사진이면 좋아요`)));

    const modeSeg = h('div', { class: 'studio-modes', role: 'tablist' }, ...[['theme', '테마 꾸미기', '한 번에 변신'], ['family', '가족 더하기', '사진에 없는 가족도 함께'], ['edit', '말로 바꾸기', '원하는 대로 적기']].map(([k, l, s]) => h('button', {
      type: 'button', role: 'tab', 'aria-selected': String(img.mode === k), class: img.mode === k ? 'on' : '', onclick: () => { img.mode = k; drawImage(); },
    }, h('b', null, l), h('small', null, s))));

    let modeBody;
    if (img.mode === 'theme') {
      modeBody = h('div', null,
        h('div', { class: 'studio-themes' }, ...st.info.themes.map((t) => h('button', {
          type: 'button', class: 'studio-theme t-' + t.key + (img.theme === t.key ? ' on' : ''), 'aria-pressed': String(img.theme === t.key), onclick: () => { img.theme = t.key; drawImage(); },
        }, h('b', null, t.label), h('small', null, t.hint)))),
        h('button', { type: 'button', class: 'linkbtn', style: { marginTop: '8px' }, onclick: () => { const ts = st.info.themes.filter((t) => t.key !== img.theme); img.theme = ts[Math.floor(Math.random() * ts.length)].key; drawImage(); toast(`‘${st.info.themes.find((t) => t.key === img.theme).label}’ 어때요?`); } }, '아무거나 골라 줘'));
    } else if (img.mode === 'family') {
      const extra = h('input', { type: 'text', maxlength: 80, value: img.extra, placeholder: '예: 모두 웃는 얼굴로 (선택)', oninput: (e) => { img.extra = e.target.value; } });
      modeBody = h('div', null,
        h('div', { class: 'studio-sec' }, h('b', null, '누구를 더할까요'), h('div', { class: 'studio-chips' }, ...st.info.who.map((w) => h('button', { type: 'button', class: 'chip' + (img.who === w.key ? ' on' : ''), 'aria-pressed': String(img.who === w.key), onclick: () => { img.who = w.key; drawImage(); } }, w.label)))),
        h('div', { class: 'studio-sec' }, h('b', null, `${(st.info.who.find((w) => w.key === img.who) || {}).label || '가족'} 사진`),
          h('p', { class: 'muted', style: { fontSize: '12.5px', margin: '0 0 8px' } }, '얼굴이 잘 보이는 사진 1~3장. 멀리 계신 가족, 하늘나라에 간 가족도 함께할 수 있어요.'),
          h('div', { class: 'studio-refs' }, ...img.refs.map((r, n) => h('div', { class: 'studio-ref' }, h('img', { src: r.thumb, alt: '' }), h('button', { type: 'button', 'aria-label': '빼기', onclick: () => { img.refs.splice(n, 1); drawImage(); } }, '×'))),
            img.refs.length < 3 ? h('button', { type: 'button', class: 'studio-ref add', onclick: busy(async () => { img.refs.push(...(await pickPhoto(3 - img.refs.length))); drawImage(); }) }, icon('plus')) : null)),
        h('div', { class: 'studio-sec' }, h('b', null, '어떻게 함께할까요'), h('div', { class: 'studio-chips' }, ...st.info.poses.map((w) => h('button', { type: 'button', class: 'chip' + (img.pose === w.key ? ' on' : ''), 'aria-pressed': String(img.pose === w.key), onclick: () => { img.pose = w.key; drawImage(); } }, w.label)))),
        h('label', { class: 'field', style: { marginTop: '10px' } }, h('span', null, '더 바라는 점'), extra));
    } else {
      const ta = h('textarea', { rows: 3, maxlength: 200, placeholder: '예: 배경을 벚꽃 핀 공원으로 바꿔 줘', oninput: (e) => { img.prompt = e.target.value; count.textContent = `${e.target.value.length}/200`; } });
      ta.value = img.prompt;
      const count = h('small', { class: 'muted' }, `${img.prompt.length}/200`);
      modeBody = h('div', null,
        h('label', { class: 'field' }, h('span', null, '어떻게 바꿀까요'), ta, count),
        h('div', { class: 'studio-chips' }, ...EXAMPLES.map((x) => h('button', { type: 'button', class: 'chip', onclick: () => { img.prompt = x; drawImage(); } }, x))));
    }

    const consent = h('input', { type: 'checkbox', id: 'studio-img-consent', onchange: (e) => { img.agreed = e.target.checked; } });
    consent.checked = img.agreed;
    clear(imgBox).append(lead, wallet(cost),
      h('div', { class: 'card studio-maker', style: { marginTop: '12px' } },
        h('div', { class: 'studio-step' }, h('i', null, '1'), h('b', null, '사진')), main,
        h('div', { class: 'studio-step' }, h('i', null, '2'), h('b', null, '어떻게 바꿀까요')), modeSeg, h('div', { class: 'studio-mode-body' }, modeBody),
        h('label', { class: 'studio-consent', for: 'studio-img-consent' }, consent,
          h('span', null, '이미지를 만들기 위해 고른 사진을 외부 이미지 서비스(BytePlus Seedream, 싱가포르)로 보내는 데 보호자로서 동의해요. 다른 사람이 나온 사진은 그 사람도 동의한 사진만 써 주세요. 만든 이미지에는 AI 표시가 들어가요.')),
        h('button', { class: 'btn primary block studio-cta', onclick: busy(makeImage) }, has ? `${cost} 크레딧으로 만들기` : '크레딧을 충전해 주세요')),
      img.last ? resultCard(img.last) : null);
  }

  async function makeImage() {
    const p = st.info.paid, cost = p.image_cost ?? 30;
    if (p.balance < cost) { location.hash = '#credits'; throw new Error(`크레딧이 부족해요. 한 장에 ${cost} 크레딧이 필요해요.`); }
    if (!img.photo) throw new Error('꾸밀 사진을 먼저 골라 주세요.');
    if (img.mode === 'family' && !img.refs.length) throw new Error('더할 가족의 사진을 골라 주세요.');
    if (img.mode === 'edit' && img.prompt.trim().length < 2) throw new Error('어떻게 바꿀지 적어 주세요.');
    if (!img.agreed) throw new Error('사진을 보내는 데 동의해 주세요.');
    const body = { baby_id: b.id, mode: img.mode, photo_id: img.photo.id, w: img.photo.w, h: img.photo.h, consent: true,
      theme: img.theme, who: img.who, pose: img.pose, ref_ids: img.mode === 'family' ? img.refs.map((r) => r.id) : [],
      prompt: img.mode === 'edit' ? img.prompt.trim() : img.mode === 'family' ? img.extra.trim() : '' };
    const r = await withWait('그림을 그리고 있어요', async (step) => {
      step('사진 속 사람과 빛을 살피는 중');
      const res = await api('/api/studio/images', { body });
      step('마무리하는 중');
      return res;
    }, { sub: '보통 20~40초 걸려요.', limit: 150000, steps: ['사진 보내기', '그리는 중', '마무리'], slow: [[10, '어울리는 빛과 색을 맞추고 있어요.'], [25, '얼굴은 그대로 두고 꼼꼼히 다듬는 중이에요.'], [50, '평소보다 오래 걸려요. 거의 다 됐어요.'], [90, '조금만 더 기다려 주세요. 다 되면 아래 ‘만든 이미지’에도 들어가요.']] });
    if (!r) { toast('기다리기를 멈췄어요. 다 되면 ‘만든 이미지’에 들어가요.'); setTimeout(reloadInfo, 30000); return; }
    st.info.jobs.unshift(r.job); p.balance -= cost; img.last = r.job;
    drawImage(); drawGallery();
    imgBox.querySelector('.studio-img-result')?.scrollIntoView({ behavior: 'smooth', block: 'start' });
  }

  function imageActions(j, close) {
    const name = `${b.name}-${(j.label || 'ai').replace(/[^\p{L}\p{N}]+/gu, '-')}-${kstDate()}.jpg`;
    return h('div', { class: 'studio-actions' },
      h('a', { class: 'btn primary', href: j.image, download: name }, '저장'),
      navigator.share ? h('button', { class: 'btn', onclick: busy(async () => {
        const blob = await (await fetch(j.image)).blob(); const file = new File([blob], name, { type: blob.type || 'image/jpeg' });
        if (navigator.canShare?.({ files: [file] })) await navigator.share({ files: [file], title: `${b.name} · ${j.label}` }).catch(() => {});
        else toast('이 휴대폰에서는 공유할 수 없어요. 저장한 뒤 보내 주세요.');
      }) }, '공유') : null,
      h('button', { class: 'btn', onclick: busy(async () => {
        const blob = await (await fetch(j.image)).blob();
        const up = await uploadImage(blob, 'image', 1280);
        vid.photos.push({ id: up.id, thumb: URL.createObjectURL(blob) });
        close?.(); setTab('video'); toast('AI 영상의 사진으로 넣었어요.');
      }) }, '영상으로 만들기'),
      h('button', { class: 'btn', onclick: busy(async () => {
        const blob = await (await fetch(j.image)).blob();
        const [up, d] = await Promise.all([uploadImage(blob, 'image', 1600), imageDims(blob)]);
        img.photo = { id: up.id, thumb: URL.createObjectURL(blob), w: d.w, h: d.h }; img.last = null; close?.(); setTab('image');
        toast('이 이미지로 이어서 꾸며 보세요.');
      }) }, '이어서 꾸미기'));
  }
  function resultCard(j) {
    return h('div', { class: 'card studio-img-result' },
      h('div', { class: 'row between', style: { marginBottom: '10px' } }, h('b', null, j.label || 'AI 이미지'), h('small', { class: 'muted' }, '밀어서 비교해 보세요')),
      compare(j.photo, j.image), imageActions(j));
  }
  function drawGallery() {
    const list = (st.info?.jobs || []).filter((j) => j.kind === 'image' && j.status !== 'failed');
    clear(galBox).append(h('div', { class: 'sec-h' }, h('h3', null, '만든 이미지'), list.length ? h('small', { class: 'muted' }, `${list.length}장`) : null),
      list.length ? h('div', { class: 'studio-gallery' }, ...list.map((j) => h('button', { type: 'button', class: 'studio-gal' + (j.status !== 'done' ? ' off' : ''), onclick: () => openImage(j) },
        h('img', { src: j.status === 'done' ? j.image : j.photo, alt: j.label || '', loading: 'lazy' }),
        h('span', null, j.status === 'running' ? '만드는 중' : j.status === 'failed' ? '실패' : j.label)))) : h('div', { class: 'list' }, h('div', { class: 'empty' }, '아직 만든 이미지가 없어요. 위에서 첫 장을 만들어 보세요.')));
  }
  function openImage(j) {
    if (j.status !== 'done') {
      return sheet(j.label || 'AI 이미지', (close) => h('div', null, h('p', null, j.status === 'running' ? '아직 만드는 중이에요. 잠시 뒤에 다시 열어 주세요.' : (j.error || '만들지 못했어요. 크레딧은 돌려드렸어요.')),
        h('div', { class: 'actions' }, h('button', { class: 'btn', onclick: busy(async () => { await api('/api/studio/jobs/' + j.id, { method: 'DELETE' }); st.info.jobs = st.info.jobs.filter((x) => x.id !== j.id); close(); drawGallery(); }) }, '지우기'))));
    }
    sheet(j.label || 'AI 이미지', (close) => h('div', null,
      compare(j.photo, j.image),
      j.prompt ? h('p', { class: 'muted', style: { fontSize: '13px', margin: '10px 0 0' } }, `“${j.prompt}”`) : null,
      h('p', { class: 'muted', style: { fontSize: '12px', margin: '6px 0 0' } }, `${ago(j.created_at)} 만듦 · AI로 만든 이미지`),
      imageActions(j, close),
      h('button', { class: 'linkbtn', style: { marginTop: '12px', color: 'var(--red)' }, onclick: busy(async () => {
        if (!(await confirmSheet('이미지 삭제', '이 이미지를 지울까요? 지우면 되돌릴 수 없어요. 쓴 크레딧은 돌아오지 않아요.', '삭제', true))) return;
        await api('/api/studio/jobs/' + j.id, { method: 'DELETE' });
        st.info.jobs = st.info.jobs.filter((x) => x.id !== j.id); if (img.last?.id === j.id) img.last = null; close(); drawGallery(); drawImage(); toast('삭제했어요.');
      }) }, '이 이미지 지우기')));
  }
  const imageView = () => h('div', null, imgBox, galBox,
    h('p', { class: 'muted', style: { fontSize: '12px', marginTop: '12px' } }, '만든 이미지는 가족 공간에만 암호화해 저장돼요. 아기 얼굴은 그대로 두라고 요청하지만, 결과가 마음에 들지 않을 수 있어요.'));

  // ---- tabs ------------------------------------------------------------------------------------
  const tabs = h('div', { class: 'studio-tabs', role: 'tablist' });
  const vtabs = h('div', { class: 'seg', role: 'tablist' });
  const vbody = h('div', { style: { marginTop: '12px' } });
  function setVTab(t) {
    st.vtab = t;
    clear(vtabs).append(...[['free', '무료 영상'], ['paid', '크레딧 영상 · 고화질']].map(([k, l]) => h('button', { type: 'button', role: 'tab', 'aria-selected': String(k === t), class: k === t ? 'on' : '', onclick: () => setVTab(k) }, l)));
    clear(vbody).append(paidView()); drawPaid();
  }
  function setTab(t) {
    st.tab = t;
    history.replaceState(null, '', t === 'image' ? '#studio/image' : '#studio');
    clear(tabs).append(...[['video', 'AI 영상', '사진 여러 장 · 템플릿 · 직접 적기'], ['image', 'AI 이미지', '테마 · 가족 더하기 · 말로 바꾸기']].map(([k, l, s]) => h('button', { type: 'button', role: 'tab', 'aria-selected': String(k === t), class: k === t ? 'on' : '', onclick: () => setTab(k) }, h('b', null, l), h('small', null, s))));
    clear(body).append(t === 'video' ? h('div', null, vtabs, vbody) : imageView());
  }

  el.append(homeBar('studio'),
    h('div', { class: 'studio-hero' }, h('h2', null, 'AI 스튜디오'), h('p', null, `${b.name} 사진으로 영상과 이미지를 만들어요.`)),
    tabs, h('div', { style: { marginTop: '14px' } }, body));
  setVTab('free');
  setTab(st.tab);
  async function reloadInfo() {
    try { st.info = await api(`/api/studio?baby_id=${b.id}`); } catch (e) { fail(e); st.info = { paid: { enabled: false }, motions: [], themes: [], who: [], poses: [], jobs: [] }; }
    drawPaid(); drawJobs(); drawImage(); drawGallery();
  }
  await reloadInfo();
  return () => {
    st.abort?.abort(); clearInterval(st.poll);
    if (st.url) URL.revokeObjectURL(st.url);
    vid.photos.forEach((ph) => URL.revokeObjectURL(ph.thumb));
  };
}
