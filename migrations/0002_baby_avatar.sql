-- Baby picture: a chosen default illustration (a1..a8) or an uploaded photo (media id, family scope).
ALTER TABLE babies ADD COLUMN avatar TEXT;
ALTER TABLE babies ADD COLUMN photo_id TEXT;
