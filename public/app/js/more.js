// Settings: babies, family sharing & roles, neighbourhood, Google, partner codes, account; notifications.
import { S, api, h, clear, toast, fail, busy, field, sheet, seg, md, hm, ago, setTokens, logout, confirmSheet, locate, babyAvatar, emit } from './core.js';
import { loadMe, babyForm, footer, render, joinScreen } from './main.js';
import { installCard } from './install.js';

const ROLE = { ADMIN: '관리자', PARENT: '부모', HELPER: '도우미' };

export async function more(el, route) {
  const sub = route.parts[1];
  if (sub === 'babies') return babies(el, route.parts[2]);
  if (sub === 'family') return family(el, route.q.get('invite') === '1');
  if (sub === 'google') return google(el);
  if (sub === 'account') return account(el);
  const u = S.me.user;
  const li = (href, title, desc) => h('a', { class: 'li', href }, h('div', { class: 'x' }, h('b', null, title), desc ? h('small', { class: 'muted' }, desc) : null), h('span', { class: 'chev' }, '›'));
  el.append(
    h('div', { class: 'card row', style: { marginBottom: '14px' } }, h('div', { class: 'grow' }, h('b', null, u.name), h('div', { class: 'muted', style: { fontSize: '13px' } }, u.email || ({ kakao: '카카오 로그인', google: 'Google 로그인', apple: 'Apple 로그인' }[u.provider] || ''))),
      h('span', { class: 'chip' }, ROLE[S.me.family_role] || '')),
    walletCard(),
    inviteCard(),
    installCard(),
    h('div', { class: 'sec-h' }, h('h3', null, '우리 가족')),
    h('div', { class: 'list' },
      li('#more/babies', '아기 정보', S.me.babies.map((b) => b.name).join(', ') || '등록된 아기 없음'),
      li('#more/family', '가족 공유', '배우자·조부모·도우미 초대와 권한')),
    h('div', { class: 'sec-h' }, h('h3', null, '기록·건강')),
    h('div', { class: 'list' },
      li('#checklist', '오늘 체크리스트', '시간별 할 일과 오늘의 주의사항'),
      li('#weekly', '육아 리포트', '일간·주간·월간 리포트'),
      li('#reports', '병원 기록지', '의사에게 보여줄 요약과 공유 링크'),
      li('#calendar', '일정·접종', '접종·검진·예약 일정 · 휴대폰 캘린더에 추가')),
    h('div', { class: 'sec-h' }, h('h3', null, '알림·연결')),
    h('div', { class: 'list' },
      li('#reminders', '알림 시간', '수유·약·이유식 알림 · AI 베이비시터 추천으로 자동 설정'),
      li('#notifications', '받은 알림', S.me.unread ? `읽지 않은 알림 ${S.me.unread}개` : '접종·검진·리포트·거래 알림'),
      li('#more/google', '구글 캘린더·Gmail 연결', u.google_linked ? `${u.google_email || '연결됨'}` : '연결 안 됨')),
    h('div', { class: 'sec-h' }, h('h3', null, '더 보기')),
    h('div', { class: 'list' },
      li('#info', '육아정보', '월령별 가이드·추천 식단'),
      li('#studio', 'AI 스튜디오', 'AI 영상·AI 이미지 만들기'),
      li('#voice', '아이와 대화하기', '쓴 말은 아이 목소리로 · 아이 말은 글로 · 목소리 모음'),
      li('#more/account', '계정·동네 설정', u.nb_name ? `${u.nb_name} · 반경 ${u.radius_km}km` : '동네 인증 필요')),
    h('div', { class: 'sec-h' }, h('h3', null, 'AI 베이비시터 알림')),
    sitterAlerts(),
    h('div', { class: 'sec-h' }, h('h3', null, '화면 밝기')),
    themeBox(),
    h('div', { class: 'sec-h' }, h('h3', null, '제휴 코드')),
    partnerBox(),
    h('div', { class: 'list', style: { marginTop: '16px' } },
      h('a', { class: 'li', href: '/terms/' }, h('span', { class: 'x' }, '서비스 이용약관'), h('span', { class: 'chev' }, '›')),
      h('a', { class: 'li', href: '/privacy/' }, h('span', { class: 'x' }, '개인정보처리방침'), h('span', { class: 'chev' }, '›')),
      h('a', { class: 'li', href: 'mailto:prototie@prototie.net?subject=%5B%EB%B2%A0%EC%9D%B4%EB%B9%84%ED%94%BD%5D%20%EB%AC%B8%EC%9D%98' }, h('span', { class: 'x' }, '문의하기 (prototie@prototie.net)'), h('span', { class: 'chev' }, '›')),
      u.role === 'admin' ? h('a', { class: 'li', href: '/admin/' }, h('span', { class: 'x' }, '운영 관리자 콘솔'), h('span', { class: 'chev' }, '›')) : null),
    h('button', { class: 'btn block', style: { marginTop: '16px' }, onclick: () => logout() }, '로그아웃'),
    footer());
}

