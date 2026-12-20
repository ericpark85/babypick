// Boot, auth/onboarding screens, app shell and hash router.
import { S, api, h, clear, toast, fail, busy, field, setTokens, icon, openSocket, flushQueue, on, emit, queue, sheet, seg, kstDate, babyAvatar, avatarSvg, AVATARS, defaultAvatar, uploadImage, pickFile, bebeSvg, confirmSheet, closeSocket, closeSheets, logout } from './core.js';

const app = document.getElementById('app');
let route = { name: '', parts: [], q: new URLSearchParams() };
let pendingJoin = null;

// ---- fragments handed over by redirects --------------------------------------------------------
let joinLink = false;
function takeFragment() {
  // back from the PortOne payment page (mobile): ?credit_pay=1&paymentId=…[&code=…&message=…]
  const qs = new URLSearchParams(location.search);
  if (qs.get('credit_pay') && qs.get('paymentId')) {
    sessionStorage.setItem('bp_pay', JSON.stringify({ id: qs.get('paymentId'), code: qs.get('code'), message: qs.get('message') }));
    history.replaceState(null, '', '/app/#credits');
  }
  const hs = location.hash.slice(1);
  if (hs.startsWith('handoff=')) {
    sessionStorage.setItem('bp_handoff', hs.slice(8));
    history.replaceState(null, '', '/app/' + (decodeURIComponent(new URLSearchParams(location.search).get('to') || '') || '#today'));
  } else if (hs.startsWith('oauth=')) {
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
    joinLink = true;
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
  if (await moveToSite()) return;
  const ho = sessionStorage.getItem('bp_handoff');
  if (ho) {
    sessionStorage.removeItem('bp_handoff');
    try { const r = await api('/api/auth/handoff/redeem', { body: { code: ho } }); setTokens(r.tokens); } catch (e) { sessionStorage.setItem('bp_msg', e.message); }
  }
  if (!S.tokens) return authScreen();
  try { await loadMe(); } catch (e) { if (e.status === 401) return authScreen(); return offlineScreen(e); }
  // a typed or linked code joins right away; an empty box only matters when this load came from a 초대 코드로 참여 link
  if (pendingJoin) return joinScreen(pendingJoin, { auto: true });
  if (pendingJoin === '' && joinLink) return joinScreen('');
  if (pendingJoin === '') { sessionStorage.removeItem('bp_join'); pendingJoin = null; }
  if (!S.me.babies.length && !S.me.family_id) return onboarding();
  start();
}

/** On an old address (babypick.prototie-ent.workers.dev): open babypick.net instead, signed in. True when leaving. */
async function moveToSite() {
  let site;
  try { site = new URL(S.config.site); } catch { return false; }
  const h0 = location.hostname;
  if (!site || site.host === location.host || h0 === 'localhost' || h0.startsWith('127.') || site.hostname.endsWith('.workers.dev')) return false;
  const keep = location.hash && !location.hash.startsWith('#handoff') ? location.hash : '';
  let to = `${site.origin}/app/${keep}`;
  if (S.tokens) {
    try { const r = await api('/api/auth/handoff', { body: {} }); to = `${site.origin}/app/?to=${encodeURIComponent(keep)}#handoff=${r.code}`; } catch { /* sign in again there */ }
  }
  location.replace(to);
  return true;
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
    h('label', { class: 'check' }, c3, h('span', null, '(필수) AI베베 답변은 의학적 진단이 아닌 참고 정보이며, 응급 시 119·의료기관에 먼저 연락해야 함을 이해했습니다.')));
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
    welcomeArt(),
    h('h2', null, mode === 'signup' ? '가입하고 기록을 시작해요' : '다시 만나서 반가워요'),
    h('p', { class: 'muted' }, '아기 기록은 초대한 가족만 볼 수 있어요.'),
    msg ? h('div', { class: 'notice warn', style: { margin: '10px 0' } }, msg) : null,
    joinBox(mode),
    anySocial ? h('div', { class: 'sns' },
      p.kakao ? h('button', { class: 'btn kakao', onclick: social('kakao') }, '카카오로 계속하기') : null,
      p.google ? h('button', { class: 'btn google', onclick: social('google') }, 'Google로 계속하기') : null,
      p.apple ? h('button', { class: 'btn apple', onclick: social('apple') }, 'Apple로 계속하기') : null) : null,
    anySocial ? h('div', { class: 'or' }, '또는 이메일') : null,
    form,
    h('p', { class: 'center', style: { marginTop: '16px' } }, mode === 'signup'
      ? h('button', { class: 'linkbtn', onclick: () => authScreen('login') }, '이미 계정이 있어요 · 로그인')
      : h('button', { class: 'linkbtn', onclick: () => authScreen('signup') }, '처음이에요 · 이메일로 가입')),
    mode === 'login' ? h('p', { class: 'center', style: { margin: '6px 0 0', fontSize: '13.5px' } }, h('button', { class: 'linkbtn muted', onclick: forgotSheet }, '비밀번호가 기억나지 않아요')) : null,
    h('p', { class: 'center', style: { margin: '6px 0 0', fontSize: '13.5px' } },
      h('a', { href: '/guide/', class: 'muted' }, '사용 가이드 보기'), ' · ',
      h('a', { href: '/guide/babypick-guide.pdf', class: 'muted', download: '' }, 'PDF 내려받기')),
    footer()));
}

