// Native append/replaceChildren would print null and stringify arrays; views pass optional parts.
for (const m of ["append", "replaceChildren"]) { const f = Element.prototype[m]; Element.prototype[m] = function (...k) { return f.apply(this, k.flat(Infinity).filter((c) => c != null && c !== false)); }; }
// BabyPick operations console. Admin role required (email login, or SSO from the integrated Prototie admin hub).
const root = document.getElementById('root');
const KEY = 'bp_admin_tokens';
let tokens = JSON.parse(localStorage.getItem(KEY) || 'null');
let me = null;

function h(tag, attrs, ...kids) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs || {})) {
    if (v == null || v === false) continue;
    if (k === 'class') el.className = v;
    else if (k === 'style' && typeof v === 'object') Object.assign(el.style, v);
    else if (k.startsWith('on')) el.addEventListener(k.slice(2), v);
    else if (v === true) el.setAttribute(k, '');
    else el.setAttribute(k, v);
  }
  for (const c of kids.flat(9)) if (c != null && c !== false) el.append(c instanceof Node ? c : String(c));
  return el;
}
const clear = (el) => { el.replaceChildren(); return el; };
function toast(m, err) { const t = h('div', { class: 'toast' + (err ? ' err' : '') }, m); document.body.append(t); setTimeout(() => t.remove(), 3000); }
const fmt = (ms) => ms ? new Date(ms + 9 * 3600e3).toISOString().slice(0, 16).replace('T', ' ') : '';
const busy = (fn) => async (e) => { const b = e?.currentTarget; if (b) b.disabled = true; try { await fn(e); } catch (err) { toast(err.message, true); } finally { if (b) b.disabled = false; } };

async function api(path, opt = {}) {
  const headers = { ...(opt.body !== undefined ? { 'content-type': 'application/json' } : {}), ...(tokens ? { authorization: 'Bearer ' + tokens.access } : {}) };
  let r = await fetch(path, { method: opt.method || (opt.body !== undefined ? 'POST' : 'GET'), headers, body: opt.body !== undefined ? JSON.stringify(opt.body) : undefined });
  if (r.status === 401 && tokens?.refresh && !opt._r) {
    const rf = await fetch('/api/auth/refresh', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ refresh: tokens.refresh }) });
    if (rf.ok) { tokens = (await rf.json()).tokens; localStorage.setItem(KEY, JSON.stringify(tokens)); return api(path, { ...opt, _r: true }); }
    tokens = null; localStorage.removeItem(KEY); login('세션이 만료되었어요.'); throw new Error('로그인이 필요합니다.');
  }
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(j.error || `오류 (${r.status})`);
  return j;
}

// hub SSO hand-off: /admin/#oauth=<base64url tokens>
if (location.hash.startsWith('#oauth=')) {
  try { const raw = atob(location.hash.slice(7).replace(/-/g, '+').replace(/_/g, '/')); tokens = JSON.parse(decodeURIComponent(escape(raw))); localStorage.setItem(KEY, JSON.stringify(tokens)); } catch {}
  history.replaceState(null, '', '/admin/#dash');
}

function login(msg) {
  const email = h('input', { type: 'email', placeholder: '관리자 이메일', autocomplete: 'email' });
  const pw = h('input', { type: 'password', placeholder: '비밀번호', autocomplete: 'current-password' });
  const go = busy(async () => {
    const r = await fetch('/api/auth/login', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ email: email.value.trim(), password: pw.value }) });
    const j = await r.json();
    if (!r.ok) throw new Error(j.error);
    tokens = j.tokens; localStorage.setItem(KEY, JSON.stringify(tokens)); boot();
  });
  pw.addEventListener('keydown', (e) => e.key === 'Enter' && go({}));
  clear(root).append(h('div', { class: 'login card' }, h('div', { class: 'logo', style: { marginBottom: '12px' } }, h('img', { src: '/icon.svg', alt: '' }), '베이비픽 운영 관리'),
    msg ? h('div', { class: 'notice warn', style: { marginBottom: '10px' } }, msg) : null,
    h('label', { class: 'field' }, h('span', null, '이메일'), email), h('label', { class: 'field' }, h('span', null, '비밀번호'), pw),
    h('button', { class: 'btn primary block', onclick: go }, '로그인'),
    h('p', { class: 'muted', style: { fontSize: '12px', marginTop: '10px' } }, '프로토타이 통합 관리자에서 들어오면 자동으로 로그인돼요. 관리자 권한은 ADMIN_EMAILS에 등록된 계정만 가질 수 있어요.')));
}

