// Boot, auth/onboarding screens, app shell and hash router.
import { S, api, h, clear, toast, fail, busy, field, setTokens, icon, openSocket, flushQueue, on, emit, queue, sheet, seg, kstDate } from './core.js';

const app = document.getElementById('app');
let route = { name: '', parts: [], q: new URLSearchParams() };
let pendingJoin = null;

// ---- fragments handed over by redirects --------------------------------------------------------
function takeFragment() {
  const hs = location.hash.slice(1);
  if (hs.startsWith('oauth=')) {
    try {
      const raw = atob(hs.slice(6).replace(/-/g, '+').replace(/_/g, '/'));
      setTokens(JSON.parse(decodeURIComponent(escape(raw))));
    } catch { toast('로그인 정보를 읽지 못했어요. 다시 시도해 주세요.', true); }
    history.replaceState(null, '', '/app/' + (sessionStorage.getItem('bp_after') || '#today'));
    sessionStorage.removeItem('bp_after');
  } else if (hs.startsWith('oauth_error=')) {
    sessionStorage.setItem('bp_msg', decodeURIComponent(hs.slice(12)));
    history.replaceState(null, '', '/app/');
  } else if (hs.startsWith('join')) {
    pendingJoin = decodeURIComponent(hs.split('=')[1] || '') || '';
    sessionStorage.setItem('bp_join', pendingJoin);
    history.replaceState(null, '', '/app/');
  } else if (hs.startsWith('settings=google_linked')) {
    toast('구글 계정을 연결했어요.');
    history.replaceState(null, '', '/app/#more/google');
  }
  pendingJoin ??= sessionStorage.getItem('bp_join');
}

function parseRoute() {
  const raw = location.hash.slice(1) || 'today';
  const [path, qs] = raw.split('?');
  const parts = path.split('/').filter(Boolean);
  route = { name: parts[0] || 'today', parts, q: new URLSearchParams(qs || '') };
}

// ---- boot ---------------------------------------------------------------------------------------
async function boot() {
  takeFragment();
  try { S.config = await api('/api/config'); } catch { S.config = { providers: {} }; }
  if (!S.tokens) return authScreen();
  try { await loadMe(); } catch (e) { if (e.status === 401) return authScreen(); return offlineScreen(e); }
  if (pendingJoin !== null && pendingJoin !== undefined) return joinScreen(pendingJoin);
  if (!S.me.babies.length && !S.me.family_id) return onboarding();
  start();
}

export async function loadMe() {
  S.me = await api('/api/me');
  S.baby = S.me.babies.find((b) => b.id === S.me.baby_id) || S.me.babies[0] || null;
  emit('me');
  return S.me;
}

function offlineScreen(e) {
  clear(app).append(h('div', { class: 'auth' }, h('div', { class: 'logo' }, h('img', { src: '/icon.svg', alt: '' }), '베이비픽'),
    h('div', { class: 'notice warn' }, e.message || '서버에 연결하지 못했어요.'),
    queue().length ? h('p', { class: 'muted', style: { marginTop: '10px' } }, `기기에 보관된 기록 ${queue().length}건은 연결되면 저장돼요.`) : null,
    h('button', { class: 'btn primary block', style: { marginTop: '14px' }, onclick: () => location.reload() }, '다시 시도')));
}

