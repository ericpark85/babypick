// "동네" — open/night pediatric clinics & pharmacies with live wait reports, and the neighbourhood community.
import { S, api, h, clear, toast, fail, busy, field, sheet, seg, ago, md, hm, locate, pickFile, uploadImage, confirmSheet } from './core.js';
import { loadMe } from './main.js';

// 소아 야간·휴일 = HIRA's 소아 야간·휴일진료기관 (달빛어린이병원 포함). 영유아검진 is not in the public file, so no chip for it.
const FILTERS = [['open', '지금 진료 중'], ['ped', '소아과 전문의'], ['night', '야간·휴일'], ['moonlight', '소아 야간·휴일 진료'], ['parking', '주차'], ['nursing', '수유실'], ['', '전체']];

export function topSwitch(active) {
  return h('div', { class: 'seg', style: { marginBottom: '12px' } },
    h('button', { class: active === 'local' ? 'on' : '', onclick: () => (location.hash = '#local') }, '병원·약국'),
    h('button', { class: active === 'community' ? 'on' : '', onclick: () => (location.hash = '#community') }, '동네 육아방'),
    h('button', { class: active === 'market' ? 'on' : '', onclick: () => (location.hash = '#market') }, '나눔장터'));
}

export function verifyBox(onDone, why = '동네 인증을 하면 가까운 병원과 이웃 정보를 볼 수 있어요.') {
  const u = S.me.user;
  return h('div', { class: 'card' },
    h('b', null, u.nb_name ? `${u.nb_name}` : '동네 인증이 필요해요'),
    h('p', { class: 'muted', style: { margin: '4px 0 10px' } }, u.nb_name && !u.nb_verified ? '인증한 지 30일이 지나 다시 확인이 필요해요.' : why),
    h('button', { class: 'btn primary', onclick: busy(async () => {
      const p = await locate();
      const r = await api('/api/me/location', { body: { lat: p.lat, lng: p.lng } });
      await loadMe(); toast(`${r.nb_name || '동네'} 인증을 마쳤어요.`); onDone?.();
    }) }, '현재 위치로 동네 인증'),
    h('p', { class: 'muted', style: { fontSize: '12px', marginTop: '8px' } }, '정확한 좌표는 거리 계산에만 쓰고, 다른 사람에게는 동 이름만 보여요.'));
}

