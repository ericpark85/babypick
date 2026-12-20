// 2단계: 실제 아기(만 0~2세) 소리만 골라 미리듣기 음원(hq mp3)을 내려받는다.
// 어른이 아기 흉내를 낸 녹음(baby talk-…), 문장을 말하는 큰 아이, 효과음은 뺐다. tag: 소리 종류 / 단어
import fs from 'node:fs';
const [, , CAND, RAW, OUT] = process.argv;
const PICK = {
  // 옹알이
  395198: 'babble', 416676: 'babble', 416682: 'babble', 416701: 'babble', 416659: 'babble', 346662: 'babble',
  640311: 'babble', 683716: 'babble', 394772: 'babble', 514377: 'babble', 170787: 'babble',
  // 갓난아기 쿠잉
  146924: 'coo', 146926: 'coo',
  // 웃음
  461789: 'laugh', 416702: 'laugh', 511364: 'laugh', 260774: 'laugh', 625686: 'laugh', 388407: 'laugh',
  260825: 'laugh', 121103: 'laugh', 458645: 'laugh', 395197: 'laugh', 392891: 'laugh', 449869: 'laugh', 209210: 'laugh',
  // 첫 단어 (엄마·아빠)
  730352: 'mama', 730353: 'mama', 260823: 'dada',
};
const all = new Map(Object.values(JSON.parse(fs.readFileSync(CAND, 'utf8'))).flat().map((s) => [s.id, s]));
fs.mkdirSync(RAW, { recursive: true });
const picked = [];
for (const [id, tag] of Object.entries(PICK)) {
  const s = all.get(id);
  if (!s) { console.log('missing', id); continue; }
  const f = `${RAW}/${id}.mp3`;
  if (!fs.existsSync(f)) {
    const r = await fetch(s.mp3);
    if (!r.ok) { console.log('fail', id, r.status); continue; }
    fs.writeFileSync(f, Buffer.from(await r.arrayBuffer()));
    await new Promise((r) => setTimeout(r, 400));
  }
  picked.push({ ...s, tag, url: `https://freesound.org/people/${s.user}/sounds/${id}/`, license: 'CC0' });
}
fs.writeFileSync(OUT, JSON.stringify(picked, null, 1));
console.log('picked', picked.length, 'bytes', picked.reduce((a, s) => a + fs.statSync(`${RAW}/${s.id}.mp3`).size, 0));