// ---- auth ---------------------------------------------------------------------------------------
function authScreen(mode = 'login') {
  const msg = sessionStorage.getItem('bp_msg'); sessionStorage.removeItem('bp_msg');
  const p = S.config?.providers || {};
  const email = h('input', { type: 'email', autocomplete: 'email', placeholder: 'name@example.com', required: true });
  const pw = h('input', { type: 'password', autocomplete: mode === 'login' ? 'current-password' : 'new-password', placeholder: '8자 이상', required: true });
  const name = h('input', { type: 'text', autocomplete: 'nickname', placeholder: '가족에게 보일 이름 (예: 콩이 엄마)', maxlength: 20 });
  const c1 = h('input', { type: 'checkbox' }), c2 = h('input', { type: 'checkbox' }), c3 = h('input', { type: 'checkbox' });
  const consent = h('div', { class: mode === 'signup' ? '' : 'hide' },
    h('label', { class: 'check' }, c1, h('span', null, '(필수) ', h('a', { href: '/terms/', target: '_blank' }, '서비스 이용약관'), '에 동의합니다.')),
    h('label', { class: 'check' }, c2, h('span', null, '(필수) ', h('a', { href: '/privacy/', target: '_blank' }, '개인정보 수집·이용'), '(아기 건강 기록 포함)에 동의합니다.')),
    h('label', { class: 'check' }, c3, h('span', null, '(필수) 도우미 답변은 의학적 진단이 아닌 참고 정보이며, 응급 시 119·의료기관에 먼저 연락해야 함을 이해했습니다.')));
  const submit = busy(async (e) => {
    e.preventDefault?.();
    if (mode === 'signup' && !(c1.checked && c2.checked && c3.checked)) throw new Error('필수 항목에 모두 동의해 주세요.');
    const body = { email: email.value.trim(), password: pw.value, name: name.value.trim() || undefined, consent: true };
    const r = await api(mode === 'signup' ? '/api/auth/signup' : '/api/auth/login', { body });
    setTokens(r.tokens);
    location.reload();
  });
  const social = (prov) => busy(async () => {
    if (mode === 'signup' && !(c1.checked && c2.checked && c3.checked)) throw new Error('필수 항목에 모두 동의한 뒤 가입해 주세요.');
    const r = await api(`/api/auth/oauth/${prov}/url`, { body: { link: false } });
    location.href = r.url;
  });
  const form = h('form', { onsubmit: (e) => { e.preventDefault(); submit({ currentTarget: e.submitter || e.target.querySelector('button[type=submit]') }); } },
    mode === 'signup' ? field('이름', name) : null,
    field('이메일', email), field('비밀번호', pw), consent,
    h('button', { class: 'btn primary block', type: 'submit', style: { minHeight: '50px', marginTop: '6px' } }, mode === 'signup' ? '가입하고 시작하기' : '로그인'));
  const anySocial = p.google || p.kakao || p.apple;
  clear(app).append(h('div', { class: 'auth' },
    h('a', { class: 'logo', href: '/' }, h('img', { src: '/icon.svg', alt: '' }), '베이비픽'),
    h('div', { class: 'welcome', 'aria-hidden': 'true' }, h('i'), h('i'), h('i'), h('i'), h('img', { src: '/icon.svg', alt: '' })),
    h('h2', null, mode === 'signup' ? '가입하고 기록을 시작해요' : '다시 만나서 반가워요'),
    h('p', { class: 'muted' }, '아기 기록은 초대한 가족만 볼 수 있어요.'),
    msg ? h('div', { class: 'notice warn', style: { margin: '10px 0' } }, msg) : null,
    pendingJoin !== null && pendingJoin !== undefined ? h('div', { class: 'notice info', style: { margin: '10px 0' } }, '로그인하면 가족 초대 코드를 입력할 수 있어요.') : null,
    anySocial ? h('div', { class: 'sns' },
      p.kakao ? h('button', { class: 'btn kakao', onclick: social('kakao') }, '카카오로 계속하기') : null,
      p.google ? h('button', { class: 'btn google', onclick: social('google') }, 'Google로 계속하기') : null,
      p.apple ? h('button', { class: 'btn apple', onclick: social('apple') }, 'Apple로 계속하기') : null) : null,
    anySocial ? h('div', { class: 'or' }, '또는 이메일') : null,
    form,
    h('p', { class: 'center', style: { marginTop: '16px' } }, mode === 'signup'
      ? h('button', { class: 'linkbtn', onclick: () => authScreen('login') }, '이미 계정이 있어요 · 로그인')
      : h('button', { class: 'linkbtn', onclick: () => authScreen('signup') }, '처음이에요 · 이메일로 가입')),
    footer()));
}

