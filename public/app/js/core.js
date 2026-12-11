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

/** Bottom sheet. content: Node or (close) => Node. Returns close(). */
export function sheet(title, content, opts = {}) {
  const bg = h('div', { class: 'sheet-bg' });
  const close = () => { bg.remove(); document.removeEventListener('keydown', esc); opts.onClose?.(); };
  const esc = (e) => { if (e.key === 'Escape') close(); };
  const body = typeof content === 'function' ? content(close) : content;
  bg.append(h('div', { class: 'sheet', role: 'dialog', 'aria-label': title }, h('div', { class: 'grab' }), title ? h('h3', null, title) : null, body));
  bg.addEventListener('click', (e) => { if (e.target === bg) close(); });
  document.addEventListener('keydown', esc);
  document.body.append(bg);
  setTimeout(() => bg.querySelector('input:not([type=hidden]),textarea,select')?.focus?.(), 60);
  return close;
}
export function confirmSheet(title, msg, okLabel = '확인', danger = false) {
  return new Promise((res) => {
    sheet(title, (close) => h('div', null, h('p', { class: 'ink2' }, msg), h('div', { class: 'actions' },
      h('button', { class: 'btn', onclick: () => { close(); res(false); } }, '취소'),
      h('button', { class: 'btn ' + (danger ? 'danger' : 'primary'), onclick: () => { close(); res(true); } }, okLabel))), { onClose: () => res(false) });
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
export function pickFile(accept = 'image/*', capture) {
  return new Promise((res) => {
    const i = h('input', { type: 'file', accept, capture: capture || null, style: { display: 'none' } });
    i.onchange = () => { res(i.files[0] || null); i.remove(); };
    document.body.append(i); i.click();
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
  today: '<path d="M4 11.5 12 4l8 7.5V20a1 1 0 0 1-1 1h-4.5v-6h-5v6H5a1 1 0 0 1-1-1z"/>',
  chat: '<path d="M4 5h16v11H9l-5 4z"/>',
  cal: '<rect x="3.5" y="5" width="17" height="15" rx="2"/><path d="M3.5 10h17M8 3v4M16 3v4"/>',
  local: '<path d="M12 21s-6.5-6-6.5-11a6.5 6.5 0 0 1 13 0c0 5-6.5 11-6.5 11z"/><circle cx="12" cy="10" r="2.3"/>',
  market: '<path d="M4 8h16l-1.2 11a1 1 0 0 1-1 .9H6.2a1 1 0 0 1-1-.9z"/><path d="M9 8V6a3 3 0 0 1 6 0v2"/>',
  bell: '<path d="M6 16V11a6 6 0 0 1 12 0v5l1.5 2h-15z"/><path d="M10 20a2 2 0 0 0 4 0"/>',
  menu: '<path d="M4 7h16M4 12h16M4 17h16"/>',
  mic: '<rect x="9" y="3" width="6" height="11" rx="3"/><path d="M5.5 11a6.5 6.5 0 0 0 13 0M12 17.5V21"/>',
  cam: '<path d="M4 8h3l1.5-2h7L17 8h3v11H4z"/><circle cx="12" cy="13" r="3.4"/>',
  send: '<path d="M4 12 20 4l-6 16-2.5-6.5z"/>',
  stop: '<rect x="7" y="7" width="10" height="10" rx="1.5"/>',
  back: '<path d="M15 5 8 12l7 7"/>',
  plus: '<path d="M12 5v14M5 12h14"/>',
  speaker: '<path d="M5 9h3l5-4v14l-5-4H5z"/><path d="M16.5 9a4 4 0 0 1 0 6"/>',
  more: '<circle cx="5" cy="12" r="1.6"/><circle cx="12" cy="12" r="1.6"/><circle cx="19" cy="12" r="1.6"/>',
};
export function icon(name) {
  const s = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  s.setAttribute('viewBox', '0 0 24 24'); s.setAttribute('fill', 'none'); s.setAttribute('stroke', 'currentColor');
  s.setAttribute('stroke-width', '1.8'); s.setAttribute('stroke-linecap', 'round'); s.setAttribute('stroke-linejoin', 'round');
  s.innerHTML = I[name] || ''; s.setAttribute('aria-hidden', 'true');
  return s;
}

export const CAT_LABEL = { FEEDING: '수유', DIAPER: '기저귀', SLEEP: '수면', BABY_FOOD: '이유식', GROWTH: '성장', TEMP: '체온', MED: '투약', PUMP: '유축', BATH: '목욕', NOTE: '메모' };
export const CAT_IC = { FEEDING: ['feed', '유'], PUMP: ['feed', '축'], DIAPER: ['diaper', '변'], SLEEP: ['sleep', '잠'], TEMP: ['health', '℃'], MED: ['health', '약'], BABY_FOOD: ['food', '식'], GROWTH: ['food', '키'], BATH: ['etc', '욕'], NOTE: ['etc', '글'] };
