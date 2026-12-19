-- 알림 시간: 수유·약·이유식·잘 준비·기타 reminders per baby, and the AI 베이비시터 자동 맞춤 switch.
CREATE TABLE reminders (
  id TEXT PRIMARY KEY,
  family_id TEXT NOT NULL,
  baby_id TEXT NOT NULL,
  kind TEXT NOT NULL,                 -- feed | med | food | bed | custom
  title TEXT NOT NULL,
  mode TEXT NOT NULL DEFAULT 'times', -- times (clock times) | interval (minutes after the last feeding)
  times_json TEXT NOT NULL DEFAULT '[]',
  interval_min INTEGER,
  lead_min INTEGER NOT NULL DEFAULT 0, -- remind this many minutes early
  until_day TEXT,                     -- YYYY-MM-DD, last day (e.g. end of a medicine course)
  note TEXT,
  enabled INTEGER NOT NULL DEFAULT 1,
  source TEXT NOT NULL DEFAULT 'manual', -- manual | auto (recommended; re-tuned by 자동 맞춤)
  reason TEXT,                        -- why it was recommended
  created_by TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);
CREATE INDEX reminders_baby ON reminders(baby_id);
CREATE INDEX reminders_on ON reminders(enabled);
CREATE TABLE reminder_prefs (
  baby_id TEXT PRIMARY KEY,
  family_id TEXT NOT NULL,
  auto INTEGER NOT NULL DEFAULT 0,
  tuned_at INTEGER,
  updated_by TEXT NOT NULL
);
