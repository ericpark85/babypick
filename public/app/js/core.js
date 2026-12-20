// Native append/replaceChildren would print null and stringify arrays; views pass optional parts.
for (const m of ["append", "replaceChildren"]) { const f = Element.prototype[m]; Element.prototype[m] = function (...k) { return f.apply(this, k.flat(Infinity).filter((c) => c != null && c !== false)); }; }
// Core: state, API client (token refresh, offline queue), DOM helpers, sheets, realtime socket.
export const S = {
  tokens: load('bp_tokens'),
  me: null,          // /api/me payload
  config: null,      // /api/config
  baby: null,        // current baby object
  online: navigator.onLine,
  listeners: new Set(),
};

function load(k) { try { return JSON.parse(localStorage.getItem(k) || 'null'); } catch { return null; } }
function save(k, v) { if (v === null || v === undefined) localStorage.removeItem(k); else localStorage.setItem(k, JSON.stringify(v)); }

export function setTokens(t) { S.tokens = t; save('bp_tokens', t); }
export function logout(msg) {
  setTokens(null); S.me = null; S.baby = null; closeSocket();
  sessionStorage.removeItem('bp_guard');
  if (msg) sessionStorage.setItem('bp_msg', msg);
  location.hash = '';
  location.reload();
}

// ---- API --------------------------------------------------------------------------------------
let refreshing = null;
async function refreshTokens() {
  if (!S.tokens?.refresh) return false;
  refreshing ??= fetch('/api/auth/refresh', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ refresh: S.tokens.refresh }) })
    .then(async (r) => { if (!r.ok) return false; const j = await r.json(); setTokens(j.tokens); return true; })
    .catch(() => false)
    .finally(() => setTimeout(() => (refreshing = null), 0));
  return refreshing;
}

export class ApiError extends Error { constructor(status, msg, body) { super(msg); this.status = status; this.body = body; } }

// Burst guard: never let a render loop hammer the API.
const recent = [];
export async function api(path, opt = {}) {
  const t = Date.now();
  while (recent.length && t - recent[0] > 10000) recent.shift();
  recent.push(t);
  if (recent.length > 80) throw new ApiError(429, '요청이 너무 잦아요. 잠시 후 다시 시도해 주세요.');
  const method = opt.method || (opt.body !== undefined ? 'POST' : 'GET');
  const headers = { ...(opt.headers || {}) };
  if (opt.body !== undefined) headers['content-type'] = 'application/json';
  if (S.tokens?.access) headers.authorization = 'Bearer ' + S.tokens.access;
  let r;
  try {
    r = await fetch(path, { method, headers, body: opt.body !== undefined ? JSON.stringify(opt.body) : undefined });
  } catch (e) {
    throw new ApiError(0, '인터넷 연결을 확인해 주세요.');
  }
  if (r.status === 401 && S.tokens?.refresh && !opt._retry) {
    if (await refreshTokens()) return api(path, { ...opt, _retry: true });
    logout('로그인이 만료되었어요. 다시 로그인해 주세요.');
    throw new ApiError(401, '로그인이 필요합니다.');
  }
  let j = null;
  try { j = await r.json(); } catch { j = null; }
  if (!r.ok) {
    if (r.status === 401 && S.tokens) logout('로그인이 만료되었어요. 다시 로그인해 주세요.');
    throw new ApiError(r.status, j?.error || `요청을 처리하지 못했어요 (${r.status})`, j);
  }
  return j;
}

// ---- offline queue for care logs ------------------------------------------------------------
export function queue() { return load('bp_queue') || []; }
export function enqueue(item) { const q = queue(); q.push(item); save('bp_queue', q); emit('queue'); }
export async function flushQueue() {
  const q = queue();
  if (!q.length || !S.tokens) return;
  try {
    const r = await api('/api/care/sync', { body: { items: q } });
    const done = new Set([...(r.synced || []), ...(r.failed || []).map((f) => f.client_id)]);
    save('bp_queue', queue().filter((x) => !done.has(x.client_id)));
    if ((r.synced || []).length) toast(`오프라인 기록 ${r.synced.length}건을 저장했어요.`);
    (r.failed || []).forEach((f) => toast(`저장 실패: ${f.error}`, true));
    emit('refresh');
  } catch (e) { /* stay queued */ }
}
export function clientId() { return 'c' + Date.now().toString(36) + Math.random().toString(36).slice(2, 8); }

/** Save a care log; falls back to the offline queue on network failure. */
export async function saveLog(body) {
  const item = { client_id: clientId(), baby_id: S.baby?.id, logged_at: Date.now(), ...body };
  if (!navigator.onLine) { enqueue(item); toast('오프라인이라 기기에 보관했어요. 연결되면 저장돼요.'); return { offline: true, item }; }
  try {
    return await api('/api/care', { body: item });
  } catch (e) {
    if (e.status === 0) { enqueue(item); toast('연결이 불안정해 기기에 보관했어요. 연결되면 저장돼요.'); return { offline: true, item }; }
    throw e;
  }
}

