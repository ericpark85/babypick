// "마켓" — age-matched local feed, AI-assisted listing, item detail, chats with appointments & reviews.
import { S, api, h, clear, toast, fail, busy, field, sheet, seg, ago, md, hm, won, kstDate, pickFile, uploadImage, roomSocket, confirmSheet, icon, withWait } from './core.js';
import { verifyBox, reportSheet2, blockUser, bannerEl, topSwitch } from './local.js';

const ST = { OPEN: ['판매 중', 'sage'], RESERVED: ['예약 중', 'warn'], SOLD: ['거래 완료', ''], HIDDEN: ['숨김', ''] };

export async function market(el, route) {
  const sub = route.parts[1];
  if (sub === 'item') return itemDetail(el, route.parts[2]);
  if (sub === 'new') return editItem(el, null, route.q.get('sell'));
  if (sub === 'edit') return editItem(el, route.parts[2]);
  if (sub === 'chats') return chatList(el);
  if (sub === 'chat') return chatRoom(el, route.parts[2]);
  if (sub === 'mine') return mine(el);
  if (route.q.get('chat')) { location.hash = '#market/chat/' + route.q.get('chat'); return; }
  if (route.q.get('sell')) { location.hash = '#market/new?sell=' + encodeURIComponent(route.q.get('sell')); return; }
  return feed(el);
}

async function feed(el) {
  const st = { q: '', category: '', free: false, door: false, sort: 'fit' };
  const listBox = h('div'), bannerBox = h('div');
  const q = h('input', { type: 'search', placeholder: '찾는 물건 (예: 바운서, 카시트)', style: { minHeight: '40px' } });
  q.addEventListener('change', () => { st.q = q.value.trim(); load().catch(fail); });
  const cats = h('select', { style: { minHeight: '38px', width: 'auto' }, onchange: (e) => { st.category = e.target.value; load().catch(fail); } }, h('option', { value: '' }, '전체 카테고리'), ...(S.config?.market_categories || []).map((c) => h('option', { value: c }, c)));
  const chips = h('div', { class: 'filters' });
  const drawChips = () => clear(chips).append(
    h('button', { class: st.sort === 'fit' ? 'on' : '', onclick: () => { st.sort = 'fit'; drawChips(); load().catch(fail); } }, `${S.baby ? S.baby.name + ' 월령 맞춤' : '추천순'}`),
    h('button', { class: st.sort === 'recent' ? 'on' : '', onclick: () => { st.sort = 'recent'; drawChips(); load().catch(fail); } }, '최신순'),
    h('button', { class: st.sort === 'near' ? 'on' : '', onclick: () => { st.sort = 'near'; drawChips(); load().catch(fail); } }, '가까운 순'),
    h('button', { class: st.free ? 'on' : '', onclick: () => { st.free = !st.free; drawChips(); load().catch(fail); } }, '무료 나눔'),
    h('button', { class: st.door ? 'on' : '', onclick: () => { st.door = !st.door; drawChips(); load().catch(fail); } }, '문고리 거래'));
  drawChips();
  async function load() {
    const qs = new URLSearchParams({ sort: st.sort });
    if (st.q) qs.set('q', st.q);
    if (st.category) qs.set('category', st.category);
    if (st.free) qs.set('free', '1');
    if (st.door) qs.set('door', '1');
    let r;
    try { r = await api('/api/market/feed?' + qs); } catch (e) {
      if (e.status === 412) { clear(listBox).append(verifyBox(() => load().catch(fail), '동네 인증을 하면 반경 안 이웃의 육아용품을 볼 수 있어요.')); return; }
      throw e;
    }
    clear(bannerBox).append(r.banner ? bannerEl(r.banner) : '');
    clear(listBox).append(r.items.length ? h('div', { class: 'mgrid' }, ...r.items.map(itemCard)) : h('div', { class: 'list' }, h('div', { class: 'empty' }, '조건에 맞는 물건이 아직 없어요. 키워드 알림을 걸어 두면 올라올 때 알려 드려요.')));
  }
  el.append(topSwitch('market'),
    h('div', { class: 'row', style: { marginBottom: '8px' } }, h('div', { class: 'grow' }, q), h('a', { class: 'btn small', href: '#market/chats' }, '채팅'), h('a', { class: 'btn small', href: '#market/mine' }, '내 거래')),
    h('div', { class: 'row', style: { marginBottom: '4px' } }, cats, h('span', { class: 'muted', style: { fontSize: '12px' } }, S.me.user.nb_name ? `${S.me.user.nb_name.split(' ').pop()} · 반경 ${S.me.user.radius_km || 4}km` : '')),
    chips, bannerBox, listBox,
    h('a', { class: 'btn primary fab', href: '#market/new' }, icon('plus'), '물건 올리기'));
  await load();
}