export async function local(el, route) {
  const st = { filter: route.q.get('filter') ?? 'open', kind: route.q.get('kind') || 'hospital', here: null, q: '' };
  const emergency = route.q.get('emergency') === '1';
  const listBox = h('div');
  const chips = h('div', { class: 'filters' });
  const note = h('p', { class: 'muted', style: { fontSize: '12px', margin: '8px 2px' } });
  const search = h('input', { type: 'search', placeholder: '이름으로 찾기', style: { minHeight: '38px' } });
  search.addEventListener('change', () => { st.q = search.value.trim(); load().catch(fail); });

  const drawChips = () => clear(chips).append(...(st.kind === 'pharmacy' ? [['open', '지금 영업 중'], ['', '전체']] : FILTERS).map(([k, l]) => h('button', { class: st.filter === k ? 'on' : '', onclick: () => { st.filter = k; drawChips(); load().catch(fail); } }, l)));
  async function load() {
    const loc = st.here || (S.me.user.lat ? null : null);
    clear(listBox).append(h('p', { class: 'muted center' }, '찾는 중…'));
    const qs = new URLSearchParams({ kind: st.kind, filter: st.filter, radius: '5' });
    if (st.q) qs.set('q', st.q);
    if (st.here) { qs.set('lat', st.here.lat); qs.set('lng', st.here.lng); }
    let r;
    try { r = await api('/api/local/places?' + qs); } catch (e) {
      if (e.status === 412) { clear(listBox).append(verifyBox(() => load().catch(fail), '현재 위치를 허용하거나 동네를 인증하면 가까운 곳을 찾아 드려요.')); return; }
      throw e;
    }
    note.textContent = r.note || '';
    // 15 at a time: the nearest few are what parents need; the rest is one tap away
    const box = h('div', { class: 'list' });
    let n = 0;
    const more = h('button', { class: 'btn soft block', style: { marginTop: '8px' } });
    const step = () => { box.append(...r.places.slice(n, n + 15).map((p) => placeRow(p))); n += 15; const left = r.places.length - n; if (left > 0) more.textContent = `${Math.min(15, left)}곳 더 보기`; else more.remove(); };
    more.onclick = step;
    if (r.places.length) step();
    clear(listBox).append(r.places.length ? h('div', null, box, n < r.places.length ? more : null) :
      h('div', { class: 'list' }, h('div', { class: 'empty' }, st.filter ? '조건에 맞는 곳이 근처에 없어요. 필터를 바꿔 보세요.' : '근처에 등록된 곳이 없어요.')));
  }
  drawChips();
  el.append(topSwitch('local'),
    emergency ? h('div', { class: 'notice red', style: { marginBottom: '12px' } },
      h('b', null, '위급하면 지체하지 말고 119에 연락하세요.'), h('br'), '숨쉬기 힘들어하거나, 경련, 의식이 흐린 경우는 바로 119입니다.',
      h('div', { class: 'row wrap', style: { marginTop: '8px' } }, h('a', { class: 'btn small danger', href: 'tel:119' }, '119 전화'),
        h('a', { class: 'btn small', href: 'https://www.e-gen.or.kr/egen/search_emergency_room.do', target: '_blank', rel: 'noopener' }, '응급실 실시간 병상(E-GEN)'),
        h('a', { class: 'btn small', href: 'tel:1339' }, '1339 질병관리청 콜센터'))) : null,
    h('div', { class: 'row', style: { marginBottom: '8px' } },
      h('div', { class: 'grow' }, seg([['hospital', '소아과'], ['pharmacy', '약국']], st.kind, (v) => { st.kind = v; st.filter = 'open'; drawChips(); load().catch(fail); })),
      h('button', { class: 'btn small', onclick: busy(async () => { st.here = await locate(); toast('현재 위치 기준으로 찾아요.'); await load(); }) }, '📍 현재 위치')),
    h('div', { style: { marginBottom: '8px' } }, search),
    chips, listBox, note);
  await load();
}

export function placeRow(p) {
  const badges = [];
  if (p.open_now === true) badges.push(h('span', { class: 'chip sage' }, '진료 중'));
  if (p.open_now === false) badges.push(h('span', { class: 'chip' }, '진료 종료'));
  if (p.is_moonlight) badges.push(h('span', { class: 'chip sky' }, '소아 야간'));
  else if (p.is_night) badges.push(h('span', { class: 'chip sky' }, '야간·휴일'));
  if (p.kind === 'hospital' && p.is_pediatric) badges.push(h('span', { class: 'chip brand' }, '소아과 전문의'));
  if (p.wait) badges.push(h('span', { class: 'chip warn' }, `대기 ${p.wait.count ?? '?'}명 · ${p.wait.ago_min}분 전${p.wait.onsite ? ' · 현장' : ''}`));
  return h('button', { class: 'li', onclick: () => placeSheet(p.id) },
    h('div', { class: 'x' }, h('b', { class: 'ell' }, p.name), h('small', { class: 'muted ell' }, `${p.distance_km < 1 ? Math.round(p.distance_km * 1000) + 'm' : p.distance_km + 'km'} · ${p.addr || ''}`), h('div', { class: 'row wrap', style: { gap: '4px', marginTop: '4px' } }, ...badges)),
    h('span', { class: 'chev' }, '›'));
}