// ---- events -----------------------------------------------------------------------------------
export function on(fn) { S.listeners.add(fn); return () => S.listeners.delete(fn); }
export function emit(type, data) { S.listeners.forEach((fn) => { try { fn(type, data); } catch (e) { console.error(e); } }); }

// ---- realtime ---------------------------------------------------------------------------------
let sock = null, sockTimer = null, sockBackoff = 2000;
export function openSocket() {
  if (!S.tokens?.access || !S.me?.family_id || sock) return;
  const proto = location.protocol === 'https:' ? 'wss:' : 'ws:';
  try {
    sock = new WebSocket(`${proto}//${location.host}/api/ws?room=family&token=${encodeURIComponent(S.tokens.access)}`);
  } catch { sock = null; return; }
  sock.onopen = () => { sockBackoff = 2000; };
  sock.onmessage = (ev) => {
    let m; try { m = JSON.parse(ev.data); } catch { return; }
    if (m.type === 'member_revoked' && m.user_id === S.me?.user?.id) { logout('가족 공간 접근 권한이 해제되었어요.'); return; }
    emit('rt', m);
  };
  sock.onclose = (ev) => {
    sock = null;
    if (ev.code === 4003) { logout('가족 공간 접근 권한이 해제되었어요.'); return; }
    clearTimeout(sockTimer);
    sockTimer = setTimeout(openSocket, sockBackoff);
    sockBackoff = Math.min(sockBackoff * 2, 60000);
  };
}
export function closeSocket() { clearTimeout(sockTimer); if (sock) { sock.onclose = null; sock.close(); sock = null; } }
setInterval(() => { if (sock?.readyState === 1) sock.send(JSON.stringify({ type: 'ping' })); }, 45000);

/** Socket for a market chat room; returns a closer. */
export function roomSocket(room, onMsg) {
  const proto = location.protocol === 'https:' ? 'wss:' : 'ws:';
  let ws, closed = false, timer;
  const open = () => {
    ws = new WebSocket(`${proto}//${location.host}/api/ws?room=${encodeURIComponent(room)}&token=${encodeURIComponent(S.tokens.access)}`);
    ws.onmessage = (ev) => { try { onMsg(JSON.parse(ev.data)); } catch {} };
    ws.onclose = () => { if (!closed) timer = setTimeout(open, 4000); };
  };
  open();
  return () => { closed = true; clearTimeout(timer); ws?.close(); };
}

// ---- DOM helpers ------------------------------------------------------------------------------
export function h(tag, attrs, ...kids) {
  const el = document.createElement(tag);
  if (attrs) for (const [k, v] of Object.entries(attrs)) {
    if (v === null || v === undefined || v === false) continue;
    if (k === 'class') el.className = v;
    else if (k === 'style' && typeof v === 'object') Object.assign(el.style, v);
    else if (k.startsWith('on') && typeof v === 'function') el.addEventListener(k.slice(2), v);
    else if (k === 'html') el.innerHTML = v; // only for static markup (icons)
    else if (v === true) el.setAttribute(k, '');
    else el.setAttribute(k, v);
  }
  add(el, kids);
  return el;
}
function add(el, kids) {
  for (const c of kids.flat(Infinity)) {
    if (c === null || c === undefined || c === false) continue;
    el.append(c instanceof Node ? c : document.createTextNode(String(c)));
  }
}
export const $ = (sel, root = document) => root.querySelector(sel);
export function clear(el) { while (el.firstChild) el.firstChild.remove(); return el; }

export function toast(msg, err = false) {
  const t = h('div', { class: 'toast' + (err ? ' err' : ''), role: 'status' }, msg);
  document.body.append(t);
  setTimeout(() => t.remove(), err ? 4200 : 2600);
}
export function fail(e) { toast(e?.message || String(e), true); }