function itemCard(it) {
  const [stl, stc] = ST[it.status] || ST.OPEN;
  return h('a', { class: 'mitem', href: '#market/item/' + it.id },
    h('div', { class: 'im', style: it.images?.[0] ? { backgroundImage: `url(${it.images[0]})` } : {} }, it.images?.[0] ? null : '사진 없음', it.status !== 'OPEN' ? h('span', { class: 'chip st ' + stc }, stl) : it.fit ? h('span', { class: 'chip st brand' }, '우리 아기 월령') : null),
    h('div', { class: 'bd' }, h('b', null, it.title), h('div', { class: 'pr' }, it.is_free ? '무료 나눔' : won(it.price)),
      h('small', { class: 'muted' }, `${it.distance_km != null ? (it.distance_km < 1 ? Math.round(it.distance_km * 1000) + 'm' : it.distance_km.toFixed(1) + 'km') + ' · ' : ''}${ago(it.created_at)}${it.likes ? ' · ♥' + it.likes : ''}`)));
}

async function itemDetail(el, id) {
  const r = await api('/api/market/items/' + id);
  const it = r.item, seller = r.seller;
  const [stl, stc] = ST[it.status] || ST.OPEN;
  const st = { liked: r.liked, likes: it.likes || 0 };
  const likeBtn = h('button', { class: 'btn' });
  const drawLike = () => { likeBtn.textContent = (st.liked ? '♥ ' : '♡ ') + st.likes; };
  drawLike();
  likeBtn.onclick = busy(async () => { const x = await api(`/api/market/items/${id}/like`, { body: {} }); st.liked = x.liked; st.likes += x.liked ? 1 : -1; drawLike(); });
  const months = it.target_month_min != null ? `${it.target_month_min}~${it.target_month_max ?? ''}개월` : null;
  el.append(h('a', { class: 'btn small', href: '#market' }, '← 나눔장터'),
    h('div', { style: { margin: '10px 0' } }, it.images?.length ? h('div', { class: 'gallery' }, ...it.images.map((u) => h('img', { src: u, alt: it.title }))) : h('div', { class: 'card center muted' }, '사진 없음')),
    h('a', { class: 'card row', href: '#', onclick: (e) => { e.preventDefault(); profileSheet(seller); }, style: { color: 'inherit', textDecoration: 'none' } },
      h('div', { class: 'grow' }, h('b', null, seller.name), h('div', { class: 'muted', style: { fontSize: '12px' } }, [seller.nb_name, `거래 ${seller.sold}회`].filter(Boolean).join(' · ')), h('div', { class: 'row wrap', style: { gap: '4px', marginTop: '4px' } }, ...(seller.badges || []).map((b) => h('span', { class: 'chip sky' }, b)))),
      h('div', { class: 'center' }, h('b', { style: { color: 'var(--brand)', fontSize: '18px' } }, `${(seller.manner ?? 36.5).toFixed(1)}℃`), h('div', { class: 'muted', style: { fontSize: '11px' } }, '매너온도'))),
    h('div', { style: { margin: '14px 2px' } },
      h('div', { class: 'row wrap', style: { gap: '4px', marginBottom: '6px' } }, h('span', { class: 'chip ' + stc }, stl), h('span', { class: 'chip' }, it.category), months ? h('span', { class: 'chip brand' }, months) : null, it.door_pickup ? h('span', { class: 'chip' }, '문고리 거래') : null, it.condition ? h('span', { class: 'chip' }, it.condition) : null),
      h('h2', { style: { margin: '6px 0' } }, it.title),
      h('div', { style: { fontSize: '20px', fontWeight: 800 } }, it.is_free ? '무료 나눔' : won(it.price)),
      h('small', { class: 'muted' }, `${it.nb_name || ''} · ${ago(it.created_at)} · 조회 ${it.views || 0}`),
      it.brand || it.model ? h('p', { class: 'ink2', style: { marginTop: '8px' } }, [it.brand, it.model].filter(Boolean).join(' ')) : null,
      h('p', { style: { whiteSpace: 'pre-wrap', marginTop: '10px' } }, it.description)),
    r.mine
      ? h('div', null, h('div', { class: 'row wrap' },
          ...['OPEN', 'RESERVED', 'SOLD'].map((s2) => h('button', { class: 'btn small' + (it.status === s2 ? ' dark' : ''), onclick: busy(async () => { await api('/api/market/items/' + id, { method: 'PATCH', body: { status: s2 } }); toast(`${ST[s2][0]}(으)로 바꿨어요.`); location.reload(); }) }, ST[s2][0])),
          h('a', { class: 'btn small', href: '#market/edit/' + id }, '수정'),
          h('button', { class: 'btn small ghost', onclick: busy(async () => { if (!(await confirmSheet('글 숨기기', '이 물건을 목록에서 내릴까요?', '내리기', true))) return; await api('/api/market/items/' + id, { method: 'PATCH', body: { status: 'HIDDEN' } }); toast('내렸어요.'); location.hash = '#market/mine'; }) }, '내리기')),
          h('a', { class: 'btn block', href: '#market/chats', style: { marginTop: '10px' } }, '이 물건 채팅 보기'))
      : h('div', { class: 'row' }, likeBtn,
          h('button', { class: 'btn primary grow', disabled: it.status === 'SOLD' || null, onclick: busy(async () => { const c = r.chat_id ? { chat_id: r.chat_id } : await api(`/api/market/items/${id}/chat`, { body: {} }); location.hash = '#market/chat/' + c.chat_id; }) }, r.chat_id ? '채팅 이어가기' : '채팅으로 거래하기')),
    r.mine ? null : h('div', { class: 'row', style: { marginTop: '12px', justifyContent: 'center' } },
      h('button', { class: 'btn small ghost', onclick: () => reportSheet2('market', id) }, '신고'),
      h('button', { class: 'btn small ghost', onclick: () => blockUser(seller.id, seller.name) }, '판매자 차단')),
    h('p', { class: 'muted', style: { fontSize: '12px', marginTop: '16px' } }, '개봉한 분유·모유·의약품·리콜 제품은 거래할 수 없어요. 카시트는 사고 이력과 제조일(유효기간)을 꼭 확인하세요. 직거래는 밝은 공공장소에서 하세요.'));
}

