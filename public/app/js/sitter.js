// AI 베이비시터: "지금 할 일" 카드, 오늘 정리·분석 시트, 휴대폰 알림(웹 푸시) 켜기/끄기와 설정.
import { S, api, h, clear, toast, fail, busy, sheet, saveLog, catIcon, icon, emit } from './core.js';

const ICON = { feed: ['feed', 'bottle'], diaper: ['diaper', 'diaper'], poo: ['diaper', 'poo'], sleep: ['sleep', 'moon'], sleeping: ['sleep', 'moon'], temp: ['health', 'thermo'], food: ['food', 'bowl'], schedule: ['health', 'doctor'] };

// ---- 휴대폰 알림 ----------------------------------------------------------------------------------
const isIOS = () => /iphone|ipad|ipod/i.test(navigator.userAgent);
const standalone = () => matchMedia('(display-mode: standalone)').matches || navigator.standalone === true;
export function pushSupported() { return 'serviceWorker' in navigator && 'PushManager' in window && 'Notification' in window; }
export async function pushStatus() {
  if (!pushSupported()) return { supported: false, ios: isIOS() && !standalone() };
  const reg = await navigator.serviceWorker.getRegistration('/');
  const sub = reg ? await reg.pushManager.getSubscription() : null;
  return { supported: true, permission: Notification.permission, on: !!sub && Notification.permission === 'granted' };
}
function keyBytes(b64) {
  const pad = '='.repeat((4 - (b64.length % 4)) % 4);
  const raw = atob((b64 + pad).replace(/-/g, '+').replace(/_/g, '/'));
  return Uint8Array.from(raw, (c) => c.charCodeAt(0));
}
/** Ask permission, subscribe this phone, tell the server. Returns true when on. */
export async function enablePush() {
  if (!pushSupported()) {
    throw new Error(isIOS() && !standalone() ? '아이폰은 Safari 공유 버튼 → ‘홈 화면에 추가’로 설치한 뒤에 알림을 켤 수 있어요.' : '이 브라우저는 휴대폰 알림을 지원하지 않아요. 크롬이나 삼성 인터넷에서 열어 주세요.');
  }
  const perm = await Notification.requestPermission();
  if (perm !== 'granted') throw new Error('알림이 꺼져 있어요. 휴대폰 설정 → 브라우저 → 알림에서 허용해 주세요.');
  const reg = await navigator.serviceWorker.register('/sw.js');
  await navigator.serviceWorker.ready;
  const { key } = await api('/api/push/key');
  let sub = await reg.pushManager.getSubscription();
  if (!sub) sub = await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: keyBytes(key) });
  await api('/api/push/subscribe', { body: sub.toJSON() });
  return true;
}
export async function disablePush() {
  const reg = await navigator.serviceWorker?.getRegistration('/');
  const sub = reg ? await reg.pushManager.getSubscription() : null;
  if (sub) { await api('/api/push/subscribe', { method: 'DELETE', body: { endpoint: sub.endpoint } }).catch(() => {}); await sub.unsubscribe(); }
}

// ---- 지금 할 일 ------------------------------------------------------------------------------------
/**
 * The "AI 베이비시터 · 지금 할 일" card. opts: { limit, compact, onAsk(text) } — onAsk sends to the chat on the
 * sitter screen; without it the AI베베 panel opens.
 */