export function footer() {
  return h('footer', { class: 'footer', style: { padding: '24px 4px 10px', marginTop: '30px' } },
    h('div', { class: 'links' }, h('a', { href: '/terms/' }, '서비스 이용약관'), h('a', { href: '/privacy/' }, h('b', null, '개인정보처리방침')), h('a', { href: 'https://www.ftc.go.kr/bizCommPop.do?wrkr_no=5898603334', target: '_blank', rel: 'noopener' }, '사업자정보확인')),
    '(주)프로토타이 · 대표이사 박승현 · 사업자등록번호 589-86-03334 · 통신판매업신고 제2025-서울강남-03320호', h('br'),
    '서울시 강남구 논현로79길 48-1, 작심오피스빌딩 3층 · prototie@prototie.net · 070-8028-2660');
}

// ---- onboarding -------------------------------------------------------------------------------
export function babyForm(initial = {}, onSave) {
  const st = { gender: initial.gender || '', born: initial.birth_date ? 'born' : initial.due_date ? 'due' : 'born', premature: !!initial.premature };
  const name = h('input', { type: 'text', value: initial.name || '', placeholder: '태명이나 이름', maxlength: 20 });
  const birth = h('input', { type: 'date', value: initial.birth_date || '', max: kstDate() });
  const due = h('input', { type: 'date', value: initial.due_date || '' });
  const bw = h('input', { type: 'number', inputmode: 'numeric', placeholder: '예: 3200', value: initial.birth_weight_g || '' });
  const al = h('input', { type: 'text', placeholder: '예: 우유, 달걀 (쉼표로 구분)', value: (initial.allergies || []).join(', ') });
  const prem = h('input', { type: 'checkbox', checked: st.premature || null });
  const birthWrap = h('div');
  const drawBirth = () => { clear(birthWrap).append(st.born === 'born'
    ? h('div', null, field('생년월일', birth), field('출산 예정일 (이른둥이면 교정 연령 계산에 써요)', due), h('label', { class: 'check' }, prem, '37주 이전에 태어났어요 (교정 연령으로 보기)'), field('출생 체중 (g)', bw))
    : field('출산 예정일', due, '태어나면 생년월일을 입력해 주세요. 접종 일정은 그때 만들어져요.')); };
  drawBirth();
  const save = busy(async () => {
    const body = { name: name.value.trim(), gender: st.gender || null, allergies: al.value, birth_date: st.born === 'born' ? birth.value || null : null, due_date: due.value || null, premature: prem.checked, birth_weight_g: bw.value ? Number(bw.value) : null };
    if (!body.name) throw new Error('이름(태명)을 입력해 주세요.');
    if (st.born === 'born' && !body.birth_date) throw new Error('생년월일을 입력해 주세요.');
    if (st.born === 'due' && !body.due_date) throw new Error('출산 예정일을 입력해 주세요.');
    await onSave(body);
  });
  return h('div', null,
    field('아기 이름', name),
    h('div', { style: { margin: '0 0 12px' } }, seg([['born', '태어났어요'], ['due', '아직 뱃속이에요']], st.born, (v) => { st.born = v; drawBirth(); })),
    birthWrap,
    h('div', { class: 'field' }, h('span', { style: { display: 'block', fontSize: '13px', fontWeight: 600, color: 'var(--ink-2)', marginBottom: '4px' } }, '성별 (또래 비교에 써요)'), seg([['F', '여아'], ['M', '남아'], ['', '선택 안 함']], st.gender, (v) => { st.gender = v; })),
    field('알레르기 (있다면)', al),
    h('button', { class: 'btn primary block', style: { minHeight: '50px' }, onclick: save }, initial.id ? '저장' : '아기 등록하고 시작하기'));
}