function forgotSheet() {
  sheet('비밀번호 다시 정하기', h('div', null,
    h('p', { style: { marginTop: 0 } }, '가입한 이메일 주소에서 아래 주소로 메일을 보내 주세요. 본인인지 확인한 뒤 새 비밀번호를 정할 수 있게 도와드려요. 보통 하루 안에 답장해요.'),
    h('a', { class: 'btn primary block', href: 'mailto:prototie@prototie.net?subject=' + encodeURIComponent('[베이비픽] 비밀번호 다시 정하기') }, 'prototie@prototie.net 으로 메일 쓰기'),
    h('p', { class: 'muted', style: { fontSize: '13px', marginBottom: 0 } }, '카카오·구글·Apple로 가입했다면 비밀번호 없이 그 버튼으로 로그인하면 돼요. 아기 기록은 그대로 남아 있어요.')));
}

export function footer() {
  return h('footer', { class: 'footer', style: { padding: '24px 4px 10px', marginTop: '30px' } },
    h('div', { class: 'links' }, h('a', { href: '/terms/' }, '서비스 이용약관'), h('a', { href: '/privacy/' }, h('b', null, '개인정보처리방침')), h('a', { href: 'https://www.ftc.go.kr/bizCommPop.do?wrkr_no=5898603334', target: '_blank', rel: 'noopener' }, '사업자정보확인')),
    '(주)프로토타이 · 대표이사 박승현 · 사업자등록번호 589-86-03334 · 통신판매업신고 제2025-서울강남-03320호', h('br'),
    '서울시 강남구 논현로79길 48-1, 작심오피스빌딩 3층 · prototie@prototie.net · 070-8028-2660');
}

// ---- onboarding -------------------------------------------------------------------------------
function welcomeArt() {
  const w = h('div', { class: 'welcome', 'aria-hidden': 'true' });
  w.innerHTML = ['a2', 'a1', 'a3'].map((k) => `<span class="bav">${avatarSvg(k)}</span>`).join('');
  return w;
}

/** Picture picker: upload a photo, or pick one of the default drawings. */
function picturePicker(st, initial) {
  const box = h('div', { class: 'pic-pick' });
  const draw = () => {
    const preview = st.photo_url ? h('span', { class: 'bav', style: { width: '84px', height: '84px' } }, h('img', { src: st.photo_url, alt: '' }))
      : babyAvatar({ id: initial.id, avatar: st.avatar }, 84);
    const upload = h('button', { type: 'button', class: 'btn small', onclick: busy(async () => {
      const f = await pickFile('image/*');
      if (!f) return;
      const r = await uploadImage(f, 'photo', 640);
      st.photo_id = r.id; st.photo_url = r.url; draw();
    }) }, st.photo_url ? '사진 바꾸기' : '사진 올리기');
    clear(box).append(
      h('div', { class: 'pic-top' }, preview, h('div', null, h('b', null, '아기 사진'), h('small', { class: 'muted' }, '사진을 올리거나 아래 그림 중에서 골라 주세요. 가족만 볼 수 있어요.'),
        h('div', { class: 'row', style: { gap: '6px', marginTop: '8px' } }, upload, st.photo_url ? h('button', { type: 'button', class: 'btn small ghost', onclick: () => { st.photo_id = ''; st.photo_url = null; draw(); } }, '사진 빼기') : null))),
      h('div', { class: 'pic-row', role: 'radiogroup', 'aria-label': '기본 그림' }, ...AVATARS.map((k) => {
        const b2 = h('button', { type: 'button', class: 'bav-btn' + (!st.photo_url && st.avatar === k ? ' on' : ''), 'aria-label': '기본 그림 ' + k.slice(1), onclick: () => { st.avatar = k; st.photo_id = ''; st.photo_url = null; draw(); } });
        b2.innerHTML = `<span class="bav">${avatarSvg(k)}</span>`;
        return b2;
      })));
  };
  draw();
  return box;
}