// 우리 가족 크레딧: the balance and the two things people do with it, at the top of 마이페이지
function walletCard() {
  const n = S.me.credits || 0, helper = S.me.family_role === 'HELPER';
  return h('div', { class: 'card wallet-card' },
    h('div', { class: 'row between' },
      h('div', null, h('small', null, '우리 가족 크레딧'), h('b', { class: 'num' }, n.toLocaleString('ko-KR'))),
      helper ? h('a', { class: 'btn small', href: '#credits' }, '사용 내역') : h('a', { class: 'btn primary', href: '#credits' }, '충전하기')),
    h('p', { class: 'muted' }, helper ? '가족이 함께 쓰는 크레딧이에요. 충전은 보호자가 할 수 있어요.' : `AI 영상 1편 150 · AI 이미지 1장 30 크레딧. 가족이 함께 써요.`),
    helper ? null : h('a', { class: 'linkbtn', href: '#credits' }, '사용 내역 보기 ›'));
}

// 가족 초대: the two things people look for in 마이페이지 — make a code (admins) and type a code (everyone)
function inviteCard() {
  const admin = S.me.family_role === 'ADMIN';
  return h('div', { class: 'card invite-card' },
    h('b', null, '가족 초대'),
    h('p', { class: 'muted' }, admin ? '배우자·조부모·돌봄 선생님에게 초대 코드를 보내면 같은 기록을 함께 봐요.' : '초대 코드는 가족 관리자가 만들 수 있어요. 받은 코드가 있으면 입력해 주세요.'),
    h('div', { class: 'row' },
      admin ? h('a', { class: 'btn primary', href: '#more/family?invite=1' }, '초대 코드 만들기') : null,
      h('button', { class: 'btn' + (admin ? '' : ' primary'), onclick: () => joinScreen('', { back: '#more' }) }, '받은 코드 입력')));
}

function sitterAlerts() { const w = h('div'); import('./sitter.js').then((m) => w.append(m.alertsBox())).catch(() => {}); return w; }

// night mode: kept on this phone only (each parent picks for their own phone)
function themeBox() {
  const T = window.bpTheme;
  const NOTE = { auto: '휴대폰이 다크 모드면 검은 화면으로 바뀌어요.', clock: '밤 9시부터 아침 7시까지 검은 화면이에요. 새벽 수유 때 눈이 덜 부셔요.', day: '언제나 밝은 화면이에요. 처음에는 이 설정이에요.', night: '언제나 검은 화면이에요.' };
  const note = h('p', { class: 'muted', style: { fontSize: '12.5px', margin: '8px 2px 0' } }, NOTE[T ? T.mode() : 'day']);
  if (!T) return h('div', { class: 'card' }, note);
  return h('div', { class: 'card' },
    seg([['day', '밝게'], ['auto', '자동'], ['clock', '밤에만'], ['night', '어둡게']], T.mode(), (v) => { T.set(v); note.textContent = NOTE[v]; }),
    note);
}

function partnerBox() {
  const code = h('input', { type: 'text', placeholder: '산후조리원·병원에서 받은 코드', maxlength: 20, style: { textTransform: 'uppercase' } });
  return h('div', { class: 'card' }, h('p', { class: 'muted', style: { margin: '0 0 8px', fontSize: '13px' } }, '조리원 코드를 등록하면 마켓에 "조리원 동기" 배지가 붙고, 같은 조리원 출신 이웃을 알아볼 수 있어요.'),
    h('div', { class: 'row' }, h('div', { class: 'grow' }, code), h('button', { class: 'btn', onclick: busy(async () => { const r = await api('/api/partners/redeem', { body: { code: code.value.trim().toUpperCase() } }); toast(`${r.name || '제휴처'} 코드를 등록했어요.`); code.value = ''; }) }, '등록')));
}

