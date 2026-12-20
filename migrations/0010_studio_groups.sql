-- AI 영상 with several photos: each photo is its own Seedance task (one row), and the rows made together share
-- `grp` (in photo order `seq`) so the phone can join them into one video. `tpl` is the template key, or 'prompt'
-- when the parent wrote their own words (kept in `prompt`).
ALTER TABLE studio_jobs ADD COLUMN grp TEXT;
ALTER TABLE studio_jobs ADD COLUMN seq INTEGER NOT NULL DEFAULT 0;
ALTER TABLE studio_jobs ADD COLUMN tpl TEXT;
CREATE INDEX studio_grp ON studio_jobs(grp);