/**
 * Baby form. Editing: one baby, onSave(body). Adding: 한 명 / 쌍둥이 / 세쌍둥이 in one go — shared birthday,
 * each baby with its own name, picture, sex and birth weight; onSave(body) runs once per baby, then opts.done(bodies).
 * A baby already saved is not sent again if a later one fails and the parent taps the button again.
 */
export function babyForm(initial = {}, onSave, opts = {}) {
  const adding = !initial.id;
  const st = { count: 1, born: initial.birth_date || !initial.due_date ? 'born' : 'due', saved: [] };
  const birth = h('input', { type: 'date', value: initial.birth_date || '', max: kstDate() });
  const due = h('input', { type: 'date', value: initial.due_date || '' });
  const prem = h('input', { type: 'checkbox', checked: initial.premature ? true : null });
  const base = S.me?.babies?.length || 0;
  const kids = [0, 1, 2].map((n) => {
    const src = n === 0 ? initial : {};
    return {
      gender: src.gender || '',
      pic: { avatar: src.avatar || (src.id ? defaultAvatar(src) : AVATARS[(base + n) % AVATARS.length]), photo_id: src.photo_id || '', photo_url: src.photo_url || null },
      name: h('input', { type: 'text', value: src.name || '', placeholder: '태명이나 이름', maxlength: 20 }),
      bw: h('input', { type: 'number', inputmode: 'numeric', placeholder: '예: 3200', value: src.birth_weight_g || '' }),
      al: h('input', { type: 'text', placeholder: '예: 우유, 달걀 (쉼표로 구분)', value: (src.allergies || []).join(', ') }),
      src,
    };
  });
  const ORD = ['첫째', '둘째', '셋째'];
  const kidsWrap = h('div');
  const drawKids = () => {
    clear(kidsWrap).append(...kids.slice(0, st.count).map((k, n) => {
      const sex = h('div', { class: 'field' }, h('span', { class: 'flabel' }, '성별 (또래 비교에 써요)'), seg([['F', '여아'], ['M', '남아'], ['', '선택 안 함']], k.gender, (v) => { k.gender = v; }));
      const parts = [field(st.count > 1 ? `${ORD[n]} 이름` : '아기 이름', k.name), picturePicker(k.pic, k.src), sex,
        st.born === 'born' ? field('출생 체중 (g, 몰라도 돼요)', k.bw) : null, field('알레르기 (있다면)', k.al)];
      return st.count > 1 ? h('div', { class: 'card kid-card' }, h('div', { class: 'over', style: { marginBottom: '10px' } }, `${ORD[n]} 아기`), ...parts) : h('div', null, ...parts);
    }));
  };
  const dueWrap = h('div');
  const drawDue = () => clear(dueWrap).append(st.born === 'born' && prem.checked ? field('원래 출산 예정일', due, '이른둥이는 예정일 기준 나이(교정 연령)로 발달을 비교해요.') : '');
  prem.onchange = drawDue;
  const birthWrap = h('div');
  const drawBirth = () => {
    clear(birthWrap).append(st.born === 'born'
      ? h('div', null, field(st.count > 1 ? '생년월일 (함께 태어났어요)' : '생년월일', birth), h('label', { class: 'check' }, prem, '37주 전에 태어난 이른둥이예요'), dueWrap)
      : field('출산 예정일', due, '태어나면 생년월일로 바꿔 주세요. 접종 일정은 그때 만들어져요.'));
    drawDue();
  };
  drawBirth(); drawKids();
  const save = busy(async () => {
    const bodies = kids.slice(0, st.count).map((k) => ({
      avatar: k.pic.avatar, photo_id: k.pic.photo_id || '', name: k.name.value.trim(), gender: k.gender || null, allergies: k.al.value,
      birth_date: st.born === 'born' ? birth.value || null : null,
      due_date: st.born === 'due' || prem.checked ? due.value || null : null,
      premature: st.born === 'born' && prem.checked, birth_weight_g: st.born === 'born' && k.bw.value ? Number(k.bw.value) : null,
    }));
    bodies.forEach((b, n) => { if (!b.name) throw new Error(st.count > 1 ? `${ORD[n]} 아기 이름(태명)을 입력해 주세요.` : '이름(태명)을 입력해 주세요.'); });
    if (st.born === 'born' && !birth.value) throw new Error('생년월일을 입력해 주세요.');
    if (st.born === 'born' && prem.checked && !due.value) throw new Error('원래 출산 예정일을 입력해 주세요.');
    if (st.born === 'due' && !due.value) throw new Error('출산 예정일을 입력해 주세요.');
    if (!adding) return onSave(bodies[0]);
    for (let n = 0; n < bodies.length; n++) {
      if (st.saved[n]) continue;
      await onSave(bodies[n]);
      st.saved[n] = true;
    }
    st.saved = [];
    if (opts.done) await opts.done(bodies);
  });
  const ctaText = () => !adding ? '저장' : st.count > 1 ? `아기 ${st.count}명 등록하기` : (opts.cta || '아기 등록하기');
  const cta = h('button', { class: 'btn primary block', style: { minHeight: '52px' }, onclick: save }, ctaText());
  return h('div', null,
    adding && opts.multi !== false ? h('div', { class: 'field' }, h('span', { class: 'flabel' }, '한 번에 등록할 아기'),
      seg([[1, '한 명'], [2, '쌍둥이'], [3, '세쌍둥이']], st.count, (v) => { st.count = Number(v); drawBirth(); drawKids(); cta.textContent = ctaText(); })) : null,
    h('div', { class: 'field', style: { marginTop: '4px' } }, h('span', { class: 'flabel' }, '태어났나요?'), seg([['born', '태어났어요'], ['due', '아직 뱃속이에요']], st.born, (v) => { st.born = v; drawBirth(); drawKids(); })),
    birthWrap,
    kidsWrap,
    cta);
}