export function todoCard(b, opts = {}) {
  const box = h('div', { class: 'card todo-card' + (opts.compact ? ' compact' : '') });
  let data = null, open = false;
  const ask = (text) => (opts.onAsk ? opts.onAsk(text) : import('./chat.js').then((m) => m.openBebe({ text })));
  const reload = () => load().catch(() => {});
  async function load() {
    data = await api(`/api/sitter?baby_id=${b.id}`);
    draw();
    return data;
  }
  const act = (td) => {
    const t = (f) => import('./today.js').then((m) => f(m)).catch(fail);
    switch (td.kind) {
      case 'feed': return ['기록하기', () => t((m) => m.feedSheet(null, reload, reload))];
      case 'diaper': return ['기록하기', () => t((m) => m.diaperSheet(reload))];
      case 'poo': return ['응가 기록', () => t((m) => m.diaperSheet(reload, 'poo'))];
      case 'temp': return ['재기', () => t((m) => m.tempSheet(reload))];
      case 'food': return ['식단 보기', () => { location.hash = '#info/meals'; }];
      case 'sleep': return ['잠들었어요', busy(async () => { await saveLog({ category: 'SLEEP', value: {} }); toast('잠든 시간을 적었어요.'); emit('refresh'); reload(); })];
      case 'sleeping': return ['깼어요', busy(async () => { await api('/api/care', { body: { baby_id: b.id, category: 'SLEEP', action: 'end' } }); toast('깬 시간을 적었어요.'); emit('refresh'); reload(); })];
      case 'schedule': return ['일정 보기', () => { location.hash = '#calendar'; }];
      default: return null;
    }
  };
  function draw() {
    const list = data.todos || [];
    const limit = opts.limit || 3;
    const shown = open ? list : list.slice(0, limit);
    clear(box).append(
      h('div', { class: 'todo-h' },
        h('b', null, 'AI 베이비시터 · 지금 할 일'),
        h('span', { class: 'row', style: { gap: '6px' } },
          h('button', { class: 'btn small soft', onclick: () => summarySheet(b, data, ask) }, '오늘 정리'),
          h('button', { class: 'btn small soft', onclick: () => analysisSheet(b, data, ask) }, '분석'))),
      list.length ? h('div', { class: 'todos' }, ...shown.map((td) => {
        const a = act(td);
        return h('div', { class: 'todo' + (td.urgent ? ' urgent' : '') }, catIcon(ICON[td.kind] || ['grow', 'note']),
          h('div', { class: 'x' }, h('b', null, td.title), h('small', null, td.body)),
          a ? h('button', { class: 'btn small' + (td.urgent ? ' primary' : ''), onclick: a[1] }, a[0]) : null);
      })) : h('p', { class: 'muted', style: { margin: '6px 0 0', fontSize: '13.5px' } }, '지금은 챙길 일이 없어요. 기록이 쌓이면 다음 수유·낮잠 시간을 미리 알려 드려요.'),
      list.length > limit ? h('button', { class: 'linkbtn more-todos', onclick: () => { open = !open; draw(); } }, open ? '접기' : `${list.length - limit}개 더 보기`) : null,
      alertNudge(data, reload));
  }
  box.append(h('p', { class: 'muted', style: { margin: 0 } }, '할 일을 살펴보는 중…'));
  load().catch((e) => clear(box).append(h('p', { class: 'muted', style: { margin: 0 } }, e.message || '할 일을 불러오지 못했어요.')));
  box.reload = reload;
  return box;
}

// a one-line nudge when this phone doesn't get the 24-hour alerts yet
function alertNudge(data, reload) {
  const wrap = h('div');
  pushStatus().then((st) => {
    if (st.on || !data.alerts?.on) return;
    if (localStorage.getItem('bp_push_nudge_off') === '1') return;
    wrap.append(h('div', { class: 'push-nudge' }, icon('bell'),
      h('span', null, h('b', null, '24시간 알림 켜기'), h('small', null, st.ios ? '홈 화면에 추가하면 아이폰에서도 알림을 받을 수 있어요.' : '앱을 닫아도 수유·기저귀·접종 시간을 휴대폰으로 알려 드려요.')),
      h('button', { class: 'btn small primary', onclick: busy(async () => { await enablePush(); toast('휴대폰 알림을 켰어요.'); await api('/api/push/test', { body: {} }).catch(() => {}); reload(); }) }, '켜기'),
      h('button', { class: 'x-mini', 'aria-label': '다시 보지 않기', onclick: () => { localStorage.setItem('bp_push_nudge_off', '1'); wrap.remove(); } }, '✕')));
  }).catch(() => {});
  return wrap;
}

