-- BabyPick v1 schema (Cloudflare D1 / SQLite). Times are epoch milliseconds (UTC) unless the column says otherwise.

-- AUTH ---------------------------------------------------------------------
CREATE TABLE users (
  id TEXT PRIMARY KEY,
  email TEXT UNIQUE,
  name TEXT NOT NULL DEFAULT '',
  pw_hash TEXT,
  provider TEXT NOT NULL DEFAULT 'email',          -- email | google | kakao | apple | hub
  provider_id TEXT,
  role TEXT NOT NULL DEFAULT 'user',               -- user | admin
  status TEXT NOT NULL DEFAULT 'active',           -- active | suspended
  google_refresh_enc TEXT,                         -- AES-256-GCM
  google_email TEXT,
  google_scopes TEXT,
  google_calendar_id TEXT,
  google_sync_token TEXT,
  nb_code TEXT, nb_name TEXT, lat REAL, lng REAL,
  radius_km INTEGER NOT NULL DEFAULT 4,
  nb_verified_at INTEGER,
  manner REAL NOT NULL DEFAULT 36.5,
  current_family_id TEXT,
  current_baby_id TEXT,
  consent_at INTEGER,                              -- 의료 면책·개인정보 동의
  token_version INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL,
  last_seen_at INTEGER
);
CREATE UNIQUE INDEX users_provider ON users(provider, provider_id) WHERE provider_id IS NOT NULL;

CREATE TABLE families (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  owner_id TEXT NOT NULL,
  forward_token TEXT UNIQUE,                       -- 전용 포워딩 메일 주소 토큰
  partner_code TEXT,
  created_at INTEGER NOT NULL
);

CREATE TABLE family_members (
  family_id TEXT NOT NULL,
  user_id TEXT NOT NULL,
  role TEXT NOT NULL,                              -- ADMIN | PARENT | HELPER
  label TEXT,                                      -- 엄마, 아빠, 할머니, 산후도우미 ...
  status TEXT NOT NULL DEFAULT 'active',           -- active | revoked
  joined_at INTEGER NOT NULL,
  PRIMARY KEY (family_id, user_id)
);
CREATE INDEX fm_user ON family_members(user_id);

CREATE TABLE invites (
  code TEXT PRIMARY KEY,
  family_id TEXT NOT NULL,
  role TEXT NOT NULL,
  label TEXT,
  created_by TEXT NOT NULL,
  expires_at INTEGER NOT NULL,
  used_by TEXT, used_at INTEGER
);

CREATE TABLE babies (
  id TEXT PRIMARY KEY,
  family_id TEXT NOT NULL,
  name TEXT NOT NULL,
  birth_date TEXT,                                 -- YYYY-MM-DD (KST)
  due_date TEXT,                                   -- 출산예정일 (이른둥이 교정 / 출생 전)
  gender TEXT,                                     -- M | F
  birth_weight_g INTEGER,
  premature INTEGER NOT NULL DEFAULT 0,
  allergies TEXT NOT NULL DEFAULT '[]',            -- JSON array
  archived INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL
);
CREATE INDEX babies_family ON babies(family_id);

-- CARE ---------------------------------------------------------------------
CREATE TABLE care_logs (
  id TEXT PRIMARY KEY,
  baby_id TEXT NOT NULL,
  family_id TEXT NOT NULL,
  recorded_by TEXT NOT NULL,
  category TEXT NOT NULL,                          -- FEEDING | DIAPER | SLEEP | BABY_FOOD | GROWTH | TEMP | MED | PUMP | BATH | NOTE
  value_json TEXT NOT NULL DEFAULT '{}',
  source TEXT NOT NULL DEFAULT 'MANUAL',           -- PHOTO | VOICE | MANUAL | CHAT | OFFLINE
  image_id TEXT,
  client_id TEXT,                                  -- 오프라인 기록 중복 방지
  logged_at INTEGER NOT NULL,
  end_at INTEGER,
  created_at INTEGER NOT NULL,
  updated_at INTEGER,
  deleted_at INTEGER
);
CREATE INDEX care_baby_time ON care_logs(baby_id, logged_at);
CREATE UNIQUE INDEX care_client ON care_logs(baby_id, client_id) WHERE client_id IS NOT NULL;