function onboarding() {
  clear(app).append(h('div', { class: 'auth' },
    h('div', { class: 'logo' }, h('img', { src: '/icon.svg', alt: '' }), '베이비픽'),
    welcomeArt(),
    h('h2', null, '아기를 소개해 주세요'),
    h('p', { class: 'muted' }, '생년월일을 넣으면 국가예방접종·영유아검진 일정을 자동으로 만들어 드려요.'),
    babyForm({}, (body) => api('/api/babies', { body }), { done: async (bodies) => { await loadMe(); moreBabies(bodies[bodies.length - 1]); } }),
    h('div', { class: 'or' }, '또는'),
    h('button', { class: 'btn block', onclick: () => joinScreen('') }, '가족에게 받은 초대 코드가 있어요'),
    h('p', { class: 'center', style: { marginTop: '18px' } }, h('button', { class: 'linkbtn', onclick: () => { setTokens(null); location.reload(); } }, '로그아웃')),
    footer()));
}

/** 을/를 by the last syllable (받침이 있으면 '을'). */
function eul(name) { const c = name.charCodeAt(name.length - 1); return c >= 0xac00 && c <= 0xd7a3 && (c - 0xac00) % 28 ? '을' : '를'; }

/** After the first baby: twins and older siblings are common, so offer to add more before starting. */
function moreBabies(last) {
  clear(app).append(h('div', { class: 'auth' },
    h('div', { class: 'logo' }, h('img', { src: '/icon.svg', alt: '' }), '베이비픽'),
    h('h2', null, S.me.babies.length > 1 ? `아기 ${S.me.babies.length}명을 등록했어요` : `${last.name}${eul(last.name)} 등록했어요`),
    h('p', { class: 'muted' }, '쌍둥이나 형제·자매가 있으면 지금 함께 등록해 두세요. 나중에 맨 위 아기 이름을 눌러서도 추가할 수 있어요.'),
    h('div', { class: 'list', style: { margin: '16px 0' } }, ...S.me.babies.map((b) => h('div', { class: 'li' }, babyAvatar(b, 44),
      h('span', { class: 'x' }, h('b', null, b.name), h('small', { class: 'muted' }, b.age?.label || (b.birth_date ? b.birth_date + ' 출생' : '예정일 ' + b.due_date)))))),
    h('button', { class: 'btn primary block', style: { minHeight: '52px' }, onclick: () => { location.hash = '#today'; start(); } }, S.me.babies.length > 1 ? '이대로 시작하기' : `${last.name}만 있어요 · 시작하기`),
    h('div', { style: { marginTop: '10px', gap: '8px', display: 'grid' } },
      h('button', { class: 'btn block', onclick: () => addAnother(last, true) }, '+ 쌍둥이 추가 (생일이 같아요)'),
      h('button', { class: 'btn block', onclick: () => addAnother(last, false) }, '+ 형제·자매 추가'))));
}