function profileSheet(p) {
  sheet(p.name, h('div', null,
    h('p', null, `매너온도 ${(p.manner ?? 36.5).toFixed(1)}℃ · 거래 완료 ${p.sold}회 · 후기 ${p.reviews}개 (좋아요 ${p.good})`),
    h('div', { class: 'row wrap', style: { gap: '4px' } }, ...(p.badges || []).map((b) => h('span', { class: 'chip sky' }, b))),
    (p.recent_reviews || []).length ? h('div', { class: 'list', style: { marginTop: '12px' } }, ...p.recent_reviews.map((rv) => h('div', { class: 'li' }, h('div', { class: 'x' }, h('small', { class: 'muted' }, md(rv.created_at)), rv.comment || (rv.score > 0 ? '좋았어요' : '아쉬웠어요'))))) : null));
}

async function editItem(el, id, sellHint) {
  let it = { title: sellHint || '', description: '', price: 0, is_free: false, category: '', target_month_min: null, target_month_max: null, door_pickup: false, condition: '', brand: '', model: '', images: [], image_ids: [] };
  if (id) { const r = await api('/api/market/items/' + id); it = r.item; }
  const st = { images: (it.image_ids || []).map((iid, i) => ({ id: iid, url: it.images[i] })), meta: null, aiEdited: false };
  const title = h('input', { type: 'text', value: it.title, maxlength: 40, placeholder: '예: 코니 아기띠 (사용감 적음)' });
  const desc = h('textarea', { rows: 6, maxlength: 2000, placeholder: '사용 기간, 상태, 구성품을 적어 주세요.' }, it.description || '');
  const price = h('input', { type: 'number', inputmode: 'numeric', value: it.price || '', placeholder: '원' });
  const free = h('input', { type: 'checkbox', checked: it.is_free ? true : null });
  const door = h('input', { type: 'checkbox', checked: it.door_pickup ? true : null });
  const cat = h('select', null, ...(S.config?.market_categories || ['기타']).map((c) => h('option', { value: c, selected: c === it.category || null }, c)));
  const mmin = h('input', { type: 'number', min: 0, max: 72, value: it.target_month_min ?? '', placeholder: '0' });
  const mmax = h('input', { type: 'number', min: 0, max: 96, value: it.target_month_max ?? '', placeholder: '12' });
  const cond = h('select', null, ...['', '새상품', '거의 새것', '사용감 적음', '사용감 있음'].map((c) => h('option', { value: c, selected: c === (it.condition || '') || null }, c || '상태 선택')));
  const brand = h('input', { type: 'text', value: it.brand || '', placeholder: '브랜드' });
  const model = h('input', { type: 'text', value: it.model || '', placeholder: '모델명 (리콜 확인용)' });
  const banned = h('div');
  [title, desc, price].forEach((x) => x.addEventListener('input', () => (st.aiEdited = true)));
  const thumbs = h('div', { class: 'thumbs' });
  const drawThumbs = () => clear(thumbs).append(...st.images.map((im, i) => h('div', { class: 'th', style: { backgroundImage: `url(${im.url})` } }, h('button', { onclick: () => { st.images.splice(i, 1); drawThumbs(); }, 'aria-label': '사진 빼기' }, '×'))),
    st.images.length < 8 ? h('label', { class: 'add', onclick: busy(async () => { const f = await pickFile('image/*'); if (!f) return; st.images.push(await uploadImage(f, 'market')); drawThumbs(); }) }, '+ 사진') : null);
  drawThumbs();
  const aiBtn = h('button', { class: 'btn small', onclick: busy(async () => {
    if (!st.images.length) throw new Error('사진을 먼저 올려 주세요.');
    const r = await withWait('사진을 보고 초안을 쓰는 중이에요', () => api('/api/market/draft', { body: { image_ids: st.images.map((x) => x.id), title: title.value } }), { steps: [], sub: '물건 이름·상태·가격을 살펴보고 있어요.', slow: [[12, '설명과 가격을 쓰고 있어요.'], [30, '거의 다 됐어요.']] });
    if (!r) return;
    const d = r.draft;
    title.value = d.title || title.value; desc.value = d.description || desc.value; price.value = d.price ?? price.value;
    if (d.category) cat.value = d.category;
    mmin.value = d.target_month_min ?? ''; mmax.value = d.target_month_max ?? '';
    brand.value = d.brand || ''; model.value = d.model || '';
    if (d.condition) cond.value = ['새상품', '거의 새것', '사용감 적음', '사용감 있음'].includes(d.condition) ? d.condition : '';
    st.meta = d; st.aiEdited = false;
    clear(banned).append(r.banned ? h('div', { class: 'notice red' }, r.banned) : h('div', { class: 'notice sage' }, `자동으로 써 둔 초안이에요. 내용과 가격을 확인해 주세요${d.new_price ? ` (새 제품 참고가 약 ${won(d.new_price)})` : ''}.`));
  }) }, '✨ 사진으로 자동 작성');
  el.append(h('a', { class: 'btn small', href: id ? '#market/item/' + id : '#market' }, '← 취소'),
    h('h3', { style: { margin: '12px 0' } }, id ? '물건 수정' : '물건 팔기'),
    thumbs, h('div', { class: 'row', style: { margin: '8px 0 12px' } }, id ? null : aiBtn, h('small', { class: 'muted' }, '첫 사진이 대표 사진이에요.')),
    banned, field('제목', title), h('div', { class: 'grid2' }, field('카테고리', cat), field('상태', cond)),
    h('div', { class: 'grid2' }, field('가격', price), h('div', { style: { paddingTop: '24px' } }, h('label', { class: 'check' }, free, '무료 나눔'), h('label', { class: 'check' }, door, '문고리 거래'))),
    h('div', { class: 'grid2' }, field('추천 월령 (부터)', mmin), field('추천 월령 (까지)', mmax)),
    h('div', { class: 'grid2' }, field('브랜드', brand), field('모델', model)),
    field('설명', desc),
    h('button', { class: 'btn primary block', style: { minHeight: '50px' }, onclick: busy(async () => {
      if (!title.value.trim()) throw new Error('제목을 입력해 주세요.');
      if (id) {
        await api('/api/market/items/' + id, { method: 'PATCH', body: { title: title.value.trim(), description: desc.value, price: free.checked ? 0 : Number(price.value || 0) } });
        toast('수정했어요.'); location.hash = '#market/item/' + id; return;
      }
      const body = { title: title.value.trim(), description: desc.value, price: free.checked ? 0 : Number(price.value || 0), is_free: free.checked, door_pickup: door.checked, category: cat.value, condition: cond.value || null, brand: brand.value || null, model: model.value || null,
        target_month_min: mmin.value === '' ? null : Number(mmin.value), target_month_max: mmax.value === '' ? null : Number(mmax.value), image_ids: st.images.map((x) => x.id), ai_generated_meta: st.meta, ai_edited: st.aiEdited };
      try {
        const r = await api('/api/market/items', { body });
        toast(r.masked ? '연락처 등 개인정보는 가려서 올렸어요.' : '올렸어요!'); location.hash = '#market/item/' + r.id;
      } catch (e) { if (e.status === 422) clear(banned).append(h('div', { class: 'notice red' }, e.message)); throw e; }
    }) }, id ? '저장' : '올리기'));
}

