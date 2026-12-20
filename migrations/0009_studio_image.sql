-- AI 스튜디오 · AI 이미지: the same job table holds edited photos (kind = 'image'); the result is stored in
-- studio_chunks like a video. `label` is what the family picked (테마 이름, 가족 더하기 · 할머니, 자유 수정);
-- `prompt` keeps the parent's own words for 자유 수정; `ref_ids` the extra photos (people added in).
ALTER TABLE studio_jobs ADD COLUMN kind TEXT NOT NULL DEFAULT 'video';
ALTER TABLE studio_jobs ADD COLUMN label TEXT;
ALTER TABLE studio_jobs ADD COLUMN prompt TEXT;
ALTER TABLE studio_jobs ADD COLUMN ref_ids TEXT;
CREATE INDEX studio_baby_kind ON studio_jobs(baby_id, kind, created_at);