function addAnother(last, twin) {
  const init = twin ? { birth_date: last.birth_date, due_date: last.due_date, premature: last.premature } : {};
  clear(app).append(h('div', { class: 'auth' },
    h('button', { class: 'btn small', onclick: () => moreBabies(last) }, '← 뒤로'),
    h('h2', { style: { marginTop: '14px' } }, twin ? '쌍둥이를 소개해 주세요' : '형제·자매를 소개해 주세요'),
    h('p', { class: 'muted' }, twin ? '생일은 먼저 등록한 아기와 같게 넣어 두었어요. 이름과 사진만 바꿔 주세요.' : '이미 자란 아이도 생년월일을 넣으면 접종·검진 일정이 만들어져요.'),
    babyForm(init, (body) => api('/api/babies', { body }), { cta: '이 아기도 등록하기', multi: !twin, done: async (bodies) => { await loadMe(); moreBabies(bodies[bodies.length - 1]); } })));
}

// 초대 코드가 있어요: typed before signing in; kept for this tab, and used the moment sign-in or sign-up finishes
function joinBox(mode) {
  const has = pendingJoin !== null && pendingJoin !== undefined;
  const inp = h('input', { type: 'text', value: pendingJoin || '', placeholder: '초대 코드 8자리', maxlength: 12, autocomplete: 'off', 'aria-label': '초대 코드', style: { textTransform: 'uppercase', letterSpacing: '.15em', textAlign: 'center', fontWeight: 800 } });
  const save = () => { const v = inp.value.trim().toUpperCase(); pendingJoin = v; sessionStorage.setItem('bp_join', v); };
  inp.addEventListener('input', save);
  const box = h('div', { class: 'join-box' + (has ? ' open' : '') },
    h('button', { type: 'button', class: 'join-toggle', 'aria-expanded': String(has), onclick: () => {
      const open = !box.classList.contains('open');
      box.classList.toggle('open', open); box.querySelector('.join-toggle').setAttribute('aria-expanded', String(open));
      if (open) { save(); inp.focus(); } else { pendingJoin = null; sessionStorage.removeItem('bp_join'); }
    } }, h('b', null, '가족에게 받은 초대 코드가 있어요'), h('span', { class: 'chev' }, '›')),
    h('div', { class: 'join-in' }, inp,
      h('p', { class: 'muted' }, mode === 'signup' ? '가입을 마치면 바로 초대한 가족 공간에 들어가요.' : '로그인하면 바로 초대한 가족 공간에 들어가요. 처음이면 아래 ‘이메일로 가입’을 눌러 주세요.')));
  return box;
}

export function joinScreen(code, opts = {}) {
  const inp = h('input', { type: 'text', value: code || '', placeholder: '8자리 코드', maxlength: 12, autocomplete: 'off', style: { textTransform: 'uppercase', letterSpacing: '.15em', fontSize: '20px', textAlign: 'center' } });
  const err = h('div', { class: 'notice warn hide', style: { margin: '0 0 10px' } });
  // opened from inside the app, this screen replaced the shell: reload to get it back
  const resume = (hash) => { location.hash = hash; if (shellBuilt) location.reload(); else start(); };
  const leave = () => { sessionStorage.removeItem('bp_join'); pendingJoin = null; if (S.me?.family_id) resume(opts.back || '#today'); else onboarding(); };
  const go = h('button', { class: 'btn primary block', style: { minHeight: '50px' }, onclick: busy(async () => {
    err.classList.add('hide');
    const v = inp.value.trim().toUpperCase();
    if (!v) { inp.focus(); throw new Error('초대 코드를 입력해 주세요.'); }
    let r;
    try { r = await api('/api/family/join', { body: { code: v } }); } catch (e) { err.textContent = e.message || '초대 코드를 확인해 주세요.'; err.classList.remove('hide'); return; }
    sessionStorage.removeItem('bp_join'); pendingJoin = null;
    await loadMe();
    const msg = r.family_name ? `${r.family_name}에 참여했어요.` : '가족 공간에 참여했어요.';
    if (shellBuilt) sessionStorage.setItem('bp_toast', msg); else toast(msg);
    resume('#today');
  }) }, '참여하기');
  clear(app).append(h('div', { class: 'auth' },
    h('div', { class: 'logo' }, h('img', { src: '/icon.svg', alt: '' }), '베이비픽'),
    h('h2', null, '가족 공간에 참여하기'),
    h('p', { class: 'muted' }, '초대한 가족이 알려 준 코드를 입력하세요. 참여하면 아기 기록을 함께 보고 남길 수 있어요.'),
    field('초대 코드', inp),
    err,
    go,
    S.me?.family_id && S.me.babies.length ? h('p', { class: 'muted', style: { fontSize: '13px', marginTop: '10px' } }, '다른 가족 공간에 참여하면 그 공간이 지금 보는 공간이 돼요.') : null,
    h('p', { class: 'center', style: { marginTop: '14px' } }, h('button', { class: 'linkbtn', onclick: leave }, opts.back ? '← 돌아가기' : '나중에 할게요'))));
  if (opts.auto && code) go.click();
}

