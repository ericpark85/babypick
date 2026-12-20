-- 영상 링크 공유: a parent opens one AI video to anyone with the link (and SNS previews); they can stop it anytime.
CREATE TABLE IF NOT EXISTS studio_shares (
  token TEXT PRIMARY KEY,
  job_id TEXT NOT NULL,
  family_id TEXT NOT NULL,
  created_by TEXT NOT NULL,
  title TEXT NOT NULL DEFAULT '',
  views INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS studio_shares_job ON studio_shares(job_id);
