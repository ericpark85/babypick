// Growth percentiles chart, weaning / allergy 3-day tests, doctor reports.
import { S, api, h, clear, toast, fail, busy, field, sheet, seg, md, hm, kstDate, kstMs, confirmSheet } from './core.js';
import { needBaby } from './main.js';

const KINDS = { weight: ['몸무게', 'kg', 'weight_kg'], height: ['키', 'cm', 'height_cm'], head: ['머리둘레', 'cm', 'head_cm'] };

// percentile → words a tired parent reads at a glance
const peer = (p) => p >= 85 ? '또래보다 큰 편' : p <= 15 ? '또래보다 작은 편' : '또래와 비슷'; 

export async function growth(el) {
  if (needBaby(el)) return;
  const r = await api(`/api/growth?baby_id=${S.baby.id}`);
  const st = { kind: 'weight' };
  const chartBox = h('div', { class: 'card', style: { padding: '10px' } });
  const draw = () => {
    clear(chartBox);
    if (!r.curves) { chartBox.append(h('p', { class: 'muted' }, '아기 성별을 등록하면 또래와 비교한 성장 곡선을 볼 수 있어요. ', h('a', { href: `#more/babies/${S.baby.id}` }, '아기 정보 수정'))); return; }
    chartBox.append(chart(r.curves[st.kind], r.points, st.kind));
  };
  draw();
  el.append(h('a', { class: 'btn small', href: '#today' }, '← 오늘'),
    h('h3', { style: { margin: '12px 0 8px' } }, `${S.baby.name} 키·몸무게`),
    h('div', { style: { marginBottom: '10px' } }, seg(Object.entries(KINDS).map(([k, v]) => [k, v[0]]), 'weight', (v) => { st.kind = v; draw(); })),
    chartBox,
    r.comment ? h('div', { class: 'notice info', style: { marginTop: '10px' } }, r.comment) : null,
    h('p', { class: 'muted', style: { fontSize: '12px', marginTop: '6px' } }, r.source, S.baby.premature ? ' · 이른둥이는 교정 연령 기준으로 계산해요.' : ''),
    h('div', { class: 'sec-h' }, h('h3', null, '측정 기록')),
    r.points.length ? h('div', { class: 'list' }, ...[...r.points].reverse().map((p) => h('div', { class: 'li' },
      h('div', { class: 'x' }, h('b', null, p.date), h('small', { class: 'muted' }, Object.entries(KINDS).filter(([k, v]) => p.value[v[2]] != null).map(([k, v]) => `${v[0]} ${p.value[v[2]]}${v[1]}${p.pct?.[k] != null ? ` (${peer(p.pct[k])})` : ''}`).join(' · ')))))) :
      h('div', { class: 'list' }, h('div', { class: 'empty' }, '오늘 화면의 "키·몸무게" 버튼으로 키·몸무게를 기록해 보세요.')));
}

// read a colour token, so the chart follows night mode
const cv = (n) => getComputedStyle(document.documentElement).getPropertyValue(n).trim();

function chart(curves, points, kind) {
  const [label, unit, key] = KINDS[kind];
  const W = 340, H = 240, L = 34, B = 24, T = 8, R = 26;
  const all = Object.values(curves).flat();
  const pts = points.filter((p) => p.value[key] != null && p.pct?.age_days != null).map((p) => [p.pct.age_days / 30.4375, p.value[key]]);
  const maxM = Math.max(6, Math.min(24, Math.ceil(Math.max(0, ...pts.map((p) => p[0])) + 3)));
  const inRange = all.filter(([m]) => m <= maxM);
  let lo = Math.min(...inRange.map((x) => x[1]), ...pts.map((p) => p[1])), hi = Math.max(...inRange.map((x) => x[1]), ...pts.map((p) => p[1]));
  const pad = (hi - lo) * 0.06; lo -= pad; hi += pad;
  const x = (m) => L + (m / maxM) * (W - L - R), y = (v) => T + (1 - (v - lo) / (hi - lo)) * (H - T - B);
  const ns = 'http://www.w3.org/2000/svg';
  const svg = document.createElementNS(ns, 'svg');
  svg.setAttribute('viewBox', `0 0 ${W} ${H}`); svg.setAttribute('class', 'chart'); svg.setAttribute('role', 'img'); svg.setAttribute('aria-label', `${label} 성장 곡선`);
  const el = (t, a, txt) => { const e = document.createElementNS(ns, t); for (const k in a) e.setAttribute(k, a[k]); if (txt != null) e.textContent = txt; svg.append(e); return e; };
  const step = maxM <= 12 ? 2 : 3;
  for (let m = 0; m <= maxM; m += step) { el('line', { x1: x(m), x2: x(m), y1: T, y2: H - B, stroke: cv('--line-2') }); el('text', { x: x(m), y: H - 8, 'text-anchor': 'middle' }, `${m}`); }
  const ticks = 5;
  for (let i = 0; i <= ticks; i++) { const v = lo + ((hi - lo) * i) / ticks; el('line', { x1: L, x2: W - R, y1: y(v), y2: y(v), stroke: cv('--line-2') }); el('text', { x: L - 4, y: y(v) + 3, 'text-anchor': 'end' }, v.toFixed(kind === 'weight' ? 1 : 0)); }
  el('text', { x: W - R, y: H - 8, 'text-anchor': 'end' }, '개월');
  const c1 = cv('--chart-1'), c2 = cv('--chart-2');
  const tone = { '3': c1, '10': c1, '25': c2, '50': cv('--ink-3'), '75': c2, '90': c1, '97': c1 };
  for (const [p, line] of Object.entries(curves)) {
    const seg2 = line.filter(([m]) => m <= maxM);
    el('polyline', { points: seg2.map(([m, v]) => `${x(m)},${y(v)}`).join(' '), fill: 'none', stroke: tone[p] || c1, 'stroke-width': p === '50' ? 1.6 : 1, 'stroke-dasharray': p === '50' ? '' : '3 3' });
    const last = seg2[seg2.length - 1];
    if (last) el('text', { x: x(last[0]) + 3, y: y(last[1]) + 3 }, p);
  }
  if (pts.length) {
    el('polyline', { points: pts.map(([m, v]) => `${x(m)},${y(v)}`).join(' '), fill: 'none', stroke: cv('--brand'), 'stroke-width': 2.5, 'stroke-linecap': 'round', 'stroke-linejoin': 'round' });
    pts.forEach(([m, v]) => el('circle', { cx: x(m), cy: y(v), r: 4.5, fill: cv('--paper'), stroke: cv('--brand'), 'stroke-width': 2.5 }));
  }
  el('text', { x: L, y: T + 10 }, `${label} (${unit})`);
  return svg;
}