async function mine(el) {
  const r = await api('/api/market/mine');
  const kw = h('input', { type: 'text', placeholder: '예: 범보의자', maxlength: 20 });
  const drawAlerts = (alerts) => h('div', { class: 'row wrap', style: { gap: '6px' } }, ...alerts.map((k) => h('span', { class: 'chip' }, k, h('button', { class: 'linkbtn', style: { marginLeft: '4px' }, 'aria-label': '알림 삭제', onclick: busy(async () => { await api('/api/market/alerts', { method: 'DELETE', body: { keyword: k } }); location.reload(); }) }, '×'))));
  el.append(h('a', { class: 'btn small', href: '#market' }, '← 나눔장터'),
    h('div', { class: 'sec-h' }, h('h3', null, '키워드 알림')),
    h('div', { class: 'card' }, drawAlerts(r.alerts), h('div', { class: 'row', style: { marginTop: '8px' } }, h('div', { class: 'grow' }, kw), h('button', { class: 'btn', onclick: busy(async () => { if (!kw.value.trim()) return; await api('/api/market/alerts', { body: { keyword: kw.value.trim() } }); toast('알림을 걸었어요.'); location.reload(); }) }, '추가'))),
    h('div', { class: 'sec-h' }, h('h3', null, `판매 내역 ${r.selling.length}`)),
    r.selling.length ? h('div', { class: 'mgrid' }, ...r.selling.map(itemCard)) : h('div', { class: 'list' }, h('div', { class: 'empty' }, '올린 물건이 없어요.')),
    h('div', { class: 'sec-h' }, h('h3', null, `관심 목록 ${r.liked.length}`)),
    r.liked.length ? h('div', { class: 'mgrid' }, ...r.liked.map(itemCard)) : h('div', { class: 'list' }, h('div', { class: 'empty' }, '♡를 누른 물건이 여기에 모여요.')));
}