// ---- back button after login ------------------------------------------------------------------
// The entry the app was opened on becomes a marker (bpRoot) with one more entry (bpApp) on top. Back inside the
// app walks through the app's own pages as usual; landing on the marker means the next back would leave the app
// for the login screen, so ask first: 로그아웃할까요? 예 → log out to the login screen, 아니요 → 홈.
// Chrome on phones skips, on the system back key, any entry that added another one without a tap ("history
// manipulation intervention"): so the bpApp step is only ever pushed from a tap (first touch, or the answer to the
// question), and the question itself opens without a history entry.
let guardArmed = false;
function armBackGuard() {
  if (guardArmed) return;
  guardArmed = true;
  // after a reload in the same tab the marker is still further back in history: don't add a second one
  if (!sessionStorage.getItem('bp_guard') || history.state?.bpRoot) {
    history.replaceState({ ...(history.state || {}), bpRoot: 1 }, '');
    sessionStorage.setItem('bp_guard', '1');
  }
  const pushStep = () => { if (history.state?.bpRoot && !history.state.bpSheet) history.pushState({ bpApp: 1 }, ''); };
  // the first tap anywhere arms the step (a tap that also opens a page adds its own entry right after)
  const first = () => { removeEventListener('pointerdown', first, true); removeEventListener('keydown', first, true); pushStep(); };
  if (history.state?.bpRoot) { addEventListener('pointerdown', first, true); addEventListener('keydown', first, true); }
  let asking = false;
  window.addEventListener('popstate', async () => {
    if (!history.state?.bpRoot || history.state.bpSheet || asking || !S.tokens) return;
    asking = true;
    await askLogout();
    asking = false;
  });
}
/** Ask 로그아웃하시겠어요? without adding history: 예 → login screen, 아니요 → 홈. */
async function askLogout() {
  closeSheets();
  const yes = await confirmSheet('로그아웃', '로그아웃하시겠어요? 로그아웃하면 로그인 화면으로 가요.', '예, 로그아웃', true, { cancel: '아니요', noHistory: true });
  if (yes) { logout(); return; }
  // 홈 goes right on top of the start entry (re-armed by this tap), so the next back asks again
  if (history.state?.bpRoot) history.pushState({ bpApp: 1 }, '', '#today');
  else if (location.hash !== '#today') history.replaceState(history.state, '', '#today');
  render();
}
// Back past the app lands on the page from before signing in (the login screen), which the browser restores from
// its back-forward cache as it was, logged out. If this phone is signed in, open the app there and ask instead.
addEventListener('pageshow', (e) => {
  if (!e.persisted || shellBuilt) return;
  let signedIn = false;
  try { signedIn = !!JSON.parse(localStorage.getItem('bp_tokens') || 'null'); } catch { /* treat as signed out */ }
  if (!signedIn) return;
  sessionStorage.setItem('bp_ask_logout', '1');
  location.replace('/app/#today');
  location.reload();
});