const fmtHours = (v) => Array.isArray(v) && v.length === 2 ? `${v[0].slice(0, 2)}:${v[0].slice(2)} ~ ${v[1].slice(0, 2)}:${v[1].slice(2)}` : '휴진';
const DAYS = [['mon', '월'], ['tue', '화'], ['wed', '수'], ['thu', '목'], ['fri', '금'], ['sat', '토'], ['sun', '일'], ['hol', '공휴일']];
async function placeSheet(id) {
  let r;
  try { r = await api('/api/local/places/' + id); } catch (e) { return fail(e); }
  const p = r.place;
  const hours = p.hours || {};
  const close = sheet(p.name, (close) => h('div', null,
    h('p', { class: 'ink2' }, p.addr || ''),
    h('div', { class: 'row wrap', style: { marginBottom: '10px' } },
      p.tel ? h('a', { class: 'btn small primary', href: 'tel:' + p.tel }, '전화 ' + p.tel) : null,
      h('a', { class: 'btn small', href: `https://map.kakao.com/link/to/${encodeURIComponent(p.name)},${p.lat},${p.lng}`, target: '_blank', rel: 'noopener' }, '길찾기'),
      h('a', { class: 'btn small', href: `https://map.kakao.com/link/map/${encodeURIComponent(p.name)},${p.lat},${p.lng}`, target: '_blank', rel: 'noopener' }, '지도')),
    r.wait ? h('div', { class: 'notice warn', style: { marginBottom: '10px' } }, r.wait.label, r.wait.onsite ? ' · 현장 인증 제보 포함' : '', ` (제보 ${r.wait.reports}건)`) : h('p', { class: 'muted' }, '최근 2시간 대기 제보가 없어요.'),
    Object.keys(r.stock || {}).length ? h('div', { style: { marginBottom: '10px' } }, h('b', null, '재고 제보'), h('div', { class: 'row wrap', style: { marginTop: '4px' } }, ...Object.entries(r.stock).map(([k, v]) => h('span', { class: 'chip ' + (v.status === 'in' ? 'sage' : 'red') }, `${k} ${v.status === 'in' ? '있음' : '없음'} · ${v.ago_min}분 전`)))) : null,
    Object.keys(hours).length ? h('table', { style: { width: '100%', fontSize: '13px', marginBottom: '10px' } }, ...DAYS.filter(([k]) => k in hours).map(([k, l]) => h('tr', null, h('td', { style: { width: '60px', color: 'var(--ink-3)' } }, l), h('td', null, fmtHours(hours[k]))))) : h('p', { class: 'muted', style: { fontSize: '13px' } }, '진료 시간 정보가 없어요. 방문 전 전화로 확인해 주세요.'),
    (r.tags || []).length ? h('div', { class: 'row wrap', style: { marginBottom: '10px' } }, ...r.tags.map((t) => h('span', { class: 'chip' }, `${t.tag} ${t.n}`))) : null,
    h('div', { class: 'actions' },
      h('button', { class: 'btn', onclick: () => tagSheet(p, r.tag_options || []) }, '정보 태그'),
      h('button', { class: 'btn primary', onclick: () => { close(); reportSheet(p); } }, p.kind === 'pharmacy' ? '재고 제보' : '대기 제보'))));
}

function reportSheet(p) {
  const pharmacy = p.kind === 'pharmacy';
  const cnt = h('input', { type: 'number', inputmode: 'numeric', placeholder: '예: 5', min: 0, max: 99 });
  const mins = h('input', { type: 'number', inputmode: 'numeric', placeholder: '예: 30', min: 0, max: 300 });
  const stock = {};
  const items = ['어린이 해열제(아세트아미노펜)', '어린이 해열제(이부프로펜)', '분유', '수액(전해질)'];
  sheet(pharmacy ? '약국 재고 제보' : '대기 현황 제보', (close) => h('div', null,
    pharmacy ? h('div', null, ...items.map((it) => h('div', { class: 'row between', style: { marginBottom: '8px' } }, h('span', null, it), seg([['', '모름'], ['in', '있음'], ['out', '없음']], '', (v) => { if (v) stock[it] = v; else delete stock[it]; }))))
      : h('div', { class: 'grid2' }, field('대기 인원', cnt), field('예상 대기 (분)', mins)),
    h('p', { class: 'muted', style: { fontSize: '12px' } }, '병원 500m 안에서 제보하면 "현장 인증" 표시가 붙어요. 제보는 2시간 동안 보여요.'),
    h('div', { class: 'actions' }, h('button', { class: 'btn primary', onclick: busy(async () => {
      let pos = null;
      try { pos = await locate(); } catch {}
      const body = pharmacy ? { kind: 'stock', stock } : { kind: 'wait', wait_count: cnt.value ? Number(cnt.value) : null, wait_minutes: mins.value ? Number(mins.value) : null };
      if (pharmacy && !Object.keys(stock).length) throw new Error('하나 이상 선택해 주세요.');
      if (!pharmacy && !cnt.value && !mins.value) throw new Error('대기 인원이나 시간을 입력해 주세요.');
      if (pos) Object.assign(body, { lat: pos.lat, lng: pos.lng });
      const r = await api(`/api/local/places/${p.id}/report`, { body });
      close(); toast(r.onsite ? '현장 인증 제보로 등록했어요. 고마워요!' : '제보해 주셔서 고마워요!');
    }) }, '제보하기'))));
}