async function chatList(el) {
  const r = await api('/api/market/chats');
  const me = S.me.user.id;
  el.append(h('a', { class: 'btn small', href: '#market' }, '← 나눔장터'), h('h3', { style: { margin: '12px 0' } }, '거래 채팅'),
    r.chats.length ? h('div', { class: 'list' }, ...r.chats.map((c) => h('a', { class: 'li', href: '#market/chat/' + c.id },
      c.item_image ? h('img', { src: c.item_image, alt: '', style: { width: '46px', height: '46px', objectFit: 'cover', borderRadius: '10px' } }) : h('div', { style: { width: '46px', height: '46px', borderRadius: '10px', background: 'var(--line-2)' } }),
      h('div', { class: 'x' }, h('b', { class: 'ell' }, c.other_name, h('small', { class: 'muted', style: { display: 'inline', marginLeft: '6px' } }, c.seller_id === me ? '구매 문의' : '판매자')), h('small', { class: 'muted ell' }, c.last_message || c.item_title)),
      h('small', { class: 'muted' }, c.last_at ? ago(c.last_at) : '')))) : h('div', { class: 'list' }, h('div', { class: 'empty' }, '아직 채팅이 없어요.')));
}

async function chatRoom(el, id) {
  const r = await api('/api/market/chats/' + id);
  const c = r.chat, other = r.other, me = r.me;
  const box = h('div', { class: 'bubbles', style: { minHeight: '40vh' } });
  const seen = new Set();
  const addMsg = (m) => {
    if (seen.has(m.id)) return; seen.add(m.id);
    if (m.kind === 'system' || m.sender_id === 'system') box.append(h('div', { class: 'sys' }, m.body));
    else box.append(h('div', { class: 'bm' + (m.sender_id === me ? ' me' : '') }, h('span', null, m.body)));
  };
  r.messages.forEach(addMsg);
  const apptBox = h('div');
  const drawAppt = (at, place) => clear(apptBox).append(at ? h('div', { class: 'notice info', style: { marginBottom: '8px' } }, `약속: ${md(at)} ${hm(at)}${place ? ' · ' + place : ''}`) : '');
  drawAppt(c.appointment_at, c.appointment_place);
  const inp = h('input', { type: 'text', placeholder: '메시지 보내기', maxlength: 1000 });
  const send = busy(async () => {
    const t = inp.value.trim(); if (!t) return;
    inp.value = '';
    const x = await api(`/api/market/chats/${id}/messages`, { body: { body: t } });
    if (x.message) addMsg(x.message);
    window.scrollTo(0, document.body.scrollHeight);
  });
  inp.addEventListener('keydown', (e) => { if (e.key === 'Enter' && !e.isComposing) send({ currentTarget: null }); });
  const isSeller = c.seller_id === me;
  el.append(h('a', { class: 'btn small', href: '#market/chats' }, '← 채팅 목록'),
    h('a', { class: 'card row', href: '#market/item/' + c.item_id, style: { margin: '10px 0', color: 'inherit', textDecoration: 'none' } },
      c.item_image ? h('img', { src: c.item_image, alt: '', style: { width: '48px', height: '48px', objectFit: 'cover', borderRadius: '10px' } }) : null,
      h('div', { class: 'grow' }, h('b', { class: 'ell' }, c.item_title), h('small', { class: 'muted' }, `${ST[c.item_status]?.[0] || ''} · ${c.item_free ? '나눔' : won(c.item_price)}`)),
      h('div', { class: 'center' }, h('b', null, other.name), h('div', { class: 'muted', style: { fontSize: '11px' } }, `${(other.manner ?? 36.5).toFixed(1)}℃`))),
    apptBox,
    h('div', { class: 'row wrap', style: { marginBottom: '8px' } },
      h('button', { class: 'btn small', onclick: () => apptSheet(id, drawAppt) }, '약속 잡기'),
      isSeller && c.item_status === 'OPEN' ? h('button', { class: 'btn small', onclick: busy(async () => { await api('/api/market/items/' + c.item_id, { method: 'PATCH', body: { status: 'RESERVED' } }); c.item_status = 'RESERVED'; toast('예약 중으로 바꿨어요.'); }) }, '예약 중으로') : null,
      isSeller && c.item_status !== 'SOLD' ? h('button', { class: 'btn small', onclick: busy(async () => { await api('/api/market/items/' + c.item_id, { method: 'PATCH', body: { status: 'SOLD' } }); c.item_status = 'SOLD'; toast('거래 완료! 후기를 남겨 주세요.'); reviewSheet(c.item_id); }) }, '거래 완료') : null,
      !r.reviewed && ['SOLD', 'RESERVED'].includes(c.item_status) ? h('button', { class: 'btn small primary', onclick: () => reviewSheet(c.item_id) }, '후기 남기기') : null,
      h('button', { class: 'btn small ghost', onclick: () => reportSheet2('user', other.id) }, '신고'),
      h('button', { class: 'btn small ghost', onclick: () => blockUser(other.id, other.name) }, '차단')),
    h('div', { class: 'card' }, box),
    h('div', { class: 'row', style: { position: 'sticky', bottom: 'calc(env(safe-area-inset-bottom) + 64px)', background: 'var(--bg)', padding: '8px 0' } }, h('div', { class: 'grow' }, inp), h('button', { class: 'btn primary', onclick: send }, '보내기')),
    h('p', { class: 'muted', style: { fontSize: '12px' } }, '계좌번호·전화번호를 먼저 요구하거나 외부 메신저로 유도하면 사기일 수 있어요.'));
  setTimeout(() => window.scrollTo(0, document.body.scrollHeight), 50);
  const close = roomSocket('chat:' + id, (m) => {
    if (m.type === 'message' && m.message) { addMsg(m.message); window.scrollTo(0, document.body.scrollHeight); }
    if (m.type === 'appointment') drawAppt(m.at, m.place);
  });
  return close;
}