// A wait screen for slow work (reading a photo can take a while). It stays until the work ends,
// shows how long it has been, and lets the parent cancel. Resolves to the work's result, or null if cancelled.
// steps: labels of the stages shown as dots (올리기 · 읽기 · 정리); `step(title)` from the work moves to the next one,
// and the wording keeps changing while it waits so it never looks stuck.
export async function withWait(title, work, { sub = '보통 몇 초면 끝나요.', limit = 90000, steps = ['사진 올리기', '사진 읽기', '기록 정리'], slow = [] } = {}) {
  const t0 = Date.now();
  const head = h('b', null, title), note = h('small', { class: 'muted' }, sub), secs = h('span', { class: 'wait-secs num' }, '0초');
  const dots = steps.map((l, i) => h('li', { class: i === 0 ? 'on' : '' }, l));
  let at = 0, cancel;
  const cancelled = new Promise((res) => (cancel = res));
  const veil = h('div', { class: 'wait-veil', role: 'alert', 'aria-live': 'polite', 'aria-busy': 'true' },
    h('div', { class: 'wait-card' }, h('i', { class: 'spinner', 'aria-hidden': 'true' }), head, note,
      h('div', { class: 'wait-bar', 'aria-hidden': 'true' }, h('i')),
      steps.length > 1 ? h('ol', { class: 'wait-steps' }, ...dots) : null, secs,
      h('button', { class: 'btn small ghost', onclick: () => cancel(CANCEL) }, '취소')));
  document.body.append(veil);
  // what to say while waiting, by seconds since the start (the last stage is shown once reading takes a while)
  const words = slow.length ? slow : [[6, '글자와 숫자를 찾고 있어요.'], [14, '읽은 내용을 기록으로 정리하고 있어요.'], [30, '사진이 복잡해서 조금 더 걸려요. 거의 다 됐어요.'], [55, '평소보다 오래 걸리고 있어요. 조금만 더 기다려 주세요.']];
  const tick = setInterval(() => {
    const s = Math.floor((Date.now() - t0) / 1000);
    secs.textContent = `${s}초`;
    const w = words.filter(([t]) => s >= t).pop();
    if (w && note.textContent !== w[1]) note.textContent = w[1];
    if (s >= 14 && at === 1 && steps.length > 2) { at = 2; dots.forEach((d, i) => d.classList.toggle('on', i <= at)); }
  }, 500);
  const step = (t) => { head.textContent = t; at = Math.min(at + 1, steps.length - 1); dots.forEach((d, i) => d.classList.toggle('on', i <= at)); };
  let timer;
  const late = new Promise((_, rej) => (timer = setTimeout(() => rej(new Error('시간이 너무 걸려요. 잠시 후 다시 해 보거나 직접 입력해 주세요.')), limit)));
  try {
    const r = await Promise.race([work(step), cancelled, late]);
    if (r === CANCEL) { toast('취소했어요.'); return null; }
    return r;
  } finally { clearInterval(tick); clearTimeout(timer); veil.remove(); }
}
const CANCEL = Symbol('cancel');

/** Bottom sheet. content: Node or (close) => Node. Returns close(). */
// Every sheet gets a ✕ and closes with the phone's back button: opening pushes a history entry (same URL),
// back pops it. Closing by ✕/backdrop/Esc pops that entry too, unless the code moved to another page right away.
let sheetSeq = 0;
const openSheets = [];
window.addEventListener('popstate', () => {
  const level = history.state?.bpSheet || 0;
  for (const s of openSheets.slice().reverse()) if (s.id > level) s.close(true);
});
let pendingBack = null;
export function sheet(title, content, opts = {}) {
  const bg = h('div', { class: 'sheet-bg' });
  const id = ++sheetSeq;
  const rec = { id, close: null };
  let closed = false;
  const close = (fromPop) => {
    if (closed) return;
    closed = true;
    bg.remove(); document.removeEventListener('keydown', esc);
    openSheets.splice(openSheets.indexOf(rec), 1);
    if (fromPop !== true && !opts.noHistory) {
      const href = location.href;
      // wait a tick: a sheet opened right after this one closes takes over this history entry instead
      pendingBack = { id, t: setTimeout(() => { pendingBack = null; if (location.href === href && history.state?.bpSheet === id) history.back(); }, 0) };
    }
    opts.onClose?.();
  };
  rec.close = close;
  const esc = (e) => { if (e.key === 'Escape' && openSheets[openSheets.length - 1] === rec) close(); };
  const body = typeof content === 'function' ? content(() => close()) : content;
  const x = h('button', { type: 'button', class: 'sheet-x', 'aria-label': '닫기', onclick: () => close() }, '✕');
  bg.append(h('div', { class: 'sheet' + (opts.cls ? ' ' + opts.cls : ''), role: 'dialog', 'aria-label': title || '창' }, h('div', { class: 'grab' }),
    h('div', { class: 'sheet-h' }, title ? h('h3', null, title) : h('span'), x), body));
  bg.addEventListener('click', (e) => { if (e.target === bg) close(); });
  document.addEventListener('keydown', esc);
  document.body.append(bg);
  openSheets.push(rec);
  // opts.noHistory: a sheet opened from the back button itself must not add a history entry (see main.js armBackGuard)
  if (opts.noHistory) rec.id = Infinity;
  else if (pendingBack && history.state?.bpSheet === pendingBack.id) {
    clearTimeout(pendingBack.t);
    history.replaceState({ ...history.state, bpSheet: id }, '');
  } else history.pushState({ ...(history.state || {}), bpSheet: id }, '');
  if (!opts.noHistory) pendingBack = null;
  // no keyboard popping up unless the sheet is about typing (one-handed use)
  if (opts.focus) setTimeout(() => bg.querySelector('input[type=text],input:not([type]),textarea')?.focus?.(), 60);
  return () => close();
}
/** Close every open sheet (used when leaving a screen). */
export function closeSheets() { for (const s of openSheets.slice().reverse()) s.close(); }
export function confirmSheet(title, msg, okLabel = '확인', danger = false, opts = {}) {
  return new Promise((res) => {
    sheet(title, (close) => h('div', null, h('p', { class: 'ink2' }, msg), h('div', { class: 'actions' },
      h('button', { class: 'btn', onclick: () => { res(false); close(); } }, opts.cancel || '취소'),
      h('button', { class: 'btn ' + (danger ? 'danger' : 'primary'), onclick: () => { res(true); close(); } }, okLabel))), { onClose: () => res(false), noHistory: opts.noHistory });
  });
}
export function field(label, input, hint) {
  return h('label', { class: 'field' }, h('span', null, label), input, hint ? h('small', { class: 'muted' }, hint) : null);
}
export function seg(options, value, onChange) {
  const el = h('div', { class: 'seg' });
  const draw = (v) => { clear(el); options.forEach(([val, label]) => el.append(h('button', { type: 'button', class: v === val ? 'on' : '', onclick: () => { draw(val); onChange(val); } }, label))); };
  draw(value);
  return el;
}
/** Wrap an async click handler: disable the button while it runs, toast errors. */
export function busy(fn) {
  return async (e) => {
    const b = e?.currentTarget;
    if (b?.disabled) return;
    if (b) b.disabled = true;
    try { await fn(e); } catch (err) { fail(err); } finally { if (b) b.disabled = false; }
  };
}

