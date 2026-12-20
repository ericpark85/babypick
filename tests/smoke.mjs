// End-to-end API smoke test against a running `wrangler dev` (default http://localhost:8800).
// Usage: node tests/smoke.mjs [base]
const BASE = process.argv[2] || 'http://localhost:8800';
let pass = 0, fail = 0;
const t0 = Date.now();
function check(name, cond, extra) {
  if (cond) { pass++; console.log('  ok  ', name); }
  else { fail++; console.log('  FAIL', name, extra !== undefined ? JSON.stringify(extra).slice(0, 400) : ''); }
}
async function api(method, path, body, token, headers = {}) {
  const h = { ...headers };
  if (body !== undefined) h['content-type'] = 'application/json';
  if (token) h.authorization = 'Bearer ' + token;
  const r = await fetch(BASE + path, { method, headers: h, body: body !== undefined ? JSON.stringify(body) : undefined });
  let j = null; const txt = await r.text();
  try { j = JSON.parse(txt); } catch { j = { raw: txt.slice(0, 200) }; }
  return { s: r.status, j };
}
const rnd = Math.random().toString(36).slice(2, 8);
const ymd = (d) => new Date(Date.now() + 9 * 3600e3 - d * 86400e3).toISOString().slice(0, 10);

console.log('health/config');
let r = await api('GET', '/api/health'); check('health', r.s === 200 && r.j.ok, r.j);
r = await api('GET', '/api/config'); check('config', r.s === 200 && Array.isArray(r.j.market_categories), r.j);
r = await api('GET', '/api/me'); check('me needs auth → 401', r.s === 401, r);

console.log('auth');
r = await api('POST', '/api/auth/signup', { email: `mom${rnd}@example.com`, password: 'short', consent: true }); check('short pw rejected', r.s === 400, r.j);
r = await api('POST', '/api/auth/signup', { email: `mom${rnd}@example.com`, password: 'password123' }); check('no consent rejected', r.s === 400, r.j);
r = await api('POST', '/api/auth/signup', { email: `mom${rnd}@example.com`, password: 'password123', name: '지은', consent: true });
check('signup', r.s === 200 && r.j.tokens?.access, r.j);
const A = r.j.tokens?.access, AR = r.j.tokens?.refresh;
r = await api('POST', '/api/auth/signup', { email: `mom${rnd}@example.com`, password: 'password123', consent: true }); check('dup signup 409', r.s === 409, r.j);
r = await api('POST', '/api/auth/login', { email: `mom${rnd}@example.com`, password: 'wrongpass1' }); check('wrong pw 401', r.s === 401, r.j);
r = await api('POST', '/api/auth/login', { email: `MOM${rnd}@example.com`, password: 'password123' }); check('login (case-insensitive)', r.s === 200 && r.j.tokens, r.j);
r = await api('POST', '/api/auth/refresh', { refresh: AR }); check('refresh', r.s === 200 && r.j.tokens?.access, r.j);
r = await api('POST', '/api/auth/signup', { email: `dad${rnd}@example.com`, password: 'password123', name: '민준', consent: true });
const B = r.j.tokens?.access;
r = await api('POST', '/api/auth/signup', { email: `helper${rnd}@example.com`, password: 'password123', name: '이모님', consent: true });
const H = r.j.tokens?.access;

console.log('baby/family');
r = await api('POST', '/api/babies', { name: '콩이', birth_date: ymd(40), gender: 'F', birth_weight_g: 3200, allergies: '우유' }, A);
check('create baby', r.s === 200 && r.j.id, r.j);
const BABY = r.j.id;
r = await api('POST', '/api/babies', { name: 'x', birth_date: '2999-01-01' }, A); check('future birth rejected', r.s === 400, r.j);
r = await api('GET', '/api/me', undefined, A);
check('me has family + baby', r.s === 200 && r.j.family_id && (r.j.babies || []).length === 1, Object.keys(r.j));
check('age D+ shown', JSON.stringify(r.j).includes('"days"'), r.j);
// baby pictures + twins
const PNG = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==';
r = await api('POST', '/api/media', { data: PNG, mime: 'image/png', kind: 'photo' }, A); check('upload baby photo', r.s === 200 && r.j.id, r.j);
const PHOTO = r.j.id;
r = await api('POST', '/api/babies', { name: '콩콩', birth_date: ymd(40), avatar: 'a2', photo_id: PHOTO }, A); check('add twin with photo', r.s === 200 && r.j.id, r.j);
const TWIN = r.j.id;
r = await api('GET', '/api/me', undefined, A);
const tw = (r.j.babies || []).find((b) => b.id === TWIN);
check('twin listed with photo + avatar', r.j.babies.length === 2 && tw?.photo_url?.startsWith('/api/media/') && tw.avatar === 'a2', r.j.babies);
r = await api('GET', tw.photo_url); check('baby photo served', r.s === 200, r.s);
r = await api('PATCH', '/api/babies/' + BABY, { avatar: 'a5' }, A); check('set default picture', r.s === 200, r.j);
r = await api('PATCH', '/api/babies/' + BABY, { avatar: 'evil"><script>' }, A); check('unknown picture ignored', r.s === 200, r.j);
r = await api('GET', '/api/me', undefined, A); check('bad avatar not stored', r.j.babies.find((b) => b.id === BABY).avatar === null, r.j.babies);
r = await api('POST', '/api/media', { data: PNG, mime: 'image/png', kind: 'photo' }, H);
r = await api('PATCH', '/api/babies/' + BABY, { photo_id: r.j.id }, A); check("someone else's photo refused", r.s === 403, r.j);
// 육아정보: weekly weaning plan, and the photo-read endpoint (model may be off locally → 503, never a crash)
r = await api('GET', '/api/foods?baby_id=' + BABY, undefined, A); check('foods returns a 7-day plan', r.s === 200 && r.j.plan?.days?.length === 7 && 'meals_per_day' in r.j.plan, r.j.plan);
r = await api('POST', '/api/media', { data: PNG, mime: 'image/png', kind: 'photo' }, H);
r = await api('POST', '/api/scan', { image_id: r.j.id }, A); check("scan refuses someone else's photo", r.s === 403 || r.s === 404, r);
r = await api('POST', '/api/scan', {}, A); check('scan needs a photo', r.s === 400, r.j);
r = await api('POST', '/api/voice/stt', { audio_id: PHOTO }, A); check('voice: speech-to-text refuses a photo', r.s === 400, r.j);
r = await api('POST', '/api/scan', { image_id: PHOTO, kind: 'bottle' }, A); check('scan: own photo read or model-off message', r.s === 200 ? r.j.category === 'FEEDING' : (r.s === 503 && /AI베베/.test(r.j.error || r.j.message || '')), r);
r = await api('PATCH', '/api/babies/' + TWIN, { archive: true }, A); check('archive twin', r.s === 200, r.j);
r = await api('PATCH', '/api/me', { current_baby_id: BABY }, A);
r = await api('GET', '/api/schedules?baby_id=' + BABY, undefined, A);
const sch = r.j.items || r.j.schedules || [];
check('auto NIP schedules', r.s === 200 && sch.length >= 20, { n: sch.length, s: r.s, j: r.j });
check('BCG present', sch.some(x => (x.code || '').startsWith('BCG')), sch.slice(0, 3));
r = await api('POST', '/api/family/invites', { role: 'PARENT', label: '아빠' }, A); check('invite parent', r.s === 200 && r.j.code, r.j);
const CODE = r.j.code;
r = await api('POST', '/api/family/invites', { role: 'HELPER', label: '이모님' }, A); const HCODE = r.j.code;
r = await api('POST', '/api/family/join', { code: 'WRONG123' }, B); check('bad code rejected', r.s >= 400, r.j);
r = await api('POST', '/api/family/join', { code: CODE }, B); check('dad joins', r.s === 200, r.j);
r = await api('POST', '/api/family/join', { code: HCODE }, H); check('helper joins', r.s === 200, r.j);
r = await api('POST', '/api/family/invites', { role: 'HELPER', label: '자기 코드' }, A);
r = await api('POST', '/api/family/join', { code: r.j.code }, A); check('admin cannot re-join own family with a code', r.s === 400, r.j);
r = await api('GET', '/api/me', undefined, A); check('admin keeps admin role', r.j.family_role === 'ADMIN', r.j.family_role);
r = await api('GET', '/api/family', undefined, A); check('members = 3', (r.j.members || []).length === 3, r.j);
const helperMember = (r.j.members || []).find(m => m.role === 'HELPER');