CREATE TABLE foods (
  baby_id TEXT NOT NULL,
  ingredient TEXT NOT NULL,
  first_at INTEGER NOT NULL,
  last_at INTEGER NOT NULL,
  times INTEGER NOT NULL DEFAULT 1,
  status TEXT NOT NULL DEFAULT 'testing',          -- testing | ok | suspect | allergy
  reactions TEXT NOT NULL DEFAULT '[]',
  PRIMARY KEY (baby_id, ingredient)
);

CREATE TABLE schedules (
  id TEXT PRIMARY KEY,
  baby_id TEXT,
  family_id TEXT NOT NULL,
  title TEXT NOT NULL,
  type TEXT NOT NULL,                              -- VACCINE | CHECKUP | POSTPARTUM | HOSPITAL | MARKET | CUSTOM
  code TEXT,                                       -- 국가예방접종/검진 차수 코드 (예: DTaP-2)
  start_at INTEGER NOT NULL,
  end_at INTEGER,
  window_end INTEGER,                              -- 권장 기간 끝
  all_day INTEGER NOT NULL DEFAULT 1,
  location TEXT,
  prep TEXT,
  note TEXT,
  uncertain INTEGER NOT NULL DEFAULT 0,            -- OCR 날짜 불명확
  google_event_id TEXT,
  is_completed INTEGER NOT NULL DEFAULT 0,
  completed_at INTEGER,
  detail TEXT NOT NULL DEFAULT '{}',               -- 접종 부위, 발열 반응 등
  alert_offsets TEXT NOT NULL DEFAULT '[-10080,-1440,0]',  -- 분 단위, 0 = 당일 09:00
  source TEXT NOT NULL DEFAULT 'AUTO',             -- AUTO | MANUAL | OCR | GMAIL | GOOGLE | CHAT
  created_by TEXT,
  created_at INTEGER NOT NULL,
  updated_at INTEGER,
  deleted INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX sched_family_time ON schedules(family_id, start_at);
CREATE INDEX sched_baby_code ON schedules(baby_id, code);
CREATE INDEX sched_google ON schedules(google_event_id);

CREATE TABLE supplies (
  id TEXT PRIMARY KEY,
  family_id TEXT NOT NULL,
  name TEXT NOT NULL,
  quantity REAL NOT NULL,
  unit TEXT NOT NULL DEFAULT '개',
  daily_use REAL NOT NULL DEFAULT 0,
  bought_at INTEGER NOT NULL,
  runout_at INTEGER,
  source TEXT NOT NULL DEFAULT 'MANUAL',
  created_at INTEGER NOT NULL
);

-- AI CORE --------------------------------------------------------------------
CREATE TABLE chat_sessions (
  id TEXT PRIMARY KEY,
  family_id TEXT NOT NULL,
  baby_id TEXT,
  user_id TEXT NOT NULL,
  title TEXT,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);
CREATE INDEX chat_user ON chat_sessions(user_id, updated_at);

CREATE TABLE chat_messages (
  id TEXT PRIMARY KEY,
  session_id TEXT NOT NULL,
  role TEXT NOT NULL,                              -- user | assistant
  content TEXT NOT NULL,
  audio_id TEXT,
  image_id TEXT,
  intent TEXT,                                     -- LOG | SCHEDULE | SYMPTOM | QUESTION | LOCAL | REPORT
  extracted_action_json TEXT,
  is_red_flag INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL
);
CREATE INDEX chatmsg_session ON chat_messages(session_id, created_at);

CREATE TABLE media (
  id TEXT PRIMARY KEY,
  owner_id TEXT NOT NULL,
  scope TEXT NOT NULL,                             -- family:<id> | public | chat:<id>
  kind TEXT NOT NULL DEFAULT 'photo',              -- photo | health | audio | market
  mime TEXT NOT NULL,
  size INTEGER NOT NULL,
  data TEXT NOT NULL,                              -- base64(nonce || AES-256-GCM ciphertext)
  created_at INTEGER NOT NULL
);

CREATE TABLE reports (
  id TEXT PRIMARY KEY,
  family_id TEXT NOT NULL,
  baby_id TEXT NOT NULL,
  created_by TEXT NOT NULL,
  days INTEGER NOT NULL,
  data_json TEXT NOT NULL,
  token TEXT UNIQUE,
  pw_hash TEXT,
  expires_at INTEGER,
  sent_to TEXT, sent_at INTEGER,
  created_at INTEGER NOT NULL
);

CREATE TABLE kb_docs (
  id TEXT PRIMARY KEY,
  title TEXT NOT NULL,
  source TEXT NOT NULL,                            -- 대한소아청소년과학회 / 질병관리청 ...
  version INTEGER NOT NULL DEFAULT 1,
  active INTEGER NOT NULL DEFAULT 1,
  chunks INTEGER NOT NULL DEFAULT 0,
  created_by TEXT,
  created_at INTEGER NOT NULL
);
CREATE TABLE kb_chunks (
  id TEXT PRIMARY KEY,
  doc_id TEXT NOT NULL,
  idx INTEGER NOT NULL,
  text TEXT NOT NULL,
  embedding TEXT                                   -- JSON float array (bge-m3), NULL = keyword-only
);
CREATE INDEX kb_chunks_doc ON kb_chunks(doc_id);

CREATE TABLE rulesets (
  kind TEXT PRIMARY KEY,                           -- redflag | market_banned | community_block
  version INTEGER NOT NULL,
  json TEXT NOT NULL,
  updated_by TEXT,
  updated_at INTEGER NOT NULL
);
CREATE TABLE ruleset_history (
  kind TEXT NOT NULL, version INTEGER NOT NULL, json TEXT NOT NULL, updated_by TEXT, updated_at INTEGER NOT NULL,
  PRIMARY KEY (kind, version)
);

CREATE TABLE ai_usage (
  day TEXT NOT NULL,                               -- YYYY-MM-DD (KST)
  kind TEXT NOT NULL,                              -- llm | vision | stt | tts | embed
  model TEXT NOT NULL,
  calls INTEGER NOT NULL DEFAULT 0,
  errors INTEGER NOT NULL DEFAULT 0,
  tokens_in INTEGER NOT NULL DEFAULT 0,
  tokens_out INTEGER NOT NULL DEFAULT 0,
  ms_total INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (day, kind, model)
);
CREATE TABLE ai_quality (
  day TEXT NOT NULL,
  kind TEXT NOT NULL,                              -- bottle | ocr | market_draft | redflag
  shown INTEGER NOT NULL DEFAULT 0,
  corrected INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (day, kind)
);

-- MARKET ---------------------------------------------------------------------
CREATE TABLE market_items (
  id TEXT PRIMARY KEY,
  seller_id TEXT NOT NULL,
  nb_code TEXT, nb_name TEXT, lat REAL, lng REAL,
  title TEXT NOT NULL,
  description TEXT NOT NULL DEFAULT '',
  price INTEGER NOT NULL DEFAULT 0,
  category TEXT NOT NULL DEFAULT '기타',
  brand TEXT, model TEXT, condition TEXT,
  target_month_min INTEGER, target_month_max INTEGER,
  is_free INTEGER NOT NULL DEFAULT 0,
  door_pickup INTEGER NOT NULL DEFAULT 0,
  status TEXT NOT NULL DEFAULT 'OPEN',             -- OPEN | RESERVED | SOLD | HIDDEN
  image_ids TEXT NOT NULL DEFAULT '[]',
  ai_generated_meta TEXT,
  blocked INTEGER NOT NULL DEFAULT 0,
  block_reason TEXT,
  views INTEGER NOT NULL DEFAULT 0,
  likes INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL,
  updated_at INTEGER
);
CREATE INDEX market_geo ON market_items(status, lat, lng);
CREATE TABLE market_chats (
  id TEXT PRIMARY KEY,
  item_id TEXT NOT NULL,
  buyer_id TEXT NOT NULL,
  seller_id TEXT NOT NULL,
  appointment_at INTEGER, appointment_place TEXT,
  last_message TEXT, last_at INTEGER,
  created_at INTEGER NOT NULL,
  UNIQUE (item_id, buyer_id)
);
CREATE TABLE market_messages (
  id TEXT PRIMARY KEY,
  chat_id TEXT NOT NULL,
  sender_id TEXT NOT NULL,
  body TEXT NOT NULL,
  created_at INTEGER NOT NULL
);
CREATE INDEX mm_chat ON market_messages(chat_id, created_at);
CREATE TABLE market_reviews (
  id TEXT PRIMARY KEY,
  item_id TEXT NOT NULL,
  from_id TEXT NOT NULL,
  to_id TEXT NOT NULL,
  score INTEGER NOT NULL,                          -- -1 별로 | 1 좋아요 | 2 최고
  tags TEXT NOT NULL DEFAULT '[]',
  comment TEXT,
  created_at INTEGER NOT NULL,
  UNIQUE (item_id, from_id)
);
CREATE TABLE market_likes (item_id TEXT NOT NULL, user_id TEXT NOT NULL, PRIMARY KEY (item_id, user_id));
CREATE TABLE keyword_alerts (user_id TEXT NOT NULL, keyword TEXT NOT NULL, created_at INTEGER NOT NULL, PRIMARY KEY (user_id, keyword));
CREATE TABLE user_blocks (user_id TEXT NOT NULL, blocked_id TEXT NOT NULL, created_at INTEGER NOT NULL, PRIMARY KEY (user_id, blocked_id));

-- LOCAL ----------------------------------------------------------------------
CREATE TABLE places (
  id TEXT PRIMARY KEY,                             -- HIRA 암호화 요양기호 또는 admin:<uuid>
  kind TEXT NOT NULL,                              -- hospital | pharmacy
  name TEXT NOT NULL,
  addr TEXT, tel TEXT,
  lat REAL NOT NULL, lng REAL NOT NULL,
  is_pediatric INTEGER NOT NULL DEFAULT 0,
  is_moonlight INTEGER NOT NULL DEFAULT 0,         -- 달빛어린이병원
  is_night INTEGER NOT NULL DEFAULT 0,             -- 야간·휴일 진료
  checkup INTEGER NOT NULL DEFAULT 0,              -- 영유아검진 기관
  hours TEXT,                                      -- JSON {mon:[open,close],...}
  source TEXT NOT NULL DEFAULT 'hira',
  updated_at INTEGER NOT NULL
);
CREATE INDEX places_geo ON places(kind, lat, lng);
CREATE TABLE place_tags (
  place_id TEXT NOT NULL, user_id TEXT NOT NULL, tag TEXT NOT NULL, created_at INTEGER NOT NULL,
  PRIMARY KEY (place_id, user_id, tag)
);
CREATE TABLE hospital_reports (
  id TEXT PRIMARY KEY,
  hira_hospital_id TEXT NOT NULL,
  user_id TEXT NOT NULL,
  kind TEXT NOT NULL,                              -- wait | stock
  wait_count INTEGER, wait_minutes INTEGER,
  stock_json TEXT,
  is_onsite_verified INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL
);
CREATE INDEX hr_place ON hospital_reports(hira_hospital_id, created_at);

CREATE TABLE posts (
  id TEXT PRIMARY KEY,
  author_id TEXT NOT NULL,
  board TEXT NOT NULL,                             -- group | local
  group_key TEXT,                                  -- 시군구|YYYY-MM
  nb_code TEXT, nb_name TEXT,
  category TEXT NOT NULL DEFAULT '자유',
  title TEXT NOT NULL,
  body TEXT NOT NULL,
  image_ids TEXT NOT NULL DEFAULT '[]',
  likes INTEGER NOT NULL DEFAULT 0,
  comments INTEGER NOT NULL DEFAULT 0,
  reports INTEGER NOT NULL DEFAULT 0,
  status TEXT NOT NULL DEFAULT 'visible',          -- visible | held | blinded | deleted
  created_at INTEGER NOT NULL
);
CREATE INDEX posts_board ON posts(board, group_key, created_at);
CREATE INDEX posts_nb ON posts(board, nb_code, created_at);
CREATE TABLE comments (
  id TEXT PRIMARY KEY,
  post_id TEXT NOT NULL,
  author_id TEXT NOT NULL,
  body TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'visible',
  created_at INTEGER NOT NULL
);
CREATE INDEX comments_post ON comments(post_id, created_at);
CREATE TABLE post_likes (post_id TEXT NOT NULL, user_id TEXT NOT NULL, PRIMARY KEY (post_id, user_id));
CREATE TABLE bookmarks (post_id TEXT NOT NULL, user_id TEXT NOT NULL, created_at INTEGER NOT NULL, PRIMARY KEY (post_id, user_id));

CREATE TABLE mod_reports (
  id TEXT PRIMARY KEY,
  target_type TEXT NOT NULL,                       -- post | comment | market | user | chat
  target_id TEXT NOT NULL,
  reporter_id TEXT,
  reason TEXT NOT NULL,
  auto INTEGER NOT NULL DEFAULT 0,                 -- 1 = 자동 차단 로그
  status TEXT NOT NULL DEFAULT 'open',             -- open | resolved | dismissed
  resolved_by TEXT, resolved_at INTEGER,
  created_at INTEGER NOT NULL
);
CREATE INDEX modr_status ON mod_reports(status, created_at);

-- OPS ------------------------------------------------------------------------
CREATE TABLE notifications (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL,
  kind TEXT NOT NULL,
  title TEXT NOT NULL,
  body TEXT,
  link TEXT,
  dedupe_key TEXT UNIQUE,
  read_at INTEGER,
  created_at INTEGER NOT NULL
);
CREATE INDEX notif_user ON notifications(user_id, created_at);

CREATE TABLE partners (
  code TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  kind TEXT NOT NULL,                              -- postpartum | commerce | hospital
  region TEXT,
  link TEXT,
  active INTEGER NOT NULL DEFAULT 1,
  uses INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL
);
CREATE TABLE banners (
  id TEXT PRIMARY KEY,
  title TEXT NOT NULL,
  body TEXT,
  link TEXT,
  region TEXT,                                     -- 시군구 접두사, NULL = 전국
  placement TEXT NOT NULL DEFAULT 'home',          -- home | market | local
  active INTEGER NOT NULL DEFAULT 1,
  starts_at INTEGER, ends_at INTEGER,
  views INTEGER NOT NULL DEFAULT 0,
  clicks INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL
);
CREATE TABLE gmail_seen (user_id TEXT NOT NULL, msg_id TEXT NOT NULL, created_at INTEGER NOT NULL, PRIMARY KEY (user_id, msg_id));
CREATE TABLE audit_log (
  id TEXT PRIMARY KEY, actor_id TEXT, action TEXT NOT NULL, target TEXT, detail TEXT, created_at INTEGER NOT NULL
);
CREATE TABLE rate_limits (key TEXT PRIMARY KEY, count INTEGER NOT NULL, reset_at INTEGER NOT NULL);
CREATE TABLE kv (key TEXT PRIMARY KEY, value TEXT NOT NULL, updated_at INTEGER NOT NULL);