async function babies(el, id) {
  if (id === 'new') {
    el.append(h('a', { class: 'btn small', href: '#more/babies' }, '← 아기 정보'), h('h3', { style: { margin: '12px 0' } }, '아기 추가'),
      babyForm({}, (body) => api('/api/babies', { body }), { done: async (bodies) => { await loadMe(); toast(`${bodies.map((b) => b.name).join(', ')} 정보를 등록했어요. 접종 일정도 준비했어요.`); location.hash = '#today'; } }));
    return;
  }
  if (id) {
    const b = S.me.babies.find((x) => x.id === id);
    if (!b) { location.hash = '#more/babies'; return; }
    el.append(h('a', { class: 'btn small', href: '#more/babies' }, '← 아기 정보'), h('h3', { style: { margin: '12px 0' } }, `${b.name} 정보 수정`),
      babyForm(b, async (body) => { await api('/api/babies/' + id, { method: 'PATCH', body }); await loadMe(); toast('저장했어요.'); location.hash = '#more/babies'; }),
      S.me.family_role === 'ADMIN' ? h('button', { class: 'btn block ghost', style: { marginTop: '14px', color: 'var(--red)' }, onclick: busy(async () => {
        if (!(await confirmSheet('아기 정보 보관', `${b.name} 프로필을 보관할까요? 목록에서 사라지고 기록은 남아요.`, '보관', true))) return;
        await api('/api/babies/' + id, { method: 'PATCH', body: { archive: true } }); await loadMe(); toast('보관했어요.'); location.hash = '#more/babies';
      }) }, '이 아기 정보 보관하기') : null);
    return;
  }
  el.append(h('a', { class: 'btn small', href: '#more' }, '← 설정'), h('h3', { style: { margin: '12px 0' } }, '아기 정보'),
    h('div', { class: 'list' }, ...S.me.babies.map((b) => h('a', { class: 'li', href: '#more/babies/' + b.id },
      babyAvatar(b, 44), h('div', { class: 'x' }, h('b', null, b.name, b.id === S.baby?.id ? h('span', { class: 'chip brand', style: { marginLeft: '6px' } }, '보는 중') : null), h('small', { class: 'muted' }, [b.birth_date ? `${b.birth_date} 출생` : `예정일 ${b.due_date}`, b.age?.label, b.allergies?.length ? '알레르기: ' + b.allergies.join(', ') : null].filter(Boolean).join(' · '))),
      h('span', { class: 'chev' }, '›')))),
    S.me.family_role !== 'HELPER' ? h('a', { class: 'btn block', style: { marginTop: '12px' }, href: '#more/babies/new' }, '+ 아기 추가 (쌍둥이·형제)') : null);
}

