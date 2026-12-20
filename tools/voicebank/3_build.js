// 3단계: 브라우저에서 실행 (ffmpeg 없이 Web Audio로 디코딩). 아기 녹음을 소리 조각(음절~웃음 한 번)으로 잘라
// public/voicebank/baby.wav (16kHz 모노) + baby.json 을 만든다.
// 쓰는 법: 개발 서버의 아무 페이지에서 콘솔에 이 파일을 붙여 넣고
//   await buildBabyBank(picked, (name, blob) => fetch('http://127.0.0.1:8813/save?name=' + name, { method: 'POST', body: blob }))
// picked = 2_pick.mjs 가 만든 picked.json 내용.
// 거르는 기준: 어른 목소리(확실한 음높이가 230Hz 아래), 너무 작은 소리, 너무 짧거나 긴 조각.
async function buildBabyBank(picked, save) {
  const SR = 16000;
  const PER = { babble: 8, coo: 6, laugh: 5, mama: 4, dada: 4 };
  const MAXLEN = { babble: 1.3, coo: 1.6, laugh: 1.6, mama: 1.6, dada: 1.6 };
  const ac = new OfflineAudioContext(1, SR, SR);
  const units = [], pcm = [], sources = {};
  let at = 0;
  const pitch = (s) => {
    const f = s.subarray(0, Math.min(s.length, 2400)); let e = 0; for (const v of f) e += v * v;
    if (e <= 0 || f.length < 400) return [0, 0];
    const lo = Math.floor(SR / 1100), hi = Math.min(Math.floor(SR / 120), f.length - 1); const c = new Float32Array(hi + 1); let m = 0;
    for (let lag = lo; lag <= hi; lag++) { let d = 0; for (let i = 0; i < f.length - lag; i++) d += f[i] * f[i + lag]; c[lag] = d / (e / f.length * (f.length - lag)); if (c[lag] > m) m = c[lag]; }
    let best = 0; for (let lag = lo + 1; lag < hi; lag++) if (c[lag] >= m * 0.9 && c[lag] >= c[lag - 1] && c[lag] >= c[lag + 1]) { best = lag; break; }
    return [best ? SR / best : 0, Math.max(0, Math.min(1, m))];
  };
  for (const r of picked) {
    let y;
    try {
      const buf = await (await fetch(r.mp3)).arrayBuffer();
      const dec = await ac.decodeAudioData(buf);
      // mix down and resample to 16 kHz
      const off = new OfflineAudioContext(1, Math.ceil(dec.duration * SR), SR);
      const src = off.createBufferSource(); src.buffer = dec; src.connect(off.destination); src.start();
      y = (await off.startRendering()).getChannelData(0).slice();
    } catch (e) { console.log('skip', r.id, e.message); continue; }
    let pk = 0; for (const v of y) pk = Math.max(pk, Math.abs(v)); if (!pk) continue;
    for (let i = 0; i < y.length; i++) y[i] = y[i] / pk * 0.9;
    // energy envelope (25ms frames, 10ms hop)
    const fr = 400, hop = 160, n = Math.max(0, Math.floor((y.length - fr) / hop) + 1), env = new Float32Array(n);
    let mean = 0, peak = 0;
    for (let i = 0; i < n; i++) { let s = 0; for (let j = 0; j < fr; j++) s += y[i * hop + j] ** 2; env[i] = Math.sqrt(s / fr); mean += env[i]; peak = Math.max(peak, env[i]); }
    mean /= n || 1;
    const thr = Math.max(mean * 1.1, peak * 0.16, 0.012);
    const segs = []; let on = false, st = 0, quiet = 0;
    for (let i = 0; i <= n; i++) {
      const a = i < n && env[i] > (on ? thr * 0.35 : thr);
      if (a && !on) { on = true; st = i; quiet = 0; }
      if (a) quiet = 0;
      if (!a && on) { quiet++; if (quiet >= 8) { on = false; segs.push([st, i - quiet]); } }
    }
    if (on) segs.push([st, n]);
    const merged = []; for (const s of segs) { const l = merged[merged.length - 1]; if (l && s[0] - l[1] < 6 && (s[1] - l[0]) * hop / SR < MAXLEN[r.tag]) l[1] = s[1]; else merged.push([...s]); }
    let got = 0;
    for (const [a, b] of merged) {
      const s0 = Math.max(0, a * hop - 480), s1 = Math.min(y.length, b * hop + fr + 640);
      const s = y.slice(s0, s1), d = s.length / SR;
      if (d < 0.14 || d > MAXLEN[r.tag]) continue;
      let lv = 0; for (const v of s) lv += v * v; lv = Math.sqrt(lv / s.length);
      if (lv < 0.03) continue;
      const [hz, conf] = pitch(s.subarray(Math.floor(s.length * 0.2)));
      if (hz && conf > 0.5 && hz < 230) continue; // an adult voice in the room
      // even loudness, soft edges
      const g = Math.min(4, 0.16 / lv); const fd = Math.min(240, s.length >> 2);
      for (let i = 0; i < s.length; i++) { let v = s[i] * g; if (i < fd) v *= i / fd; if (i > s.length - fd) v *= (s.length - i) / fd; s[i] = Math.max(-1, Math.min(1, v)); }
      units.push({ t: r.tag, hz: Math.round(hz), o: at, n: s.length, s: r.id });
      pcm.push(s); at += s.length; got++;
      if (got >= PER[r.tag]) break;
    }
    if (got) sources[r.id] = { title: r.title, url: r.url, author: r.user, license: r.license };
    console.log(r.id, r.tag, r.title.slice(0, 30), 'units', got);
  }
  // 16-bit PCM WAV
  const data = new Int16Array(at); let p = 0; for (const s of pcm) for (const v of s) data[p++] = Math.round(v * 32767);
  const hdr = new DataView(new ArrayBuffer(44)); const w = (o, str) => [...str].forEach((ch, i) => hdr.setUint8(o + i, ch.charCodeAt(0)));
  w(0, 'RIFF'); hdr.setUint32(4, 36 + data.byteLength, true); w(8, 'WAVE'); w(12, 'fmt '); hdr.setUint32(16, 16, true); hdr.setUint16(20, 1, true); hdr.setUint16(22, 1, true);
  hdr.setUint32(24, SR, true); hdr.setUint32(28, SR * 2, true); hdr.setUint16(32, 2, true); hdr.setUint16(34, 16, true); w(36, 'data'); hdr.setUint32(40, data.byteLength, true);
  await save('baby.wav', new Blob([hdr.buffer, data.buffer], { type: 'audio/wav' }));
  await save('baby.json', new Blob([JSON.stringify({ sr: SR, units, sources })], { type: 'application/json' }));
  const count = {}; for (const u of units) count[u.t] = (count[u.t] || 0) + 1;
  return { units: units.length, seconds: Math.round(at / SR), kb: Math.round(data.byteLength / 1024), count, sources: Object.keys(sources).length };
}
