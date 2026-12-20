-- 1 = the clip carries the video service's own "AI generated" mark (every clip made before this);
-- 0 = no service mark: the app draws "Prototie AI generated" on every copy that leaves it.
ALTER TABLE studio_jobs ADD COLUMN wm INTEGER NOT NULL DEFAULT 1;
