-- 아이 목소리: 아이가 말한 소리를 녹음해 받아쓰고, 글자를 입력하면 그 말이 담긴 실제 녹음을 찾아 들려줘요.
CREATE TABLE voice_clips (
  id TEXT PRIMARY KEY,
  family_id TEXT NOT NULL,
  baby_id TEXT NOT NULL,
  media_id TEXT NOT NULL,          -- media(kind='audio'), 가족 범위로 암호화 저장
  text TEXT NOT NULL DEFAULT '',   -- 받아쓴 말 (부모가 고칠 수 있음)
  norm TEXT NOT NULL DEFAULT '',   -- 찾기용: 띄어쓰기·문장부호를 뺀 글자
  heard TEXT NOT NULL DEFAULT '',  -- 처음 받아쓴 그대로
  duration_ms INTEGER,
  plays INTEGER NOT NULL DEFAULT 0,
  created_by TEXT,
  created_at INTEGER NOT NULL
);
CREATE INDEX voice_baby ON voice_clips(baby_id, created_at);