console.log('care');
r = await api('POST', '/api/care', { baby_id: BABY, category: 'FEEDING', value: { type: 'formula', ml: 120 } }, B); check('dad logs formula', r.s === 200, r.j);
r = await api('POST', '/api/care', { baby_id: BABY, category: 'FEEDING', value: { type: 'formula', ml: 9000 } }, B); check('absurd ml rejected', r.s === 400, r.j);
r = await api('POST', '/api/care', { baby_id: BABY, category: 'DIAPER', value: { pee: true, poo: true, color: 'yellow' } }, A); check('diaper', r.s === 200, r.j);
r = await api('POST', '/api/care', { baby_id: BABY, category: 'DIAPER', value: { pee: false, poo: true, color: '갈색', texture: '묽음', amount: '많음', pee_amount: 'lots' } }, A);
check('diaper keeps stool amount, drops unknown pee amount', r.s === 200 && r.j.log?.value?.amount === '많음' && !r.j.log?.value?.pee_amount && /갈색·묽음·많음/.test(r.j.log?.text || ''), r.j);
const LOGID = r.j.id || r.j.log?.id;
r = await api('POST', '/api/care', { baby_id: BABY, category: 'TEMP', value: { c: 38.4 } }, A);
check('fever log → red flag (D+40)', r.s === 200 && (r.j.log?.alerts || []).length > 0, r.j);
r = await api('POST', '/api/care/sync', { baby_id: BABY, items: [{ client_id: 'c1', category: 'SLEEP', value: {}, logged_at: Date.now() - 3600e3, end_at: Date.now() - 1800e3 }, { client_id: 'c1', category: 'SLEEP', value: {}, logged_at: Date.now() - 3600e3 }] }, A);
check('offline sync dedupes client_id', r.s === 200, r.j);
r = await api('GET', '/api/care?baby_id=' + BABY, undefined, A); check('list logs', r.s === 200 && (r.j.logs || []).length >= 4, r.j);
check('offline sleep keeps its time', (r.j.logs || []).some(l => l.source === 'OFFLINE' && l.end_at > l.logged_at), r.j.logs?.filter(l=>l.source==='OFFLINE'));
r = await api('GET', '/api/summary?baby_id=' + BABY, undefined, A); check('summary', r.s === 200 && r.j.today, r.j);
if (LOGID) { r = await api('DELETE', '/api/care/' + LOGID, undefined, H); check('helper cannot delete others?', r.s === 403 || r.s === 200, r.j); }
r = await api('GET', '/api/growth?baby_id=' + BABY, undefined, H); check('helper blocked from growth', r.s === 403, r.j);
r = await api('GET', '/api/growth?baby_id=' + BABY, undefined, A); check('growth percentiles', r.s === 200, r.j);
r = await api('POST', '/api/care', { baby_id: BABY, category: 'GROWTH', value: { weight_kg: 4.6, height_cm: 55 } }, A); check('growth log', r.s === 200, r.j);
r = await api('GET', '/api/notifications', undefined, B); check('dad got fever notification', r.s === 200 && JSON.stringify(r.j).includes('redflag'), r.j);
{ const unreadN = r.j.notifications.filter((n) => !n.read_at).length;
  r = await api('GET', '/api/notifications/unread', undefined, B); check('unread count matches the list', r.s === 200 && r.j.unread === unreadN && unreadN > 0, r.j);
  await api('POST', '/api/notifications/read', {}, B);
  r = await api('GET', '/api/notifications/unread', undefined, B); check('unread 0 after reading', r.j.unread === 0, r.j); }

console.log('chat (rule parser; AI may be off)');
r = await api('POST', '/api/chat', { text: '방금 분유 160 먹고 쉬 했어', baby_id: BABY }, A);
check('chat-to-log', r.s === 200 && (r.j.cards || []).some(c => c.type === 'log'), r.j);
r = await api('POST', '/api/chat', { text: '아기가 열이 38.5도에 숨을 헐떡여요', baby_id: BABY }, A);
check('chat red flag card', r.s === 200 && (r.j.cards || []).some(c => c.type === 'redflag'), r.j);
r = await api('GET', '/api/chat/sessions', undefined, A); check('sessions', r.s === 200 && (r.j.items || r.j.sessions || []).length >= 1, r.j);

console.log('schedules');
r = await api('POST', '/api/schedules', { baby_id: BABY, title: '소아과 검진', start_at: ymd(-3) + ' 10:30', type: 'CHECKUP' }, A); check('create schedule', r.s === 200, r.j);
const SID = r.j.id;
r = await api('POST', '/api/schedules', { baby_id: BABY, title: '소아과 검진', start_at: ymd(-3) + ' 10:30', type: 'CHECKUP' }, A); check('duplicate schedule not re-inserted', r.s === 200 && r.j.id === SID, r.j);
const hep = sch.find(x => x.code === 'HepB-2');
if (hep) { r = await api('POST', `/api/schedules/${hep.id}/complete`, { date: ymd(0) }, A); check('complete vaccine dose', r.s === 200, r.j); }
r = await api('POST', '/api/supplies', { name: '기저귀 2단계', quantity: 120 }, A); check('supply', r.s === 200, r.j);

