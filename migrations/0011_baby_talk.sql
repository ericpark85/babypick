-- 아이와 대화하기: a chat between a parent and the child.
--  · parent: typed words, played back in the child's voice (the child's own recorded words where there are
--    some, otherwise babble made from sound pieces: the child's own pieces once there are enough, and real
--    baby recordings (CC0, Freesound) until then).
--  · baby: a recording of the child, written down (Whisper) with a gentle guess at what it means.
-- Learning: a parent's correction of a baby message goes into talk_words (sound -> meaning), and the next
-- time the child makes that sound the meaning comes from there. Every baby recording also becomes a voice
-- clip, and its sound pieces (`units`) feed the child's own babble voice.
CREATE TABLE talk_messages (
  id TEXT PRIMARY KEY,
  family_id TEXT NOT NULL,
  baby_id TEXT NOT NULL,
  who TEXT NOT NULL,                -- parent | baby
  text TEXT NOT NULL DEFAULT '',    -- parent: what was typed; baby: what was heard (or corrected)
  meaning TEXT NOT NULL DEFAULT '', -- baby: what it may mean
  kind TEXT NOT NULL DEFAULT '',    -- baby: word | babble | laugh | cry | quiet
  learned INTEGER NOT NULL DEFAULT 0, -- baby: the meaning came from (or was taught to) talk_words
  clip_id TEXT,                     -- baby: the voice clip of this recording
  voice TEXT NOT NULL DEFAULT '',   -- parent: how it was played, e.g. "own:2,babble:1"
  created_by TEXT,
  created_at INTEGER NOT NULL
);
CREATE INDEX talk_baby ON talk_messages(baby_id, created_at);

CREATE TABLE talk_words (
  id TEXT PRIMARY KEY,
  family_id TEXT NOT NULL,
  baby_id TEXT NOT NULL,
  sound TEXT NOT NULL,              -- letters only (voice::norm), e.g. 맘마
  said TEXT NOT NULL,               -- as the parent wrote it, e.g. 맘마
  meaning TEXT NOT NULL DEFAULT '', -- e.g. 배고파요, 밥 주세요
  heard INTEGER NOT NULL DEFAULT 1, -- times the child said it
  updated_at INTEGER NOT NULL,
  UNIQUE (baby_id, sound)
);

-- the child's own sound pieces in a clip: [[offset_ms, length_ms, pitch_hz], ...]
ALTER TABLE voice_clips ADD COLUMN units TEXT NOT NULL DEFAULT '[]';