function onboarding() {
  clear(app).append(h('div', { class: 'auth' },
    h('div', { class: 'logo' }, h('img', { src: '/icon.svg', alt: '' }), '베이비픽'),
    h('div', { class: 'welcome', 'aria-hidden': 'true' }, h('i'), h('i'), h('i'), h('i'), h('img', { src: '/icon.svg', alt: '' })),
    h('h2', null, '아기를 소개해 주세요'),
    h('p', { class: 'muted' }, '생년월일을 넣으면 국가예방접종·영유아검진 일정을 자동으로 만들어 드려요.'),
    babyForm({}, async (body) => { await api('/api/babies', { body }); await loadMe(); toast(`${body.name}의 공간을 만들었어요.`); location.hash = '#today'; start(); }),
    h('div', { class: 'or' }, '또는'),
    h('button', { class: 'btn block', onclick: () => joinScreen('') }, '가족에게 받은 초대 코드가 있어요'),
    h('p', { class: 'center', style: { marginTop: '18px' } }, h('button', { class: 'linkbtn', onclick: () => { setTokens(null); location.reload(); } }, '로그아웃')),
    footer()));
}

function joinScreen(code) {
  const inp = h('input', { type: 'text', value: code || '', placeholder: '8자리 코드', maxlength: 12, style: { textTransform: 'uppercase', letterSpacing: '.15em', fontSize: '20px', textAlign: 'center' } });
  clear(app).append(h('div', { class: 'auth' },
    h('div', { class: 'logo' }, h('img', { src: '/icon.svg', alt: '' }), '베이비픽'),
    h('h2', null, '가족 공간에 참여하기'),
    h('p', { class: 'muted' }, '초대한 가족이 알려 준 코드를 입력하세요. 참여하면 아기 기록을 함께 보고 남길 수 있어요.'),
    field('초대 코드', inp),
    h('button', { class: 'btn primary block', style: { minHeight: '50px' }, onclick: busy(async () => {
      const r = await api('/api/family/join', { body: { code: inp.value.trim().toUpperCase() } });
      sessionStorage.removeItem('bp_join'); pendingJoin = null;
      await loadMe(); toast(r.family_name ? `${r.family_name}에 참여했어요.` : '가족 공간에 참여했어요.');
      location.hash = '#today'; start();
    }) }, '참여하기'),
    h('p', { class: 'center', style: { marginTop: '14px' } }, h('button', { class: 'linkbtn', onclick: () => { sessionStorage.removeItem('bp_join'); pendingJoin = null; S.me?.family_id ? start() : onboarding(); } }, '나중에 할게요'))));
}

// ---- shell --------------------------------------------------------------------------------------
let shellBuilt = false, mainEl, topEl, tabsEl, offEl;
const TABS = [['today', '오늘', 'today'], ['chat', '물어보기', 'ask'], ['calendar', '일정', 'cal'], ['local', '우리동네', 'local'], ['market', '나눔장터', 'market']];

function start() {
  buildShell();
  openSocket();
  flushQueue();
  render();
}

function buildShell() {
  if (shellBuilt) return;
  shellBuilt = true;
  offEl = h('div', { class: 'offline-bar hide' });
  topEl = h('header', { class: 'top' });
  mainEl = h('main', { class: 'view', id: 'view' });
  tabsEl = h('nav', { class: 'tabs', 'aria-label': '주요 메뉴' });
  clear(app).append(topEl, offEl, mainEl, tabsEl);
  window.addEventListener('hashchange', render);
  window.addEventListener('online', () => { S.online = true; drawOffline(); flushQueue(); });
  window.addEventListener('offline', () => { S.online = false; drawOffline(); });
  on((type, m) => {
    if (type === 'queue') drawOffline();
    if (type === 'me') drawTop();
    if (type === 'rt' && m.type === 'notification' && m.except !== S.me?.user?.id) { S.me.unread = (S.me.unread || 0) + 1; drawTop(); toast(m.title); }
    if (type === 'rt' && m.type === 'baby') loadMe().catch(() => {});
  });
  drawOffline();
}

function drawOffline() {
  const n = queue().length;
  offEl.classList.toggle('hide', S.online && !n);
  offEl.textContent = !S.online ? `오프라인이에요. 기록은 기기에 보관돼요${n ? ` (${n}건)` : ''}.` : `보관된 기록 ${n}건을 저장하는 중…`;
}