function tagSheet(p, options) {
  sheet('이 곳의 특징', (close) => h('div', null, h('p', { class: 'muted' }, '다녀온 곳의 특징을 알려 주세요.'),
    h('div', { class: 'row wrap' }, ...options.map((t) => h('button', { class: 'btn small', onclick: busy(async () => { await api(`/api/local/places/${p.id}/tags`, { body: { tag: t } }); toast(`'${t}' 태그를 남겼어요.`); close(); }) }, t)))));
}

// ---- community ----------------------------------------------------------------------------------
const CATS = [['', '전체'], ['질문', '질문'], ['정보', '정보'], ['일상', '일상'], ['모임', '모임']];
export async function community(el, route) {
  if (route.parts[1] === 'post') return postDetail(el, route.parts[2]);
  if (route.parts[1] === 'write') return writePost(el, route.q.get('board') || 'group');
  const st = { board: route.q.get('board') || 'group', cat: '', bookmarked: false };
  const head = h('div'), listBox = h('div'), chips = h('div', { class: 'filters' });
  const drawChips = () => clear(chips).append(...CATS.map(([k, l]) => h('button', { class: st.cat === k && !st.bookmarked ? 'on' : '', onclick: () => { st.cat = k; st.bookmarked = false; drawChips(); load().catch(fail); } }, l)),
    h('button', { class: st.bookmarked ? 'on' : '', onclick: () => { st.bookmarked = !st.bookmarked; drawChips(); load().catch(fail); } }, '★ 저장한 글'));
  async function load() {
    const qs = new URLSearchParams({ board: st.board });
    if (st.cat) qs.set('category', st.cat);
    if (st.bookmarked) qs.set('bookmarked', '1');
    let r;
    try { r = await api('/api/community/posts?' + qs); } catch (e) {
      if (e.status === 412 || e.status === 400) { clear(head); clear(listBox).append(verifyBox(() => load().catch(fail), e.message)); return; }
      throw e;
    }
    clear(head).append(h('div', { class: 'row between', style: { marginBottom: '6px' } }, h('div', null, h('h3', { style: { margin: 0 } }, st.board === 'group' ? r.group_name : `${r.area} 육아 이야기`), h('small', { class: 'muted' }, st.board === 'group' ? '같은 동네, 같은 달에 태어난 아기 부모들' : '우리 구 전체')),
      h('a', { class: 'btn small primary', href: `#community/write?board=${st.board}` }, '글쓰기')),
      r.banner ? bannerEl(r.banner) : null);
    clear(listBox).append(r.posts.length ? h('div', { class: 'list' }, ...r.posts.map((p) => h('a', { class: 'li', href: '#community/post/' + p.id },
      h('div', { class: 'x' }, h('b', { class: 'ell' }, p.category ? `[${p.category}] ` : '', p.title), h('small', { class: 'muted ell' }, p.body),
        h('small', { class: 'muted' }, `${p.author_name} · ${ago(p.created_at)} · 공감 ${p.likes || 0} · 댓글 ${p.comments || 0}${p.status === 'held' ? ' · 검토 중' : ''}`)),
      p.images?.[0] ? h('img', { src: p.images[0], alt: '', style: { width: '54px', height: '54px', objectFit: 'cover', borderRadius: '10px' } }) : null))) :
      h('div', { class: 'list' }, h('div', { class: 'empty' }, '아직 글이 없어요. 첫 이야기를 남겨 보세요.')));
  }
  drawChips();
  el.append(topSwitch('community'), seg([['group', '우리 개월수 방'], ['local', '우리 동네']], st.board, (v) => { st.board = v; load().catch(fail); }), h('div', { style: { height: '10px' } }), head, chips, listBox,
    h('p', { class: 'muted', style: { fontSize: '12px', marginTop: '12px' } }, '전화번호·주소·이메일은 자동으로 가려져요. 의료 정보는 참고만 하고 진료는 의료진과 상의하세요.'));
  await load();
}