// ---- formatting -------------------------------------------------------------------------------
const KST = 9 * 3600e3;
export function kstDate(ms = Date.now()) { return new Date(ms + KST).toISOString().slice(0, 10); }
export function hm(ms) {
  const d = new Date(ms + KST); let hh = d.getUTCHours(); const mm = d.getUTCMinutes();
  const ap = hh < 12 ? '오전' : '오후'; hh = hh % 12 || 12;
  return `${ap} ${hh}:${String(mm).padStart(2, '0')}`;
}
export function hm24(ms) { const d = new Date(ms + KST); return `${String(d.getUTCHours()).padStart(2, '0')}:${String(d.getUTCMinutes()).padStart(2, '0')}`; }
export function md(ms) { const d = new Date(ms + KST); return `${d.getUTCMonth() + 1}월 ${d.getUTCDate()}일`; }
export function dow(ms) { return '일월화수목금토'[new Date(ms + KST).getUTCDay()]; }
export function ago(ms) {
  const m = Math.round((Date.now() - ms) / 60000);
  if (m < 1) return '방금'; if (m < 60) return `${m}분 전`;
  const hh = Math.floor(m / 60); if (hh < 24) return `${hh}시간 ${m % 60 ? (m % 60) + '분 ' : ''}전`;
  const d = Math.floor(hh / 24); return d < 30 ? `${d}일 전` : md(ms);
}
export function dday(ms) {
  const d = Math.round((Date.parse(kstDate(ms)) - Date.parse(kstDate())) / 86400e3);
  return d === 0 ? 'D-DAY' : d > 0 ? `D-${d}` : `${-d}일 지남`;
}
export function won(n) { return n ? Number(n).toLocaleString('ko-KR') + '원' : '나눔'; }
/** "YYYY-MM-DD" + "HH:MM" (KST) → epoch ms */
export function kstMs(date, time = '00:00') { return Date.parse(`${date}T${time}:00+09:00`); }
export function dur(min) { min = Math.max(0, Math.round(min)); const h2 = Math.floor(min / 60); return h2 ? `${h2}시간${min % 60 ? ' ' + (min % 60) + '분' : ''}` : `${min}분`; }

