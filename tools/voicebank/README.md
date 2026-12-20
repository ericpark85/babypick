# 아기 목소리 은행 (public/voicebank)

‘아이와 대화하기’가 아이 녹음이 아직 적을 때 섞어 쓰는 실제 아기 소리 조각입니다.
Freesound에서 **CC0(퍼블릭 도메인)** 으로 공개된 아기 옹알이·쿠잉·웃음·“마마/다다” 녹음만 골랐습니다.
(어른이 아기 흉내를 낸 녹음, 문장을 말하는 큰 아이, 효과음은 제외)

```bash
node tools/voicebank/1_search.mjs work/candidates.json                       # 공개 검색 화면에서 CC0 후보 찾기 (API 키 불필요)
node tools/voicebank/2_pick.mjs work/candidates.json work/raw work/picked.json  # 골라 둔 id만 미리듣기 mp3 내려받기
```
3단계(조각 자르기)는 브라우저에서 합니다 (ffmpeg 없이 Web Audio 디코딩): 개발 서버 페이지의 콘솔에서
`3_build.js` 를 실행하고 `buildBabyBank(picked, save)` 를 부르면 `baby.wav`(16kHz 모노)·`baby.json` 이 나옵니다.
결과를 `public/voicebank/` 에 넣고 `credits.html` 의 출처 표를 다시 만드세요. 현재 고른 목록은 `picked.json`.

거르는 기준: 확실한 음높이가 230Hz 아래인 조각(어른 목소리), 너무 작거나 0.14초보다 짧은 조각.
