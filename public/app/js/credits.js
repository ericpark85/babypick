// 크레딧: one family wallet for every paid feature. Charge it here (PortOne V2), see what each feature costs,
// and see where the credits went.
import { api, h, clear, toast, fail, busy, confirmSheet, ago, emit } from './core.js';

const won = (n) => `${n.toLocaleString('ko-KR')}원`;

let sdk;
const portone = () => (sdk ||= new Promise((res, rej) => {
  const s = document.createElement('script');
  s.src = 'https://cdn.portone.io/v2/browser-sdk.js';
  s.onload = () => res(window.PortOne);
  s.onerror = () => { sdk = null; rej(new Error('결제 창을 불러오지 못했어요. 잠시 후 다시 해 주세요.')); };
  document.head.append(s);
}));

/** Charge `pack`, then ask the server to check the payment. Returns the server's answer, or null when cancelled. */
export async function charge(pack) {
  const total = pack.credits + pack.bonus;
  const msg = `${total.toLocaleString('ko-KR')} 크레딧${pack.bonus ? `(보너스 ${pack.bonus.toLocaleString('ko-KR')} 포함)` : ''}을 ${won(pack.price)}(부가세 포함)에 충전할까요? 쓰지 않은 크레딧은 결제일로부터 7일 안에 전액 환불을 요청할 수 있어요.`;
  if (!(await confirmSheet('크레딧 충전', msg, '결제하기'))) return null;
  const r = await api('/api/credits/pay', { body: { pack: pack.key } });
  const PortOne = await portone();
  const res = await PortOne.requestPayment({
    storeId: r.portone.storeId, channelKey: r.portone.channelKey, paymentId: r.payment.id, orderName: r.payment.title,
    totalAmount: r.payment.amount, currency: 'CURRENCY_KRW', payMethod: 'CARD', customer: r.portone.customer, redirectUrl: r.portone.redirectUrl,
  });
  if (res?.code) throw new Error(res.message || '결제를 취소했어요.');
  return confirm(r.payment.id);
}

async function confirm(id) {
  const r = await api(`/api/credits/pay/${encodeURIComponent(id)}/confirm`, { method: 'POST' });
  toast(r.added ? `${r.added.toLocaleString('ko-KR')} 크레딧을 충전했어요.` : '이미 반영된 결제예요.');
  return r;
}

export async function credits(el) {
  const box = h('div');
  el.append(h('a', { class: 'btn small', href: '#more' }, '← 설정'),
    h('h3', { style: { margin: '12px 0 4px' } }, '크레딧'),
    h('p', { class: 'muted', style: { margin: '0 0 12px' } }, '한 번 충전하면 베이비픽의 유료 기능 어디서나 쓸 수 있어요. 가족이 함께 써요.'),
    box);

  async function draw() {
    const d = await api('/api/credits');
    emit('credits', d.balance);
    const packs = d.pay && !d.helper
      ? h('div', { class: 'studio-packs' }, ...d.packs.map((k) => h('button', { type: 'button', class: 'studio-pack', onclick: busy(async () => { if (await charge(k)) draw(); }) },
        h('b', null, won(k.price)), h('span', null, `${(k.credits + k.bonus).toLocaleString('ko-KR')} 크레딧`),
        h('small', null, k.bonus ? `보너스 ${k.bonus.toLocaleString('ko-KR')}` : '\u00a0'))))
      : h('p', { class: 'muted', style: { fontSize: '13px', margin: '8px 0 0' } }, d.helper ? '충전은 가족(보호자)만 할 수 있어요.' : '충전은 곧 열어요.');
    clear(box).append(
      h('div', { class: 'card' },
        h('div', { class: 'row between' }, h('b', null, '우리 가족 크레딧'), h('b', { class: 'credit-bal' }, `${d.balance.toLocaleString('ko-KR')}`)),
        packs),
      h('div', { class: 'sec-h' }, h('h3', null, '어디에 쓰나요')),
      h('div', { class: 'list' }, ...d.features.map((f) => h('div', { class: 'li' }, h('div', { class: 'x' }, h('b', null, f.name)), h('span', { class: 'chip' }, `${f.credits} 크레딧`)))),
      h('p', { class: 'muted', style: { fontSize: '12px', margin: '8px 0 0' } }, '만들지 못했거나 실패한 경우 쓴 크레딧은 자동으로 돌려드려요. 무료 AI 영상(하루 1편), 사진 모아 만들기, AI 베이비시터, 기록 기능은 크레딧 없이 무료예요.'),
      h('div', { class: 'sec-h' }, h('h3', null, '사용 내역')),
      d.ledger.length
        ? h('div', { class: 'list' }, ...d.ledger.map((x) => h('div', { class: 'li' },
          h('div', { class: 'x' }, h('b', null, x.memo || x.kind), h('small', { class: 'muted' }, `${ago(x.created_at)} · 잔액 ${x.balance_after.toLocaleString('ko-KR')}`)),
          h('b', { class: x.delta > 0 ? 'credit-plus' : 'credit-minus' }, `${x.delta > 0 ? '+' : ''}${x.delta.toLocaleString('ko-KR')}`))))
        : h('p', { class: 'muted' }, '아직 내역이 없어요.'),
      h('p', { class: 'muted', style: { fontSize: '12px', marginTop: '14px' } }, '결제는 포트원(PortOne)을 통해 처리되며 카드 정보는 베이비픽에 저장되지 않아요. 환불 문의: prototie@prototie.net'));
  }
  await draw().catch(fail);

  // back from the payment page (phones leave the app to pay)
  const back = sessionStorage.getItem('bp_pay');
  if (back) {
    sessionStorage.removeItem('bp_pay');
    const pb = JSON.parse(back);
    if (pb.code) toast(pb.message || '결제를 취소했어요.', true); else confirm(pb.id).then(draw).catch(fail);
  }
}