const PAGES = [['dash', '대시보드'], ['reports', '신고·검수'], ['users', '사용자'], ['kb', '지식베이스(RAG)'], ['rules', '규칙 엔진'], ['partners', '제휴 코드'], ['banners', '지역 배너'], ['places', '병원·약국'], ['notice', '공지 발송'], ['audit', '감사 로그']];
let mainEl, navEl, openReports = 0;

async function boot() {
  if (!tokens) return login();
  try { me = await api('/api/me'); } catch (e) { return login(e.message); }
  if (me.user.role !== 'admin') { tokens = null; localStorage.removeItem(KEY); return login('관리자 권한이 없는 계정이에요.'); }
  navEl = h('nav', { class: 'side' });
  mainEl = h('main');
  clear(root).append(h('div', { class: 'wrap' }, navEl, mainEl));
  window.addEventListener('hashchange', route);
  route();
}
function drawNav(cur) {
  clear(navEl).append(h('a', { class: 'logo', href: '/' }, h('img', { src: '/icon.svg', alt: '' }), '베이비픽 운영'),
    ...PAGES.map(([k, l]) => h('a', { href: '#' + k, class: cur === k ? 'on' : '' }, l, k === 'reports' && openReports ? h('span', { class: 'badge' }, openReports) : null)),
    h('a', { href: '/app/', style: { marginTop: '16px' } }, '← 앱으로'),
    h('a', { href: '#', onclick: (e) => { e.preventDefault(); localStorage.removeItem(KEY); tokens = null; login(); } }, '로그아웃'),
    h('div', { style: { fontSize: '11px', color: '#8f877c', padding: '10px' } }, me.user.email || me.user.name));
}
async function route() {
  const page = (location.hash.slice(1) || 'dash').split('?')[0];
  drawNav(page);
  clear(mainEl).append(h('p', { class: 'muted' }, '불러오는 중…'));
  try { await (VIEWS[page] || VIEWS.dash)(); } catch (e) { clear(mainEl).append(h('div', { class: 'notice red' }, e.message)); }
}

