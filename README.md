# 베이비픽 (BabyPick)

신생아~24개월 AI 육아 슈퍼앱. Rust(workers-rs)로 만든 Cloudflare Worker 하나에 PWA 프론트엔드를 함께 배포합니다.

- 서비스: https://babypick.net (앱 `/app/`, 운영 콘솔 `/admin/`). 도메인은 다른 Cloudflare 계정에 있어 `proxy/worker.js` 중계 워커로 연결돼 있어요.
- 운영: (주)프로토타이

## 구성

| 영역 | 구현 |
| --- | --- |
| 서버 | Rust → wasm32, `worker` 0.9 (D1, Durable Object, Workers AI) |
| DB | D1 `babypick-db` (`migrations/`) — 사진·음성도 AES-256-GCM으로 암호화해 D1에 저장 |
| 실시간·스케줄러 | Durable Object `Hub`: 가족·거래 채팅 WebSocket, 알람으로 30분마다 알림 스케줄러 실행 |
| AI | Workers AI (LLM, 비전, Whisper STT, TTS, 임베딩). 하루 호출 상한 `AI_DAILY_CALLS` |
| 프론트엔드 | `public/` 정적 자산. 바닐라 ES 모듈 PWA (오프라인 기록 큐, 서비스 워커) |

### 모듈 (PRD 대응)

- **AUTH** `auth.rs`, `kids.rs` — 이메일·구글·카카오·애플 로그인, JWT(access 15분/refresh 30일), 아기 프로필과 교정 연령, 국가예방접종·영유아검진 자동 일정, 가족 공간과 역할(ADMIN/PARENT/HELPER), 초대 코드, 즉시 접근 해제, 동네 인증(2/4/6km, 30일 재인증)
- **AI-CORE** `chat.rs`, `redflag.rs`, `rag.rs`, `report.rs` — 대화→기록 변환과 확인 카드, 음성, 젖병 사진 ml 판독, 일정표 OCR(불확실 날짜 노란색), 7일 기록+RAG 상담과 면책 고지, 규칙 기반 응급 신호, 진료 리포트(24시간·비밀번호 공유 링크)
- **CARE** `care.rs`, `growth_data.rs` — 바로 기록, 오프라인 동기화, 이유식 3일 알레르기 테스트, 성장 백분위(질병관리청 2017), 접종 D-7/D-1/당일 알림과 재조정
- **G-SYNC** `google.rs` — 구글 전용 캘린더 양방향 동기화, 부부 일정 비는 시간, Gmail 예약 메일 파싱(+메일 전달 주소 대안), gmail.send 리포트 발송(개인정보 가림)
- **MARKET** `market.rs` — 월령·반경 맞춤 피드, AI 판매글 작성, 거래 채팅·약속·후기, 매너 온도·배지, 금지 품목, 신고·차단
- **LOCAL** `local.rs` — 심평원 병원·약국(달빛어린이병원 보완), 대기·재고 제보(2시간, 500m 현장 배지), 동·출생월 커뮤니티, 개인정보 가림, 자동 검수
- **ADMIN** `admin.rs`, `public/admin/` — 대시보드, 신고 큐, RAG 지식베이스, 규칙 버전 관리·롤백, 제휴 코드, 지역 배너, 병원 보완 등록, 공지, 감사 로그. 프로토타이 통합 관리자 SSO(`POST /sso/hub`)

## 개발

필요한 것: Rust(rustup, `wasm32-unknown-unknown` 타깃), Node 20+. C 툴체인 없이 빌드됩니다 (`scripts/build.mjs`가 cargo → wasm-bindgen(WASI로 실행) → ESM shim을 만듭니다).

```bash
npm install
cp .dev.vars.example .dev.vars          # JWT_SECRET, ENC_KEY 등을 채우세요
npx wrangler d1 migrations apply babypick-db --local
npm run dev                              # http://localhost:8800
npm test                                 # Rust 단위 테스트
node tests/smoke.mjs                     # 로컬 서버 대상 API E2E (70개 항목)
```

로컬에서 `AI_OFF=1`이면 AI 없이 규칙 기반 대체 동작(기록 파싱, 일정 인식, 응급 신호)으로 돌아갑니다.

## 배포

```bash
npm run release     # 단위 테스트 → 원격 D1 마이그레이션 → wrangler deploy
```

시크릿은 처음 한 번 `npx wrangler secret put <이름>`으로 넣습니다.

| 이름 | 용도 |
| --- | --- |
| `JWT_SECRET`, `ENC_KEY` | 필수. 토큰 서명, 사진·토큰 암호화 (32바이트 이상 임의 값) |
| `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET` | 구글 로그인·캘린더·Gmail |
| `KAKAO_REST_KEY`, `KAKAO_CLIENT_SECRET` | 카카오 로그인 |
| `APPLE_CLIENT_ID`, `APPLE_TEAM_ID`, `APPLE_KEY_ID`, `APPLE_PRIVATE_KEY` | 애플 로그인 |
| `DATA_GO_KR_KEY` | 공공데이터포털 심평원 병원·약국 API |
| `HUB_SSO_SECRET` | 프로토타이 통합 관리자 SSO |
| `MAIL_INBOUND_SECRET`, `MAIL_FORWARD_DOMAIN` | 예약 메일 전달 주소 (Email Routing → `/api/mail/inbound/:token`) |

관리자 권한은 `ADMIN_EMAILS`(wrangler.jsonc)에 있는 이메일로 가입한 계정에 자동으로 붙습니다.

## 안전 원칙

- AI 답변은 참고 정보이며 진단이 아닙니다. 모든 상담 응답에 면책 고지가 붙고, 약 용량은 안내하지 않습니다.
- 응급 신호는 AI보다 먼저 규칙 엔진이 판정합니다 (관리자 콘솔에서 버전 관리).
- 지식베이스 문서는 전문가 검수를 거친 자료만 활성화하세요.