// ---- shell --------------------------------------------------------------------------------------
let shellBuilt = false, mainEl, topEl, tabsEl, offEl;
// 물어보기 moved to the AI베베 floating button; its tab became 육아정보 (식단·접종·소아과 in one place)
// 매일 쓰는 것 순서: 홈(기록) · 오늘 할 일 · 리포트 · 일정 · 우리동네(병원·약국·육아방·나눔장터). 육아정보·AI 스튜디오는 홈의 전체 메뉴와 마이페이지에.
const TABS = [['today', '홈', 'today'], ['checklist', '체크리스트', 'check'], ['weekly', '리포트', 'chart'], ['calendar', '일정', 'cal'], ['local', '우리동네', 'local']];
const TAB_OF = { community: 'local', market: 'local', feedlog: 'weekly', growth: 'weekly', reminders: 'checklist', logs: 'today' };

function start() {
  const said = sessionStorage.getItem('bp_toast'); if (said) { sessionStorage.removeItem('bp_toast'); setTimeout(() => toast(said), 300); }
  armBackGuard();
  buildShell();
  if (sessionStorage.getItem('bp_ask_logout')) { sessionStorage.removeItem('bp_ask_logout'); setTimeout(askLogout, 300); }
  openSocket();
  flushQueue();
  render();
  // unread notices drop in as a deck a moment after opening (once per new notice)
  setTimeout(() => { if (route.name !== 'notifications') import('./notice.js').then((m) => m.showDeck()).catch(() => {}); }, 1200);
}

function buildShell() {
  if (shellBuilt) return;
  shellBuilt = true;
  offEl = h('div', { class: 'offline-bar hide' });
  topEl = h('header', { class: 'top' });
  mainEl = h('main', { class: 'view', id: 'view' });
  tabsEl = h('nav', { class: 'tabs', 'aria-label': '주요 메뉴' });
  const fab = h('button', { class: 'bebe-fab', 'aria-label': 'AI베베에게 물어보기', onclick: () => import('./chat.js').then((m) => m.openBebe()).catch(fail) });
  fab.innerHTML = `<span class="bebe-face">${bebeSvg()}</span><b>AI베베</b>`;
  clear(app).append(topEl, offEl, mainEl, fab, tabsEl);
  window.addEventListener('hashchange', render);
  window.addEventListener('online', () => { S.online = true; drawOffline(); flushQueue(); });
  window.addEventListener('offline', () => { S.online = false; drawOffline(); });
  on((type, m) => {
    if (type === 'queue') drawOffline();
    if (type === 'me') drawTop();
    // a family alert went out: ask the server how many are really unread for me (it may have been for someone else,
    // or a duplicate the server skipped), and only say so when my count actually went up
    if (type === 'rt' && m.type === 'notification' && m.except !== S.me?.user?.id) syncUnread(m.title);
    if (type === 'unread') { S.me.unread = m; drawTop(); }
    if (type === 'credits' && S.me) { S.me.credits = m; drawTop(); }
    if (type === 'rt' && m.type === 'baby') loadMe().catch(() => {});
  });
  drawOffline();
  document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') syncUnread(); });
}

let unreadBusy = false;
async function syncUnread(title) {
  if (unreadBusy || !S.me) return;
  unreadBusy = true;
  try {
    const r = await api('/api/notifications/unread');
    const before = S.me.unread || 0;
    if (r.unread !== before) { S.me.unread = r.unread; drawTop(); }
    if (r.unread > before && route.name !== 'notifications') import('./notice.js').then((m) => m.showDeck()).catch(() => { if (title) toast(title); });
  } catch {} finally { unreadBusy = false; }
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
    b ? babyAvatar(b, 40) : h('span', { class: 'av' }, '+'),
    h('span', { class: 'ell' }, h('b', null, b ? b.name : '아기 등록'), h('small', { class: 'muted' }, b ? b.age?.label || '' : '눌러서 아기를 등록해요')));
  const bell = h('a', { class: 'icon-btn', href: '#notifications', 'aria-label': '알림' }, icon('bell'), S.me?.unread ? h('span', { class: 'badge' }, S.me.unread > 9 ? '9+' : S.me.unread) : null);
  const menu = h('a', { class: 'icon-btn', href: '#more', 'aria-label': '설정' }, icon('menu'));
  // family credits, always one tap from 충전 (shown once the family exists)
  const cr = S.me?.family_id ? h('a', { class: 'top-credit' + ((S.me.credits || 0) < 150 ? ' low' : ''), href: '#credits', 'aria-label': `우리 가족 크레딧 ${(S.me.credits || 0).toLocaleString('ko-KR')}, 눌러서 충전` },
    h('small', null, '크레딧'), h('b', { class: 'num' }, (S.me.credits || 0).toLocaleString('ko-KR')), (S.me.credits || 0) < 150 ? h('span', { class: 'plus' }, '충전') : null) : null;
  clear(topEl).append(babyBtn, cr, bell, menu);
}