export async function foods(el) {
  if (needBaby(el)) return;
  const load = async () => {
    const r = await api(`/api/foods?baby_id=${S.baby.id}`);
    const box = h('div');
    const statusChip = (f) => ({ testing: h('span', { class: 'chip warn' }, '3일 관찰 중'), ok: h('span', { class: 'chip sage' }, '통과'), suspect: h('span', { class: 'chip red' }, '반응 의심'), allergy: h('span', { class: 'chip red' }, '알레르기') }[f.status] || h('span', { class: 'chip' }, f.status));
    box.append(
      h('div', { class: 'card' }, h('b', null, `${r.months}개월 · 이유식 ${r.stage}`), h('p', { class: 'ink2', style: { margin: '6px 0 0' } }, r.guide)),
      r.testing_note ? h('div', { class: 'notice warn', style: { marginTop: '10px' } }, r.testing_note) : null,
      r.allergy.length ? h('div', { class: 'notice red', style: { marginTop: '10px' } }, `주의 재료: ${r.allergy.join(', ')} — 다시 먹이기 전에 소아과와 상의하세요.`) : null,
      r.next_new.length ? [h('div', { class: 'sec-h' }, h('h3', null, '다음에 시도해 볼 재료')), h('div', { class: 'row wrap' }, ...r.next_new.map((x) => h('span', { class: 'chip brand' }, x)))] : null,
      r.menu.length ? [h('div', { class: 'sec-h' }, h('h3', null, '이 시기 메뉴 예시')), h('div', { class: 'row wrap' }, ...r.menu.map((x) => h('span', { class: 'chip' }, x)))] : null,
      h('div', { class: 'sec-h' }, h('h3', null, `먹어 본 재료 ${r.foods.length}`)),
      r.foods.length ? h('div', { class: 'list' }, ...r.foods.map((f) => h('div', { class: 'li' },
        h('div', { class: 'x' }, h('b', null, f.ingredient), h('small', { class: 'muted' }, `처음 ${md(f.first_at)}${(f.reactions || []).length ? ' · 반응: ' + f.reactions.map((x) => x.text || x).join(', ') : ''}`)),
        statusChip(f),
        h('button', { class: 'btn small ghost', onclick: () => reactSheet(f, load) }, '반응')))) :
        h('div', { class: 'list' }, h('div', { class: 'empty' }, '이유식을 기록하면 새 재료마다 3일 관찰을 도와드려요.')));
    clear(el).append(h('a', { class: 'btn small', href: '#today' }, '← 오늘'), h('h3', { style: { margin: '12px 0 8px' } }, '이유식 · 알레르기'), box);
  };
  await load();
}