async function family(el, focusInvite = false) {
  const load = async () => {
    const r = await api('/api/family');
    const admin = r.my_role === 'ADMIN';
    clear(el).append(h('a', { class: 'btn small', href: '#more' }, '← 설정'), h('h3', { style: { margin: '12px 0 4px' } }, '가족 공유'),
      h('p', { class: 'muted' }, '같은 가족 공간의 구성원은 기록과 일정이 실시간으로 함께 보여요.'),
      h('div', { class: 'list' }, ...r.members.map((m) => h('div', { class: 'li' },
        h('div', { class: 'x' }, h('b', null, m.name, m.user_id === r.me ? ' (나)' : ''), h('small', { class: 'muted' }, [m.label, m.last_seen_at ? `최근 접속 ${ago(m.last_seen_at)}` : null, m.status !== 'active' ? '해제됨' : null].filter(Boolean).join(' · '))),
        h('span', { class: 'chip ' + (m.role === 'ADMIN' ? 'brand' : m.role === 'HELPER' ? 'warn' : 'sky') }, ROLE[m.role]),
        admin && m.user_id !== r.me && m.status === 'active' ? h('button', { class: 'btn small ghost', onclick: () => memberSheet(m, load) }, '관리') : null))),
      admin ? [h('div', { class: 'sec-h', id: 'invite' }, h('h3', null, '초대하기')), inviteBox(load),
        (r.invites || []).length ? h('div', { class: 'list', style: { marginTop: '10px' } }, ...r.invites.map((iv) => h('div', { class: 'li' },
          h('div', { class: 'x' }, h('b', { style: { letterSpacing: '.1em' } }, iv.code), h('small', { class: 'muted' }, `${ROLE[iv.role]}${iv.label ? ' · ' + iv.label : ''} · ${md(iv.expires_at)}까지`)),
          h('button', { class: 'btn small ghost', onclick: busy(async () => { await api('/api/family/invites/' + iv.code, { method: 'DELETE' }); load(); }) }, '취소')))) : null]
        : h('p', { class: 'muted', style: { marginTop: '12px' } }, '초대와 권한 관리는 가족 관리자만 할 수 있어요.'),
      h('div', { class: 'notice info', style: { marginTop: '14px', fontSize: '13px' } }, h('b', null, '권한 안내'), h('br'), '관리자: 모든 기능 + 초대·권한 관리 · 부모: 모든 기록·기록지·일정 · 도우미: 기록 남기기와 최근 3일 기록 보기만 가능 (성장·기록지·물어보기 대화 비공개)'));
  };
  await load();
  if (focusInvite) { el.querySelector('#invite')?.scrollIntoView({ block: 'start' }); focusInvite = false; }
}

function inviteBox(reload) {
  const st = { role: 'PARENT' };
  const label = h('input', { type: 'text', placeholder: '예: 아빠, 외할머니, 이모님', maxlength: 20 });
  return h('div', { class: 'card invite' }, h('p', { class: 'muted', style: { margin: '0 0 10px', fontSize: '13.5px' } }, '누구를 초대할지 고르고 호칭을 적은 뒤 코드를 만들어 보내 주세요. 코드는 7일 동안, 한 사람만 쓸 수 있어요.'), seg([['PARENT', '부모'], ['HELPER', '도우미'], ['ADMIN', '공동 관리자']], 'PARENT', (v) => (st.role = v)), h('div', { style: { height: '10px' } }), field('호칭', label),
    h('button', { class: 'btn primary block', onclick: busy(async () => {
      const r = await api('/api/family/invites', { body: { role: st.role, label: label.value.trim() || null } });
      const url = r.link?.startsWith('http') ? r.link : (S.config?.site || location.origin) + (r.link || `/app/#join=${r.code}`);
      const text = `[베이비픽] ${S.baby?.name || '우리 아기'} 육아 기록을 함께 봐요.\n초대 코드: ${r.code}\n${url}`;
      reload(); sheet('초대 코드', h('div', null, h('div', { class: 'notice sage', style: { marginBottom: '10px', textAlign: 'center' } }, h('div', { style: { fontSize: '24px', fontWeight: 800, letterSpacing: '.2em' } }, r.code), h('small', null, '7일 동안 쓸 수 있어요.')),
        h('div', { class: 'row', style: { marginBottom: '10px' } },
          h('button', { class: 'btn small', onclick: async () => { try { await navigator.clipboard.writeText(text); toast('초대 메시지를 복사했어요.'); } catch { toast('코드를 길게 눌러 복사해 주세요.'); } } }, '메시지 복사'),
          navigator.share ? h('button', { class: 'btn small', onclick: () => navigator.share({ title: '베이비픽 가족 초대', text }).catch(() => {}) }, '공유하기') : null)));
    }) }, '초대 코드 만들기'));
}

function memberSheet(m, reload) {
  sheet(`${m.name} 권한`, (close) => h('div', null,
    h('div', { class: 'list' }, ...['ADMIN', 'PARENT', 'HELPER'].map((r) => h('button', { class: 'li', onclick: busy(async () => { await api('/api/family/members/' + m.user_id, { method: 'PATCH', body: { action: 'role', role: r } }); close(); toast(`${ROLE[r]}(으)로 바꿨어요.`); reload(); }) },
      h('span', { class: 'x' }, ROLE[r]), m.role === r ? h('span', { class: 'chip brand' }, '현재') : null))),
    h('button', { class: 'btn danger block', style: { marginTop: '14px', minHeight: '48px' }, onclick: busy(async () => {
      if (!(await confirmSheet('접근 해제', `${m.name}님의 접근 권한을 지금 바로 해제할까요? 열려 있는 화면도 즉시 닫혀요.`, '해제', true))) return;
      await api('/api/family/members/' + m.user_id, { method: 'PATCH', body: { action: 'revoke' } }); close(); toast('접근을 해제했어요.'); reload();
    }) }, '접근 즉시 해제')));
}

