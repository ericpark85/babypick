-- 크레딧 영상 length: 5, 8 or 12 seconds (credits follow the length; free videos stay 5 s).
ALTER TABLE studio_jobs ADD COLUMN secs INTEGER NOT NULL DEFAULT 5;
