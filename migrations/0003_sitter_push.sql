-- AI 베이비시터 24시간 알림 + 웹 푸시
ALTER TABLE users ADD COLUMN sitter_alerts INTEGER NOT NULL DEFAULT 1;   -- 할 일 알림 받기
ALTER TABLE users ADD COLUMN sitter_night INTEGER NOT NULL DEFAULT 1;    -- 밤(22~7시)에도 받기
ALTER TABLE notifications ADD COLUMN pushed_at INTEGER;                  -- 휴대폰으로 보낸 시각
CREATE TABLE push_subs (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL,
  endpoint TEXT NOT NULL UNIQUE,
  auth TEXT NOT NULL,
  p256dh TEXT NOT NULL,
  fails INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL,
  last_ok INTEGER
);
CREATE INDEX push_user ON push_subs(user_id);
CREATE INDEX notif_push ON notifications(pushed_at, created_at);
