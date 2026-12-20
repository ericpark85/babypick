// The child's voice, made on the phone (Web Audio). Two jobs:
//  · speak(): plays a parent's line. Words the child has said on a recording are played from those recordings;
//    every other word becomes babble from sound pieces — the child's own pieces (more of them as the child is
//    recorded more), mixed with real baby recordings (CC0, Freesound; /voicebank, see credits.html) until then.
//    Bank pieces are tuned toward the child's own pitch once it is known.
//  · pieces(): finds the sound pieces (a syllable to a laugh long) in a new recording of the child, and whether
//    it was nearly silent. (Telling a laugh or a cry from talk by sound alone was wrong too often on real
//    recordings, so that is left to the words heard, the AI and the parent.)
let ac = null, bank = null, bankLoading = null, stopFn = null;
const decoded = new Map(); // url -> Promise<AudioBuffer>

export function audioCtx() {
  ac ??= new (window.AudioContext || window.webkitAudioContext)();
  ac.resume?.();
  return ac;
}
export function loadBank() {
  bankLoading ??= (async () => {
    const [meta, wav] = await Promise.all([fetch('/voicebank/baby.json').then((r) => r.json()), fetch('/voicebank/baby.wav').then((r) => r.arrayBuffer())]);
    const buf = await audioCtx().decodeAudioData(wav);
    bank = meta.units.map((u) => ({ buf, at: u.o / meta.sr, dur: u.n / meta.sr, hz: u.hz, t: u.t }));
    return bank;
  })().catch((e) => { bankLoading = null; throw e; });
  return bankLoading;
}
function decode(url) {
  if (!decoded.has(url)) {
    decoded.set(url, fetch(url).then((r) => r.arrayBuffer()).then((b) => audioCtx().decodeAudioData(b)).catch((e) => { decoded.delete(url); throw e; }));
  }
  return decoded.get(url);
}

/** The child's own pieces from the chat data ({url, units:[[ms, ms, hz]]}), newest recordings first. */
export async function ownPieces(own, max = 12) {
  const out = [];
  for (const c of own.slice(0, max)) {
    try {
      const buf = await decode(c.url);
      for (const [o, l, hz] of c.units) if ((o + l) / 1000 <= buf.duration + 0.05) out.push({ buf, at: o / 1000, dur: l / 1000, hz, t: 'own' });
    } catch { /* a recording this phone cannot open */ }
  }
  return out;
}
/** How much of the babble is the child's own voice: none below 6 pieces, most of it from about 40. */
export const ownShare = (n) => (n < 6 ? 0 : Math.min(0.9, n / 45));

const hangul = (w) => [...w].filter((c) => c >= '가' && c <= '힣').length || Math.ceil(w.length / 2) || 1;
const pick = (a) => a[Math.floor(Math.random() * a.length)];

export function stop() { stopFn?.(); stopFn = null; }

/**
 * Play a line. parts: [{clip}|{babble: word}] from /api/talk/say. own: ownPieces(); pitch: the child's median Hz.
 * Resolves when it has finished (or was stopped). onPart(i) marks the part being played.
 */
export async function speak(parts, { own = [], pitch = 0, text = '', onPart } = {}) {
  stop();
  const ctx = audioCtx();
  const units = await loadBank();
  const share = ownShare(own.length);
  const babble = units.filter((u) => u.t === 'babble' || u.t === 'coo');
  const plan = [];
  for (const [i, p] of parts.entries()) {
    if (p.clip) {
      try { const buf = await decode(p.clip.url); plan.push({ i, buf, at: 0, dur: buf.duration, rate: 1, gap: 0.22 }); } catch { /* skipped */ }
      continue;
    }
    const w = p.babble || '';
    const special = /엄마|맘마|마마/.test(w) ? 'mama' : /아빠|빠빠|파파/.test(w) ? 'dada' : null;
    const n = special ? 1 : Math.max(1, Math.min(4, Math.ceil(hangul(w) / 2)));
    for (let k = 0; k < n; k++) {
      const mine = own.length && Math.random() < share;
      const u = mine ? pick(own) : special ? pick(units.filter((x) => x.t === special)) : pick(babble);
      // bank pieces move toward the child's own pitch (a little: too much sounds like a cartoon)
      const rate = !mine && pitch && u.hz ? Math.max(0.88, Math.min(1.15, pitch / u.hz)) : 0.96 + Math.random() * 0.08;
      plan.push({ i, ...u, rate, gap: k === n - 1 ? 0.2 : 0.05 });
    }
  }
  if (!plan.length) return { own: 0, bank: 0 };
  if (/[?？]\s*$/.test(text)) plan[plan.length - 1].rate *= 1.12; // a question goes up at the end
  if (/[!！]|사랑|좋아|최고|웃|하하|히히/.test(text)) { const l = pick(units.filter((x) => x.t === 'laugh')); plan.push({ i: parts.length - 1, ...l, rate: 1, gap: 0 }); }
  let t = ctx.currentTime + 0.06;
  const srcs = [], timers = [];
  for (const s of plan) {
    const src = ctx.createBufferSource(); src.buffer = s.buf; src.playbackRate.value = s.rate;
    const g = ctx.createGain(); g.gain.value = 0.9; src.connect(g).connect(ctx.destination);
    src.start(t, s.at, s.dur);
    if (onPart) timers.push(setTimeout(() => onPart(s.i), Math.max(0, (t - ctx.currentTime) * 1000)));
    srcs.push(src);
    t += s.dur / s.rate + s.gap;
  }
  const count = { own: plan.filter((s) => s.t === 'own').length, bank: plan.filter((s) => s.t && s.t !== 'own').length };
  await new Promise((res) => {
    const end = setTimeout(res, (t - ctx.currentTime) * 1000 + 50);
    stopFn = () => { clearTimeout(end); timers.forEach(clearTimeout); srcs.forEach((x) => { try { x.stop(); } catch { /* not started */ } }); res(); };
  });
  stopFn = null;
  onPart?.(-1);
  return count;
}

