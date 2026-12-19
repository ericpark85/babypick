-- AI베베 스튜디오: a photo turned into a short moving video by an outside model (Seedance on BytePlus ModelArk).
-- The finished video is copied here (encrypted, in chunks under D1's row limit) so it outlives the provider's link.
CREATE TABLE studio_jobs (
  id TEXT PRIMARY KEY,
  family_id TEXT NOT NULL,
  baby_id TEXT NOT NULL,
  created_by TEXT NOT NULL,
  photo_id TEXT NOT NULL,
  motion TEXT NOT NULL,
  task_id TEXT,
  status TEXT NOT NULL DEFAULT 'running', -- running | done | failed
  error TEXT,
  mime TEXT,
  size INTEGER,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);
CREATE INDEX studio_family ON studio_jobs(family_id, created_at);
CREATE TABLE studio_chunks (
  job_id TEXT NOT NULL,
  idx INTEGER NOT NULL,
  data TEXT NOT NULL,
  PRIMARY KEY (job_id, idx)
);