export function summarySheet(b, data, ask) {
  sheet(data.briefing?.title || '오늘 정리', (close) => h('div', null,
    h('p', { class: 'ink2', style: { margin: '0 0 12px', lineHeight: 1.6 } }, data.briefing?.body || ''),
    h('div', { class: 'facts four' },
      h('div', null, h('small', null, '수유'), h('b', null, `${data.today.feeds}번`), data.today.ml ? h('small', { class: 'muted' }, `${data.today.ml}ml`) : null),
      h('div', null, h('small', null, '잠'), h('b', null, data.today.sleep_min ? `${Math.floor(data.today.sleep_min / 60)}시간 ${data.today.sleep_min % 60}분`.replace(/^0시간 /, '').replace(/ 0분$/, '') : '—')),
      h('div', null, h('small', null, '쉬·응가'), h('b', null, `${data.today.pee} · ${data.today.poo}`)),
      h('div', null, h('small', null, '이유식'), h('b', null, data.today.food ? `${data.today.food}번` : '—'))),
    h('div', { class: 'actions' },
      h('a', { class: 'btn', href: '#weekly', onclick: close }, '주간 리포트'),
      h('button', { class: 'btn primary', onclick: () => { close(); ask(`${b.name} 오늘 하루를 정리해 줘. 잘 먹고 잔 것, 지켜볼 것, 내일 챙길 것 순서로.`); } }, 'AI베베에게 정리 듣기'))));
}
export function analysisSheet(b, data, ask) {
  const a = data.analysis || [];
  sheet('최근 기록 분석', (close) => h('div', null,
    a.length ? h('ul', { class: 'insights' }, ...a.map((x) => h('li', null, x))) : h('p', { class: 'muted' }, '분석할 기록이 아직 적어요. 3일 정도 기록하면 흐름을 알려 드려요.'),
    h('p', { class: 'muted', style: { fontSize: '12.5px', margin: '10px 0 0' } }, '최근 3일과 그 전 며칠의 우리 아기 기록을 비교했어요. 진단이 아닌 기록 정리예요.'),
    h('div', { class: 'actions' },
      h('button', { class: 'btn primary', onclick: () => { close(); ask(`최근 기록을 분석해서 ${b.name}의 수유·잠·배변 흐름과 다음 주에 해 볼 만한 것을 알려 줘.`); } }, 'AI베베에게 더 묻기'))));
}

// ---- 설정 (더보기) ----------------------------------------------------------------------------------
export function alertsBox() {
  const box = h('div', { class: 'card' }, h('p', { class: 'muted', style: { margin: 0 } }, '불러오는 중…'));
  const draw = async () => {
    const [d, st] = await Promise.all([S.baby ? api(`/api/sitter?baby_id=${S.baby.id}`) : Promise.resolve({ alerts: { on: true, night: true } }), pushStatus()]);
    const al = d.alerts || {};
    const toggle = (label, sub, on, key) => h('label', { class: 'check', style: { alignItems: 'flex-start' } },
      h('input', { type: 'checkbox', checked: on ? true : null, onchange: busy(async (e) => { await api('/api/sitter/alerts', { method: 'PATCH', body: { [key]: e.target.checked } }); toast('저장했어요.'); }) }),
      h('span', null, h('b', null, label), h('br'), h('small', { class: 'muted' }, sub)));
    clear(box).append(
      toggle('AI 베이비시터 알림', '다음 수유, 기저귀 확인, 졸려할 때, 체온 다시 재기, 이유식, 아침 8시 브리핑·밤 9시 하루 정리', al.on, 'on'),
      h('a', { class: 'btn small block', href: '#reminders', style: { margin: '2px 0 10px' } }, '수유·약·이유식 알림 시간 정하기'),
      toggle('밤에도 알려 주기', '밤 10시~아침 7시에도 수유·체온 알림을 받아요 (24시간)', al.night, 'night'),
      h('div', { class: 'row', style: { gap: '8px', marginTop: '10px', flexWrap: 'wrap' } },
        st.on
          ? h('button', { class: 'btn small', onclick: busy(async () => { await disablePush(); toast('이 휴대폰 알림을 껐어요.'); draw(); }) }, '이 휴대폰 알림 끄기')
          : h('button', { class: 'btn small primary', onclick: busy(async () => { await enablePush(); toast('휴대폰 알림을 켰어요.'); draw(); }) }, '이 휴대폰 알림 켜기'),
        st.on ? h('button', { class: 'btn small', onclick: busy(async () => { const r = await api('/api/push/test', { body: {} }); toast(r.sent ? '시험 알림을 보냈어요.' : '보낼 휴대폰이 없어요. 알림을 다시 켜 주세요.', !r.sent); }) }, '시험 알림 보내기') : null),
      h('p', { class: 'muted', style: { fontSize: '12.5px', margin: '8px 2px 0' } },
        !st.supported ? (st.ios ? '아이폰은 Safari 공유 버튼 → ‘홈 화면에 추가’로 설치하면 알림을 받을 수 있어요.' : '이 브라우저는 휴대폰 알림을 지원하지 않아요.')
          : st.permission === 'denied' ? '브라우저에서 알림이 막혀 있어요. 휴대폰 설정에서 이 사이트의 알림을 허용해 주세요.'
            : st.on ? '이 휴대폰으로 알림이 와요. 앱을 닫아도 받아요.' : '앱 안 알림(종 모양)은 늘 쌓여요. 휴대폰 알림은 휴대폰마다 켜 주세요.'));
  };
  draw().catch((e) => clear(box).append(h('p', { class: 'muted' }, e.message)));
  return box;
}