async function google(el) {
  const u = S.me.user;
  const scopes = u.google_scopes || '';
  const has = (k) => scopes.includes(k);
  const link = (wanted) => busy(async () => {
    const r = await api('/api/auth/oauth/google/url', { body: { link: true, scopes: wanted } });
    location.href = r.url;
  });
  const fwd = S.me.forward_domain && S.me.families?.[0]?.forward_token ? `${S.me.families.find((f) => f.id === S.me.family_id)?.forward_token || S.me.families[0].forward_token}@${S.me.forward_domain}` : null;
  el.append(h('a', { class: 'btn small', href: '#more' }, '← 설정'), h('h3', { style: { margin: '12px 0 4px' } }, '구글 연결'),
    !S.config?.providers?.google ? h('div', { class: 'notice warn', style: { margin: '10px 0' } }, '구글 연동은 운영 설정이 끝나면 쓸 수 있어요.') : null,
    h('div', { class: 'card stack' },
      h('div', null, h('b', null, '구글 캘린더'), h('p', { class: 'muted', style: { margin: '4px 0 8px', fontSize: '13px' } }, '"베이비픽" 전용 캘린더를 만들어 접종·검진·예약을 함께 넣고, 구글에서 고친 내용도 가져와요. 부부 일정이 겹치는지 확인할 때 바쁜 시간만 조회하고 내용은 보지 않아요.'),
        has('calendar') ? h('div', { class: 'row' }, h('span', { class: 'chip sage' }, '연결됨'), h('button', { class: 'btn small', onclick: busy(async () => { const r = await api('/api/google/calendar/sync', { body: {} }); toast(`맞췄어요 (보냄 ${r.pushed || 0}, 받음 ${r.pulled || 0}).`); }) }, '지금 동기화'), h('button', { class: 'btn small', onclick: suggestSheet }, '둘 다 비는 시간'))
          : h('button', { class: 'btn primary', onclick: link(['calendar']) }, '캘린더 연결')),
      h('hr'),
      h('div', null, h('b', null, 'Gmail 예약 메일 읽기'), h('p', { class: 'muted', style: { margin: '4px 0 8px', fontSize: '13px' } }, '병원·조리원 예약 확인 메일에서 날짜를 찾아 일정 후보로 보여 드려요. 구글의 보안 검토가 끝나기 전에는 일부 계정에서 연결이 제한될 수 있어요. 그럴 땐 아래 전달 주소를 써 주세요.'),
        has('gmail.readonly') ? h('div', { class: 'row' }, h('span', { class: 'chip sage' }, '연결됨'), h('button', { class: 'btn small', onclick: busy(async () => { const r = await api('/api/google/gmail/scan', { body: {} }); toast(r.schedules || r.supplies ? `메일 ${r.scanned}통에서 일정 ${r.schedules}개${r.supplies ? `, 소모품 ${r.supplies}개` : ''}를 등록했어요. 날짜가 불확실한 항목은 노란색으로 보여요.` : `메일 ${r.scanned || 0}통을 확인했어요. 새 예약이 없어요.`); }) }, '지금 확인'))
          : h('button', { class: 'btn', onclick: link(['calendar', 'gmail_read']) }, 'Gmail 연결')),
      fwd ? h('div', { class: 'notice info', style: { fontSize: '13px' } }, '메일 전달로 등록: 예약 메일을 아래 주소로 전달하면 일정 후보가 만들어져요.', h('br'), h('b', { style: { wordBreak: 'break-all' } }, fwd)) : null,
      h('hr'),
      h('div', null, h('b', null, 'Gmail로 기록지 보내기'), h('p', { class: 'muted', style: { margin: '4px 0 8px', fontSize: '13px' } }, '병원 기록지를 내 Gmail 계정에서 병원으로 보내요. 보내기 전 개인정보는 가려져요.'),
        has('gmail.send') ? h('span', { class: 'chip sage' }, '연결됨') : h('button', { class: 'btn', onclick: link(['calendar', 'gmail_send']) }, '보내기 권한 연결'))),
    u.google_linked ? h('button', { class: 'btn block ghost', style: { marginTop: '14px', color: 'var(--red)' }, onclick: busy(async () => {
      if (!(await confirmSheet('구글 연결 해제', '구글 연결을 끊을까요? 이미 만든 캘린더 일정은 구글에 남아요.', '해제', true))) return;
      await api('/api/google/disconnect', { body: {} }); await loadMe(); toast('연결을 해제했어요.'); render();
    }) }, '구글 연결 해제') : null);
}