/** Play one recording (a baby bubble). */
export async function playUrl(url) {
  stop();
  const ctx = audioCtx();
  const buf = await decode(url);
  const src = ctx.createBufferSource(); src.buffer = buf; src.connect(ctx.destination); src.start();
  await new Promise((res) => { src.onended = res; stopFn = () => { try { src.stop(); } catch { /* */ } res(); }; });
  stopFn = null;
}

function pitchOf(s, sr) {
  const f = s.subarray(0, Math.min(s.length, Math.round(sr * 0.15)));
  let e = 0; for (const v of f) e += v * v;
  if (e <= 0 || f.length < 400) return [0, 0];
  const lo = Math.floor(sr / 1100), hi = Math.min(Math.floor(sr / 120), f.length - 1);
  const c = new Float32Array(hi + 1); let m = 0;
  for (let lag = lo; lag <= hi; lag += 1) { let d = 0; for (let i = 0; i < f.length - lag; i += 2) d += f[i] * f[i + lag]; c[lag] = (2 * d) / (e / f.length * (f.length - lag)); if (c[lag] > m) m = c[lag]; }
  for (let lag = lo + 1; lag < hi; lag++) if (c[lag] >= m * 0.9 && c[lag] >= c[lag - 1] && c[lag] >= c[lag + 1]) return [sr / lag, Math.min(1, m)];
  return [0, Math.min(1, m)];
}

/** Sound pieces in a recording of the child: units [[offset_ms, length_ms, hz]] and kind 'quiet' or 'babble'. */
export async function pieces(blob) {
  let y, sr;
  try {
    const buf = await audioCtx().decodeAudioData(await blob.arrayBuffer());
    y = buf.getChannelData(0); sr = buf.sampleRate;
  } catch { return { units: [], kind: 'babble' }; }
  const fr = Math.round(sr * 0.025), hop = Math.round(sr * 0.01), n = Math.max(0, Math.floor((y.length - fr) / hop) + 1);
  const env = new Float32Array(n); let mean = 0, peak = 0;
  for (let i = 0; i < n; i++) { let s = 0; for (let j = 0; j < fr; j += 2) s += y[i * hop + j] ** 2; env[i] = Math.sqrt((2 * s) / fr); mean += env[i]; peak = Math.max(peak, env[i]); }
  mean /= n || 1;
  if (peak < 0.02) return { units: [], kind: 'quiet' };
  const thr = Math.max(mean * 1.1, peak * 0.16, 0.01);
  const segs = []; let on = false, st = 0, quiet = 0;
  for (let i = 0; i <= n; i++) {
    const a = i < n && env[i] > (on ? thr * 0.35 : thr);
    if (a && !on) { on = true; st = i; quiet = 0; }
    if (a) quiet = 0;
    if (!a && on && ++quiet >= 8) { on = false; segs.push([st, i - quiet]); }
  }
  if (on) segs.push([st, n]);
  const units = [];
  for (const [a, b] of segs) {
    const s0 = Math.max(0, a * hop - Math.round(sr * 0.03)), s1 = Math.min(y.length, b * hop + fr + Math.round(sr * 0.04));
    const d = (s1 - s0) / sr;
    if (d < 0.1 || d > 2) continue;
    const seg = y.subarray(s0, s1);
    const [hz, conf] = pitchOf(seg.subarray(Math.floor(seg.length * 0.2)), sr);
    if (hz && conf > 0.5 && hz < 230) continue; // a grown-up talking nearby
    units.push([Math.round((s0 / sr) * 1000), Math.round(d * 1000), Math.round(hz)]);
    if (units.length >= 40) break;
  }
  return { units, kind: units.length ? 'babble' : 'quiet' };
}