const VIEWS = {
  async dash() {
    const s = await api('/api/admin/stats');
    openReports = s.reports_open; drawNav('dash');
    const byDay = {};
    s.ai_usage.forEach((u) => { byDay[u.day] = (byDay[u.day] || 0) + u.calls; });
    const days = Object.keys(byDay).sort();
    const max = Math.max(1, ...Object.values(byDay));
    const today = days[days.length - 1];
    const todayRows = s.ai_usage.filter((u) => u.day === today);
    const q = {};
    s.ai_quality.forEach((x) => { q[x.kind] ||= { shown: 0, corrected: 0 }; q[x.kind].shown += x.shown; q[x.kind].corrected += x.corrected; });
    const C = s.config;
    clear(mainEl).append(h('h2', null, '대시보드'),
      h('div', { class: 'kpis' }, ...[['전체 사용자', s.users], ['오늘 가입', s.users_today], ['오늘 활성', s.active_today], ['가족 공간', s.families], ['아기 프로필', s.babies], ['오늘 기록', s.logs_today], ['오늘 AI 대화', s.chats_today], ['오늘 응급 신호', s.redflag_today], ['판매 중 물건', s.market_open], ['오늘 게시글', s.posts_today], ['미처리 신고', s.reports_open]].map(([l, v]) => h('div', { class: 'kpi' }, h('small', null, l), h('b', null, v ?? 0)))),
      h('h3', { style: { marginTop: '22px' } }, `AI 호출 (최근 14일 · 일일 한도 ${s.ai_daily_cap})`),
      days.length ? h('div', { class: 'bars', style: { marginBottom: '26px' } }, ...days.map((d) => h('div', { style: { height: `${(byDay[d] / max) * 100}%` }, title: `${d}: ${byDay[d]}회` }, h('span', null, d.slice(5))))) : h('p', { class: 'muted' }, '아직 AI 호출이 없어요.'),
      todayRows.length ? h('table', { class: 't' }, h('tr', null, ...['종류', '모델', '호출', '오류', '입력 토큰', '출력 토큰', '평균 ms'].map((x) => h('th', null, x))),
        ...todayRows.map((u) => h('tr', null, h('td', null, u.kind), h('td', null, u.model), h('td', null, u.calls), h('td', null, u.errors), h('td', null, u.tokens_in), h('td', null, u.tokens_out), h('td', null, Math.round(u.ms_total / Math.max(1, u.calls)))))) : null,
      h('h3', { style: { marginTop: '22px' } }, 'AI 품질 (14일, 사용자 수정률)'),
      Object.keys(q).length ? h('table', { class: 't' }, h('tr', null, h('th', null, '기능'), h('th', null, '노출'), h('th', null, '수정'), h('th', null, '수정률')),
        ...Object.entries(q).map(([k, v]) => h('tr', null, h('td', null, { chat_log: '대화→기록', bottle: '젖병 판독', ocr: '일정 OCR', redflag: '응급 신호' }[k] || k), h('td', null, v.shown), h('td', null, v.corrected), h('td', null, v.shown ? `${Math.round((v.corrected / v.shown) * 100)}%` : '-')))) : h('p', { class: 'muted' }, '데이터 없음'),
      h('h3', { style: { marginTop: '22px' } }, '연동 설정 상태'),
      h('table', { class: 't' }, ...[['JWT_SECRET', C.jwt_secret], ['ENC_KEY (사진 암호화)', C.enc_key], ['Workers AI', C.ai], ['Google OAuth', C.google], ['Kakao 로그인', C.kakao], ['Apple 로그인', C.apple], ['공공데이터 (HIRA)', C.data_go_kr], ['통합 관리자 SSO', C.hub_sso], ['메일 수신 (전달 주소)', C.mail_inbound]].map(([k, v]) => h('tr', null, h('td', null, k), h('td', { class: v ? 'ok' : 'no' }, v ? '설정됨' : '미설정')))),
      h('p', { class: 'muted', style: { marginTop: '12px' } }, `알림 스케줄러 마지막 실행: ${s.scheduler_last_run ? fmt(Number(s.scheduler_last_run)) : '아직 없음'} `, h('button', { class: 'btn small', onclick: busy(async () => { await api('/api/admin/scheduler/run', { body: {} }); toast('스케줄러를 실행했어요.'); route(); }) }, '지금 실행')));
  },

  async reports() {
    const st = new URLSearchParams(location.hash.split('?')[1] || '');
    const status = st.get('status') || 'open';
    const r = await api('/api/admin/reports?status=' + status);
    if (status === 'open') openReports = r.reports.length;
    drawNav('reports');
    const act = (id, action, extra = {}) => busy(async () => { await api('/api/admin/reports/' + id, { body: { action, ...extra } }); toast('처리했어요.'); route(); });
    clear(mainEl).append(h('h2', null, '신고·검수 큐'),
      h('div', { class: 'toolbar' }, ...[['open', '미처리'], ['resolved', '처리됨'], ['dismissed', '기각']].map(([k, l]) => h('a', { class: 'btn small' + (status === k ? ' dark' : ''), href: `#reports?status=${k}` }, l))),
      r.reports.length ? h('table', { class: 't' }, h('tr', null, ...['시각', '유형', '사유', '대상', '작성자', '처리'].map((x) => h('th', null, x))),
        ...r.reports.map((x) => h('tr', null, h('td', null, fmt(x.created_at)), h('td', null, x.target_type, x.auto ? h('span', { class: 'chip warn', style: { marginLeft: '4px' } }, '자동') : null),
          h('td', null, x.reason, h('br'), h('small', { class: 'muted' }, x.reporter_name || '')),
          h('td', { style: { maxWidth: '360px' } }, x.target ? [h('b', null, x.target.title || ''), h('div', { class: 'muted', style: { whiteSpace: 'pre-wrap' } }, (x.target.body || x.target.description || '').slice(0, 300)), h('small', null, `상태: ${x.target.status ?? ''}${x.target.block_reason ? ' · ' + x.target.block_reason : ''}`)] : h('span', { class: 'muted' }, '(삭제됨)')),
          h('td', null, x.target?.author || ''),
          h('td', null, status === 'open' ? h('div', { class: 'row wrap' },
            x.target_type !== 'user' ? h('button', { class: 'btn small', onclick: act(x.id, 'blind') }, '숨김') : null,
            x.target_type !== 'user' ? h('button', { class: 'btn small', onclick: act(x.id, 'restore') }, '복구') : null,
            h('button', { class: 'btn small', onclick: act(x.id, 'dismiss') }, '기각'),
            x.target?.author_id ? h('button', { class: 'btn small danger', onclick: act(x.id, 'suspend', { user_id: x.target.author_id }) }, '작성자 정지') : null) : x.status)))) : h('p', { class: 'muted' }, '항목이 없어요.'));
  },

  async users() {
    const q = new URLSearchParams(location.hash.split('?')[1] || '').get('q') || '';
    const r = await api('/api/admin/users' + (q ? '?q=' + encodeURIComponent(q) : ''));
    const inp = h('input', { type: 'search', value: q, placeholder: '이메일·이름 검색' });
    inp.addEventListener('change', () => (location.hash = '#users?q=' + encodeURIComponent(inp.value.trim())));
    const act = (id, action) => busy(async () => { const reason = action === 'suspend' ? prompt('정지 사유') : ''; if (action === 'suspend' && reason === null) return; await api('/api/admin/users/' + id, { method: 'PATCH', body: { action, reason } }); toast('처리했어요.'); route(); });
    clear(mainEl).append(h('h2', null, '사용자'), h('div', { class: 'toolbar' }, inp),
      h('table', { class: 't' }, h('tr', null, ...['가입', '이름', '이메일', '로그인', '동네', '매너', '최근 접속', '상태', ''].map((x) => h('th', null, x))),
        ...r.users.map((u) => h('tr', null, h('td', null, fmt(u.created_at).slice(0, 10)), h('td', null, u.name, u.role === 'admin' ? h('span', { class: 'chip brand', style: { marginLeft: '4px' } }, '관리자') : null), h('td', null, u.email || ''), h('td', null, u.provider), h('td', null, u.nb_name || ''), h('td', null, u.manner), h('td', null, fmt(u.last_seen_at)), h('td', null, u.status),
          h('td', null, h('div', { class: 'row wrap' }, u.status === 'suspended' ? h('button', { class: 'btn small', onclick: act(u.id, 'unsuspend') }, '정지 해제') : h('button', { class: 'btn small', onclick: act(u.id, 'suspend') }, '정지'),
            u.role === 'admin' ? h('button', { class: 'btn small', onclick: act(u.id, 'remove_admin') }, '관리자 해제') : h('button', { class: 'btn small', onclick: act(u.id, 'make_admin') }, '관리자 지정')))))));
  },

  async kb() {
    const r = await api('/api/admin/kb');
    const title = h('input', { type: 'text', placeholder: '문서 제목 (예: 영아 발열 대처)' });
    const source = h('input', { type: 'text', placeholder: '출처 (예: 대한소아청소년과학회 2025 가이드)' });
    const text = h('textarea', { rows: 10, placeholder: '본문을 붙여 넣으세요. 약 500자 단위로 나눠 임베딩합니다. 같은 제목으로 다시 올리면 새 버전이 되고 이전 버전은 비활성화돼요.' });
    const q = h('input', { type: 'search', placeholder: '검색 테스트 (예: 열이 38도)' });
    const out = h('div');
    clear(mainEl).append(h('h2', null, '지식베이스 (RAG)'),
      h('p', { class: 'muted' }, 'AI 상담은 여기 활성화된 문서만 근거로 인용해요. 의료 내용은 전문가 검수를 거친 자료만 올려 주세요.'),
      h('table', { class: 't' }, h('tr', null, ...['제목', '출처', '버전', '조각', '등록', '상태', ''].map((x) => h('th', null, x))),
        ...r.docs.map((d) => h('tr', null, h('td', null, d.title), h('td', null, d.source), h('td', null, 'v' + d.version), h('td', null, d.chunks), h('td', null, fmt(d.created_at)), h('td', { class: d.active ? 'ok' : 'muted' }, d.active ? '활성' : '비활성'),
          h('td', null, h('div', { class: 'row wrap' },
            h('button', { class: 'btn small', onclick: busy(async () => { await api('/api/admin/kb/' + d.id, { method: 'PATCH', body: { active: !d.active } }); route(); }) }, d.active ? '끄기' : '켜기'),
            h('button', { class: 'btn small', onclick: busy(async () => { const x = await api('/api/admin/kb/' + d.id, { method: 'PATCH', body: { reindex: true } }); toast(`재색인 ${x.chunks}개`); route(); }) }, '재색인'),
            h('button', { class: 'btn small danger', onclick: busy(async () => { if (!confirm(`'${d.title}' 문서를 삭제할까요?`)) return; await api('/api/admin/kb/' + d.id, { method: 'DELETE' }); route(); }) }, '삭제')))))),
      h('div', { class: 'card', style: { marginTop: '16px' } }, h('h3', null, '문서 추가'), title, h('div', { style: { height: '8px' } }), source, h('div', { style: { height: '8px' } }), text,
        h('button', { class: 'btn primary', style: { marginTop: '8px' }, onclick: busy(async () => { const x = await api('/api/admin/kb', { body: { title: title.value.trim(), source: source.value.trim(), text: text.value } }); toast(`v${x.version} · ${x.chunks}개 조각으로 색인했어요.`); route(); }) }, '색인하고 저장')),
      h('div', { class: 'card', style: { marginTop: '16px' } }, h('h3', null, '검색 테스트'), h('div', { class: 'row' }, q, h('button', { class: 'btn', onclick: busy(async () => {
        const x = await api('/api/admin/kb/test', { body: { q: q.value.trim() } });
        clear(out).append(x.results.length ? h('table', { class: 't', style: { marginTop: '10px' } }, h('tr', null, h('th', null, '점수'), h('th', null, '문서'), h('th', null, '내용')), ...x.results.map((r2) => h('tr', null, h('td', null, r2.score), h('td', null, r2.title), h('td', null, r2.text.slice(0, 200))))) : h('p', { class: 'muted' }, '관련 문서를 찾지 못했어요.'));
      }) }, '검색')), out));
  },

  async rules() {
    const kind = new URLSearchParams(location.hash.split('?')[1] || '').get('kind') || 'redflag';
    const r = await api('/api/admin/rules/' + kind);
    const ta = h('textarea', { class: 'code' }, JSON.stringify(r.json, null, 2));
    clear(mainEl).append(h('h2', null, '규칙 엔진'),
      h('div', { class: 'toolbar' }, ...[['redflag', '응급 신호 (Red Flag)'], ['market_banned', '마켓 금지 품목'], ['community_block', '커뮤니티 금칙어']].map(([k, l]) => h('a', { class: 'btn small' + (kind === k ? ' dark' : ''), href: '#rules?kind=' + k }, l))),
      h('p', { class: 'muted' }, kind === 'redflag' ? '응급 신호는 AI보다 먼저 이 규칙으로 판정해요. 저장하면 즉시 적용되고 버전이 남아 언제든 되돌릴 수 있어요.' : '저장하면 즉시 적용되고 버전이 남아요.'),
      h('div', { class: 'row', style: { alignItems: 'flex-start', gap: '16px' } },
        h('div', { class: 'grow' }, ta, h('div', { class: 'row', style: { marginTop: '8px' } },
          h('button', { class: 'btn primary', onclick: busy(async () => { let v; try { v = JSON.parse(ta.value); } catch (e) { throw new Error('JSON 형식 오류: ' + e.message); } const x = await api('/api/admin/rules/' + kind, { method: 'PUT', body: { json: v } }); toast(`v${x.version}로 저장했어요.`); route(); }) }, `저장 (현재 v${r.version})`),
          h('button', { class: 'btn', onclick: () => (ta.value = JSON.stringify(r.default, null, 2)) }, '기본값 불러오기'))),
        h('div', { style: { width: '260px' } }, h('h3', null, '버전 기록'), r.history.length ? h('table', { class: 't' }, ...r.history.map((x) => h('tr', null, h('td', null, 'v' + x.version), h('td', null, fmt(x.updated_at)), h('td', null, x.version !== r.version ? h('button', { class: 'btn small', onclick: busy(async () => { if (!confirm(`v${x.version}로 되돌릴까요?`)) return; const y = await api(`/api/admin/rules/${kind}/rollback`, { body: { version: x.version } }); toast(`v${x.version} 내용을 v${y.version}로 적용했어요.`); route(); }) }, '되돌리기') : h('span', { class: 'chip sage' }, '현재'))))) : h('p', { class: 'muted' }, '아직 저장한 버전이 없어요 (기본값 사용 중).'))));
  },

  async partners() {
    const r = await api('/api/admin/partners');
    const f = { code: h('input', { type: 'text', placeholder: '코드 (비우면 자동)' }), name: h('input', { type: 'text', placeholder: '제휴처 이름' }), kind: h('select', null, h('option', { value: 'postpartum' }, '산후조리원'), h('option', { value: 'hospital' }, '병원'), h('option', { value: 'commerce' }, '커머스')), region: h('input', { type: 'text', placeholder: '지역 (예: 서울특별시 강남구)' }), link: h('input', { type: 'url', placeholder: '링크 (선택)' }) };
    clear(mainEl).append(h('h2', null, '제휴 코드 (B2B)'),
      h('table', { class: 't' }, h('tr', null, ...['코드', '이름', '종류', '지역', '사용', '상태', ''].map((x) => h('th', null, x))),
        ...r.partners.map((p) => h('tr', null, h('td', null, h('b', null, p.code)), h('td', null, p.name), h('td', null, p.kind), h('td', null, p.region || '전국'), h('td', null, p.uses), h('td', { class: p.active ? 'ok' : 'muted' }, p.active ? '사용 중' : '중지'),
          h('td', null, h('button', { class: 'btn small', onclick: busy(async () => { await api('/api/admin/partners', { body: { ...p, active: !p.active } }); route(); }) }, p.active ? '중지' : '재개'))))),
      h('div', { class: 'card', style: { marginTop: '16px' } }, h('h3', null, '코드 발급'), h('div', { class: 'grid2' }, f.code, f.name, f.kind, f.region, f.link),
        h('button', { class: 'btn primary', style: { marginTop: '10px' }, onclick: busy(async () => { const x = await api('/api/admin/partners', { body: { code: f.code.value.trim().toUpperCase() || null, name: f.name.value.trim(), kind: f.kind.value, region: f.region.value.trim() || null, link: f.link.value.trim() || null, active: true } }); toast(`코드 ${x.code} 발급`); route(); }) }, '발급')));
  },

  async banners() {
    const r = await api('/api/admin/banners');
    const f = { title: h('input', { type: 'text', placeholder: '제목' }), body: h('input', { type: 'text', placeholder: '내용 (선택)' }), link: h('input', { type: 'url', placeholder: '링크' }), region: h('input', { type: 'text', placeholder: '지역 접두사 (예: 서울특별시 강남구, 비우면 전국)' }), placement: h('select', null, h('option', { value: 'home' }, '홈'), h('option', { value: 'market' }, '마켓'), h('option', { value: 'local' }, '동네')), starts: h('input', { type: 'date' }), ends: h('input', { type: 'date' }) };
    const d2ms = (v) => (v ? Date.parse(v + 'T00:00:00+09:00') : null);
    clear(mainEl).append(h('h2', null, '지역 배너'),
      h('table', { class: 't' }, h('tr', null, ...['위치', '제목', '지역', '기간', '노출', '클릭', '상태', ''].map((x) => h('th', null, x))),
        ...r.banners.map((b) => h('tr', null, h('td', null, b.placement), h('td', null, b.title), h('td', null, b.region || '전국'), h('td', null, `${fmt(b.starts_at).slice(0, 10)} ~ ${fmt(b.ends_at).slice(0, 10)}`), h('td', null, b.views), h('td', null, b.clicks), h('td', { class: b.active ? 'ok' : 'muted' }, b.active ? '노출' : '중지'),
          h('td', null, h('div', { class: 'row' }, h('button', { class: 'btn small', onclick: busy(async () => { await api('/api/admin/banners', { body: { ...b, active: !b.active } }); route(); }) }, b.active ? '중지' : '재개'),
            h('button', { class: 'btn small danger', onclick: busy(async () => { if (!confirm('삭제할까요?')) return; await api('/api/admin/banners/' + b.id, { method: 'DELETE' }); route(); }) }, '삭제')))))),
      h('div', { class: 'card', style: { marginTop: '16px' } }, h('h3', null, '배너 추가'), h('div', { class: 'grid2' }, f.title, f.body, f.link, f.region, f.placement, h('div', { class: 'row' }, f.starts, f.ends)),
        h('button', { class: 'btn primary', style: { marginTop: '10px' }, onclick: busy(async () => { await api('/api/admin/banners', { body: { title: f.title.value.trim(), body: f.body.value.trim() || null, link: f.link.value.trim() || null, region: f.region.value.trim() || null, placement: f.placement.value, starts_at: d2ms(f.starts.value), ends_at: d2ms(f.ends.value), active: true } }); toast('추가했어요.'); route(); }) }, '추가')));
  },

  async places() {
    const r = await api('/api/admin/places?managed=1');
    const f = { name: h('input', { type: 'text', placeholder: '기관 이름' }), kind: h('select', null, h('option', { value: 'hospital' }, '병원'), h('option', { value: 'pharmacy' }, '약국')), addr: h('input', { type: 'text', placeholder: '주소' }), tel: h('input', { type: 'tel', placeholder: '전화' }), lat: h('input', { type: 'number', step: 'any', placeholder: '위도 (예: 37.5)' }), lng: h('input', { type: 'number', step: 'any', placeholder: '경도 (예: 127.0)' }), hours: h('textarea', { class: 'code', style: { minHeight: '110px' } }, '{"mon":["0900","2100"],"tue":["0900","2100"],"wed":["0900","2100"],"thu":["0900","2100"],"fri":["0900","2100"],"sat":["0900","1800"],"sun":["0900","1800"],"hol":["0900","1800"]}') };
    const chk = { is_pediatric: h('input', { type: 'checkbox', checked: true }), is_moonlight: h('input', { type: 'checkbox' }), is_night: h('input', { type: 'checkbox' }), checkup: h('input', { type: 'checkbox' }) };
    clear(mainEl).append(h('h2', null, '병원·약국'),
      h('p', { class: 'muted' }, '공공데이터(심평원) 키가 있으면 근처 기관을 자동으로 가져와요. 달빛어린이병원·야간 진료처럼 공공데이터에 표시가 없는 정보는 여기서 보완하세요.'),
      h('table', { class: 't' }, h('tr', null, ...['이름', '종류', '주소', '전화', '표시', '출처', '수정'].map((x) => h('th', null, x))),
        ...r.places.map((p) => h('tr', null, h('td', null, p.name), h('td', null, p.kind), h('td', null, p.addr || ''), h('td', null, p.tel || ''), h('td', null, [p.is_moonlight ? '달빛' : null, p.is_night ? '야간' : null, p.checkup ? '검진' : null].filter(Boolean).join(', ')), h('td', null, p.source), h('td', null, fmt(p.updated_at))))),
      h('div', { class: 'card', style: { marginTop: '16px' } }, h('h3', null, '기관 등록'), h('div', { class: 'grid2' }, f.name, f.kind, f.addr, f.tel, f.lat, f.lng),
        h('div', { class: 'row wrap', style: { margin: '10px 0' } }, h('label', { class: 'check' }, chk.is_pediatric, '소아청소년과'), h('label', { class: 'check' }, chk.is_moonlight, '달빛어린이병원'), h('label', { class: 'check' }, chk.is_night, '야간·휴일'), h('label', { class: 'check' }, chk.checkup, '영유아검진')),
        h('label', { class: 'field' }, h('span', null, '진료 시간 (JSON, 휴진은 null)'), f.hours),
        h('button', { class: 'btn primary', onclick: busy(async () => { let hours; try { hours = JSON.parse(f.hours.value); } catch { throw new Error('진료 시간 JSON 형식을 확인해 주세요.'); } await api('/api/admin/places', { body: { name: f.name.value.trim(), kind: f.kind.value, addr: f.addr.value.trim(), tel: f.tel.value.trim(), lat: Number(f.lat.value), lng: Number(f.lng.value), hours, ...Object.fromEntries(Object.entries(chk).map(([k, v]) => [k, v.checked])) } }); toast('등록했어요.'); route(); }) }, '등록')));
  },

  async notice() {
    const title = h('input', { type: 'text', placeholder: '제목', maxlength: 80 });
    const body = h('textarea', { rows: 4, placeholder: '내용', maxlength: 400 });
    const region = h('input', { type: 'text', placeholder: '지역 접두사 (비우면 전체 사용자)' });
    const link = h('input', { type: 'text', placeholder: '앱 안 링크 (예: /app/#calendar)' });
    clear(mainEl).append(h('h2', null, '공지 발송'), h('div', { class: 'card', style: { maxWidth: '560px' } }, title, h('div', { style: { height: '8px' } }), body, h('div', { style: { height: '8px' } }), region, h('div', { style: { height: '8px' } }), link,
      h('button', { class: 'btn primary', style: { marginTop: '10px' }, onclick: busy(async () => { if (!confirm('공지를 보낼까요? 대상 사용자 모두의 알림함에 들어가요.')) return; const x = await api('/api/admin/notice', { body: { title: title.value.trim(), body: body.value.trim(), region: region.value.trim() || null, link: link.value.trim() || null } }); toast(`${x.sent}명에게 보냈어요.`); }) }, '보내기')));
  },

  async audit() {
    const r = await api('/api/admin/audit');
    clear(mainEl).append(h('h2', null, '감사 로그'), h('table', { class: 't' }, h('tr', null, ...['시각', '관리자', '작업', '대상', '내용'].map((x) => h('th', null, x))),
      ...r.log.map((x) => h('tr', null, h('td', null, fmt(x.created_at)), h('td', null, x.actor_name || x.actor_id || ''), h('td', null, x.action), h('td', null, x.target || ''), h('td', null, x.detail || '')))));
  },
};

boot();