export function bannerEl(b) {
  return h('a', { class: 'notice info', href: b.link || '#', target: b.link?.startsWith('http') ? '_blank' : null, rel: 'noopener', style: { display: 'block', margin: '8px 0', color: 'inherit', textDecoration: 'none' }, onclick: () => { fetch(`/api/banners/${b.id}/click`, { method: 'POST' }).catch(() => {}); } },
    h('small', { class: 'muted' }, '제휴 · '), h('b', null, b.title), b.body ? h('div', { style: { fontSize: '13px' } }, b.body) : null);
}

async function postDetail(el, id) {
  const r = await api('/api/community/posts/' + id);
  const p = r.post;
  const mine = p.author_id === r.me;
  const comments = h('div');
  const drawComments = (list) => clear(comments).append(...list.map((c) => h('div', { class: 'li' },
    h('div', { class: 'x' }, h('b', { style: { fontSize: '13px' } }, c.author_name), h('div', { style: { whiteSpace: 'pre-wrap' } }, c.body), h('small', { class: 'muted' }, ago(c.created_at))),
    c.author_id === r.me ? h('button', { class: 'btn small ghost', onclick: busy(async () => { await api('/api/community/comments/' + c.id, { method: 'DELETE' }); const n = await api('/api/community/posts/' + id); drawComments(n.comments); }) }, '삭제')
      : h('button', { class: 'btn small ghost', onclick: () => reportSheet2('comment', c.id) }, '신고'))));
  drawComments(r.comments);
  const inp = h('textarea', { placeholder: '따뜻한 댓글을 남겨 주세요', rows: 2, maxlength: 1000 });
  const likeBtn = h('button', { class: 'btn small' + (p.liked ? ' primary' : '') });
  const bmBtn = h('button', { class: 'btn small' + (p.bookmarked ? ' dark' : '') });
  const st = { liked: !!p.liked, bm: !!p.bookmarked, likes: p.likes || 0 };
  const drawBtns = () => { likeBtn.textContent = `공감 ${st.likes}`; likeBtn.className = 'btn small' + (st.liked ? ' primary' : ''); bmBtn.textContent = st.bm ? '★ 저장됨' : '☆ 저장'; bmBtn.className = 'btn small' + (st.bm ? ' dark' : ''); };
  likeBtn.onclick = busy(async () => { const x = await api(`/api/community/posts/${id}/like`, { body: {} }); st.liked = x.on; st.likes += x.on ? 1 : -1; drawBtns(); });
  bmBtn.onclick = busy(async () => { const x = await api(`/api/community/posts/${id}/bookmark`, { body: {} }); st.bm = x.on; drawBtns(); });
  drawBtns();
  el.append(h('a', { class: 'btn small', href: '#community' }, '← 목록'),
    h('div', { class: 'card', style: { marginTop: '10px' } },
      p.status === 'held' ? h('div', { class: 'notice warn', style: { marginBottom: '8px' } }, '운영자 검토 중인 글이에요. 검토가 끝나면 이웃에게 보여요.') : null,
      h('small', { class: 'muted' }, `${p.category ? p.category + ' · ' : ''}${p.author_name} · ${md(p.created_at)} ${hm(p.created_at)}`),
      h('h3', { style: { marginTop: '4px' } }, p.title),
      h('div', { style: { whiteSpace: 'pre-wrap' } }, p.body),
      ...(p.images || []).map((u) => h('img', { src: u, alt: '첨부 사진', style: { borderRadius: '12px', marginTop: '10px' } })),
      h('div', { class: 'row wrap', style: { marginTop: '12px' } }, likeBtn, bmBtn,
        mine ? h('button', { class: 'btn small ghost', onclick: busy(async () => { if (!(await confirmSheet('글 삭제', '이 글을 삭제할까요?', '삭제', true))) return; await api('/api/community/posts/' + id, { method: 'DELETE' }); toast('삭제했어요.'); location.hash = '#community'; }) }, '삭제')
          : [h('button', { class: 'btn small ghost', onclick: () => reportSheet2('post', id) }, '신고'), h('button', { class: 'btn small ghost', onclick: () => blockUser(p.author_id, p.author_name) }, '차단')])),
    h('div', { class: 'sec-h' }, h('h3', null, '댓글')),
    h('div', { class: 'list' }, comments),
    h('div', { class: 'row', style: { marginTop: '10px', alignItems: 'flex-end' } }, h('div', { class: 'grow' }, inp), h('button', { class: 'btn primary', onclick: busy(async () => {
      if (!inp.value.trim()) return;
      const x = await api(`/api/community/posts/${id}/comments`, { body: { body: inp.value.trim() } });
      inp.value = ''; if (x.masked) toast('개인정보로 보이는 부분은 가려서 올렸어요.');
      const n = await api('/api/community/posts/' + id); drawComments(n.comments);
    }) }, '등록')));
}