function apptSheet(id, onDone) {
  const date = h('input', { type: 'date', value: kstDate(), min: kstDate() });
  const time = h('input', { type: 'time', value: '18:00' });
  const place = h('input', { type: 'text', placeholder: '예: ○○역 2번 출구 앞', maxlength: 60 });
  const cal = h('input', { type: 'checkbox', checked: true });
  sheet('거래 약속', (close) => h('div', null, h('div', { class: 'grid2' }, field('날짜', date), field('시간', time)), field('장소', place),
    h('label', { class: 'check' }, cal, '우리 가족 일정에도 추가 (구글 캘린더 연결 시 함께)'),
    h('div', { class: 'actions' }, h('button', { class: 'btn primary', onclick: busy(async () => {
      const at = Date.parse(`${date.value}T${time.value}:00+09:00`);
      await api(`/api/market/chats/${id}/appointment`, { body: { at, place: place.value.trim(), calendar: cal.checked } });
      close(); onDone(at, place.value.trim()); toast('약속을 정했어요.');
    }) }, '약속 보내기'))));
}

function reviewSheet(itemId) {
  const st = { score: 1, tags: [] };
  const tagOpts = ['시간 약속을 잘 지켜요', '친절해요', '설명과 같아요', '깨끗해요', '응답이 빨라요'];
  const tagBox = h('div', { class: 'filters', style: { flexWrap: 'wrap' } });
  const drawTags = () => clear(tagBox).append(...tagOpts.map((t) => h('button', { type: 'button', class: st.tags.includes(t) ? 'on' : '', onclick: () => { st.tags = st.tags.includes(t) ? st.tags.filter((x) => x !== t) : [...st.tags, t]; drawTags(); } }, t)));
  drawTags();
  const cm = h('textarea', { rows: 3, maxlength: 300, placeholder: '거래는 어떠셨나요? (선택)' });
  sheet('거래 후기', (close) => h('div', null, seg([[2, '최고예요'], [1, '좋아요'], [-1, '별로예요']], 1, (v) => (st.score = v)), h('div', { style: { height: '10px' } }), tagBox, cm,
    h('div', { class: 'actions' }, h('button', { class: 'btn primary', onclick: busy(async () => { await api(`/api/market/items/${itemId}/review`, { body: { score: st.score, tags: st.tags, comment: cm.value.trim() || null } }); close(); toast('후기를 남겼어요. 고마워요!'); }) }, '보내기'))));
}