// ---- media ------------------------------------------------------------------------------------
/** Resize an image file to ≤ maxSide px JPEG and upload; returns { id, url }. */
export async function uploadImage(file, kind = 'image', maxSide = 1280) {
  const bmp = await createImageBitmap(file).catch(() => null);
  let data, mime = 'image/jpeg';
  if (bmp) {
    const sc = Math.min(1, maxSide / Math.max(bmp.width, bmp.height));
    const c = document.createElement('canvas'); c.width = Math.round(bmp.width * sc); c.height = Math.round(bmp.height * sc);
    c.getContext('2d').drawImage(bmp, 0, 0, c.width, c.height);
    let q = 0.82; data = c.toDataURL(mime, q);
    while (data.length > 1.3e6 && q > 0.4) { q -= 0.12; data = c.toDataURL(mime, q); }
  } else {
    data = await new Promise((res, rej) => { const fr = new FileReader(); fr.onload = () => res(fr.result); fr.onerror = rej; fr.readAsDataURL(file); });
    mime = file.type || mime;
  }
  return api('/api/media', { body: { data: data.split(',')[1], mime, kind } });
}
export async function uploadAudio(blob) {
  const data = await new Promise((res, rej) => { const fr = new FileReader(); fr.onload = () => res(fr.result); fr.onerror = rej; fr.readAsDataURL(blob); });
  return api('/api/media', { body: { data: data.split(',')[1], mime: blob.type || 'audio/webm', kind: 'audio' } });
}
// Resolves with the chosen file, or null when the picker is closed without one (so busy buttons come back).
export function pickFile(accept = 'image/*', capture) {
  return new Promise((res) => {
    let done = false;
    const i = h('input', { type: 'file', accept, capture: capture || null, style: { display: 'none' } });
    const finish = (f) => { if (done) return; done = true; res(f); i.remove(); window.removeEventListener('focus', onFocus); };
    i.onchange = () => finish(i.files[0] || null);
    i.addEventListener('cancel', () => finish(null));
    // browsers without the cancel event: the page gets focus back when the picker closes
    const onFocus = () => setTimeout(() => { if (!i.files?.length) finish(null); }, 4000);
    if (!('oncancel' in i)) window.addEventListener('focus', onFocus);
    document.body.append(i); i.click();
  });
}
/** Ask: take a photo now (camera) or pick one from the album. Resolves with a file or null. */
export function choosePhoto(title = '사진 넣기', hint) {
  return new Promise((res) => {
    let picked = false;
    sheet(title, (close) => {
      const go = (capture) => () => { picked = true; close(); pickFile('image/*', capture).then(res); };
      return h('div', null,
        hint ? h('p', { class: 'muted', style: { margin: '0 0 12px', fontSize: '13.5px' } }, hint) : null,
        h('div', { class: 'photo-choice' },
          h('button', { type: 'button', class: 'btn primary', onclick: go('environment') }, icon('cam'), '지금 찍기'),
          h('button', { type: 'button', class: 'btn', onclick: go(null) }, icon('image'), '앨범에서 고르기')));
    }, { onClose: () => { if (!picked) res(null); } });
  });
}

// ---- geolocation ------------------------------------------------------------------------------
export function locate() {
  return new Promise((res, rej) => {
    if (!navigator.geolocation) return rej(new Error('이 기기에서는 위치를 확인할 수 없어요.'));
    navigator.geolocation.getCurrentPosition((p) => res({ lat: p.coords.latitude, lng: p.coords.longitude, acc: p.coords.accuracy }),
      (e) => rej(new Error(e.code === 1 ? '위치 권한을 허용해 주세요. (브라우저 설정 › 위치)' : '현재 위치를 찾지 못했어요. 잠시 후 다시 시도해 주세요.')),
      { enableHighAccuracy: true, timeout: 12000, maximumAge: 60000 });
  });
}

