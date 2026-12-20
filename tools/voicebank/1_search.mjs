// 아기 목소리 은행 1단계: Freesound에서 CC0(저작권 포기) 아기 옹알이·웃음 녹음 후보를 찾는다.
// 키가 필요 없는 공개 검색 화면을 몇 번만 읽는다 (쿼리마다 1.5초 쉼). 결과: <out>.json
import fs from 'node:fs';
const OUT = process.argv[2] || 'candidates.json';
const Q = {
  babble: ['baby babble', 'baby babbling', 'baby gibberish', 'baby talking', 'toddler babble', 'baby talk'],
  coo: ['baby coo', 'baby cooing', 'infant vocal'],
  laugh: ['baby laugh', 'baby giggle', 'baby laughing'],
  word: ['baby mama', 'baby says', 'toddler words'],
};
const NEED = /bab(y|ies)|infant|toddler|child|kid|newborn|girl|boy/i;
const BAD = /cry|crying|scream|tantrum|synth|robot|imitat|adult|man\b|woman|music|loop|remix|processed|pitch|reverse|doll|toy|horror|creepy|scary|ghost|monster|cat|dog|animal|fx\b|effect|cartoon/i;
const attr = (blk, k) => (blk.match(new RegExp(`data-${k}="([^"]*)"`)) || [])[1];
const res = {};
for (const [cat, qs] of Object.entries(Q)) {
  const seen = new Map();
  for (const q of qs) {
    for (const page of [1, 2]) {
      const url = `https://freesound.org/search/?q=${encodeURIComponent(q)}&f=${encodeURIComponent('license:"Creative Commons 0"')}&page=${page}`;
      const html = await (await fetch(url, { headers: { 'user-agent': 'Mozilla/5.0 (voicebank builder)' } })).text();
      for (const blk of html.split('class="bw-player"').slice(1)) {
        const id = attr(blk, 'sound-id'), title = attr(blk, 'title') || '', dur = Number(attr(blk, 'duration'));
        if (!id || seen.has(id) || !NEED.test(title + ' ' + q) || BAD.test(title) || !(dur >= 0.5 && dur <= 60)) continue;
        seen.set(id, { id, title, user: attr(blk, 'username'), dur, mp3: (attr(blk, 'mp3') || '').replace('-lq.mp3', '-hq.mp3'), q });
      }
      await new Promise((r) => setTimeout(r, 1500));
    }
  }
  res[cat] = [...seen.values()];
  console.log(cat, res[cat].length, '|', res[cat].slice(0, 12).map((s) => `${s.id}:${s.title.slice(0, 26)}(${s.dur}s)`).join('; '));
}
fs.writeFileSync(OUT, JSON.stringify(res, null, 1));