console.log('report');
r = await api('POST', '/api/reports', { baby_id: BABY, days: 7, questions: '열이 자주 나요' }, A); check('report create', r.s === 200 && r.j.id, r.j);
const RID = r.j.id;
r = await api('POST', `/api/reports/${RID}/share`, { password: '1234' }, A); check('share link', r.s === 200 && r.j.url, r.j);
const TOK = (r.j.url || '').split('#s=')[1];
r = await api('GET', '/api/r/' + TOK); check('shared needs password', r.s === 401, r.j);
r = await api('GET', '/api/r/' + TOK, undefined, null, { 'x-report-password': '0000' }); check('wrong report password', r.s === 401, r.j);
r = await api('GET', '/api/r/' + TOK, undefined, null, { 'x-report-password': '1234' }); check('shared with password', r.s === 200 && r.j.data, r.j);

console.log('location & market & local');
r = await api('GET', '/api/market/feed', undefined, A); check('market needs neighborhood (412)', r.s === 412, r.j);
r = await api('POST', '/api/me/location', { lat: 37.5172, lng: 127.0473 }, A); check('verify neighborhood', r.s === 200, r.j);
r = await api('POST', '/api/me/location', { lat: 37.5165, lng: 127.0480 }, B);
r = await api('POST', '/api/me/location', { lat: 35.68, lng: 139.76 }, A); check('outside Korea rejected', r.s === 400, r.j);
r = await api('POST', '/api/market/items', { title: '개봉 분유 반통 팝니다', category: 'feeding', price: 0, description: '깨끗해요', months_from: 0, months_to: 12, images: [] }, A); check('banned opened formula blocked', r.s === 422, r.j);
r = await api('POST', '/api/market/items', { title: '아기띠 판매', category: 'carrier', price: 30000, description: '3개월 사용', months_from: 0, months_to: 24, images: [], door: true }, A); check('market create', r.s === 200 && r.j.id, r.j);
const ITEM = r.j.id;
r = await api('GET', '/api/market/feed', undefined, B); check('dad sees item in feed', r.s === 200 && (r.j.items || []).some(x => x.id === ITEM), r.j);
r = await api('POST', '/api/auth/signup', { email: `buyer${rnd}@example.com`, password: 'password123', name: '이웃', consent: true });
const C = r.j.tokens.access;
await api('POST', '/api/me/location', { lat: 37.518, lng: 127.046 }, C);
r = await api('POST', `/api/market/items/${ITEM}/chat`, undefined, C); check('buyer starts chat', r.s === 200 && r.j.chat_id, r.j);
const CH = r.j.chat_id;
r = await api('POST', `/api/market/chats/${CH}/messages`, { body: '010-1234-5678로 연락주세요' }, C); check('chat message', r.s === 200, r.j);
r = await api('GET', `/api/market/chats/${CH}`, undefined, A); check('seller reads chat', r.s === 200 && (r.j.messages || r.j.items || []).length >= 1, r.j);
r = await api('POST', `/api/market/chats/${CH}/appointment`, { at: ymd(-2) + ' 15:00', place: '역삼역 2번출구' }, A); check('appointment', r.s === 200, r.j);
r = await api('GET', `/api/market/chats/${CH}`, undefined, H); check('helper cannot read others chat', r.s === 403 || r.s === 404, r.j);
r = await api('GET', '/api/local/places', undefined, A); check('places list', r.s === 200, r.j);
r = await api('POST', '/api/community/posts', { title: '역삼 소아과 추천', body: '제 번호는 010-9999-8888 이에요', board: 'free' }, A); check('community post', r.s === 200, r.j);
const PID = r.j.id;
r = await api('GET', '/api/community/posts', undefined, B); check('community list', r.s === 200, r.j);
check('phone masked in post', !JSON.stringify(r.j).includes('9999-8888'), r.j);
r = await api('POST', `/api/community/posts/${PID}/comments`, { body: '좋은 정보 감사해요' }, B); check('comment', r.s === 200, r.j);
r = await api('POST', '/api/report', { target_type: 'post', target_id: PID, reason: 'spam' }, C); check('report post', r.s === 200, r.j);

r = await api('GET', `/api/stats?baby_id=${BABY}&from=2000-01-01&to=2999-01-01`, undefined, A); check('stats: range capped at 62 days, not past today', r.s === 200 && r.j.days?.length === 62 && r.j.days.at(-1).date <= new Date(Date.now() + 9 * 3600e3).toISOString().slice(0, 10), r.j.days?.length);
r = await api('GET', `/api/stats?baby_id=${BABY}`, undefined, A); check('stats: default last 7 days with totals', r.s === 200 && r.j.days?.length === 7 && r.j.days.some((d) => d.feeds > 0), r.j);
check('stats: insight for the report (rhythm by hour, feeds, who recorded)', r.j.insight?.hours?.sleep?.length === 24 && r.j.insight.hours.feeds.length === 24 && r.j.insight.feed?.n > 0 && Array.isArray(r.j.insight.who) && 'growth' in r.j.insight, r.j.insight);
r = await api('GET', `/api/stats?baby_id=${BABY}`, undefined, C); check('stats: other family blocked', r.s >= 400 && r.s < 500, r.j);
console.log('AI 베이비시터 · 24시간 알림');
r = await api('GET', '/api/sitter?baby_id=' + BABY, undefined, A); check('sitter todos', r.s === 200 && Array.isArray(r.j.todos) && Array.isArray(r.j.analysis) && r.j.briefing?.title && r.j.alerts?.on === true, r.j);
r = await api('GET', '/api/sitter?baby_id=' + BABY, undefined, C); check('sitter: other family blocked', r.s >= 400 && r.s < 500 && !r.j.todos, r.j);
r = await api('PATCH', '/api/sitter/alerts', { night: false }, A); check('alert prefs', r.s === 200, r.j);
r = await api('GET', '/api/sitter?baby_id=' + BABY, undefined, A); check('night pref saved', r.j.alerts?.night === false, r.j);
r = await api('GET', '/api/push/key'); check('vapid key', r.s === 200 && /^[A-Za-z0-9_-]{80,}$/.test(r.j.key || ''), r.j);
r = await api('POST', '/api/push/subscribe', { endpoint: 'https://evil.example/push', keys: { auth: 'x', p256dh: 'y' } }, A); check('push: unknown host refused', r.s === 400, r.j);
r = await api('POST', '/api/push/subscribe', { endpoint: 'http://fcm.googleapis.com/x', keys: { auth: 'x', p256dh: 'y' } }, A); check('push: http refused', r.s === 400, r.j);
const EP = 'https://fcm.googleapis.com/fcm/send/smoke-' + Date.now();
r = await api('POST', '/api/push/subscribe', { endpoint: EP, keys: { auth: 'smoke-auth', p256dh: 'BKsmoke' } }); check('push subscribe needs login', r.s === 401, r.j);
r = await api('POST', '/api/push/subscribe', { endpoint: EP, keys: { auth: 'smoke-auth', p256dh: 'BKsmoke' } }, A); check('push subscribe', r.s === 200, r.j);
r = await api('POST', '/api/push/pending', { endpoint: EP, auth: 'wrong' }); check('push pending: wrong secret', r.s === 404, r.j);
r = await api('POST', '/api/push/pending', { endpoint: EP, auth: 'smoke-auth' }); check('push pending', r.s === 200 && r.j.title, r.j);
r = await api('DELETE', '/api/push/subscribe', { endpoint: EP }, A); check('push unsubscribe', r.s === 200, r.j);
r = await api('POST', '/api/push/pending', { endpoint: EP, auth: 'smoke-auth' }); check('push pending after unsubscribe', r.s === 404, r.j);

