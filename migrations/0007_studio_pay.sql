-- 크레딧: one wallet per family for every paid feature, charged through PortOne V2.
CREATE TABLE credit_wallets (
  family_id TEXT PRIMARY KEY,
  balance INTEGER NOT NULL DEFAULT 0,
  updated_at INTEGER NOT NULL
);
CREATE TABLE credit_ledger (
  id TEXT PRIMARY KEY,
  family_id TEXT NOT NULL,
  user_id TEXT NOT NULL,
  delta INTEGER NOT NULL,            -- + charge/refund, - use
  balance_after INTEGER NOT NULL,
  kind TEXT NOT NULL,                -- charge | use | refund
  feature TEXT NOT NULL DEFAULT '',  -- e.g. studio_video
  ref TEXT NOT NULL DEFAULT '',      -- payment id or job id
  memo TEXT NOT NULL DEFAULT '',
  created_at INTEGER NOT NULL
);
CREATE INDEX credit_ledger_family ON credit_ledger(family_id, created_at);
CREATE TABLE payments (
  id TEXT PRIMARY KEY,               -- also PortOne's paymentId
  user_id TEXT NOT NULL,
  family_id TEXT NOT NULL,
  kind TEXT NOT NULL,                -- credits
  pack TEXT NOT NULL,
  title TEXT NOT NULL,
  amount_krw INTEGER NOT NULL,
  credits INTEGER NOT NULL,          -- paid-for credits
  bonus INTEGER NOT NULL DEFAULT 0,  -- free extra credits (not refundable)
  status TEXT NOT NULL DEFAULT 'ready', -- ready | paid | refund_due
  provider TEXT NOT NULL DEFAULT 'portone',
  created_at INTEGER NOT NULL,
  paid_at INTEGER
);
CREATE INDEX payments_family ON payments(family_id, created_at);
-- credits this job took (given back if the video could not be made)
ALTER TABLE studio_jobs ADD COLUMN credit INTEGER NOT NULL DEFAULT 0;