async function suggestSheet() {
  try {
    const r = await api('/api/google/calendar/suggest?minutes=60&days=7');
    sheet('가족 모두 비는 시간', h('div', null, (r.slots || []).length ? h('div', { class: 'list' }, ...r.slots.map((s) => h('div', { class: 'li' }, h('span', { class: 'x' }, `${md(s.start_at)} ${hm(s.start_at)} ~ ${hm(s.end_at)}`)))) : h('p', { class: 'muted' }, r.note || '다음 7일 안에 함께 비는 시간이 없어요.'),
      h('p', { class: 'muted', style: { fontSize: '12px', marginTop: '8px' } }, `구글 캘린더를 연결한 가족 ${r.checked ?? ''}명의 바쁜 시간만 확인했어요 (평일 9~18시).`)));
  } catch (e) { fail(e); }
}

async function account(el) {
  const u = S.me.user;
  const name = h('input', { type: 'text', value: u.name, maxlength: 20 });
  const oldpw = h('input', { type: 'password', autocomplete: 'current-password' });
  const newpw = h('input', { type: 'password', autocomplete: 'new-password', placeholder: '8자 이상' });
  const st = { radius: u.radius_km || 4 };
  el.append(h('a', { class: 'btn small', href: '#more' }, '← 설정'), h('h3', { style: { margin: '12px 0' } }, '계정·동네'),
    h('div', { class: 'card' }, field('이름', name), h('button', { class: 'btn', onclick: busy(async () => { await api('/api/me', { method: 'PATCH', body: { name: name.value.trim() } }); await loadMe(); toast('저장했어요.'); }) }, '이름 저장')),
    h('div', { class: 'sec-h' }, h('h3', null, '동네')),
    h('div', { class: 'card' },
      h('p', { style: { margin: '0 0 8px' } }, u.nb_name ? `${u.nb_name} ${u.nb_verified ? '· 인증됨' : '· 재인증 필요'}` : '아직 동네 인증을 하지 않았어요.'),
      h('div', { style: { marginBottom: '10px' } }, seg([[2, '2km'], [4, '4km'], [6, '6km']], st.radius, busy(async (v) => { st.radius = v; await api('/api/me', { method: 'PATCH', body: { radius_km: v } }); await loadMe(); toast(`마켓·동네 반경을 ${v}km로 바꿨어요.`); }))),
      h('button', { class: 'btn', onclick: busy(async () => { const p = await locate(); const r = await api('/api/me/location', { body: { lat: p.lat, lng: p.lng, radius_km: st.radius } }); await loadMe(); toast(`${r.nb_name} 인증을 마쳤어요.`); render(); }) }, '현재 위치로 다시 인증'),
      h('p', { class: 'muted', style: { fontSize: '12px', marginTop: '8px' } }, '동네 인증은 30일마다 다시 확인해요.')),
    u.provider === 'email' ? [h('div', { class: 'sec-h' }, h('h3', null, '비밀번호 변경')), h('div', { class: 'card' }, field('현재 비밀번호', oldpw), field('새 비밀번호', newpw),
      h('button', { class: 'btn', onclick: busy(async () => { await api('/api/me', { method: 'PATCH', body: { old_password: oldpw.value, new_password: newpw.value } }); toast('비밀번호를 바꿨어요. 다른 기기에서는 다시 로그인해야 해요.'); oldpw.value = newpw.value = ''; }) }, '변경'))] : null,
    h('div', { class: 'sec-h' }, h('h3', null, '보안')),
    h('div', { class: 'card' }, h('button', { class: 'btn', onclick: busy(async () => { await api('/api/auth/logout-all', { body: {} }); setTokens(null); toast('모든 기기에서 로그아웃했어요.'); setTimeout(() => location.reload(), 800); }) }, '모든 기기에서 로그아웃')),
    h('div', { class: 'sec-h' }, h('h3', { style: { color: 'var(--red)' } }, '탈퇴')),
    h('div', { class: 'card' }, h('p', { class: 'muted', style: { fontSize: '13px' } }, '탈퇴하면 개인정보와 물어보기 대화가 즉시 삭제되고, 혼자 쓰던 가족 공간의 기록·사진도 함께 삭제돼요. 가족이 함께 쓰는 공간의 기록은 남은 가족을 위해 유지돼요.'),
      h('button', { class: 'btn danger', onclick: () => {
        const c = h('input', { type: 'text', placeholder: '탈퇴' });
        sheet('정말 탈퇴할까요?', (close) => h('div', null, field("확인을 위해 '탈퇴'라고 입력해 주세요", c), h('div', { class: 'actions' }, h('button', { class: 'btn', onclick: close }, '취소'),
          h('button', { class: 'btn danger', onclick: busy(async () => { await api('/api/me', { method: 'DELETE', body: { confirm: c.value.trim() } }); setTokens(null); localStorage.clear(); close(); toast('탈퇴했어요. 그동안 고마웠어요.'); setTimeout(() => (location.href = '/'), 900); }) }, '탈퇴하기'))));
      } }, '탈퇴하기')));
}