function reactSheet(f, reload) {
  const t = h('input', { type: 'text', placeholder: '예: 입 주변 붉은 발진, 구토' });
  sheet(`${f.ingredient} 반응`, (close) => h('div', null, field('어떤 반응이었나요?', t),
    h('p', { class: 'muted', style: { fontSize: '13px' } }, '두드러기가 온몸에 퍼지거나, 입술·얼굴이 붓거나, 숨쉬기 힘들어하면 바로 119에 연락하세요.'),
    h('div', { class: 'actions' },
      f.status !== 'ok' ? h('button', { class: 'btn', onclick: busy(async () => { await api('/api/foods/reaction', { body: { baby_id: S.baby.id, ingredient: f.ingredient, action: 'clear' } }); close(); toast('괜찮은 재료로 표시했어요.'); reload(); }) }, '괜찮았어요') : null,
      h('button', { class: 'btn', onclick: busy(async () => { await api('/api/foods/reaction', { body: { baby_id: S.baby.id, ingredient: f.ingredient, reaction: t.value.trim() || '이상 반응', action: 'suspect' } }); close(); toast('반응 의심으로 기록했어요.'); reload(); }) }, '의심돼요'),
      h('button', { class: 'btn danger', onclick: busy(async () => { await api('/api/foods/reaction', { body: { baby_id: S.baby.id, ingredient: f.ingredient, reaction: t.value.trim() || '알레르기 진단', action: 'confirm' } }); close(); toast('알레르기로 등록했어요. 아기 프로필에도 반영돼요.'); reload(); }) }, '진단받았어요'))));
}

export async function reports(el) {
  if (needBaby(el)) return;
  if (S.me.family_role === 'HELPER') { el.append(h('div', { class: 'notice warn' }, '도우미 권한으로는 병원 기록지를 볼 수 없어요.')); return; }
  const load = async () => {
    const r = await api('/api/reports');
    clear(el).append(h('a', { class: 'btn small', href: '#today' }, '← 오늘'),
      h('h3', { style: { margin: '12px 0 4px' } }, '병원 기록지'),
      h('p', { class: 'muted' }, '최근 기록(수유·체온·약·응가 사진·궁금한 점)을 의사 선생님께 보여 줄 한 장으로 정리해요.'),
      h('div', { class: 'row', style: { marginBottom: '12px' } }, ...[3, 7, 14].map((d) => h('button', { class: 'btn' + (d === 7 ? ' primary' : ''), onclick: busy(async () => { const x = await api('/api/reports', { body: { baby_id: S.baby.id, days: d } }); location.href = '/report/#' + x.id; }) }, `최근 ${d}일`))),
      r.reports.length ? h('div', { class: 'list' }, ...r.reports.map((x) => h('div', { class: 'li' },
        h('div', { class: 'x' }, h('b', null, `${x.baby_name} · 최근 ${x.days}일`), h('small', { class: 'muted' }, `${md(x.created_at)} ${hm(x.created_at)}${x.expires_at && x.expires_at > Date.now() ? ' · 공유 중' : ''}${x.sent_to ? ' · 메일 전송됨' : ''}`)),
        h('a', { class: 'btn small', href: '/report/#' + x.id }, '열기'),
        h('button', { class: 'btn small', onclick: () => shareSheet(x.id) }, '공유')))) : h('div', { class: 'list' }, h('div', { class: 'empty' }, '아직 만든 기록지가 없어요.')));
  };
  await load();
}

export function shareSheet(id) {
  const pw = h('input', { type: 'text', inputmode: 'numeric', placeholder: '선택 (숫자 4자리 이상)', maxlength: 12 });
  const to = h('input', { type: 'email', placeholder: '병원 이메일 (선택)' });
  const out = h('div');
  sheet('기록지 공유', (close) => h('div', null,
    h('p', { class: 'muted' }, '링크는 24시간 뒤 자동으로 만료돼요. 비밀번호를 걸면 링크를 받은 사람도 비밀번호를 알아야 열 수 있어요.'),
    field('비밀번호', pw), out,
    h('div', { class: 'actions' },
      h('button', { class: 'btn', onclick: busy(async () => { await api(`/api/reports/${id}/share`, { body: { revoke: true } }); clear(out); toast('공유를 중지했어요.'); }) }, '공유 중지'),
      h('button', { class: 'btn primary', onclick: busy(async () => {
        const r = await api(`/api/reports/${id}/share`, { body: { password: pw.value.trim() || null } });
        clear(out).append(h('div', { class: 'notice sage', style: { marginBottom: '8px', wordBreak: 'break-all' } }, r.url, h('br'), h('small', null, `${md(r.expires_at)} ${hm(r.expires_at)}까지${r.password ? ' · 비밀번호 필요' : ''}`)),
          h('div', { class: 'row' }, h('button', { class: 'btn small', onclick: async () => { try { await navigator.clipboard.writeText(r.url); toast('링크를 복사했어요.'); } catch { toast('길게 눌러 복사해 주세요.'); } } }, '링크 복사'),
            navigator.share ? h('button', { class: 'btn small', onclick: () => navigator.share({ title: '아기 병원 기록지', url: r.url }).catch(() => {}) }, '공유하기') : null));
      }) }, '링크 만들기')),
    S.me?.user?.google_scopes?.includes('gmail.send') ? h('div', { style: { marginTop: '16px' } }, h('hr'), field('Gmail로 보내기', to), h('button', { class: 'btn block', onclick: busy(async () => { await api(`/api/reports/${id}/send`, { body: { to: to.value.trim() } }); toast('메일을 보냈어요.'); }) }, '내 Gmail로 보내기')) : null));
}