export function drawTop() {
  if (!topEl) return;
  const b = S.baby;
  const babyBtn = h('button', { class: 'baby grow', onclick: babySwitcher },
    h('span', { class: 'av' }, b ? b.name.slice(0, 1) : '+'),
    h('span', { class: 'ell' }, h('b', null, b ? b.name : '아기 등록'), h('small', { class: 'muted' }, b ? b.age?.label || '' : '눌러서 아기를 등록해요')));
  const bell = h('a', { class: 'icon-btn', href: '#notifications', 'aria-label': '알림' }, icon('bell'), S.me?.unread ? h('span', { class: 'badge' }, S.me.unread > 9 ? '9+' : S.me.unread) : null);
  const menu = h('a', { class: 'icon-btn', href: '#more', 'aria-label': '설정' }, icon('menu'));
  clear(topEl).append(babyBtn, bell, menu);
}

function babySwitcher() {
  sheet('아기 선택', (close) => h('div', null,
    h('div', { class: 'list' }, ...S.me.babies.map((b) => h('button', { class: 'li', onclick: busy(async () => {
      await api('/api/me', { method: 'PATCH', body: { current_baby_id: b.id } });
      await loadMe(); close(); render();
    }) }, h('span', { class: 'chip ' + (b.id === S.baby?.id ? 'brand' : '') }, b.id === S.baby?.id ? '보는 중' : '선택'), h('span', { class: 'x' }, h('b', null, b.name), h('small', { class: 'muted' }, b.age?.label || ''))))),
    S.me.family_role !== 'HELPER' ? h('button', { class: 'btn block', style: { marginTop: '12px' }, onclick: () => { close(); location.hash = '#more/babies/new'; } }, '+ 아기 추가 (쌍둥이·형제)') : null));
}

function drawTabs() {
  clear(tabsEl).append(...TABS.map(([r, label, ic]) => h('a', { href: '#' + r, class: route.name === r || (r === 'local' && route.name === 'community') ? 'on' : '' }, icon(ic), label)));
}

const views = {
  today: () => import('./today.js').then((m) => m.today),
  logs: () => import('./today.js').then((m) => m.logs),
  growth: () => import('./health.js').then((m) => m.growth),
  foods: () => import('./health.js').then((m) => m.foods),
  reports: () => import('./health.js').then((m) => m.reports),
  chat: () => import('./chat.js').then((m) => m.chat),
  calendar: () => import('./calendar.js').then((m) => m.calendar),
  local: () => import('./local.js').then((m) => m.local),
  community: () => import('./local.js').then((m) => m.community),
  market: () => import('./market.js').then((m) => m.market),
  notifications: () => import('./more.js').then((m) => m.notifications),
  more: () => import('./more.js').then((m) => m.more),
};

let cleanup = null, renderSeq = 0;
export async function render() {
  parseRoute();
  if (!S.me) return;
  drawTop(); drawTabs();
  const seq = ++renderSeq;
  try { cleanup?.(); } catch {}
  cleanup = null;
  const load = views[route.name] || views.today;
  mainEl.className = 'view';
  clear(mainEl).append(h('p', { class: 'muted center', style: { padding: '30px' } }, '불러오는 중…'));
  try {
    const fn = await load();
    if (seq !== renderSeq) return;
    const el = h('div');
    const c = await fn(el, route, mainEl);
    if (seq !== renderSeq) { try { c?.(); } catch {} return; }
    cleanup = c || null;
    clear(mainEl).append(el);
    if (!route.name.startsWith('chat')) window.scrollTo(0, 0);
  } catch (e) {
    if (seq !== renderSeq) return;
    clear(mainEl).append(h('div', { class: 'notice red' }, e.message || '화면을 불러오지 못했어요.'), h('button', { class: 'btn', style: { marginTop: '10px' }, onclick: render }, '다시 시도'));
  }
}
export function needBaby(el) {
  if (S.baby) return false;
  el.append(h('div', { class: 'card center' }, h('p', null, '먼저 아기를 등록해 주세요.'), h('a', { class: 'btn primary', href: '#more/babies/new' }, '아기 등록')));
  return true;
}

if ('serviceWorker' in navigator) navigator.serviceWorker.register('/sw.js').catch(() => {});
boot().catch(fail);