console.log('voice');
{
  const wav = Buffer.concat([Buffer.from('RIFF'), Buffer.from([36, 8, 0, 0]), Buffer.from('WAVEfmt '), Buffer.from([16, 0, 0, 0, 1, 0, 1, 0, 0x40, 0x1f, 0, 0, 0x80, 0x3e, 0, 0, 2, 0, 16, 0]), Buffer.from('data'), Buffer.from([0, 8, 0, 0]), Buffer.alloc(2048)]).toString('base64');
  r = await api('POST', '/api/media', { data: wav, mime: 'audio/wav', kind: 'audio' }, A); const AUD = r.j.id;
  r = await api('POST', '/api/voice/clips', { baby_id: BABY, audio_id: AUD, text: '엄마 사랑해', duration_ms: 1200 }, A); check('voice: save clip with name', r.s === 200 && r.j.clip?.text === '엄마 사랑해' && r.j.clip.url, r.j);
  const VC = r.j.clip?.id;
  r = await api('POST', '/api/voice/clips', { baby_id: BABY, audio_id: PHOTO }, A); check('voice: photo is not a voice', r.s === 400, r.j);
  r = await api('POST', '/api/voice/say', { baby_id: BABY, text: '엄마 사랑해 까까' }, A); check('voice: say finds clip and reports missing', r.s === 200 && r.j.parts[0]?.clip?.id === VC && r.j.missing.join() === '까까', r.j);
  r = await api('GET', '/api/voice/clips?baby_id=' + BABY, undefined, B); check('voice: family member sees clips', r.s === 200 && r.j.clips.length === 1, r.j);
  r = await api('GET', '/api/voice/clips?baby_id=' + BABY, undefined, C); check('voice: other family blocked', r.s >= 400 && r.s < 500 && !r.j.clips, r.j);
  r = await api('DELETE', '/api/voice/clips/' + VC, undefined, C); check('voice: other family cannot delete', r.s >= 400 && r.s < 500, r.j);
  r = await api('PATCH', '/api/voice/clips/' + VC, { text: '사랑해' }, A); check('voice: rename', r.s === 200 && r.j.clip.text === '사랑해', r.j);
  r = await api('DELETE', '/api/voice/clips/' + VC, undefined, A); check('voice: delete', r.s === 200, r.j);
  r = await api('POST', '/api/voice/say', { baby_id: BABY, text: '사랑해' }, A); check('voice: deleted clip not used', r.s === 200 && r.j.missing.join() === '사랑해', r.j);
}

console.log('talk (아이와 대화하기)');
{
  const wav = Buffer.concat([Buffer.from('RIFF'), Buffer.from([36, 8, 0, 0]), Buffer.from('WAVEfmt '), Buffer.from([16, 0, 0, 0, 1, 0, 1, 0, 0x40, 0x1f, 0, 0, 0x80, 0x3e, 0, 0, 2, 0, 16, 0]), Buffer.from('data'), Buffer.from([0, 8, 0, 0]), Buffer.alloc(2048)]).toString('base64');
  r = await api('GET', '/api/talk?baby_id=' + BABY, undefined, A); check('talk: empty chat', r.s === 200 && Array.isArray(r.j.messages) && r.j.learn && Array.isArray(r.j.own), r.j);
  r = await api('POST', '/api/talk/say', { baby_id: BABY, text: '' }, A); check('talk: empty line refused', r.s === 400, r.j);
  r = await api('POST', '/api/talk/say', { baby_id: BABY, text: '엄마 사랑해' }, A); check('talk: say keeps the line, babble for unrecorded words', r.s === 200 && r.j.message?.who === 'parent' && r.j.parts.every((p) => p.babble) && r.j.message.voice === 'own:0,babble:2', r.j);
  r = await api('POST', '/api/talk/say', { baby_id: BABY, text: '엄마 사랑해', replay: true }, A); check('talk: replay keeps nothing', r.s === 200 && !r.j.message && r.j.parts.length === 2, r.j);
  r = await api('POST', '/api/media', { data: wav, mime: 'audio/wav', kind: 'audio' }, A); const AUD = r.j.id;
  r = await api('POST', '/api/talk/listen', { baby_id: BABY, audio_id: AUD, duration_ms: 900, units: [[0, 300, 410], [400, 20, 0], ['x']], kind: 'babble' }, A);
  check('talk: listen (no AI) writes a gentle babble line and keeps the clip', r.s === 200 && r.j.message?.who === 'baby' && r.j.message.text === '(옹알옹알)' && r.j.message.meaning && r.j.clip?.units?.length === 1, r.j);
  const BM = r.j.message?.id, CLIP = r.j.clip?.id;
  r = await api('POST', '/api/talk/listen', { baby_id: BABY, audio_id: PHOTO }, A); check('talk: listen refuses a photo', r.s === 400, r.j);
  r = await api('PATCH', '/api/talk/messages/' + BM, { text: '', meaning: 'x' }, A); check('talk: teach needs the word', r.s === 400, r.j);
  r = await api('PATCH', '/api/talk/messages/' + BM, { text: '까까', meaning: '과자 주세요' }, C); check('talk: other family cannot teach', r.s >= 400 && r.s < 500, r.j);
  r = await api('PATCH', '/api/talk/messages/' + BM, { text: '까까', meaning: '과자 주세요' }, A); check('talk: teach a word', r.s === 200 && r.j.message.learned && r.j.word?.said === '까까', r.j);
  r = await api('GET', '/api/voice/clips?baby_id=' + BABY, undefined, A); check('talk: taught word names the clip', r.s === 200 && r.j.clips.some((c) => c.id === CLIP && c.text === '까까'), r.j);
  r = await api('POST', '/api/talk/say', { baby_id: BABY, text: '까까 먹자' }, A); check('talk: the child\'s own word is played from the recording', r.s === 200 && r.j.parts[0]?.clip?.id === CLIP && r.j.parts[1]?.babble === '먹자', r.j);
  r = await api('GET', '/api/talk?baby_id=' + BABY, undefined, B); check('talk: family sees chat, words and own pieces', r.s === 200 && r.j.messages.length === 3 && r.j.words.length === 1 && r.j.learn.pieces === 1 && r.j.own.length === 1, r.j);
  r = await api('GET', '/api/talk?baby_id=' + BABY, undefined, C); check('talk: other family blocked', r.s >= 400 && r.s < 500, r.j);
  const PM = (await api('GET', '/api/talk?baby_id=' + BABY, undefined, A)).j.messages.find((m) => m.who === 'parent')?.id;
  r = await api('PATCH', '/api/talk/messages/' + PM, { text: '엄마' }, A); check('talk: only the child\'s lines can be taught', r.s === 400, r.j);
  r = await api('DELETE', '/api/talk/words/' + (await api('GET', '/api/talk?baby_id=' + BABY, undefined, A)).j.words[0].id, undefined, A); check('talk: forget a word', r.s === 200, r.j);
  r = await api('DELETE', '/api/talk/messages/' + BM, undefined, A); check('talk: delete a line', r.s === 200, r.j);
  r = await api('DELETE', '/api/voice/clips/' + CLIP, undefined, A);
  r = await api('GET', '/voicebank/baby.json'); check('talk: baby voice bank is served', r.s === 200 && r.j.units?.length > 50, r.s);
}