// ---- icons (inline SVG, static) ---------------------------------------------------------------
const I = {
  // care drawings (24px, round 1.8 strokes) — shown inside the coloured category squircles
  bottle: '<path d="M10 3h4M10.5 3v2.4L9 7.6V19a2 2 0 0 0 2 2h2a2 2 0 0 0 2-2V7.6l-1.5-2.2V3"/><path d="M9 11.5h2.5M9 15h2.5"/>',
  breast: '<path d="M12 19.5s-7-4.3-7-9.6A3.9 3.9 0 0 1 12 7.6a3.9 3.9 0 0 1 7 2.3c0 5.3-7 9.6-7 9.6z"/>',
  pump: '<path d="M7.5 4h9l-1.2 4H8.7z"/><path d="M9 8v2.5a3 3 0 0 0 6 0V8"/><path d="M12 13.5V16"/><rect x="8.5" y="16" width="7" height="5" rx="1.6"/>',
  drop: '<path d="M12 3.5s6 6.3 6 10.4a6 6 0 0 1-12 0c0-4.1 6-10.4 6-10.4z"/><path d="M9.5 14.5a2.6 2.6 0 0 0 2.5 2.4"/>',
  poo: '<path d="M7.5 19.5h9a3 3 0 0 0 .8-5.9 2.9 2.9 0 0 0-2.6-4.1h-.4a2.6 2.6 0 0 0-2.6-3.8c.4 1.6-1.1 2.3-2.2 3.8a2.9 2.9 0 0 0-1.6 4.1 3 3 0 0 0-.4 5.9z"/>',
  diaper: '<path d="M3.5 7h17v2.5a8.5 8.5 0 0 1-17 0z"/><path d="M8.5 7v2.5a3.5 3.5 0 0 0 7 0V7"/>',
  moon: '<path d="M19 14.6A7.6 7.6 0 0 1 9.4 5a7.6 7.6 0 1 0 9.6 9.6z"/><path d="M16 4.5h3l-3 3h3"/>',
  sun: '<circle cx="12" cy="12" r="4"/><path d="M12 3v2M12 19v2M3 12h2M19 12h2M5.6 5.6 7 7M17 17l1.4 1.4M5.6 18.4 7 17M17 7l1.4-1.4"/>',
  thermo: '<path d="M10 14.4V5a2 2 0 0 1 4 0v9.4a4 4 0 1 1-4 0z"/><path d="M12 9.5V17"/>',
  pill: '<g transform="rotate(-40 12 12)"><rect x="3.5" y="8.4" width="17" height="7.2" rx="3.6"/><path d="M12 8.4v7.2"/></g>',
  bowl: '<path d="M3.5 11.5h17a8.5 8.5 0 0 1-17 0z"/><path d="M9 21h6"/><path d="M14 8 18.5 3.5"/>',
  ruler: '<rect x="7" y="3" width="10" height="18" rx="2.5"/><path d="M7 7.5h3M7 11.5h4.5M7 15.5h3"/>',
  bath: '<path d="M3 12h18v1.5a5.5 5.5 0 0 1-5.5 5.5h-7A5.5 5.5 0 0 1 3 13.5z"/><path d="M6 12V6.5a2.5 2.5 0 0 1 4.6-1.4"/><path d="M7 19l-1 2M17 19l1 2"/>',
  note: '<path d="M6 3.5h8.5L18.5 7.5v13H6z"/><path d="M9 11.5h6.5M9 15.5h4"/>',
  heart: '<path d="M12 19.5s-7-4.3-7-9.6A3.9 3.9 0 0 1 12 7.6a3.9 3.9 0 0 1 7 2.3c0 5.3-7 9.6-7 9.6z"/>',
  book: '<path d="M12 6.5C10.3 5 7.8 4.5 4.5 4.8v13.4c3.3-.3 5.8.2 7.5 1.8 1.7-1.6 4.2-2.1 7.5-1.8V4.8c-3.3-.3-5.8.2-7.5 1.7z"/><path d="M12 6.5V20"/>',
  search: '<circle cx="11" cy="11" r="6.5"/><path d="M16 16l4 4"/>',
  ask: '<path d="M4 6.5A2.5 2.5 0 0 1 6.5 4h11A2.5 2.5 0 0 1 20 6.5v8a2.5 2.5 0 0 1-2.5 2.5H10l-4.5 3.5V17A2.5 2.5 0 0 1 4 14.5z"/><path d="M8.5 10.5h.01M12 10.5h.01M15.5 10.5h.01"/>',
  doctor: '<path d="M6 3.5v5a4 4 0 0 0 8 0v-5"/><path d="M10 12.5v2.5a4.5 4.5 0 0 0 9 0v-2"/><circle cx="19" cy="11" r="2"/>',
  today: '<path d="M4 11.5 12 4l8 7.5V20a1 1 0 0 1-1 1h-4.5v-6h-5v6H5a1 1 0 0 1-1-1z"/>',
  chat: '<path d="M4 5h16v11H9l-5 4z"/>',
  cal: '<rect x="3.5" y="5" width="17" height="15" rx="2"/><path d="M3.5 10h17M8 3v4M16 3v4"/>',
  local: '<path d="M12 21s-6.5-6-6.5-11a6.5 6.5 0 0 1 13 0c0 5-6.5 11-6.5 11z"/><circle cx="12" cy="10" r="2.3"/>',
  market: '<path d="M4 8h16l-1.2 11a1 1 0 0 1-1 .9H6.2a1 1 0 0 1-1-.9z"/><path d="M9 8V6a3 3 0 0 1 6 0v2"/>',
  bell: '<path d="M6 16V11a6 6 0 0 1 12 0v5l1.5 2h-15z"/><path d="M10 20a2 2 0 0 0 4 0"/>',
  menu: '<path d="M4 7h16M4 12h16M4 17h16"/>',
  mic: '<rect x="9" y="3" width="6" height="11" rx="3"/><path d="M5.5 11a6.5 6.5 0 0 0 13 0M12 17.5V21"/>',
  cam: '<path d="M4 8h3l1.5-2h7L17 8h3v11H4z"/><circle cx="12" cy="13" r="3.4"/>',
  image: '<rect x="3.5" y="4.5" width="17" height="15" rx="3"/><circle cx="9" cy="10" r="1.6"/><path d="M20.5 16l-5-5-8.5 8.5"/>',
  send: '<path d="M4 12 20 4l-6 16-2.5-6.5z"/>',
  stop: '<rect x="7" y="7" width="10" height="10" rx="1.5"/>',
  play: '<path d="M8 5.5v13l10.5-6.5z"/>',
  back: '<path d="M15 5 8 12l7 7"/>',
  plus: '<path d="M12 5v14M5 12h14"/>',
  speaker: '<path d="M5 9h3l5-4v14l-5-4H5z"/><path d="M16.5 9a4 4 0 0 1 0 6"/>',
  check: '<rect x="4" y="4" width="16" height="16" rx="3"/><path d="m8 12 3 3 5-6"/>',
  chart: '<path d="M4 20h16"/><path d="M7 16v-5M12 16V7M17 16v-8"/>',
  grid: '<rect x="4" y="4" width="6.5" height="6.5" rx="1.5"/><rect x="13.5" y="4" width="6.5" height="6.5" rx="1.5"/><rect x="4" y="13.5" width="6.5" height="6.5" rx="1.5"/><rect x="13.5" y="13.5" width="6.5" height="6.5" rx="1.5"/>',
  more: '<circle cx="5" cy="12" r="1.6"/><circle cx="12" cy="12" r="1.6"/><circle cx="19" cy="12" r="1.6"/>',
};
export function icon(name) {
  const s = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  s.setAttribute('viewBox', '0 0 24 24'); s.setAttribute('fill', 'none'); s.setAttribute('stroke', 'currentColor');
  s.setAttribute('stroke-width', '1.8'); s.setAttribute('stroke-linecap', 'round'); s.setAttribute('stroke-linejoin', 'round');
  s.innerHTML = I[name] || ''; s.setAttribute('aria-hidden', 'true');
  return s;
}