function babySwitcher() {
  sheet('아기 선택', (close) => h('div', null,
    h('div', { class: 'list' }, ...S.me.babies.map((b) => h('button', { class: 'li', onclick: busy(async () => {
      await api('/api/me', { method: 'PATCH', body: { current_baby_id: b.id } });
      await loadMe(); close(); render();
    }) }, babyAvatar(b, 44), h('span', { class: 'x' }, h('b', null, b.name), h('small', { class: 'muted' }, b.age?.label || '')), b.id === S.baby?.id ? h('span', { class: 'chip brand' }, '보는 중') : null))),
    S.me.family_role !== 'HELPER' ? h('button', { class: 'btn block', style: { marginTop: '12px' }, onclick: () => { close(); location.hash = '#more/babies/new'; } }, '+ 아기 추가 (쌍둥이·형제)') : null));
}

function drawTabs() {
  clear(tabsEl).append(...TABS.map(([r, label, ic]) => h('a', { href: '#' + r, class: route.name === r || TAB_OF[route.name] === r ? 'on' : '' }, icon(ic), label)));
}

const views = {
  today: () => import('./today.js').then((m) => m.today),
  logs: () => import('./today.js').then((m) => m.logs),
  growth: () => import('./health.js').then((m) => m.growth),
  foods: () => import('./health.js').then((m) => m.foods),
  reports: () => import('./health.js').then((m) => m.reports),
  info: () => import('./info.js').then((m) => m.info),
  feedlog: () => import('./journal.js').then((m) => m.feedlog),
  weekly: () => import('./journal.js').then((m) => m.weekly),
  checklist: () => import('./checklist.js').then((m) => m.checklist),
  calendar: () => import('./calendar.js').then((m) => m.calendar),
  local: () => import('./local.js').then((m) => m.local),
  community: () => import('./local.js').then((m) => m.community),
  market: () => import('./market.js').then((m) => m.market),
  notifications: () => import('./more.js').then((m) => m.notifications),
  more: () => import('./more.js').then((m) => m.more),
  voice: () => import('./voice.js').then((m) => m.voice),
  studio: () => import('./studio.js').then((m) => m.studio),
  credits: () => import('./credits.js').then((m) => m.credits),
  reminders: () => import('./reminders.js').then((m) => m.reminders),
};

let cleanup = null, renderSeq = 0;
export async function render() {
  parseRoute();
  if (!S.me) return;
  // old links to the 물어보기 screen (#chat, #chat?q=…) open the AI베베 panel over 오늘
  if (route.name === 'chat') {
    const q = route.q.get('q');
    history.replaceState(null, '', '#today');
    render();
    import('./chat.js').then((m) => m.openBebe(q ? { text: q } : {})).catch(fail);
    return;
  }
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
    window.scrollTo(0, 0);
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

// Updates: a tab left open keeps running the old app. Every release bumps the version in /sw.js, so when the app
// comes back to the front we compare it with the version we started with, and reload at a quiet moment
// (no sheet, wait screen or typing in progress) if a new release went out.
if ('serviceWorker' in navigator) navigator.serviceWorker.register('/sw.js').catch(() => {});
{
  const ver = () => fetch('/sw.js', { cache: 'no-store' }).then((r) => r.text()).then((t) => (t.match(/bp-v\d+/) || [''])[0]).catch(() => '');
  const boot = ver();
  let lastCheck = Date.now(), stale = false;
  const quiet = () => !document.querySelector('.sheet-bg, .wait-veil, .bebe-bg') && !['INPUT', 'TEXTAREA', 'SELECT'].includes(document.activeElement?.tagName);
  const reloadIfStale = () => { if (stale && quiet()) location.reload(); };
  document.addEventListener('visibilitychange', async () => {
    if (document.visibilityState !== 'visible' || stale || Date.now() - lastCheck < 60000) return;
    lastCheck = Date.now();
    const [a, b] = await Promise.all([boot, ver()]);
    if (a && b && a !== b) { stale = true; reloadIfStale(); window.addEventListener('hashchange', reloadIfStale); }
  });
}
boot().catch(fail);