export async function notifications(el) {
  const r = await api('/api/notifications');
  const { kindLabel, showDeck } = await import('./notice.js');
  const all = r.notifications || [];
  const st = { only: false };
  const fresh = all.filter((n) => !n.read_at).length;
  const box = h('div');
  const dayKey = (t) => new Date(t + 9 * 3600e3).toISOString().slice(0, 10);
  const today = dayKey(Date.now()), yday = dayKey(Date.now() - 86400e3);
  const dayName = (d) => (d === today ? '오늘' : d === yday ? '어제' : `${+d.slice(5, 7)}월 ${+d.slice(8)}일`);
  const draw = () => {
    const list = st.only ? all.filter((n) => !n.read_at) : all;
    const groups = [];
    list.forEach((n) => { const d = dayKey(n.created_at); if (!groups.length || groups[groups.length - 1].d !== d) groups.push({ d, items: [] }); groups[groups.length - 1].items.push(n); });
    clear(box).append(...(groups.length ? groups.map((g) => h('div', null, h('div', { class: 'noti-day' }, dayName(g.d)),
      h('div', { class: 'list' }, ...g.items.map((n) => h('a', { class: 'li noti' + (n.read_at ? '' : ' new'), href: (n.link || '#today').replace(/^\/app\//, '') },
        h('div', { class: 'x' }, h('small', { class: 'noti-kind' }, kindLabel(n.kind), ' · ', ago(n.created_at)), h('b', null, n.title), n.body ? h('small', { class: 'ink2' }, n.body) : null),
        n.read_at ? null : h('i', { class: 'noti-dot', 'aria-label': '새 알림' }))))))
      : [h('div', { class: 'list' }, h('div', { class: 'empty' }, st.only ? '안 읽은 알림이 없어요.' : '알림이 없어요.'))]));
  };
  el.append(
    h('div', { class: 'row between', style: { margin: '4px 0 10px' } }, h('h3', { style: { margin: 0 } }, '알림'), h('a', { class: 'btn small ghost', href: '#calendar' }, '캘린더')),
    fresh ? h('button', { class: 'noti-deck-btn', onclick: () => showDeck({ force: true }) }, h('b', null, `새 알림 ${fresh}개`), h('span', null, '한 장씩 넘겨 보기 ›')) : null,
    h('div', { style: { margin: '10px 0' } }, seg([['all', '전체'], ['new', '안 읽은 알림']], 'all', (v) => { st.only = v === 'new'; draw(); })),
    box);
  draw();
  // leaving this screen reads everything: the bell count goes to 0 then (the list still marks what was new)
  return () => { if (fresh) api('/api/notifications/read', { body: {} }).then(() => emit('unread', 0)).catch(() => {}); };
}