export const CAT_LABEL = { FEEDING: '수유', DIAPER: '기저귀', SLEEP: '잠', BABY_FOOD: '이유식', GROWTH: '키·몸무게', TEMP: '체온', MED: '약', PUMP: '유축', BATH: '목욕', NOTE: '메모' };
// [colour class, drawing]
export const CAT_IC = { FEEDING: ['feed', 'bottle'], PUMP: ['feed', 'pump'], DIAPER: ['diaper', 'diaper'], SLEEP: ['sleep', 'moon'], TEMP: ['health', 'thermo'], MED: ['health', 'pill'], BABY_FOOD: ['food', 'bowl'], GROWTH: ['grow', 'ruler'], BATH: ['grow', 'bath'], NOTE: ['grow', 'note'] };
// a category squircle: catIcon('FEEDING') or catIcon(['feed','bottle'])
export function catIcon(c, extra = '') {
  const [cls, ic] = Array.isArray(c) ? c : (CAT_IC[c] || ['grow', 'note']);
  const el = document.createElement('span'); el.className = `ic ${cls} ${extra}`.trim(); el.append(icon(ic)); return el;
}

// ---- baby pictures ----------------------------------------------------------------------------
// Eight default drawings (a1..a8): a round baby face with a different hat/hair and ground colour.
// Kept as plain SVG so they look the same everywhere and need no download.
export const AVATARS = ['a1', 'a2', 'a3', 'a4', 'a5', 'a6', 'a7', 'a8'];
const AV = {
  a1: ['#d6f4e8', 'sprout'], a2: ['#ece8fb', 'bunny'], a3: ['#fdf3d6', 'curl'], a4: ['#fde6e6', 'bow'],
  a5: ['#e1f1fb', 'beanie'], a6: ['#e9f5df', 'bear'], a7: ['#fbe9dc', 'tuft'], a8: ['#eef0f3', 'cap'],
};
const TOP = {
  sprout: '<path d="M50 30c0-6 0-9 0-12" stroke="#3cc9a0" stroke-width="3" fill="none" stroke-linecap="round"/><path d="M50 20c-7-1-11-6-11-11 7 0 11 4 11 11zM50 20c7-1 11-6 11-11-7 0-11 4-11 11z" fill="#3cc9a0"/>',
  bunny: '<ellipse cx="38" cy="18" rx="6" ry="15" fill="#fff"/><ellipse cx="62" cy="18" rx="6" ry="15" fill="#fff"/><ellipse cx="38" cy="19" rx="2.6" ry="10" fill="#f6c6cf"/><ellipse cx="62" cy="19" rx="2.6" ry="10" fill="#f6c6cf"/>',
  curl: '<path d="M46 29c-2-7 4-11 8-8 3 2 1 6-2 5" stroke="#8a5a3c" stroke-width="3" fill="none" stroke-linecap="round"/>',
  bow: '<path d="M50 27l-11-6v12zM50 27l11-6v12z" fill="#ef8a8a"/><circle cx="50" cy="27" r="3.5" fill="#e0707a"/>',
  beanie: '<path d="M25 47a25 22 0 0 1 50 0z" fill="#64b3e3"/><rect x="23" y="43" width="54" height="8" rx="4" fill="#4a9fd3"/><circle cx="50" cy="23" r="5" fill="#4a9fd3"/>',
  bear: '<circle cx="31" cy="30" r="8" fill="#b58a63"/><circle cx="69" cy="30" r="8" fill="#b58a63"/><circle cx="31" cy="30" r="4" fill="#e8c6a6"/><circle cx="69" cy="30" r="4" fill="#e8c6a6"/>',
  tuft: '<path d="M43 29c1-6 4-9 7-9M50 28c0-5 2-9 5-10M57 29c0-4-1-7-3-9" stroke="#5c4033" stroke-width="2.6" fill="none" stroke-linecap="round"/>',
  cap: '<path d="M27 45a23 20 0 0 1 46 0z" fill="#9a8ae0"/><path d="M71 44h12a4 4 0 0 1 0 6H70z" fill="#8574d6"/>',
};
export function avatarSvg(key) {
  const [bg, top] = AV[key] || AV.a1;
  return `<svg viewBox="0 0 100 100" xmlns="http://www.w3.org/2000/svg" aria-hidden="true"><rect width="100" height="100" fill="${bg}"/>`
    + `<ellipse cx="50" cy="104" rx="34" ry="24" fill="#fff" opacity=".9"/>`
    + `<circle cx="50" cy="56" r="25" fill="#ffe3cf"/><circle cx="25.5" cy="58" r="5" fill="#ffd6bd"/><circle cx="74.5" cy="58" r="5" fill="#ffd6bd"/>`
    + TOP[top]
    + `<circle cx="41" cy="56" r="2.6" fill="#3a2f2a"/><circle cx="59" cy="56" r="2.6" fill="#3a2f2a"/>`
    + `<ellipse cx="35" cy="64" rx="4.5" ry="2.8" fill="#ffb3a7" opacity=".7"/><ellipse cx="65" cy="64" rx="4.5" ry="2.8" fill="#ffb3a7" opacity=".7"/>`
    + `<path d="M45 65q5 4.5 10 0" stroke="#3a2f2a" stroke-width="2.2" fill="none" stroke-linecap="round"/></svg>`;
}
/** AI베베's face (same drawing as /app/bebe.svg), inline so the floating button needs no download. */
export function bebeSvg() {
  return '<svg viewBox="0 0 100 100" xmlns="http://www.w3.org/2000/svg" aria-hidden="true"><circle cx="50" cy="50" r="50" fill="#7ddcbc"/><circle cx="46" cy="58" r="26" fill="#ffe3cf"/><circle cx="20.5" cy="60" r="5" fill="#ffd6bd"/><circle cx="71.5" cy="60" r="5" fill="#ffd6bd"/><path d="M46 32V21" stroke="#0d7556" stroke-width="3.2" stroke-linecap="round"/><path d="M46 23c-7-1-11-6-11-11 7 0 11 4 11 11zM46 23c7-1 11-6 11-11-7 0-11 4-11 11z" fill="#0d7556"/><circle cx="37" cy="57" r="2.8" fill="#3a2f2a"/><circle cx="55" cy="57" r="2.8" fill="#3a2f2a"/><ellipse cx="31" cy="66" rx="4.5" ry="2.8" fill="#ffb3a7" opacity=".75"/><ellipse cx="61" cy="66" rx="4.5" ry="2.8" fill="#ffb3a7" opacity=".75"/><path d="M41 67q5 4.5 10 0" stroke="#3a2f2a" stroke-width="2.3" fill="none" stroke-linecap="round"/><path d="M70 22h18a6 6 0 0 1 6 6v8a6 6 0 0 1-6 6h-9l-6 5v-5h-3a6 6 0 0 1-6-6v-8a6 6 0 0 1 6-6z" fill="#fff"/><circle cx="73" cy="32" r="2" fill="#0d7556"/><circle cx="79" cy="32" r="2" fill="#0d7556"/><circle cx="85" cy="32" r="2" fill="#0d7556"/></svg>';
}
/** Default picture for a baby who has none yet: spread siblings over different drawings. */
export function defaultAvatar(b) {
  const i = (S.me?.babies || []).findIndex((x) => x.id === b?.id);
  return AVATARS[(i < 0 ? 0 : i) % AVATARS.length];
}
/** Round baby picture: the uploaded photo, else the chosen drawing, else a default drawing. */
export function babyAvatar(b, size = 40) {
  const el = h('span', { class: 'bav', style: { width: size + 'px', height: size + 'px' } });
  if (b?.photo_url) el.append(h('img', { src: b.photo_url, alt: '', loading: 'lazy' }));
  else el.innerHTML = avatarSvg(b?.avatar || defaultAvatar(b));
  return el;
}