console.log('studio');
{
  const sleep = (ms) => new Promise((r2) => setTimeout(r2, ms));
  const MOCK = process.env.MOCK || 'http://127.0.0.1:8813';
  const setPay = (j) => fetch(MOCK + '/portone/set', { method: 'POST', body: JSON.stringify(j) });
  r = await api('GET', '/api/studio?baby_id=' + BABY, undefined, A); check('studio: info', r.s === 200 && r.j.motions?.length === 5 && r.j.paid?.balance === 0 && r.j.paid?.cost === 150, r.j);
  const enabled = r.j.paid?.enabled, payOn = r.j.paid?.pay;
  r = await api('GET', '/api/credits', undefined, A); check('credits: wallet', r.s === 200 && r.j.balance === 0 && r.j.packs?.length === 3 && r.j.features?.[0]?.credits === 150, r.j);
  r = await api('POST', '/api/studio/jobs', { baby_id: BABY, photo_id: PHOTO, motion: 'smile' }, A);
  if (!enabled) check('studio: off without key → 503', r.s === 503, r.j);
  if (!payOn) { r = await api('POST', '/api/credits/pay', { pack: 'c5' }, A); check('credits: pay off without secret → 503', r.s === 503, r.j); }
  if (enabled && payOn) {
    check('studio: consent required', r.s === 400, r.j);
    r = await api('POST', '/api/studio/jobs', { baby_id: BABY, photo_id: PHOTO, motion: 'smile', consent: true }, A); check('studio: not enough credits → 402', r.s === 402, r.j);
    r = await api('POST', '/api/credits/pay', { pack: 'c5' }, H); check('credits: helper cannot charge', r.s === 403, r.j);
    r = await api('POST', '/api/credits/pay', { pack: 'gold' }, A); check('credits: unknown pack', r.s === 400, r.j);
    r = await api('POST', '/api/credits/pay', { pack: 'c5' }, A); check('credits: pay request', r.s === 200 && r.j.payment.amount === 5000 && r.j.payment.credits === 500 && r.j.portone.storeId && r.j.portone.redirectUrl.includes('credit_pay=1'), r.j);
    const P1 = r.j.payment?.id;
    await setPay({ id: P1, status: 'READY', amount: 5000 });
    r = await api('POST', `/api/credits/pay/${P1}/confirm`, {}, A); check('credits: unpaid not credited', r.s === 402, r.j);
    await setPay({ id: P1, status: 'PAID', amount: 5000 });
    r = await api('POST', `/api/credits/pay/${P1}/confirm`, {}, C); check('credits: other family cannot confirm', r.s >= 400 && r.s < 500, r.j);
    r = await api('POST', `/api/credits/pay/${P1}/confirm`, {}, A); check('credits: paid → 500 credits', r.s === 200 && r.j.added === 500 && r.j.balance === 500, r.j);
    r = await api('GET', '/api/me', undefined, B); check('credits: balance in /api/me for the whole family', r.j.credits === 500, r.j.credits);
    r = await api('GET', '/api/calendar/subscribe', undefined, A); check('calendar: subscribe address', r.s === 200 && /\/api\/cal\/.+\.ics$/.test(r.j.url) && r.j.webcal.startsWith('webcal://') && r.j.google.includes('calendar.google.com'), r.j);
    { const path = new URL(r.j.url).pathname;
      let f = await fetch(BASE + path); const body = await f.text();
      check('calendar: feed served without a session', f.status === 200 && /text\/calendar/.test(f.headers.get('content-type')) && body.startsWith('BEGIN:VCALENDAR') && body.includes('BEGIN:VEVENT'), [f.status, body.slice(0, 200)]);
      f = await fetch(BASE + path.replace(/\/[^/]+\.ics$/, '/AAAAAAAAAAAAAAAAAAAAAAAA.ics')); check('calendar: wrong token 404', f.status === 404, f.status);
      r = await api('GET', '/api/calendar/subscribe', undefined, C); check('calendar: no family, no address', r.s === 400 && /가족/.test(r.j.error), r.j); }
    r = await api('POST', `/api/credits/pay/${P1}/confirm`, {}, A); check('credits: confirm twice adds nothing', r.s === 200 && r.j.added === 0 && r.j.balance === 500, r.j);
    r = await api('POST', '/api/credits/pay', { pack: 'c10' }, A); check('credits: bonus pack', r.j.payment?.credits === 1100 && r.j.payment?.amount === 10000, r.j); const P2 = r.j.payment?.id;
    await setPay({ id: P2, status: 'PAID', amount: 100 });
    r = await api('POST', `/api/credits/pay/${P2}/confirm`, {}, A); check('credits: wrong amount refused and cancelled', r.s === 409 && /취소/.test(r.j.error), r.j);
    const cn = await (await fetch(MOCK + '/portone/cancels')).json(); check('credits: mismatch cancelled at PG', cn.cancels.includes(P2), cn);
    r = await api('POST', '/api/studio/jobs', { baby_id: BABY, photo_id: PHOTO, motion: 'smile', consent: true }, H); check('studio: helper cannot create', r.s === 403, r.j);
    r = await api('POST', '/api/studio/jobs', { baby_id: BABY, photo_id: PHOTO, motion: 'dance', consent: true }, A); check('studio: unknown motion', r.s === 400, r.j);
    r = await api('POST', '/api/media', { data: Buffer.alloc(64).toString('base64'), mime: 'audio/wav', kind: 'audio' }, A);
    r = await api('POST', '/api/studio/jobs', { baby_id: BABY, photo_id: r.j.id, motion: 'smile', consent: true }, A); check('studio: audio is not a photo', r.s === 400, r.j);
    r = await api('POST', '/api/studio/jobs', { baby_id: BABY, photo_id: PHOTO, motion: 'smile', consent: true }, A); check('studio: create uses credits', r.s === 200 && r.j.job?.status === 'running' && r.j.job.provider_mark === false, r.j);
    const J = r.j.job?.id;
    r = await api('GET', '/api/studio?baby_id=' + BABY, undefined, B); check('credits: family shares the wallet', r.j.paid.balance === 350, r.j.paid);
    r = await api('GET', '/api/studio/jobs/' + J, undefined, C); check('studio: other family blocked', r.s >= 400 && r.s < 500, r.j);
    let job = null;
    for (let n = 0; n < 6 && job?.status !== 'done'; n++) { await sleep(4500); job = (await api('GET', '/api/studio/jobs/' + J, undefined, A)).j.job; }
    check('studio: finished and stored', job?.status === 'done' && job.video && job.size > 1000, job);
    const VURL = job?.video;
    if (VURL) {
      let v = await fetch(BASE + VURL, { headers: { range: 'bytes=0-1' } });
      check('studio: video range 206', v.status === 206 && v.headers.get('content-range') === `bytes 0-1/${job.size}` && (await v.arrayBuffer()).byteLength === 2, v.status);
      v = await fetch(BASE + VURL); check('studio: whole video', v.status === 200 && (await v.arrayBuffer()).byteLength === job.size, v.status);
      v = await fetch(BASE + VURL.replace(/s=[^&]+/, 's=AAAAAAAAAAAAAAAAAAAAAA')); check('studio: bad signature refused', v.status === 403, v.status);
    }
    r = await api('POST', '/api/studio/jobs', { baby_id: BABY, photo_id: PHOTO, motion: 'sleep', consent: true }, A); const F = r.j.job?.id;
    job = null;
    for (let n = 0; n < 6 && job?.status !== 'failed'; n++) { await sleep(4500); job = (await api('GET', '/api/studio/jobs/' + F, undefined, A)).j.job; }
    check('studio: rejected photo reported gently', job?.status === 'failed' && /다른 사진/.test(job.error) && /돌려/.test(job.error), job);
    r = await api('GET', '/api/studio?baby_id=' + BABY, undefined, A); check('studio: failed job gives the credits back', r.j.paid.balance === 350, r.j.paid);
    await api('GET', '/api/studio/jobs/' + F, undefined, A);
    r = await api('GET', '/api/studio?baby_id=' + BABY, undefined, A); check('studio: credits returned only once', r.j.paid.balance === 350, r.j.paid);
    // length: 5 / 8 / 12 s, credits by length
    check('studio: lengths and prices', (r.j.paid.lengths || []).map((l) => l.secs + ':' + l.cost).join() === '5:150,8:240,12:360', r.j.paid.lengths);
    r = await api('POST', '/api/studio/jobs', { baby_id: BABY, photo_id: PHOTO, motion: 'smile', consent: true, secs: 7 }, A); check('studio: unknown length refused', r.s === 400 && /12초/.test(r.j.error), r.j);
    r = await api('POST', '/api/studio/jobs', { baby_id: BABY, photo_id: PHOTO, motion: 'smile', consent: true, secs: 12 }, A); check('studio: 12 s needs 360 credits', r.s === 402 && /360/.test(r.j.error), r.j);
    r = await api('POST', '/api/studio/jobs', { baby_id: BABY, photo_id: PHOTO, motion: 'sleep', consent: true, secs: 8 }, A); const F8 = r.j.job?.id;
    check('studio: 8 s video takes 240', r.s === 200 && r.j.job?.secs === 8, r.j);
    r = await api('GET', '/api/studio?baby_id=' + BABY, undefined, A); check('studio: 8 s charged 240', r.j.paid.balance === 110, r.j.paid.balance);
    job = null;
    for (let n = 0; n < 6 && job?.status !== 'failed'; n++) { await sleep(4500); job = (await api('GET', '/api/studio/jobs/' + F8, undefined, A)).j.job; }
    r = await api('GET', '/api/studio?baby_id=' + BABY, undefined, A); check('studio: failed 8 s video gives 240 back', job?.status === 'failed' && r.j.paid.balance === 350, [job?.status, r.j.paid.balance]);
    r = await api('GET', '/api/credits', undefined, A); check('credits: ledger names the length', r.j.ledger.some((x) => x.kind === 'refund' && x.delta === 240) && r.j.ledger.some((x) => x.delta === -240 && x.memo?.includes('8초')), r.j.ledger.slice(0, 3));
    r = await api('GET', '/api/credits', undefined, A); check('credits: ledger shows charge, use and refund', ['charge', 'use', 'refund'].every((k) => r.j.ledger.some((x) => x.kind === k)) && r.j.ledger[0].balance_after === 350, r.j.ledger);
    // 영상 링크 공유
    r = await api('POST', '/api/studio/jobs/' + J + '/share', { title: '<b>첫</b> 영상' }, H); check('share: helper cannot share', r.s === 403, r.j);
    r = await api('POST', '/api/studio/jobs/' + J + '/share', {}, C); check('share: other family cannot share', r.s >= 400 && r.s < 500, r.j);
    r = await api('POST', '/api/studio/jobs/' + F + '/share', {}, A); check('share: failed video cannot be shared', r.s === 400, r.j);
    r = await api('POST', '/api/studio/jobs/' + J + '/share', { title: '<b>첫</b> 영상' }, A); const SURL = r.j.url || '';
    check('share: link made', r.s === 200 && /\/v\/[A-Za-z0-9_-]{16}$/.test(SURL), r.j);
    const SP = '/v/' + SURL.split('/v/')[1];
    r = await api('POST', '/api/studio/jobs/' + J + '/share', {}, A); check('share: same link while shared', r.j.url === SURL, r.j);
    r = await api('GET', '/api/studio?baby_id=' + BABY, undefined, B); check('share: list shows the link', r.j.jobs.find((x) => x.id === J)?.share === SURL, r.j.jobs[0]);
    let sp = await fetch(BASE + SP); let st = await sp.text();
    check('share: public page with preview, escaped title, footer', sp.status === 200 && st.includes('og:video') && st.includes('&lt;b&gt;첫') && !st.includes('<b>첫') && st.includes('589-86-03334') && sp.headers.get('x-robots-tag') === 'noindex', sp.status);
    sp = await fetch(BASE + SP + '/video.mp4', { headers: { range: 'bytes=0-1' } }); check('share: video plays (range)', sp.status === 206 && (await sp.arrayBuffer()).byteLength === 2, sp.status);
    sp = await fetch(BASE + SP + '/poster'); check('share: poster', sp.status === 200 && /image\//.test(sp.headers.get('content-type') || ''), sp.status);
    sp = await fetch(BASE + '/v/AAAAAAAAAAAAAAAA'); check('share: unknown link is a gentle 404', sp.status === 404 && (await sp.text()).includes('공유가 끝난'), sp.status);
    sp = await fetch(BASE + '/v/AAAAAAAAAAAAAAAA/video.mp4'); check('share: unknown video 404', sp.status === 404, sp.status);
    r = await api('DELETE', '/api/studio/jobs/' + J + '/share', undefined, A); check('share: stop', r.s === 200, r.j);
    sp = await fetch(BASE + SP); check('share: stopped link closes', sp.status === 404, sp.status);
    sp = await fetch(BASE + SP + '/video.mp4'); check('share: stopped video closes', sp.status === 404, sp.status);
    r = await api('POST', '/api/studio/jobs/' + J + '/share', {}, A); const SP2 = '/v/' + (r.j.url || '').split('/v/')[1];
    check('share: new link after stopping is different', r.s === 200 && r.j.url !== SURL, r.j);
    r = await api('DELETE', '/api/studio/jobs/' + J, undefined, A); check('studio: delete', r.s === 200, r.j);
    sp = await fetch(BASE + SP2); check('share: deleting the video closes the link', sp.status === 404, sp.status);
    // 무료 영상: cheapest model, no credits, once a day per family; a failed one does not use up the day
    r = await api('GET', '/api/studio?baby_id=' + BABY, undefined, A); check('free video: info', r.j.free?.enabled === true && r.j.free.left === 1 && r.j.free.per_day === 1, r.j.free);
    r = await api('POST', '/api/studio/jobs', { baby_id: BABY, photo_id: PHOTO, motion: 'smile', tier: 'free' }, A); check('free video: consent required', r.s === 400, r.j);
    r = await api('POST', '/api/studio/jobs', { baby_id: BABY, photo_id: PHOTO, motion: 'smile', consent: true, tier: 'free' }, H); check('free video: helper cannot create', r.s === 403, r.j);
    r = await api('POST', '/api/studio/jobs', { baby_id: BABY, photo_id: PHOTO, motion: 'sleep', consent: true, tier: 'free' }, A); const FF = r.j.job?.id;
    check('free video: started without credits', r.s === 200 && r.j.job?.label === 'free', r.j);
    job = null;
    for (let n = 0; n < 6 && job?.status !== 'failed'; n++) { await sleep(4500); job = (await api('GET', '/api/studio/jobs/' + FF, undefined, A)).j.job; }
    check('free video: failure says nothing about credits', job?.status === 'failed' && /다른 사진/.test(job.error) && !/크레딧/.test(job.error), job);
    r = await api('GET', '/api/studio?baby_id=' + BABY, undefined, A); check('free video: failed one does not count, wallet untouched', r.j.free.left === 1 && r.j.paid.balance === 350, [r.j.free, r.j.paid.balance]);
    r = await api('POST', '/api/studio/jobs', { baby_id: BABY, photo_id: PHOTO, motion: 'hands', consent: true, tier: 'free' }, A); const FJ = r.j.job?.id;
    check('free video: made', r.s === 200, r.j);
    r = await api('GET', '/api/studio?baby_id=' + BABY, undefined, B); check('free video: used up for the whole family', r.j.free.left === 0 && r.j.free.next_at > Date.now() && r.j.paid.balance === 350, r.j.free);
    r = await api('POST', '/api/studio/jobs', { baby_id: BABY, photo_id: PHOTO, motion: 'smile', consent: true, tier: 'free' }, B); check('free video: second one today refused gently', r.s === 429 && /내일/.test(r.j.error), r.j);
    job = null;
    for (let n = 0; n < 6 && job?.status !== 'done'; n++) { await sleep(4500); job = (await api('GET', '/api/studio/jobs/' + FJ, undefined, A)).j.job; }
    check('free video: finished and stored', job?.status === 'done' && job.video && job.size > 1000, job);
    const tl = (await (await fetch(MOCK + '/tasks/log')).json()).tasks;
    const freeT = tl.slice(-2), paidT = tl[0];
    check('free video: cheapest model, 480p, no audio field', freeT.every((t) => /pro-fast/.test(t.model) && t.resolution === '480p' && !t.audio), freeT);
    check('paid video: 1.0 Pro at 720p (2.x refuses real faces)', /seedance-1-0-pro-2/.test(paidT?.model || '') && paidT.resolution === '720p' && !paidT.audio, paidT);
    await api('DELETE', '/api/studio/jobs/' + FJ, undefined, A);
    if (VURL) { const v = await fetch(BASE + VURL); check('studio: deleted video gone', v.status === 404, v.status); }
    // AI 이미지
    const IMG = { baby_id: BABY, photo_id: PHOTO, w: 900, h: 1200 };
    r = await api('GET', '/api/studio?baby_id=' + BABY, undefined, A); check('image: info', r.j.paid.image_cost === 30 && r.j.themes?.length === 8 && r.j.who?.length === 7 && r.j.poses?.length === 3, r.j);
    r = await api('POST', '/api/studio/images', { ...IMG, mode: 'theme', theme: 'xmas' }, A); check('image: consent required', r.s === 400, r.j);
    r = await api('POST', '/api/studio/images', { ...IMG, mode: 'theme', theme: 'xmas', consent: true }, H); check('image: helper cannot create', r.s === 403, r.j);
    r = await api('POST', '/api/studio/images', { ...IMG, mode: 'theme', theme: 'mars', consent: true }, A); check('image: unknown theme', r.s === 400, r.j);
    r = await api('POST', '/api/studio/images', { ...IMG, mode: 'family', who: 'grandma', consent: true }, A); check('image: family needs a person photo', r.s === 400, r.j);
    r = await api('POST', '/api/studio/images', { ...IMG, mode: 'edit', prompt: ' ', consent: true }, A); check('image: edit needs words', r.s === 400, r.j);
    r = await api('GET', '/api/studio?baby_id=' + BABY, undefined, A); check('image: refused requests cost nothing', r.j.paid.balance === 350, r.j.paid);
    r = await api('POST', '/api/studio/images', { ...IMG, mode: 'theme', theme: 'xmas', consent: true }, A);
    check('image: theme made and stored', r.s === 200 && r.j.job?.kind === 'image' && r.j.job.status === 'done' && r.j.job.image && r.j.job.label === '크리스마스', r.j);
    const IJ = r.j.job;
    if (IJ?.image) { const v = await fetch(BASE + IJ.image); check('image: served', v.status === 200 && /^image\//.test(v.headers.get('content-type') || '') && (await v.arrayBuffer()).byteLength > 20, v.status); }
    r = await api('POST', '/api/studio/images', { ...IMG, mode: 'family', who: 'grandpa', pose: 'hug', ref_ids: [PHOTO], consent: true }, A); check('image: family made', r.s === 200 && /할아버지/.test(r.j.job?.label || ''), r.j);
    r = await api('GET', '/api/studio?baby_id=' + BABY, undefined, A); check('image: 30 credits each', r.j.paid.balance === 290, r.j.paid);
    r = await api('POST', '/api/studio/images', { ...IMG, mode: 'edit', prompt: 'fail-me 바다로', consent: true }, A); check('image: rejected gently', r.s === 502 && /돌려/.test(r.j.error || ''), r.j);
    r = await api('GET', '/api/studio?baby_id=' + BABY, undefined, A); check('image: failed one refunded', r.j.paid.balance === 290 && r.j.jobs.some((j) => j.kind === 'image' && j.status === 'failed'), r.j.paid);
    r = await api('DELETE', '/api/studio/jobs/' + IJ?.id, undefined, A); check('image: delete', r.s === 200, r.j);
    if (IJ?.image) { const v = await fetch(BASE + IJ.image); check('image: deleted image gone', v.status === 404, v.status); }
  }
}

console.log('reminders');
{
  r = await api('GET', '/api/reminders?baby_id=' + BABY, undefined, A); check('reminders: info', r.s === 200 && Array.isArray(r.j.items) && Array.isArray(r.j.suggest) && r.j.auto?.on === false, r.j);
  check('reminders: feeding suggested from logs/age', r.j.suggest.some((x) => x.kind === 'feed' && (x.interval_min || x.times.length)), r.j.suggest);
  r = await api('POST', '/api/reminders', { baby_id: BABY, kind: 'med', title: '약: 해열제', times: ['20:00', '08:00'], until_day: '2099-01-01', note: '5ml' }, A);
  check('reminders: create medicine', r.s === 200 && r.j.item.times.join() === '08:00,20:00' && r.j.item.source === 'manual', r.j);
  const R1 = r.j.item?.id;
  r = await api('POST', '/api/reminders', { baby_id: BABY, kind: 'med', times: ['26:00'] }, A); check('reminders: bad time refused', r.s === 400, r.j);
  r = await api('POST', '/api/reminders', { baby_id: BABY, kind: 'med', mode: 'interval', interval_min: 120 }, A); check('reminders: interval only for feeding', r.s === 400, r.j);
  r = await api('POST', '/api/reminders', { baby_id: BABY, kind: 'med', times: ['08:00'], until_day: '2001-01-01' }, A); check('reminders: past end day refused', r.s === 400, r.j);
  r = await api('POST', '/api/reminders', { baby_id: BABY, kind: 'food', times: ['10:00'] }, H); check('reminders: helper cannot create', r.s === 403, r.j);
  r = await api('GET', '/api/reminders?baby_id=' + BABY, undefined, H); check('reminders: helper can see', r.s === 200 && r.j.helper === true && r.j.items.some((x) => x.id === R1), r.j);
  r = await api('PATCH', '/api/reminders/' + R1, { enabled: false }, C); check('reminders: other family blocked', r.s >= 400 && r.s < 500, r.j);
  r = await api('PATCH', '/api/reminders/' + R1, { enabled: false }, B); check('reminders: switch off', r.s === 200 && r.j.item.enabled === false, r.j);
  r = await api('POST', '/api/reminders/auto', { baby_id: BABY, on: true, apply: true }, A);
  check('reminders: auto on applies recommendation', r.s === 200 && r.j.set >= 1 && r.j.items.some((x) => x.source === 'auto' && x.kind === 'feed' && x.reason), r.j);
  const AUTO = r.j.items?.find((x) => x.source === 'auto');
  r = await api('POST', '/api/reminders/auto', { baby_id: BABY, apply: true }, A);
  check('reminders: re-apply replaces, no duplicates', r.j.items.filter((x) => x.source === 'auto' && x.kind === 'feed').length === 1 && r.j.items.some((x) => x.id === R1), r.j.items);
  const AUTO2 = r.j.items?.find((x) => x.source === 'auto' && x.kind === 'feed');
  r = await api('PATCH', '/api/reminders/' + AUTO2.id, { kind: 'feed', mode: 'interval', interval_min: 200 }, A); check('reminders: editing makes it the family\'s own', r.s === 200 && r.j.item.source === 'manual' && r.j.item.interval_min === 200, r.j);
  r = await api('POST', '/api/reminders/auto', { baby_id: BABY, apply: true }, A);
  check('reminders: own feeding reminder is kept, not doubled', r.j.items.filter((x) => x.kind === 'feed').length === 1 && r.j.items.find((x) => x.kind === 'feed').interval_min === 200, r.j.items);
  r = await api('GET', '/api/reminders?baby_id=' + BABY, undefined, A); check('reminders: auto stays on', r.j.auto.on === true && r.j.auto.tuned_at > 0, r.j.auto);
  r = await api('DELETE', '/api/reminders/' + R1, undefined, A); check('reminders: delete', r.s === 200, r.j);
  r = await api('DELETE', '/api/reminders/' + R1, undefined, A); check('reminders: deleted is gone', r.s === 404, r.j);
  void AUTO;
}

console.log('revoke & admin');
if (helperMember) { r = await api('PATCH', '/api/family/members/' + (helperMember.user_id || helperMember.id), { action: 'revoke' }, A); check('revoke helper', r.s === 200, r.j); }
r = await api('GET', '/api/care?baby_id=' + BABY, undefined, H); check('revoked helper loses access', r.s >= 400, r.j);
r = await api('PATCH', '/api/family/members/x', { action: 'revoke' }, B); check('non-admin cannot revoke', r.s === 403 || r.s === 404, r.j);
r = await api('GET', '/api/admin/stats', undefined, A); check('non-admin blocked from admin', r.s === 403, r.j);
r = await api('POST', '/api/care', { baby_id: BABY, category: 'FEEDING', value: { type: 'formula', ml: 100 } }, A, { origin: 'https://evil.example' }); check('cross-origin POST blocked', r.s === 403, r.j);
r = await api('POST', '/sso/hub', undefined); check('sso without secret → 404', r.s === 404, r.j);
r = await api('POST', '/api/auth/handoff', {}, A); check('handoff code', r.s === 200 && r.j.code?.length === 48, r.j);
{ const code = r.j.code;
  r = await api('POST', '/api/auth/handoff/redeem', { code }); check('handoff redeem → tokens', r.s === 200 && !!r.j.tokens?.access, r.j);
  r = await api('POST', '/api/auth/handoff/redeem', { code }); check('handoff code works once', r.s === 401, r.j); }
r = await api('POST', '/api/auth/handoff', {}); check('handoff needs login', r.s === 401, r.j);
r = await api('GET', '/robots.txt'); check('robots.txt', r.s === 200, r.j);
r = await api('DELETE', '/api/me', { confirm: '탈퇴' }, C); check('delete account', r.s === 200, r.j);

console.log(`\n${pass} passed, ${fail} failed in ${((Date.now() - t0) / 1000).toFixed(1)}s`);
process.exit(fail ? 1 : 0);