async function writePost(el, board) {
  const title = h('input', { type: 'text', maxlength: 80, placeholder: '제목' });
  const body = h('textarea', { rows: 8, maxlength: 4000, placeholder: '이웃 부모들과 나누고 싶은 이야기를 적어 주세요.\n전화번호·주소 등 개인정보는 자동으로 가려져요.' });
  const st = { cat: '질문', images: [] };
  const thumbs = h('div', { class: 'thumbs' });
  const drawThumbs = () => clear(thumbs).append(...st.images.map((im, i) => h('div', { class: 'th', style: { backgroundImage: `url(${im.url})` } }, h('button', { onclick: () => { st.images.splice(i, 1); drawThumbs(); }, 'aria-label': '사진 빼기' }, '×'))),
    st.images.length < 4 ? h('label', { class: 'add', onclick: busy(async () => { const f = await pickFile('image/*'); if (!f) return; st.images.push(await uploadImage(f)); drawThumbs(); }) }, '+ 사진') : null);
  drawThumbs();
  el.append(h('a', { class: 'btn small', href: '#community' }, '← 취소'), h('h3', { style: { margin: '12px 0' } }, board === 'group' ? '우리 개월수 방에 글쓰기' : '우리 동네에 글쓰기'),
    h('div', { style: { marginBottom: '10px' } }, seg(CATS.slice(1), st.cat, (v) => (st.cat = v))),
    field('제목', title), field('내용', body), thumbs,
    h('button', { class: 'btn primary block', style: { marginTop: '14px', minHeight: '50px' }, onclick: busy(async () => {
      const r = await api('/api/community/posts', { body: { board, category: st.cat, title: title.value.trim(), body: body.value.trim(), image_ids: st.images.map((x) => x.id) } });
      toast(r.held ? '검토가 필요한 표현이 있어 운영자 확인 후 공개돼요.' : r.masked ? '개인정보로 보이는 부분은 가려서 올렸어요.' : '글을 올렸어요.');
      location.hash = '#community/post/' + r.id;
    }) }, '올리기'));
}

export function reportSheet2(type, id) {
  const reasons = ['광고·스팸', '욕설·비방', '개인정보 노출', '거래 금지 품목', '사기 의심', '기타'];
  sheet('신고하기', (close) => h('div', { class: 'list' }, ...reasons.map((r) => h('button', { class: 'li', onclick: busy(async () => {
    const x = await api('/api/report', { body: { target_type: type, target_id: id, reason: r } });
    close(); toast(x.blinded ? '신고가 누적되어 바로 숨김 처리했어요.' : '신고를 접수했어요. 운영자가 확인할게요.');
  }) }, h('span', { class: 'x' }, r), h('span', { class: 'chev' }, '›')))));
}

export async function blockUser(uid, name) {
  if (!(await confirmSheet('차단하기', `${name || '이 사용자'}님의 글·댓글·거래 글이 더 이상 보이지 않아요.`, '차단', true))) return;
  try { await api(`/api/users/${uid}/block`, { body: {} }); toast('차단했어요.'); history.back(); } catch (e) { fail(e); }
}
